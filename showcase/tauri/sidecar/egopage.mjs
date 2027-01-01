// Reading a web page through ego lite's own command line (ego-browser), when that's the browser of the call: a shop's
// list with each item's name, price and link, straight from the page. Reading it off the window meant long labels cut
// short, clicks that found nothing and no links at all. It works in a tab group of its own, with their sign-ins, and
// closes it after; their tabs are never touched. An item is then opened by its link, in their window.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pagePrice } from './pageprice.mjs';

export const EGO = /^ego lite$/i;
const MARK = '@@jarvis-page@@';
const SPACE = 'Jarvis';
const LIMIT_MS = 35_000;

/** ego lite draws its toolbar as a window of its own over the real one, and the helper took that strip (72 points high) for
 *  the app's window: every control of the page counted as off screen, so clicks, rings and scrolls missed. The window its
 *  page is in, from the windows front to back; null when there's none. */
export function egoWindow(windows) {
  const own = (windows ?? []).filter((w) => EGO.test(w.app ?? '') && Array.isArray(w.bounds));
  const inside = ([x, y, w, h], [X, Y, W, H]) => x >= X - 2 && y >= Y - 2 && x + w <= X + W + 2 && y + h <= Y + H + 2;
  return own.find((w) => !(w.bounds[3] < 130 && own.some((o) => o !== w && o.bounds[3] > w.bounds[3] * 3 && inside(w.bounds, o.bounds)))) ?? null;
}
/** ego lite's tabs, from its window's controls: the ones named like the tabs it lists itself (a page can have radio
 *  buttons too). */
export const egoTabs = (controls, titles) => {
  const plain = (s) => String(s ?? '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim(), known = titles.map(plain).filter(Boolean);
  const radios = (controls ?? []).filter((c) => /radio|tab/i.test(c.role ?? '') && plain(c.label));
  const sure = radios.filter((c) => known.some((t) => t === plain(c.label) || (plain(c.label).length >= 40 && t.startsWith(plain(c.label).replace(/…$/, '')))));
  // It names only the latest few: the others stand in the same column (or row) as those.
  const lined = (c) => sure.some((k) => k === c || (k.bounds && c.bounds && [0, 1].some((i) => k.bounds[i] === c.bounds[i] && k.bounds[i + 2] === c.bounds[i + 2])));
  return radios.filter(lined).map((c) => ({ id: c.id, title: plain(c.label), showing: String(c.value) === '1' }));
};
/** The titles of their own tabs, as ego lite tells them. */
export function egoTitles({ command = egoCommand(), limit = 4000 } = {}) {
  return new Promise((done) => {
    const child = execFile(command, ['nodejs'], { timeout: limit }, (err, out) => {
      try { done(JSON.parse(String(out).split(MARK)[1].split('\n')[0])); } catch { done([]); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(`console.log(${JSON.stringify(MARK)} + JSON.stringify((await listTaskSpaces()).filter((s) => s.ownership === 'user').flatMap((s) => s.recentTabTitles ?? [])));\n`);
  });
}

/** Where ego lite put its command line, or null. */
export const egoCommand = (home = os.homedir()) => [path.join(home, '.local/bin/ego-browser'), path.join(home, '.local/share/ego/active_version_dir/Helpers/ego-browser')].find((p) => existsSync(p)) ?? null;

/** Runs in the page (sent as text, so it uses nothing from outside): its items, or what a single page says. */
export function scanPage() {
  const flat = (s) => String(s ?? '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  const NUM = /^(?:([A-Z]{3}|\p{Sc}|ر\.?\s?س\.?|ريال)\s*)?(\d{1,3}(?:[,٬]\d{3})+(?:\.\d{1,2})?|\d{1,7}(?:\.\d{1,2})?)(?:\s*([A-Z]{3}|\p{Sc}|ر\.?\s?س\.?|ريال))?$/u;
  const latin = (s) => flat(s).replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660).replace(/٫/g, '.');
  const money = (s) => { const m = NUM.exec(latin(s)); return m && { value: +m[2].replace(/[,٬]/g, ''), currency: m[1] ?? m[3] ?? null }; };
  // The price now: not a crossed-out one, and the biggest figure of the card. Two different ones as big: not clear.
  const priceIn = (card) => {
    const found = [];
    for (const el of card.querySelectorAll('*')) {
      const m = el.textContent.length < 30 && money(el.textContent);
      if (!m || !m.value) continue;
      let old = false;
      for (let e = el; e && e !== card.parentElement; e = e.parentElement) if (/^(?:S|DEL|STRIKE)$/.test(e.tagName) || /line-through/.test(getComputedStyle(e).textDecorationLine) || /\ba-text-price\b/.test(e.className?.baseVal ?? e.className)) { old = true; break; }
      if (!old) found.push({ ...m, size: parseFloat(getComputedStyle(el).fontSize) || 0 });
    }
    // A bare number is only a price when it's bigger than the card's ordinary words (a rating or a count isn't).
    const paid = found.filter((f) => f.currency), pool = paid.length ? paid : found.filter((f) => f.size >= 15);
    const top = Math.max(0, ...pool.map((f) => f.size)), best = [...new Map(pool.filter((f) => f.size === top).map((f) => [f.value, f])).values()];
    return best.length === 1 ? { price: best[0].value, currency: best[0].currency } : { price: null, currency: null };
  };
  const nameIn = (card) => { const h = [...card.querySelectorAll('h1,h2,h3,h4')].map((x) => flat(x.textContent)).filter((t) => t.length >= 6).sort((a, b) => b.length - a.length)[0]; return h ?? null; };
  const key = (a) => { try { const u = new URL(a.href); return /^https?:$/.test(u.protocol) ? u.host + u.pathname : null; } catch { return null; } };
  const items = new Map(), kinds = new Set(), later = [];
  for (const a of document.querySelectorAll('a[href]')) {
    const k = key(a);
    if (!k || (k === location.host + location.pathname) || items.has(k) || !a.getClientRects().length) continue;
    // The smallest box round the link with one name and a price, before it takes in the next item.
    let card = a, hit = null, named = null;
    for (let i = 0; i < 9 && card && card !== document.body; i++, card = card.parentElement) {
      if (card.querySelectorAll('h2,h3,h4').length > 3 || card.textContent.length > 4000) break;
      const name = nameIn(card);
      if (!name) continue;
      named ??= { card, name };
      const p = priceIn(card);
      if (p.price != null) { hit = { card, name, ...p }; break; }
    }
    // The link has to be the name's own: "Sponsored" or a review count in the same card leads somewhere else.
    const own = (c) => { const h = [...c.card.querySelectorAll('h1,h2,h3,h4')].find((x) => flat(x.textContent) === c.name); return a.contains(h) || h.contains(a); };
    if (hit && own(hit)) { items.set(k, { name: hit.name.slice(0, 160), price: hit.price, currency: hit.currency, url: a.href }); kinds.add(`${hit.card.tagName}.${hit.card.className}`); }
    else if (named && own(named)) later.push({ a, k, ...named });
  }
  // Same kind of card, no price in it: listed as having none, never left out in silence.
  for (const { a, k, card, name } of later) for (let c = card, i = 0; i < 9 && c && c !== document.body; i++, c = c.parentElement) if (kinds.has(`${c.tagName}.${c.className}`)) { if (!items.has(k)) items.set(k, { name: name.slice(0, 160), price: null, currency: null, url: a.href }); break; }
  // An ad for something the list has too is the same thing: its own link, not the ad's.
  const list = new Map();
  for (const x of items.values()) { const same = `${x.name}|${x.price}`, had = list.get(same); if (!had || (/\/sspa\//.test(had.url) && !/\/sspa\//.test(x.url))) list.set(same, x); }
  const data = [...document.querySelectorAll('script[type="application/ld+json"],meta[property],meta[itemprop]')].map((x) => x.outerHTML).join('\n').slice(0, 200_000)
    + (/"displayPrice"\s*:\s*"[^"]{1,40}"/.exec(document.documentElement.innerHTML)?.[0] ?? '');
  const text = String((document.querySelector('main') ?? document.body)?.innerText ?? '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  return { title: flat(document.title), url: location.href, h1: flat(document.querySelector('h1')?.textContent).slice(0, 200), items: [...list.values()].slice(0, 120), data, text: text.slice(0, 3000) };
}

// The script ego lite runs. It says what it read as soon as it has it, then closes its tab group.
const script = (url) => `const url = ${JSON.stringify(url)}, scan = ${JSON.stringify(`(${scanPage.toString()})()`)};
const mine = (await listTaskSpaces()).find((s) => s.name === ${JSON.stringify(SPACE)});
if (mine) { try { await (await useTaskSpace(mine.name)).finish({ keep: [] }); } catch {} }
const task = await createTaskSpace(mine ? ${JSON.stringify(`${SPACE} `)} + Date.now() : ${JSON.stringify(SPACE)});
const say = (o) => console.log(${JSON.stringify(MARK)} + JSON.stringify(o));
try {
  const page = task.page('p1');
  await page.goto(url);
  // Shops fill their lists in after loading: until two looks in a row find as much.
  let got = null, before = -1;
  for (const t0 = Date.now(); Date.now() - t0 < 9000;) {
    got = await page.evaluate(scan);
    if (got.items.length === before && (before > 0 || Date.now() - t0 > 3500)) break;
    before = got.items.length;
    await page.waitForTimeout(500);
  }
  say(got);
} catch (e) { say({ error: String(e?.message ?? e).slice(0, 300) }); }
await task.finish({ keep: [] });
`;

let line = Promise.resolve(); // one page at a time: they share the tab group
/** The page at url as scanPage tells it. A call that's cancelled leaves it running, so it closes its tabs. */
export function readPage(url, { command = egoCommand(), limit = LIMIT_MS } = {}) {
  const turn = line.then(() => {
    const child = spawn(command, ['nodejs'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '', settle;
    const answer = new Promise((ok, no) => { settle = { ok, no }; });
    const closed = new Promise((r) => { child.on('close', r); child.on('error', (e) => { settle.no(e); r(); }); });
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8').on('data', (d) => {
      out += d;
      const i = out.indexOf(MARK), end = i < 0 ? -1 : out.indexOf('\n', i);
      if (end < 0) return;
      try { settle.ok(JSON.parse(out.slice(i + MARK.length, end))); } catch (e) { settle.no(e); }
    });
    child.stderr.setEncoding('utf8').on('data', (d) => { err = (err + d).slice(-400); });
    const timer = setTimeout(() => { settle.no(new Error('ego lite took too long to read that page.')); child.kill(); }, limit);
    closed.then(() => { clearTimeout(timer); settle.no(new Error(`ego lite couldn't read that page. ${err.trim() || out.trim().slice(0, 300)}`.trim())); });
    child.stdin.end(script(url));
    answer.catch(() => {});
    return { answer, closed };
  });
  line = turn.then((t) => t.closed, () => {});
  return turn.then((t) => t.answer).then((p) => { if (p.error) throw new Error(`That page couldn't be read: ${p.error}`); return p; });
}

const CHECKS = /captcha|are you (?:a )?(?:human|robot)|not a robot|verify you are|unusual traffic|access denied|just a moment|تحقق من أنك|لست روبوت/i;
/** Whether the site asks for a check instead of showing the page. That's theirs to answer, never to get round. */
export const asksCheck = (p) => !p.items?.length && String(p.text ?? '').length < 1500 && CHECKS.test(`${p.title}\n${p.text}`);
/** What a single page states as its price ("SAR 99.00"), or null. */
export const statedPrice = (p) => pagePrice(p.data, p.url);

/** The page's address from ego lite's address bar, as its window's controls list it (without https://, and cut at 80):
 *  null when it was cut in a part that matters. */
export function barAddress(controls) {
  const v = String((controls ?? []).find((c) => /text field|combo/i.test(c.role ?? '') && /^(?:https?:\/\/)?(?:[\p{L}\d-]+\.)+\p{L}{2,}(?::\d+)?(?:[/?#]|$)/u.test(String(c.value ?? '').trim()))?.value ?? '').trim();
  if (!v) return null;
  const cut = v.length >= 80, whole = !cut ? v : v.includes('?') && v.lastIndexOf('&') > v.indexOf('?') ? v.slice(0, v.lastIndexOf('&')) : null;
  try { return whole && new URL(/^https?:/i.test(whole) ? whole : `https://${whole}`).href; } catch { return null; }
}
