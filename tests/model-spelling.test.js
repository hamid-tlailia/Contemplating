// What the Quran model writes (Uthmani letters, no marks, letter variants folded - the
// model's own label rules, code/quran_asr/text.py) is accepted by the app's matchers:
// diffRecitation, which grades, and the live aligner's word step. Over the whole Quran.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium, ok, boot } = require("./lib.js");
const FILE = path.join(__dirname, ".data", "quran.json");
if (!fs.existsSync(FILE)) execFileSync("curl", ["-sf", "https://api.alquran.cloud/v1/quran/quran-uthmani", "-o", FILE]);
const surahs = JSON.parse(fs.readFileSync(FILE)).data.surahs;
const AYAHS = surahs.flatMap((s) => s.ayahs.map((a) => ({ ref: `${s.number}:${a.numberInSurah}`, text: a.text })));
(async () => {
  const browser = await chromium.launch();
  const { page, errs } = await boot(browser, { ayahs: [[1, 1, 1]] });
  const r = await page.evaluate((AYAHS) => {
    const FOLD = { "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ٲ": "ا", "ٳ": "ا", "ى": "ي", "ئ": "ي", "ے": "ي", "ی": "ي", "ؤ": "و", "ة": "ه", "ک": "ك" };
    const LETTERS = "ءابتثجحخدذرزسشصضطظعغفقكلمنهوي";
    const mark = (c) => { const o = c.codePointAt(0); return (o >= 0x064B && o <= 0x065F) || o === 0x0670 || (o >= 0x06D6 && o <= 0x06ED) || o === 0x0640 || o === 0x200F || o === 0x06DE || (o >= 0x0660 && o <= 0x0669); };
    const modelWrites = (text) => {
      const out = [];
      for (const w of text.replace(/ /g, " ").split(/\s+/)) {
        let n = ""; for (const c of w) { if (mark(c)) continue; const f = FOLD[c] || c; if (LETTERS.includes(f)) n += f; }
        if ((n === "ا" || n === "ي") && out.length) out[out.length - 1] += n; else if (n) out.push(n);
      }
      return out.join(" ");
    };
    const failed = new Map(); const extraAt = []; let words = 0, bad = 0, ayahsBad = 0;
    for (const a of AYAHS) {
      // Waqf signs are not recited, so the model never writes them.
      const said = modelWrites(quranWords(a.text).join(" "));
      const d = diffRecitation(a.text, said);
      words += d.result.filter((x) => !x.extra).length;
      const miss = d.result.filter((x) => !x.ok && !x.extra);
      if (d.extras) extraAt.push(`${a.ref}: +${d.result.filter((x) => x.extra).map((x) => x.word).join(" +")} -${miss.map((x) => x.word).join(" -")}`);
      if (miss.length || d.extras) {
        ayahsBad++; bad += miss.length + d.extras;
        const saidWords = said.split(" ");
        miss.forEach((m) => { const k = m.word; const f = failed.get(k) || { n: 0, ref: a.ref, said: "" }; f.n++; failed.set(k, f); });
      }
    }
    const top = [...failed.entries()].sort((x, y) => y[1].n - x[1].n).slice(0, 40).map(([w, f]) => `${w} ×${f.n} (${f.ref})`);
    return { ayahs: AYAHS.length, words, bad, ayahsBad, distinct: failed.size, top: [...top, ...extraAt.slice(0, 20)] };
  }, AYAHS);
  console.log(`${ok(r.bad === 0)} ${r.ayahs} آية · ${r.words} كلمة · لا يقبلها المطابِق (ناقصة أو زائدة): ${r.bad} كلمة في ${r.ayahsBad} آية (${r.distinct} صيغة)`);
  if (r.top.length) console.log("  ", r.top.join("\n   "));
  console.log("errors:", errs.length ? errs : "لا شيء ✓");
  await browser.close();
  process.exitCode = r.bad ? 1 : 0;
})();
