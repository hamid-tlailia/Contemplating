// الميكروفون والنصّ الأصلي في نافذة «اختبار التسميع» - على الإصدارين: ما كان معطوبا وما صار.
const { chromium, ok, boot } = require("./lib.js");
const { ayah, words, breath } = require("./voice-cases.js");
const W = words(2, 2);
const T = ayah(2, 2);
const PORT = +(process.env.PORT || 9191);
const tests = {
  "١٠ إيقافٌ ثمّ إعادة تسجيل: المحاولة الأولى محفوظة": async ([T, W, b1, b2]) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const play = async (steps) => { for (const [k, t] of steps) { k === "i" ? __interim(t) : __final(t); await wait(5); } };
    openVoiceModal(T, () => {}, {}); await wait(50);
    document.getElementById("btn-voice-mic").click(); await wait(40); await play(b1);
    document.getElementById("btn-voice-mic").click(); await wait(60);
    const first = [...document.querySelectorAll(".voice-word-chip")].length;
    document.getElementById("btn-voice-retry").click(); await wait(40);
    const liveReset = document.querySelectorAll("#voice-live-words .vl-said").length;
    await play(b2);
    document.getElementById("btn-voice-mic").click(); await wait(60);
    const heard = document.getElementById("voice-heard");
    const details = heard && heard.querySelector("details");
    return { pass: first === 4 && liveReset === 0 && !!details && details.textContent.includes(W[3]) && heard.textContent.includes(W[6]),
      info: `الأولى ${first} كلمات · العرض بدأ من الصفر ${liveReset === 0} · المحاولة السابقة ظاهرة ${!!details}` };
  },
  "١١ رفضُ إذن الميكروفون ثمّ الضغط عليه يبدأ من جديد": async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    openVoiceModal("ذَٰلِكَ ٱلْكِتَٰبُ", () => {}, {}); await wait(50);
    document.getElementById("btn-voice-mic").click(); await wait(40);
    __error("not-allowed"); await wait(30);
    const msg = document.getElementById("voice-status-text").textContent;
    const idle = !document.getElementById("btn-voice-mic").classList.contains("listening");
    const n = __srs.length;
    document.getElementById("btn-voice-mic").click(); await wait(60);
    const restarted = __srs.length === n + 1 && document.getElementById("btn-voice-mic").classList.contains("listening");
    return { pass: idle && /not-allowed/.test(msg) && restarted, info: `توقّف ${idle} · رسالة ${/not-allowed/.test(msg)} · الضغط بعدها يبدأ ${restarted}` };
  },
  "١٢أ start() يرمي مرّتين بعد وقفة: يعود يستمع": async ([T, W]) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    openVoiceModal(T, () => {}, {}); await wait(50);
    document.getElementById("btn-voice-mic").click(); await wait(40);
    __final(W.slice(0, 3).join(" ")); await wait(10);
    __throwNext = 2; __end(); await wait(1500);
    const green = document.getElementById("btn-voice-mic").classList.contains("listening");
    __final(W.slice(3).join(" ")); await wait(20);
    document.getElementById("btn-voice-mic").click(); await wait(60);
    const chips = [...document.querySelectorAll(".voice-word-chip")].length;
    return { pass: green && chips === 7, info: `أخضر ${green} · الكلمات ${chips}/7` };
  },
  "١٢ب محرّكٌ لا يفتح الميكروفون: يُستبدل وما سُمع قبله باقٍ": async ([T, W]) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    openVoiceModal(T, () => {}, {}); await wait(50);
    document.getElementById("btn-voice-mic").click(); await wait(40);
    __final(W.slice(0, 4).join(" ")); await wait(10);
    __deaf = true; const n = __srs.length; __end(); await wait(7200); __deaf = false; await wait(6800);
    const replaced = __srs.length - n, green = document.getElementById("btn-voice-mic").classList.contains("listening");
    __final(W.slice(4).join(" ")); await wait(20);
    const live = document.getElementById("voice-live-count") ? document.getElementById("voice-live-count").textContent : "";
    document.getElementById("btn-voice-mic").click(); await wait(60);
    const chips = [...document.querySelectorAll(".voice-word-chip")].map((c) => c.textContent);
    return { pass: replaced >= 1 && green && chips.length === 7, info: `استُبدل ${replaced} · أخضر ${green} · الكلمات ${chips.length}/7 · «${live}»` };
  },
  "١٢ج عطلٌ دائم: يتوقّف ويقول ذلك، لا يدور بلا نهاية": async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    openVoiceModal("ذَٰلِكَ ٱلْكِتَٰبُ", () => {}, {}); await wait(50);
    __throwNext = 1000;
    document.getElementById("btn-voice-mic").click(); await wait(9000);
    const n = __srs.length; await wait(2000);
    const idle = !document.getElementById("btn-voice-mic").classList.contains("listening");
    const msg = document.getElementById("voice-status-text").textContent;
    __throwNext = 0;
    return { pass: idle && n <= 5 && __srs.length === n && /تعذّر/.test(msg), info: `محرّكات ${n} ثمّ ثابتة ${__srs.length === n} · متوقّف ${idle} · «${msg}»` };
  },
  "مستمعٌ واحدٌ فقط: ضغطٌ ثانٍ أثناء إعادة المحاولة": async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    openVoiceModal("ذَٰلِكَ ٱلْكِتَٰبُ", () => {}, {}); await wait(50);
    __throwNext = 1;
    document.getElementById("btn-voice-mic").click(); await wait(20);
    document.getElementById("btn-voice-mic").click(); await wait(1500);
    const live = __srs.filter((r) => r.onresult && r.starts > 0);
    return { pass: live.length <= 1, info: `مستمعون أحياء ${live.length} من ${__srs.length}` };
  },
  "الإغلاق يُلغي كلّ إعادة تشغيلٍ معلّقة": async ([T, W]) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    openVoiceModal(T, () => {}, {}); await wait(50);
    document.getElementById("btn-voice-mic").click(); await wait(40);
    __throwNext = 2; __end(); await wait(10);
    closeVoiceModal();
    const starts = __srs.reduce((n, r) => n + r.starts, 0), inst = __srs.length;
    await wait(8000);
    const after = __srs.reduce((n, r) => n + r.starts, 0);
    return { pass: after === starts && __srs.length === inst, info: `تشغيلات بعد الإغلاق ${after - starts} · محرّكات جديدة ${__srs.length - inst}` };
  },
  "عدم اليقين: ثقةٌ منخفضة من المحرّك تُقال، ولا تُحتسب خطأ": async ([T, W]) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    openVoiceModal(T, () => {}, {}); await wait(50);
    document.getElementById("btn-voice-mic").click(); await wait(40);
    __final(W.slice(0, 4).join(" "), 0.92); await wait(10);
    const before = document.getElementById("voice-live-note");
    const sure = before && !before.classList.contains("vl-uncertain");
    __final(W.slice(4).join(" "), 0.31); await wait(10);
    const note = document.getElementById("voice-live-note");
    const unsure = note && note.classList.contains("vl-uncertain");
    const count = document.getElementById("voice-live-count").textContent;
    return { pass: sure && unsure && /7 \/ 7/.test(count) && !/تجاوز/.test(count), info: `واضح أوّلا ${sure} · ثمّ «${note && note.textContent}» · «${count}»` };
  },
  "١٣ تصحيحٌ يدويّ: ينجح، والمسموع الأصليّ ظاهر": async ([T, W]) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    window.__cb = [];
    openVoiceModal(T, (a) => __cb.push(a), {}); await wait(50);
    document.getElementById("btn-voice-mic").click(); await wait(40);
    const said = W.map((w, k) => (k === 3 ? "الناس" : w));
    for (let k = 1; k <= said.length; k++) { __interim(said.slice(0, k).join(" ")); await wait(5); }
    __final(said.join(" ")); await wait(20);
    document.getElementById("btn-voice-mic").click(); await wait(60);
    const chip = [...document.querySelectorAll(".voice-word-chip")].find((c) => c.textContent === "الناس");
    chip.textContent = W[3];
    document.getElementById("btn-voice-verify").click(); await wait(1100);
    const heard = document.getElementById("voice-heard");
    const t = heard ? heard.textContent : "";
    return { pass: __cb[0] === 100 && t.includes("الناس") && t.includes("صُحِّح") && t.includes("ما سمعه محرّك المتصفّح"), info: `نجح ${JSON.stringify(__cb)} · المسموع «${t.slice(0, 90)}»` };
  },
};
(async () => {
  const browser = await chromium.launch();
  let bad = 0;
  const only = process.argv[2];
  await Promise.all(Object.entries(tests).filter(([n]) => !only || n.includes(only)).map(async ([name, fn]) => {
    const { page, ctx, errs } = await boot(browser, { port: PORT, ayahs: [[2, 1, 5]] });
    let r;
    try { r = await page.evaluate(fn, [T, W, breath(W.slice(0, 4)), breath(W)]); } catch (e) { r = { pass: false, info: "توقّف: " + e.message.split("\n")[0] }; }
    if (errs.length) r.pass = false;
    if (!r.pass) bad++;
    console.log(`${ok(r.pass)} ${name} — ${r.info}${errs.length ? " · " + errs.join(";") : ""}`);
    await ctx.close();
  }));
  console.log(`\n${PORT === 9192 ? "الإصدار السابق" : "الإصدار الجديد"} · فشل ${bad}`);
  await browser.close();
  process.exitCode = bad ? 1 : 0;
})();
