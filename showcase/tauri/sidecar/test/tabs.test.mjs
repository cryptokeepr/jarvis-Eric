// Which tab and whose browser profile a request means (tabs.mjs), and the tools holding to it: a search that could be
// for the open page or a new one is asked about before anything changes, "go back" never opens another tab, and a
// profile is opened only when the user named it. Fake hands helper; the real one's logic is in its --self-test. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { destination, namedProfile, SITES, siteIn, siteOf, tabsFor, unclearSearch } from '../tabs.mjs';

// ---------- the words ----------
for (const t of ['ابحث عن BMW في يوتيوب', 'دور لي على بي ام دبليو في اليوتيوب', 'search YouTube for BMW', 'ابحث في يوتيوب عن ألبومه الجديد', 'ابحث باليوتيوب عن الدوري الحالي', 'search youtube for the new BMW', 'look for back to black on YouTube', 'ابحث عن مرسيدس في يو تيوب'])
  assert.equal(unclearSearch(t)?.id, 'youtube', t);
for (const t of ['ابحث عن BMW في النت', 'افتح يوتيوب', 'شغل يوتيوب', 'search the web for BMW']) assert.equal(unclearSearch(t), null, t);
const where = {
  new: ['افتح يوتيوب', 'افتح لي اليوتيوب وابحث عن BMW', 'افتح كروم ثم افتح يوتيوب وابحث عن BMW', 'ابحث عن BMW في تبويب جديد', 'تبويب جديد', 'الجديد', 'صفحة جديدة', 'open YouTube', 'open YouTube and search for BMW', 'a new tab', 'new one'],
  open: ['Search for Toyota here', 'search here for Toyota', 'search for YouTube here for Toyota here', 'ارجع ليوتيوب', 'ارجع لصفحة اليوتيوب', 'الصفحة المفتوحة', 'المفتوحة', 'ابحث هنا عن BMW', 'ابحث عن BMW في يوتيوب المفتوح', 'ابحث في التاب الأول عن BMW', 'go back to YouTube', 'search BMW in the open page', 'the open one', 'the first tab'],
};
for (const [want, list] of Object.entries(where)) for (const t of list) assert.equal(destination(t), want, t);
for (const t of ['ابحث عن BMW في يوتيوب', 'مرحبا', '']) assert.equal(destination(t), null, t);
// Regression: "don't open a new page, search in the open tab" named both, so nothing was settled and a new page opened.
for (const t of ['لا مو تبويب جديد، الصفحة المفتوحة', 'لا تفتح صفحة جديدة في نون، ابحث بالصفحة بالتاب المفتوح', 'لا تفتح لي تاب جديد', 'ابحث في نون بدون تبويب جديد', "don't open a new tab", 'search noon without opening a new page']) assert.equal(destination(t), 'open', t);
for (const t of ['لا، تبويب جديد', 'no, a new tab', 'افتح صفحة جديدة']) assert.equal(destination(t), 'new', t);
assert.equal(siteIn('ارجع لليوتيوب')?.id, 'youtube');
assert.equal(siteOf('https://m.youtube.com/watch?v=1')?.id, 'youtube');
assert.equal(siteOf('https://notyoutube.com/'), null);
const titled = (...l) => tabsFor(SITES[0], l.map((title) => ({ title }))).map((t) => t.title);
assert.deepEqual(titled('YouTube', '(65) BMW - YouTube', 'BMW - YouTube - Audio playing', 'YouTube - Google Search', 'YouTube Studio', 'How to use YouTube', 'Docs'), ['YouTube', '(65) BMW - YouTube', 'BMW - YouTube - Audio playing']);

const people = ['الشخص 1', 'الشخص 2', 'الشخص 3', 'شركة الامل', 'خالد'];
for (const [t, want] of [['الشخص 3', 'الشخص 3'], ['الشخص الثالث', 'الشخص 3'], ['افتح شخص ثلاثة لو سمحت', 'الشخص 3'], ['رقم ٢', 'الشخص 2'], ['شركة الأمل', 'شركة الامل'], ['ادخل على حساب خالد', 'خالد'],
  ['مو الشخص 3', null], ['ابحث عن BMW في يوتيوب', null], ['ابحث لي عن سيارات مرسيدس فئة 3', null], ['أي واحد', null], ['الشخص 1 أو الشخص 2', null], ['', null]])
  assert.equal(namedProfile(t, people), want, t);
assert.equal(namedProfile('open Work 2', ['Work', 'Work 2']), 'Work 2');

// ---------- the tools (macOS: the helper that lists tabs is there only) ----------
if (process.platform !== 'darwin') { console.log('tabs tests: words ok, tools skipped (macOS only)'); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-tabs-test-'));
const stateFile = path.join(dir, 'state.json'), log = path.join(dir, 'calls.jsonl'), fake = path.join(dir, 'hands.mjs');
const get = () => JSON.parse(fs.readFileSync(stateFile, 'utf8')), put = (s) => fs.writeFileSync(stateFile, JSON.stringify(s));
fs.writeFileSync(fake, `import fs from 'node:fs'; const a = process.argv.slice(2), f = ${JSON.stringify(stateFile)};
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
const s = JSON.parse(fs.readFileSync(f, 'utf8')), chrome = s.front !== 'Calculator', on = s.tabs.find((t) => t.showing);
const inBrowser = chrome || a[1] === 'app:browser';
const win = { id: inBrowser ? 7 : 8, app: inBrowser ? 'Google Chrome' : s.front, title: '', bounds: [0, 0, 800, 600] };
let o = { ok: true, window: win };
if (a[0] === 'tabs') o = { ok: true, tabs: s.tabs.map((t, i) => ({ app: 'Google Chrome', pid: 5, window: 0, tab: i, title: t.title, showing: t.showing })) };
if (a[0] === 'show-tab') { const w = JSON.parse(a[1]); s.tabs.forEach((t, i) => { t.showing = i === w.tab; }); s.front = 'Google Chrome'; fs.writeFileSync(f, JSON.stringify(s)); }
if (a[0] === 'ui') o = { ...o, controls: s.picker ? [{ id: 1, role: 'button', label: 'فتح' }] : [{ id: 1, role: 'combo box', label: 'Search' }], texts: [], ...(s.picker ? { profiles: s.picker } : {}) };
if (a[0] === 'front') o = { ok: true, app: s.front, ...(chrome && on ? { url: on.url } : {}) };
if (a[0] === 'act') { const p = JSON.parse(a[1]); o = s.picker && p.steps[0].do !== 'profile' ? { ok: false, error: 'The browser is asking which profile to open, so I stopped.', profiles: s.picker, done: [] } : { ok: true, done: p.steps.map((x) => x.do + (x.do === 'profile' ? ' ' + x.text : '')), window: win, controls: [{ id: 1, role: 'combo box', label: 'Search' }], texts: [] }; }
console.log(JSON.stringify(o));
`);
process.env.JARVIS_HANDS = fake;
// The real `open` command never runs: a fake one first on PATH writes down what it was given.
const bin = path.join(dir, 'bin'), opened = path.join(dir, 'opened.txt');
fs.mkdirSync(bin); fs.writeFileSync(path.join(bin, 'open'), `#!/bin/sh\necho "$@" >> "${opened}"\n`, { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;
const { createTools } = await import('../tools.mjs');
const noop = async () => {};
const made = createTools({ allowActions: () => true, ui: () => {}, ask: async () => false, openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test' });
const yt = 'https://www.youtube.com/';
const bmw = [{ do: 'fill', field: 'Search', text: 'BMW' }, { do: 'key', key: 'return' }];
const opens = () => (fs.existsSync(opened) ? fs.readFileSync(opened, 'utf8').trim().split('\n') : []);
const did = (k) => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c[0] === k);
// A new request: its words, and what's on screen when it's made.
const ask = (said, state) => {
  if (state) put({ front: 'Calculator', ...state });
  fs.writeFileSync(log, ''); fs.rmSync(opened, { force: true }); made.nextTurn();
  return (name, args) => made.tools.find((t) => t.name === name).execute(args, { toolCallId: 't', said });
};
const tab = (title, showing = false, url = yt) => ({ title, showing, url });
const untouched = () => { assert.deepEqual(opens(), []); assert.equal(did('act').length + did('show-tab').length, 0); };

// From the Calculator, with a YouTube tab open: every way to go on is held until they choose.
let run = ask('ابحث عن BMW في يوتيوب', { tabs: [tab('BBC', true, 'https://bbc.com/'), tab('Cats - YouTube')] });
for (const [name, args] of [['open', { target: yt }], ['open', { target: `${yt}results?search_query=BMW` }], ['browser_tab', { find: 'YouTube', go: true }], ['act_in_app', { target: 'Google Chrome', steps: bmw }]]) {
  await assert.rejects(run(name, args), (e) => e.ranNothing && /didn't say where[\s\S]*أبحث في الصفحة المفتوحة أو أفتح لك تبويب جديد؟[\s\S]*2\. Google Chrome, window 1: "Cats - YouTube"/.test(e.message));
}
untouched();
// "The open page": that tab, no new one, and its search box right after.
run = ask('الصفحة المفتوحة');
assert.match(await run('browser_tab', { find: 'YouTube', go: true }), /no new one was opened[\s\S]*combo box "Search"/);
assert.match(await run('act_in_app', { target: 'current', steps: bmw }), /fill, key/);
assert.equal(did('show-tab').length, 1); assert.deepEqual(opens(), []); assert.equal(get().tabs[1].showing, true);
// "A new tab": one, opened.
run = ask('تبويب جديد', { tabs: [tab('Cats - YouTube', true)] });
assert.match(await run('open', { target: yt }), /^Opened/);
assert.equal(opens().length, 1); assert.equal(did('show-tab').length, 0);
// Several are open: the question says so.
run = ask('search YouTube for BMW', { tabs: [tab('A - YouTube', true), tab('B - YouTube')] });
await assert.rejects(run('open', { target: yt }), /one of the open pages/);
// None is open: one new tab, no question.
run = ask('ابحث عن BMW في يوتيوب', { tabs: [tab('BBC', true, 'https://bbc.com/')] });
await run('open', { target: yt }); assert.equal(opens().length, 1);
await run('act_in_app', { target: 'Google Chrome', steps: bmw });
// Already on YouTube: search there; a results link in a new tab is turned down.
run = ask('ابحث عن BMW في يوتيوب', { front: 'Google Chrome', tabs: [tab('Cats - YouTube', true)] });
await assert.rejects(run('open', { target: `${yt}results?search_query=BMW` }), /in front now[\s\S]*target 'current'/);
untouched();
await run('act_in_app', { target: 'Google Chrome', steps: bmw });
// "Go back to YouTube", twice: the same tab each time, even when the model opens the link.
for (let i = 0; i < 2; i++) {
  run = ask('ارجع ليوتيوب', { tabs: [tab('BBC', true, 'https://bbc.com/'), tab('Cats - YouTube')] });
  assert.match(await run('open', { target: yt }), /no new one was opened/);
  assert.deepEqual(opens(), []); assert.equal(did('show-tab').length, 1);
}
run = ask('ارجع ليوتيوب', { tabs: [tab('A - YouTube'), tab('B - YouTube')] });
await assert.rejects(run('open', { target: yt }), /isn't clear which one[\s\S]*1\. [\s\S]*2\. /);
assert.match(await run('browser_tab', { find: 'youtube', go: true }), /^Several match/);
await run('browser_tab', { tab: 2 }); assert.equal(get().tabs[1].showing, true);
// The numbers they were asked about still hold for the answer; one that was never listed doesn't.
run = ask('التبويب الثاني'); await run('browser_tab', { tab: 1, they_chose_it: true }); assert.equal(get().tabs[0].showing, true);
await assert.rejects(run('browser_tab', { tab: 9 }), /No tab has that number/);
// The browser behind another app: "current" is the page just read, and read_window takes "current" for the front window.
run = ask('ابحث عن BMW', { tabs: [tab('Cats - YouTube', true)] });
await assert.rejects(run('act_in_app', { target: 'current', steps: bmw }), /Call read_window/);
assert.match(await run('read_window', { target: 'current' }), /^Calculator/);
await run('read_window', { target: 'browser' }); await run('act_in_app', { target: 'current', steps: bmw });
assert.equal(JSON.parse(did('act')[0][1]).window, 7, 'the browser window it read, not the Calculator in front');
// "Open YouTube" and other sites are as before.
run = ask('افتح يوتيوب', { tabs: [tab('Cats - YouTube', true)] }); await run('open', { target: yt }); assert.equal(opens().length, 1);
run = ask('ارجع لموقع الاخبار', { tabs: [tab('BBC')] }); await run('open', { target: 'https://bbc.com' }); assert.equal(opens().length, 1);

// A Live call: the words arrive while the tools run, and can be written down wrong.
const bbcAndCats = () => ({ tabs: [tab('BBC', true, 'https://bbc.com/'), tab('Cats - YouTube')] });
let words = 'ابحث';
run = ask(() => words, bbcAndCats()); setTimeout(() => { words = 'ابحث عن BMW في يوتيوب'; }, 150);
await assert.rejects(run('browser_tab', { find: 'YouTube', go: true }), /didn't say where/, 'the rest of the words are waited for'); untouched();
run = ask(() => 'الصفحة المفتوحة'); await run('browser_tab', { find: 'YouTube', go: true }); assert.equal(did('show-tab').length, 1);
run = ask(() => 'eb7as an bmw', bbcAndCats());
await assert.rejects(run('browser_tab', { find: 'YouTube', go: true }), /say what Test asked for with they_chose_it/, "words that make no sense: the model says what it heard");
await assert.rejects(run('browser_tab', { find: 'YouTube', go: true, they_chose_it: false }), /didn't say where/); untouched();
run = ask(() => 'es safha'); await run('browser_tab', { tab: 2, they_chose_it: true }); assert.equal(did('show-tab').length, 1, 'their answer');
// Regression (2026-12-27): "never mind" to the question, then the same search again: asked again, not taken as answered.
run = ask(() => 'eb7as', bbcAndCats()); await assert.rejects(run('browser_tab', { find: 'YouTube', go: true, they_chose_it: false }), /didn't say where/);
ask(() => 'khalas'); run = ask(() => 'eb7as'); await assert.rejects(run('browser_tab', { find: 'YouTube', go: true, they_chose_it: false }), /didn't say where/); untouched();
// A link has no such field: the open after the question is its answer, once, and never one from an earlier call.
run = ask(() => 'gadeed'); await run('open', { target: yt }); assert.equal(opens().length, 1);
run = ask(() => 'eb7as'); await assert.rejects(run('open', { target: yt }), /didn't say where/);
made.newCall(); run = ask(() => 'eb7as'); await assert.rejects(run('open', { target: yt }), /didn't say where/);

// Regression (2026-12-27): "search for Toyota here", soon after a question they'd turned down, opened a new tab.
made.newCall(); run = ask(() => 'eb7as', bbcAndCats()); await assert.rejects(run('open', { target: yt }), /didn't say where/);
run = ask(() => 'Search for Toyota here', { front: 'Google Chrome', tabs: [tab('DeepSeek'), tab('Cats - YouTube', true)] });
await assert.rejects(run('open', { target: yt }), /in front now/); assert.deepEqual(opens(), []);
run = ask(() => 'Search for Toyota here', { tabs: [tab('A - YouTube'), tab('B - YouTube', true)] });
assert.match(await run('open', { target: yt }), /no new one was opened/, 'the one that was showing'); assert.deepEqual(opens(), []);
// ... and it typed "ToyotaToyota": the results came after the page had been read. The new page is waited for.
run = ask('ابحث هنا عن BMW', { front: 'Google Chrome', tabs: [tab('Cats - YouTube', true)] });
await run('read_window', { target: 'front' });
const later = run('act_in_app', { target: 'current', steps: bmw });
setTimeout(() => put({ front: 'Google Chrome', tabs: [tab('BMW - YouTube', true, `${yt}results?search_query=BMW`)] }), 700);
assert.match(await later, /submitted and the page changed[\s\S]*Don't type or submit it again/);
assert.match(await run('act_in_app', { target: 'browser', steps: [...bmw.slice(0, 1), { do: 'key', key: 'ctrl+a' }, bmw[1]] }), /address is still the same/);
assert.equal(JSON.parse(did('act').at(-1)[1]).steps[1].key, 'cmd+a');

// The profile picker, in any browser language: not opened until the user names one.
const picker = { front: 'Google Chrome', tabs: [], picker: people };
run = ask('افتح أي صفحة في كروم', picker);
assert.match(await run('read_window', { target: 'front' }), /profile picker \(الشخص 1, .*ask which one/);
for (const steps of [[{ do: 'click_text', text: 'الشخص 3' }], [{ do: 'click', id: 1 }], [{ do: 'key', key: 'return' }]])
  await assert.rejects(run('act_in_app', { target: 'Google Chrome', steps }), (e) => e.ranNothing && /hasn't named one[\s\S]*"الشخص 3"/.test(e.message));
assert.ok(!did('act').some((c) => /"do":"profile"/.test(c[1])));
run = ask('الشخص الثالث');
await run('read_window', { target: 'front' });
assert.match(await run('act_in_app', { target: 'Google Chrome', steps: [{ do: 'click', id: 1 }] }), /profile الشخص 3/, 'the one they named, whatever the model clicked');
console.log('tabs tests passed');
