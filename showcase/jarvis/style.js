// The look of the whole app: 'pixel' (stepped frames, LED squares, the glowing orb) or 'new' (smooth lines and rounded
// glass, from Roamies). The pages, buttons and everything they do are the same; only the drawing asks which one it is.
// The sidecar owns the choice and sends it; the last one is kept here so a window opens in it without a flash.
(() => {
  'use strict';
  const KEY = 'jarvis-style', ok = (v) => v === 'pixel' || v === 'new', heard = new Set();
  let now = new URLSearchParams(location.search).get('style');
  if (!ok(now)) { try { now = localStorage.getItem(KEY); } catch {} }
  if (!ok(now)) now = 'pixel';
  document.documentElement.dataset.style = now;
  window.JarvisStyle = {
    get now() { return now; },
    get pixel() { return now === 'pixel'; },
    set(v) {
      if (!ok(v) || v === now) return;
      now = v; document.documentElement.dataset.style = v;
      try { localStorage.setItem(KEY, v); } catch {}
      for (const fn of heard) fn(v);
    },
    onchange(fn) { heard.add(fn); return () => heard.delete(fn); },
  };
})();
