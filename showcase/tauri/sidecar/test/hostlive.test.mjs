// The overlay in a Live call (showcase/jarvis/host.js): the call's listening bubble shows what they say, and an
// Allow that's open stays open while they talk (in Classic, starting to talk closes it as a no). Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const noop = () => {};
const calls = [];
const el = () => new Proxy({ style: {}, setAttribute: noop, addEventListener: noop, focus: noop, blur: noop }, { get: (t, k) => (k in t ? t[k] : noop) });
const bubbles = [], ticks = [], said = [];
const bubble = (kind, opts) => { const h = { kind, opts, text: '', closed: false, busy: false, set(t) { h.text = t; return h; }, processing() { h.busy = true; return h; }, close() { h.closed = true; }, end() { h.closed = true; }, append() {}, focus() {}, get open() { return !h.closed; } }; bubbles.push(h); return h; };
const agent = { visible: true, pos: { x: 0, y: 0, r: 10 }, hide: noop, setAuto: noop, show: () => false, act: noop, working: noop, hush: noop, typing: () => false,
  listen: (o) => bubble('listen', o), prompt: (o) => bubble('prompt', o), say: (t, o) => { said.push(t); return bubble('say', o); }, think: () => bubble('think') };
const window = {
  __TAURI__: { core: { invoke: (cmd, args) => { calls.push([cmd, args]); return Promise.resolve(true); } } },
  Jarvis: { ptr: () => false, tiles: [{ creature: { agent } }] },
};
const ctx = {
  window, Jarvis: window.Jarvis, navigator: { platform: 'MacIntel' }, performance, Math, JSON, Promise, Set, Map, Array, Object, String, Number, RegExp, Date,
  document: { createElement: el, addEventListener: noop, body: el(), hidden: false },
  addEventListener: noop, setTimeout: noop, clearTimeout: noop, clearInterval: noop, setInterval: (fn) => { ticks.push(fn); return 0; },
  matchMedia: () => ({ matches: false, addEventListener: noop }), requestAnimationFrame: noop, innerWidth: 1512, innerHeight: 982,
};
vm.runInNewContext(fs.readFileSync(new URL('../../../jarvis/host.js', import.meta.url), 'utf8'), ctx);
const host = window.__jarvisHost;
const answers = () => calls.filter(([c, a]) => c === 'sidecar_send' && a.msg.type === 'answer');

host({ kind: 'live', state: 'connecting', hint: 'Live · Connecting…' });
assert.equal(bubbles.at(-1).opts.placeholder, 'Live · Connecting…');
host({ kind: 'live', state: 'listening', hint: 'Live · Listening… tap ⌃+⌥ to hang up' });
const listening = bubbles.at(-1);
assert.equal(listening.opts.placeholder, 'Live · Listening… tap ⌃+⌥ to hang up', 'the bubble says it is Live');
host({ kind: 'live', heard: 'What time is it?' });
assert.equal(listening.text, 'What time is it?');
host({ kind: 'live', state: 'thinking' });
assert.equal(listening.busy, true);
host({ kind: 'live', turn: true });
assert.equal(listening.closed, true, 'her reply takes the bubble');

// An Allow opens; they keep talking in the call: it stays open, nothing is answered for them.
host({ kind: 'ask', id: 'a1', placeholder: 'Run this command?', choices: ['Allow', "Don't allow"] });
const allow = bubbles.at(-1);
host({ kind: 'live', heard: 'yes go ahead' });
host({ kind: 'live', state: 'listening' });
assert.equal(allow.closed, false);
assert.deepEqual(answers(), []);
// Classic's listening state still closes it as a no (unchanged).
host({ kind: 'voice', type: 'state', state: 'listening' });
assert.equal(allow.closed, true);
assert.equal(answers()[0][1].msg.text, null);

host({ kind: 'live', state: 'closed' });
assert.ok(bubbles.filter((b) => b.kind === 'listen').every((b) => b.closed), 'hanging up closes the bubble');
// Esc in a Live call hangs it up (the same hang-up as a tap of the chord), and Esc is held for the whole call even
// with Jarvis off screen; after the call it is let go. Outside a call, Esc is unchanged.
{
  const sent = () => calls.filter(([c]) => c === 'sidecar_send').map(([, a]) => JSON.parse(JSON.stringify(a.msg))); // out of the vm's realm
  const tick = () => { for (const f of ticks) f(); };
  const escHeld = () => calls.filter(([c]) => c === 'esc_watch').at(-1)?.[1].on;
  host({ kind: 'voice', type: 'state', state: 'idle', cancelled: true }); // the Classic take above ends
  agent.visible = false;
  tick();
  assert.equal(escHeld(), false, 'nothing on screen: Esc is let go');
  host({ kind: 'live', state: 'connecting', hint: 'Live · Connecting…' });
  tick();
  assert.equal(escHeld(), true, 'held while the call is being made');
  host({ kind: 'esc' });
  assert.deepEqual(sent().at(-1), { type: 'live_hangup', via: 'esc' }, 'Esc while connecting drops the call');
  host({ kind: 'live', state: 'closed' });
  host({ kind: 'live', state: 'connecting', hint: 'Live · Connecting…' });
  host({ kind: 'live', state: 'listening', hint: 'Live · Listening…' });
  host({ kind: 'live', turn: true });
  host({ kind: 'agent', e: { type: 'start' } }); // she is answering
  tick();
  assert.equal(escHeld(), true, 'held while the call is open');
  host({ kind: 'esc' });
  assert.deepEqual(sent().at(-1), { type: 'live_hangup', via: 'esc' }, 'Esc while she speaks hangs up, not only stops her');
  host({ kind: 'agent', e: { type: 'done' } });
  host({ kind: 'live', state: 'closed' });
  tick();
  assert.equal(escHeld(), false, 'after hanging up other apps get Esc back');
  // No call: Esc mid-answer stops the answer, as before.
  agent.visible = true;
  host({ kind: 'agent', e: { type: 'start' } });
  host({ kind: 'esc' });
  assert.deepEqual(sent().at(-1), { type: 'menu', id: 'stop', via: 'esc' });
  assert.ok(!sent().slice(-1).some((m) => m.type === 'live_hangup'));
}
// An Allow keeps the one bubble until it's answered. Here a new bubble closes the one before it, as on the real overlay:
// Jarvis's words took it over, no answer was ever sent, and the tool behind it waited for good.
{
  const one = (make) => (...a) => { bubbles.at(-1)?.close(); return make(...a); };
  for (const k of ['listen', 'prompt', 'say', 'think']) agent[k] = one(agent[k]);
  const e = (type, more) => host({ kind: 'agent', e: { type, ...more } }), n = () => answers().length;
  const question = (id) => { host({ kind: 'ask', id, placeholder: 'x', choices: ['Allow', "Don't allow"] }); return bubbles.at(-1); };
  host({ kind: 'live', state: 'connecting', hint: 'c' }); host({ kind: 'live', state: 'listening', hint: 'l' }); host({ kind: 'live', turn: true });
  e('start'); const q = question('b1'), before = n();
  e('text', { text: 'I need your OK.' }); e('thinking', { text: 'hm' }); e('done'); e('start'); e('text', { text: 'Still waiting.' }); e('error', { message: 'x' });
  host({ kind: 'live', heard: 'okay' }); host({ kind: 'live', state: 'thinking' });
  assert.equal(q.closed, false, 'still there to press'); assert.equal(n(), before, 'and not answered for them');
  q.opts.onChoose(0);
  assert.equal(answers().at(-1)[1].msg.text, 'yes'); assert.equal(q.closed, true);
  e('start'); e('text', { text: 'Thanks.' }); assert.equal(bubbles.at(-1).kind, 'say', 'then her words show again'); e('done');
  // The shortcut to type while a key's field is up: the field stays, and nothing is answered for it.
  host({ kind: 'ask', id: 'k1', prompt: 'Paste the key', placeholder: 'key', mask: true });
  const key = bubbles.at(-1), k0 = n();
  host({ kind: 'ask', id: 'bar1', placeholder: 'Ask me anything…', bar: true });
  assert.equal(key.closed, false, 'the key field stays');
  assert.deepEqual(answers().slice(k0).map(([, x]) => [x.msg.id, x.msg.text]), [['bar1', null]], 'only the chat field is let go');
  e('text', { text: 'Paste it there.' }); assert.equal(key.closed, false);
  host({ kind: 'cancel_ask', id: 'k1' }); assert.equal(key.closed, true);
  // The call ends: the question goes with it.
  const gone = question('b2'); host({ kind: 'cancel_ask', id: 'b2' }); assert.equal(gone.closed, true);
  host({ kind: 'live', state: 'closed' });
  // Classic: what it wrote meanwhile isn't lost, and an earlier request's words aren't shown.
  e('start'); const c = question('b3');
  e('text', { text: 'Old.' }); e('start'); e('text', { text: 'All ' }); e('text', { text: 'done.' }); e('done');
  assert.equal(c.closed, false);
  c.opts.onChoose(1);
  assert.equal(answers().at(-1)[1].msg.text, null); assert.equal(bubbles.at(-1).kind, 'say'); assert.equal(said.at(-1), 'All done.');
}
console.log('host live tests: passed');
