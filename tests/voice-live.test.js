// العرض المباشر في نافذة «اختبار التسميع»: ما يُكتب، وما يُعلَّم، وما لا يُكشف.
const { chromium, ok, boot } = require("./lib.js");
const { CASES } = require("./voice-cases.js");
const EXPECT = { 1: [7, 0, 0], 2: [6, 1, 0], 3: [6, 1, 1], 4: [7, 0, 1], 5: [7, 0, 0], 6: [5, 2, 0], 8: [7, 0, 0], 9: [7, 0, 0], 14: [null, 0, 0] };
(async () => {
  const browser = await chromium.launch();
  let bad = 0;
  for (const c of CASES) {
    const { page, ctx, errs } = await boot(browser, { ayahs: [[2, 1, 5]] });
    const r = await page.evaluate(async (c) => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      openVoiceModal(c.text, () => {}, {});
      await wait(50);
      document.getElementById("btn-voice-mic").click(); await wait(40);
      const quran = quranWords(c.text);
      const trace = [];
      let monotonic = true, revealed = [], prevSaid = -1, prevStates = [];
      for (const [k, t] of c.steps) {
        if (k === "i") window.__interim(t); else if (k === "f") window.__final(t); else if (k === "end") window.__end(); else await wait(t);
        await wait(5);
        const slots = [...document.querySelectorAll("#voice-live-words .vl-word")];
        const states = slots.map((s) => s.dataset.state);
        const said = states.filter((x) => x === "said").length;
        if (said < prevSaid) monotonic = false;
        states.forEach((st, i) => { if (prevStates[i] === "said" && st !== "said") monotonic = false; });
        // Nothing of a word not yet said is in the page - not shown, not hidden -
        // except the one being said (الكتابة الحيّة): at the reciter's place, and
        // only once the start of it has been heard.
        slots.forEach((s, i) => {
          if (states[i] === "said" || !s.textContent) return;
          if (states[i] === "hearing" && i === voiceLive.pointer) return;
          revealed.push(i);
        });
        prevSaid = said; prevStates = states;
        trace.push(states.map((x) => ({ said: "■", missed: "✕", next: "▸", hearing: "◐", waiting: "·" }[x])).join(""));
      }
      const allText = document.getElementById("voice-live").textContent;
      const leaked = quran.filter((w, i) => prevStates[i] !== "said" && prevStates[i] !== "hearing" && allText.includes(w));
      const widths = new Set([...document.querySelectorAll("#voice-live-words .vl-waiting, #voice-live-words .vl-next, #voice-live-words .vl-missed")].map((s) => Math.round(s.getBoundingClientRect().width)));
      return { n: quran.length, said: voiceLive.pointer - voiceLive.stumbles.size, missed: voiceLive.stumbles.size, extras: voiceLive.stream.extras,
        count: document.getElementById("voice-live-count").textContent, monotonic, revealed, leaked, widths: [...widths], trace: trace.slice(-4) };
    }, c);
    const e = EXPECT[c.id];
    const pass = r.monotonic && !r.revealed.length && !r.leaked.length && r.widths.length <= 1 && !errs.length &&
      (!e || ((e[0] == null || r.said === e[0]) && r.missed === e[1] && r.extras === e[2])) &&
      (e || (r.said === r.n && r.missed === 0 && r.extras === 0));
    if (!pass) bad++;
    console.log(`${ok(pass)} [${c.id}] ${c.name}: «${r.count}» · ثابت ${ok(r.monotonic)} · لا كشف ${ok(!r.revealed.length && !r.leaked.length)} · خانات بعرضٍ واحد ${ok(r.widths.length <= 1)} (${r.widths.join(",")}px)`);
    if (!pass || process.env.TRACE) console.log("   ", r.trace.join("  "), JSON.stringify({ said: r.said, missed: r.missed, extras: r.extras, n: r.n, errs }));
    await ctx.close();
  }
  console.log(`\nفشل ${bad}`);
  await browser.close();
  process.exitCode = bad ? 1 : 0;
})();
