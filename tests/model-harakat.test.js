// The lahn check (js/tajweed-worker.js) end to end - its calibration, every
// kind of error on six reciters, is tests/lahn-calibration.test.js.
// End to end, through the microphone and the voice window: a correct
// recitation passes as before; with a vowel of the reference changed, the
// window says which word and which vowel, and the grade does not move.
// Needs network for the models and the audio (Hugging Face, jsDelivr,
// everyayah.com) and ffmpeg for the microphone case.
const { chromium, ok, boot, reciterWav } = require("./lib.js");

const RECITERS = ["Hani_Rifai_192kbps", "Minshawy_Murattal_128kbps", "Khaalid_Abdullaah_al-Qahtaanee_192kbps"];
const REFS = [[1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7], [112, 1], [112, 2], [112, 3], [112, 4], [113, 2], [113, 3], [114, 2], [114, 4], [103, 2], [103, 3]];
const NET = { ignoreHTTPSErrors: true, permissions: ["microphone"] };

const cases = {
  "الإعدادات: الخيار يظهر مع نموذج التلاوة وحده، وتفعيله يُنزّل نموذج الحركات": async () => {
    const browser = await chromium.launch();
    const { page, errs } = await boot(browser, { ayahs: [[1, 1, 7]], ctxOptions: NET });
    const r = await page.evaluate(async () => {
      const wait = (ms) => new Promise((res) => setTimeout(res, ms));
      const field = document.getElementById("harakat-field"), box = document.getElementById("harakat-check");
      const sel = document.getElementById("voice-engine-select");
      const hiddenWithBrowser = field.classList.contains("hidden");
      sel.value = "model"; sel.dispatchEvent(new Event("change"));
      const shownWithModel = !field.classList.contains("hidden");
      box.checked = true; box.dispatchEvent(new Event("change"));
      for (let i = 0; i < 160 && harakatModel.state !== "ready" && harakatModel.state !== "failed"; i++) await wait(250);
      return { hiddenWithBrowser, shownWithModel, state: harakatModel.state, note: document.getElementById("harakat-note").textContent,
        saved: JSON.parse(localStorage.getItem("tadabbur_state_v1")).harakatCheck };
    });
    await browser.close();
    return { pass: r.hiddenWithBrowser && r.shownWithModel && r.state === "ready" && r.saved === true && /جاهز/.test(r.note) && !errs.length,
      info: `مخفيّ مع المتصفّح ${r.hiddenWithBrowser} · ظاهر مع النموذج ${r.shownWithModel} · ${r.state} · «${r.note.slice(0, 30)}» · محفوظ ${r.saved}${errs.length ? " · " + errs : ""}` };
  },

  "نافذة اختبار التسميع: تسميعٌ صحيح ينجح كما كان، وحركةٌ مُبدلة تُذكر ولا تمسّ الدرجة": async () => {
    const wav = reciterWav("rifai-1-2", "Hani_Rifai_192kbps", [[1, 2]], 1.0);
    if (!wav) return { pass: true, info: "تُخطّى: لا ffmpeg" };
    const run = (change) => (async () => {
      const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${wav}%noloop`] });
      try {
        const { page, errs } = await boot(browser, { ayahs: [[1, 1, 7]], ctxOptions: NET, fakeSR: false, state: { voiceEngine: "model", harakatCheck: true } });
        const r = await page.evaluate(async (change) => {
          const wait = (ms) => new Promise((res) => setTimeout(res, ms));
          await loadQuranModel(); await loadHarakatModel();
          const real = await loadPhonetic(1);
          let changedAt = null;
          if (change) {
            // ٱلْحَمْدُ: its first fatha (on the ح) made a damma in the reference.
            const [script, flat] = real.a["2"];
            const p = script.indexOf("َ", script.indexOf("ح"));
            changedAt = p;
            phoneticBySurah.set(1, Promise.resolve({ ...real, a: { ...real.a, "2": [script.slice(0, p) + "ُ" + script.slice(p + 1), flat] } }));
          }
          window.__cb = [];
          openVoiceModal(state.ayahs["1:2"].text, (a) => __cb.push(a), { ref: { surah: 1, ayah: 2 } });
          await wait(50);
          document.getElementById("btn-voice-mic").click();
          await wait(9000);
          document.getElementById("btn-voice-mic").click();
          for (let i = 0; i < 60 && !document.querySelector(".voice-word-chip"); i++) await wait(250);
          document.getElementById("btn-voice-verify").click();
          for (let i = 0; i < 80 && /يُفحص/.test(document.getElementById("voice-score-area").textContent); i++) await wait(250);
          await wait(1500);
          const area = document.getElementById("voice-score-area");
          return { changedAt, score: (area.querySelector(".vr-score") || {}).textContent || "", harakat: (document.querySelector("#voice-modal-overlay .vr-harakat") || {}).textContent || "",
            marked: [...area.querySelectorAll(".vr-word.harakat")].map((e) => e.textContent), cb: __cb,
            open: !document.getElementById("voice-modal-overlay").classList.contains("modal-closed"),
            page: !document.getElementById("voice-lahn-page").classList.contains("hidden"),
            next: !![...document.querySelectorAll("#voice-lahn-page button")].find((b) => b.textContent === "تابع") };
        }, change);
        return { ...r, errs };
      } finally { await browser.close(); }
    })();
    const clean = await run(false), changed = await run(true);
    const pass = /100%/.test(clean.score) && /لم يُسمع فيها خطأ/.test(clean.harakat) && clean.cb[0] === 100 &&
      /100%/.test(changed.score) && /ٱلْحَمْدُ/.test(changed.harakat) && /مفتوحةً/.test(changed.harakat) && changed.marked.length === 1 && changed.open && changed.page && changed.next && !changed.cb.length && !clean.page &&
      !clean.errs.length && !changed.errs.length;
    return { pass, info: `صحيح: «${clean.score}» · «${clean.harakat.slice(0, 40)}» · نجح ${JSON.stringify(clean.cb)} — مُبدل: «${changed.score}» · «${changed.harakat.slice(0, 90)}» · مُعلَّم ${JSON.stringify(changed.marked)} · ينتظر «تابع» ${changed.next}${[...clean.errs, ...changed.errs].length ? " · " + [...clean.errs, ...changed.errs] : ""}` };
  },
};

cases["«سمِّع على الصفحة»: الحركات تُفحص آيةً آية، والحركة المُبدلة تُعلَّم وتُذكر، والحرف المُبدل يُوقف القراءة عند آيته"] = async () => {
  const wav = reciterWav("rifai-fatiha", "Hani_Rifai_192kbps", [1, 2, 3, 4, 5, 6, 7].map((n) => [1, n]), 0.9);
  if (!wav) return { pass: true, info: "تُخطّى: لا ffmpeg" };
  const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${wav}%noloop`] });
  try {
    const { page, errs } = await boot(browser, { ayahs: [[1, 1, 7]], ctxOptions: NET, fakeSR: false, state: { voiceEngine: "model", harakatCheck: true } });
    const r = await page.evaluate(async () => {
      const wait = (ms) => new Promise((res) => setTimeout(res, ms));
      await loadQuranModel(); await loadHarakatModel();
      // ٱلْحَمْدُ: the fatha on its ح made a damma in the reference.
      const real = await loadPhonetic(1);
      const [script, flat] = real.a["2"];
      const p = script.indexOf("َ", script.indexOf("ح"));
      // And ٱلصِّرَٰطَ: its ص (doubled) made a ز - «الزراط» is what the reference now says.
      const [s6, f6] = real.a["6"];
      phoneticBySurah.set(1, Promise.resolve({ ...real, a: { ...real.a, "2": [script.slice(0, p) + "ُ" + script.slice(p + 1), flat], "6": [s6.replace("صص", "زز"), f6] } }));
      switchTab("review"); await wait(200);
      openReciteSession({ kind: "surah", surah: 1, from: 1, to: 7 }); await wait(300);
      document.getElementById("btn-recite-start").click(); await wait(200);
      // The microphone's first sample is the file's first: when each
      // correction is shown, against when its word ended in the audio.
      let t0 = null;
      const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (c) => { const st = await gum(c); t0 = performance.now(); return st; };
      document.getElementById("btn-recite-mic").click();
      // The correcting line, as the page is recited.
      const live = new Set(), shownAt = new Map();
      // The changed ص is a clear error (a letter for another): the page goes
      // back to the start of its ayah and holds there - the rest of the file
      // is refused - while the vowel is only pointed out. Ended by hand once
      // the file has played.
      let hold = null, alert = "";
      for (let t = 0; t < 1400 && document.getElementById("recite-summary").classList.contains("hidden"); t++) {
        await wait(50);
        const fx = document.getElementById("recite-fix");
        if (fx && !fx.classList.contains("hidden")) live.add(fx.textContent);
        for (const h of reciteHarakat) if (h.sure && !shownAt.has(h) && t0 != null) shownAt.set(h, (performance.now() - t0) / 1000);
        if (reciteHold) { hold = reciteHold.ai; alert = document.getElementById("recite-alert").textContent; }
        if (reciteHold && t0 != null && performance.now() - t0 > 40000) { finishRecitePage(); break; }
      }
      const delays = [...shownAt].map(([h, at]) => h.clip ? +(at - (h.at + (h.clip.t1 - h.clip.t0))).toFixed(2) : null).filter((x) => x != null);
      for (let t = 0; t < 30 && !document.querySelector(".recite-harakat-list"); t++) await wait(500);
      const marked = [...document.querySelectorAll(".recite-slot.recite-harakat")].map((el) => reciteFlat[reciteSlotEls.indexOf(el)].w);
      return { hold, alert, done: !document.getElementById("recite-summary").classList.contains("hidden"), stumbles: reciteStumbles.size, checked: reciteChecked === reciteFlat.length ? 7 : reciteChecked, marked, live: [...live],
        verified: reciteVerified.size, total: reciteFlat.length, delays,
        save: (() => { const b = document.querySelector("#recite-summary .save-recording"); return b ? reciteLastRecording.samples.length / 16000 : 0; })(),
        want: [quranWords(state.ayahs["1:2"].text)[0]],
        summary: (document.querySelector(".recite-harakat-list") || {}).textContent || "" };
    });
    const liveText = r.live.join(" | ");
    // Checked breath by breath, every word; the words said right verified (green).
    // Held at ayah 6 (index 5), what came before it checked and verified.
    return { pass: r.done && r.hold === 5 && /أعِد الآية 6/.test(r.alert) && /الصاد/.test(r.alert) && r.save > 20 && !r.stumbles && r.verified >= 13 &&
        JSON.stringify(r.marked) === JSON.stringify(r.want) && /مفتوحةً/.test(r.summary) &&
        /الصاد «ص» مكان الزاي «ز»/.test(r.summary) && /لم يُصحَّح/.test(r.summary) && /ٱلْحَمْدُ/.test(liveText) && !errs.length,
      info: `أُوقفت عند ${r.hold == null ? "—" : `الآية ${r.hold + 1}`} · انتهت ${r.done} · تعثّر ${r.stumbles} · فُحص ${r.checked === 7 ? "كلّ الكلمات" : r.checked} · تحقّقت ${r.verified}/${r.total} · تسجيلٌ يُحفظ ${r.save.toFixed(0)} ث · التنبيه بعد نهاية الكلمة بـ ${JSON.stringify(r.delays)} ث · مُعلَّم ${JSON.stringify(r.marked)} · «${r.summary.replace(/\s+/g, " ").slice(0, 160)}» · في حينه: «${liveText.slice(0, 160)}»${errs.length ? " · " + errs : ""}` };
  } finally { await browser.close(); }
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
