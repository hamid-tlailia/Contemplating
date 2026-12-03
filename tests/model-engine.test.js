// The Quran model as the recognition engine, end to end: the real model, a real
// recitation played into the microphone (--use-file-for-fake-audio-capture),
// and the app's own screens - the voice window and «سمِّع على الصفحة».
// Needs network for the first download (Hugging Face, jsDelivr) and ffmpeg.
const { chromium, ok, boot, reciterWav } = require("./lib.js");

const NET = { ignoreHTTPSErrors: true, permissions: ["microphone"] };
async function withMic(wav, fn) {
  const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${wav}%noloop`] });
  try { return await fn(browser); } finally { await browser.close(); }
}

const cases = {
  "الإعدادات: اختيار النموذج يُنزّله ويقول ذلك": async () => {
    const browser = await chromium.launch();
    const { page, errs } = await boot(browser, { ayahs: [[1, 1, 7]], ctxOptions: NET, fakeSR: false });
    const r = await page.evaluate(async () => {
      const wait = (ms) => new Promise((res) => setTimeout(res, ms));
      const field = document.getElementById("voice-engine-field");
      const sel = document.getElementById("voice-engine-select");
      const before = document.getElementById("voice-engine-note").textContent;
      sel.value = "model"; sel.dispatchEvent(new Event("change"));
      const notes = [];
      for (let i = 0; i < 120 && quranModel.state !== "ready" && quranModel.state !== "failed"; i++) { await wait(250); notes.push(document.getElementById("voice-engine-note").textContent); }
      return { shown: !field.classList.contains("hidden"), before, during: notes.find((n) => /يُنزَّل…/.test(n)) || "", after: document.getElementById("voice-engine-note").textContent,
        saved: JSON.parse(localStorage.getItem("tadabbur_state_v1")).voiceEngine, state: quranModel.state };
    });
    await browser.close();
    return { pass: r.shown && r.state === "ready" && r.saved === "model" && /جاهز/.test(r.after) && !errs.length,
      info: `ظاهر ${r.shown} · محفوظ «${r.saved}» · أثناءه «${r.during.slice(0, 40)}» · بعده «${r.after.slice(0, 30)}»${errs.length ? " · " + errs : ""}` };
  },

  "نافذة اختبار التسميع: آية الكرسي بصوت القارئ تنجح بالنموذج": async () => {
    const wav = reciterWav("rifai-2-255", "Hani_Rifai_192kbps", [[2, 255]], 1.5);
    if (!wav) return { pass: true, info: "تُخطّى: لا ffmpeg" };
    return withMic(wav, async (browser) => {
      const { page, errs } = await boot(browser, { ayahs: [[2, 255, 255]], ctxOptions: NET, fakeSR: false, state: { voiceEngine: "model" } });
      const r = await page.evaluate(async () => {
        const wait = (ms) => new Promise((res) => setTimeout(res, ms));
        await loadQuranModel();
        window.__cb = [];
        openVoiceModal(state.ayahs["2:255"].text, (a) => __cb.push(a), {});
        await wait(50);
        const kind = (() => { const r = createVoiceRecognitionInstance(); return r.constructor.name; })();
        document.getElementById("btn-voice-mic").click();
        const trace = []; let prev = -1, monotonic = true;
        for (let t = 0; t < 60; t++) {
          await wait(1000);
          const said = document.querySelectorAll("#voice-live-words .vl-said").length;
          if (said < prev) monotonic = false;
          prev = said; trace.push(said);
        }
        document.getElementById("btn-voice-mic").click();
        for (let i = 0; i < 40 && !document.querySelector(".voice-word-chip"); i++) await wait(250);
        const chips = [...document.querySelectorAll(".voice-word-chip")].map((c) => c.textContent).join(" ");
        const live = document.getElementById("voice-live-count").textContent;
        const heardBy = document.querySelector("#voice-heard .vh-label").textContent;
        // How far the model's one-pass transcript is from the ayah, in the
        // grace correction's own terms: one word wrong is a word to correct.
        const d = diffRecitation(state.ayahs["2:255"].text, chips);
        const slips = Math.max(d.result.filter((x) => !x.ok && !x.extra).length, d.extras);
        const wrong = d.result.filter((x) => !x.ok).map((x) => (x.extra ? "+" : "-") + x.word).join(" ");
        document.getElementById("btn-voice-verify").click();
        await wait(1200);
        return { kind, heardBy, slips, wrong, trace: trace.filter((_, i) => i % 6 === 5).join(","), monotonic, live, chips: chips.split(" ").length, cb: __cb, score: document.getElementById("voice-score-area").textContent.slice(0, 60) };
      });
      // The model is right about almost every word, not every one, every
      // time: its reading of the same audio moves by a word now and then.
      // Passing outright, or one word from it, is what it does.
      return { pass: r.kind === "QuranModelRecognition" && /نموذج التلاوة/.test(r.heardBy) && r.monotonic && /50 \/ 50/.test(r.live) && r.slips <= 1 && (r.slips || r.cb[0] === 100) && !errs.length,
        info: `${r.kind} · «${r.heardBy}» · مباشر [${r.trace}] ثابت ${r.monotonic} · «${r.live}» · ${r.chips} كلمة · أخطاء ${r.slips}${r.wrong ? ` (${r.wrong})` : ""} · نجح ${JSON.stringify(r.cb)}${errs.length ? " · " + errs : ""}` };
    });
  },

  "نافذة اختبار التسميع: تلاوةٌ طويلة (الفاتحة ثم آية الكرسي) تُفكّ قطعًا عند الوقفات": async () => {
    const refs = [[1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7], [2, 255]];
    const wav = reciterWav("rifai-fatiha-kursi", "Hani_Rifai_192kbps", refs, 1.0);
    if (!wav) return { pass: true, info: "تُخطّى: لا ffmpeg" };
    return withMic(wav, async (browser) => {
      const { page, errs } = await boot(browser, { ayahs: [[1, 1, 7], [2, 255, 255]], ctxOptions: NET, fakeSR: false, state: { voiceEngine: "model" } });
      const r = await page.evaluate(async (refs) => {
        const wait = (ms) => new Promise((res) => setTimeout(res, ms));
        await loadQuranModel();
        const text = refs.map(([s, a]) => state.ayahs[`${s}:${a}`].text).join(" ");
        window.__cb = [];
        openVoiceModal(text, (a) => __cb.push(a), {});
        await wait(50);
        let pieces = 0;
        const real = window.quranModelDecodeLong;
        window.quranModelDecodeLong = async (...a) => { const o = await real(...a); pieces = o.pieces || 1; return o; };
        document.getElementById("btn-voice-mic").click();
        await wait(100000);
        document.getElementById("btn-voice-mic").click();
        for (let i = 0; i < 80 && !document.querySelector(".voice-word-chip"); i++) await wait(250);
        const chips = [...document.querySelectorAll(".voice-word-chip")].map((c) => c.textContent).join(" ");
        const d = diffRecitation(text, chips);
        const slips = Math.max(d.result.filter((x) => !x.ok && !x.extra).length, d.extras);
        const wrong = d.result.filter((x) => !x.ok).map((x) => (x.extra ? "+" : "-") + x.word).join(" ");
        return { words: quranWords(text).length, pieces, slips, wrong, live: document.getElementById("voice-live-count").textContent };
      }, refs);
      return { pass: r.pieces > 1 && r.slips <= 2 && !errs.length,
        info: `${r.words} كلمة · ${r.pieces} قطعة · «${r.live}» · أخطاء ${r.slips}${r.wrong ? ` (${r.wrong})` : ""}${errs.length ? " · " + errs : ""}` };
    });
  },

  "«سمِّع على الصفحة»: الفاتحة كاملة بالنموذج بلا تعثّر": async () => {
    const wav = reciterWav("rifai-fatiha", "Hani_Rifai_192kbps", [1, 2, 3, 4, 5, 6, 7].map((n) => [1, n]), 0.9);
    if (!wav) return { pass: true, info: "تُخطّى: لا ffmpeg" };
    return withMic(wav, async (browser) => {
      const { page, errs } = await boot(browser, { ayahs: [[1, 1, 7]], ctxOptions: NET, fakeSR: false, state: { voiceEngine: "model" } });
      const r = await page.evaluate(async () => {
        const wait = (ms) => new Promise((res) => setTimeout(res, ms));
        await loadQuranModel();
        switchTab("review"); await wait(200);
        openReciteSession({ kind: "surah", surah: 1, from: 1, to: 7 }); await wait(300);
        document.getElementById("btn-recite-start").click(); await wait(200);
        document.getElementById("btn-recite-mic").click();
        const trace = [];
        for (let t = 0; t < 55 && recitePointer < reciteFlat.length; t++) { await wait(1000); if (t % 5 === 4) trace.push(recitePointer); }
        // The last ayah is listened to once the reciter stops after it, and
        // then the page ends: a moment, not at once.
        for (let t = 0; t < 60 && document.getElementById("recite-summary").classList.contains("hidden"); t++) await wait(200);
        const done = !document.getElementById("recite-summary").classList.contains("hidden");
        return { pointer: recitePointer, total: reciteFlat.length, stumbles: [...reciteStumbles].map((i) => reciteFlat[i].w), trace: trace.join(","), done,
          alert: document.getElementById("recite-alert").textContent };
      });
      return { pass: r.pointer === r.total && !r.stumbles.length && r.done && !errs.length,
        info: `المؤشّر ${r.pointer}/${r.total} [${r.trace}] · المُعلَّم ${JSON.stringify(r.stumbles)} · الملخّص ${r.done}${r.alert ? ` · «${r.alert}»` : ""}${errs.length ? " · " + errs : ""}` };
    });
  },

  "بلا اختيار: نموذج التلاوة هو المحرّك، والتنزيل الأوّل يُقال في النافذة، وإن تعذّر سمع المتصفّح التسجيلَ نفسه": async () => {
    const browser = await chromium.launch();
    // Nothing chosen (voiceEngine unset), and the fake browser engine there to fall back on.
    const { page, errs } = await boot(browser, { ayahs: [[1, 1, 7]], ctxOptions: NET, state: { voiceEngine: null } });
    const r = await page.evaluate(async () => {
      const wait = (ms) => new Promise((res) => setTimeout(res, ms));
      const engine = voiceEngine(), kind = createVoiceRecognitionInstance().constructor.name;
      const select = document.getElementById("voice-engine-select").value;
      const preloaded = quranModel.state; // the default engine: its download begins as the app opens
      window.__cb = [];
      openVoiceModal("قُلْ هُوَ ٱللَّهُ أَحَدٌ", (a) => __cb.push(a), {});
      await wait(50);
      document.getElementById("btn-voice-mic").click();
      const notes = [];
      for (let i = 0; i < 80 && quranModel.state !== "ready"; i++) { await wait(100); notes.push(document.getElementById("voice-status-text").textContent); }
      return { engine, kind, select, preloaded, during: notes.find((n) => /يُنزَّل نموذج التلاوة/.test(n)) || "", state: quranModel.state };
    });
    // The same with the download refused: the browser's engine takes the recording over.
    const { page: p2, errs: e2 } = await boot(browser, { ayahs: [[1, 1, 7]], ctxOptions: NET, state: { voiceEngine: null }, block: [/huggingface\.co/] });
    const f = await p2.evaluate(async () => {
      const wait = (ms) => new Promise((res) => setTimeout(res, ms));
      window.__cb = [];
      openVoiceModal("قُلْ هُوَ ٱللَّهُ أَحَدٌ", (a) => __cb.push(a), {});
      await wait(50);
      document.getElementById("btn-voice-mic").click();
      for (let i = 0; i < 100 && !(window.__sr && voiceModalRecognition === window.__sr); i++) await wait(100);
      const status = document.getElementById("voice-status-text").textContent;
      __final("قل هو الله احد"); await wait(30);
      document.getElementById("btn-voice-mic").click(); await wait(150);
      document.getElementById("btn-voice-verify").click(); await wait(1100);
      return { status, state: quranModel.state, cb: __cb };
    });
    await browser.close();
    const unrelated = [...errs, ...e2].filter((e) => !/huggingface|ERR_FAILED|Failed to load resource/.test(e));
    return { pass: r.engine === "model" && r.kind === "QuranModelRecognition" && r.select === "model" && ["idle", "loading", "ready"].includes(r.preloaded) && (/٪/.test(r.during) || r.preloaded === "ready") && r.state === "ready" &&
      f.state === "failed" && /محرّك المتصفّح/.test(f.status) && f.cb[0] === 100 && !unrelated.length,
      info: `المحرّك ${r.engine} (${r.kind}) · الإعدادات «${r.select}» · قبل التسميع ${r.preloaded} · «${r.during.slice(0, 50)}» — تعذّر: «${f.status.slice(0, 45)}» · نجح ${JSON.stringify(f.cb)}${unrelated.length ? " · " + unrelated : ""}` };
  },

  "تعذّر التنزيل: يُسمَّع بمحرّك المتصفّح ويقول ذلك": async () => {
    const browser = await chromium.launch();
    // Blocked before the model is chosen, so nothing can have loaded it first.
    const { page, errs } = await boot(browser, { ayahs: [[1, 1, 7]], ctxOptions: NET });
    await page.route(/huggingface\.co/, (r) => r.abort());
    const r = await page.evaluate(async () => {
      const wait = (ms) => new Promise((res) => setTimeout(res, ms));
      const sel = document.getElementById("voice-engine-select");
      sel.value = "model"; sel.dispatchEvent(new Event("change"));
      let failed = false; try { await loadQuranModel(); } catch (e) { failed = true; }
      renderVoiceEngineNote();
      const kind = createVoiceRecognitionInstance().constructor.name;
      // And the window still hears, through the browser's engine.
      window.__cb = [];
      openVoiceModal("قُلْ هُوَ ٱللَّهُ أَحَدٌ", (a) => __cb.push(a), {}); await wait(50);
      document.getElementById("btn-voice-mic").click(); await wait(60);
      __final("قل هو الله احد"); await wait(30);
      document.getElementById("btn-voice-mic").click(); await wait(100);
      document.getElementById("btn-voice-verify").click(); await wait(1100);
      return { failed, state: quranModel.state, kind, note: document.getElementById("voice-engine-note").textContent, cb: __cb };
    });
    await browser.close();
    const unrelated = errs.filter((e) => !/huggingface|ERR_FAILED|Failed to load resource/.test(e));
    return { pass: r.failed && r.state === "failed" && r.kind !== "QuranModelRecognition" && /تعذّر/.test(r.note) && r.cb[0] === 100 && !unrelated.length,
      info: `فشل ${r.failed} · المحرّك ${r.kind || "SpeechRecognition"} · «${r.note.slice(0, 40)}» · نجح ${JSON.stringify(r.cb)}${unrelated.length ? " · " + unrelated : ""}` };
  },
};

(async () => {
  let bad = 0;
  const only = process.argv[2];
  for (const [name, fn] of Object.entries(cases)) {
    if (only && !name.includes(only)) continue;
    let r;
    try { r = await fn(); } catch (e) { r = { pass: false, info: "توقّف: " + e.message.split("\n")[0] }; }
    if (!r.pass) bad++;
    console.log(`${ok(r.pass)} ${name} — ${r.info}`);
  }
  console.log(`\nفشل ${bad}`);
  process.exitCode = bad ? 1 : 0;
})();
