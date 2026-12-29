// web_fetch turns a page into text, and a shop's price block is often lost on the way: the reader keeps the article and
// drops the rest, so the model said "price not listed" about a page that shows one. The page web_fetch already got is
// read once more here for the price it states about itself (no second request), and the answer starts with it. A site
// that turns the request away is said to be unreadable, which isn't the same as having no price.
import { AsyncLocalStorage } from 'node:async_hooks';

const MAX_HTML = 5 * 1024 * 1024; // web_fetch's own limit
const KEEP = 64; // pages whose price is remembered: web_fetch answers a page it read before without asking again
const CURRENCY = /^(?:[A-Z]{3}|[\p{Sc}]|ر\.?\s?س\.?|ريال)$/u;
const plain = (s) => String(s ?? '').replace(/&nbsp;|&#160;|[\u00a0\u200e\u200f\u202a-\u202e]/g, ' ').replace(/\s+/g, ' ').trim();
// "SAR 99.00", from a page's amount and currency; null unless it's a plain number above zero and a real currency.
const priced = (amount, currency) => {
  const n = plain(amount).replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, ''), c = plain(currency);
  return /^\d{1,9}(?:\.\d{1,3})?$/.test(n) && +n > 0 && CURRENCY.test(c) ? `${c} ${n}` : null;
};
// "SAR99.00" or "99.00 SAR", as one string.
const split = (text) => {
  const t = plain(text), m = /^(\D{1,5}?)\s*(\d[\d.,]*)$/u.exec(t) ?? /^(\d[\d.,]*)\s*(\D{1,5})$/u.exec(t);
  return !m ? null : /^\d/.test(m[1]) ? priced(m[1], m[2]) : priced(m[2], m[1]);
};
const attr = (tag, name) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1];

// schema.org data: the page's one product and what it's offered for. A page with several products has no one price.
// Some shops answer an app with their page as Markdown, that data in it as bare JSON, one object after another.
function* bareJson(text) {
  for (let i = text.search(/^\s*\{/m); i >= 0 && i < text.length;) {
    const start = text.indexOf('{', i);
    if (start < 0) return;
    let depth = 0, quoted = false, end = -1;
    for (let j = start; j < text.length; j++) {
      const c = text[j];
      if (quoted) { if (c === '\\') j++; else if (c === '"') quoted = false; }
      else if (c === '"') quoted = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) { end = j + 1; break; }
    }
    if (end < 0) return;
    yield text.slice(start, end);
    i = end;
  }
}
function productOf(html) {
  const products = [];
  const walk = (v, depth = 0) => {
    if (!v || typeof v !== 'object' || depth > 6) return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    if ([v['@type']].flat().some((t) => t === 'Product' || t === 'ProductGroup')) return void products.push(v);
    walk(v['@graph'], depth + 1); walk(v.mainEntity, depth + 1);
  };
  const scripts = [...html.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  for (const body of scripts.length || !/"@type"\s*:\s*"Product"/.test(html) ? scripts : bareJson(html)) {
    try { walk(JSON.parse(body)); } catch { /* not JSON: the next one */ }
  }
  return products.length === 1 ? products[0] : null;
}
function fromLd(product) {
  for (const o of [product?.offers].flat()) {
    const spec = [o?.priceSpecification].flat()[0], cur = o?.priceCurrency ?? spec?.priceCurrency;
    const one = priced(o?.price ?? spec?.price, cur);
    if (one) return one;
    const low = priced(o?.lowPrice, cur), high = priced(o?.highPrice, cur);
    if (low) return high && high !== low ? `${low} to ${high}` : low;
  }
  return null;
}
function fromMeta(html) {
  const metas = html.match(/<meta\b[^>]*>/gi) ?? [];
  const get = (re) => { const t = metas.find((m) => re.test(attr(m, 'property') ?? attr(m, 'name') ?? attr(m, 'itemprop') ?? '')); return t && attr(t, 'content'); };
  return priced(get(/^(?:product|og):price:amount$|^price$/i), get(/^(?:product|og):price:currency$|^priceCurrency$/i));
}
// Amazon has neither: the price beside its Buy button.
function fromAmazon(html) {
  const buy = /"displayPrice"\s*:\s*"([^"]{1,40})"/.exec(html)?.[1] ?? /apex-core-price-identifier[\s\S]{0,400}?a-offscreen">([^<]{1,40})</.exec(html)?.[1];
  return buy ? split(buy) : null;
}
/** The price a product page states for its product ("SAR 99.00"), or null. */
export function pagePrice(html, url = '') {
  const h = String(html ?? '');
  let host = ''; try { host = new URL(url).hostname; } catch { /* no address: the page's own data */ }
  return fromLd(productOf(h)) ?? fromMeta(h) ?? (/(^|\.)amazon\.(?:com?\.)?[a-z]{2,3}$/i.test(host) ? fromAmazon(h) : null);
}

/** What the page says it sells, short: a guessed link can open another product. */
export function pageName(html) {
  const h = String(html ?? ''), name = productOf(h)?.name ?? /<title\b[^>]*>([^<]*)</i.exec(h)?.[1] ?? /^title:\s*(.+)$/m.exec(h)?.[1];
  return plain(typeof name === 'string' ? name : '').slice(0, 90);
}
const said = (p) => (p.name ? `${p.price}, for "${p.name.replace(/"/g, "'")}"` : p.price);

export const REFUSED = "\nThis site doesn't let apps read its pages. That doesn't mean the price or detail isn't there: say you couldn't read this site, never that it's not listed. If you have open and read_window, offer to open the page in their browser and read it there.";
const refused = (text) => /^Error: HTTP (?:401|403|429|503)\b/.test(text);

const reading = new AsyncLocalStorage(); // the web_fetch call a request belongs to
let real = null, ours = null;
function listen() {
  if (globalThis.fetch === ours) return;
  real = globalThis.fetch;
  ours = globalThis.fetch = async function fetch(input, init) {
    const res = await real.call(globalThis, input, init), call = reading.getStore();
    if (call && res.ok && res.body && /html|markdown/i.test(res.headers.get('content-type') ?? '') && !(+res.headers.get('content-length') > MAX_HTML)) {
      const url = String(input?.url ?? input);
      call.push(res.clone().text().then((html) => ({ url, price: pagePrice(html, url), name: pageName(html) }), () => null));
    }
    return res;
  };
}

/** web_fetch, with the price of a product page first and a refusal said as one. */
export function withPrices(tool) {
  const run = tool.execute, known = new Map();
  tool.execute = async function execute(args, ctx) {
    listen();
    const pages = [];
    const out = await reading.run(pages, () => run.call(this, args, ctx));
    if (typeof out !== 'string') return out;
    const single = args?.url;
    if (single && refused(out)) return out + REFUSED;
    const failed = (args?.urls ?? []).length > 0 && /^Error: HTTP (?:401|403|429|503)\b/m.test(out) ? REFUSED : '';
    if (out.startsWith('Error')) return out;
    const got = (await Promise.all(pages)).filter((p) => p?.price);
    // One page: whatever it was redirected to, its price is this address's.
    if (single && got.length) { known.set(single, said(got.at(-1))); if (known.size > KEEP) known.delete(known.keys().next().value); }
    if (single) return known.has(single) && !args.offset ? `Price on this page: ${known.get(single)}\n\n${out}` : out;
    return (got.length ? `Prices on these pages:\n${got.map((p) => `${p.url}: ${said(p)}`).join('\n')}\n\n` : '') + out + failed;
  };
  return tool;
}
