// A long recitation through the Quran model: several surahs one after the
// other (about two and a half minutes of a reciter the model never trained
// on), decoded the way the voice window's check decodes it - in pieces cut at
// its own pauses (quranModelDecodeLong) - against the whole of it in one pass,
// which drops words once it runs past a few phrases. Clean, under steady
// noise (pink, 5 dB below the voice) and through a phone's band.
// Needs network for the model and the audio (Hugging Face, everyayah.com).
const { chromium, ok, boot, SURAH } = require("./lib.js");
const REFS = [[1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7], [112, 1], [112, 2], [112, 3], [112, 4], [113, 1], [113, 2], [113, 3], [113, 4], [113, 5], [2, 255]];
(async () => {
  const browser = await chromium.launch();
  const { page, errs } = await boot(browser, { ayahs: [[1, 1, 7]], surahs: [1, 2, 112, 113], ctxOptions: { ignoreHTTPSErrors: true } });
  const texts = REFS.map(([s, a]) => SURAH(s).ayahs[a - 1].text);
  const r = await page.evaluate(async ([refs, texts]) => {
    await loadQuranModel();
    const rate = 16000, gap = new Float32Array(Math.round(1.0 * rate));
    const parts = [];
    for (const [s, a] of refs) {
      const id = String(s).padStart(3, "0") + String(a).padStart(3, "0");
      const dec = await new AudioContext().decodeAudioData(await (await fetch(`https://everyayah.com/data/Hani_Rifai_192kbps/${id}.mp3`)).arrayBuffer());
      const off = new OfflineAudioContext(1, Math.ceil(dec.duration * rate), rate);
      const src = off.createBufferSource(); src.buffer = dec; src.connect(off.destination); src.start();
      parts.push((await off.startRendering()).getChannelData(0).slice(), gap);
    }
    const clean = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    { let o = 0; for (const p of parts) { clean.set(p, o); o += p.length; } }
    // everyayah's first ayahs carry no basmala; the text's do.
    const expected = texts.map((t, i) => { const w = quranWords(t); return (refs[i][1] === 1 && refs[i][0] !== 1 ? w.slice(4) : w).join(" "); }).join(" ");
    let x = 7; const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296 * 2 - 1; };
    const rms = (y) => { let e = 0, n = 0; for (const v of y) if (Math.abs(v) > 0.01) { e += v * v; n++; } return Math.sqrt(e / Math.max(1, n)); };
    const pink = (y, snr) => {
      // Paul Kellet's pink filter over white noise, scaled to snr dB below the voice.
      const z = new Float32Array(y.length); let b0 = 0, b1 = 0, b2 = 0, e = 0;
      for (let i = 0; i < y.length; i++) { const w = rnd(); b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913; z[i] = b0 + b1 + b2 + w * 0.1848; e += z[i] * z[i]; }
      const k = rms(y) / Math.sqrt(e / y.length) / 10 ** (snr / 20);
      const out = new Float32Array(y.length); for (let i = 0; i < y.length; i++) out[i] = 0.5 * (y[i] + z[i] * k); return out;
    };
    const phone = async (y) => {
      const off = new OfflineAudioContext(1, y.length, rate);
      const b = off.createBuffer(1, y.length, rate); b.copyToChannel(y, 0);
      const src = off.createBufferSource(); src.buffer = b;
      const hp = off.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 300;
      const lp = off.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 3400;
      src.connect(hp); hp.connect(lp); lp.connect(off.destination); src.start();
      return pink((await off.startRendering()).getChannelData(0), 15);
    };
    // In the grace correction's own terms (as in model-engine): a misheard
    // word is one word to correct, not one missing and one extra.
    const wrong = (said) => { const d = diffRecitation(expected, said); return Math.max(d.result.filter((y) => !y.ok && !y.extra).length, d.extras); };
    const which = (said) => diffRecitation(expected, said).result.filter((y) => !y.ok).map((y) => (y.extra ? "+" : "−") + y.word).join(" ");
    const out = [];
    for (const [cond, audio] of [["نقيّ", clean], ["ضجيج 5 dB", pink(clean, 5)], ["هاتف", await phone(clean)]]) {
      const long = await quranModelDecodeLong(audio, expected);
      const once = await quranModelDecode(audio.slice(), expected);
      out.push({ cond, pieces: long.pieces, long: wrong(long.text), once: wrong(once.text), which: which(long.text) });
    }
    return { secs: Math.round(clean.length / rate), words: expected.split(" ").length, out };
  }, [REFS, texts]);
  await browser.close();
  let bad = 0;
  for (const x of r.out) {
    // A word or two of 117 is the model's own reading of the reciter.
    const pass = x.long <= 3 && x.long < x.once;
    if (!pass) bad++;
    console.log(`${ok(pass)} ${x.cond}: ${r.secs} ث · ${r.words} كلمة — مقطّعًا عند الوقفات (${x.pieces} قطعة) أخطاء ${x.long} · دفعةً واحدة ${x.once}${x.which ? ` (${x.which})` : ""}`);
  }
  if (errs.length) { bad++; console.log("✗ أخطاء JS:", errs.join(" | ")); }
  console.log(`\nفشل ${bad}`);
  process.exitCode = bad ? 1 : 0;
})();
