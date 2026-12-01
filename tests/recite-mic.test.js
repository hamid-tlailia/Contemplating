// ميكروفون صفحة «سمِّع على الصفحة» بعد توحيد إعادة المحاولة: يعود بعد start() يرمي، يُستبدل إن صمت، ويتوقّف عند عطلٍ دائم.
const { chromium, ok, boot } = require("./lib.js");
(async () => {
  const browser = await chromium.launch();
  const { page, errs } = await boot(browser, { ayahs: [[1, 1, 7]] });
  const r = await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const mic = () => document.getElementById("btn-recite-mic");
    switchTab("review"); await wait(200);
    openReciteSession({ kind: "surah", surah: 1, from: 1, to: 7 }); await wait(300);
    document.getElementById("btn-recite-start").click(); await wait(200);
    mic().click(); await wait(60);
    __final("بسم الله الرحمن الرحيم"); await wait(20);
    __throwNext = 2; __end(); await wait(1500);
    const a = { green: /listening/.test(mic().className) };
    __final("الحمد لله رب العالمين"); await wait(20); a.pointer = recitePointer;
    __deaf = true; const n = __srs.length; __end(); await wait(7200); __deaf = false; await wait(6800);
    const b = { replaced: __srs.length - n, green: /listening/.test(mic().className) };
    __final("الرحمن الرحيم"); await wait(20); b.pointer = recitePointer;
    __throwNext = 1000; __end(); await wait(9000);
    const c = { n: __srs.length }; await wait(2000);
    c.stable = __srs.length === c.n; c.idle = !reciteListening; c.status = document.getElementById("recite-status").textContent;
    __throwNext = 0;
    return { a, b, c };
  });
  const p1 = r.a.green && r.a.pointer === 8, p2 = r.b.replaced >= 1 && r.b.green && r.b.pointer === 10, p3 = r.c.stable && r.c.idle && /تعذّر/.test(r.c.status);
  console.log(`${ok(p1)} start() يرمي مرّتين: أخضر ${r.a.green} · المؤشّر ${r.a.pointer}`);
  console.log(`${ok(p2)} محرّكٌ أصمّ: استُبدل ${r.b.replaced} · أخضر ${r.b.green} · المؤشّر ${r.b.pointer}`);
  console.log(`${ok(p3)} عطلٌ دائم: ثابت ${r.c.stable} · متوقّف ${r.c.idle} · «${r.c.status}»`);
  console.log("errors:", errs.length ? errs : "لا شيء ✓", "· فشل", !p1 + !p2 + !p3);
  await browser.close();
  process.exitCode = !p1 + !p2 + !p3 || errs.length ? 1 : 0;
})();
