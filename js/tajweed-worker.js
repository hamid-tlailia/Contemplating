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
// Each kind of error is flagged as sure past `sure`, and as only probable
// past `maybe` (shown as such, never as a verdict). Natural log units of
// likelihood: how much better the audio fits the ayah with that error in it
// than as it is written. Measured: tests/model-harakat.test.js.
const TAU = {
  letter:   { sure: 8,  maybe: 7 },   // a letter said as another it is taken for (ص as ز)
  letterFar: { sure: 16, maybe: 13 }, // as any other letter (غ as ه); in noise or a phone band, +4 more
  del:      { sure: 10, maybe: 8 },   // a letter left out (كبير read بير)
  shadda:   { sure: 10, maybe: 8 },   // a doubled letter said once
  vowelIns: { sure: 6,  maybe: 3 },   // a sukun given a vowel
  vowel:    { sure: 7,  maybe: 5.5 }, // fatha / damma / kasra for another
  drop:     { sure: 14, maybe: 9 },   // a vowel left out (said with a sukun)
  madd:     { sure: 12, maybe: 8 },   // a long vowel said short
  lengthen: { sure: 25, maybe: 15 },  // a short vowel drawn out long
};
const DROP_MARGIN = 3;
// The pausal form (a tanween fatha as a long alif) has to fit this much
// better than the joined one to be taken for a stop.
const PAUSAL_MARGIN = 2;
// Two letters this close (natural log-likelihood) are both named.
const HEARD_TIE = 3;
// Letters said in place of a letter that sound alike there: named together.
const SOUND_ALIKE = { "ص": ["ز", "ظ"] };
// The ض said as ظ: the slip of most who have not learned the ض, and one the
// model hears less surely than other letters (correct readings sit from -9
// to -36 here: 1:7, five reciters and a learner). Named from a lower score.
const DAD_AS_ZA = { sure: 5, maybe: 2.5 };
// A letter weak in itself (ه, ء) can sound left out when it was said: it
// takes far more to call it so.
const WEAK_DEL = { sure: 20, maybe: 12 };
// What the recording itself allows (tests/lahn-calibration.test.js): through
// a telephone band or a Bluetooth headset - nothing above 4 kHz - and in
// noise, the same speech gives false alarms a clean microphone does not.
// So there it takes more to say anything, and the app says why.
const NARROW_DB = 41, NARROW_BOOST = { sure: 13, maybe: 6 };
const NOISY_DB = 11, NOISY_BOOST = { sure: 6, maybe: 3 };
// A letter said as another one it is easily taken for - the clear error
// (اللحن الجليّ) of the letters: «الزراط» for ﴿ٱلصِّرَٰطَ﴾, a ض made a د, a ق a ك.
// At each such letter of the ayah (a doubled one as a whole), the letters it
// is mistaken for are put to the audio in its place, as the vowels are.
// Measured on six reciters (the lab in tests/model-harakat.test.js): at 8, 0
// of 592 letters flagged that were right, 212 of 217 changed ones caught.
// Taken for each other both ways: a ص said as ز, and a ز said as ص.
const CONFUSED = (() => {
  const pairs = { "ص": "سزظ", "س": "زث", "ز": "ذظ", "ض": "دظذ", "ظ": "ذ", "ذ": "د", "ط": "تد", "ت": "دث", "ق": "كءغ", "ح": "هخع", "ه": "ء", "خ": "غ", "ع": "ء" };
  const m = {};
  for (const [a, bs] of Object.entries(pairs)) for (const b of bs) { (m[a] = m[a] || new Set()).add(b); (m[b] = m[b] || new Set()).add(a); }
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, [...v].join("")]));
})();

importScripts(`${ORT_BASE}ort.wasm.min.js`);
ort.env.wasm.wasmPaths = ORT_BASE;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

let session = null;
let heardCache = { key: null, heard: null };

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
const CONS = new Set([..."ءبتثجحخدذرزسشصضطظعغفقكلمنهوي"]);
const LONGS = new Set(["ا", "ۥ", "ۦ"]);
const LONG_OF = { "َ": "ا", "ُ": "ۥ", "ِ": "ۦ" };
const LEAD = Math.round(0.4 * SR); // the training clips start and end with silence

// Per-frame log-probabilities [T, V] of one stretch of audio.
async function hear(x) {
  const padded = new Float32Array(x.length + 2 * LEAD); padded.set(x, LEAD);
  let { mel, frames } = logMel(padded);
  const use = Math.min(3000, frames - (frames % 2));
  if (use !== frames) { const m = new Float32Array(MELS * use); for (let b = 0; b < MELS; b++) m.set(mel.subarray(b * frames, b * frames + use), b * use); mel = m; frames = use; }
  const out = await session.run({ mel: new ort.Tensor("float32", mel, [1, MELS, frames]), riwaya: new ort.Tensor("int64", BigInt64Array.from([0n]), [1]) });
  const lp = out.logprobs; const [, T, V] = lp.dims;
  // How loud each of the model's frames is (two mel frames each): what tells
  // a stop - silence - from a gap in the alignment that is still sound.
  const loud = new Float32Array(T);
  for (let t = 0; t < T; t++) {
    let e = 0, n = 0;
    for (let f = 2 * t; f < Math.min(frames, 2 * t + 2); f++) for (let b = 0; b < MELS; b++) { e += mel[b * frames + f]; n++; }
    loud[t] = n ? e / n : 0;
  }
  // How far below the voice's band (mel 5-50, ~0.2-3 kHz) the speech above
  // ~3.7 kHz (mel 61-79) is, in dB: some 20-35 dB for a microphone, far more
  // for a telephone band or a Bluetooth headset (8 kHz), which have none.
  let floor = Infinity; for (let i = 0; i < mel.length; i++) if (mel[i] < floor) floor = mel[i];
  let drop_ = 0, n = 0;
  for (let f = 0; f < frames; f++) {
    let lo = 0, hi = 0;
    for (let b = 5; b <= 50; b++) lo += mel[b * frames + f];
    for (let b = 61; b < MELS; b++) hi += mel[b * frames + f];
    lo /= 46; hi /= MELS - 61;
    if (lo < floor + 1) continue;                      // not speech
    drop_ += (lo - hi) * 40; n++;                       // 0.25 of a unit is 10 dB
  }
  return { lp: lp.data, T, V, step: padded.length / SR / T, loud, band: n ? { gap: drop_ / n, n } : null };
}

// The whole recording at 50 frames a second, heard in the pieces it was
// decoded in (cut at its pauses, each with half a second either side for
// context, keeping the frames inside it).
async function hearAll(samples, cuts) {
  const pad = Math.round(0.5 * SR), rows = [], times = [], louds = [];
  let V = 0, gap = 0, gn = 0;
  for (let j = 0; j + 1 < cuts.length; j++) {
    const a = cuts[j], z = cuts[j + 1], a0 = Math.max(0, a - pad), z0 = Math.min(samples.length, z + pad);
    const h = await hear(samples.subarray(a0, z0)); V = h.V;
    if (h.band) { gap += h.band.gap * h.band.n; gn += h.band.n; }
    for (let t = 0; t < h.T; t++) {
      const time = a0 / SR + t * h.step - LEAD / SR;
      if (time * SR >= a && time * SR < z) { rows.push(h.lp.subarray(t * V, (t + 1) * V)); times.push(time); louds.push(h.loud[t]); }
    }
  }
  const T = rows.length, lp = new Float32Array(T * V);
  rows.forEach((r, t) => lp.set(r, t * V));
  return { lp, T, V, rowTime: times, loud: louds, band: gn ? gap / gn : null };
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
function check({ lp, T, V, rowTime, loud, band }, script, words, ends, judge, optional = 0, freeEnds = false, allSites = null, fitMax = FIT_MAX) {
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
  if (!(fit <= fitMax)) return { flags: [], judged: 0, pauses: [], fit: Math.round(fit * 1000) / 1000, skipped: "fit", offset: 0 };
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
  // A stop is silence: of the frames between the two words, a fifth of a
  // second or more quiet. A gap that is still sound is not one - a short
  // vowel drawn out («لَهُو» for «لَهُ») leaves the alignment just such a gap,
  // and taken for a stop it would hide the very error.
  const sorted = loud ? Array.from(loud).sort((a, b) => a - b) : null;
  // How far the speech stands above the room, in dB: the quietest fifth of
  // a second (a breath, a pause) against the typical frame of speech.
  let snr = null;
  if (loud && loud.length > 30) {
    let low = Infinity, run = 0;
    for (let t = 0; t < loud.length; t++) { run += loud[t]; if (t >= 10) run -= loud[t - 10]; if (t >= 9) low = Math.min(low, run / 10); }
    snr = Math.round((sorted[Math.floor(sorted.length * 0.75)] - low) * 40);
  }
  const quiet = sorted ? sorted[Math.floor(sorted.length * 0.1)] + 0.3 * (sorted[Math.floor(sorted.length * 0.9)] - sorted[Math.floor(sorted.length * 0.1)]) : null;
  const narrow = band != null && band > NARROW_DB, noisy = snr != null && snr < NOISY_DB;
  const boost = { sure: (narrow ? NARROW_BOOST.sure : 0) + (noisy ? NOISY_BOOST.sure : 0), maybe: (narrow ? NARROW_BOOST.maybe : 0) + (noisy ? NOISY_BOOST.maybe : 0) };
  const silentIn = (a, b) => { if (!loud) return Infinity; let n = 0; for (let t = a; t < b; t++) if (loud[t] <= quiet) n++; return n; };
  const stop = new Set(ends);
  const pauses = [];
  let prev = -1;
  for (let w = 0; w < words.length; w++) {
    if (first[w] < 0) continue;
    if (prev >= 0 && first[w] - last[prev] >= 15 && silentIn(last[prev] + 1, first[w]) >= 10) { stop.add(prev); pauses.push(prev); }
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
    const alt = (edit) => { const a = local.slice(); edit(a); return ctc(lp, V, t0, t1, a) - base; };
    const at = (p) => p - ps;
    // Where a stop changes the word's end (pausal form: the last vowel goes,
    // a tanween goes, ة is said ه), from the letter that carries the last vowel
    // on: none of the new checks are made there.
    // Said in its pausal form, though the stop was too short to be heard as
    // one: a tanween fatha said as a long alif («خَيرَا», where joined to the
    // next word it is «خَيرَنِ») is the form of a stop and of nothing else -
    // the reciter stopped there. Taken as a stop, its end is not judged as if
    // it ran on (it was flagged «مددت الحركة»).
    if (!stop.has(w)) {
      const tail = /\u064Eن\u0650?$/.exec(script.slice(s, e));
      if (tail) {
        const nAt = s + tail.index + 1;
        if (base === null) base = ctc(lp, V, t0, t1, local);
        const d = alt((a) => a.splice(at(nAt), e - nAt, ID.get("ا"), ID.get("ا")));
        if (d > PAUSAL_MARGIN) stop.add(w);
      }
    }
    const guard = stop.has(w) && lastVowel > s ? lastVowel - 1 : Infinity;
    const site = (kind, p, llr, extra) => {
      if (allSites) allSites.push({ kind, word: w, pos: p + offset, llr: Math.round(llr * 10) / 10, letter: script[p], alts: extra && extra.alts });
      const base = kind === "del" && (script[p] === "ه" || script[p] === "ء") ? WEAK_DEL
        : kind === "letter" && extra && extra.want === "ض" && extra.heard === "ظ" ? DAD_AS_ZA : TAU[kind];
      const far = kind === "letterFar" && (boost.sure > 0) ? 4 : 0;
      const tau = { sure: base.sure + boost.sure + far, maybe: base.maybe + boost.maybe + far };
      if (!(llr > tau.maybe)) return;
      // The letter it is on, and which letter of the word that is (counting
      // the letters said, not the vowels).
      let lp_ = p; while (lp_ > s && !CONS.has(script[lp_])) lp_--;
      let nth = 0, occ = 0;
      for (let k = s; k <= lp_; k++) if (CONS.has(script[k]) && script[k - 1] !== script[k]) { nth++; if (script[k] === script[lp_]) occ++; }
      flags.push({ word: w, pos: p + offset, kind, llr: Math.round(llr * 10) / 10, sure: llr > tau.sure, letter: script[lp_], nth, occ, ...extra });
    };
    // The letters: each run of one letter (a shadda is the letter twice).
    for (let p = s; p < e; p++) {
      const want = script[p];
      if (!CONS.has(want) || (p > s && script[p - 1] === want)) continue;
      let q = p; while (q + 1 < pe && script[q + 1] === want) q++;
      if (base === null) base = ctc(lp, V, t0, t1, local);
      const ctx = script.slice(Math.max(0, p - 2), q + 2);
      const run = q - p + 1, inWord = q < e;
      // Said as a letter it is taken for - or as any other letter at all
      // («ٱلْمَغْضُوبِ» said «المهضوب»), which takes more to be called so.
      {
        letters++;
        let best = null, llr = -Infinity, far = null, farLlr = -Infinity;
        const near = CONFUSED[want] || "";
        const nearScores = {};
        for (const c of CONS) {
          if (c === want) continue;
          const d = alt((a) => { for (let k = p; k <= q; k++) a[at(k)] = ID.get(c); });
          if (near.includes(c)) { nearScores[c] = Math.round(d * 10) / 10; if (d > llr) { llr = d; best = c; } }
          else if (d > farLlr) { farLlr = d; far = c; }
        }
        // Which letter it was said as is named only as surely as the audio
        // tells it: a second letter heard nearly as well (ز and ظ for a ص,
        // where the vowel after keeps the ص's heaviness either way) is named
        // beside it rather than left out.
        const runner = Object.entries(nearScores).filter(([c]) => c !== best).sort((a, b) => b[1] - a[1])[0];
        let heard = best, heard2 = runner && llr - runner[1] < HEARD_TIE ? runner[0] : null;
        // A ص said voiced: ز and ظ (as most say it, a heavy ز) the audio does
        // not tell apart after a ص's heavy vowel, so both are named, ز first,
        // the slip a reciter makes («زراط»).
        const alike = SOUND_ALIKE[want];
        if (alike && alike.includes(best)) { heard = alike[0]; heard2 = alike[1]; }
        if (near) site("letter", p, llr, { want, heard, heard2, alts: nearScores, ctx });
        if (!(near && llr > farLlr)) site("letterFar", p, farLlr, { want, heard: far, ctx });
      }
      if (p >= guard) continue;
      // Left out (a single letter; not the hamza a recitation begins on).
      if (run === 1 && !(p === s && want === "ء" && (w === 0 || stop.has(w - 1)))) {
        letters++;
        site("del", p, alt((a) => a.splice(at(p), 1)), { want, heard: "", ctx });
      }
      // A shadda said as one letter - inside the word only: across two words
      // it is an assimilation (إدغام), which is tajweed.
      // Nor at a word's first letter: a doubling there is the word before
      // assimilated into it (نَوْمٌ لَّهُ), and is gone when the reciter stopped.
      if (run === 2 && inWord && p > s) {
        letters++;
        site("shadda", p, alt((a) => a.splice(at(p), 1)), { want, heard: want, ctx });
      }
      // A sukun said with a vowel (عِلْم read عِلِم): a single letter with a
      // letter after it in the same word.
      if (run === 1 && q + 1 < e && CONS.has(script[q + 1]) && script[q + 1] !== want) {
        letters++;
        let best = null, llr = -Infinity;
        for (const v of VOWELS) {
          const d = alt((a) => a.splice(at(q + 1), 0, ID.get(v)));
          if (d > llr) { llr = d; best = v; }
        }
        site("vowelIns", p, llr, { want: "", heard: best, ctx });
      }
    }
    // The vowels.
    for (let p = s; p < e; p++) {
      const want = script[p];
      if (!VOWELS.includes(want)) continue;
      const pausal = p === lastVowel && stop.has(w);
      if (base === null) base = ctc(lp, V, t0, t1, local);
      const ctx = script.slice(Math.max(0, p - 2), p + 1);
      let m = p; while (m + 1 < e && LONGS.has(script[m + 1])) m++;
      // A long vowel said short (قال read قَلَ) - whatever its length: the
      // length itself (2, 4, 6) is tajweed, and differs between reciters.
      if (m > p && p < guard) { letters++; site("madd", p, alt((a) => a.splice(at(p + 1), m - p)), { want, heard: want, ctx }); }
      if (pausal) continue;
      judged++;
      let best = null, llr = -Infinity;
      for (const v of VOWELS) {
        if (v === want) continue;
        const d = alt((a) => { a[at(p)] = ID.get(v); });
        if (d > llr) { llr = d; best = v; }
      }
      if (m > p) { site("vowel", p, llr, { want, heard: best, ctx }); continue; }
      // Or no vowel at all: the letter said with a sukun (عِلْمَ read عِلْمْ).
      const dropped = alt((a) => a.splice(at(p), 1));
      // A wrong vowel put in place of the right one also fits a little better
      // without either: the vowel is called dropped only when that is clearly
      // the better reading of the two.
      if (dropped > llr + DROP_MARGIN) site("drop", p, dropped, { want, heard: "", ctx });
      else site("vowel", p, llr, { want, heard: best, ctx });
      // A short vowel drawn out into a long one (لَهُ read لَهُو).
      if (p < guard) site("lengthen", p, alt((a) => a.splice(at(p) + 1, 0, ID.get(LONG_OF[want]), ID.get(LONG_OF[want]))), { want, heard: want + LONG_OF[want], ctx });
    }
  }
  // One error to a letter: a ص said as ز also fits a little better with the
  // ص left out, and a vowel changed with it dropped - the strongest is kept.
  const best = new Map();
  for (const f of flags) {
    const k = `${f.word}:${f.pos}`, o = best.get(k);
    if (!o || (f.sure && !o.sure) || (f.sure === o.sure && f.llr > o.llr)) best.set(k, f);
  }
  flags.splice(0, flags.length, ...best.values());
  // The frames each word took, as times from the start of the audio.
  const times = words.map((_, w) => (first[w] < 0 ? null : [Math.round(rowTime[first[w]] * 100) / 100, Math.round((rowTime[last[w]] + 0.02) * 100) / 100]));
  return { flags, judged, letters, pauses, times, sites: allSites, fit: Math.round(fit * 1000) / 1000, band: band == null ? null : Math.round(band), snr, narrow, noisy };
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
      // The same audio checked again (another stretch of its words, or - in
      // the tests - another reference) is not heard again.
      const heard = msg.key != null && heardCache.key === msg.key ? heardCache.heard
        : await hearAll(msg.samples, msg.cuts && msg.cuts.length > 1 ? msg.cuts : [0, msg.samples.length]);
      if (msg.key != null) heardCache = { key: msg.key, heard };
      const t1 = performance.now();
      const r = heard.T ? check(heard, msg.script, msg.words, msg.ends || [], msg.judge || msg.words.map((_, i) => i), msg.optional || 0, !!msg.freeEnds, msg.allSites ? [] : null, msg.fitMax || FIT_MAX) : { flags: [], judged: 0, pauses: [], fit: null };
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
