// الحكم النهائي لا يتغيّر: الإصدار السابق والجديد على القراءة نفسها - الشرائح، ونتيجة «تحقق»، والاستدعاءات.
const { chromium, ok, boot } = require("./lib.js");
const { CASES } = require("./voice-cases.js");
const MODES = [
  ["تعلّم (onFail)", { onFail: true }],
  ["مراجعة (continueOnLowAccuracy)", { continueOnLowAccuracy: true }],
  ["إكمال الآية في الاستماع (الاثنان)", { continueOnLowAccuracy: true, onFail: true }],
];
async function run(browser, port, c, mode) {
  const { page, ctx, errs } = await boot(browser, { port, ayahs: [[2, 1, 5]] });
  const r = await page.evaluate(async ([c, mode]) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    window.__cb = [];
    openVoiceModal(c.text, (acc) => window.__cb.push(["ok", acc]), {
      continueOnLowAccuracy: !!mode.continueOnLowAccuracy,
      onFail: mode.onFail ? (acc, notes) => window.__cb.push(["fail", acc, notes]) : null,
    });
    await wait(50);
    document.getElementById("btn-voice-mic").click(); await wait(40);
    for (const [k, t] of c.steps) {
      if (k === "i") window.__interim(t); else if (k === "f") window.__final(t); else if (k === "end") window.__end(); else await wait(t);
      await wait(5);
    }
    await wait(60);
    document.getElementById("btn-voice-mic").click(); await wait(60);
    const chips = [...document.querySelectorAll(".voice-word-chip")].map((x) => x.textContent).join(" ");
    const verify = document.getElementById("btn-voice-verify");
    if (chips) verify.click();
    await wait(1100);   // the success callback waits 900ms
    const score = document.getElementById("voice-score-area").textContent.replace(/\s+/g, " ").trim();
    const actions = !document.getElementById("voice-modal-actions").classList.contains("hidden");
    // The grace correction: a second «تحقق» with the chips as they are.
    let second = null;
    if (actions && chips && document.querySelector(".vr-fix")) {
      verify.click(); await wait(1100);
      second = { score: document.getElementById("voice-score-area").textContent.replace(/\s+/g, " ").trim(), cb: JSON.stringify(window.__cb) };
    }
    return { chips, score, actions, cb: JSON.stringify(window.__cb), second, open: !document.getElementById("voice-modal-overlay").classList.contains("modal-closed") };
  }, [c, mode]);
  await ctx.close();
  return { ...r, errs };
}
(async () => {
  const browser = await chromium.launch();
  let bad = 0;
  for (const c of CASES) for (const [label, mode] of MODES) {
    const [a, b] = await Promise.all([run(browser, 9192, c, mode), run(browser, 9191, c, mode)]);
    const same = JSON.stringify({ ...a, errs: 0 }) === JSON.stringify({ ...b, errs: 0 }) && !a.errs.length && !b.errs.length;
    if (!same) bad++;
    console.log(`${ok(same)} [${c.id}] ${c.name} · ${label} → ${b.cb === "[]" ? "لا استدعاء" : b.cb}`);
    if (!same) console.log("   قبل:", JSON.stringify(a), "\n   بعد:", JSON.stringify(b));
  }
  console.log(`\nاختلافات ${bad}`);
  await browser.close();
  process.exitCode = bad ? 1 : 0;
})();
