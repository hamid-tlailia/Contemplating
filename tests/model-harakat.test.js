// The harakat check (js/tajweed-worker.js), measured the way it was
// calibrated: professional reciters' recitations of ayahs, checked
//   A  against their own phonetic reference - every vowel flagged is a false alarm;
//   B  against the reference with one vowel changed (fatha <-> damma <-> kasra)
//      - the audio now holds the "wrong" vowel, and it must be flagged, there.
// Then end to end, through the microphone and the voice window: a correct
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

  "المعايرة: قرّاءٌ صحيحون — إنذارٌ خاطئ نادر، والحركة المُبدلة تُلتقط": async () => {
    const browser = await chromium.launch();
    const surahs = [...new Set(REFS.map((r) => r[0]))];
    const { page, errs } = await boot(browser, { ayahs: [[1, 1, 7]], surahs, ctxOptions: NET, state: { voiceEngine: "model", harakatCheck: true } });
    const r = await page.evaluate(async ([reciters, refs]) => {
      await loadHarakatModel();
      const rate = 16000, V = ["َ", "ُ", "ِ"];
      let x = 11; const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
      const load = async (rec, s, a) => {
        const id = String(s).padStart(3, "0") + String(a).padStart(3, "0");
        const dec = await new AudioContext().decodeAudioData(await (await fetch(`https://everyayah.com/data/${rec}/${id}.mp3`)).arrayBuffer());
        const off = new OfflineAudioContext(1, Math.ceil(dec.duration * rate), rate);
        const src = off.createBufferSource(); src.buffer = dec; src.connect(off.destination); src.start();
        return (await off.startRendering()).getChannelData(0).slice();
      };
      const out = { judged: 0, falseFlags: [], tried: 0, caught: 0, missed: [], fitA: [], fitC: [], flaggedC: 0, judgedC: 0 };
      for (const rec of reciters) for (const [s, a] of refs) {
        const audio = await load(rec, s, a);
        const real = await loadPhonetic(s);
        const A = await checkHarakat(audio, { surah: s, ayah: a });
        if (!A) continue;
        out.fitA.push(A.fit);
        out.judged += A.judged;
        // C: the audio against another ayah's reference - not this text, so
        // nothing in it may be judged.
        const other = refs[(refs.findIndex((x) => x[0] === s && x[1] === a) + 1) % refs.length];
        const C = await checkHarakat(audio, { surah: other[0], ayah: other[1] });
        if (C) { out.fitC.push(C.fit); out.judgedC += C.judged; out.flaggedC += C.flags.length; }
        A.flags.forEach((f) => out.falseFlags.push(`${rec.split("_")[0]} ${s}:${a} w${f.word} ${f.letter}${f.want}→${f.heard} ${f.llr}`));
        // B: two vowels of this ayah's reference changed, one at a time.
        const [script, flat] = real.a[String(a)];
        const sites = [...script].map((c, p) => (V.includes(c) ? p : -1)).filter((p) => p >= 0 && p < script.length - 3);
        for (let k = 0; k < 2 && sites.length; k++) {
          const p = sites[Math.floor(rnd() * sites.length)];
          const others = V.filter((v) => v !== script[p]);
          const wrong = others[Math.floor(rnd() * 2)];
          const changed = { ...real, a: { ...real.a, [String(a)]: [script.slice(0, p) + wrong + script.slice(p + 1), flat] } };
          phoneticBySurah.set(s, Promise.resolve(changed));
          const B = await checkHarakat(audio, { surah: s, ayah: a });
          phoneticBySurah.set(s, Promise.resolve(real));
          if (!B) continue;
          // Only a vowel the check judges counts (not one at a stop).
          const words = []; for (let i = 0; i < flat.length / 2; i++) words.push([flat[2 * i], flat[2 * i + 1]]);
          const w = words.findIndex(([ws, we]) => ws <= p && p < we);
          if (w < 0) continue;
          const lastVowel = Math.max(...[...script.slice(words[w][0], words[w][1])].map((c, i) => (V.includes(c) ? words[w][0] + i : -1)));
          if (p === lastVowel) continue;
          out.tried++;
          const lo = Math.min(...words.filter(([ws]) => ws >= 0).map(([ws]) => ws));
          if (B.flags.some((f) => f.pos + lo === p && f.heard === script[p])) out.caught++;
          else out.missed.push(`${rec.split("_")[0]} ${s}:${a} p${p} ${script[p]}→${wrong}`);
        }
      }
      return out;
    }, [RECITERS, REFS]);
    await browser.close();
    const ffRate = r.falseFlags.length / Math.max(1, r.judged), catchRate = r.caught / Math.max(1, r.tried);
    // The lab's figures were 0.02 % and 98.7 %; a little room either way.
    const q = (v) => { v = v.filter((x) => x != null).sort((a, b) => a - b); return v.length ? `${v[0]}…${v[Math.floor(v.length / 2)]}…${v[v.length - 1]}` : "-"; };
    console.log(`   الملاءمة: الآية نفسها ${q(r.fitA)} · آيةٌ أخرى ${q(r.fitC)} (فُحص فيها ${r.judgedC}، ونُبّه ${r.flaggedC})`);
    return { pass: r.judged >= 400 && ffRate <= 0.005 && catchRate >= 0.9 && r.flaggedC === 0 && !errs.length,
      info: `حركات فُحصت ${r.judged} · إنذار خاطئ ${r.falseFlags.length} (${(ffRate * 100).toFixed(2)}٪)${r.falseFlags.length ? ` [${r.falseFlags.slice(0, 4).join(" | ")}]` : ""} · مُبدلة التُقطت ${r.caught}/${r.tried} (${(catchRate * 100).toFixed(1)}٪)${r.missed.length ? ` [فاتت: ${r.missed.slice(0, 4).join(" | ")}]` : ""}${errs.length ? " · " + errs : ""}` };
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
          for (let i = 0; i < 80 && /يُفحص الحركات/.test(document.getElementById("voice-score-area").textContent); i++) await wait(250);
          await wait(1500);
          const area = document.getElementById("voice-score-area");
          return { changedAt, score: (area.querySelector(".vr-score") || {}).textContent || "", harakat: (area.querySelector(".vr-harakat") || {}).textContent || "",
            marked: [...area.querySelectorAll(".vr-word.harakat")].map((e) => e.textContent), cb: __cb,
            open: !document.getElementById("voice-modal-overlay").classList.contains("modal-closed"),
            next: !![...area.querySelectorAll("button")].find((b) => b.textContent === "تابع") };
        }, change);
        return { ...r, errs };
      } finally { await browser.close(); }
    })();
    const clean = await run(false), changed = await run(true);
    const pass = /100%/.test(clean.score) && /لم يُسمع فيها خطأ/.test(clean.harakat) && clean.cb[0] === 100 &&
      /100%/.test(changed.score) && /ٱلْحَمْدُ/.test(changed.harakat) && /فتحة/.test(changed.harakat) && changed.marked.length === 1 && changed.open && changed.next && !changed.cb.length &&
      !clean.errs.length && !changed.errs.length;
    return { pass, info: `صحيح: «${clean.score}» · «${clean.harakat.slice(0, 40)}» · نجح ${JSON.stringify(clean.cb)} — مُبدل: «${changed.score}» · «${changed.harakat.slice(0, 90)}» · مُعلَّم ${JSON.stringify(changed.marked)} · ينتظر «تابع» ${changed.next}${[...clean.errs, ...changed.errs].length ? " · " + [...clean.errs, ...changed.errs] : ""}` };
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
