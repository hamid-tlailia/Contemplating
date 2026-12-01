// صفحة «سمِّع على الصفحة» قبل فصل المحرّك وبعده: السيناريوهات نفسها، والحالة بعد كلّ حدثٍ متطابقة.
const { chromium, SURAH, ok, boot, rng } = require("./lib.js");
const spoken = (w) => w.replace(/[ً-ٰٟۖ-ۭ]/g, "").replace(/ٱ/g, "ا").replace(/ـ/g, "");
const NOISE = ["يعني", "من", "على", "الله", "طيب", "في"];

function scenario(seed, [s, from, to]) {
  const R = rng(seed);
  const ayahs = SURAH(s).ayahs.slice(from - 1, to).map((a) => a.text.split(/\s+/).filter((w) => /[ء-يٱ]/.test(w)).map(spoken));
  const steps = [];
  let prevBreath = null;
  for (let ai = 0; ai < ayahs.length; ai++) {
    if (ai > 0 && R() < 0.05) continue;                       // an ayah skipped whole
    const words = ayahs[ai];
    for (let b = 0; b < words.length; ) {
      const len = 3 + Math.floor(R() * 7);
      let breath = words.slice(b, b + len);
      b += len;
      if (R() < 0.08 && prevBreath) steps.push({ k: "f", t: prevBreath.slice(-3).join(" ") }); // a re-sent tail
      let said = breath.filter(() => R() > 0.08);              // dropped words
      if (R() < 0.06) said.splice(Math.floor(R() * (said.length + 1)), 0, NOISE[Math.floor(R() * NOISE.length)]);
      for (let k = 1; k <= said.length; k++) {                  // the interim grows
        const guess = said.slice(0, k);
        if (R() < 0.1) guess[guess.length - 1] = NOISE[Math.floor(R() * NOISE.length)]; // a guess revised later
        steps.push({ k: "i", t: guess.join(" ") });
      }
      steps.push({ k: "f", t: said.join(" ") });
      if (R() < 0.3) steps.push({ k: "end" });
      prevBreath = said;
    }
  }
  return steps;
}

async function run(browser, port, range, steps) {
  const { page, ctx, errs } = await boot(browser, { port, ayahs: [range] });
  const snaps = await page.evaluate(async ([range, steps]) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    switchTab("review"); await wait(200);
    openReciteSession({ kind: "surah", surah: range[0], from: range[1], to: range[2] }); await wait(300);
    document.getElementById("btn-recite-start").click(); await wait(200);
    document.getElementById("btn-recite-mic").click(); await wait(80);
    const out = [];
    for (const st of steps) {
      if (st.k === "i") window.__interim(st.t); else if (st.k === "f") window.__final(st.t); else window.__end();
      await wait(st.k === "end" ? 40 : 4);
      out.push(`${recitePointer}|${[...reciteStumbles].sort((a, b) => a - b).join(",")}|${document.getElementById("recite-alert").textContent}`);
      if (recitePointer >= reciteFlat.length) break;
    }
    return { out, total: reciteFlat.length, end: recitePointer };
  }, [range, steps]);
  await ctx.close();
  return { ...snaps, errs };
}

(async () => {
  const browser = await chromium.launch();
  const RANGES = [[1, 1, 7], [2, 1, 20], [55, 1, 30], [11, 100, 110], [2, 135, 145], [112, 1, 4]];
  const N = +(process.env.N || 36);
  let bad = 0, steps = 0, errors = 0; const reach = [];
  for (let seed = 1; seed <= N; seed++) {
    const range = RANGES[seed % RANGES.length];
    const sc = scenario(seed * 7919, range);
    const [a, b] = await Promise.all([run(browser, 9192, range, sc), run(browser, 9191, range, sc)]);
    steps += a.out.length; reach.push(`${b.end}/${b.total}`);
    errors += a.errs.length + b.errs.length;
    const same = a.out.length === b.out.length && a.out.every((x, i) => x === b.out[i]);
    if (!same) {
      bad++;
      const i = a.out.findIndex((x, k) => x !== b.out[k]);
      console.log(`✗ بذرة ${seed} ${range.join(":")} · أوّل اختلاف عند الخطوة ${i}: «${sc[i] && sc[i].t}»\n   قبل: ${a.out[i]}\n   بعد: ${b.out[i]}`);
    }
    if (a.errs.length || b.errs.length) console.log("   أخطاء:", a.errs, b.errs);
  }
  console.log("بلغ المؤشّر:", reach.join(" "));
  console.log(`${ok(!bad && !errors)} ${N} سيناريو · ${steps} حدث · اختلافات ${bad} · أخطاء JS ${errors}`);
  await browser.close();
  process.exitCode = bad || errors ? 1 : 0;
})();
