// The lahn check on audio that really holds the errors: IqraEval's Iqra_TTS
// (https://huggingface.co/datasets/IqraEval/Iqra_TTS, CC-BY-NC-4.0 - used here
// to measure, never shipped): Quran sentences synthesized with mispronunciations
// put in them - letters swapped, left out, vowels changed, shaddas lost - and
// the sentence as it should be. Not recitation (no tajweed, synthetic voices,
// some of them English speakers'), and dense with errors: about half the
// words. Synthetic speech does not draw out its long vowels the way
// recitation does, either - so the long-vowel numbers (madd) mean little
// here. As the app runs, its fit gate refuses almost all of it; opened, the
// numbers say how far what the check calls wrong was said wrong.
// Built by tools/iqra/prep.py into tests/.data/iqra (not committed).
//   node tests/lahn-iqra.test.js
const { chromium, ok, boot } = require("./lib.js");
const fs = require("fs"), path = require("path");

const DIR = path.join(__dirname, ".data", "iqra");
if (!fs.existsSync(path.join(DIR, "index.json"))) { console.log("✓ تُخطّى: لا بيانات (tools/iqra/prep.py)"); process.exit(0); }
const INDEX = JSON.parse(fs.readFileSync(path.join(DIR, "index.json")));
const DIA = /[ً-ٰٟۖ-ۭـ]/g;
// A word written another way and said the same (a shadda written as the letter
// twice, a sukun mark) is not an error that can be heard.
const sound = (w) => w.replace(/(.)ّ/g, "$1$1").replace(/ْ/g, "").replace(/ـ/g, "");

(async () => {
  const browser = await chromium.launch();
  const surahs = [...new Set(INDEX.map((x) => x.surah))];
  const { page, errs } = await boot(browser, { ayahs: [[1, 1, 7]], surahs: [1], ctxOptions: { ignoreHTTPSErrors: true }, state: { voiceEngine: "model", harakatCheck: true } });
  page.setDefaultTimeout(0);
  const items = INDEX.map((x) => ({ ...x, err: x.err.filter((k) => sound(x.ref[k]) !== sound(x.aug[k])), same: x.err.filter((k) => sound(x.ref[k]) === sound(x.aug[k])) }));
  const r = await page.evaluate(async ([items, surahs]) => {
    await loadHarakatModel();
    const rate = 16000, out = [];
    for (const it of items) {
      const dec = await new AudioContext().decodeAudioData(await (await fetch(`/tests/.data/iqra/${it.file}`)).arrayBuffer());
      const off = new OfflineAudioContext(1, Math.ceil(dec.duration * rate), rate);
      const src = off.createBufferSource(); src.buffer = dec; src.connect(off.destination); src.start();
      const audio = (await off.startRendering()).getChannelData(0).slice();
      let R, X;
      try { R = await checkHarakat(audio, { surah: it.surah, ayah: it.ayah, from: it.from, to: it.to }, { key: it.file }); } catch (e) { R = { error: String(e) }; }
      // And with the fit gate opened, for the measure only: the app never
      // judges speech this far from the text.
      try { X = await checkHarakat(audio, { surah: it.surah, ayah: it.ayah, from: it.from, to: it.to }, { key: it.file, fitMax: 4 }); } catch (e) { X = null; }
      const pack = (R) => (R ? { fit: R.fit, skipped: R.skipped, error: R.error, flags: (R.flags || []).map((f) => ({ word: f.word, kind: f.kind, sure: f.sure, llr: f.llr })) } : null);
      out.push({ app: pack(R), open: pack(X) });
    }
    return out;
  }, [items, surahs]);
  await browser.close();
  const score = (which) => {
    let judged = 0, skipped = 0;
    const t = { sure: { tp: 0, fp: 0 }, any: { tp: 0, fp: 0 } };
    let wrongWords = 0, rightWords = 0, caughtSure = 0, caughtAny = 0;
    const kinds = {}, fps = [];
    r.forEach((both, i) => {
      const R = both[which], it = items[i];
      if (!R || R.skipped || R.error) { skipped++; return; }
      judged++;
      const n = it.to - it.from, err = new Set(it.err), same = new Set(it.same);
      for (let w = 0; w < n; w++) {
        if (same.has(w)) continue;
        const fl = R.flags.filter((f) => f.word === w);
        const sure = fl.some((f) => f.sure), any = fl.length > 0;
        if (err.has(w)) { wrongWords++; if (sure) { caughtSure++; t.sure.tp++; } if (any) { caughtAny++; t.any.tp++; } }
        else {
          rightWords++;
          if (sure) { t.sure.fp++; fps.push(`${it.speaker} ${it.surah}:${it.ayah} «${it.ref[w]}» ${fl.filter((f) => f.sure).map((f) => `${f.kind} ${f.llr}`).join(",")}`); }
          if (any) t.any.fp++;
        }
        for (const f of fl) if (f.sure) { const k = kinds[f.kind] || (kinds[f.kind] = { right: 0, wrong: 0 }); err.has(w) ? k.wrong++ : k.right++; }
      }
    });
    const P = (x) => (x.tp + x.fp ? (100 * x.tp / (x.tp + x.fp)).toFixed(1) : "-");
    console.log(`  فُحصت ${judged} · لم تُفحص (لا تلائم النصّ) ${skipped} · فيها كلمات قيلت خطأً ${wrongWords} وصحيحة ${rightWords}`);
    if (!judged) return t;
    console.log(`  مؤكَّد: الدقّة ${P(t.sure)}٪ · الاستدعاء ${(100 * caughtSure / Math.max(1, wrongWords)).toFixed(1)}٪ · إنذارٌ على كلمةٍ صحيحة ${t.sure.fp} (${(100 * t.sure.fp / Math.max(1, rightWords)).toFixed(1)}٪)`);
    console.log(`  مؤكَّد أو محتمل: الدقّة ${P(t.any)}٪ · الاستدعاء ${(100 * caughtAny / Math.max(1, wrongWords)).toFixed(1)}٪ · على صحيحة ${t.any.fp} (${(100 * t.any.fp / Math.max(1, rightWords)).toFixed(1)}٪)`);
    console.log(`  حسب النوع (مؤكَّد: على خاطئة / على صحيحة): ${Object.entries(kinds).map(([k, v]) => `${k} ${v.wrong}/${v.right}`).join(" · ")}`);
    if (fps.length) console.log(`  على صحيحة: ${fps.slice(0, 6).join(" | ")}`);
    return t;
  };
  console.log(`جُمل ${items.length}`);
  console.log("كما يعمل التطبيق (لا يحكم على كلامٍ لا يلائم النصّ):");
  const app = score("app");
  console.log("وبالبوّابة مفتوحة (للقياس وحده):");
  score("open");
  if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify({ items, r }));
  if (errs.length) console.log("✗ أخطاء JS:", errs.join(" | "));
  // The bar here is precision: what it calls sure is wrong at least 85 % of the time.
  // A measure, not a gate: the app's own fit gate refuses nearly all of this
  // speech (it is not recitation), so what passes or fails here is that it
  // ran; the numbers are what it is for.
  const pass = !errs.length;
  console.log(`\n${ok(pass)} ${pass ? "" : "فشل"}`);
  process.exitCode = pass ? 0 : 1;
})();
