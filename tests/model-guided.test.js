// Calibrating, and then checking, the model's reading guided by the ayah.
// A reciter the model never trained on (Hani ar-Rifai), clean and degraded to
// sound like a phone, decoded against: the ayah itself (every change the
// guide makes must be right), and the ayah with a word changed, a word added
// (as if the reciter skipped it) or a word removed (as if he added one) - none
// of which the guide may wave through.
const { chromium, ok, boot, SURAH } = require("./lib.js");
const REFS = [[1, 1, 7], [2, 2, 5], [2, 255, 255], [2, 219, 219], [18, 1, 3], [36, 1, 9], [55, 1, 8], [67, 1, 3], [112, 1, 4], [113, 1, 5], [114, 1, 6]];
const TAU = process.env.TAU == null ? undefined : +process.env.TAU;
(async () => {
  const ayahs = REFS.flatMap(([s, a, b]) => SURAH(s).ayahs.slice(a - 1, b).map((x) => ({ s, a: x.numberInSurah, text: x.text })));
  const pool = ayahs.flatMap((x) => x.text.split(/\s+/)).filter((w) => /[ء-يٱ]/.test(w));
  const browser = await chromium.launch();
  const { page, errs } = await boot(browser, { ayahs: [[1, 1, 7]], surahs: REFS.map((r) => r[0]), ctxOptions: { ignoreHTTPSErrors: true } });
  const r = await page.evaluate(async ([ayahs, pool, TAU]) => {
    await loadQuranModel();
    const rng = (() => { let x = 7; return () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; })();
    const norm = (w) => normalizeArabic(w);
    const out = { A: [], B1: [], B2: [], B3: [], acc: { raw: 0, guided: 0, n: 0 }, falseAccepts: [] };
    const phone = async (buf) => {
      // 300-3400 Hz, noise at about 15 dB below the speech, a little quieter.
      const off = new OfflineAudioContext(1, buf.length, 16000);
      const b = off.createBuffer(1, buf.length, 16000); b.copyToChannel(buf, 0);
      const src = off.createBufferSource(); src.buffer = b;
      const hp = off.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 300;
      const lp = off.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 3400;
      src.connect(hp); hp.connect(lp); lp.connect(off.destination); src.start();
      const y = (await off.startRendering()).getChannelData(0);
      let e = 0; for (const v of y) e += v * v; const rms = Math.sqrt(e / y.length);
      const z = new Float32Array(y.length);
      for (let i = 0; i < y.length; i++) z[i] = 0.6 * y[i] + (rng() * 2 - 1) * rms * 0.3;
      return z;
    };
    const load = async (a) => {
      const id = String(a.s).padStart(3, "0") + String(a.a).padStart(3, "0");
      const buf = await (await fetch(`https://everyayah.com/data/Hani_Rifai_192kbps/${id}.mp3`)).arrayBuffer();
      const dec = await new AudioContext().decodeAudioData(buf);
      const off = new OfflineAudioContext(1, Math.ceil(dec.duration * 16000), 16000);
      const src = off.createBufferSource(); src.buffer = dec; src.connect(off.destination); src.start();
      return (await off.startRendering()).getChannelData(0).slice();
    };
    const slips = (text, said) => { const d = diffRecitation(text, said); return Math.max(d.result.filter((x) => !x.ok && !x.extra).length, d.extras); };
    for (const a of ayahs) {
      const clean = await load(a);
      for (const [cond, audio] of [["clean", clean], ["phone", await phone(clean)]]) {
        // everyayah's first ayahs carry no basmala; the text's do.
        let words = quranWords(a.text);
        if (a.a === 1 && a.s !== 1 && words.length > 4) words = words.slice(4);
        const k = Math.floor(words.length / 2);
        // A: the ayah itself.
        const A = await quranModelDecode(audio.slice(), words.join(" "), TAU);
        out.acc.n++; out.acc.raw += slips(words.join(" "), A.raw); out.acc.guided += slips(words.join(" "), A.text);
        A.regions.forEach((g) => out.A.push({ ...g, cond, ref: `${a.s}:${a.a}` }));
        if (words.length < 3) continue;
        // B1: a word changed - one of similar length, a different word.
        let sub; for (let t = 0; t < 50; t++) { const c = pool[Math.floor(rng() * pool.length)]; if (norm(c) !== norm(words[k]) && Math.abs(norm(c).length - norm(words[k]).length) <= 2) { sub = c; break; } }
        const b1 = words.slice(); b1[k] = sub;
        const B1 = await quranModelDecode(audio.slice(), b1.join(" "), TAU);
        const subN = modelLetters(sub);
        B1.regions.filter((g) => g.expected.split(" ").includes(subN)).forEach((g) => { out.B1.push({ ...g, cond, ref: `${a.s}:${a.a}` }); if (g.accepted) out.falseAccepts.push(`B1 ${cond} ${a.s}:${a.a} «${g.heard}»→«${g.expected}» ${g.gap}`); });
        // B2: a word the reciter "skipped".
        const ins = pool[Math.floor(rng() * pool.length)];
        const b2 = [...words.slice(0, k), ins, ...words.slice(k)];
        const B2 = await quranModelDecode(audio.slice(), b2.join(" "), TAU);
        const insN = modelLetters(ins);
        B2.regions.filter((g) => g.expected.split(" ").includes(insN)).forEach((g) => { out.B2.push({ ...g, cond, ref: `${a.s}:${a.a}` }); if (g.accepted) out.falseAccepts.push(`B2 ${cond} ${a.s}:${a.a} «${g.heard}»→«${g.expected}» ${g.gap}`); });
        // B3: a word the reciter "added": it must still be heard as extra.
        const b3 = words.filter((_, i) => i !== k);
        const B3 = await quranModelDecode(audio.slice(), b3.join(" "), TAU);
        // The word removed from the ayah, said anyway: as often in what was
        // heard as before the guide touched it.
        const said = modelLetters(words[k]);
        const count = (t) => t.split(" ").filter((w) => w === said).length;
        out.B3.push({ cond, ref: `${a.s}:${a.a}`, rawCount: count(B3.raw), count: count(B3.text), removed: words[k], guided: B3.text, raw: B3.raw });
      }
    }
    return out;
    function modelLetters(w) { const F = { "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ى": "ي", "ئ": "ي", "ؤ": "و", "ة": "ه" }; let n = ""; for (const c of w) { const o = c.codePointAt(0); if ((o >= 0x064B && o <= 0x065F) || o === 0x0670 || (o >= 0x06D6 && o <= 0x06ED) || o === 0x0640) continue; const f = F[c] || c; if ("ءابتثجحخدذرزسشصضطظعغفقكلمنهوي".includes(f)) n += f; } return n; }
  }, [ayahs, pool, TAU]);
  const q = (xs) => { const v = xs.map((g) => g.gap).filter(Number.isFinite).sort((a, b) => a - b); return v.length ? `n=${xs.length} min ${v[0]} p10 ${v[Math.floor(v.length * 0.1)]} p50 ${v[v.length >> 1]} p90 ${v[Math.floor(v.length * 0.9)]} max ${v[v.length - 1]}` : `n=${xs.length}`; };
  console.log(`A  (الآية نفسها)      الفروق: ${q(r.A)}`);
  console.log(`   ${r.A.map((g) => `${g.cond[0]}:${g.ref} «${g.heard}»→«${g.expected}» ${g.gap}${g.accepted ? "✓" : "✗"}`).join("\n   ")}`);
  console.log(`B1 (كلمة مُبدلة)       الفروق: ${q(r.B1)}`);
  console.log(`B2 (كلمة لم تُقرأ)     الفروق: ${q(r.B2)}`);
  // An extra word the model heard must still be extra once guided; one it
  // never heard at all is the model's miss, not the guide's.
  const eaten = r.B3.filter((x) => x.count < x.rawCount);
  const b3bad = eaten.length;
  console.log(`B3 (كلمة زائدة)       سمعها النموذج في ${r.B3.filter((x) => x.rawCount >= 1).length} من ${r.B3.length}، وابتلعها التوجيه في ${eaten.length}`);
  eaten.forEach((x) => console.log(`   ${x.cond} ${x.ref} −«${x.removed}» raw «${x.raw}» → «${x.guided}»`));
  console.log(`أخطاء الكلمات على ${r.acc.n} قراءة: دون التوجيه ${r.acc.raw} · بالتوجيه ${r.acc.guided}`);
  console.log(`قبولٌ خاطئ: ${r.falseAccepts.length}${r.falseAccepts.length ? "\n   " + r.falseAccepts.join("\n   ") : ""}`);
  const pass = !r.falseAccepts.length && !b3bad && r.acc.guided <= r.acc.raw && !errs.length;
  console.log(`${ok(pass)} errors: ${errs.length ? errs : "لا شيء"}`);
  await browser.close();
  process.exitCode = pass ? 0 : 1;
})();
