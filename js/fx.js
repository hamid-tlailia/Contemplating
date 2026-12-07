// The app's motion, by GSAP (js/vendor/gsap.min.js): transforms and opacity
// only, eased to settle the way a hand puts something down.
//   - swiping between tabs: the page follows the finger, the next one comes
//     in beside it (never over it), and on letting go it goes the rest of
//     the way - or back - at the speed it was thrown;
//   - a tab opened from the bar: its cards rise into place one after another;
//   - a sheet opening (settings, the voice test, the dialogs, «صحّح نطقك»):
//     it rises and settles; the result of a page recited, part by part;
//   - a button pressed: it gives, and springs back.
// Everything an animation sets is cleared when it ends (a transform left on
// a card makes it the box a pinned field positions itself in). None of it
// runs for anyone who has asked their phone for less motion: the plain CSS
// entrances and the old swipe stay theirs.
(() => {
  const g = window.gsap;
  if (!g) return;
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)");
  const root = document.documentElement;
  // Asked for less motion: the decoration goes (cards rising, sheets, the
  // press), but a page that follows the finger stays - that is the finger's
  // own movement, not an animation laid on top of it.
  const decorate = !(reduce && reduce.matches);
  if (decorate) root.classList.add("fx-on");
  const CLEAR = "transform,opacity";
  let swiped = false;           // the tab now arriving came by a swipe: it is in place already

  if (decorate) {
  // ---- a tab opened from the bar ----
  const enterTab = (panel) => {
    const kids = [...panel.children].filter((el) => {
      if (el.offsetParent === null || el.classList.contains("hidden")) return false;
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.top < window.innerHeight;
    }).slice(0, 8);
    if (!kids.length) return;
    g.fromTo(kids, { y: 26, opacity: 0 }, { y: 0, opacity: 1, duration: 0.55, ease: "power3.out", stagger: 0.06, clearProps: CLEAR });
  };
  const seen = new WeakMap();
  const tabObserver = new MutationObserver((list) => {
    for (const m of list) {
      const el = m.target;
      const on = el.classList.contains("active");
      if (on && !seen.get(el)) { if (swiped) swiped = false; else enterTab(el); }
      seen.set(el, on);
    }
  });
  document.querySelectorAll(".tab-panel").forEach((t) => { seen.set(t, t.classList.contains("active")); tabObserver.observe(t, { attributes: true, attributeFilter: ["class"] }); });

  // ---- a sheet opening ----
  for (const [id, inner] of [["settings-overlay", ".settings-panel"], ["voice-modal-overlay", ".voice-modal"], ["info-modal-overlay", ".info-modal"], ["lahn-practice", ".lp-card"]]) {
    const host = document.getElementById(id);
    if (!host) continue;
    let open = !host.classList.contains("modal-closed");
    new MutationObserver(() => {
      const now = !host.classList.contains("modal-closed");
      if (now && !open) {
        const el = host.querySelector(inner) || host;
        g.fromTo(el, { y: 40, scale: 0.96, opacity: 0 }, { y: 0, scale: 1, opacity: 1, duration: 0.55, ease: "expo.out", clearProps: CLEAR });
      }
      open = now;
    }).observe(host, { attributes: true, attributeFilter: ["class"] });
  }

  // ---- the result of a page recited ----
  const summary = document.getElementById("recite-summary");
  if (summary) {
    let shown = !summary.classList.contains("hidden");
    new MutationObserver(() => {
      const now = !summary.classList.contains("hidden");
      if (now && !shown) {
        requestAnimationFrame(() => g.fromTo([...summary.children].slice(0, 7), { y: 22, opacity: 0 },
          { y: 0, opacity: 1, duration: 0.6, ease: "power3.out", stagger: 0.07, delay: 0.05, clearProps: CLEAR }));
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
    g.to(el, { scale: 0.94, duration: 0.12, ease: "power2.out", overwrite: "auto" });
  }, { passive: true });
  const release = () => {
    const el = held; held = null;
    if (el) g.to(el, { scale: 1, duration: 0.5, ease: "elastic.out(1, 0.45)", overwrite: "auto", clearProps: "transform" });
  };
  document.addEventListener("pointerup", release, { passive: true });
  document.addEventListener("pointercancel", release, { passive: true });

  }

  // ---- swiping between tabs ----
  // The page under the finger moves with it; the tab beside it in the bar
  // comes in from the side the finger is pulling from (dragging right brings
  // the next tab, reading right to left, from the left), the two side by side.
  // Let go past a quarter of the width, or thrown that way, and it goes on to
  // the new tab; otherwise both go back. Nothing past the first and last tab
  // but a little give.
  const app = document.getElementById("app");
  if (!app || typeof TAB_ROUTES === "undefined") return;
  root.classList.add("fx-swipe");
  const NO_SWIPE = "input, textarea, select, [contenteditable], .swatch-grid, .mode-switch, .ayah-scroll, .mushaf-map-grid, .combo-list, .wird-week, .activity-grid, [data-no-swipe], .tabs";
  const overlayOpen = () => root.classList.contains("modal-open");
  let st = null, busy = false;
  const neighbour = (sign) => {
    const i = TAB_ROUTES.indexOf(currentTabName) + (sign > 0 ? 1 : -1);
    return i >= 0 && i < TAB_ROUTES.length ? TAB_ROUTES[i] : null;
  };
  const showPeek = (name) => {
    if (st.peek) { st.peek.classList.remove("fx-peek"); g.set(st.peek, { clearProps: "transform,top,left,width" }); st.peek = null; }
    st.peekName = name;
    if (!name) return;
    const el = document.getElementById(`tab-${name}`);
    if (!el) return;
    // Its top where the tab's top will be once it is opened (at the top of
    // the page), whatever this one is scrolled to.
    // On لوحتي the bar sits over the picture, out of the flow; on the other
    // tabs it takes its height above the page: the difference, so the tab
    // does not jump by it when it lands.
    const hdr = document.querySelector(".app-header");
    const over = (tab) => tab === "dashboard" && window.innerWidth <= 820;
    const h = hdr ? hdr.offsetHeight : 0;
    // Where it will sit once opened (the page back at its top): under the
    // bar, or under nothing on لوحتي, past the page's own padding - and so
    // where to put it now, measured from where the page's box is now.
    const pad = parseFloat(getComputedStyle(app).paddingTop) || 0;
    const top = (over(name) ? 0 : h) + pad - app.getBoundingClientRect().top;
    el.classList.add("fx-peek");
    g.set(el, { top, left: st.cur.offsetLeft, width: st.cur.offsetWidth });
    st.peek = el;
  };
  const place = (dx) => {
    const sign = dx >= 0 ? 1 : -1;
    const name = neighbour(sign);
    if (name !== st.peekName) showPeek(name);
    if (!st.peek) { g.set(st.cur, { x: dx * 0.22 }); return; }
    g.set(st.cur, { x: dx });
    g.set(st.peek, { x: dx - sign * st.w });
  };
  document.addEventListener("touchstart", (e) => {
    st = null;
    if (busy || e.touches.length !== 1 || overlayOpen()) return;
    if (e.target instanceof Element && e.target.closest(NO_SWIPE)) return;
    const cur = document.getElementById(`tab-${currentTabName}`);
    if (!cur) return;
    const t = e.touches[0];
    st = { x0: t.clientX, y0: t.clientY, mode: null, cur, w: app.clientWidth, hist: [[t.clientX, performance.now()]], peek: null, peekName: undefined };
  }, { passive: true });
  document.addEventListener("touchmove", (e) => {
    if (!st) return;
    const t = e.touches[0];
    const dx = t.clientX - st.x0, dy = t.clientY - st.y0;
    if (!st.mode) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      st.mode = Math.abs(dx) > Math.abs(dy) * 1.4 ? "h" : "v";
      if (st.mode === "v") { st = null; return; }
      st.x0 = t.clientX - Math.sign(dx) * 2;   // no jump from the dead zone
    }
    if (e.cancelable) e.preventDefault();
    st.hist.push([t.clientX, performance.now()]);
    if (st.hist.length > 6) st.hist.shift();
    place(t.clientX - st.x0);
  }, { passive: false });
  const end = () => {
    const s = st; st = null;
    if (!s || s.mode !== "h") return;
    const [x1, t1] = s.hist[s.hist.length - 1], [x0, t0] = s.hist[0];
    const v = t1 > t0 ? (x1 - x0) / (t1 - t0) : 0;       // px per ms
    const dx = x1 - s.x0, sign = dx >= 0 ? 1 : -1;
    const go = s.peek && (Math.abs(dx) > s.w * 0.25 || (Math.abs(v) > 0.4 && Math.sign(v) === sign));
    busy = true;
    if (go) {
      const left = s.w - Math.abs(dx);
      const duration = Math.max(0.16, Math.min(0.4, left / Math.max(Math.abs(v) * 1000, 1300)));
      const name = s.peekName, peek = s.peek;
      g.to(s.cur, { x: sign * s.w, duration, ease: "power2.out" });
      g.to(peek, { x: 0, duration, ease: "power2.out", onComplete: () => {
        swiped = true;
        switchTab(name);
        peek.classList.remove("fx-peek");
        g.set([s.cur, peek], { clearProps: "transform,top,left,width" });
        busy = false;
      } });
    } else {
      g.to(s.cur, { x: 0, duration: 0.32, ease: "power3.out", clearProps: "transform" });
      if (s.peek) {
        const peek = s.peek;
        g.to(peek, { x: -sign * s.w, duration: 0.32, ease: "power3.out", onComplete: () => {
          peek.classList.remove("fx-peek"); g.set(peek, { clearProps: "transform,top,left,width" }); busy = false;
        } });
      } else setTimeout(() => { busy = false; }, 320);
    }
  };
  document.addEventListener("touchend", end, { passive: true });
  document.addEventListener("touchcancel", end, { passive: true });
})();
