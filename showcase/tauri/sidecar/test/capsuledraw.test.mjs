// Drawings with the capsule on (#246): the overlay's host.js and ink.js, run together as in desktop.html. With the
// Jarvis appearance a drawing takes the Sidekick as its pen; with the capsule it draws itself, so the Sidekick never
// shows beside the capsule. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const noop = () => {};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// A stand-in for anything the page touches that this test doesn't care about (canvases, styles, fonts).
const any = () => new Proxy(function () {}, {
  get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : k in t ? t[k] : (t[k] = any())),
  apply: () => any(), construct: () => any(),
});
// Frames something waits for while it animates (ink.js frame()); the overlay's own redraws don't count.
let frames = 0;
const requestAnimationFrame = (f) => { if (f.name !== 'render') frames++; return setTimeout(() => f(performance.now()), 16); };

// The Sidekick, as agent.js behaves: taking the pen brings it on screen (ensureShown), hiding it lets the pen go.
const seen = { take: 0, release: 0, act: 0, trace: 0, shownWithCapsule: 0 };
const agent = {
  visible: false, pos: { x: 0, y: 0 },
  show() { agent.visible = true; if (notch.enabled) seen.shownWithCapsule++; return true; },
  hide() { agent.visible = false; agent.pen.held = false; },
  act() { seen.act++; agent.show(); },
  typing: () => false, working: noop, setAuto: noop, hand: { end: noop, begin: noop },
  pen: {
    held: false, tip: [0, 0], speed: 1,
    async take() { seen.take++; agent.show(); agent.pen.held = true; },
    async release() { if (!agent.pen.held) return; seen.release++; agent.pen.held = false; },
    async trace(pts, dur, onP) { seen.trace++; onP(1); },
    move: async () => {}, rest: async () => {}, tap: async () => {}, wait: async () => {}, park: noop, set: noop,
  },
};
const notch = { enabled: false, active: false, yields: [], yieldTo(s) { notch.yields.push(s); }, close: noop, hello: noop };
const sent = [];
const window = {
  __TAURI__: { core: { invoke: (cmd, args) => { if (cmd === 'sidecar_send') sent.push(args.msg); return Promise.resolve(true); } } },
  Jarvis: { tiles: [{ creature: { agent } }], notch, ptr: () => false },
};
const ctx = {
  window, Jarvis: window.Jarvis, document: any(), navigator: { platform: 'Linux x86_64' }, performance, console,
  Math, JSON, Promise, Set, Map, WeakMap, Array, Object, String, Number, RegExp, Date, Symbol, Error,
  addEventListener: noop, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: noop, requestAnimationFrame,
  matchMedia: () => ({ matches: false, addEventListener: noop }), innerWidth: 1512, innerHeight: 982, devicePixelRatio: 2, Path2D: any(), Image: any(),
};
vm.createContext(ctx);
for (const f of ['glass.js', 'ink.js', 'host.js']) vm.runInContext(fs.readFileSync(new URL(`../../../jarvis/${f}`, import.meta.url), 'utf8'), ctx, { filename: f });
const R = window.Jarvis;
assert.ok(R.ink, 'ink.js loaded');

// An underline under something on screen (pointing at it) and a little cheer: both used the Sidekick.
const drawing = (id) => ({ type: 'draw', id, seg: 0, last: true, beats: [{ n: 0, caption: 'This one.', marks: [
  { kind: 'underline', part: `${id}.u`, at: { rect: [200, 300, 240, 22] } },
  { kind: 'emote', name: 'hype' },
] }] });
const play = async (id) => { window.__jarvisHost({ kind: 'agent', e: drawing(id) }); await wait(0); await R.ink.whenIdle(); };
const clear = async () => { R.ink.clear({ all: true }); await wait(600); assert.equal(R.ink.loose, false, 'cleared'); };

// The Jarvis appearance: the drawing takes the Sidekick as its pen, and gives it back at the end.
await play('d1');
assert.equal(seen.take, 1, 'without the capsule the Sidekick is the pen');
assert.equal(seen.trace, 1, 'and its tip draws the line');
assert.equal(seen.act, 1, 'and it cheers');
assert.equal(seen.release, 1, 'it lets go once the drawing is done');
assert.equal(agent.visible, true);
await clear();

// Regression (#246): with the capsule on, a drawing or a pointing mark brought the Sidekick out beside the capsule.
window.__jarvisHost({ kind: 'notch', on: true });
assert.equal(agent.visible, false, 'turning the capsule on sends the Jarvis away (#165)');
frames = 0;
await play('d2');
assert.deepEqual(notch.yields, ['Showing you'], 'the capsule says what is happening');
assert.equal(seen.shownWithCapsule, 0, 'the Sidekick never shows beside the capsule');
assert.equal(agent.visible, false);
assert.equal(seen.take, 1, 'the drawing does not take the Sidekick as its pen');
assert.equal(seen.act, 1, 'nor does its cheer bring the Sidekick out');
assert.equal(seen.trace, 1, 'no pen tip draws the line');
assert.ok(R.ink.loose, 'the underline is still drawn');
assert.ok(frames >= 3, `and it draws itself over several frames, not all at once (${frames})`);
assert.ok(sent.some((m) => m.type === 'draw_done' && m.id === 'd2'), 'the sidecar hears the drawing finished');
await clear();

// The capsule switched on while a drawing that took the pen is still going: the pen is still given back at the end.
window.__jarvisHost({ kind: 'notch', on: false });
agent.visible = true;
window.__jarvisHost({ kind: 'agent', e: drawing('d3') });
for (let i = 0; i < 100 && !agent.pen.held; i++) await wait(10);
assert.equal(agent.pen.held, true, 'the Jarvis appearance takes the pen');
notch.enabled = true; // as the setting does mid-reply, when the Jarvis is left where it is until the reply ends
await R.ink.whenIdle();
assert.equal(agent.pen.held, false, 'and lets it go even though the capsule came on meanwhile');
assert.equal(seen.release, 2);

// The hand comes out for app actions, then leaves the capsule alone, even mid-turn.
agent.hand.begin = () => agent.show();
agent.hand.end = async () => {};
for (const enabled of [true, false]) {
  notch.enabled = enabled;
  const hands = (msg) => window.__jarvisHost({ kind: 'hands', ...msg });
  hands({ on: true }); hands({ borrow: true });
  assert.equal(agent.visible, true);
  hands({ on: false });
  await wait(0);
  assert.equal(agent.visible, !enabled, 'only the cursor appearance stays out');
}
// No voice chunks: the mark still paints, and the acknowledgment follows a successful frame.
notch.enabled = true;
const silent = drawing('silent');
silent.beats[0].voiced = true;
silent.beats[0].marks.length = 1;
R.voiceOut = { playing: () => false };
const ack = id => sent.find(m => m.type === 'draw_started' && m.id === id);
window.__jarvisHost({ kind: 'agent', e: silent });
await wait(0);
assert.equal(ack('silent'), undefined, 'queued is not yet painted');
for (let i = 0; i < 100 && !ack('silent'); i++) await wait(20);
assert.equal(ack('silent')?.ok, true, 'no eight-second voice gate');
await R.ink.whenIdle();
const missed = drawing('missed');
missed.beats[0].marks[0].at.rect = [9000, 9000, 10, 10];
const errors = [];
ctx.console = { ...console, error: (...args) => errors.push(args), warn: noop };
window.__jarvisHost({ kind: 'agent', e: missed });
await wait(0);
await R.ink.whenIdle();
assert.equal(ack('missed')?.ok, false, 'no false success on a skipped mark');
assert.match(String(errors[0]), /No visible mark/);
const hiddenTarget = drawing('hiddenTarget');
hiddenTarget.beats[0].wait = 'click';
hiddenTarget.beats[0].marks[1] = { kind: 'target', part: 'absent', at: { rect: [9000, 9000, 10, 10] } };
window.__jarvisHost({ kind: 'agent', e: hiddenTarget });
await wait(0);
await R.ink.whenIdle();
assert.equal(ack('hiddenTarget')?.ok, false, 'another visible mark cannot stand in for the click target');

let playing = false, played = 0;
R.voiceOut = { playing: () => playing, speaking: () => true, played: () => played };
const late = drawing('late');
late.beats[0].voiced = true;
late.beats[0].marks.length = 1;
window.__jarvisHost({ kind: 'agent', e: { ...late, last: false } });
const next = drawing('late');
next.beats[0].voiced = true;
next.beats[0].marks = [{ ...next.beats[0].marks[0], part: 'second' }];
window.__jarvisHost({ kind: 'agent', e: { ...next, seg: 1 } });
const segments = () => sent.filter(m => m.type === 'draw_started' && m.id === 'late').map(m => m.seg);
await wait(2100);
assert.deepEqual(segments(), [0], 'only the first mark runs ahead of late speech');
playing = true;
await wait(800);
assert.deepEqual(segments(), [0], 'wait for actual audio progress');
played = 2;
await R.ink.whenIdle();
assert.deepEqual(segments(), [0, 1]);
console.log('capsule drawing tests: passed');
