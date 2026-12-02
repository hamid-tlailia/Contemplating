// The lahn check on a learner's own recordings - the errors a person really
// made, through a phone's own microphone. The recordings are not committed
// (they are someone's voice): each sits in tests/.data/user with a .json
// beside it saying, ayah by ayah, where it was cut and what was said wrong:
//   { "surah": 1, "ayahs": [{ "ayah": 1, "at": [0.87, 4.17], "errors": [{ "word": 1, "kind": "vowel" }] }, ...] }
// An ayah with no errors listed must have no sure flag; one with errors must
// have each of them flagged sure, on its word and of its kind.
//   node tests/lahn-user.test.js
const { chromium, ok, boot } = require("./lib.js");
const fs = require("fs"), path = require("path");

const DIR = path.join(__dirname, ".data", "user");
const cases = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => f.endsWith(".json")) : [];
if (!cases.length) { console.log("✓ تُخطّى: لا تسجيلات (tests/.data/user)"); process.exit(0); }

(async () => {
  const browser = await chromium.launch();
  let bad = 0;
  for (const file of cases) {
    const spec = JSON.parse(fs.readFileSync(path.join(DIR, file)));
    const wav = `/tests/.data/user/${file.replace(/\.json$/, ".wav")}`;
    const n = Math.max(...spec.ayahs.map((a) => a.ayah));
    const { page, errs } = await boot(browser, { ayahs: [[spec.surah, 1, n]], surahs: [spec.surah], ctxOptions: { ignoreHTTPSErrors: true }, state: { voiceEngine: "model", harakatCheck: true } });
    page.setDefaultTimeout(0);
    const out = await page.evaluate(async ({ spec, wav }) => {
      await loadHarakatModel();
      const rate = 16000;
      const dec = await new AudioContext().decodeAudioData(await (await fetch(wav)).arrayBuffer());
      const off = new OfflineAudioContext(1, Math.ceil(dec.duration * rate), rate);
      const src = off.createBufferSource(); src.buffer = dec; src.connect(off.destination); src.start();
      const audio = (await off.startRendering()).getChannelData(0).slice();
      const res = [];
      for (const a of spec.ayahs) {
        const x = audio.slice(Math.max(0, Math.floor((a.at[0] - 0.6) * rate)), Math.ceil((a.at[1] + 0.6) * rate));
        const R = await checkHarakat(x, { surah: spec.surah, ayah: a.ayah }, { freeEnds: true });
        const words = quranWords(state.ayahs[`${spec.surah}:${a.ayah}`].text);
        res.push({ ayah: a.ayah, skipped: R.skipped, fit: R.fit, flags: R.flags.map((f) => ({ word: f.word, kind: f.kind, sure: f.sure, llr: f.llr, w: words[f.word], heard: f.heard, heard2: f.heard2, alts: f.alts })) });
      }
      return res;
    }, { spec, wav });
    if (process.env.LAHN_DUMP) console.log(JSON.stringify(out.map((r) => ({ ayah: r.ayah, flags: r.flags })), null, 1));
    let tp = 0, fn = 0, fp = 0;
    const lines = [];
    out.forEach((r, i) => {
      const want = spec.ayahs[i].errors || [];
      const sure = r.flags.filter((f) => f.sure);
      const same = (f, e) => f.word === e.word && (f.kind === e.kind || (e.kind.startsWith("letter") && f.kind.startsWith("letter")));
      const caught = want.filter((e) => sure.some((f) => same(f, e)));
      const extra = sure.filter((f) => !want.some((e) => same(f, e)));
      tp += caught.length; fn += want.length - caught.length; fp += extra.length;
      lines.push(`  ${spec.surah}:${r.ayah} ${r.skipped ? `لم يُفحص (${r.skipped} ${r.fit})` : `ملاءمة ${r.fit}`} · أخطاء ${want.length} التُقط ${caught.length}${extra.length ? ` · إنذارٌ خاطئ ${extra.map((f) => `«${f.w}» ${f.kind} ${f.llr}`).join("، ")}` : ""}${r.flags.filter((f) => !f.sure).length ? ` · محتمل ${r.flags.filter((f) => !f.sure).map((f) => `«${f.w}» ${f.kind}`).join("، ")}` : ""}`);
    });
    const pass = !fp && tp >= (spec.expectAtLeast || tp + fn) && !errs.length;
    if (!pass) bad++;
    console.log(`${ok(pass)} ${file} — التُقط ${tp} من ${tp + fn} · إنذارٌ خاطئ ${fp}${errs.length ? " · " + errs : ""}`);
    console.log(lines.join("\n"));
    await page.context().close();
  }
  await browser.close();
  console.log(`\nفشل ${bad}`);
  process.exitCode = bad ? 1 : 0;
})();
