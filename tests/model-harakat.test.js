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
      const out = { judged: 0, falseFlags: [], tried: 0, caught: 0, missed: [], fitA: [], fitC: [], flaggedC: 0, judgedC: 0,
        droppedTried: 0, droppedCaught: 0, droppedMissed: [], judgedD: 0, flagsD: [],
        letters: 0, letterTried: 0, letterCaught: 0, letterMissed: [] };
      const CONFUSED = { "ص": "سز", "س": "صز", "ز": "ذس", "ض": "دظ", "ظ": "ذز", "ذ": "زد", "ط": "ت", "ت": "ط", "ث": "س", "ق": "ك", "ك": "ق", "ح": "ه", "ه": "ح", "ع": "ء" };
      const audios = new Map();
      for (const rec of reciters) for (const [s, a] of refs) {
        const audio = await load(rec, s, a);
        audios.set(`${rec} ${s}:${a}`, audio);
        const real = await loadPhonetic(s);
        // A first ayah is checked with al-Fatiha's basmala before it: its
        // positions come after the basmala's.
        const shift = a === 1 && s !== 1 ? (await loadPhonetic(1)).a["1"][0].length : 0;
        const A = await checkHarakat(audio, { surah: s, ayah: a });
        if (!A) continue;
        out.fitA.push(A.fit);
        out.judged += A.judged; out.letters += A.letters;
        // C: the audio against another ayah's reference - not this text, so
        // nothing in it may be judged.
        const other = refs[(refs.findIndex((x) => x[0] === s && x[1] === a) + 1) % refs.length];
        const C = await checkHarakat(audio, { surah: other[0], ayah: other[1] });
        if (C) { out.fitC.push(C.fit); out.judgedC += C.judged; out.flaggedC += C.flags.length; }
        A.flags.forEach((f) => out.falseFlags.push(`${rec.split("_")[0]} ${s}:${a} w${f.word} ${f.kind === "letter" ? "" : f.letter}${f.want}→${f.heard} ${f.llr}`));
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
          if (B.flags.some((f) => f.pos + lo === p + shift && f.heard === script[p])) out.caught++;
          else out.missed.push(`${rec.split("_")[0]} ${s}:${a} p${p} ${script[p]}→${wrong}`);
        }
        // B, dropped: a vowel the reference gains on a letter said with a
        // sukun - the audio now holds that vowel left out, and it must be
        // flagged as left out, there.
        const LETTER = /[ءبتثجحخدذرزسشصضطظعغفقكلمنهوي]/;
        const words = []; for (let i = 0; i < flat.length / 2; i++) words.push([flat[2 * i], flat[2 * i + 1]]);
        const sukun = [...script].map((c, q) => (LETTER.test(c) && LETTER.test(script[q + 1] || "") && script[q + 1] !== c ? q : -1))
          .filter((q) => q >= 0 && words.some(([ws, we]) => ws <= q && q + 1 < we - 1));
        if (sukun.length) {
          const q = sukun[Math.floor(rnd() * sukun.length)], v = V[Math.floor(rnd() * 3)];
          const moved = flat.map((x) => (x > q ? x + 1 : x));
          const changed = { ...real, a: { ...real.a, [String(a)]: [script.slice(0, q + 1) + v + script.slice(q + 1), moved] } };
          phoneticBySurah.set(s, Promise.resolve(changed));
          const B = await checkHarakat(audio, { surah: s, ayah: a });
          phoneticBySurah.set(s, Promise.resolve(real));
          if (B) {
            out.droppedTried++;
            const lo = Math.min(...words.filter(([ws]) => ws >= 0).map(([ws]) => ws));
            if (B.flags.some((f) => f.pos + lo === q + 1 + shift && f.heard === "")) out.droppedCaught++;
            else out.droppedMissed.push(`${rec.split("_")[0]} ${s}:${a} ${script.slice(q - 1, q + 2)}+${v}`);
          }
        }
      }
      // B, letters: one letter of the reference made one it is mistaken for
      // (ص→ز, as «الزراط») - the audio now holds the "wrong" letter, and it
      // must be flagged as that letter, there.
      for (const [key, audio] of audios) {
        const [rec, sa] = key.split(" "); const [s, a] = sa.split(":").map(Number);
        const real = await loadPhonetic(s);
        const shift = a === 1 && s !== 1 ? (await loadPhonetic(1)).a["1"][0].length : 0;
        const [script, flat] = real.a[String(a)];
        const words = []; for (let i = 0; i < flat.length / 2; i++) words.push([flat[2 * i], flat[2 * i + 1]]);
        const sites = [...script].map((c, q) => (CONFUSED[c] && script[q - 1] !== c && words.some(([ws, we]) => ws <= q && q < we) ? q : -1)).filter((q) => q >= 0);
        for (let k = 0; k < 2 && sites.length; k++) {
          const q = sites.splice(Math.floor(rnd() * sites.length), 1)[0];
          let z = q; while (script[z + 1] === script[q]) z++;
          const alts = CONFUSED[script[q]], c = alts[Math.floor(rnd() * alts.length)];
          const changed = { ...real, a: { ...real.a, [String(a)]: [script.slice(0, q) + c.repeat(z - q + 1) + script.slice(z + 1), flat] } };
          phoneticBySurah.set(s, Promise.resolve(changed));
          const B = await checkHarakat(audio, { surah: s, ayah: a });
          phoneticBySurah.set(s, Promise.resolve(real));
          if (!B) continue;
          out.letterTried++;
          const lo = Math.min(...words.filter(([ws]) => ws >= 0).map(([ws]) => ws));
          if (B.flags.some((f) => f.kind === "letter" && f.pos + lo === q + shift && f.heard === script[q])) out.letterCaught++;
          else out.letterMissed.push(`${rec.split("_")[0]} ${s}:${a} ${script[q]}→${c}`);
        }
      }
      // D: an ayah found inside a stretch that also holds the end of the one
      // before and the start of the one after (as «سمِّع على الصفحة» hears it):
      // the same ayah, judged the same.
      for (const rec of reciters) for (let i = 1; i + 1 < refs.length; i++) {
        const [p, c, n] = [refs[i - 1], refs[i], refs[i + 1]];
        if (p[0] !== c[0] || n[0] !== c[0] || p[1] !== c[1] - 1 || n[1] !== c[1] + 1) continue;
        const A = audios.get(`${rec} ${p[0]}:${p[1]}`), B = audios.get(`${rec} ${c[0]}:${c[1]}`), C = audios.get(`${rec} ${n[0]}:${n[1]}`);
        const tailA = A.slice(Math.max(0, A.length - 2 * rate)), headC = C.slice(0, Math.min(C.length, 1.5 * rate));
        const gap = new Float32Array(Math.round(0.5 * rate));
        const joined = new Float32Array(tailA.length + gap.length + B.length + gap.length + headC.length);
        let o = 0; for (const part of [tailA, gap, B, gap, headC]) { joined.set(part, o); o += part.length; }
        const D = await checkHarakat(joined, { surah: c[0], ayah: c[1] }, { freeEnds: true });
        if (!D) continue;
        out.judgedD += D.judged;
        D.flags.forEach((f) => out.flagsD.push(`${rec.split("_")[0]} ${c[0]}:${c[1]} w${f.word} ${f.letter}${f.want}→${f.heard || "ْ"} ${f.llr}`));
      }
      return out;
    }, [RECITERS, REFS]);
    await browser.close();
    const ffRate = r.falseFlags.length / Math.max(1, r.judged + r.letters), catchRate = r.caught / Math.max(1, r.tried);
    // The lab's figures were 0.02 % and 98.7 %; a little room either way.
    const q = (v) => { v = v.filter((x) => x != null).sort((a, b) => a - b); return v.length ? `${v[0]}…${v[Math.floor(v.length / 2)]}…${v[v.length - 1]}` : "-"; };
    console.log(`   الملاءمة: الآية نفسها ${q(r.fitA)} · آيةٌ أخرى ${q(r.fitC)} (فُحص فيها ${r.judgedC}، ونُبّه ${r.flaggedC})`);
    const dropRate = r.droppedCaught / Math.max(1, r.droppedTried), dRate = r.flagsD.length / Math.max(1, r.judgedD);
    console.log(`   حركةٌ متروكة: التُقطت ${r.droppedCaught}/${r.droppedTried} (${(dropRate * 100).toFixed(1)}٪)${r.droppedMissed.length ? ` [فاتت: ${r.droppedMissed.slice(0, 6).join(" | ")}]` : ""}`);
    const letterRate = r.letterCaught / Math.max(1, r.letterTried);
    console.log(`   الحروف: فُحص ${r.letters} حرفًا · حرفٌ مُبدل التُقط ${r.letterCaught}/${r.letterTried} (${(letterRate * 100).toFixed(1)}٪)${r.letterMissed.length ? ` [فات: ${r.letterMissed.slice(0, 6).join(" | ")}]` : ""}`);
    console.log(`   آيةٌ بين جارتيها: فُحصت ${r.judgedD} حركة · إنذار ${r.flagsD.length}${r.flagsD.length ? ` [${r.flagsD.slice(0, 4).join(" | ")}]` : ""}`);
    return { pass: r.judged >= 400 && r.letters >= 250 && letterRate >= 0.9 && ffRate <= 0.005 && catchRate >= 0.9 && dropRate >= 0.8 && r.judgedD >= 100 && dRate <= 0.005 && r.flaggedC === 0 && !errs.length,
      info: `حركات فُحصت ${r.judged} · إنذار خاطئ ${r.falseFlags.length} (${(ffRate * 100).toFixed(2)}٪)${r.falseFlags.length ? ` [${r.falseFlags.slice(0, 4).join(" | ")}]` : ""} · مُبدلة التُقطت ${r.caught}/${r.tried} (${(catchRate * 100).toFixed(1)}٪)${r.missed.length ? ` [فاتت: ${r.missed.slice(0, 4).join(" | ")}]` : ""} · متروكة ${r.droppedCaught}/${r.droppedTried}${errs.length ? " · " + errs : ""}` };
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
      /100%/.test(changed.score) && /ٱلْحَمْدُ/.test(changed.harakat) && /مفتوحةً/.test(changed.harakat) && changed.marked.length === 1 && changed.open && changed.next && !changed.cb.length &&
      !clean.errs.length && !changed.errs.length;
    return { pass, info: `صحيح: «${clean.score}» · «${clean.harakat.slice(0, 40)}» · نجح ${JSON.stringify(clean.cb)} — مُبدل: «${changed.score}» · «${changed.harakat.slice(0, 90)}» · مُعلَّم ${JSON.stringify(changed.marked)} · ينتظر «تابع» ${changed.next}${[...clean.errs, ...changed.errs].length ? " · " + [...clean.errs, ...changed.errs] : ""}` };
  },
};

cases["«سمِّع على الصفحة»: الحركات تُفحص آيةً آية، والحركة المُبدلة تُعلَّم في موضعها وتُذكر في الملخّص"] = async () => {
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
      document.getElementById("btn-recite-mic").click();
      // The correcting line, as the page is recited.
      const live = new Set();
      for (let t = 0; t < 280 && document.getElementById("recite-summary").classList.contains("hidden"); t++) {
        await wait(250);
        const fx = document.getElementById("recite-fix");
        if (fx && !fx.classList.contains("hidden")) live.add(fx.textContent);
      }
      for (let t = 0; t < 30 && !document.querySelector(".recite-harakat-list"); t++) await wait(500);
      const marked = [...document.querySelectorAll(".recite-slot.recite-harakat")].map((el) => reciteFlat[reciteSlotEls.indexOf(el)].w);
      return { done: !document.getElementById("recite-summary").classList.contains("hidden"), stumbles: reciteStumbles.size, checked: reciteHarakatSeen.size, marked, live: [...live],
        want: [quranWords(state.ayahs["1:2"].text)[0], quranWords(state.ayahs["1:6"].text)[1]],
        summary: (document.querySelector(".recite-harakat-list") || {}).textContent || "" };
    });
    const liveText = r.live.join(" | ");
    return { pass: r.done && !r.stumbles && r.checked === 7 && JSON.stringify(r.marked) === JSON.stringify(r.want) && /مفتوحةً/.test(r.summary) &&
        /الصاد «ص» مكان الزاي «ز»/.test(r.summary) && /ٱلْحَمْدُ/.test(liveText) && /الصاد/.test(liveText) && !errs.length,
      info: `انتهت ${r.done} · تعثّر ${r.stumbles} · آيات فُحصت ${r.checked} · مُعلَّم ${JSON.stringify(r.marked)} · «${r.summary.replace(/\s+/g, " ").slice(0, 160)}» · في حينه: «${liveText.slice(0, 160)}»${errs.length ? " · " + errs : ""}` };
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
