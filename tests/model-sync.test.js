// «سمِّع على الصفحة» with the Quran model, timed: when each word is written
// against when the reciter said it. A reciter's ayahs play into the
// microphone; the moment each word is said comes from the model's own reading
// of each ayah's audio alone. Two things must not happen, and once did:
//   a word written before the reciter has begun it - the model finishing the
//   ayah at the end of a window, the ayah's guide finishing a word half-said,
//   a breath heard as «رب العلمين»;
//   a word said and marked as passed over - a window opened mid-word, a
//   phrase the next ayah repeats («ومن شر») taken for the next ayah;
//   and the other way round, a breath sent again whole when it ends, its
//   first words («ومن شر») taken for the next ayah's and written early.
// And how long after a word ends it is written, so a change that slows the
// page down shows.
// The word being said is shown faintly before it is written (الكتابة الحيّة):
// that too must never come before the reciter has begun the word, and how
// much sooner than its writing it comes is reported.
//   node tests/model-sync.test.js            (PORT=9192 for the build before)
// Needs network (Hugging Face, jsDelivr, everyayah.com) and ffmpeg.
const { chromium, ok, boot, reciterWav, SURAH } = require("./lib.js");
const { execFileSync } = require("child_process");
const fs = require("fs"), path = require("path");

const CASES = [
  ["Hani_Rifai_192kbps", [[1, 1, 7]], ""],
  ["Abdullah_Basfar_192kbps", [[1, 1, 7]], ""],
  ["Minshawy_Murattal_128kbps", [[1, 1, 7]], "phone"],
  ["Husary_128kbps", [[113, 1, 5]], ""],
  ["Ayman_Sowaid_64kbps", [[114, 1, 6]], ""],
  ["Hani_Rifai_192kbps", [[2, 255, 255]], "phone"],
  // A short breath between ayahs: the next one begins before the phrase the
  // breath ended has been decoded and sent again.
  ["Husary_128kbps", [[113, 1, 5]], "", 0.45],
  // Read fast and read slowly: the same reciter at 1.3 and 0.8 times the
  // pace (the pitch kept).
  ["Abdullah_Basfar_192kbps", [[1, 1, 7]], "fast"],
  ["Minshawy_Murattal_128kbps", [[1, 1, 7]], "slow"],
];
const TEMPO = { fast: 1.3, slow: 0.8 };
const DATA = path.join(__dirname, ".data");

async function run(reciter, spans, mode, GAP = 0.8) {
  const refs = spans.flatMap(([s, a, b]) => Array.from({ length: b - a + 1 }, (_, i) => [s, a + i]));
  let wav = reciterWav(`sync-${reciter}-${spans.map((x) => x.join("_")).join("-")}${GAP !== 0.8 ? `-g${GAP}` : ""}`, reciter, refs, GAP);
  if (!wav) return null;
  if (mode === "phone") {
    const out = wav.replace(/\.wav$/, "-phone.wav");
    if (!fs.existsSync(out)) execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", wav, "-af", "highpass=f=300,lowpass=f=3400,aresample=8000,aresample=48000", "-ar", "48000", out]);
    wav = out;
  }
  // Faster or slower: every ayah at that pace, the breaths between them too.
  const tempo = TEMPO[mode] || 1;
  if (tempo !== 1) {
    const out = wav.replace(/\.wav$/, `-${mode}.wav`);
    if (!fs.existsSync(out)) execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", wav, "-af", `atempo=${tempo}`, "-ar", "48000", out]);
    wav = out;
  }
  const durs = refs.map(([s, a]) => +execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
    path.join(DATA, `${reciter}-${String(s).padStart(3, "0")}${String(a).padStart(3, "0")}.mp3`)]).toString() / tempo);
  const starts = []; let t = 0; for (const d of durs) { starts.push(t); t += d + GAP / tempo; }
  const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${wav}%noloop`] });
  try {
    const surahs = [...new Set(refs.map((r) => r[0]))];
    const { page, errs } = await boot(browser, { port: +(process.env.PORT || 9191), ayahs: surahs.map((s) => [s, 1, SURAH(s).numberOfAyahs]), surahs,
      ctxOptions: { ignoreHTTPSErrors: true, permissions: ["microphone"] }, fakeSR: false, state: { voiceEngine: "model", harakatCheck: false } });
    const r = await page.evaluate(async ({ refs, starts, total, reciter, tempo }) => {
      const wait = (ms) => new Promise((res) => setTimeout(res, ms));
      await loadQuranModel();
      const rate = 16000, truth = [];
      for (let i = 0; i < refs.length; i++) {
        const [s, a] = refs[i];
        const id = String(s).padStart(3, "0") + String(a).padStart(3, "0");
        const dec = await new AudioContext().decodeAudioData(await (await fetch(`https://everyayah.com/data/${reciter}/${id}.mp3`)).arrayBuffer());
        const off = new OfflineAudioContext(1, Math.ceil(dec.duration * rate), rate);
        const src = off.createBufferSource(); src.buffer = dec; src.connect(off.destination); src.start();
        const audio = (await off.startRendering()).getChannelData(0).slice();
        let words = quranWords(state.ayahs[`${s}:${a}`].text);
        if (a === 1 && s !== 1 && words.length > 4) words = words.slice(4);
        const o = await quranModelDecode(audio, words.join(" "));
        truth.push(o.words.map((w) => ({ s: starts[i] + w.start / rate / tempo, e: starts[i] + w.end / rate / tempo })));
      }
      switchTab("review"); await wait(200);
      openReciteSession({ kind: "surah", surah: refs[0][0], from: refs[0][1], to: refs[refs.length - 1][1] }); await wait(300);
      document.getElementById("btn-recite-start").click(); await wait(200);
      // The microphone's first sample is the file's first.
      let t0 = null;
      const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (c) => { const st = await gum(c); t0 = performance.now(); return st; };
      document.getElementById("btn-recite-mic").click();
      const written = new Array(reciteFlat.length).fill(null);
      const shown = new Array(reciteFlat.length).fill(null);
      const end = performance.now() + (total + 20) * 1000;
      while (performance.now() < end && recitePointer < reciteFlat.length) {
        await wait(40);
        if (t0 == null) continue;
        const now = (performance.now() - t0) / 1000;
        for (let k = 0; k < recitePointer; k++) if (written[k] == null) written[k] = now;
        const h = reciteSlotEls[recitePointer];
        if (h && shown[recitePointer] == null && h.classList.contains("recite-hearing")) shown[recitePointer] = now;
      }
      return { truth, flat: reciteFlat.map((f, k) => ({ w: f.w, ai: f.ai, at: written[k], shown: shown[k], stumble: reciteStumbles.has(k) })) };
    }, { refs, starts, total: t, reciter, tempo });
    // The page's words against the truth's, ayah by ayah (a first ayah's
    // basmala is on the page and not in everyayah's audio).
    const rows = [];
    for (let ai = 0; ai < refs.length; ai++) {
      const page = r.flat.filter((x) => x.ai === ai), tw = r.truth[ai];
      const off = page.length - tw.length;
      page.forEach((x, q) => { if (q >= off && tw[q - off]) rows.push({ ...x, ...tw[q - off] }); });
    }
    const early = rows.filter((x) => x.at != null && x.at < x.s - 0.15);
    const earlyShown = rows.filter((x) => x.shown != null && x.shown < x.s - 0.15);
    const lead = rows.filter((x) => x.shown != null && x.at != null).map((x) => x.at - x.shown).sort((a, b) => a - b);
    const stumbles = rows.filter((x) => x.stumble);
    const lag = rows.filter((x) => x.at != null).map((x) => x.at - x.e).filter((d) => d >= 0).sort((a, b) => a - b);
    return { words: rows.length, early, earlyShown, live: lead.length, lead: lead[lead.length >> 1] || 0, stumbles, unwritten: rows.filter((x) => x.at == null).length,
      lag: lag[lag.length >> 1] || 0, lag90: lag[Math.floor(lag.length * 0.9)] || 0, errs };
  } finally { await browser.close(); }
}

(async () => {
  let bad = 0, words = 0, early = 0, stumbles = 0;
  for (const [reciter, spans, mode, gap] of CASES) {
    let r;
    try { r = await run(reciter, spans, mode, gap); } catch (e) { r = { error: e.message.split("\n")[0] }; }
    const name = `${reciter.split("_")[0]} ${spans.map(([s, a, b]) => `${s}:${a}-${b}`).join(",")}${mode ? ` (${mode})` : ""}${gap ? ` (نَفَسٌ ${gap} ث)` : ""}`;
    if (!r) { console.log(`✓ ${name} — تُخطّى: لا ffmpeg`); continue; }
    if (r.error) { bad++; console.log(`✗ ${name} — توقّف: ${r.error}`); continue; }
    // A word the model itself misheard can still be passed over, now and
    // then; a word written ahead of the reciter, never.
    const pass = !r.early.length && !r.earlyShown.length && r.stumbles.length <= 1 && !r.unwritten && !r.errs.length;
    if (!pass) bad++;
    words += r.words; early += r.early.length; stumbles += r.stumbles.length;
    console.log(`${ok(pass)} ${name} — ${r.words} كلمة · كُتبت قبل أن تُقال ${r.early.length} · ظهرت خافتةً قبل أن تُقال ${r.earlyShown.length} · مُعلَّمة وقد قيلت ${r.stumbles.length} · لم تُكتب ${r.unwritten} · تُكتب بعد نهايتها بـ ${r.lag.toFixed(2)} ث (p90 ${r.lag90.toFixed(2)}) · ظهرت وهي تُقال ${r.live} كلمة، أسبقَ من كتابتها بـ ${r.lead.toFixed(2)} ث` +
      [...r.early.map((x) => ` · مبكّرة «${x.w}»`), ...r.earlyShown.map((x) => ` · ظهرت مبكّرة «${x.w}»`), ...r.stumbles.map((x) => ` · مُعلَّمة «${x.w}»`)].join("") + (r.errs.length ? " · " + r.errs : ""));
  }
  console.log(`\nالمجموع: ${words} كلمة · قبل أن تُقال ${early} · مُعلَّمة وقد قيلت ${stumbles} · فشل ${bad}`);
  process.exitCode = bad ? 1 : 0;
})();
