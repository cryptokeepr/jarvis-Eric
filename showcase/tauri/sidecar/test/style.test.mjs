// The two looks (Pixel and New): one switch in General, kept in settings, and the panel's newer settings beside it, sent
// through the real sidekick.mjs (a temp HOME, no network, no keys) the way the panel sends them. Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const read = (p) => fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');

// ---- style.js: Pixel unless told otherwise, kept for the next window, and heard once per change.
{
  const load = (search = '', saved = null) => {
    const store = new Map(saved ? [['jarvis-style', saved]] : []), root = { dataset: {} }, window = {};
    vm.runInNewContext(read('jarvis/style.js'), { window, location: { search }, URLSearchParams, document: { documentElement: root }, localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) } });
    return { style: window.JarvisStyle, root, store };
  };
  const a = load();
  assert.equal(a.style.now, 'pixel'); assert.equal(a.root.dataset.style, 'pixel');
  const heard = []; a.style.onchange((v) => heard.push(v));
  a.style.set('new'); a.style.set('new'); a.style.set('nonsense');
  assert.deepEqual(heard, ['new']); assert.equal(a.root.dataset.style, 'new'); assert.equal(a.store.get('jarvis-style'), 'new');
  assert.equal(load('', 'new').style.now, 'new'); assert.equal(load('', 'junk').style.now, 'pixel');
}
// Every window loads it before anything that draws.
for (const f of ['panel/index.html', 'onboarding/index.html', 'desktop.html']) {
  const html = read(f), at = html.indexOf('style.js');
  assert.ok(at > 0 && at < html.search(/src="[^"]*(?:core|glass)\.js"/), `${f}: style.js comes first`);
}

// ---- the sidecar
const SIDEKICK = fileURLToPath(new URL('../sidekick.mjs', import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-style-')), data = path.join(home, 'data');
function start() {
  const env = { ...process.env, HOME: home, USERPROFILE: home, JARVIS_DATA_DIR: data };
  for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_HANDS$|^JARVIS_AGENT$/.test(k)) delete env[k];
  const child = spawn(process.execPath, [SIDEKICK], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = []; let buf = '', err = '';
  child.stderr.on('data', (d) => { err += d; });
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { try { out.push(JSON.parse(buf.slice(0, i))); } catch {} buf = buf.slice(i + 1); } });
  const until = async (pred, what, from = 0) => {
    for (let n = 0; n < 300; n++) { const m = out.slice(from).find(pred); if (m) return m; await new Promise((r) => setTimeout(r, 50)); }
    assert.fail(`${what}\n${err.slice(-1500)}`);
  };
  const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
  return {
    out, send, until,
    // A panel button, and the state the panel gets back once it holds.
    async act(id, pred) { const from = out.length; send({ type: 'menu', id }); return (await until((m) => m.type === 'panel' && m.msg.kind === 'state' && pred(m.msg.state), id, from)).msg.state; },
    async stop() { child.stdin.end(); child.kill(); await new Promise((r) => (child.exitCode != null ? r() : child.once('exit', r))); },
  };
}
const uis = (s) => s.out.filter((m) => m.type === 'ui').map((m) => m.msg);
const file = path.join(data, 'Jarvis', 'Data', 'settings.json');
try {
  // Settings from before: a look that was removed stays JARVIS, and the style is Pixel.
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const day = Date.now();
  fs.writeFileSync(file, JSON.stringify({ look: 'classic', onboarded: true, mcpTrust: {} }));
  fs.writeFileSync(path.join(path.dirname(file), 'usage.jsonl'), `${JSON.stringify({ t: day, in: 100, cacheRead: 40, cacheWrite: 10, out: 5 })}\n`);
  let s = start();
  s.send({ type: 'ui_ready' }); s.send({ type: 'panel_open' });
  const first = (await s.until((m) => m.type === 'panel' && m.msg.kind === 'state', 'the panel state')).msg.state;
  assert.equal(first.style, 'pixel'); assert.equal(first.look, 'jarvis');
  assert.ok(first.looks.some(([id, name]) => id === 'roamie' && name === 'Roamie'));
  assert.equal(first.volume, 100); assert.equal(first.keepReplies, false); assert.equal(first.recentActivity, true); assert.equal(first.trustAll, false);
  assert.equal(first.usage.requests, 1, "today's use survives a restart"); assert.equal(first.usage.tokens, 115);
  assert.equal(first.usageHistory.length, 14); assert.equal(first.usageTotals.week.requests, 1); assert.equal(first.usageTotals.month.tokens, 115);
  await s.until((m) => m.type === 'ui' && m.msg.kind === 'volume', 'the overlay is told at its start');
  for (const kind of ['style', 'keep_replies', 'volume', 'look']) assert.ok(uis(s).some((m) => m.kind === kind), `${kind} goes to the overlay`);
  assert.deepEqual(uis(s).find((m) => m.kind === 'style'), { kind: 'style', style: 'pixel' });

  const now = await s.act('style_new', (x) => x.style === 'new');
  assert.equal(now.look, 'jarvis', 'the character stays');
  assert.deepEqual(Object.keys(now).sort(), Object.keys(first).sort(), 'both looks get the very same settings');
  assert.deepEqual(uis(s).filter((m) => m.kind === 'style').at(-1), { kind: 'style', style: 'new' });
  await s.act('look:roamie', (x) => x.look === 'roamie' && x.name === 'Roamie');
  await s.act('volume:35', (x) => x.volume === 35);
  assert.deepEqual(uis(s).filter((m) => m.kind === 'volume').at(-1), { kind: 'volume', v: 0.35 });
  await s.act('keepreplies', (x) => x.keepReplies);
  await s.act('recentactivity', (x) => !x.recentActivity);
  await s.act('mcp:trustall', (x) => x.trustAll);
  await s.act('fishlong:s2.1-pro', (x) => x.fishLongModel === 's2.1-pro');
  await s.act('fishlongafter:800', (x) => x.fishLongAfter === 800);
  await s.act('fishlongapp', (x) => x.fishLongApp);
  // Nothing signed in: a question typed on Home is turned down where it was typed, and the Model page opens.
  const from = s.out.length;
  s.send({ type: 'panel_ask', id: 7, text: 'hi' });
  const asked = (await s.until((m) => m.type === 'panel' && m.msg.kind === 'asked', 'the answer to panel_ask', from)).msg;
  assert.equal(asked.id, 7); assert.ok(asked.error);
  // The reminders card's "more" opens that tab, once.
  const at = s.out.length;
  s.send({ type: 'list_all' });
  const opened = (await s.until((m) => m.type === 'panel' && m.msg.kind === 'state' && m.msg.state.mtab, 'the Memory page', at)).msg.state;
  assert.deepEqual([opened.tab, opened.mtab], ['memory', 'commits']);
  s.send({ type: 'feedback', good: true }); s.send({ type: 'feedback', good: false }); // nothing to rate: nothing breaks
  s.send({ type: 'quiz_done', part: 'p1', picks: [0], retried: 2 });
  await s.stop();

  s = start(); // kept
  s.send({ type: 'panel_open' });
  const again = (await s.until((m) => m.type === 'panel' && m.msg.kind === 'state', 'the state after a restart')).msg.state;
  assert.deepEqual([again.style, again.look, again.volume, again.keepReplies, again.recentActivity, again.trustAll, again.fishLongModel, again.fishLongAfter], ['new', 'roamie', 35, true, false, true, 's2.1-pro', 800]);
  await s.stop();
} finally { fs.rmSync(home, { recursive: true, force: true }); }
console.log('style tests: passed');
