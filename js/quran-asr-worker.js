// Runs quran-asr-tiny (https://huggingface.co/Abdou/quran-asr-tiny, MIT) in the
// browser: 16 kHz audio in, the Arabic letters that were recited out.
//
// The model is a Conformer-CTC that expects the Kaldi 80-bin log-mel fbank
// sherpa-onnx computes on a phone. That is reproduced here exactly as the
// model's own code/quran_asr/features.py describes it - a feature off by a
// detail is a model that hears noise.
//
// The app's optional recognition engine (see QuranModelRecognition in app.js).
//
// Messages in:  { type: "load" } | { type: "decode", id, samples: Float32Array }
// Messages out: { type: "progress", loaded, total } | { type: "ready", ms, cached }
//               | { type: "result", id, text, confidence, words: [{ text, start, end }], ms: { feat, infer }, frames }
//               (start/end of each word in samples of the audio it was given)
//               | { type: "error", id, message }

const ORT_VERSION = "1.29.0";
const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const MODEL_URL = "https://huggingface.co/Abdou/quran-asr-tiny/resolve/main/model.int8.onnx";
const CACHE = "tadabbur-quran-model-v1";

importScripts(`${ORT_BASE}ort.wasm.min.js`);
ort.env.wasm.wasmPaths = ORT_BASE;
// Threads need a cross-origin-isolated page; without it this stays at one.
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

let session = null;

// ---------- fbank: 25 ms povey window, 10 ms shift, 512-point FFT, 80 mel bins 20-7600 Hz
const SHIFT = 160, LENGTH = 400, FFT = 512, BINS = 80, SR = 16000;
const EPS = 1.1920928955078125e-7;
const mel = (f) => 1127.0 * Math.log(1.0 + f / 700.0);
const WINDOW = new Float32Array(LENGTH);
for (let k = 0; k < LENGTH; k++) WINDOW[k] = Math.pow(0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (LENGTH - 1)), 0.85);
// Mel banks as sparse rows: for each bin, the first FFT index and its weights.
const BANKS = (() => {
  const half = FFT / 2, width = SR / FFT;
  const lo = mel(20), hi = mel(SR / 2 - 400), delta = (hi - lo) / (BINS + 1);
  const rows = [];
  for (let b = 0; b < BINS; b++) {
    const left = lo + b * delta, center = lo + (b + 1) * delta, right = lo + (b + 2) * delta;
    let start = -1; const w = [];
    for (let i = 0; i < half; i++) {
      const m = mel(width * i);
      if (left < m && m < right) {
        if (start < 0) start = i;
        w.push(m <= center ? (m - left) / (center - left) : (right - m) / (right - center));
      } else if (start >= 0) break;
    }
    rows.push({ start, w: Float32Array.from(w) });
  }
  return rows;
})();
// Radix-2 FFT tables for 512 points.
const BITREV = new Uint16Array(FFT);
for (let i = 0, bits = Math.log2(FFT); i < FFT; i++) {
  let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
  BITREV[i] = r;
}
const COS = new Float64Array(FFT / 2), SIN = new Float64Array(FFT / 2);
for (let i = 0; i < FFT / 2; i++) { COS[i] = Math.cos((-2 * Math.PI * i) / FFT); SIN[i] = Math.sin((-2 * Math.PI * i) / FFT); }
function fftPower(frame, out) {
  const re = new Float64Array(FFT), im = new Float64Array(FFT);
  for (let i = 0; i < FFT; i++) re[BITREV[i]] = i < LENGTH ? frame[i] : 0;
  for (let size = 2; size <= FFT; size <<= 1) {
    const half = size >> 1, step = FFT / size;
    for (let s = 0; s < FFT; s += size) {
      for (let k = 0; k < half; k++) {
        const c = COS[k * step], d = SIN[k * step];
        const a = s + k, b = a + half;
        const tr = re[b] * c - im[b] * d, ti = re[b] * d + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
  for (let i = 0; i < FFT / 2; i++) out[i] = re[i] * re[i] + im[i] * im[i];
}
function fbank(wave) {
  const n = wave.length;
  const t = Math.floor((n + SHIFT / 2) / SHIFT);
  const feats = new Float32Array(t * BINS);
  const frame = new Float32Array(LENGTH), pre = new Float32Array(LENGTH), power = new Float64Array(FFT / 2);
  for (let f = 0; f < t; f++) {
    const start = f * SHIFT + SHIFT / 2 - LENGTH / 2;
    let sum = 0;
    for (let k = 0; k < LENGTH; k++) {
      let i = start + k;
      if (i < 0) i = -i - 1;
      if (i >= n) i = 2 * n - 1 - i;
      i = Math.min(Math.max(i, 0), n - 1);
      frame[k] = wave[i]; sum += wave[i];
    }
    const mean = sum / LENGTH;
    for (let k = 0; k < LENGTH; k++) frame[k] -= mean;
    pre[0] = frame[0] * (1 - 0.97);
    for (let k = 1; k < LENGTH; k++) pre[k] = frame[k] - 0.97 * frame[k - 1];
    for (let k = 0; k < LENGTH; k++) pre[k] *= WINDOW[k];
    fftPower(pre, power);
    for (let b = 0; b < BINS; b++) {
      const { start: s, w } = BANKS[b];
      let e = 0;
      for (let j = 0; j < w.length; j++) e += power[s + j] * w[j];
      feats[f * BINS + b] = Math.log(Math.max(e, EPS));
    }
  }
  return { feats, frames: t };
}

// ---------- tokens: blank, 29 letters, word separator
const SPACE = 30;
const TOKENS = ["", "ء", "ا", "ب", "ت", "ث", "ج", "ح", "خ", "د", "ذ", "ر", "ز", "س", "ش", "ص", "ض", "ط", "ظ", "ع", "غ", "ف", "ق", "ك", "ل", "م", "ن", "ه", "و", "ي", " "];

async function fetchModel() {
  // Kept in the Cache API: 19 MB once, then offline.
  let cache = null;
  try { cache = await caches.open(CACHE); } catch (e) { /* no cache storage */ }
  const hit = cache && (await cache.match(MODEL_URL));
  if (hit) return { bytes: new Uint8Array(await hit.arrayBuffer()), cached: true };
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`تعذّر تنزيل النموذج (${res.status})`);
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
      postMessage({ type: "ready", ms: Math.round(performance.now() - t0), cached, threads: ort.env.wasm.numThreads,
        inputs: session.inputNames, outputs: session.outputNames });
    } else if (msg.type === "decode") {
      if (!session) throw new Error("النموذج لم يُحمَّل بعد");
      const t0 = performance.now();
      const { feats, frames } = fbank(msg.samples);
      const t1 = performance.now();
      if (frames < 8) { postMessage({ type: "result", id: msg.id, text: "", ms: { feat: 0, infer: 0 }, frames }); return; }
      const out = await session.run({
        x: new ort.Tensor("float32", feats, [1, frames, BINS]),
        x_lens: new ort.Tensor("int64", BigInt64Array.from([BigInt(frames)]), [1]),
      });
      const t2 = performance.now();
      const lp = out.log_probs, [, T, V] = lp.dims;
      const len = out.log_probs_len ? Number(out.log_probs_len.data[0]) : T;
      // Greedy CTC: the best token per frame, repeats merged, blanks dropped.
      // The confidence is how sure it was of the letters it wrote: the mean
      // probability of each one where it was written. And each word keeps the
      // output frames its first and last letters were written at - which is
      // where in the audio the word is, so a long recitation can be cut
      // between two words instead of through one.
      const perFrame = msg.samples.length / Math.max(1, len);
      let prev = -1, sure = 0, letters = 0;
      const words = []; let cur = null;
      for (let i = 0; i < len; i++) {
        let best = 0, bv = -Infinity;
        for (let v = 0; v < V; v++) { const x = lp.data[i * V + v]; if (x > bv) { bv = x; best = v; } }
        if (best !== prev && best !== 0) {
          if (best === SPACE) { if (cur) { words.push(cur); cur = null; } }
          else {
            sure += Math.exp(bv); letters++;
            if (!cur) cur = { text: "", start: i, end: i };
            cur.text += TOKENS[best] || ""; cur.end = i + 1;
          }
        }
        prev = best;
      }
      if (cur) words.push(cur);
      for (const w of words) { w.start = Math.round(w.start * perFrame); w.end = Math.round(w.end * perFrame); }
      postMessage({ type: "result", id: msg.id, text: words.map((w) => w.text).join(" "), words, frames,
        confidence: letters ? sure / letters : 0,
        ms: { feat: Math.round(t1 - t0), infer: Math.round(t2 - t1) } });
    }
  } catch (err) {
    postMessage({ type: "error", id: msg.id, message: String(err && err.message || err) });
  }
};
