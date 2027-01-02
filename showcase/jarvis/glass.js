// Shared surface and drawing tokens, in both styles (style.js). Everything drawn on the overlay asks here for its frames,
// cards and buttons: the Pixel style steps the corners and glows at the edge, the new style is smooth rounded glass.
(() => {
  const R = window.Jarvis;
  if (!R || typeof document === 'undefined') return;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ACC = '#78ffe2', HOT = '#e6fffa', MID = '#28c4b8', DEEP = '#0e5c60', EDGE = 'rgba(3,39,34,0.6)';
  const GLASS = 'rgba(6,22,24,0.94)', TEXT = '#dcfff6', DIM = '#8ab8b0', CORAL = '#ff8a7a', NOTE = '#e9a196';
  const BORDER = '#478e84', PANEL = '#061618', INKDARK = '#032722', RADIUS = 12;
  const DATA = [ACC, '#7cc8ff', '#ffcf5c', '#b9a4ff', CORAL, '#b6f36b'];
  const motion = (seconds) => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : seconds;
  const MONO = '"Martian Mono", "Jarvis Arabic", ui-monospace, monospace';
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const rgba = (h, a) => `rgba(${hex(h).join(',')},${a})`;

  for (const [role, value] of Object.entries({ ink: TEXT, muted: DIM, mint: ACC, edge: BORDER, panel: GLASS, dark: INKDARK, error: CORAL, mono: MONO, radius: `${RADIUS}px`, fade: `${motion(0.16)}s` })) {
    document.documentElement.style.setProperty(`--roam-${role}`, value);
  }

  // Which style is being drawn right now. Pages without style.js are pixel, as they always were.
  const pixel = () => window.JarvisStyle?.now !== 'new';

  // The outline, clockwise from the top-left; tail: { side: 'top'|'right'|'bottom'|'left', at, to: [x, y] } adds a
  // stepped tail on that side, centred at `at` along it and stepping toward the point `to`.
  function stepped(x, y, w, h, c = 8, tail = null) {
    const s = c / 2, b = y + h, r = x + w;
    const pts = [[x + c, y], [r - c, y], [r - c, y + s], [r - s, y + s], [r - s, y + c], [r, y + c], [r, b - c], [r - s, b - c], [r - s, b - s], [r - c, b - s], [r - c, b],
      [x + c, b], [x + c, b - s], [x + s, b - s], [x + s, b - c], [x, b - c], [x, y + c], [x + s, y + c], [x + s, y + s], [x + c, y + s]];
    if (!tail) return pts;
    // Each side as the path walks it: where it starts, its direction, its outward normal, and the point it follows.
    const SIDE = { top: [[x, y], [1, 0], [0, -1], 0], right: [[r, y], [0, 1], [1, 0], 5], bottom: [[r, b], [-1, 0], [0, 1], 10], left: [[x, b], [0, -1], [-1, 0], 15] }[tail.side];
    if (!SIDE) return pts;
    const [o, e, n, after] = SIDE, len = Math.abs(e[0]) ? w : h;
    // Position along the walked side, kept clear of the corners.
    const w0 = tail.w ?? 12, along = clamp(Math.abs(e[0]) ? (tail.at - o[0]) * e[0] : (tail.at - o[1]) * e[1], c + w0 / 2 + 2, len - c - w0 / 2 - 2);
    const base = [o[0] + e[0] * along, o[1] + e[1] * along];
    const to = tail.to ?? [base[0] + n[0] * 14, base[1] + n[1] * 14];
    const depth = clamp((to[0] - base[0]) * n[0] + (to[1] - base[1]) * n[1], 6, tail.max ?? 18), shift = (to[0] - base[0]) * e[0] + (to[1] - base[1]) * e[1];
    const hs = depth / 3, ws = [w0, w0 * 0.66, w0 * 0.33], ds = [0, shift * 0.45, shift * 0.8];
    const P = (a, d) => [base[0] + e[0] * a + n[0] * d, base[1] + e[1] * a + n[1] * d];
    const t = [P(-ws[0] / 2, 0), P(-ws[0] / 2, hs), P(ds[1] - ws[1] / 2, hs), P(ds[1] - ws[1] / 2, 2 * hs), P(ds[2] - ws[2] / 2, 2 * hs), P(ds[2] - ws[2] / 2, 3 * hs),
      P(ds[2] + ws[2] / 2, 3 * hs), P(ds[2] + ws[2] / 2, 2 * hs), P(ds[1] + ws[1] / 2, 2 * hs), P(ds[1] + ws[1] / 2, hs), P(ws[0] / 2, hs), P(ws[0] / 2, 0)];
    pts.splice(after + 1, 0, ...t);
    return pts;
  }
  const steppedPath = (x, y, w, h, c, tail) => { const p = new Path2D(); stepped(x, y, w, h, c, tail).forEach((q, i) => (i ? p.lineTo(q[0], q[1]) : p.moveTo(q[0], q[1]))); p.closePath(); return p; };

  // The stepped corner that stands in for a rounded one: 8 on a card, 4 on a button, never more than a small box holds.
  const corner = (radius, w, h) => Math.max(2, Math.min(radius * 2 / 3, Math.min(w, h) / 3));

  function surface(x, y, w, h, radius = RADIUS, tail) {
    if (pixel()) return steppedPath(x, y, w, h, corner(radius, w, h), tail);
    const p = new Path2D(), r = Math.min(radius, w / 2, h / 2);
    if (!tail) { p.roundRect(x, y, w, h, r); return p; }
    // Walk clockwise so the tail replaces the border rather than crossing it.
    function side(name, a, b, dx, dy, length) {
      const point = (u, depth = 0) => [a + dx * u + dy * depth, b + dy * u - dx * depth];
      if (tail.side === name && length > 2 * r + 4) {
        const half = Math.min((tail.w ?? 14) / 2, length / 2 - r);
        const at = clamp(dx ? (tail.at - a) * dx : (tail.at - b) * dy, r + half, length - r - half);
        const [tx, ty] = tail.to ?? point(at, 14), d = clamp((tx - a) * dy - (ty - b) * dx, 6, tail.max ?? 18);
        p.lineTo(...point(at - half));
        p.quadraticCurveTo(...point(at - half / 2), ...point((tx - a) * dx + (ty - b) * dy, d));
        p.quadraticCurveTo(...point(at + half / 2), ...point(at + half));
      }
      p.arcTo(...point(length), ...point(length, -r), r);
    }
    p.moveTo(x + r, y); side('top', x, y, 1, 0, w); side('right', x + w, y, 0, 1, h);
    side('bottom', x + w, y + h, -1, 0, w); side('left', x, y + h, 0, -1, h);
    p.closePath(); return p;
  }
  // Pixel: dark glass with a soft shadow, the accent edge with its glow, and a glint along the top.
  function pixelChrome(c, path, x, y, w, o) {
    const edge = o.edge || ACC;
    c.save();
    c.fillStyle = o.fill || GLASS; c.shadowColor = 'rgba(0,0,0,0.35)'; c.shadowBlur = 14; c.shadowOffsetY = 4; c.fill(path);
    c.shadowColor = /^#/.test(edge) ? rgba(edge, 0.7) : edge; c.shadowBlur = 8; c.shadowOffsetY = 0; c.strokeStyle = edge; c.lineWidth = 1.5; c.globalAlpha *= 0.9; c.stroke(path);
    if (o.glint !== false && w > 24) { c.globalAlpha *= 0.6; c.shadowBlur = 0; c.strokeStyle = '#ffffff'; c.lineWidth = 1; c.beginPath(); c.moveTo(x + 12, y + 1.5); c.lineTo(x + Math.min(w * 0.45, 90), y + 1.5); c.stroke(); }
    c.restore();
  }
  function chrome(c, x, y, w, h, o = {}) {
    const path = o.path || surface(x, y, w, h, o.corner, o.tail);
    if (pixel()) return pixelChrome(c, path, x, y, w, o);
    c.save(); c.fillStyle = o.fill || GLASS; c.shadowColor = 'rgba(0,0,0,0.26)'; c.shadowBlur = 12; c.shadowOffsetY = 4; c.fill(path);
    c.shadowBlur = c.shadowOffsetY = 0; c.strokeStyle = o.edge || BORDER; c.lineWidth = 1; c.stroke(path); c.restore();
  }

  const roundness = () => document.documentElement.style.setProperty('--roam-radius', pixel() ? '0px' : `${RADIUS}px`);
  roundness(); window.JarvisStyle?.onchange(roundness);

  // The cards that are page elements (agents, research, the ask field) in the Pixel style: the same frame as the panel's,
  // the edge colour clipped to stepped corners with the glass inside it.
  const frames = document.createElement('style');
  frames.textContent = `
html[data-style="pixel"] { --s: 2px; --roam-steps: polygon(
    calc(var(--s) * 2) 0, calc(100% - var(--s) * 2) 0, calc(100% - var(--s) * 2) var(--s), calc(100% - var(--s)) var(--s),
    calc(100% - var(--s)) calc(var(--s) * 2), 100% calc(var(--s) * 2), 100% calc(100% - var(--s) * 2),
    calc(100% - var(--s)) calc(100% - var(--s) * 2), calc(100% - var(--s)) calc(100% - var(--s)),
    calc(100% - var(--s) * 2) calc(100% - var(--s)), calc(100% - var(--s) * 2) 100%, calc(var(--s) * 2) 100%,
    calc(var(--s) * 2) calc(100% - var(--s)), var(--s) calc(100% - var(--s)), var(--s) calc(100% - var(--s) * 2),
    0 calc(100% - var(--s) * 2), 0 calc(var(--s) * 2), var(--s) calc(var(--s) * 2), var(--s) var(--s), calc(var(--s) * 2) var(--s)); }
html[data-style="pixel"] :is(.rp, .ah, .ahs, .ab) { border: 0; border-radius: 0; box-shadow: none; padding: 2px; background: #4fbfa9; clip-path: var(--roam-steps); }
html[data-style="pixel"] :is(.rp, .ah, .ahs) { filter: drop-shadow(0 0 10px rgba(120, 255, 226, .18)) drop-shadow(0 8px 22px rgba(0, 0, 0, .45)); }
html[data-style="pixel"] :is(.rp-in, .ah-in, .ahs-in, .ab-in) { background: rgba(5, 18, 20, .97); border-radius: 0; clip-path: var(--roam-steps); }
html[data-style="pixel"] .ab:focus-within { background: ${ACC}; }
html[data-style="pixel"] .ab-mark { border-radius: 0; }
html[data-style="pixel"] :is(.ah-chip, .ahs-chip) { border-radius: 0; box-shadow: inset 0 0 0 1.5px ${ACC};
  --c: 4px; clip-path: polygon(var(--c) 0, calc(100% - var(--c)) 0, 100% var(--c), 100% calc(100% - var(--c)), calc(100% - var(--c)) 100%, var(--c) 100%, 0 calc(100% - var(--c)), 0 var(--c)); }
`;
  document.head.appendChild(frames);

  const meas = document.createElement('canvas').getContext('2d');
  const textW = (s, font) => { meas.font = font; return meas.measureText(String(s ?? '')).width; };
  // Words typing themselves in; the last couple land white. Returns the full width.
  function typed(c, str, x, y, font, color, u = 1, o = {}) {
    str = String(str ?? '');
    c.save(); c.font = R.rtlFont ? R.rtlFont(str, font) : font; c.textBaseline = o.baseline || 'middle'; c.textAlign = 'left';
    const full = c.measureText(str).width, x0 = o.anchor === 'middle' ? x - full / 2 : o.anchor === 'end' ? x - full : x;
    const n = Math.floor(str.length * clamp(u, 0, 1));
    if (n >= str.length) { c.fillStyle = color; c.fillText(str, x0, y); }
    else if (n > 0) { const head = str.slice(0, Math.max(0, n - 2)); c.fillStyle = color; c.fillText(head, x0, y); c.fillStyle = '#ffffff'; c.fillText(str.slice(head.length, n), x0 + c.measureText(head).width, y); }
    c.restore();
    return full;
  }
  // Lines of at most w px (a word wider than a line is broken); past max rows the last one ends in an ellipsis.
  function wrapRows(str, w, font, max = Infinity) {
    meas.font = font;
    const fits = (t) => meas.measureText(t).width <= w, rows = [];
    for (const para of String(str ?? '').split('\n')) {
      let row = '';
      for (let wd of para.split(/\s+/).filter(Boolean)) {
        const tr = row ? `${row} ${wd}` : wd;
        if (fits(tr)) { row = tr; continue; }
        if (row) { rows.push(row); row = ''; }
        while (!fits(wd)) { let k = wd.length - 1; while (k > 1 && !fits(wd.slice(0, k))) k--; rows.push(wd.slice(0, k)); wd = wd.slice(k); }
        row = wd;
      }
      rows.push(row);
    }
    if (rows.length > max) {
      const rest = rows.splice(max), full = `${rows[max - 1]} ${rest.join(' ')}`;
      let last = full;
      while (last && !fits(`${last}…`)) last = last.slice(0, -1);
      // End on a whole word when one is close, rather than mid-word.
      const sp = last.lastIndexOf(' ');
      if (full[last.length] !== ' ' && sp > last.length * 0.6) last = last.slice(0, sp);
      rows[max - 1] = `${last.trimEnd()}…`;
    }
    return rows;
  }
  // A hand-drawn ring: a slightly wobbly circle that overshoots where it closes, the same each time for one seed.
  const ringPts = (cx, cy, r, seed = 0) => Array.from({ length: 34 }, (_, i) => {
    const a = -2.2 + (i / 30) * Math.PI * 2, k = 1 + 0.06 * Math.sin(i * 1.7 + seed) + (i > 28 ? 0.08 : 0);
    return [cx + Math.cos(a) * r * k, cy + Math.sin(a) * r * k];
  });
  // The pen's stroke (a dark edge so it reads on white, then the colour with a soft glow), drawn up to u of its length.
  function pen(c, pts, color, w = 2.2, u = 1) {
    const n = Math.max(2, Math.ceil(pts.length * clamp(u, 0, 1)));
    if (u <= 0) return;
    const path = new Path2D(); pts.slice(0, n).forEach((q, i) => (i ? path.lineTo(q[0], q[1]) : path.moveTo(q[0], q[1])));
    c.save(); c.lineCap = 'round'; c.lineJoin = 'round';
    c.strokeStyle = EDGE; c.lineWidth = w + 2; c.stroke(path);
    c.shadowColor = rgba(color, 0.7); c.shadowBlur = 6; c.strokeStyle = color; c.lineWidth = w; c.stroke(path);
    c.restore();
  }

  const CHIP_F = `700 11px ${MONO}`;
  const mix = (a, b, k) => `rgb(${hex(a).map((v, i) => Math.round(v + (hex(b)[i] - v) * k)).join(',')})`;
  const chipW = (label) => Math.round(textW(label, CHIP_F) + 22);
  // Pixel: a button standing on its shadow; down presses it in. Filled is the colour, otherwise dark glass with its edge.
  function pixelFace(c, x, y, w, h, accent, o) {
    c.save();
    if (o.focus) { c.strokeStyle = HOT; c.lineWidth = 2; c.stroke(steppedPath(x - 3.5, y - 3.5, w + 7, h + 9, 6)); }
    if (o.down) c.translate(0, 2);
    const k = Math.min(4, Math.min(w, h) / 4);
    c.fillStyle = o.filled ? mix(accent, '#000000', 0.62) : 'rgba(0,0,0,0.45)'; c.fill(steppedPath(x, y + (o.down ? 1 : 3), w, h, k));
    const face = steppedPath(x, y, w, h, k);
    if (o.filled) {
      c.fillStyle = o.hover ? mix(accent, '#ffffff', 0.3) : accent; c.fill(face);
      c.fillStyle = 'rgba(255,255,255,0.55)'; c.fillRect(x + 4, y + 1, w - 8, 1.5); c.fillStyle = 'rgba(3,39,34,0.25)'; c.fillRect(x + 4, y + h - 2.5, w - 8, 1.5);
    } else {
      c.fillStyle = GLASS; c.fill(face);
      if (o.hover) { c.fillStyle = rgba(accent, 0.16); c.fill(face); }
      c.strokeStyle = accent; c.lineWidth = 1.5; c.stroke(face);
    }
    c.restore();
  }
  function chipFace(c, x, y, w, h, o = {}) {
    const accent = o.color || ACC;
    if (pixel()) return pixelFace(c, x, y, w, h, accent, o);
    c.save();
    if (o.focus) { c.strokeStyle = HOT; c.lineWidth = 2; c.stroke(surface(x - 3, y - 3, w + 6, h + 6, RADIUS + 3)); }
    const face = surface(x, y, w, h);
    c.fillStyle = o.filled ? (o.down ? mix(accent, INKDARK, .18) : o.hover ? mix(accent, HOT, .32) : accent)
      : (o.down ? DEEP : o.hover ? mix(PANEL, accent, .16) : PANEL);
    c.fill(face); c.lineWidth = 1; c.strokeStyle = o.filled || o.hover ? accent : BORDER; c.stroke(face); c.restore();
  }
  function chip(c, x, y, w, h, label, o = {}) {
    chipFace(c, x, y, w, h, o);
    if (o.down && pixel()) y += 2;
    c.save(); c.font = R.rtlFont?.(label, CHIP_F) || CHIP_F; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = o.filled ? INKDARK : TEXT;
    c.fillText(String(label ?? ''), x + w / 2, y + h / 2 + 0.5); c.restore();
  }

  R.glass = { ACC, HOT, MID, DEEP, EDGE, GLASS, TEXT, DIM, CORAL, NOTE, MONO, rgba, BORDER, PANEL, INKDARK, RADIUS, DATA, motion, surface, stepped, steppedPath, chipFace, chrome, textW, typed, wrapRows, ringPts, pen, chip, chipW, CHIP_H: 23, get pixel() { return pixel(); } };
})();
