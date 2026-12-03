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
// Messages in:  { type: "load" } | { type: "decode", id, samples: Float32Array, expected?: ayah text, live?: true }
//               (live: a stretch still being recited - see guided's edges)
// Messages out: { type: "progress", loaded, total } | { type: "ready", ms, cached }
//               | { type: "result", id, text, raw, regions, confidence, words: [{ text, start, end, conf? }], ms: { feat, infer }, frames }
//               (text: guided by `expected` when it was given; raw: what was heard, unguided)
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

// ---------- guided by the ayah
//
// The model writes what it heard with nothing to go on but the sound, and now
// and then misreads a word it was given perfectly - «وا رلك» for ﴿يَسْـَٔلُونَكَ﴾,
// the first word of an ayah, with nothing before it to hear it by. But the
// app knows what the reciter is reciting. So where what was written differs
// from the ayah, the model is asked a narrower question about that stretch of
// audio: how likely is it that the ayah's own words are what is in it,
// against the best it could find? The answer comes from its own letter
// probabilities, frame by frame (a forced CTC alignment of the ayah's words,
// against the free best path over the same frames). Close: the words were
// said and misread, and the ayah's stand. Far: it is a real mistake, and what
// was heard stands - which is what the check is there to catch.
//
// TAU is that distance, per frame, in natural log units; chosen by measuring,
// not guessing (tests/model-guided.test.js): reciters' recitations of the
// ayah itself on one side, the same recitations against an ayah with a word
// changed, dropped or added on the other.
const GUIDE_TAU = 0.55;
const EDGE_SIMILARITY = 0.6;
function letterSimilarity(a, b) {
  const n = a.length, m = b.length;
  if (!n || !m) return 0;
  let prev = Array.from({ length: m + 1 }, (_, j) => j), cur = new Array(m + 1);
  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    for (let j = 1; j <= m; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    [prev, cur] = [cur, prev];
  }
  return 1 - prev[m] / Math.max(n, m);
}
const FOLD = { "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ٲ": "ا", "ٳ": "ا", "ى": "ي", "ئ": "ي", "ے": "ي", "ی": "ي", "ؤ": "و", "ة": "ه", "ک": "ك" };
const TOKEN_OF = new Map(TOKENS_LIST().map((t, i) => [t, i]));
function TOKENS_LIST() { return ["", "ء", "ا", "ب", "ت", "ث", "ج", "ح", "خ", "د", "ذ", "ر", "ز", "س", "ش", "ص", "ض", "ط", "ظ", "ع", "غ", "ف", "ق", "ك", "ل", "م", "ن", "ه", "و", "ي", " "]; }
const isMark = (c) => { const o = c.codePointAt(0); return (o >= 0x064B && o <= 0x065F) || o === 0x0670 || (o >= 0x06D6 && o <= 0x06ED) || o === 0x0640 || o === 0x200F || o === 0x06DE || (o >= 0x0660 && o <= 0x0669); };
// The ayah's words the way the model was taught to write them (its own label
// rules, code/quran_asr/text.py): letters only, letter variants folded.
function modelWords(text, src = null) {
  const out = [];
  let i = -1;
  for (const w of String(text || "").replace(/\u00a0/g, " ").split(/\s+/)) {
    i++;
    let n = "";
    for (const c of w) { if (isMark(c)) continue; const f = FOLD[c] || c; if (TOKEN_OF.has(f) && f !== " " && f !== "") n += f; }
    if ((n === "ا" || n === "ي") && out.length) out[out.length - 1] += n;
    else if (n) { out.push(n); if (src) src.push(i); }
  }
  return out;
}

// The best CTC path of label sequence `seq` over frames [a, b) - blanks
// allowed between and around the labels - with, for every frame, the state it
// was spent in (odd: label (s-1)/2 of `seq`; even: the blank after label
// s/2-1, or before the first): so each word's own frames can be scored on
// their own, at exactly what the path paid for them.
function forcedPath(lp, V, a, b, seq) {
  const S = 2 * seq.length + 1, T = b - a;
  const lab = (s) => (s % 2 ? seq[(s - 1) / 2] : 0);
  const back = new Int8Array(T * S);
  let prev = new Float64Array(S).fill(-Infinity), cur = new Float64Array(S);
  for (let t = 0; t < T; t++) {
    cur.fill(-Infinity);
    for (let s = 0; s < S; s++) {
      let best = -Infinity, from = 0;
      if (t === 0) { if (s <= 1) best = 0; }
      else {
        best = prev[s];
        if (s > 0 && prev[s - 1] > best) { best = prev[s - 1]; from = 1; }
        if (s > 1 && lab(s) !== 0 && lab(s) !== lab(s - 2) && prev[s - 2] > best) { best = prev[s - 2]; from = 2; }
      }
      if (best > -Infinity) { cur[s] = best + lp[(a + t) * V + lab(s)]; back[t * S + s] = from; }
    }
    [prev, cur] = [cur, prev];
  }
  let s = S > 1 && prev[S - 2] > prev[S - 1] ? S - 2 : S - 1;
  const score = prev[s];
  if (!(score > -Infinity)) return { score: -Infinity, state: null };
  const state = new Int16Array(T);
  for (let t = T - 1; t >= 0; t--) { state[t] = s; s -= back[t * S + s]; }
  return { score, state };
}

function frameBest(lp, V, t) { let m = -Infinity; for (let v = 0; v < V; v++) if (lp[t * V + v] > m) m = lp[t * V + v]; return m; }

// How far each of `words` is from the best the model could find, per frame of
// its own: forced along the best path for the words, against the free best
// path over the same frames. The spaces either side may or may not be there.
function wordGaps(lp, V, a, b, words) {
  const variants = [];
  const core = [], owner = [];
  words.forEach((w, k) => {
    if (k) { core.push(SPACE); owner.push(k - 1); }
    for (const c of w) { core.push(TOKEN_OF.get(c)); owner.push(k); }
  });
  for (const lead of [false, true]) for (const tail of [false, true]) {
    const seq = [...(lead ? [SPACE] : []), ...core, ...(tail ? [SPACE] : [])];
    const own = [...(lead ? [0] : []), ...owner, ...(tail ? [words.length - 1] : [])];
    variants.push({ seq, own, ...forcedPath(lp, V, a, b, seq) });
  }
  const best = variants.reduce((x, y) => (y.score > x.score ? y : x));
  if (!best.state) return words.map(() => Infinity);
  const forced = new Float64Array(words.length), free = new Float64Array(words.length), n = new Int32Array(words.length);
  for (let t = 0; t < b - a; t++) {
    const st = best.state[t];
    const li = st % 2 ? (st - 1) / 2 : st / 2 - 1;      // the label it is on, or the one before its blank
    const k = li < 0 ? 0 : best.own[li];
    forced[k] += lp[(a + t) * V + (st % 2 ? best.seq[li] : 0)];
    free[k] += frameBest(lp, V, a + t);
    n[k]++;
  }
  return words.map((_, k) => (n[k] ? (free[k] - forced[k]) / n[k] : Infinity));
}

// Words heard against the ayah's words, aligned (a word-level edit alignment
// where the ayah's words before and after what was heard cost nothing - a
// stretch of a recitation is part of its ayah). Returns the runs where they
// differ, each with the ayah's words and the heard words in it.
function differences(heard, ayah) {
  const n = ayah.length, m = heard.length;
  const D = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let j = 1; j <= m; j++) D[0][j] = j;
  for (let i = 1; i <= n; i++) {
    D[i][0] = 0;                                  // ayah words before what was heard: free
    for (let j = 1; j <= m; j++) {
      const same = ayah[i - 1] === heard[j - 1].text;
      D[i][j] = Math.min(D[i - 1][j - 1] + (same ? 0 : 1), D[i - 1][j] + 1, D[i][j - 1] + 1);
    }
  }
  let i = 0, best = Infinity;
  for (let k = 0; k <= n; k++) if (D[k][m] < best || (D[k][m] === best && k > i)) { best = D[k][m]; i = k; }
  // Walk back: which ayah word each heard word stands for.
  const ops = []; let j = m;
  while (j > 0) {
    if (i > 0 && D[i][j] === D[i - 1][j - 1] + (ayah[i - 1] === heard[j - 1].text ? 0 : 1)) { ops.unshift({ e: i - 1, h: j - 1, same: ayah[i - 1] === heard[j - 1].text }); i--; j--; }
    else if (i > 0 && D[i][j] === D[i - 1][j] + 1) { ops.unshift({ e: i - 1, h: -1 }); i--; }
    else { ops.unshift({ e: -1, h: j - 1 }); j--; }
  }
  const runs = []; let run = null, before = -1, beforeE = -1;
  for (const op of ops) {
    if (op.same) { if (run) { run.next = op.h; runs.push(run); run = null; } before = op.h; beforeE = op.e; continue; }
    if (!run) run = { prev: before, prevE: beforeE, next: -1, e: [], h: [] };
    if (op.e >= 0) run.e.push(op.e);
    if (op.h >= 0) run.h.push(op.h);
  }
  if (run) runs.push(run);
  return runs;
}

// The heard words, with every difference from the ayah that the audio itself
// supports turned back into the ayah's words.
// edges: false for a stretch still being recited (the live windows): there
// a word at either end is half-heard - cut by the window, or not finished
// yet - and the ayah would finish it, or put one of its own words in place
// of a fragment, ahead of the reciter. Only a word with heard words on both
// sides is asked about then.
function guided(lp, V, len, heard, ayahText, tau = GUIDE_TAU, edges = true) {
  const src = [];
  const ayah = modelWords(ayahText, src);
  if (!ayah.length || !heard.length) return { words: heard, regions: [], extras: [] };
  const regions = [], extras = [];
  const out = heard.map((w) => ({ ...w }));
  const replace = new Map();               // first heard index -> { through, words }
  for (const run of differences(heard, ayah)) {
    if (!run.e.length) {
      // Only extra words: nothing of the ayah to ask about - but said between
      // two of its words, each heard as itself, they are words added (or a
      // word said again): reported, with the word of the text they follow
      // (by its place in the text as given), for the page to judge.
      if (run.h.length && run.prev >= 0 && run.next >= 0 && run.prevE >= 0) {
        extras.push({ after: src[run.prevE], words: run.h.map((k) => ({ text: heard[k].text, start: heard[k].start, end: heard[k].end, p: heard[k].p, n: heard[k].n })) });
      }
      continue;
    }
    if (!run.h.length && (run.prev < 0 || run.next < 0)) continue; // ayah words outside what was heard
    if (!edges && (run.prev < 0 || run.next < 0)) continue;
    // Nothing heard right on either side: no place in the ayah to measure it
    // against - «الم», a breath's first sound, came out as «الضالين».
    if (run.prev < 0 && run.next < 0) continue;
    // At an edge, the ayah's words have to be close to what was heard, letter
    // for letter: a half-heard «نو» is «نوم», but «الرح يم» - one word the
    // model heard in two - is not «الرحيم الحمد», the next ayah's first word
    // written before it was said.
    if ((run.prev < 0 || run.next < 0) && run.h.length &&
        letterSimilarity(run.h.map((k) => heard[k].text).join(""), run.e.map((k) => ayah[k]).join("")) < EDGE_SIMILARITY) continue;
    const a = run.prev >= 0 ? heard[run.prev].end : 0;
    const b = run.next >= 0 ? heard[run.next].start : len;
    if (b - a < 2) { regions.push({ expected: run.e.map((k) => ayah[k]).join(" "), heard: "", gap: Infinity, accepted: false }); continue; }
    const words = run.e.map((k) => ayah[k]);
    // Every word on its own frames: one wrong word is not averaged away by
    // a misread one beside it.
    const gaps = wordGaps(lp, V, a, b, words);
    const gap = Math.max(...gaps);
    const accepted = gap <= tau;
    regions.push({ expected: words.join(" "), heard: run.h.map((k) => heard[k].text).join(" "), gap: Math.round(gap * 1000) / 1000, accepted });
    if (accepted) {
      if (run.h.length) replace.set(run.h[0], { through: run.h[run.h.length - 1], words, start: heard[run.h[0]].start, end: heard[run.h[run.h.length - 1]].end });
      else replace.set(`after${run.prev}`, { words, start: a, end: b });
    }
  }
  const result = [];
  for (let k = 0; k < out.length; k++) {
    const r = replace.get(k);
    if (r) { r.words.forEach((w) => result.push({ text: w, start: r.start, end: r.end })); k = r.through; }
    else result.push(out[k]);
    const after = replace.get(`after${k}`);
    if (after) after.words.forEach((w) => result.push({ text: w, start: after.start, end: after.end }));
  }
  return { words: result, regions, extras };
}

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
      // Run once on a moment of near-silence before saying it is ready: the
      // first run of a session is the slow one (memory, kernels), and it is
      // paid here, at load, not on the first words of the first recitation
      // (the basmala, written late).
      try {
        const warm = new Float32Array(SR);
        for (let i = 0; i < warm.length; i++) warm[i] = (Math.random() - 0.5) * 1e-3;
        const { feats, frames } = fbank(warm);
        await session.run({
          x: new ort.Tensor("float32", feats, [1, frames, BINS]),
          x_lens: new ort.Tensor("int64", BigInt64Array.from([BigInt(frames)]), [1]),
        });
      } catch (e) { /* only a warming */ }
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
            if (!cur) cur = { text: "", start: i, end: i, p: 0, n: 0 };
            cur.text += TOKENS[best] || ""; cur.end = i + 1;
            cur.p += Math.exp(bv); cur.n++;
          }
        }
        prev = best;
      }
      if (cur) words.push(cur);
      const raw = words.map((w) => w.text).join(" ");
      // Guided by the ayah when the app says which it is (frames still).
      let final = words, regions = [], extras = [];
      if (msg.expected) ({ words: final, regions, extras } = guided(lp.data, V, len, words, msg.expected, msg.tau == null ? GUIDE_TAU : msg.tau, !msg.live));
      for (const ex of extras) for (const w of ex.words) {
        w.start = Math.round(w.start * perFrame); w.end = Math.round(w.end * perFrame);
        if (w.n) w.conf = Math.round((w.p / w.n) * 1000) / 1000;
        delete w.p; delete w.n;
      }
      // Each word's own confidence (the mean probability of its letters), where
      // it was written by the model rather than put in by the guide.
      for (const w of final) {
        w.start = Math.round(w.start * perFrame); w.end = Math.round(w.end * perFrame);
        if (w.n) w.conf = Math.round((w.p / w.n) * 1000) / 1000;
        delete w.p; delete w.n;
      }
      postMessage({ type: "result", id: msg.id, text: final.map((w) => w.text).join(" "), raw, regions, extras, words: final, frames,
        confidence: letters ? sure / letters : 0,
        ms: { feat: Math.round(t1 - t0), infer: Math.round(t2 - t1) } });
    }
  } catch (err) {
    postMessage({ type: "error", id: msg.id, message: String(err && err.message || err) });
  }
};
