// The lahn check (js/tajweed-worker.js), every kind of error it reports,
// measured on professional reciters (everyayah.com):
//   A   each recitation against its own phonetic reference - every flag is a
//       false alarm. Clean, through a phone's band, and with noise at 10 dB.
//   B   the reference changed so that the audio now holds one error of a kind
//       against it - a letter swapped (ص↔ز), left out, a shadda, a sukun
//       given a vowel, a vowel swapped or left out, a long vowel said short,
//       a short one drawn out - and the error must be flagged: there, as that
//       kind. Twice per kind per ayah.
// Per kind: sites judged, false alarms per site (sure / probable), errors
// caught (sure / any), flags of another kind at the error, and precision on
// the B runs (caught / everything flagged in them).
//   node tests/lahn-calibration.test.js        (KINDS=letter,del to limit; QUICK=1)
// Needs network (Hugging Face, jsDelivr, everyayah.com).
const { chromium, ok, boot } = require("./lib.js");
const fs = require("fs"), path = require("path");

const RECITERS = ["Hani_Rifai_192kbps", "Minshawy_Murattal_128kbps", "Khaalid_Abdullaah_al-Qahtaanee_192kbps",
  "Husary_128kbps", "Abdullah_Basfar_192kbps", "Alafasy_128kbps"];
const REFS = [[1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7], [112, 1], [112, 2], [112, 3], [112, 4], [113, 2], [113, 3],
  [114, 2], [114, 4], [103, 2], [103, 3], [67, 2], [2, 255]];
// QUICK=1: one reciter, four ayahs - to try a change before the full run.
if (process.env.QUICK) { RECITERS.splice(1); REFS.splice(0, REFS.length, [1, 2], [1, 6], [1, 7], [112, 1]); }
const KINDS = (process.env.KINDS || "letter,letterFar,del,shadda,vowelIns,vowel,drop,madd,lengthen").split(",");

(async () => {
  const browser = await chromium.launch();
  const surahs = [...new Set(REFS.map((r) => r[0]))];
  const { page, errs } = await boot(browser, { ayahs: REFS.map(([s, a]) => [s, a, a]), surahs, ctxOptions: { ignoreHTTPSErrors: true }, state: { voiceEngine: "model", harakatCheck: true } });
  page.setDefaultTimeout(0);
  const r = await page.evaluate(async ([reciters, refs, kinds]) => {
    await loadHarakatModel();
    const rate = 16000, V = ["َ", "ُ", "ِ"], LONG = { "َ": "ا", "ُ": "ۥ", "ِ": "ۦ" }, LONGS = "اۥۦ";
    const CONS = "ءبتثجحخدذرزسشصضطظعغفقكلمنهوي";
    const CONF = { "ص": "سز", "س": "صز", "ز": "ذس", "ض": "دظ", "ظ": "ذز", "ذ": "زد", "ط": "ت", "ت": "ط", "ث": "س", "ق": "ك", "ك": "ق", "ح": "ه", "ه": "ح", "ع": "ء", "د": "ض" };
    const isC = (c) => !!c && CONS.includes(c), isV = (c) => V.includes(c);
    let x = 7; const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    const load = async (rec, s, a) => {
      const id = String(s).padStart(3, "0") + String(a).padStart(3, "0");
      const dec = await new AudioContext().decodeAudioData(await (await fetch(`https://everyayah.com/data/${rec}/${id}.mp3`)).arrayBuffer());
      const off = new OfflineAudioContext(1, Math.ceil(dec.duration * rate), rate);
      const src = off.createBufferSource(); src.buffer = dec; src.connect(off.destination); src.start();
      return (await off.startRendering()).getChannelData(0).slice();
    };
    // Through a phone or a Bluetooth headset: 300-3400 Hz. A windowed-sinc
    // low-pass (255 taps) and a first-order high-pass, by hand - resampling
    // through an OfflineAudioContext turned out to leave the band as it was.
    const LP = (() => { const N = 255, fc = 3400 / rate, h = new Float32Array(N); let sum = 0;
      for (let n = 0; n < N; n++) { const m = n - (N - 1) / 2; const sinc = m === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * m) / (Math.PI * m);
        h[n] = sinc * (0.42 - 0.5 * Math.cos(2 * Math.PI * n / (N - 1)) + 0.08 * Math.cos(4 * Math.PI * n / (N - 1))); sum += h[n]; }
      for (let n = 0; n < N; n++) h[n] /= sum; return h; })();
    const phone = async (audio) => {
      const N = LP.length, half = (N - 1) / 2, out = new Float32Array(audio.length);
      for (let i = 0; i < audio.length; i++) { let acc = 0; for (let k = 0; k < N; k++) { const j = i + k - half; if (j >= 0 && j < audio.length) acc += audio[j] * LP[k]; } out[i] = acc; }
      const a = Math.exp(-2 * Math.PI * 300 / rate); let y = 0, px = 0;
      for (let i = 0; i < out.length; i++) { const x0 = out[i]; y = a * (y + x0 - px); px = x0; out[i] = y; }
      return out;
    };
    // Noise at 10 dB under the recitation: pink-ish (a running sum of white).
    const noisy = (audio) => {
      let e = 0, n = 0; for (const v of audio) if (Math.abs(v) > 0.01) { e += v * v; n++; }
      const target = Math.sqrt(e / Math.max(1, n)) / Math.pow(10, 10 / 20);
      const out = new Float32Array(audio.length); let b = 0;
      const raw = new Float32Array(audio.length); let re = 0;
      for (let i = 0; i < raw.length; i++) { b = 0.97 * b + (rnd() * 2 - 1); raw[i] = b; re += b * b; }
      const k = target / Math.sqrt(re / raw.length);
      for (let i = 0; i < out.length; i++) out[i] = audio[i] + raw[i] * k;
      return out;
    };
    const words = (flat) => { const w = []; for (let i = 0; i < flat.length / 2; i++) w.push([flat[2 * i], flat[2 * i + 1]]); return w; };
    // A change to the reference inside a word: `del` symbols at `at` replaced
    // by `ins`, the word spans moved with it.
    const edit = (script, flat, at, del, ins) => {
      const d = ins.length - del;
      return [script.slice(0, at) + ins + script.slice(at + del), flat.map((v) => (v < 0 || v <= at ? v : v + d))];
    };
    // Where each kind of error can be put in this ayah: [at, del, ins, expected pos, expected heard].
    const sitesOf = (kind, script, flat) => {
      const ws = words(flat).filter(([s]) => s >= 0);
      const out = [];
      ws.slice(0, -1).forEach(([s, e]) => {
        for (let p = s + 1; p < e - 1; p++) {
          const c = script[p], prev = script[p - 1], next = script[p + 1];
          if (kind === "letter" && CONF[c] && prev !== c) {
            let q = p; while (script[q + 1] === c) q++;
            const to = pick([...CONF[c]]);
            out.push([p, q - p + 1, to.repeat(q - p + 1), p, c]);
          } else if (kind === "letterFar" && isC(c) && prev !== c) {
            // Any letter not among those it is taken for.
            let q = p; while (script[q + 1] === c) q++;
            const to = pick([...CONS].filter((y) => y !== c && !(CONF[c] || "").includes(y) && !(CONF[y] || "").includes(c)));
            out.push([p, q - p + 1, to.repeat(q - p + 1), p, c]);
          } else if (kind === "del" && isC(c) && isV(prev) && prev !== c) {
            const add = pick([..."تكبرنمل"].filter((y) => y !== c));
            out.push([p, 0, add, p, ""]);
          } else if (kind === "shadda" && isC(c) && isV(prev) && isV(next) && script[p - 2] !== c) {
            out.push([p, 0, c, p, c]);
          } else if (kind === "vowelIns" && isV(c) && isC(prev) && isC(next) && script[p - 2] !== prev && p - 1 > s) {
            out.push([p, 1, "", p - 1, c]);
          } else if (kind === "vowel" && isV(c)) {
            out.push([p, 1, pick(V.filter((v) => v !== c)), p, c]);
          } else if (kind === "drop" && isC(c) && isC(next) && next !== c && prev !== c) {
            out.push([p + 1, 0, pick(V), p + 1, ""]);
          } else if (kind === "madd" && isV(c) && !LONGS.includes(next)) {
            out.push([p + 1, 0, LONG[c] + LONG[c], p, c]);
          } else if (kind === "lengthen" && isV(c) && LONGS.includes(next) && script[p + 2] === next && !LONGS.includes(script[p + 3] || "")) {
            out.push([p + 1, 2, "", p, c]);
          }
        }
      });
      return out;
    };
    const out = { kinds: {}, conditions: {}, fitA: [], skipped: 0, checks: 0 };
    for (const k of kinds) out.kinds[k] = { tried: 0, sure: 0, any: 0, other: 0, extra: 0, missed: [], llrB: [], llrA: [] };
    const addA = (cond, A) => {
      const c = out.conditions[cond] || (out.conditions[cond] = { checked: 0, skipped: 0, sites: {}, maybe: {}, sure: {}, top: {}, falses: [] });
      if (!A || A.skipped) { c.skipped++; return; }
      c.checked++;
      (c.band || (c.band = [])).push(A.band);
      (c.snr || (c.snr = [])).push(A.snr);
      for (const s of A.sites || []) {
        c.sites[s.kind] = (c.sites[s.kind] || 0) + 1;
        c.top[s.kind] = Math.max(c.top[s.kind] == null ? -Infinity : c.top[s.kind], s.llr);
        if (cond === "نقيّ" && out.kinds[s.kind]) out.kinds[s.kind].llrA.push(s.llr);
        if (s.llr > 0) ((c.pos || (c.pos = {}))[s.kind] || (c.pos[s.kind] = [])).push([s.llr, A.band, (s.letter || "")]);
      }
      for (const f of A.flags) {
        (f.sure ? c.sure : c.maybe)[f.kind] = ((f.sure ? c.sure : c.maybe)[f.kind] || 0) + 1;
        if (f.sure) c.falses.push(`${f.kind} ${f.letter}${f.want || ""}→${f.heard} ${f.llr}`);
      }
    };
    let key = 0;
    for (const rec of reciters) for (const [s, a] of refs) {
      let audio;
      try { audio = await load(rec, s, a); } catch (e) { continue; }
      const real = await loadPhonetic(s);
      const shift = a === 1 && s !== 1 ? (await loadPhonetic(1)).a["1"][0].length : 0;
      const k0 = ++key;
      const A = await checkHarakat(audio, { surah: s, ayah: a }, { allSites: true, key: k0 });
      out.checks++;
      if (A && !A.skipped) out.fitA.push(A.fit);
      addA("نقيّ", A);
      if (!A || A.skipped) { out.skipped++; continue; }
      const [script, flat] = real.a[String(a)];
      for (const kind of kinds) {
        const all = sitesOf(kind, script, flat);
        for (let n = 0; n < 2 && all.length; n++) {
          const [at, del, ins, pos, heard] = all.splice(Math.floor(rnd() * all.length), 1)[0];
          const [s2, f2] = edit(script, flat, at, del, ins);
          phoneticBySurah.set(s, Promise.resolve({ ...real, a: { ...real.a, [String(a)]: [s2, f2] } }));
          const B = await checkHarakat(audio, { surah: s, ayah: a }, { key: k0, allSites: true });
          phoneticBySurah.set(s, Promise.resolve(real));
          out.checks++;
          const K = out.kinds[kind];
          if (!B || B.skipped) { K.missed.push(`${rec.split("_")[0]} ${s}:${a} لم يُفحص (${B && B.skipped})`); continue; }
          K.tried++;
          const lo = Math.min(...words(f2).filter(([ws]) => ws >= 0).map(([ws]) => ws));
          const here = B.flags.filter((f) => f.pos + lo === pos + shift);
          const at_ = (B.sites || []).filter((f) => f.kind === kind && f.pos + lo === pos + shift);
          K.llrB.push(at_.length ? Math.max(...at_.map((f) => f.llr)) : null);
          const same = (f) => f.kind === kind || (kind === "letterFar" && f.kind === "letter");
          const hit = here.find((f) => same(f) && (heard === "" || f.heard === heard || kind === "shadda" || kind === "madd" || kind === "lengthen"));
          if (hit) { K.any++; if (hit.sure) K.sure++; }
          else { K.missed.push(`${rec.split("_")[0]} ${s}:${a} ${script.slice(Math.max(0, at - 2), at + del + 2)}→${s2.slice(Math.max(0, at - 2), at + ins.length + 2)}${here.length ? ` [${here.map((f) => f.kind).join(",")}]` : ""}`); if (here.length) K.other++; }
          K.extra += B.flags.filter((f) => f !== hit && f.sure).length;
        }
      }
      // In pieces, as the page listens mid-breath: two words judged at a
      // time with the word after them as context, found inside the whole
      // recording (freeEnds) - every flag a false alarm.
      {
        const n = words(flat).length;
        for (let k = 0; k + 1 < n; k += 2) {
          const P = await checkHarakat(audio, { surah: s, ayah: a, from: k, to: Math.min(n, k + 3), judgeTo: Math.min(n, k + 2) }, { allSites: true, key: k0, freeEnds: true });
          addA("مقاطع", P);
        }
      }
      // The same errors through a phone's band and in noise: how many are
      // still caught once it takes more to say so (one per kind per ayah).
      for (const [cond, x] of [["هاتف", await phone(audio)], ["ضوضاء 10 dB", noisy(audio)]]) {
        const kc = ++key;
        addA(cond, await checkHarakat(x, { surah: s, ayah: a }, { allSites: true, key: kc }));
        const c = out.conditions[cond];
        c.B = c.B || {};
        for (const kind of kinds) {
          const all = sitesOf(kind, script, flat);
          if (!all.length) continue;
          const [at, del, ins, pos, heard] = all[Math.floor(rnd() * all.length)];
          const [s2, f2] = edit(script, flat, at, del, ins);
          phoneticBySurah.set(s, Promise.resolve({ ...real, a: { ...real.a, [String(a)]: [s2, f2] } }));
          const B = await checkHarakat(x, { surah: s, ayah: a }, { key: kc });
          phoneticBySurah.set(s, Promise.resolve(real));
          const KB = c.B[kind] || (c.B[kind] = { tried: 0, sure: 0, any: 0 });
          if (!B || B.skipped) continue;
          KB.tried++;
          const lo = Math.min(...words(f2).filter(([ws]) => ws >= 0).map(([ws]) => ws));
          const hit = B.flags.find((f) => f.pos + lo === pos + shift && f.kind === kind);
          if (hit) { KB.any++; if (hit.sure) KB.sure++; }
        }
      }
    }
    return out;
  }, [RECITERS, REFS, KINDS]);
  await browser.close();

  const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) : "-");
  console.log(`فُحصت ${r.checks} مرّة · لم تُفحص (ملاءمة) ${r.skipped}`);
  const rows = [];
  let bad = 0;
  for (const k of KINDS) {
    const K = r.kinds[k], clean = r.conditions["نقيّ"];
    const sites = clean.sites[k] || 0, fs_ = clean.sure[k] || 0, fm = clean.maybe[k] || 0;
    const precision = K.sure + K.extra ? K.sure / (K.sure + K.extra) : 1;
    rows.push({ kind: k, sites, falseSure: fs_, falseMaybe: fm, fprSure: sites ? fs_ / sites : 0, tried: K.tried, caughtSure: K.sure, caughtAny: K.any, recallSure: K.tried ? K.sure / K.tried : 0, recallAny: K.tried ? K.any / K.tried : 0, otherKind: K.other, precisionB: precision, topA: clean.top[k] });
    console.log(`${k.padEnd(9)} مواضع ${String(sites).padStart(5)} · إنذار خاطئ مؤكَّد ${fs_} (${pct(fs_, sites)}٪) محتمل ${fm} (${pct(fm, sites)}٪) · أعلى ${clean.top[k]} — مُدخَل ${K.tried}: مؤكَّد ${K.sure} (${pct(K.sure, K.tried)}٪) أيًّا ${K.any} (${pct(K.any, K.tried)}٪) · بنوعٍ آخر ${K.other} · دقّة ${(precision * 100).toFixed(1)}٪${K.missed.length ? `\n          فات: ${K.missed.slice(0, 5).join(" | ")}` : ""}`);
  }
  for (const [cond, c] of Object.entries(r.conditions)) {
    const sites = Object.values(c.sites).reduce((a, b) => a + b, 0), sure = Object.values(c.sure).reduce((a, b) => a + b, 0), maybe = Object.values(c.maybe).reduce((a, b) => a + b, 0);
    console.log(`${cond}: فُحص ${c.checked} · لم يُفحص ${c.skipped} · مواضع ${sites} · إنذار مؤكَّد ${sure} (${pct(sure, sites)}٪) · محتمل ${maybe} (${pct(maybe, sites)}٪)${c.falses.length ? ` [${c.falses.slice(0, 6).join(" | ")}]` : ""}`);
    if (c.B) console.log(`   التقاطٌ فيه (مؤكَّد/أيًّا): ${Object.entries(c.B).map(([k, v]) => `${k} ${pct(v.sure, v.tried)}/${pct(v.any, v.tried)}٪`).join(" · ")}`);
    if (sure / Math.max(1, sites) > 0.002) bad++;
  }
  const q = (v) => { v = v.slice().sort((a, b) => a - b); return v.length ? `${v[0]}…${v[v.length >> 1]}…${v[v.length - 1]}` : "-"; };
  console.log(`الملاءمة على الآية نفسها: ${q(r.fitA)}`);
  if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify({ rows, conditions: r.conditions, llr: Object.fromEntries(KINDS.map((k) => [k, { A: r.kinds[k].llrA, B: r.kinds[k].llrB }])) }));
  // The bar: on clean audio and through a phone and in noise, a sure alarm on
  // at most 0.2 % of the sites; and every kind reported as sure catches most
  // of its errors.
  for (const row of rows) if (row.recallAny < 0.7) bad++;
  if (errs.length) { bad++; console.log("✗ أخطاء JS:", errs.join(" | ")); }
  console.log(`\n${ok(!bad)} فشل ${bad}`);
  process.exitCode = bad ? 1 : 0;
})();
