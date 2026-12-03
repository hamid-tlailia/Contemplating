// Motion in the app, through Motion's mini animate (js/vendor/motion-mini.js,
// 3 KB): the browser's own animation engine (WAAPI) - transform and opacity
// only, run off the main thread - with an easing that settles like a spring.
//   - a tab arriving: its cards rise into place one after another;
//   - a sheet opening (settings, the voice test, the info and confirm
//     dialogs, «صحّح نطقك», the recite result): it rises and settles;
//   - a button pressed: it gives a little, and springs back.
// Nothing here changes what is on the page, only how it arrives; and none of
// it runs for anyone who has asked their phone for less motion.
(() => {
  const M = window.Motion;
  if (!M || !M.animate) return;
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)");
  if (reduce && reduce.matches) return;
  document.documentElement.classList.add("motion-fx");

  const EASE = [0.22, 1, 0.36, 1];          // fast out, long soft landing
  const SPRING = [0.34, 1.56, 0.64, 1];     // a touch past, and back
  // What an animation leaves inline is taken off when it ends: a transform
  // left on a card (even translateY(0)) makes it the box a fixed child
  // (the typing field pinned over the keyboard) positions itself in.
  const run = (el, kf, opts) => {
    try {
      const a = M.animate(el, kf, opts);
      const clean = () => { el.style.transform = ""; el.style.opacity = ""; };
      if (a && a.finished) a.finished.then(clean, clean); else setTimeout(clean, ((opts.duration || 0.4) + (opts.delay || 0)) * 1000 + 50);
      return a;
    } catch (e) { return null; }
  };

  // ---- a tab arriving ----
  // The cards in view, one after another; a tab swiped in slides as a whole
  // (its own CSS), and is left to it.
  const enterTab = (panel) => {
    if (panel.classList.contains("slide-from-left") || panel.classList.contains("slide-from-right")) return;
    const kids = [...panel.children].filter((el) => {
      if (el.offsetParent === null || el.classList.contains("hidden")) return false;
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.top < window.innerHeight;
    }).slice(0, 8);
    kids.forEach((el, i) => run(el, { opacity: [0, 1], transform: ["translateY(14px)", "none"] }, { duration: 0.42, delay: i * 0.04, ease: EASE }));
  };
  const tabs = document.querySelectorAll(".tab-panel");
  const seen = new WeakMap();
  const tabObserver = new MutationObserver((list) => {
    for (const m of list) {
      const el = m.target;
      const on = el.classList.contains("active");
      if (on && !seen.get(el)) enterTab(el);
      seen.set(el, on);
    }
  });
  tabs.forEach((t) => { seen.set(t, t.classList.contains("active")); tabObserver.observe(t, { attributes: true, attributeFilter: ["class"] }); });

  // ---- a sheet opening ----
  const SHEETS = [
    ["settings-overlay", ".settings-panel"],
    ["voice-modal-overlay", ".voice-modal"],
    ["info-modal-overlay", ".info-modal"],
    ["lahn-practice", ".lp-card"],
  ];
  for (const [id, inner] of SHEETS) {
    const host = document.getElementById(id);
    if (!host) continue;
    let open = !host.classList.contains("modal-closed");
    new MutationObserver(() => {
      const now = !host.classList.contains("modal-closed");
      if (now && !open) {
        const el = host.querySelector(inner) || host;
        run(el, { opacity: [0, 1], transform: ["translateY(28px) scale(0.97)", "none"] }, { duration: 0.46, ease: EASE });
      }
      open = now;
    }).observe(host, { attributes: true, attributeFilter: ["class"] });
  }
  // ---- the result of a page recited: its parts, in order ----
  const summary = document.getElementById("recite-summary");
  if (summary) {
    let shown = !summary.classList.contains("hidden");
    new MutationObserver(() => {
      const now = !summary.classList.contains("hidden");
      if (now && !shown) {
        requestAnimationFrame(() => [...summary.children].slice(0, 6).forEach((el, i) =>
          run(el, { opacity: [0, 1], transform: ["translateY(16px)", "none"] }, { duration: 0.5, delay: 0.05 + i * 0.06, ease: EASE })));
      }
      shown = now;
    }).observe(summary, { attributes: true, attributeFilter: ["class"] });
  }

  // ---- a press ----
  const PRESSABLE = ".btn, .icon-only-btn, .hdr-btn, .tab-btn, .lp-btn, .lp-mic, .mic-btn, .dash-recite, .set-seg button";
  let held = null;
  document.addEventListener("pointerdown", (e) => {
    const el = e.target.closest && e.target.closest(PRESSABLE);
    if (!el || el.disabled) return;
    held = el;
    run(el, { transform: ["scale(1)", "scale(0.95)"] }, { duration: 0.12, ease: EASE });
  }, { passive: true });
  const release = () => {
    const el = held; held = null;
    if (el) run(el, { transform: ["scale(0.95)", "scale(1)"] }, { duration: 0.32, ease: SPRING });
  };
  document.addEventListener("pointerup", release, { passive: true });
  document.addEventListener("pointercancel", release, { passive: true });
})();
