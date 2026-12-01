// المسارات الحقيقية عبر أزرارها: جولة التسميع في الحفظ (نجاحا وإخفاقا)، واختبار التسميع في المراجعة.
// على الإصدارين: الحالة المحفوظة وما يظهر بعدها متطابقان.
const { chromium, ok, boot } = require("./lib.js");
const { words } = require("./voice-cases.js");
const W = words(2, 2);
const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const FLOWS = {
  "الحفظ: تسميعٌ صحيح يُتمّ الجولة": { learn: true, said: W },
  "الحفظ: كلمتان ناقصتان تُعيدان الجولة": { learn: true, said: W.filter((_, k) => k !== 2 && k !== 4) },
  "المراجعة: التسميع يقترح الدرجة": { review: true, said: W },
  "المراجعة: تسميعٌ ناقص يعرض «تابع إلى التقييم»": { review: true, said: W.slice(0, 4) },
};
async function run(browser, port, f) {
  const state = f.learn
    ? { learningPointer: { surah: 2, ayah: 2 }, autoVaryModes: false }
    : {};
  const { page, ctx, errs } = await boot(browser, { port, ayahs: [[2, 1, 1]], surahs: [2], state });
  const r = await page.evaluate(async ([f, today]) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    if (f.review) {
      // One ayah due today.
      const d = await fetchSurahAyahs(2);
      state.ayahs["2:2"] = { ...state.ayahs["2:1"], ayah: 2, text: d[1].text, due: today, globalNumber: d[1].number };
      delete state.ayahs["2:1"];
      saveState();
      switchTab("review"); await wait(500);
      const vis = (el) => el && el.offsetParent !== null;
      const start = [...document.querySelectorAll("#tab-review button")].find((b) => vis(b) && b.textContent.trim() === "مراجعة");
      if (start) start.click();
      await wait(500);
      document.getElementById("btn-review-voice").click();
    } else {
      switchTab("learn"); await wait(800);
      document.querySelector('.mode-btn[data-mode="voice"]').click(); await wait(200);
      document.getElementById("btn-voice-round-start").click();
    }
    await wait(100);
    const open = !document.getElementById("voice-modal-overlay").classList.contains("modal-closed");
    document.getElementById("btn-voice-mic").click(); await wait(40);
    for (let k = 1; k <= f.said.length; k++) { __interim(f.said.slice(0, k).join(" ")); await wait(5); }
    __final(f.said.join(" ")); await wait(30);
    document.getElementById("btn-voice-mic").click(); await wait(60);
    document.getElementById("btn-voice-verify").click(); await wait(1200);
    // The grace correction offered on one slip, then the way out.
    if (document.querySelector(".vr-fix")) { document.getElementById("btn-voice-verify").click(); await wait(1200); }
    const again = document.querySelector(".vr-again");
    if (again) { again.click(); await wait(400); }
    const go = [...document.querySelectorAll("#voice-score-area .btn")].find((b) => /التقييم/.test(b.textContent));
    const hasGo = !!go;
    if (go) { go.click(); await wait(400); }
    const it = state.ayahs["2:2"] || {};
    return {
      opened: open, closed: document.getElementById("voice-modal-overlay").classList.contains("modal-closed"),
      roundStreak: it.roundStreak, stage: it.learningStage, due: it.due, interval: it.interval,
      suggestion: (document.getElementById("grade-suggestion") || {}).textContent || "",
      gradeShown: !!document.getElementById("grade-controls") && !document.getElementById("grade-controls").classList.contains("hidden"),
      hasGo, roundInfo: (document.getElementById("learn-round-info") || {}).textContent || "",
    };
  }, [f, today]);
  await ctx.close();
  return { ...r, errs };
}
(async () => {
  const browser = await chromium.launch();
  let bad = 0;
  for (const [name, f] of Object.entries(FLOWS)) {
    const [a, b] = await Promise.all([run(browser, 9192, f), run(browser, 9191, f)]);
    const same = JSON.stringify(a) === JSON.stringify(b) && !a.errs.length && a.opened;
    if (!same) bad++;
    const shown = f.learn ? `الجولات ${b.roundStreak} · «${b.roundInfo}»` : `${b.suggestion || "—"}${b.hasGo ? " · «تابع إلى التقييم»" : ""} · أزرار التقييم ${b.gradeShown}`;
    console.log(`${ok(same)} ${name} → ${shown}`);
    if (!same) console.log("   قبل:", JSON.stringify(a), "\n   بعد:", JSON.stringify(b));
  }
  console.log(`\nاختلافات ${bad}`);
  await browser.close();
  process.exitCode = bad ? 1 : 0;
})();
