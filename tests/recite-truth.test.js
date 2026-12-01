// recite-diff's scenarios, scored against what was really said - for a change
// meant to alter the page's behaviour, where recite-diff can only say that it
// did. Per scenario, the build before (PORT 9192) and this one (9191):
//   fs     words marked as passed over that were said
//   miss   words left out and not marked
//   early  the page written past the furthest word said so far
//   end    where the pointer ended
// It passes when this build is no worse than the one before on any of them.
//   node tests/recite-truth.test.js
const { chromium, SURAH, boot, rng } = require("./lib.js");
const spoken = (w) => w.replace(/[ً-ٰٟۖ-ۭ]/g, "").replace(/ٱ/g, "ا").replace(/ـ/g, "");
const NOISE = ["يعني", "من", "على", "الله", "طيب", "في"];
function scenario(seed, [s, from, to]) {
  const R = rng(seed);
  const ayahs = SURAH(s).ayahs.slice(from - 1, to).map((a) => a.text.split(/\s+/).filter((w) => /[ء-يٱ]/.test(w)).map(spoken));
  const steps = []; let prevBreath = null; let flat = 0; const saidIdx = new Set(); const sayAt = [];
  for (let ai = 0; ai < ayahs.length; ai++) {
    const words = ayahs[ai];
    if (ai > 0 && R() < 0.05) { flat += words.length; continue; }
    for (let b = 0; b < words.length; ) {
      const len = 3 + Math.floor(R() * 7);
      const idxs = []; for (let k = b; k < Math.min(words.length, b + len); k++) idxs.push(flat + k);
      let breath = words.slice(b, b + len);
      b += len;
      if (R() < 0.08 && prevBreath) steps.push({ k: "f", t: prevBreath.slice(-3).join(" ") });
      const keepMask = breath.map(() => R() > 0.08);
      let said = breath.filter((_, j) => keepMask[j]);
      const saidI = idxs.filter((_, j) => keepMask[j]);
      if (R() < 0.06) said.splice(Math.floor(R() * (said.length + 1)), 0, NOISE[Math.floor(R() * NOISE.length)]);
      // the furthest word index said by each interim step (approx: count real words in guess)
      let real = 0;
      for (let k = 1; k <= said.length; k++) {
        const guess = said.slice(0, k);
        if (R() < 0.1) guess[guess.length - 1] = NOISE[Math.floor(R() * NOISE.length)];
        if (!NOISE.includes(said[k - 1]) || saidI.length > real) { if (real < saidI.length && said[k-1] === words[saidI[real] - flat]) real++; }
        steps.push({ k: "i", t: guess.join(" "), upto: real ? saidI[real - 1] : (idxs[0] - 1) });
      }
      saidI.forEach((x) => saidIdx.add(x));
      steps.push({ k: "f", t: said.join(" "), upto: saidI.length ? saidI[saidI.length - 1] : idxs[0] - 1 });
      if (R() < 0.3) steps.push({ k: "end" });
      prevBreath = said;
    }
    flat += words.length;
  }
  return { steps, saidIdx, total: flat };
}
async function run(browser, port, range, steps) {
  const { page, ctx } = await boot(browser, { port, ayahs: [range] });
  const r = await page.evaluate(async ([range, steps]) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    switchTab("review"); await wait(200);
    openReciteSession({ kind: "surah", surah: range[0], from: range[1], to: range[2] }); await wait(300);
    document.getElementById("btn-recite-start").click(); await wait(200);
    document.getElementById("btn-recite-mic").click(); await wait(80);
    let maxSaid = -1, early = 0, earlyAt = [];
    for (const st of steps) {
      if (st.upto != null) maxSaid = Math.max(maxSaid, st.upto);
      if (st.k === "i") window.__interim(st.t); else if (st.k === "f") window.__final(st.t); else window.__end();
      await wait(st.k === "end" ? 40 : 4);
      // the pointer beyond the furthest word said so far, by more than one
      if (recitePointer - 1 > maxSaid + 0 && !earlyAt.includes(recitePointer)) { early++; earlyAt.push(recitePointer); }
      if (recitePointer >= reciteFlat.length) break;
    }
    return { end: recitePointer, stumbles: [...reciteStumbles], early };
  }, [range, steps]);
  await ctx.close();
  return r;
}
(async () => {
  const browser = await chromium.launch();
  const RANGES = [[1, 1, 7], [2, 1, 20], [55, 1, 30], [11, 100, 110], [2, 135, 145], [112, 1, 4]];
  const N = +(process.env.N || 36);
  const tot = { old: { fs: 0, miss: 0, early: 0, end: 0 }, neu: { fs: 0, miss: 0, early: 0, end: 0 } };
  for (let seed = 1; seed <= N; seed++) {
    const range = RANGES[seed % RANGES.length];
    const { steps, saidIdx, total } = scenario(seed * 7919, range);
    const [a, b] = await Promise.all([run(browser, 9192, range, steps), run(browser, 9191, range, steps)]);
    const score = (x) => ({ fs: x.stumbles.filter((k) => saidIdx.has(k)).length, miss: [...Array(Math.min(x.end, total)).keys()].filter((k) => !saidIdx.has(k) && !x.stumbles.includes(k)).length, early: x.early, end: x.end });
    const sa = score(a), sb = score(b);
    for (const k of ["fs", "miss", "early", "end"]) { tot.old[k] += sa[k]; tot.neu[k] += sb[k]; }
    if (JSON.stringify(sa) !== JSON.stringify(sb)) console.log(`seed ${seed} ${range.join(":")} قبل ${JSON.stringify(sa)} بعد ${JSON.stringify(sb)} (من ${total})`);
  }
  console.log("المجموع قبل", JSON.stringify(tot.old), "بعد", JSON.stringify(tot.neu));
  await browser.close();
  const worse = tot.neu.fs > tot.old.fs || tot.neu.miss > tot.old.miss || tot.neu.early > tot.old.early || tot.neu.end < tot.old.end;
  console.log(worse ? "✗ أسوأ من الإصدار السابق" : "✓ ليس أسوأ من الإصدار السابق في شيء");
  process.exitCode = worse ? 1 : 0;
})();
