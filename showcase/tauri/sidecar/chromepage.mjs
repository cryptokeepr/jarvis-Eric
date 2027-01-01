// Working in the tab that's showing in Google Chrome, from inside the page, during a call. Chrome's own tool does it
// (chrome-devtools-mcp, run here as a program over stdin): a click lands on the element itself, in a fraction of a
// second and without the real mouse, where reading the window off the screen missed most of them on a heavy page.
// Chrome must be told to allow it (chrome://inspect/#remote-debugging) and asks the user each time a connection opens, so
// one is kept for the call. The connection can see every tab: only the one showing is ever worked in, and the list of
// tabs never leaves this file. Anything else (menus, PDFs, other apps) stays with the hands helper.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CHROME = /^google chrome$/i;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = 'node_modules/chrome-devtools-mcp/out/Default/gen/src/bin/chrome-devtools-mcp.js';
/** Chrome's tool, beside the app's own script, or null. */
export const chromeTool = (dir = HERE) => { const p = path.join(dir, TOOL); return existsSync(p) ? p : null; };
/** Chrome writes this while the user has remote debugging switched on. */
export const chromeAllows = (home = os.homedir()) => existsSync(path.join(home, 'Library/Application Support/Google/Chrome/DevToolsActivePort'));
// No usage reports to Google, no addresses sent out for performance data, no update checks; only what's used here.
export const TOOL_ARGS = ['--no-usage-statistics', '--no-performance-crux', '--experimentalVision', '--screenshotMaxWidth=1568', '--screenshotMaxHeight=1568',
  '--no-category-emulation', '--no-category-performance', '--no-category-network', '--no-category-memory'];
const TOOL_ENV = { CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: '1', CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: '1' };

/** Runs in the page (sent as text, so it uses nothing from outside). op: what to do; a: its arguments. */
export function inPage(op, a = {}) {
  const KEY = '__jarvisPage';
  if (!window[KEY]) Object.defineProperty(window, KEY, { value: { ids: new WeakMap(), by: new Map(), last: 0, mine: null, typing: false, user: false }, enumerable: false });
  const S = window[KEY];
  const flat = (s) => String(s ?? '').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  // Arabic is matched without its marks and with its alefs alike: a page's "مخصّصة" is a model's "مخصصة".
  const fold = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\p{Mn}\p{Cf}\u0640]/gu, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim();
  const PRESS = 'button,a[href],input,select,textarea,summary,[role=button],[role=radio],[role=checkbox],[role=tab],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=option],[role=link],[role=switch],[role=combobox],[role=treeitem],[contenteditable=""],[contenteditable=true]';
  const FIELD = 'input:not([type=button]):not([type=submit]):not([type=reset]):not([type=checkbox]):not([type=radio]):not([type=image]):not([type=file]):not([type=hidden]),textarea,[contenteditable=""],[contenteditable=true],[role=textbox],[role=searchbox]';
  const PICK = 'select,[role=combobox],[role=listbox],[aria-haspopup]';
  const inner = (f) => { try { return f.contentDocument; } catch { return null; } }; // null: another site's frame
  // Everything on the page: into open shadow roots, and frames of the same site.
  let foreign = false;
  const all = [];
  const walk = (root) => {
    for (const e of root.querySelectorAll('*')) {
      all.push(e);
      if (e.shadowRoot) walk(e.shadowRoot);
      if (e.tagName === 'IFRAME') { const d = inner(e); if (d) walk(d); else { const b = e.getBoundingClientRect(); if (b.width > 150 && b.height > 60) foreign = true; } }
    }
  };
  // Where it is in the tab's own view, frames added up.
  const box = (e) => {
    const b = e.getBoundingClientRect(); let x = b.x, y = b.y;
    for (let w = e.ownerDocument.defaultView; w && w !== window && w.frameElement; w = w.parent) { const f = w.frameElement.getBoundingClientRect(); x += f.x + w.frameElement.clientLeft; y += f.y + w.frameElement.clientTop; }
    return { x, y, width: b.width, height: b.height };
  };
  const shown = (e) => { const b = e.getBoundingClientRect(); if (b.width < 2 || b.height < 2) return false; const c = getComputedStyle(e); return c.visibility !== 'hidden' && c.display !== 'none'; };
  const up = (n) => n.parentElement ?? n.getRootNode()?.host ?? null;
  const closest = (e, sel) => { for (let n = e; n; n = up(n)) if (n.matches(sel)) return n; return null; };
  const within = (a, b) => { for (let n = b; n; n = n.parentNode ?? n.host ?? (n.defaultView !== window ? n.defaultView?.frameElement : null)) if (n === a) return true; return false; };
  const labelsOf = (e) => {
    const by = (e.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).map((i) => e.getRootNode().getElementById?.(i)?.textContent).filter(Boolean).join(' ');
    return [e.getAttribute('aria-label'), by, ...(e.labels ? [...e.labels].map((l) => l.textContent) : []), e.getAttribute('placeholder'), e.getAttribute('title'), e.getAttribute('alt'),
      /^(submit|button|reset)$/.test(e.type ?? '') && e.tagName === 'INPUT' ? e.value : null];
  };
  const nameOf = (e) => flat(labelsOf(e).find((n) => flat(n)) ?? (e.matches(FIELD) || e.tagName === 'SELECT' ? '' : e.textContent)) || flat(e.querySelector?.('[aria-label],[title],img[alt]')?.getAttribute('aria-label') ?? '');
  const roleOf = (e) => {
    const r = e.getAttribute('role'), t = e.tagName;
    if (r === 'radio' || r === 'menuitemradio' || (t === 'INPUT' && e.type === 'radio')) return 'radio';
    if (r === 'checkbox' || r === 'switch' || r === 'menuitemcheckbox' || (t === 'INPUT' && e.type === 'checkbox')) return 'checkbox';
    if (t === 'SELECT') return 'dropdown';
    if (t === 'INPUT' && e.type === 'password') return 'password field';
    if (r === 'combobox') return 'combo box';
    if (t === 'TEXTAREA' || (e.isContentEditable && !r)) return 'text area';
    if (e.matches(FIELD)) return 'text field';
    if (t === 'A' || r === 'link') return 'link';
    return r && !/^(button|presentation|none|generic|group)$/.test(r) ? r : 'button';
  };
  const stateOf = (e) => {
    if (e.type === 'password') return e.value ? `${e.value.length} characters` : '';
    if (e.tagName === 'SELECT') return flat(e.selectedOptions[0]?.textContent);
    if (e.matches('input[type=checkbox],input[type=radio]')) return e.checked ? '1' : '0';
    const c = e.getAttribute('aria-checked') ?? e.getAttribute('aria-selected');
    if (c != null) return c === 'true' ? '1' : '0';
    if (e.matches(FIELD)) return flat(e.value ?? e.textContent).slice(0, 80);
    return e.getAttribute('aria-expanded') === 'true' ? 'open' : '';
  };
  // Numbers last as long as the element and are never given to another one, in this page or the next (a.base).
  const idOf = (e) => { let id = S.ids.get(e); if (!id) { S.last = Math.max(S.last, a.base ?? 0) + 1; id = S.last; S.ids.set(e, id); S.by.set(id, new WeakRef(e)); } return id; };
  const byId = (id) => { const e = S.by.get(id)?.deref(); return e?.isConnected ? e : null; };
  const clickable = (e) => e.matches(PRESS) || (getComputedStyle(e).cursor === 'pointer' && (!up(e) || getComputedStyle(up(e)).cursor !== 'pointer'));
  const live = (e) => e.matches(PRESS) || e.tagName === 'LABEL' || getComputedStyle(e).cursor === 'pointer' || !!closest(e, 'button,a[href],[role=button],[role=link],[role=tab],[role=option],[role=menuitem],[role=radio],[role=checkbox]');
  const at = (x, y) => {
    let d = document, e = null;
    for (let i = 0; i < 20; i++) {
      const n = d.elementFromPoint(x, y);
      if (!n || n === e) break;
      e = n;
      if (e.shadowRoot) d = e.shadowRoot;
      else if (e.tagName === 'IFRAME' && inner(e)) { const f = e.getBoundingClientRect(); x -= f.x + e.clientLeft; y -= f.y + e.clientTop; d = inner(e); } else break;
    }
    return e;
  };
  // What a click on e really presses, in words: "Delete campaign" for the word "campaign" in that button.
  const presses = (e) => { const p = closest(e, PRESS) ?? e, n = nameOf(p); return n && n.length <= 120 ? n : flat(e.textContent).slice(0, 120); };
  const view = () => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, outer: [screenX, screenY, outerWidth, outerHeight] });
  const spotOf = (e) => {
    let b = box(e);
    if (b.y < 60 || b.y + Math.min(b.height, 200) > innerHeight - 20 || b.x < 0 || b.x + Math.min(b.width, 200) > innerWidth) { e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); b = box(e); }
    // A big box is pressed where it can be seen.
    const x0 = Math.max(0, b.x), y0 = Math.max(0, b.y), x1 = Math.min(innerWidth, b.x + b.width), y1 = Math.min(innerHeight, b.y + b.height);
    const near = closest(e, PRESS) ?? closest(e, 'label') ?? e;
    let cover = null;
    for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75]]) {
      const x = x0 + (x1 - x0) * fx, y = y0 + (y1 - y0) * fy, h = at(x, y);
      if (!h) continue;
      // A drawn tick box lies over its real input: the same label or button is the same thing.
      if (within(near, h) || within(e, h) || (h.contains(e) && box(h).width * box(h).height < b.width * b.height * 6) || (e.labels && [...e.labels].some((l) => within(l, h)))) return { x, y, rect: [b.x, b.y, b.width, b.height] };
      cover ??= h;
    }
    return { covered: cover ? presses(cover).slice(0, 60) : 'something', rect: [b.x, b.y, b.width, b.height] };
  };
  // The words round it that tell it from its twins: its row or card.
  const beside = (e) => { const own = fold(e.textContent); for (let n = up(e), i = 0; n && i < 7; n = up(n), i++) { const t = flat(n.innerText ?? n.textContent); if (fold(t).length > own.length + 2) return t.slice(0, 70); } return ''; };

  // Every trip into the page takes a tenth of a second, so one carries several things: listening for the user's own click
  // or key (they've taken over), what the page is now, and the spot or keys Jarvis is about to press.
  if (!S.on) {
    S.on = true;
    addEventListener('mousedown', (e) => { if (e.isTrusted && !(S.mine && Date.now() < S.mine.until && Math.hypot(e.clientX - S.mine.x, e.clientY - S.mine.y) < 3)) S.user = true; }, true);
    addEventListener('keydown', (e) => { if (e.isTrusted && !(S.typing > Date.now())) S.user = true; }, true);
  }
  if (a.start) S.user = false;
  if (a.keys != null) S.typing = Date.now() + a.keys;
  const now = () => ({ user: S.user, url: location.href, ready: document.readyState, pdf: document.contentType === 'application/pdf', view: view() });
  const pressing = (x, y) => { S.mine = { x, y, until: Date.now() + 4000 }; };
  if (op === 'state') return now();
  if (op === 'at') { const e = at(a.x, a.y), b = e && box(e); pressing(a.x, a.y); return e ? { ...now(), name: presses(e), rect: [b.x, b.y, b.width, b.height], password: e.type === 'password' } : { ...now(), none: true }; }
  const active = () => { let e = document.activeElement; for (let i = 0; i < 20 && e; i++) { const n = e.shadowRoot?.activeElement ?? (e.tagName === 'IFRAME' ? inner(e)?.activeElement : null); if (!n) break; e = n; } return e === document.body ? null : e; };
  if (op === 'focused') { const e = active(); return e ? { ...now(), field: e.matches(FIELD), name: nameOf(e).slice(0, 120), role: roleOf(e), form: flat(closest(e, 'form')?.querySelector('button:not([type=button]),input[type=submit]')?.textContent).slice(0, 80) } : { ...now(), none: true }; }
  if (op === 'value') { const e = byId(a.id); return e ? { value: e.tagName === 'SELECT' ? flat(e.selectedOptions[0]?.textContent) : String(e.value ?? e.innerText ?? '') } : { none: true }; }
  if (op === 'ready') { // the field is focused with what it holds selected, so typing replaces it
    const e = byId(a.id); if (!e) return { none: true };
    if (active() !== e) e.focus();
    if (e.select) e.select(); else { const r = e.ownerDocument.createRange(); r.selectNodeContents(e); const s = e.ownerDocument.getSelection(); s.removeAllRanges(); s.addRange(r); }
    return { ok: active() === e || within(e, active()), locked: !!(e.disabled || e.readOnly), password: e.type === 'password' };
  }
  if (op === 'insert') { const e = active(); return { ok: !!e && e.ownerDocument.execCommand(a.text ? 'insertText' : 'delete', false, a.text) }; }
  if (op === 'option') { // a browser's own dropdown: its list is no part of the page, so it's set here
    const e = byId(a.id), want = fold(a.option), o = e && ([...e.options].find((x) => fold(x.textContent) === want) ?? ((h) => (h.length === 1 ? h[0] : null))([...e.options].filter((x) => fold(x.textContent).includes(want))));
    if (!o) return { none: true, options: e ? [...e.options].slice(0, 40).map((x) => flat(x.textContent)) : [] };
    e.focus(); e.value = o.value; if (!o.selected) o.selected = true; for (const t of ['input', 'change']) e.dispatchEvent(new Event(t, { bubbles: true }));
    return { ok: true, value: flat(e.selectedOptions[0]?.textContent) };
  }
  walk(document);

  if (op === 'find') return { ...now(), ...find() };
  function find() { // one thing by its number or words; never a guess between two
    let e = null;
    if (a.id != null) { e = byId(a.id); if (!e || !shown(e)) return { stale: true }; }
    else {
      const want = fold(a.q), hits = [], close = new Map(), only = a.field ? FIELD : a.pick ? `${PICK},${FIELD}` : null;
      if (!want) return { none: true, close: [], foreign };
      for (const n of all) {
        if (/^(SCRIPT|STYLE|HEAD|TITLE|META|LINK|NOSCRIPT|HTML|BODY|OPTION)$/.test(n.tagName) || (only && !n.matches(only)) || n.type === 'hidden') continue;
        let s = 9;
        const names = labelsOf(n), words = only ? '' : n.textContent;
        if (words && words.length < 400) names.push(words);
        for (const raw of names) {
          const f = fold(raw); if (!f) continue;
          if (f === want) s = Math.min(s, 0);
          else if (` ${f} `.includes(` ${want} `)) s = Math.min(s, f.length < want.length * 3 ? 1 : 2);
          else if (want.length > 3 && f.length < 80 && (f.includes(want) || want.includes(f) && f.length > 3)) s = Math.min(s, 3);
        }
        if (s === 9 || !shown(n)) continue;
        if (s > 1) { if (n.matches(PRESS) && close.size < 8) close.set(nameOf(n).slice(0, 60), n); continue; }
        hits.push({ e: n, s, live: live(n) });
      }
      if (!hits.length) return { none: true, foreign, close: [...close].map(([name, n]) => ({ id: idOf(n), name })) };
      const top = Math.min(...hits.map((h) => h.s)); let best = hits.filter((h) => h.s === top);
      if (best.some((h) => h.live)) best = best.filter((h) => h.live);
      // One thing matches at several depths (a card, its label, the words): the innermost of each, and a label with its own input once.
      best = best.filter((h) => !best.some((o) => o !== h && within(h.e, o.e)));
      best = best.filter((h) => !(h.e.tagName === 'LABEL' && h.e.control && best.some((o) => o.e === h.e.control)));
      if (best.length > 1 && a.near) {
        // The one whose row or card is the smallest that holds the words beside it.
        const near = fold(a.near);
        const far = best.map((h) => { let i = 0; for (let n = h.e; n; n = up(n), i++) if (n.tagName === 'BODY') break; else if (fold(n.textContent).includes(near)) return { h, i, size: n.textContent.length }; return { h, i: Infinity, size: Infinity }; }).sort((x, y) => x.size - y.size);
        if (far[0].size < Infinity && far[0].size < far[1].size) best = [far[0].h];
      }
      if (best.length > 1 && a.hint) { // where the window's own list had it
        const d = (h) => { const b = box(h.e); return Math.hypot(b.x + b.width / 2 - a.hint[0], b.y + b.height / 2 - a.hint[1]); };
        best.sort((x, y) => d(x) - d(y)); if (d(best[0]) < 40 && d(best[1]) > d(best[0]) + 8) best = [best[0]];
      }
      // What a dialog covers isn't meant while it's open.
      if (best.length > 1) { const free = best.filter((h) => { const b = box(h.e), x = b.x + b.width / 2, y = b.y + b.height / 2; if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return true; const t = at(x, y); return !t || within(h.e, t) || within(t, h.e); }); if (free.length) best = free; }
      if (best.length > 1) return { many: best.length, places: best.slice(0, 8).map((h) => ({ id: idOf(h.e), beside: beside(h.e) })) };
      e = best[0].e;
    }
    const spot = spotOf(e);
    if (spot.x != null) pressing(spot.x, spot.y);
    return { id: idOf(e), name: presses(e), label: nameOf(e).slice(0, 120), role: roleOf(e), select: e.tagName === 'SELECT', field: e.matches(FIELD), password: e.type === 'password', file: e.type === 'file', off: !!(e.disabled || closest(e, '[aria-disabled=true]')), ...spot };
  }
  if (op === 'scroll') {
    const scrolls = (n) => n === document.scrollingElement ? n.scrollHeight > n.clientHeight + 4 : n.scrollHeight > n.clientHeight + 4 && /auto|scroll|overlay/.test(getComputedStyle(n).overflowY);
    const side = a.dir === 'left' || a.dir === 'right', from = a.id != null ? byId(a.id) : at(innerWidth / 2, innerHeight / 2);
    if (!from) return { ...now(), none: true };
    let n = from;
    while (n && !(side ? n.scrollWidth > n.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(n).overflowX) : scrolls(n))) n = up(n);
    // Nothing under the middle scrolls: the page's biggest part that does.
    n ??= side ? document.scrollingElement : scrolls(document.scrollingElement) ? document.scrollingElement : all.filter((x) => shown(x) && scrolls(x)).sort((x, y) => y.clientHeight * y.clientWidth - x.clientHeight * x.clientWidth)[0] ?? document.scrollingElement;
    const size = side ? n.clientWidth : n.clientHeight, by = (a.amount ? (a.amount <= 30 ? a.amount * 120 : a.amount) : size * 0.85) * (a.dir === 'up' || a.dir === 'left' ? -1 : 1);
    const was = side ? n.scrollLeft : n.scrollTop; n.scrollBy({ [side ? 'left' : 'top']: by, behavior: 'instant' });
    const then = side ? n.scrollLeft : n.scrollTop;
    return { ...now(), moved: Math.round(then - was), end: side ? false : then + n.clientHeight >= n.scrollHeight - 4 };
  }
  if (op === 'look') {
    const controls = [], texts = [], off = []; const seen = new Set();
    for (const e of all) {
      if (controls.length >= 160) break;
      if (!clickable(e) || e.type === 'hidden' || !shown(e) || (e.tagName === 'LABEL' && e.control)) continue;
      const p = up(e); if (!e.matches(FIELD) && e.tagName !== 'SELECT' && p && closest(p, 'button,a[href],[role=button],[role=tab],[role=option],[role=menuitem]')) continue;
      const label = nameOf(e).slice(0, 80), role = roleOf(e), value = stateOf(e);
      if (!label && role === 'button') continue;
      const b = box(e), out = b.y + b.height < 0 || b.y > innerHeight || b.x + b.width < 0 || b.x > innerWidth;
      (out ? off : controls).push({ id: idOf(e), role, label, ...(value ? { value } : {}), ...(e.disabled || e.getAttribute('aria-disabled') === 'true' ? { off: true } : {}), ...(e === active() ? { focused: true } : {}), ...(out ? { offscreen: true } : {}), bounds: [b.x, b.y, b.width, b.height] });
    }
    for (const e of all) {
      if (texts.length >= 90) break;
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|OPTION|TITLE)$/.test(e.tagName)) continue;
      const own = flat([...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' '));
      if (own.length < 2 || seen.has(own)) continue;
      const b = box(e); if (b.y + b.height < 0 || b.y > innerHeight || !shown(e)) continue;
      seen.add(own); texts.push(own.slice(0, 200));
    }
    return { ...now(), title: flat(document.title).slice(0, 120), controls: [...controls, ...off.slice(0, 40)], texts, last: S.last, foreign };
  }
  return { none: true };
}

/** Where the page's view sits on the screen, from what the page knows of its window: { x, y, z } (z: points per page
 *  pixel), or null when something beside the page (a side panel, docked tools) makes that unsure. */
export function viewOnScreen({ w, h, dpr, outer: [X, Y, W, H] }) {
  const z = W / w, real = [1, 2].some((s) => Math.abs(dpr / s - z) < 0.02);
  return real && H - h * z >= 0 && H - h * z < 260 ? { x: X, y: Y + H - h * z, z } : null;
}
const rectOnScreen = (on, [x, y, w, h]) => [on.x + x * on.z, on.y + y * on.z, w * on.z, h * on.z].map(Math.round);
/** A JPEG's [width, height], or null. */
export function jpegSize(b) {
  for (let i = 2; i + 9 < b.length && b[i] === 0xff; i += 2 + b.readUInt16BE(i + 2)) if (b[i + 1] >= 0xc0 && b[i + 1] <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(b[i + 1])) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
  return null;
}

const KEYS = { return: 'Enter', enter: 'Enter', tab: 'Tab', 'shift+tab': 'Shift+Tab', escape: 'Escape', esc: 'Escape', space: 'Space', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', backspace: 'Backspace', delete: 'Backspace', pageup: 'PageUp', pagedown: 'PageDown', home: 'Home', end: 'End' };
const keyOf = (k) => KEYS[String(k ?? '').toLowerCase().replace(/\s|arrow/g, '')] ?? null;
/** Whether these steps can all be done in the page. The rest (shortcuts, to the end of a feed, a PDF) is the helper's. */
export const pageSteps = (steps) => steps.every((s) => ['click', 'click_text', 'fill', 'set', 'choose', 'focus', 'type', 'wait', 'click_at'].includes(s.do) || (s.do === 'key' && keyOf(s.key)) || (s.do === 'scroll' && !s.to_end && !s.pane && !s.keep_going && s.page == null && s.heading == null));

const nap = (ms) => new Promise((r) => setTimeout(r, ms));
export const sameUrl = (a, b) => { const bare = (u) => { try { return new URL(u).href; } catch { return u; } }; return a === b || bare(a) === bare(b); };
const quote = (s) => String(s).replace(/"/g, "'");

/** One connection to Chrome, opened when first needed and kept until close(). args, tool and allows are for tests. */
export function createChromePage({ tool = chromeTool(), args = ['--autoConnect'], allows = chromeAllows, log = () => {}, connectMs = 60_000 } = {}) {
  let link = null; // { child, call, ready: Promise<boolean>, state: 'asking' | 'open' }
  let off = false, base = 0, idle = null; // off: it was refused or broke, so the rest of this call goes without it

  function open() {
    const child = spawn(process.execPath, [tool, ...args, ...TOOL_ARGS], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ...TOOL_ENV } });
    const waiting = new Map(), t0 = Date.now(); let n = 0, buf = '';
    const me = { child, state: 'asking' };
    const gone = (why) => { for (const w of waiting.values()) w.no(new Error(why)); waiting.clear(); if (link === me) link = null; };
    child.on('error', () => gone('Chrome\'s tool could not start.')); child.on('exit', () => gone('The connection to Chrome closed.'));
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8').on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) { let m; try { m = JSON.parse(buf.slice(0, i)); } catch { continue; } const w = waiting.get(m.id); if (!w) continue; waiting.delete(m.id); if (m.error) w.no(new Error(m.error.message)); else w.ok(m.result); }
    });
    const rpc = (method, params, ms = 20_000) => new Promise((ok, no) => {
      const id = ++n, t = setTimeout(() => { waiting.delete(id); no(new Error('Chrome took too long to answer.')); }, ms);
      const end = (f) => (v) => { clearTimeout(t); f(v); };
      waiting.set(id, { ok: end(ok), no: end(no) });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    me.call = async (name, a = {}, ms) => {
      const r = await rpc('tools/call', { name, arguments: a }, ms);
      if (r.isError) throw new Error((r.content ?? []).map((c) => c.text ?? '').join(' ').slice(0, 300) || 'Chrome refused that.');
      return r.content ?? [];
    };
    me.ready = (async () => {
      await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'jarvis', version: '1' } });
      child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      await me.call('list_pages', {}, connectMs); // Chrome asks the user now; this waits for their answer
      me.state = 'open'; log('chrome_link', { ok: true, ms: Date.now() - t0 });
      return true;
    })().catch(() => { log('chrome_link', { ok: false, ms: Date.now() - t0 }); off = true; child.kill(); if (link === me) link = null; return false; });
    return (link = me);
  }
  const text = (c) => c.filter((x) => x.type === 'text').map((x) => x.text).join('\n');
  async function js(id, op, a = {}) {
    for (let k = 0; ; k++) {
      try {
        const out = text(await link.call('evaluate_script', { pageId: id, waitForStableDom: false, dialogAction: 'dismiss', function: `()=>(${inPage.toString()})(${JSON.stringify(op)},${JSON.stringify({ ...a, base })})` }));
        return JSON.parse(/```json\n([\s\S]*?)\n```/.exec(out)[1]);
      } catch (err) {
        if (/dialog/i.test(String(err?.message))) throw Object.assign(new Error("the page is showing a question box of Chrome's own. Ask them what to answer; they press it themselves."), { box: true });
        // The page is on its way to another one.
        if (k >= 3 || !/context|navigat|detached|destroyed/i.test(String(err?.message))) throw err;
        await nap(300);
      }
    }
  }
  // The tabs, for this file only: [{ id, url }].
  const pages = async () => [...text(await link.call('list_pages')).matchAll(/^(\d+): (.*?)(?: \[selected\])?$/gm)].map((m) => ({ id: +m[1], line: m[2] }));

  /** The tab that's showing, from the front window's address: its number, or null when that isn't certain. */
  async function tab(front) {
    if (!link || link.state !== 'open' || !CHROME.test(front?.app ?? '') || !/^https?:/i.test(front?.url ?? '')) return null;
    const same = (await pages()).filter((p) => { const u = /(?:^|\()(https?:\/\/\S+?)\)?$/i.exec(p.line)?.[1]; return u && sameUrl(u, front.url); });
    return same.length === 1 ? same[0].id : null; // a tab behind says it's showing too, so two alike can't be told apart
  }
  async function look(id) {
    let r = await js(id, 'look');
    for (let k = 0; k < 15 && r.ready !== 'complete'; k++) { await nap(150); r = await js(id, 'look'); } // the next page, still loading
    if (r.pdf) return null;
    base = Math.max(base, r.last);
    const on = viewOnScreen(r.view);
    if (on) for (const c of r.controls) c.bounds = rectOnScreen(on, c.bounds); else for (const c of r.controls) delete c.bounds;
    return { ...r, on };
  }
  /** The tab's picture and the part of the screen it shows, or null when that can't be told. */
  async function shot(id, on, view) {
    if (!on) return null;
    const c = (await link.call('take_screenshot', { pageId: id, format: 'jpeg', quality: 70 })).find((x) => x.type === 'image');
    const size = c && jpegSize(Buffer.from(c.data, 'base64'));
    return size ? { data: c.data, mediaType: c.mimeType ?? 'image/jpeg', size, area: [on.x, on.y, view.w * on.z, view.h * on.z] } : null;
  }

  /** Runs the steps in the tab: what was done, in words. check(name, step, kind) asks the user where that's needed and
   *  throws on a no; step(bounds) shows where each one lands; showing(url) says whether
   *  the page at url is still the one in front. An error says what ran before it (done, partial). */
  async function run(id, steps, { signal, check = async () => {}, step: show = () => {}, showing = async () => true, userName = 'The user' } = {}) {
    const done = [];
    const stop = (i, msg, more = {}) => { throw Object.assign(new Error(`Step ${i + 1}: ${msg}`), more); };
    let t0 = null, later = false;
    // Whether it's still theirs to have worked in: they haven't clicked or typed in it, or gone to another tab.
    const still = (r) => {
      signal?.throwIfAborted();
      if (r.pdf) throw Object.assign(new Error('That is a PDF.'), { elsewhere: true });
      if (r.user) throw Object.assign(new Error(`${userName} clicked or typed in the page, so I stopped there. Look at the page and ask before carrying on.`), { tookOver: true });
      t0 ??= r.url;
      return r;
    };
    const go = async (op, a = {}) => {
      const r = still(await js(id, op, { ...a, ...(t0 == null ? { start: true } : {}) }));
      if (later && !(await showing(r.url))) throw Object.assign(new Error(`${userName} went to another tab or window, so I stopped there.`), { tookOver: true });
      return r;
    };
    const find = async (i, s, how) => {
      let r;
      // Just after a click a menu or the next page may still be coming.
      for (let k = 0; k < (i ? 8 : 3); k++) {
        r = await go('find', how);
        if (!r.none && !(r.covered && k < 3)) break;
        await nap(200); signal?.throwIfAborted();
      }
      const q = quote(how.q ?? '');
      if (r.stale) stop(i, 'that id is out of date (the page changed). Use the ids or words in the list below.', { ranNothing: !i, stale: true });
      if (r.many) stop(i, `"${q}" appears ${r.many} times on screen, so I didn't guess. Click the right one by id, or ask which they mean: ${r.places.map((p) => `id ${p.id}${p.beside ? ` (beside "${quote(p.beside)}")` : ''}`).join(', ')}.`);
      if (r.none) stop(i, `${how.field ? `no text field called "${q}"` : how.pick ? `no dropdown called "${q}"` : `no visible text "${q}"`} on this page.${r.close?.length ? ` Close to it: ${r.close.map((c) => `id ${c.id} "${quote(c.name)}"`).join(', ')}.` : ''}`, { elsewhere: r.foreign && !i });
      if (r.covered) stop(i, `"${quote(r.name || q)}" is covered by "${quote(r.covered)}". Close or answer that first.`);
      if (r.off) stop(i, `"${quote(r.name || q)}" is switched off on the page right now: something else has to be filled in or chosen first.`);
      if (r.password || r.file) stop(i, 'that field is not one to fill from here.', { elsewhere: !i });
      return r;
    };
    const spot = (r) => { const on = viewOnScreen(r.view); if (on && r.rect) show(rectOnScreen(on, r.rect)); };
    const press = async (r) => { spot(r); await link.call('click_at', { pageId: id, x: r.x, y: r.y }, 30_000); };
    // Found, asked about if it has to be, then found again: an answer takes a while and the page can move.
    const sure = async (i, s, how, kind) => { const r = await find(i, s, how); const asked = await check(r.name, s, kind, r); return asked ? find(i, s, { ...how, id: r.id, start: true }) : r; };
    const how = (s, words, more = {}) => (s.id != null ? { id: s.id } : { q: words, near: s.near, hint: s.hint, ...more });
    try {
      for (const [i, s] of steps.entries()) {
        later = i > 0;
        if (s.do === 'wait') { if (t0 == null) await go('state'); await nap(Math.min(10, Math.max(0, s.seconds ?? 1)) * 1000); done.push('waited'); }
        else if (s.do === 'click' || s.do === 'click_text') {
          const r = await sure(i, s, how(s, s.text ?? s.label), 'click');
          await press(r); done.push(`clicked "${quote((r.label || r.name).slice(0, 60))}"`);
        } else if (s.do === 'click_at') {
          let r = await go('at', { x: s.x, y: s.y });
          if (await check(r.name ?? '', s, 'click', r)) { const again = await go('at', { x: s.x, y: s.y }); if (again.name !== r.name) stop(i, 'the page moved while they answered. Look at it again.'); r = again; }
          spot(r); await link.call('click_at', { pageId: id, x: s.x, y: s.y }, 30_000); done.push(`clicked ${r.name ? `"${quote(r.name.slice(0, 60))}"` : 'there'}`);
        } else if (s.do === 'fill' || s.do === 'set' || s.do === 'focus') {
          const r = await sure(i, s, how(s, s.field ?? s.label, { field: true }), s.do === 'focus' ? 'click' : 'fill');
          if (!r.field) stop(i, `no text field called "${quote(r.label || r.name)}": that is a ${r.role}.`);
          await press(r);
          if (s.do === 'focus') { done.push(`put the cursor in "${quote(r.label)}"`); continue; }
          const t = String(s.text ?? ''), ok = await js(id, 'ready', { id: r.id, keys: 3000 + t.length * 40 });
          if (!ok.ok || ok.locked) stop(i, `"${quote(r.label)}" can't be typed in right now.`);
          await type(id, t);
          const now = (await js(id, 'value', { id: r.id, keys: 0 })).value ?? '';
          // A field may tidy what it takes ("1000" → "1,000.00"), so only its letters and digits are compared.
          const plain = (t) => String(t).normalize('NFKC').replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660).replace(/\.0+$/, '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
          if (!plain(now).includes(plain(s.text ?? '')) || (!s.text && now)) stop(i, `typed, but the text field still shows something else. It has not taken it.`);
          done.push(`filled "${quote(r.label || s.field || 'the field')}"`);
        } else if (s.do === 'choose') {
          const r = await sure(i, s, how(s, s.field, { pick: true }), 'fill');
          if (r.select) {
            await check(s.option, s, 'click', r);
            const o = await js(id, 'option', { id: r.id, option: s.option });
            if (!o.ok) stop(i, `"${quote(s.option)}" isn't in that list. It has: ${o.options.map((x) => `"${quote(x)}"`).join(', ')}.`);
          } else {
            await press(r); if (r.field) { await js(id, 'ready', { id: r.id, keys: 3000 + s.option.length * 40 }); await type(id, s.option); }
            await press(await sure(Math.max(i, 1), s, { q: s.option }, 'click'));
          }
          done.push(`chose "${quote(s.option)}"`);
        } else if (s.do === 'type') {
          const t = String(s.text ?? ''), f = await go('focused', { keys: 3000 + t.length * 40 });
          if (!f.field || f.role === 'password field') stop(i, "the cursor isn't in a text field, so typing would go nowhere. Use fill with the field's name.");
          if (await check(f.name, s, 'fill', f)) await go('focused', { start: true, keys: 3000 + t.length * 40 });
          await type(id, t); done.push('typed');
        } else if (s.do === 'key') {
          const key = keyOf(s.key), f = await go('focused', { keys: 1500 });
          // Return presses what's in focus, or sends the form the cursor is in.
          if ((key === 'Enter' || key === 'Space') && await check(f.field ? (key === 'Enter' ? f.form ?? '' : '') : f.name ?? '', s, 'click', f)) await go('focused', { start: true, keys: 1500 });
          await link.call('press_key', { pageId: id, key }); done.push(`pressed ${s.key}`);
        } else if (s.do === 'scroll') {
          const on = s.id != null || s.text ? await find(i, s, how(s, s.text)) : null;
          const r = await go('scroll', { dir: s.direction ?? 'down', amount: s.amount, id: on?.id });
          done.push(r.moved ? `scrolled ${s.direction ?? 'down'}${r.end ? ' (that is the end)' : ''}` : `already at its ${s.direction === 'up' ? 'top' : 'end'}`);
        }
      }
      return { done, url: t0 };
    } catch (err) { throw Object.assign(err, { done, partial: done.length > 0 }); }
  }
  async function type(id, t) {
    // A line break typed as a key could send the form.
    if (!t || /[\r\n]/.test(t)) await js(id, 'insert', { text: t });
    else await link.call('type_text', { pageId: id, text: t }, 60_000);
  }

  return {
    /** Whether it can be used in this call: Chrome allows it and nobody has said no. */
    get usable() { return !off && !!tool && (!!link || allows()); },
    get open() { return link?.state === 'open'; },
    /** Opens the connection if it isn't: 'open', 'asking' (Chrome is still waiting for the user's Allow) or 'off'. */
    async ready(ms = 2500) {
      if (link?.state === 'open') return 'open';
      if (off || !tool || (!link && !allows())) return 'off';
      const l = link ?? open();
      const r = await Promise.race([l.ready, nap(ms).then(() => null)]);
      return r ? 'open' : r === false ? 'off' : 'asking';
    },
    tab, look, shot, run,
    /** Where the tab's view is on the screen now (viewOnScreen), or null. */
    where: async (id) => viewOnScreen((await js(id, 'state')).view),
    /** A call opened: what was refused in the last one may be asked again. The link of one just ended is kept. */
    begin() { off = false; clearTimeout(idle); },
    /** A call ended: the connection goes, unless another call opens soon (Chrome would ask all over again). */
    end(ms = 10 * 60_000) { clearTimeout(idle); idle = setTimeout(() => this.close(), ms); idle.unref?.(); },
    close() { clearTimeout(idle); const l = link; link = null; l?.child.stdin.end(); setTimeout(() => l?.child.kill(), 1500).unref?.(); },
  };
}
