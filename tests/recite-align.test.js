// The live alignment on its own, fed what a recognizer sent, word by word -
// the places it went wrong once, kept from going wrong again:
//   a phrase the next ayah repeats («ومن شر», al-Falaq), arriving as one word
//   behind the pointer and one at it - it stays where the reciter is;
//   a word heard without its hamzat al-wasl («لناس» for ﴿ٱلنَّاسِ﴾), as a
//   listening window that opens mid-word hears it - it is placed.
const { chromium, ok, boot } = require("./lib.js");

(async () => {
  const browser = await chromium.launch();
  const { page, errs } = await boot(browser, { ayahs: [[113, 1, 5], [114, 1, 6]] });
  const r = await page.evaluate(() => {
    const run = (keys, feeds) => {
      const words = keys.flatMap((k, ai) => quranWords(state.ayahs[k].text).map((w, wi) => ({ w, ai, wi })));
      const starts = []; words.forEach((f, i) => { if (!i || f.ai !== words[i - 1].ai) starts[f.ai] = i; });
      let pointer = 0; const stumbles = new Set();
      const stream = newAlignStream({ textWords: textWordSet(words.map((f) => f.w)) });
      for (const text of feeds) {
        const st = newAlignState(words, starts, pointer, stumbles);
        alignLiveResult(st, stream, text);
        pointer = st.pointer;
      }
      return { pointer, total: words.length, stumbles: [...stumbles].map((k) => words[k].w) };
    };
    return {
      // 113:3 «ومن شر غاسق إذا وقب», 113:4 «ومن شر النفاثات في العقد»
      falaq: run(["113:3", "113:4"], ["ومن", "ومن شر", "ومن شر غاسق", "ومن شر غاسق اذا وقب"]),
      // 114:1 «قل أعوذ برب الناس» - its basmala and «قل أعوذ برب» first, then the held word heard from its second letter
      nas: run(["114:1", "114:2"], ["بسم الله الرحمن الرحيم قل اعوذ برب", "لناس", "ملك الناس"]),
    };
  });
  await browser.close();
  const cases = [
    ["«ومن شر» يُكرّر في الآية التالية: يبقى حيث القارئ", r.falaq.pointer === 5 && !r.falaq.stumbles.length, `المؤشّر ${r.falaq.pointer}/${r.falaq.total} · المُعلَّم ${JSON.stringify(r.falaq.stumbles)}`],
    ["«لناس» تُقبل ﴿ٱلنَّاسِ﴾ سماعًا", r.nas.pointer === r.nas.total && !r.nas.stumbles.length, `المؤشّر ${r.nas.pointer}/${r.nas.total} · المُعلَّم ${JSON.stringify(r.nas.stumbles)}`],
  ];
  let bad = 0;
  for (const [name, pass, info] of cases) { if (!pass) bad++; console.log(`${ok(pass)} ${name} — ${info}`); }
  if (errs.length) { bad++; console.log("✗ أخطاء JS:", errs.join(" | ")); }
  console.log(`\nفشل ${bad}`);
  process.exitCode = bad ? 1 : 0;
})();
