// What the two models cost, as the app runs them (one thread each, in their
// own workers - the page itself never waits on them):
//   listening   quran-asr-tiny on an 8 s window, the live decode made every
//               QM_TICK while reciting;
//   lahn        tajweed-v2 hearing a 10 s breath and checking its words.
// And how often a live decode fits inside the tick. On a phone multiply by
// the phone's slowness against this machine (a mid-range Android is about
// 3-5 times slower per core). Run it alone: anything else on the machine
// slows the numbers.
//   node tests/perf.test.js
const { chromium, ok, boot } = require("./lib.js");

(async () => {
  const browser = await chromium.launch();
  const { page, errs } = await boot(browser, { ayahs: [[2, 255, 255]], surahs: [2], ctxOptions: { ignoreHTTPSErrors: true }, state: { voiceEngine: "model", harakatCheck: true } });
  page.setDefaultTimeout(0);
  const r = await page.evaluate(async () => {
    const rate = 16000;
    const t0 = performance.now(); await loadQuranModel(); const asrLoad = performance.now() - t0;
    const t1 = performance.now(); await loadHarakatModel(); const tajLoad = performance.now() - t1;
    const dec = await new AudioContext().decodeAudioData(await (await fetch("https://everyayah.com/data/Hani_Rifai_192kbps/002255.mp3")).arrayBuffer());
    const off = new OfflineAudioContext(1, Math.ceil(dec.duration * rate), rate);
    const src = off.createBufferSource(); src.buffer = dec; src.connect(off.destination); src.start();
    const audio = (await off.startRendering()).getChannelData(0).slice();
    const text = state.ayahs["2:255"].text;
    // Live windows: 8 s, from several places in the ayah.
    const live = [];
    for (let k = 0; k < 8; k++) {
      const a = Math.floor((audio.length - 8 * rate) * k / 7);
      const t = performance.now();
      await quranModelDecode(audio.slice(a, a + 8 * rate), text, undefined, true);
      live.push(performance.now() - t);
    }
    // A breath's lahn check: the first 10 s, its words.
    const breath = audio.slice(0, 10 * rate);
    const lahn = [];
    for (let k = 0; k < 3; k++) {
      const t = performance.now();
      await checkHarakat(breath, { surah: 2, ayah: 255, from: 0, to: 12 }, { freeEnds: true });
      lahn.push(performance.now() - t);
    }
    const full = performance.now(); await checkHarakat(audio, { surah: 2, ayah: 255 }); const fullMs = performance.now() - full;
    const sizes = {};
    for (const name of ["tadabbur-quran-model-v1", "tadabbur-tajweed-model-v1"]) {
      try { const c = await caches.open(name); let n = 0; for (const req of await c.keys()) n += (await (await c.match(req)).arrayBuffer()).byteLength; sizes[name] = n; } catch (e) { /* none */ }
    }
    return { asrLoad, tajLoad, live, lahn, fullMs, seconds: audio.length / rate, sizes, threads: self.crossOriginIsolated ? navigator.hardwareConcurrency : 1 };
  });
  await browser.close();
  const med = (v) => v.slice().sort((a, b) => a - b)[v.length >> 1];
  const mb = (n) => (n / 1048576).toFixed(1);
  console.log(`تحميل: نموذج التلاوة ${Math.round(r.asrLoad)} م.ث · نموذج اللحن ${Math.round(r.tajLoad)} م.ث (من الذاكرة المؤقتة إن نُزّلا من قبل)`);
  console.log(`الحجم: ${Object.entries(r.sizes).map(([k, v]) => `${k.replace("tadabbur-", "").replace("-v1", "")} ${mb(v)} م.ب`).join(" · ")}`);
  console.log(`الاستماع: نافذة 8 ث تُفكّ في ${Math.round(med(r.live))} م.ث (أقصى ${Math.round(Math.max(...r.live))}) — كلّ ${350} م.ث يُطلب واحدة`);
  console.log(`اللحن: نَفَسٌ من 10 ث يُفحص في ${Math.round(med(r.lahn))} م.ث · آية الكرسي كاملة (${r.seconds.toFixed(0)} ث) في ${Math.round(r.fullMs)} م.ث`);
  const fits = med(r.live) < 350;
  console.log(`على هذا الجهاز تتّسع النافذة للتحديث: ${fits ? "نعم" : "لا — يُفكّ ما استطاع، ولا يتراكم"} · خيوط ${r.threads}`);
  if (errs.length) console.log("✗ أخطاء JS:", errs.join(" | "));
  console.log(`\n${ok(!errs.length)}`);
  process.exitCode = errs.length ? 1 : 0;
})();
