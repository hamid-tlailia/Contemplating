// The harakat check: listens for which short vowel - fatha, damma or kasra -
// was said on each letter of a recitation the words of which were right, and
// for a letter said as another it is easily taken for (ص as ز, ض as د), and
// says where it was not the ayah's.
//
// The model is HisnLabs Tajweed v2 (https://huggingface.co/Hisnlabs/tajweed-v2,
// Apache-2.0): a Whisper-base encoder fine-tuned on Quran recitation, with a
// CTC head that writes the Quran phonetic script (quran-transcript) - every
// letter with its vowel - at 50 frames a second. Its input is Whisper's own
// 80-bin log-mel, reproduced here exactly as faster-whisper computes it.
//
// What a correct recitation of the ayah sounds like comes from
// data/phonetic/NNN.json (tools/phonetic/build.py). At each vowel of it, the
// three vowels are put to the audio in turn - the CTC likelihood of the
// phonetic script around that word with fatha there, with damma, with kasra -
// and the vowel is flagged only when another one is more likely than the
// ayah's by HARAKAT_TAU (natural log units). Measured, not guessed
// (tests/model-harakat.test.js and the lab it came from): on six professional
// reciters, 4,698 vowels, at 8 - 1 vowel flagged that was right (0.02 %),
// and 98.7 % of vowels caught when the text was changed under the audio
// instead; through a phone's band the same. In the browser, as the app runs
// it: 0 of 442 vowels flagged wrongly, 50 of 52 changed ones caught, and the
// fit of the right ayah at most 0.17 against 0.96 at least for another one.
// A vowel left out (the letter said with a sukun) is put to the audio too:
// 27 of 27 caught, no false alarm added. And an ayah can be found inside a
// stretch that also holds the end of the ayah before and the start of the
// next (freeEnds) - as «سمِّع على الصفحة» hears it - with no false alarm.
//
// Messages in:  { type: "load" }
//               | { type: "check", id, samples: Float32Array, cuts: [sample], script, words: [[s, e]], ends: [word], judge: [word], optional }
//                 (optional: how many of the first words may have been left out)
// Messages out: { type: "progress", loaded, total } | { type: "ready", ms, cached }
//               | { type: "result", id, flags: [{ word, pos, kind?, want, heard, llr }], judged, letters, pauses, fit, ms }
//                 (kind "letter": a letter said as another; otherwise a vowel)
//               | { type: "error", id, message }

const ORT_VERSION = "1.29.0";
const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const MODEL_URL = "https://huggingface.co/Hisnlabs/tajweed-v2/resolve/main/onnx/model-int8.onnx";
const CACHE = "tadabbur-tajweed-model-v1";
const HARAKAT_TAU = 8;
const HARAKAT_TAU_DROP = 8, DROP_MARGIN = 3;
// A letter said as another one it is easily taken for - the clear error
// (اللحن الجليّ) of the letters: «الزراط» for ﴿ٱلصِّرَٰطَ﴾, a ض made a د, a ق a ك.
// At each such letter of the ayah (a doubled one as a whole), the letters it
// is mistaken for are put to the audio in its place, as the vowels are.
// Measured on six reciters (the lab in tests/model-harakat.test.js): at 8, 0
// of 592 letters flagged that were right, 212 of 217 changed ones caught.
const LETTER_TAU = 8;
// Taken for each other both ways: a ص said as ز, and a ز said as ص.
const CONFUSED = (() => {
  const pairs = { "ص": "سز", "س": "زث", "ز": "ذظ", "ض": "دظذ", "ظ": "ذ", "ذ": "د", "ط": "تد", "ت": "دث", "ق": "كءغ", "ح": "هخع", "ه": "ء", "خ": "غ", "ع": "ء" };
  const m = {};
  for (const [a, bs] of Object.entries(pairs)) for (const b of bs) { (m[a] = m[a] || new Set()).add(b); (m[b] = m[b] || new Set()).add(a); }
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, [...v].join("")]));
})();

importScripts(`${ORT_BASE}ort.wasm.min.js`);
ort.env.wasm.wasmPaths = ORT_BASE;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

let session = null;

// ---------- Whisper log-mel: 400-point STFT (periodic Hann, centred, reflect
// padding), hop 160, 80 Slaney mel bands 0-8 kHz, log10, floored 8 below the
// loudest, (x + 4) / 4.
const SR = 16000, NFFT = 400, HOP = 160, MELS = 80, NBIN = NFFT / 2 + 1;
const HANN = Float32Array.from({ length: NFFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / NFFT));
const COS = new Float32Array(NBIN * NFFT), SIN = new Float32Array(NBIN * NFFT);
for (let k = 0; k < NBIN; k++) for (let n = 0; n < NFFT; n++) { const a = (2 * Math.PI * k * n) / NFFT; COS[k * NFFT + n] = Math.cos(a); SIN[k * NFFT + n] = Math.sin(a); }
const MEL = (() => {
  const freqs = new Float64Array(MELS + 2), maxMel = 45.245640471924965, fsp = 200 / 3, minLogHz = 1000, minLogMel = minLogHz / fsp, step = Math.log(6.4) / 27;
  for (let i = 0; i < MELS + 2; i++) { const m = (maxMel * i) / (MELS + 1); freqs[i] = m >= minLogMel ? minLogHz * Math.exp(step * (m - minLogMel)) : fsp * m; }
  const w = new Float32Array(MELS * NBIN);
  for (let i = 0; i < MELS; i++) {
    const enorm = 2 / (freqs[i + 2] - freqs[i]);
    for (let k = 0; k < NBIN; k++) {
      const f = (k * SR) / NFFT;
      const lower = (f - freqs[i]) / (freqs[i + 1] - freqs[i]), upper = (freqs[i + 2] - f) / (freqs[i + 2] - freqs[i + 1]);
      w[i * NBIN + k] = Math.max(0, Math.min(lower, upper)) * enorm;
    }
  }
  return w;
})();
function logMel(x) {
  const n = x.length, pad = NFFT / 2;
  const at = (i) => { i -= pad; if (i < 0) i = -i; if (i >= n) i = 2 * (n - 1) - i; return x[Math.min(Math.max(i, 0), n - 1)] || 0; };
  const frames = Math.floor(n / HOP); // STFT gives n/HOP + 1; the last is dropped
  const out = new Float32Array(MELS * frames), fr = new Float32Array(NFFT), pw = new Float32Array(NBIN);
  let max = -Infinity;
  for (let t = 0; t < frames; t++) {
    for (let i = 0; i < NFFT; i++) fr[i] = at(t * HOP + i) * HANN[i];
    for (let k = 0; k < NBIN; k++) {
      let re = 0, im = 0; const o = k * NFFT;
      for (let i = 0; i < NFFT; i++) { re += fr[i] * COS[o + i]; im -= fr[i] * SIN[o + i]; }
      pw[k] = re * re + im * im;
    }
    for (let m = 0; m < MELS; m++) {
      let e = 0; const o = m * NBIN;
      for (let k = 0; k < NBIN; k++) e += MEL[o + k] * pw[k];
      const v = Math.log10(Math.max(e, 1e-10));
      out[m * frames + t] = v; if (v > max) max = v;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = (Math.max(out[i], max - 8) + 4) / 4;
  return { mel: out, frames };
}

// ---------- the phonetic script's symbols (config.json), 0 = blank
const PHONEMES = ["ء", "ب", "ت", "ث", "ج", "ح", "خ", "د", "ذ", "ر", "ز", "س", "ش", "ص", "ض", "ط", "ظ", "ع", "غ", "ف", "ق", "ك", "ل", "م", "ن", "ه", "و", "ي", "ا", "ۦ", "ۥ", "َ", "ُ", "ِ", "۪", "ـ", "ٲ", "ڇ", "ں", "۾", "ۜ", "ؙ"];
const ID = new Map(PHONEMES.map((c, i) => [c, i + 1]));
const VOWELS = ["َ", "ُ", "ِ"];
const LEAD = Math.round(0.4 * SR); // the training clips start and end with silence

// Per-frame log-probabilities [T, V] of one stretch of audio.
async function hear(x) {
  const padded = new Float32Array(x.length + 2 * LEAD); padded.set(x, LEAD);
  let { mel, frames } = logMel(padded);
  const use = Math.min(3000, frames - (frames % 2));
  if (use !== frames) { const m = new Float32Array(MELS * use); for (let b = 0; b < MELS; b++) m.set(mel.subarray(b * frames, b * frames + use), b * use); mel = m; frames = use; }
  const out = await session.run({ mel: new ort.Tensor("float32", mel, [1, MELS, frames]), riwaya: new ort.Tensor("int64", BigInt64Array.from([0n]), [1]) });
  const lp = out.logprobs; const [, T, V] = lp.dims;
  return { lp: lp.data, T, V, step: padded.length / SR / T };
}

// The whole recording at 50 frames a second, heard in the pieces it was
// decoded in (cut at its pauses, each with half a second either side for
// context, keeping the frames inside it).
async function hearAll(samples, cuts) {
  const pad = Math.round(0.5 * SR), rows = [];
  let V = 0;
  for (let j = 0; j + 1 < cuts.length; j++) {
    const a = cuts[j], z = cuts[j + 1], a0 = Math.max(0, a - pad), z0 = Math.min(samples.length, z + pad);
    const h = await hear(samples.subarray(a0, z0)); V = h.V;
    for (let t = 0; t < h.T; t++) {
      const time = a0 / SR + t * h.step - LEAD / SR;
      if (time * SR >= a && time * SR < z) rows.push(h.lp.subarray(t * V, (t + 1) * V));
    }
  }
  const T = rows.length, lp = new Float32Array(T * V);
  rows.forEach((r, t) => lp.set(r, t * V));
  return { lp, T, V };
}

// ---------- CTC
const LOG0 = -1e30;
const lse = (a, b) => (a > b ? a + Math.log1p(Math.exp(b - a)) : b + Math.log1p(Math.exp(a - b)));
// log P(seq | frames t0..t1), the CTC forward over all paths.
function ctc(lp, V, t0, t1, seq) {
  const S = 2 * seq.length + 1;
  const lab = (s) => (s & 1 ? seq[s >> 1] : 0);
  let a = new Float64Array(S).fill(LOG0), b = new Float64Array(S);
  a[0] = lp[t0 * V]; if (S > 1) a[1] = lp[t0 * V + lab(1)];
  for (let t = t0 + 1; t < t1; t++) {
    for (let s = 0; s < S; s++) {
      let v = a[s];
      if (s > 0) v = lse(v, a[s - 1]);
      if (s > 1 && lab(s) !== 0 && lab(s) !== lab(s - 2)) v = lse(v, a[s - 2]);
      b[s] = v + lp[t * V + lab(s)];
    }
    [a, b] = [b, a];
  }
  return S > 1 ? lse(a[S - 1], a[S - 2]) : a[0];
}
// The best path of seq over all T frames: the state of each frame.
// freeEnds: the audio may hold something else before and after the script
// (the end of the ayah before, the start of the next): frames there are
// spent outside it (state -1 before, -2 after), at the model's own best,
// and the fit is measured on the frames spent on the script alone.
function viterbiFree(lp, V, T, seq, fb) {
  const S = 2 * seq.length + 1, N = S + 2, PRE = 0, POST = S + 1;
  const lab = (s) => (s & 1 ? seq[s >> 1] : 0);
  const back = new Uint8Array(T * N);
  let a = new Float64Array(N).fill(LOG0), b = new Float64Array(N);
  a[PRE] = fb[0]; a[1] = lp[0]; if (S > 1) a[2] = lp[lab(1)];
  for (let t = 1; t < T; t++) {
    b[PRE] = a[PRE] + fb[t]; back[t * N + PRE] = 0;
    for (let s = 0; s < S; s++) {
      const i = s + 1;
      let v = a[i], from = 0;
      if (s > 0 && a[i - 1] > v) { v = a[i - 1]; from = 1; }
      if (s > 1 && lab(s) !== 0 && lab(s) !== lab(s - 2) && a[i - 2] > v) { v = a[i - 2]; from = 2; }
      if (s <= 1 && a[PRE] > v) { v = a[PRE]; from = 3; }
      b[i] = v + lp[t * V + lab(s)]; back[t * N + i] = from;
    }
    let v = a[POST], from = 0;
    if (a[S] > v) { v = a[S]; from = 1; }
    if (S > 1 && a[S - 1] > v) { v = a[S - 1]; from = 2; }
    b[POST] = v + fb[t]; back[t * N + POST] = from;
    [a, b] = [b, a];
  }
  let i = POST;
  if (a[S] > a[i]) i = S;
  if (S > 1 && a[S - 1] > a[i]) i = S - 1;
  const state = new Int32Array(T);
  let score = 0, frames = 0, freeSum = 0;
  for (let t = T - 1; t >= 0; t--) {
    state[t] = i === PRE ? -1 : i === POST ? -2 : i - 1;
    if (i !== PRE && i !== POST) { score += lp[t * V + lab(i - 1)]; freeSum += fb[t]; frames++; }
    const f = back[t * N + i];
    if (i === PRE) i = PRE;
    else if (i === POST) i = f === 0 ? POST : f === 1 ? S : S - 1;
    else i = f === 3 ? PRE : i - f;
  }
  return { score, state, fit: frames ? (freeSum - score) / frames : Infinity, frames };
}
function viterbi(lp, V, T, seq) {
  const S = 2 * seq.length + 1;
  const lab = (s) => (s & 1 ? seq[s >> 1] : 0);
  const back = new Uint8Array(T * S);
  let a = new Float64Array(S).fill(LOG0), b = new Float64Array(S);
  a[0] = lp[0]; if (S > 1) a[1] = lp[lab(1)];
  for (let t = 1; t < T; t++) {
    for (let s = 0; s < S; s++) {
      let v = a[s], from = 0;
      if (s > 0 && a[s - 1] > v) { v = a[s - 1]; from = 1; }
      if (s > 1 && lab(s) !== 0 && lab(s) !== lab(s - 2) && a[s - 2] > v) { v = a[s - 2]; from = 2; }
      b[s] = v + lp[t * V + lab(s)]; back[t * S + s] = from;
    }
    [a, b] = [b, a];
  }
  let s = S > 1 && a[S - 2] > a[S - 1] ? S - 2 : S - 1;
  const score = a[s], state = new Int32Array(T);
  for (let t = T - 1; t >= 0; t--) { state[t] = s; s -= back[t * S + s]; }
  return { score, state };
}

// How far, per frame, the best path of the script is from the best the
// model could find with no script at all: near 0 when the audio is this
// text, well above when it is not.
const FIT_MAX = 0.35;
function check({ lp, T, V }, script, words, ends, judge, optional = 0, freeEnds = false) {
  let seq = [...script].map((c) => ID.get(c));
  if (seq.some((x) => !x)) throw new Error("رمزٌ لا يعرفه النموذج");
  if (T * (2 * seq.length + 3) > 40e6) return { flags: [], judged: 0, pauses: [], fit: null, skipped: "long" };
  const fb = new Float64Array(T);
  let free = 0; for (let t = 0; t < T; t++) { let m = LOG0; for (let v = 0; v < V; v++) if (lp[t * V + v] > m) m = lp[t * V + v]; fb[t] = m; free += m; }
  const align = (q) => {
    if (freeEnds) return viterbiFree(lp, V, T, q, fb);
    const r = viterbi(lp, V, T, q);
    return { ...r, fit: (free - r.score) / Math.max(1, T) };
  };
  let { score, state, fit } = align(seq), offset = 0;
  // The first `optional` words may not have been said at all (a basmala the
  // text shows and the reciter may leave out): whichever fits the audio.
  if (optional > 0 && optional < words.length && words[optional][0] > 0) {
    const cut = words[optional][0];
    const alt = align(seq.slice(cut));
    const altFit = alt.fit;
    if (altFit < fit) {
      fit = altFit; score = alt.score; state = alt.state; seq = seq.slice(cut); script = script.slice(cut); offset = cut;
      words = words.map(([s, e], i) => (i < optional || s < 0 ? [-1, -1] : [s - cut, e - cut]));
    }
  }
  // A recitation that is not this text (a word skipped or added, a line
  // repeated) is not one to judge vowels in.
  if (!(fit <= FIT_MAX)) return { flags: [], judged: 0, pauses: [], fit: Math.round(fit * 1000) / 1000, skipped: "fit", offset: 0 };
  // Each word's frames, from the path: the frames spent on its symbols.
  const first = new Int32Array(words.length).fill(-1), last = new Int32Array(words.length).fill(-1);
  const owner = new Int32Array(script.length).fill(-1);
  words.forEach(([s, e], w) => { for (let p = s; p < e; p++) owner[p] = w; });
  for (let t = 0; t < T; t++) {
    if (state[t] < 0 || !(state[t] & 1)) continue;
    const w = owner[state[t] >> 1];
    if (w < 0) continue;
    if (first[w] < 0) first[w] = t; last[w] = t;
  }
  // Where the reciter stopped: a third of a second or more between two words.
  // The word before a stop ends in its pausal form, so its last vowel is not
  // judged there - nor at the end of an ayah, nor of the recitation.
  const stop = new Set(ends);
  const pauses = [];
  let prev = -1;
  for (let w = 0; w < words.length; w++) {
    if (first[w] < 0) continue;
    if (prev >= 0 && first[w] - last[prev] >= 15) { stop.add(prev); pauses.push(prev); }
    prev = w;
  }
  if (prev >= 0) stop.add(prev);
  const flags = [];
  let judged = 0, letters = 0;
  for (const w of judge) {
    const [s, e] = words[w] || [-1, -1];
    if (s < 0 || first[w] < 0) continue;
    let lastVowel = -1;
    for (let p = s; p < e; p++) if (VOWELS.includes(script[p])) lastVowel = p;
    // The word with the words either side of it, and the frames they took.
    let wa = w, wz = w;
    if (w > 0 && first[w - 1] >= 0 && words[w - 1][0] >= 0) wa = w - 1;
    if (w + 1 < words.length && first[w + 1] >= 0 && words[w + 1][0] >= 0) wz = w + 1;
    const ps = words[wa][0], pe = words[wz][1];
    const t0 = Math.max(0, first[wa] - 8), t1 = Math.min(T, last[wz] + 9);
    const local = seq.slice(ps, pe);
    let base = null;
    // The letters first: each run of one letter (a shadda is the letter twice).
    for (let p = s; p < e; p++) {
      const want = script[p];
      if (!CONFUSED[want] || (p > s && script[p - 1] === want)) continue;
      let q = p; while (q + 1 < pe && script[q + 1] === want) q++;
      if (base === null) base = ctc(lp, V, t0, t1, local);
      letters++;
      let best = null, llr = -Infinity;
      for (const c of CONFUSED[want]) {
        const alt = local.slice(); for (let k = p; k <= q; k++) alt[k - ps] = ID.get(c);
        const d = ctc(lp, V, t0, t1, alt) - base;
        if (d > llr) { llr = d; best = c; }
      }
      if (llr > LETTER_TAU) flags.push({ word: w, pos: p + offset, kind: "letter", want, heard: best, llr: Math.round(llr * 10) / 10, ctx: script.slice(Math.max(0, p - 2), q + 2) });
    }
    for (let p = s; p < e; p++) {
      const want = script[p];
      if (!VOWELS.includes(want)) continue;
      if (p === lastVowel && stop.has(w)) continue;
      if (base === null) base = ctc(lp, V, t0, t1, local);
      judged++;
      let best = null, llr = -Infinity;
      for (const v of VOWELS) {
        if (v === want) continue;
        const alt = local.slice(); alt[p - ps] = ID.get(v);
        const d = ctc(lp, V, t0, t1, alt) - base;
        if (d > llr) { llr = d; best = v; }
      }
      // Or no vowel at all: the letter said with a sukun (عِلْمَ read عِلْمْ).
      // Not on a vowel the script repeats as a long one's first count.
      let dropped = -Infinity;
      if (script[p + 1] !== "ا" && script[p + 1] !== "ۥ" && script[p + 1] !== "ۦ") {
        const alt = local.slice(); alt.splice(p - ps, 1);
        dropped = ctc(lp, V, t0, t1, alt) - base;
      }
      const ctx = script.slice(Math.max(0, p - 2), p + 1);
      // A wrong vowel put in place of the right one also fits a little better
      // without either: the vowel is called dropped only when that is clearly
      // the better reading of the two.
      if (dropped > HARAKAT_TAU_DROP && dropped > llr + DROP_MARGIN) flags.push({ word: w, pos: p + offset, want, heard: "", llr: Math.round(dropped * 10) / 10, ctx });
      else if (llr > HARAKAT_TAU) flags.push({ word: w, pos: p + offset, want, heard: best, llr: Math.round(llr * 10) / 10, ctx });
    }
  }
  return { flags, judged, letters, pauses, fit: Math.round(fit * 1000) / 1000 };
}

async function fetchModel() {
  let cache = null;
  try { cache = await caches.open(CACHE); } catch (e) { /* no cache storage */ }
  const hit = cache && (await cache.match(MODEL_URL));
  if (hit) return { bytes: new Uint8Array(await hit.arrayBuffer()), cached: true };
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`تعذّر تنزيل نموذج الحركات (${res.status})`);
  const total = +res.headers.get("content-length") || 0;
  const reader = res.body.getReader();
  const parts = []; let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); loaded += value.length;
    postMessage({ type: "progress", loaded, total });
  }
  const bytes = new Uint8Array(loaded);
  let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
  if (cache) { try { await cache.put(MODEL_URL, new Response(bytes, { headers: { "content-type": "application/octet-stream" } })); } catch (e) { /* quota */ } }
  return { bytes, cached: false };
}

onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === "load") {
      const t0 = performance.now();
      const { bytes, cached } = await fetchModel();
      session = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
      postMessage({ type: "ready", ms: Math.round(performance.now() - t0), cached });
    } else if (msg.type === "check") {
      if (!session) throw new Error("نموذج الحركات لم يُحمَّل بعد");
      const t0 = performance.now();
      const heard = await hearAll(msg.samples, msg.cuts && msg.cuts.length > 1 ? msg.cuts : [0, msg.samples.length]);
      const t1 = performance.now();
      const r = heard.T ? check(heard, msg.script, msg.words, msg.ends || [], msg.judge || msg.words.map((_, i) => i), msg.optional || 0, !!msg.freeEnds) : { flags: [], judged: 0, pauses: [], fit: null };
      postMessage({ type: "result", id: msg.id, ...r, frames: heard.T, ms: { hear: Math.round(t1 - t0), check: Math.round(performance.now() - t1) } });
    } else if (msg.type === "logprobs") {
      // For the tests: the model's frames for one stretch, as the check sees them.
      if (!session) throw new Error("نموذج الحركات لم يُحمَّل بعد");
      const h = await hear(msg.samples);
      postMessage({ type: "result", id: msg.id, T: h.T, V: h.V, lp: h.lp, mel: msg.withMel ? logMel((() => { const p = new Float32Array(msg.samples.length + 2 * LEAD); p.set(msg.samples, LEAD); return p; })()).mel : null });
    }
  } catch (err) {
    postMessage({ type: "error", id: msg.id, message: String((err && err.message) || err) });
  }
};
