// What a Live call left wrong on screen: a checklist nobody closed, the same comparison drawn twice, bars for a table
// with an unknown price as 0, and links opening outside the browser they picked. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { createLiveBrain } from '../livebrain.mjs';
import { createLiveCall } from '../livecall.mjs';
import { nearestApps } from '../apps.mjs';
import { createTools } from '../tools.mjs';
import { createTrail } from '../trail.mjs';
import { DrawArgs, MISSING, checkDraw, drawingFacts, sameDrawing, wantsTable } from '../draw.mjs';

const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 2000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await nap(5); } };

// ---- the checklist in a call: the real call, brain and overlay card; Gemini's side is played here
let clock = 0;
globalThis.innerWidth = 1500; globalThis.innerHeight = 900;
globalThis.window = { Jarvis: { glass: { MONO: 'm', wrapRows: (s) => [s] }, clamp: (x, l, h) => Math.max(l, Math.min(h, x)), agentPlugin: () => ({ over() {}, update() {}, api: { show() {} } }) } };
new Function('performance', fs.readFileSync(new URL('../../../jarvis/agent-cards.js', import.meta.url), 'utf8'))({ now: () => clock });
const setup = async ({ restMs = 60 } = {}) => {
  const body = { S() {}, m: { x: 1, y: 1 }, P: 1, R: 20, presence: 'shown' }, plugin = window.Jarvis.agentPlugin(body), sent = [], jobs = {};
  const play = (secs) => { for (let i = 0; i < secs * 60; i++) { clock += 1000 / 60; plugin.update(1 / 60, {}); } };
  let call, server;
  const trail = createTrail({ send: (e) => { sent.push(e); plugin.api.cards.trail(e); }, inCall: () => call.open });
  const tools = [
    { name: 'plan_steps', description: '', parameters: z.object({ steps: z.array(z.string()).optional(), now: z.array(z.number()).optional() }), execute: async (a) => trail.plan(a) },
    { name: 'show', description: '', parameters: z.object({ ok: z.boolean() }), execute: async ({ ok }) => { if (!ok) throw new Error('Nothing was drawn: wait. More.'); return 'drawn'; } },
    { name: 'look', description: '', parameters: z.object({ id: z.string() }), execute: ({ id }) => new Promise((ok, no) => { jobs[id] = { ok, no: (m) => no(new Error(m)) }; }) },
  ];
  const connect = async (params) => { const out = []; return (server = { out, sendRealtimeInput() {}, sendClientContent() {}, sendToolResponse: (m) => out.push(...m.functionResponses), close() {}, say: (m) => params.callbacks.onmessage(m) }); };
  call = createLiveCall({ makeBrain: async (emit) => createLiveBrain({ emit, connect, key: 'k', tools, slow: new Set(['look']), system: () => '', checklist: () => trail.note() }), ui() {}, send() {}, ask: async () => null, toClassic() {}, trail, restMs });
  await call.toggle(); await until(() => server);
  let n = 0;
  return {
    call, sent, jobs, play, trail, get server() { return server; }, open: () => plugin.api.cards.open,
    states: () => sent.filter((e) => e.steps).at(-1).steps.map((s) => s.state).join(','),
    asks: (text) => server.say({ serverContent: { inputTranscription: { text } } }),
    calls: (...list) => server.say({ toolCall: { functionCalls: list.map(([name, args]) => ({ id: `c${++n}`, name, args })) } }),
    done: () => server.say({ serverContent: { outputTranscription: { text: 'ok' }, turnComplete: true } }),
  };
};
const STEPS = { steps: ['Fetch the prices', 'Compare them', 'Show a table'] };
{ // It moves on as tools finish, says what's next to the model, and goes by itself once the request is over.
  const c = await setup();
  c.asks('compare the prices');
  c.calls(['plan_steps', STEPS], ['look', { id: 'a' }]);
  await until(() => c.jobs.a);
  assert.equal(c.states(), 'now,,', 'the part being done is marked, though the model marked none');
  c.done(); await nap(150);
  assert.ok(c.open() && !c.sent.some((e) => e.final), 'she stopped talking, but a tool still runs: the list stays');
  c.jobs.a.ok('found'); await until(() => c.states() === 'ok,,');
  await until(() => c.server.out.some((r) => r.name === 'look'));
  assert.match(c.server.out.find((r) => r.name === 'look').response.checklist, /part 2 \("Compare them"\) is next.*now: \[2\]/);
  c.calls(['plan_steps', { now: [2] }], ['look', { id: 'b' }]); await until(() => c.jobs.b);
  assert.equal(c.states(), 'ok,now,');
  c.jobs.b.ok('x'); await until(() => c.states() === 'ok,ok,');
  c.done(); await nap(20); // she carries on a moment after "done", as Gemini did in the call this comes from
  c.calls(['plan_steps', { now: [3] }], ['look', { id: 'd' }]); await until(() => c.jobs.d); await nap(100);
  assert.ok(!c.sent.some((e) => e.final), 'the next step came: still the same request');
  c.jobs.d.ok('x'); await until(() => c.states() === 'ok,ok,ok');
  c.done(); await until(() => c.sent.at(-1).final);
  assert.equal(c.sent.at(-1).head, 'ALL DONE');
  c.play(6); assert.equal(c.open(), false, 'gone a few seconds later, with the call still open');
  assert.equal(c.trail.plan({ now: [2] }), 'There is no checklist up any more. To show one, send steps again.');
  c.trail.plan(STEPS); c.trail.settle(); c.trail.plan({ ...STEPS, now: [2] });
  assert.equal(c.states(), 'ok,now,', 'the same parts sent again keep their ticks');
  c.call.hangUp('tap');
}
{ // Hanging up takes it away, even with a tool running, and the next call opens without it.
  const c = await setup();
  c.asks('go'); c.calls(['plan_steps', STEPS], ['look', { id: 'a' }]); await until(() => c.jobs.a); c.play(2);
  assert.ok(c.open());
  c.call.hangUp('tap'); assert.equal(c.sent.at(-1).final, true); assert.equal(c.states(), ',,', 'the part cut off is not counted as done');
  c.play(6); assert.equal(c.open(), false);
  const sent = c.sent.length; await nap(150);
  assert.equal(c.sent.length, sent, 'nothing brings it back');
  c.trail.plan(STEPS); assert.ok(c.open()); // one left by a Classic request
  await c.call.toggle(); c.play(6); assert.equal(c.open(), false, 'an old list does not stay through a call');
  const quiet = c.sent.length; c.call.hangUp('tap'); await c.call.toggle(); assert.equal(c.sent.length, quiet, 'no list, nothing shown');
  c.call.hangUp('tap');
}
{ // A stray failure beside a success doesn't fail the part; one where nothing worked does. Cut off is neither.
  const c = await setup();
  c.asks('go'); c.calls(['plan_steps', STEPS], ['look', { id: 'a' }]); await until(() => c.jobs.a);
  c.calls(['nothing_like_it', {}]); await until(() => c.server.out.some((r) => r.name === 'nothing_like_it'));
  c.jobs.a.ok('x'); await until(() => c.states() === 'ok,,');
  c.calls(['plan_steps', { now: [2] }], ['look', { id: 'b' }]); await until(() => c.jobs.b);
  c.jobs.b.no('The page is gone. (Try again.)'); await until(() => c.states() === 'ok,bad,');
  assert.equal(c.sent.at(-1).steps[1].why, 'The page is gone.');
  c.calls(['plan_steps', { now: [3] }], ['look', { id: 'd' }]); await until(() => c.jobs.d);
  c.server.say({ toolCallCancellation: { ids: ['c7'] } }); await until(() => c.states() === 'ok,bad,');
  c.server.say({ serverContent: { interrupted: true } });
  await until(() => c.sent.at(-1).final); assert.equal(c.states(), 'ok,bad,', 'cut off: not counted as done');
  // Asked for something else before the list had gone: it goes with the request it was for.
  c.done(); c.asks('go on'); c.calls(['plan_steps', STEPS], ['look', { id: 'e' }]); await until(() => c.jobs.e);
  c.jobs.e.ok('x'); await until(() => c.states() === 'ok,,'); const k = c.sent.filter((e) => e.final).length;
  c.done(); c.asks('what time is it'); assert.equal(c.sent.filter((e) => e.final).length, k + 1);
  c.call.hangUp('tap');
}
{ // A drawing refused beside a search that worked: the part isn't done until it's drawn, and never said to be.
  const c = await setup();
  c.asks('go'); c.calls(['plan_steps', STEPS], ['look', { id: 'a' }]); await until(() => c.jobs.a);
  c.calls(['show', { ok: false }]); await until(() => c.server.out.some((r) => r.name === 'show'));
  c.jobs.a.ok('x'); await until(() => c.server.out.some((r) => r.name === 'look'));
  assert.equal(c.states(), 'now,,');
  c.calls(['show', { ok: true }]); await until(() => c.states() === 'ok,,');
  c.calls(['plan_steps', { now: [2] }], ['look', { id: 'b' }], ['show', { ok: false }]); await until(() => c.jobs.b); c.jobs.b.ok('x');
  await until(() => c.server.out.filter((r) => r.name === 'look').length === 2); assert.equal(c.states(), 'ok,now,');
  c.done(); await until(() => c.sent.at(-1).final); assert.equal(c.states(), 'ok,bad,'); assert.equal(c.sent.at(-1).steps[1].why, 'Nothing was drawn: wait.');
  // She moves on to the next part instead: the one before is behind her.
  c.calls(['plan_steps', STEPS], ['look', { id: 'd' }], ['show', { ok: false }]); await until(() => c.jobs.d); c.jobs.d.ok('x');
  await until(() => c.server.out.filter((r) => r.name === 'look').length === 3); c.calls(['plan_steps', { now: [2] }]); await until(() => c.states() === 'ok,now,');
  c.call.hangUp('tap');
}
{ // Classic: nothing is marked for the model, and it ticks as before.
  const sent = [], t = createTrail({ send: (e) => sent.push(e) });
  t.plan(STEPS); assert.equal(sent.at(-1).steps[0].state, '');
  t.plan({ now: [1] }); t.settle(); assert.equal(sent.at(-1).steps[0].state, 'ok');
  t.plan({ now: [2] }); t.error('No (x) luck. More.'); t.settle(); assert.deepEqual(sent.at(-1).steps[1], { text: 'Compare them', state: 'bad', why: 'No luck.' });
  t.end(); assert.equal(sent.at(-1).head, '1 DONE · 1 SKIPPED');
}

// ---- an app's name heard wrong
{
  const apps = ['ego lite', 'Google Chrome', 'Safari', 'Slack', 'Steam', 'Microsoft Word', 'Microsoft Excel', 'Notes', 'Photos', 'Podcasts', 'Python 3.10', 'Pages'];
  assert.deepEqual(nearestApps('Ego Light', apps), { app: 'ego lite', maybe: [] });
  assert.deepEqual(nearestApps('Eagle Lite', apps), { app: null, maybe: ['ego lite'] });
  assert.equal(nearestApps('Safary', apps).app, null); assert.deepEqual(nearestApps('Safary', apps).maybe, ['Safari']);
  assert.deepEqual(nearestApps('Chrome', apps), { app: null, maybe: ['Google Chrome'] });
  assert.equal(nearestApps('Python 3.11', apps).app, null, 'another version is not the same');
  for (const n of ['Spotify', 'Firefox', 'كروم', 'X']) assert.deepEqual(nearestApps(n, apps), { app: null, maybe: [] }, n);
}

// ---- unknown values
const mark = (m) => DrawArgs.parse({ beats: [{ say: 'x', marks: [m] }] }).beats[0].marks[0];
const wrong = (m) => checkDraw(DrawArgs.parse({ beats: [{ say: 'x', marks: [m] }] }));
{
  const bars = (value, more) => ({ kind: 'bars', unit: 'SAR', bars: [{ label: 'A', value, ...more }, { label: 'B', value: 39.99 }] });
  assert.match(wrong(bars(0))[0], /price of 0.*leave its value out.*free: true/);
  assert.deepEqual(wrong(bars(0, { free: true })), [], 'really free');
  assert.deepEqual(wrong({ kind: 'bars', title: 'Goals', bars: [{ label: 'A', value: 0 }, { label: 'B', value: 3 }] }), [], 'a real 0 is a value');
  for (const v of [null, undefined, 'N/A']) { assert.deepEqual(wrong(bars(v)), []); const t = mark(bars(v)); assert.deepEqual([t.kind, t.columns, t.rows], ['table', ['Item', 'Price (SAR)'], [['A', 'Not available'], ['B', '39.99']]]); }
  assert.deepEqual(mark({ kind: 'bars', title: 'أسعار', bars: [{ label: 'شاحن', value: null }, { label: 'كيبل', value: 1299.5 }] }).rows, [['شاحن', 'غير متوفر'], ['كيبل', '1,299.5']]);
  assert.equal(mark(bars(12)).kind, 'bars', 'all known: bars');
  const table = (cell, ar) => ({ kind: 'table', columns: ar ? ['المنتج', 'السعر'] : ['Item', 'Price (SAR)', 'Note'], rows: [ar ? ['شاحن', cell] : ['Charger', cell, '']] });
  for (const v of ['', '-', 'N/A', null, 'unknown']) assert.equal(mark(table(v)).rows[0][1], MISSING.en);
  assert.equal(mark(table('—', true)).rows[0][1], 'غير متوفر');
  assert.equal(mark(table('66.59')).rows[0][2], '', 'only prices are filled in');
  for (const v of ['0', '0.00 SAR', '٠', 'SAR 0']) assert.match(wrong(table(v))[0], /price of 0/);
  for (const v of ['free', '10', '100 SAR', '0.5']) assert.deepEqual(wrong(table(v)), []);
}

// ---- the same thing drawn twice
const same = (a, b) => sameDrawing(drawingFacts(mark(a)), drawingFacts(mark(b)));
const BARS = { kind: 'bars', unit: 'SAR', bars: [{ label: 'Super Fast Charger' }, { label: 'Fast Wall Charger', value: 66.59 }, { label: 'Fast Charger 2', value: 39.99 }] };
const FULL = { kind: 'bars', unit: 'SAR', bars: [{ label: 'Fast Wall Charger', value: 66.59 }, { label: 'Fast Charger 2', value: 39.99 }] };
const TABLE = { kind: 'table', columns: ['Charger Model', 'Price (SAR)'], rows: [['45W Fast Charger', '66.59'], ['M 45W Charger', '39.99']] };
assert.ok(same(FULL, TABLE) && same(BARS, TABLE), 'bars, then a table of the same prices');
assert.ok(same(TABLE, { ...TABLE, rows: [['45W Fast Charger', '٦٦٫٥٩ ر.س'], ['M 45W Charger', '39.99'], ['Third Charger', '']] }), 'a fuller table of the same');
assert.ok(!same({ ...TABLE, title: 'One shop' }, { ...TABLE, title: 'Another shop', rows: [['45W Fast Charger', '71'], ['M 45W Charger', '45.5']] }), 'the same products at another shop');
const guess = { kind: 'bars', unit: '$', bars: [{ label: 'Fast Charger', value: 29.99 }, { label: 'Mix Charger', value: 34.99 }] };
assert.ok(same(guess, { kind: 'bars', unit: 'SAR', bars: [{ label: 'Fast Charger', value: 17.75 }, { label: 'Mix Charger' }] }), 'the same prices, put right');
assert.ok(!same(guess, { ...guess, unit: 'g', bars: [{ label: 'Fast Charger', value: 80 }, { label: 'Mix Charger', value: 95 }] }), 'their weights are another chart');
assert.ok(!same(TABLE, { kind: 'card', heading: 'Cheapest', text: 'M 45W Charger at 39.99, not 66.59' }), 'a summary beside its table');
assert.ok(!same(BARS, { kind: 'bars', bars: [{ label: 'Paris', value: 2 }, { label: 'Rome', value: 3 }] }));
assert.ok(!same({ kind: 'flow', nodes: [{ id: 'a', text: 'Light' }, { id: 'b', text: 'Sugar' }], links: [{ from: 'a', to: 'b' }] }, { kind: 'list', items: ['Light', 'Sugar'] }));
assert.ok(same({ kind: 'note', text: 'Charge it overnight' }, { kind: 'note', text: 'Charge it overnight.', tone: 'red' }));

// ---- a table asked for
for (const t of ['سوي لي جدول بالأسعار', 'اعرضها بجدول', 'make a table', 'ما أبغى أعمدة، أبغى جدول', 'a table, not a chart']) assert.ok(wantsTable([t]), t);
for (const t of ['قارن الأسعار', 'ارسم رسم بياني', 'a bar chart', 'stable prices', 'جدول ورسم بياني']) assert.ok(!wantsTable([t]), t);
assert.ok(wantsTable(['جدول', 'أيوه'])); assert.ok(!wantsTable(['جدول', 'لا، خلها أعمدة']));

// ---- through the draw tool and the open tool. A stand-in `open` records what it's asked, so nothing opens here.
if (process.platform === 'darwin') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'callfix-')), log = path.join(dir, 'log'), home = path.join(dir, 'home');
  const app = (name, web) => {
    const at = path.join(home, 'Applications', `${name}.app`, 'Contents'); fs.mkdirSync(at, { recursive: true });
    fs.writeFileSync(path.join(at, 'Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleURLTypes</key><array><dict><key>CFBundleURLSchemes</key><array><string>https</string></array></dict></array>${web ? '<key>NSUserActivityTypes</key><array><string>NSUserActivityTypeBrowsingWeb</string></array>' : ''}</dict></plist>`);
  };
  app('zz lite', true); app('ZZ Other', true); app('ZZ Term', false);
  fs.writeFileSync(path.join(dir, 'open'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\ncase "$*" in *Missing*|*'ZZ Light'*|*'Zaz Lite'*|*Qwxyv*) echo "Unable to find application named Missing" >&2; exit 1;; esac\n`, { mode: 0o755 });
  Object.assign(process.env, { HOME: home, PATH: `${dir}:${process.env.PATH}` });
  let inCall = true, words = [];
  const draws = [], made = createTools({ allowActions: () => true, ask: async () => null, openUrl() {}, onCommitments() {}, showList() {}, fmtWhen: String, commitmentsText: () => '', userName: 'Test', inCall: () => inCall, callWords: () => words,
    ui: (m) => { if (m.e?.type === 'draw') { draws.push(m.e); setImmediate(() => made.ink.started(m.e.id, m.e.seg)); } } });
  const tool = (name) => made.tools.find((t) => t.name === name);
  const opened = async (args) => { await tool('open').execute(args, {}); return fs.readFileSync(log, 'utf8').trim().split('\n').at(-1); };
  const url = 'https://shop.example/a';
  assert.equal(await opened({ target: url }), url, 'none picked: the default browser');
  await opened({ target: 'ZZ Lite' });
  assert.equal(await opened({ target: url }), `-a zz lite ${url}`, 'the browser they had opened');
  assert.equal(await opened({ target: 'shop.example' }), '-a zz lite https://shop.example');
  await opened({ target: 'ZZ Term' }); assert.equal(await opened({ target: url }), `-a zz lite ${url}`, 'another kind of app changes nothing');
  await assert.rejects(tool('open').execute({ target: url, app: 'Missing' }, {})); assert.equal(made.callBrowser(), 'zz lite');
  // A name heard a little wrong: nearly the same opens, less like it is asked about, nothing like it is said.
  made.newCall(); await opened({ target: 'ZZ Light' }); assert.equal(made.callBrowser(), 'zz lite');
  assert.match(await tool('open').execute({ target: url, app: 'ZZ Light' }, {}), /Opened .* in zz lite\..*no "ZZ Light"/);
  const tries = fs.readFileSync(log, 'utf8').split('\n').length;
  await assert.rejects(tool('open').execute({ target: 'Zaz Lite' }, {}), /Nothing was opened.*"zz lite".*Ask Test.*Don't search the web/);
  assert.equal(fs.readFileSync(log, 'utf8').split('\n').length, tries + 1, 'nothing else was tried');
  await assert.rejects(tool('open').execute({ target: 'Qwxyv' }, {}), /There's no app called "Qwxyv"/);
  assert.equal(await opened({ target: 'mailto:a@b.example' }), 'mailto:a@b.example');
  assert.equal(await opened({ target: url, app: 'ZZ Other' }), `-a ZZ Other ${url}`);
  assert.equal(await opened({ target: url }), `-a ZZ Other ${url}`, 'until they pick another');
  made.newCall(); assert.equal(await opened({ target: url }), url, 'a new call starts over');
  await opened({ target: 'ZZ Lite' }); inCall = false;
  assert.equal(await opened({ target: url }), url, 'outside a call: as always'); inCall = true; made.newCall();

  let n = 0;
  const draw = (marks, more = {}) => tool('draw').execute(DrawArgs.parse({ target: 'screen', beats: [{ say: 'Here.', marks }], ...more }), { toolCallId: `d${++n}`, said: () => words.at(-1) ?? '' });
  const erased = () => draws.at(-1).edits.filter((e) => e.do === 'erase').map((e) => e.part);
  made.nextTurn(); await draw([BARS]);
  assert.equal(draws.at(-1).beats[0].marks[0].rows[0][1], 'Not available');
  const said = await draw([TABLE]);
  assert.deepEqual(erased(), ['p1']); assert.match(said, /took the place of.*On screen now: p2 table/);
  await draw([{ kind: 'note', text: 'Free delivery' }]); assert.deepEqual(erased(), [], 'another drawing stays beside it');
  await draw([FULL], { keep: true }); assert.deepEqual(erased(), [], 'both, when they want both');
  await draw([FULL], { keep: true }); assert.deepEqual(erased(), ['p4'], 'but not the same bars twice');
  await draw([], { beats: undefined, edit: [{ do: 'recolor', part: 'p2', tone: 'red' }] }); assert.deepEqual(draws.at(-1).edits.map((e) => e.do), ['recolor']);
  made.nextTurn(); await draw([FULL, TABLE]); assert.deepEqual(erased(), [], 'two in one call are both meant');

  { // Figures still being looked up aren't drawn: they'd be made up.
    const k = draws.length;
    const early = (marks) => tool('draw').execute(DrawArgs.parse({ target: 'screen', beats: [{ say: 'Here.', marks }] }), { toolCallId: 'early', said: () => '', awaiting: () => ['web_fetch'] });
    await assert.rejects(early([TABLE]), /web_fetch is still running/); assert.equal(draws.length, k);
    await early([{ kind: 'note', text: 'Looking' }]); assert.equal(draws.length, k + 1);
  }
  words = ['سوي جدول بالأسعار', 'أيوه']; made.nextTurn(); const count = draws.length;
  await assert.rejects(draw([FULL]), /asked for a table/); assert.equal(draws.length, count, 'the bars never show');
  await draw([TABLE]); words.push('وقارن الأوزان'); made.nextTurn(); await draw([FULL]);
  assert.equal(draws.length, count + 2, 'once drawn, that wish is met');
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('call fixes tests: passed');
process.exit(0);
