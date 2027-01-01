// Reading a shop through ego lite's command line in a call (egopage.mjs, the site_items tool): prices and links come from
// the page, "open that one" goes to its own link, and what fails twice stops. ego lite is played by a script here.
// Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import { asksCheck, barAddress, egoCommand, egoTabs, egoWindow, readPage, scanPage, statedPrice } from '../egopage.mjs';
import { PLACE_LIMIT, PLACE_MESSAGE, guardTools } from '../loopguard.mjs';

// ---- the address bar
const bar = (value) => barAddress([{ role: 'button', value: 'x.com' }, { role: 'text field', label: 'Address and search bar', value }]);
assert.equal(bar('shop.example/search/?q=abc'), 'https://shop.example/search/?q=abc');
assert.equal(new URL(bar('shop.example/search/?q=شاشة كمبيوتر')).searchParams.get('q'), 'شاشة كمبيوتر');
assert.equal(bar('monitors'), null, 'words being typed are no address');
assert.equal(bar(`shop.example/${'a'.repeat(67)}`), null, 'cut in the path: not the page');
assert.equal(bar(`shop.example/s?q=abc&${'b'.repeat(59)}`), 'https://shop.example/s?q=abc', 'cut in what follows the words');
assert.equal(barAddress([]), null);

// ---- the window the page is in, not the toolbar ego lite draws as a window over it
const strip = { id: 1, app: 'ego lite', title: '', bounds: [0, 0, 1680, 72] }, popup = { id: 2, app: 'ego lite', title: 'Translate?', bounds: [1255, 42, 299, 86] }, main = { id: 3, app: 'ego lite', title: 'Shop', bounds: [0, 0, 1680, 1050] };
assert.equal(egoWindow([strip, popup, main]).id, 3);
assert.equal(egoWindow([{ ...main, id: 9, bounds: [200, 200, 600, 400] }, strip, main]).id, 9, 'a real window in front of it');
assert.equal(egoWindow([{ ...main, app: 'Safari' }]), null);
const radio = (id, label, y, value = '0') => ({ id, role: 'radio', label, value, bounds: [16, y, 220, 46] });
assert.deepEqual(egoTabs([radio(1, 'Google', 49), radio(2, 'Shop', 100, '1'), { ...radio(3, 'Arabic', 49, '1'), bounds: [1300, 300, 80, 30] }], ['\u202bShop\u202c']).map((t) => [t.title, t.showing]), [['Google', false], ['Shop', true]], "the page's own radio buttons aren't tabs");

// ---- a site asking for a check is left alone; a page's own price is read
assert.ok(asksCheck({ title: 'Just a moment...', text: 'Verify you are human', items: [] }));
assert.ok(!asksCheck({ title: 'Robots', text: 'captcha', items: [{}] }));
assert.equal(statedPrice({ data: '<script type="application/ld+json">{"@type":"Product","offers":{"price":415,"priceCurrency":"SAR"}}</script>', url: 'https://shop.example/a' }), 'SAR 415');
assert.doesNotThrow(() => new Function(`return (${scanPage.toString()})`), 'the page script stands on its own');

// ---- what's read off a list: the price now (not the old one, a rating or a count), and one that isn't stated
{
  const card = (id, inner) => `<a class="card" href="https://shop.example/p/${id}"><div>4.6</div><div>256</div>${inner}</a>`;
  const { document } = parseHTML(`<html><head><title>Shop</title></head><body><a href="https://shop.example/help"><h2>Help and contact</h2></a>
    ${card(1, '<h2>Monitor number one</h2><strong data-size="18">415</strong><span data-size="12">569</span>')}
    ${card(2, '<h2>Monitor number two</h2><b data-size="28">SAR 1,299.50</b><s data-size="28">SAR 1,500</s>')}
    ${card(3, '<h2>Monitor number three</h2><div>Sold out</div>')}
    ${card(4, '<h2>Monitor number four</h2><b data-size="18">300</b><b data-size="18">350</b>')}</body></html>`);
  const g = globalThis, was = { document: g.document, location: g.location, getComputedStyle: g.getComputedStyle };
  Object.assign(g, { document, location: new URL('https://shop.example/s'), getComputedStyle: (e) => ({ fontSize: `${e.getAttribute('data-size') ?? 14}px`, textDecorationLine: 'none' }) });
  document.documentElement.constructor.prototype.getClientRects ??= () => [1];
  for (const a of document.querySelectorAll('a')) { a.getClientRects = () => [1]; a.href = a.getAttribute('href'); }
  const got = scanPage().items.map((x) => [x.url.slice(-1), x.price, x.currency]);
  Object.assign(g, was);
  assert.deepEqual(got.sort(), [['1', 415, null], ['2', 1299.5, 'SAR'], ['3', null, null], ['4', null, null]]);
}

if (process.platform === 'win32') { console.log('egopage tests: passed (the rest needs a shell)'); process.exit(0); }
// ---- the runner, with a stand-in that answers and then takes a moment to close its tabs
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-ego-')), command = path.join(home, '.local/bin/ego-browser');
fs.mkdirSync(path.dirname(command), { recursive: true });
assert.equal(egoCommand(home), null);
const answers = (page, { after = 'sleep 0.3', before = '' } = {}) => {
  fs.writeFileSync(path.join(home, 'page.json'), JSON.stringify(page));
  fs.writeFileSync(command, `#!/bin/sh\necho run >> "${home}/runs"\ncat > "${home}/script"\n${before}\necho noise\nprintf '@@jarvis-page@@'; cat "${home}/page.json"; echo\n${after}\necho closed >> "${home}/runs"\n`, { mode: 0o755 });
};
const runs = () => fs.readFileSync(path.join(home, 'runs'), 'utf8').trim().split('\n').join(' ');
const items = [
  { name: 'Monitor A 24', price: 415, currency: null, url: 'https://shop.example/a' },
  { name: 'Monitor B 27', price: 1299, currency: null, url: 'https://shop.example/b' },
  { name: 'Monitor C 22', price: null, currency: null, url: 'https://shop.example/c' },
  { name: 'Monitor D 22', price: 245, currency: null, url: 'https://shop.example/d' },
];
const page = { title: 'Shop', url: 'https://93.184.216.34/s', h1: '', items, data: '', text: 'words' };
answers(page);
assert.equal(egoCommand(home), command);
{
  const two = await Promise.all([readPage('https://shop.example/1', { command }), readPage('https://shop.example/2"); evil("', { command })]);
  assert.equal(two[1].items.length, 4);
  assert.equal(runs().replace(/ closed$/, ''), 'run closed run', 'one at a time, each after the last closed its tabs');
  assert.ok(fs.readFileSync(path.join(home, 'script'), 'utf8').includes(JSON.stringify('https://shop.example/2"); evil("')), 'an address is only ever text');
  assert.match(fs.readFileSync(path.join(home, 'script'), 'utf8'), /finish\(\{ keep: \[\] \}\)/);
  answers({ error: 'net::ERR' }); await assert.rejects(readPage('https://shop.example', { command }), /couldn't be read: net::ERR/);
  answers(page, { before: 'exit 3' }); await assert.rejects(readPage('https://shop.example', { command }), /couldn't read that page/);
}

// ---- the tool in a call
if (process.platform === 'darwin') {
  process.env.HOME = home; // before tools.mjs looks for ego lite
  const bin = path.join(home, 'bin'); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'open'), `#!/bin/sh\necho "$@" >> "${home}/opened"\n`, { mode: 0o755 });
  const app = path.join(home, 'Applications/ego lite.app/Contents'); fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(app, 'Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleURLTypes</key><array><dict><key>CFBundleURLSchemes</key><array><string>https</string></array></dict></array><key>NSUserActivityTypes</key><array><string>NSUserActivityTypeBrowsingWeb</string></array></dict></plist>');
  process.env.PATH = `${bin}:${process.env.PATH}`;
  answers(page);
  const calls = path.join(home, 'hands.jsonl'), done = () => fs.readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((a) => a[0] === 'act').map((a) => JSON.parse(a[1]));
  fs.writeFileSync(calls, '');
  fs.writeFileSync(path.join(home, 'hands.mjs'), `import fs from 'node:fs'; const a = process.argv.slice(2); fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(a) + '\\n');
const wins = ${JSON.stringify([strip, main])};
const front = ${JSON.stringify(path.join(home, 'front'))};
console.log(JSON.stringify(a[0] === 'front' && fs.existsSync(front) ? { ok: true, app: fs.readFileSync(front, 'utf8') } : a[0] === 'windows' ? { ok: true, windows: wins } : a[0] === 'tabs' ? { ok: true, tabs: [] } : a[0] === 'act' && fs.existsSync(${JSON.stringify(path.join(home, 'busy'))}) ? { ok: false, error: 'the user was typing' } : { ok: true, window: wins.find((w) => 'window:' + w.id === a[1]) ?? wins[0], controls: [], done: ['pressed'] }));`);
  process.env.JARVIS_HANDS = path.join(home, 'hands.mjs');
  const { createTools } = await import('../tools.mjs');
  const made = createTools({ allowActions: () => true, ui() {}, ask: async () => null, openUrl() {}, onCommitments() {}, showList() {}, fmtWhen: String, commitmentsText: () => '', userName: 'Test', inCall: () => true, callWords: () => [] });
  const run = (name, args) => made.tools.find((t) => t.name === name).execute(args, {});
  const at = 'https://93.184.216.34/s'; // a public address, so nothing is looked up
  await assert.rejects(run('site_items', { url: at }), /only works in a call whose browser is ego lite/);
  await run('open', { target: 'Ego Lite' });
  await assert.rejects(run('site_items', { open: 1 }), /No items were listed/);
  await assert.rejects(run('site_items', { url: 'http://127.0.0.1/admin' }), /own computer or network/);
  const all = await run('site_items', { url: at });
  assert.match(all, /1\. Monitor A 24 \| 415\n2\. Monitor B 27 \| 1299\n3\. Monitor C 22 \| price not stated\n4\./);
  const reads = () => runs().split(' ').filter((x) => x === 'run').length, before = reads(), [some] = await Promise.all([run('site_items', { url: at, max_price: 1000 }), run('site_items', { url: at })]);
  assert.equal(reads(), before, 'the same page asked for again is read once');
  assert.match(some, /2 of the 4 items read are within that price\. 1 more had no clear price/);
  assert.match(some, /\n1\. Monitor A 24 \| 415\n4\. Monitor D 22 \| 245$/, 'an item keeps its number');
  assert.match(await run('site_items', { open: 4 }), /Opened the page of "Monitor D 22" in ego lite/i);
  assert.match(fs.readFileSync(path.join(home, 'opened'), 'utf8'), /-a \S+ \S+ https:\/\/shop\.example\/d\n$/);
  await assert.rejects(run('site_items', { open: 9 }), /numbers go from 1 to 4/);
  answers({ ...page, title: 'Just a moment...', items: [], text: 'Verify you are human' });
  await assert.rejects(run('site_items', { url: `${at}2` }), /Don't try to get round it/);
  // Regression: "don't open a new page, search in the open tab" opened a new one. The link loads where they are now, the
  // window named is the page's, and links after it stay there until they want a new tab.
  const says = (name, args, words) => made.tools.find((t) => t.name === name).execute(args, { said: () => words });
  const opened = () => fs.readFileSync(path.join(home, 'opened'), 'utf8').trim().split('\n').length, was = opened();
  assert.match(await says('open', { target: 'https://shop.example/s?q=1' }, 'لا تفتح صفحة جديدة، ابحث بالتاب المفتوح'), /in the tab that was showing in ego lite; no new tab/);
  assert.equal(done().at(-1).window, 3); assert.deepEqual(done().at(-1).steps.map((s) => s.text ?? s.key), ['cmd+l', 'https://shop.example/s?q=1', 'return']);
  await says('site_items', { open: 4 }, 'افتح الرابع'); assert.equal(done().at(-1).steps[1].text, 'https://shop.example/d');
  fs.writeFileSync(path.join(home, 'busy'), ''); await assert.rejects(says('open', { target: 'https://shop.example/x' }, 'طيب'), /No new tab was opened/); fs.rmSync(path.join(home, 'busy'));
  assert.equal(opened(), was, 'never a new tab, not even when it fails');
  await says('open', { target: 'https://shop.example/n' }, 'افتح في تبويب جديد'); assert.equal(opened(), was + 1);
  await says('open', { target: 'https://shop.example/m', same_tab: true }, 'x'); assert.equal(opened(), was + 1, 'the model heard it');
  assert.equal((await made.hands('ui', 'app:ego lite')).window.id, 3); assert.equal((await made.hands('ui', 'app:browser')).window.id, 3);
  assert.equal((await made.hands('ui', 'app:Safari')).window.id, 1, 'other apps go as they are');
  made.newCall(); await assert.rejects(run('site_items', { open: 1 }), /only works/);
  // Regression: with one browser in front, "open a web page" went to another that a remembered note named.
  fs.cpSync(path.dirname(app), path.join(home, 'Applications/ZZ Web.app'), { recursive: true });
  const last = () => fs.readFileSync(path.join(home, 'opened'), 'utf8').trim().split('\n').at(-1), link = 'https://shop.example/f', n = opened();
  fs.writeFileSync(path.join(home, 'front'), 'ZZ Web'); made.newCall();
  await assert.rejects(says('open', { target: link, app: 'EgoLite' }, 'افتح لي صفحة إنترنت'), /Nothing was opened yet: Test is using ZZ Web/); assert.equal(opened(), n);
  await says('open', { target: link }, 'افتح لي صفحة إنترنت'); assert.equal(last(), `-a ZZ Web ${link}`);
  made.newCall(); await assert.rejects(says('open', { target: link, app: 'ego lite' }, 'افتحها في ego lite'), /Nothing was opened yet/);
  await says('open', { target: link, app: 'ego lite' }, 'افتحها في ego lite'); assert.match(last(), /-a ego lite /, 'named by them: opened as asked');
  fs.writeFileSync(path.join(home, 'front'), 'ego lite'); made.newCall(); await says('open', { target: link, app: 'EgoLite' }, 'x'); assert.match(last(), /shop\.example\/f$/, 'one browser under two spellings');
  fs.writeFileSync(path.join(home, 'front'), 'Notes'); made.newCall(); await says('open', { target: link }, 'x'); assert.equal(last(), link, 'no browser in front: the default one');
}

// ---- a mark that can't be placed: twice, then it stops, until they ask for something else
{
  let req = 1, ran = 0, fail = true;
  const [draw] = guardTools([{ name: 'draw', execute: async () => { ran++; if (fail) throw new Error('beat 1 mark 1 (ring): needs at'); return 'ok'; } }], { goals: true, request: () => req });
  const ring = (text) => draw.execute({ beats: [{ say: '', marks: [{ kind: 'ring', at: { text } }] }] }, {});
  for (let i = 0; i < PLACE_LIMIT; i++) await assert.rejects(ring(`a${i}`), /needs at/);
  await assert.rejects(ring('b'), (e) => e.message === PLACE_MESSAGE); assert.equal(ran, PLACE_LIMIT);
  fail = false; await draw.execute({ beats: [{ say: '', marks: [{ kind: 'table' }] }] }, {}); // a table has no place to miss
  req++; await ring('c');
}
await new Promise((r) => setTimeout(r, 500));
fs.rmSync(home, { recursive: true, force: true });
console.log('egopage tests: passed');
