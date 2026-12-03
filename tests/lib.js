// أدوات الاختبار المشتركة: محرّكُ تعرّفٍ مزيّف يُدار من الاختبار، وحالةٌ محفوظة بآياتٍ حقيقية.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
// Playwright as installed - locally, or globally with Node.
let playwright;
try { playwright = require("playwright"); } catch (e) { playwright = require(path.join(path.dirname(process.execPath), "../lib/node_modules/playwright")); }
const { chromium } = playwright;

// The Quran text the tests recite, fetched once from the same API the app
// uses and kept beside the tests (tests/.data is not committed).
const DATA = path.join(__dirname, ".data");
const SURAH = (n) => {
  const file = path.join(DATA, `s${n}.json`);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(DATA, { recursive: true });
    execFileSync("curl", ["-sf", `https://api.alquran.cloud/v1/surah/${n}/quran-uthmani`, "-o", file]);
  }
  return JSON.parse(fs.readFileSync(file)).data;
};
const ok = (b) => (b ? "✓" : "✗");

function memorized(list) {
  const a = {};
  for (const [s, from, to] of list) {
    const d = SURAH(s);
    d.ayahs.slice(from - 1, to).forEach((x) => {
      a[`${s}:${x.numberInSurah}`] = { surah: s, ayah: x.numberInSurah, surahName: d.name, text: x.text, globalNumber: x.number,
        interval: 5, repetition: 2, ef: 2.5, due: "2099-01-01", lastReviewed: "2026-01-01", added: "2026-01-01",
        learningStage: "srs", roundStreak: 3, memorizedOn: "2026-01-01" };
    });
  }
  return a;
}

// The fake recognizer. Results accumulate per session the way Chrome sends
// them: one list, interim entries replaced in place, finals kept.
const FAKE_SR = () => {
  window.__srs = []; window.__throwNext = 0; window.__deaf = false;
  class FakeSR {
    constructor() { this._r = []; this.starts = 0; this.aborted = 0; window.__sr = this; window.__srs.push(this); }
    start() {
      if (window.__throwNext > 0) { window.__throwNext--; throw new Error("InvalidStateError"); }
      this.starts++; this._r = [];
      if (!window.__deaf) setTimeout(() => this.onaudiostart && this.onaudiostart(), 10);
    }
    stop() { setTimeout(() => this.onend && this.onend(), 0); }
    abort() { this.aborted++; setTimeout(() => { this.onerror && this.onerror({ error: "aborted" }); this.onend && this.onend(); }, 0); }
  }
  window.SpeechRecognition = FakeSR;
  const fire = (sr) => sr.onresult && sr.onresult({ results: sr._r, resultIndex: Math.max(0, sr._r.length - 1) });
  const put = (t, isFinal, confidence) => {
    const sr = window.__sr; if (!sr) return;
    const entry = { 0: { transcript: t, confidence: confidence == null ? (isFinal ? 0.9 : 0) : confidence }, length: 1, isFinal };
    const last = sr._r[sr._r.length - 1];
    if (last && !last.isFinal) sr._r[sr._r.length - 1] = entry; else sr._r.push(entry);
    fire(sr);
  };
  window.__interim = (t, c) => put(t, false, c);
  window.__final = (t, c) => put(t, true, c);
  // The engine ends its session on a pause.
  window.__end = () => { const sr = window.__sr; if (sr && sr.onend) sr.onend(); };
  window.__error = (code) => { const sr = window.__sr; if (sr && sr.onerror) sr.onerror({ error: code }); };
};

// 9191 serves this checkout; 9192 the baseline (see tests/server.js).
async function boot(browser, { port = 9191, ayahs = [], state = {}, surahs = [], viewport = { width: 411, height: 891 }, dpr = 1, ctxOptions = {}, fakeSR = true, block = [] } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: dpr, ...ctxOptions });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(e.message));
  await page.route(/api\./, (r) => r.fulfill({ json: { data: [] } }));
  await page.route("**/cdn.islamic.network/**", (r) => r.abort());
  // Hosts refused from the first request (the app starts downloading the
  // Quran model as it opens).
  for (const re of block) await page.route(re, (r) => r.abort());
  const all = [...new Set([...surahs, ...ayahs.map((x) => x[0])])];
  await page.route("**/v1/surah", (r) => r.fulfill({ json: { data: all.map((n) => { const d = SURAH(n); return { number: n, name: d.name, englishName: d.englishName, englishNameTranslation: "x", numberOfAyahs: d.numberOfAyahs, revelationType: d.revelationType }; }) } }));
  for (const n of all) await page.route(new RegExp(`/v1/surah/${n}/`), (r) => r.fulfill({ json: { data: SURAH(n) } }));
  // The Quran model is the engine wherever it can run, unless another was
  // chosen: a test that drives the fake engine chooses the browser's.
  if (fakeSR) await page.addInitScript(FAKE_SR);
  await page.addInitScript(([a, st]) => {
    localStorage.setItem("tadabbur_state_v1", JSON.stringify({ ayahs: a, activity: {}, points: 0, masteredCounts: {}, pointerRestored: true, welcomeSeen: true, ...st }));
    Object.defineProperty(navigator, "serviceWorker", { get: () => undefined });
  }, [memorized(ayahs), fakeSR && !("voiceEngine" in state) ? { voiceEngine: "browser", ...state } : state]);
  await page.goto(`http://127.0.0.1:${port}/index.html`);
  await page.waitForTimeout(1200);
  return { page, ctx, errs };
}

// Deterministic randomness, so a failing scenario can be replayed.
function rng(seed) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }

// A recitation as a WAV the browser can be told is its microphone
// (--use-file-for-fake-audio-capture): a reciter's ayahs from everyayah.com,
// joined with a short silence between them. Needs ffmpeg; null without it.
function reciterWav(name, reciter, refs, gap = 0.9) {
  const file = path.join(DATA, `${name}.wav`);
  if (fs.existsSync(file)) return file;
  try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch (e) { return null; }
  fs.mkdirSync(DATA, { recursive: true });
  const parts = refs.map(([s, a]) => {
    const id = String(s).padStart(3, "0") + String(a).padStart(3, "0");
    const mp3 = path.join(DATA, `${reciter}-${id}.mp3`);
    if (!fs.existsSync(mp3)) execFileSync("curl", ["-sf", `https://everyayah.com/data/${reciter}/${id}.mp3`, "-o", mp3]);
    return mp3;
  });
  const inputs = parts.flatMap((p) => ["-i", p]);
  const filter = parts.map((_, i) => `[${i}:a]aresample=48000,aformat=channel_layouts=mono,apad=pad_dur=${gap}[a${i}]`).join(";") +
    `;${parts.map((_, i) => `[a${i}]`).join("")}concat=n=${parts.length}:v=0:a=1[out]`;
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...inputs, "-filter_complex", filter, "-map", "[out]", "-ar", "48000", "-ac", "1", file]);
  return file;
}

module.exports = { chromium, SURAH, ok, memorized, boot, rng, reciterWav };
