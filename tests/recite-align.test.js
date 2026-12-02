// The live alignment on its own, fed what a recognizer sent, word by word -
// the places it went wrong once, kept from going wrong again:
//   a phrase the next ayah repeats («ومن شر», al-Falaq), arriving as one word
//   behind the pointer and one at it - it stays where the reciter is;
//   a word heard without its hamzat al-wasl («لناس» for ﴿ٱلنَّاسِ﴾), as a
//   listening window that opens mid-word hears it - it is placed.
const { chromium, ok, boot } = require("./lib.js");

(async () => {
  const browser = await chromium.launch();
  const { page, errs } = await boot(browser, { ayahs: [[1, 1, 7], [113, 1, 5], [114, 1, 6]] });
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
      // The whole breath sent once more, when it ends, with the pointer now at
      // 113:4 - which begins with the same «ومن شر».
      falaqAgain: run(["113:3", "113:4"], ["ومن شر غاسق اذا وقب", "ومن شر غاسق اذا وقب"]),
      // 114:1 «قل أعوذ برب الناس» - its basmala and «قل أعوذ برب» first, then the held word heard from its second letter
      nas: run(["114:1", "114:2"], ["بسم الله الرحمن الرحيم قل اعوذ برب", "لناس", "ملك الناس"]),
    };
  });
  // On the page itself: «ٱهْدِنَا» passed over by a window that opened past
  // it, then the whole breath heard with it - the word is cleared, and drawn
  // again as said (it once stayed a red blank under a summary of «بلا تعثّر»).
  const p = await page.evaluate(async () => {
    const wait = (ms) => new Promise((res) => setTimeout(res, ms));
    switchTab("review"); await wait(100);
    openReciteSession({ kind: "surah", surah: 1, from: 1, to: 7 }); await wait(200);
    document.getElementById("btn-recite-start").click(); await wait(200);
    const said = ["بسم الله الرحمن الرحيم الحمد لله رب العالمين الرحمن الرحيم مالك يوم الدين اياك نعبد واياك نستعين"];
    const feeds = [...said, said[0] + " الصراط المستقيم", said[0] + " اهدنا الصراط المستقيم"];
    const at = reciteFlat.findIndex((f) => f.ai === 5 && f.wi === 0);
    let markedOnce = false;
    for (const f of feeds) { feedReciteSession(f); await wait(60); if (reciteStumbles.has(at)) markedOnce = true; }
    await wait(100);
    return { markedOnce, stumble: reciteStumbles.has(at), cls: reciteSlotEls[at].className };
  });
  // After the ayah's last word, a word not in it heard out of near-silence
  // («تتفكرون» then «اين») is dropped; one said aloud, or before the end, is kept.
  const t = await page.evaluate(() => {
    const text = state.ayahs["114:6"].text, ws = quranWords(text);
    const x = new Float32Array(16000 * 6);
    const loud = (a, z) => { for (let i = a; i < z; i++) x[i] = 0.3 * Math.sin(i / 7); };
    const words = ws.map((w, i) => ({ text: w.replace(/[\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/g, "").replace(/\u0671/g, "ا"), start: i * 16000, end: i * 16000 + 12000, conf: 0.9 }));
    words.forEach((w) => loud(w.start, w.end));
    const at = ws.length * 16000;
    const mk = (list) => ({ words: list, text: list.map((w) => w.text).join(" ") });
    const quietTail = dropTrailingNoise(mk([...words, { text: "اين", start: at, end: at + 4000, conf: 0.9 }]), x, text);
    loud(at, at + 4000);
    const loudTail = dropTrailingNoise(mk([...words, { text: "اين", start: at, end: at + 4000, conf: 0.9 }]), x, text);
    const unsure = dropTrailingNoise(mk([...words, { text: "اين", start: at, end: at + 4000, conf: 0.4 }]), x, text);
    return { quiet: quietTail.text.split(" ").pop(), loud: loudTail.text.split(" ").pop(), unsure: unsure.text.split(" ").pop(), last: words[words.length - 1].text };
  });
  await browser.close();
  const cases = [
    ["كلمةٌ بعد آخر الآية من شبه صمتٍ أو بلا يقين تُسقط، ومنطوقةٌ بوضوح تبقى", t.quiet === t.last && t.unsure === t.last && t.loud === "اين", `صامتة → «${t.quiet}» · غير مؤكَّدة → «${t.unsure}» · منطوقة → «${t.loud}»`],
    ["«ٱهْدِنَا» عُلّمت ثم سُمعت: تُكتب، ولا تبقى فراغًا أحمر", !p.stumble && /recite-said/.test(p.cls), `عُلّمت أوّلًا ${p.markedOnce} · الآن مُعلَّمة ${p.stumble} · «${p.cls}»`],
    ["«ومن شر» يُكرّر في الآية التالية: يبقى حيث القارئ", r.falaq.pointer === 5 && !r.falaq.stumbles.length, `المؤشّر ${r.falaq.pointer}/${r.falaq.total} · المُعلَّم ${JSON.stringify(r.falaq.stumbles)}`],
    ["الآية تُعاد كاملةً والتالية تبدأ بـ«ومن شر»: لا تُكتب التالية", r.falaqAgain.pointer === 5 && !r.falaqAgain.stumbles.length, `المؤشّر ${r.falaqAgain.pointer}/${r.falaqAgain.total} · المُعلَّم ${JSON.stringify(r.falaqAgain.stumbles)}`],
    ["«لناس» تُقبل ﴿ٱلنَّاسِ﴾ سماعًا", r.nas.pointer === r.nas.total && !r.nas.stumbles.length, `المؤشّر ${r.nas.pointer}/${r.nas.total} · المُعلَّم ${JSON.stringify(r.nas.stumbles)}`],
  ];
  let bad = 0;
  for (const [name, pass, info] of cases) { if (!pass) bad++; console.log(`${ok(pass)} ${name} — ${info}`); }
  if (errs.length) { bad++; console.log("✗ أخطاء JS:", errs.join(" | ")); }
  console.log(`\nفشل ${bad}`);
  process.exitCode = bad ? 1 : 0;
})();
