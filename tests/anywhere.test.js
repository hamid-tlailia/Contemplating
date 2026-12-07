// «من أي موضع» and what the voice window now reads as said: the search over
// the whole Quran (data/quran-text.json), going back to read again in the
// window (foldRetakes), and the muqatta'at letters read as a word.
// No network, no model: words and timings as the model writes them.
const { chromium, ok, boot } = require("./lib.js");

(async () => {
  const browser = await chromium.launch();
  const { page, errs } = await boot(browser, { ayahs: [[1, 1, 7], [2, 1, 5]] });
  const r = await page.evaluate(async () => {
    await loadQuranText();
    const N = (t) => t.split(" ").map(normalizeArabic);
    const ref = (p) => { const a = quranAyahRef(p.ai); return `${a.surah}:${a.ayah}`; };
    const seekOf = (t, ex) => { const s = seekQuran(N(t), ex); return { sure: s.sure, places: s.places.map(ref), wi: s.best ? s.best.wi : null, from: s.best ? ref({ ai: s.best.startAi }) : null }; };
    const W = "ذَٰلِكَ ٱلْكِتَٰبُ لَا رَيْبَ ۛ فِيهِ ۛ هُدًۭى لِّلْمُتَّقِينَ";
    const fold = (t) => foldRetakes(W, t).text;
    const at = (a, b) => ({ text: "الم", start: a * 16000, end: b * 16000 });
    return {
      ayahs: quranText.t.length,
      kursiShort: seekOf("الله لا اله الا هو الحي القيوم"),
      ikhlas: seekOf("قل هو الله احد"),
      ikhlas3: seekOf("قل هو الله"),
      ikhlasBasmala: seekOf("اعوذ بالله من الشيطان الرجيم بسم الله الرحمن الرحيم قل هو الله احد"),
      ikhlasOn: seekOf("قل هو الله احد الله الصمد"),
      kursi: seekOf("الله لا اله الا هو الحي القيوم لا تاخذه سنه ولا نوم"),
      rahman: seekOf("فباي الاء ربكما تكذبان"),
      rahmanCtx: seekOf("يرسل عليكما شواظ من نار ونحاس فلا تنتصران فباي الاء ربكما تكذبان"),
      mulkMid: seekOf("الذي خلق الموت والحيوه ليبلوكم ايكم احسن عملا"),
      excluded: seekOf("الله لا اله الا هو الحي القيوم لا تاخذه سنه ولا نوم", new Set([quranText.first[2] + 254])),
      retakeStart: fold("ذلك الكتب لا ريب ذلك الكتب لا ريب فيه هدى للمتقين"),
      retakeBack: fold("ذلك الكتب لا ريب فيه ريب فيه هدى للمتقين"),
      retakeWrong: fold("ذلك الكتب لا رين ذلك الكتب لا ريب فيه هدى للمتقين"),
      selfFix: fold("ذلك الكتب لا رين ريب فيه هدى للمتقين"),
      added: fold("ذلك الكتب لا ريب يعني فيه هدى للمتقين"),
      order: fold("لا ريب فيه ذلك الكتب هدى للمتقين"),
      muqWord: [at(0.93, 1.29), at(0.56, 1.01)].map((w) => muqattaatCheck("الٓمٓ", [w]).ok),
      muqLetters: muqattaatCheck("الٓمٓ", [at(0.28, 4.42)]).ok,
      muqIndex: [muqattaatWordIndex(state.ayahs["2:1"].text, 2), isMuqattaatAyah(2, 1), isMuqattaatAyah(2, 2), isMuqattaatAyah(42, 2)],
    };
  });
  await browser.close();
  const cases = [
    ["نصّ المصحف كاملًا", r.ayahs === 6236, `${r.ayahs} آية`],
    ["«الله لا إله إلا هو الحي القيوم»: موضعان (البقرة 255 وآل عمران 2)", r.kursiShort.places.join() === "2:255,3:2", JSON.stringify(r.kursiShort)],
    ["«قل هو الله أحد» لا تتكرّر: تكفي وحدها", r.ikhlas.sure && r.ikhlas.places.join() === "112:1", JSON.stringify(r.ikhlas)],
    ["«قل هو الله» وحدها لا تكفي", !r.ikhlas3.sure, JSON.stringify(r.ikhlas3)],
    ["الاستعاذة والبسملة قبلها لا تُربكه", r.ikhlasBasmala.sure && r.ikhlasBasmala.places.join() === "112:1", JSON.stringify(r.ikhlasBasmala)],
    ["قرأ من أوّل السورة: الصفحة تبدأ من الآية 1، والموضع بعد «الصمد»", r.ikhlasOn.sure && r.ikhlasOn.places.join() === "112:2" && r.ikhlasOn.from === "112:1" && r.ikhlasOn.wi === 1, JSON.stringify(r.ikhlasOn)],
    ["…ثم «لا تأخذه سنة ولا نوم»: آية الكرسي وحدها، والموضع بعد «نوم»", r.kursi.sure && r.kursi.places.join() === "2:255" && r.kursi.wi === 11, JSON.stringify(r.kursi)],
    ["آيةٌ تتكرّر: قائمة مواضعها", r.rahman.sure && r.rahman.places.length >= 6 && r.rahman.places.every((p) => p.startsWith("55:")), JSON.stringify(r.rahman.places.slice(0, 4)) + ` (${r.rahman.places.length})`],
    ["…وما قبلها يحسمها", r.rahmanCtx.sure && r.rahmanCtx.places.join() === "55:36", JSON.stringify(r.rahmanCtx)],
    ["من وسط سورة", r.mulkMid.sure && r.mulkMid.places.join() === "67:2", JSON.stringify(r.mulkMid)],
    ["«ليس هذا الموضع» يُخرجه من البحث", !r.excluded.places.includes("2:255"), JSON.stringify(r.excluded)],
    ["الإعادة من أوّل الآية: تُحسب القراءة الأخيرة", r.retakeStart === "ذلك الكتب لا ريب فيه هدى للمتقين", r.retakeStart],
    ["الرجوع كلمتين: لا زيادة", r.retakeBack === "ذلك الكتب لا ريب فيه هدى للمتقين", r.retakeBack],
    ["خطأ ثم إعادة الآية: الخطأ يسقط", r.retakeWrong === "ذلك الكتب لا ريب فيه هدى للمتقين", r.retakeWrong],
    ["كلمة خطأ صُحّحت في الحال", r.selfFix === "ذلك الكتب لا ريب فيه هدى للمتقين", r.selfFix],
    ["كلمةٌ زائدة تبقى", /يعني/.test(r.added), r.added],
    ["ترتيبٌ خاطئ يبقى خطأ", r.order !== "ذلك الكتب لا ريب فيه هدى للمتقين", r.order],
    ["«الٓمٓ» قُرئت كلمةً «أَلَمْ» (0.36–0.45 ث): خطأ", r.muqWord.every((x) => x === false), JSON.stringify(r.muqWord)],
    ["«الٓمٓ» بأسماء حروفها (4 ث): صحيحة", r.muqLetters === true, String(r.muqLetters)],
    ["موضع الحروف بعد البسملة، وآياتها", JSON.stringify(r.muqIndex) === "[4,true,false,true]", JSON.stringify(r.muqIndex)],
  ];
  let bad = 0;
  for (const [name, pass, info] of cases) { if (!pass) bad++; console.log(`${ok(pass)} ${name} — ${info}`); }
  if (errs.length) { bad++; console.log("✗ أخطاء JS:", errs.join(" | ")); }
  console.log(`\nفشل ${bad}`);
  process.exitCode = bad ? 1 : 0;
})();
