import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';

// Nothing on screen: the page stops asking for display frames (each one wakes the display link), and comes back at
// once for a message, a moving cursor or work that still has to finish. Run: npm test
// The page's own core.js and host.js, with a clock the test moves. From KenKaiii/Roamies 0.1.62 (AGPL-3.0).
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const noop = () => {};
const core = new Script(read('../../../jarvis/core.js')), host = new Script(read('../../../jarvis/host.js'));
function desktop(linux = false) {
  let now = 0, seq = 0, checks = 0, updates = 0, callbacks = 0, shown = false;
  const timers = new Map(), calls = [];
  const timer = (f, ms, interval) => { timers.set(++seq, { f, at: now + ms, interval }); return seq; };
  const el = () => ({ style: {}, addEventListener: noop, setAttribute: noop, appendChild: noop, append: noop, getContext: () => ({}) });
  const page = {
    JARVIS_LINUX: linux, __TAURI__: { core: { invoke(cmd, args) { calls.push([cmd, args]); return Promise.resolve(true); } } },
    performance: { now: () => now }, matchMedia: () => ({ matches: false }), navigator: { platform: 'MacIntel' },
    document: { createElement: el, addEventListener: noop, body: el() }, location: { search: '' }, URLSearchParams,
    addEventListener: noop, innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1,
    requestAnimationFrame: f => timer(f, 16), setInterval: (f, ms) => timer(f, ms, ms), setTimeout: timer,
    clearTimeout: id => timers.delete(id), clearInterval: id => timers.delete(id),
  };
  page.window = page;
  core.runInNewContext(page);
  const R = page.Jarvis;
  const creature = { mover: {}, hidden: true, gone: true, update: () => updates++, prepare: () => null,
    agent: { idle: true, setAuto: noop, hide: () => shown = false, get visible() { checks++; return shown; } } };
  R.register({ create: () => creature });
  R.bootDesktop(el());
  host.runInNewContext(page);
  page.__jarvisPtr(12, 45, 0);
  const advance = ms => {
    const end = now + ms;
    for (;;) {
      const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      const [id, job] = next;
      now = job.at; callbacks++;
      if (job.interval) job.at += job.interval; else timers.delete(id);
      job.f(now);
    }
    now = end;
    return { updates, checks, callbacks };
  };
  return { R, page, calls, creature, advance, show: () => { shown = true; creature.gone = creature.hidden = false; } };
}

for (const platform of [false, 'x11', 'wayland']) {
  const { R, advance, show, page, calls, creature } = desktop(platform);
  const settled = advance(500);
  assert.ok(settled.updates > 0);
  assert.equal(advance(4000).updates, settled.updates);
  assert.equal(R.hitBox(), null);
  const esc = () => calls.filter(([c]) => c === 'esc_watch').map(([, a]) => a.on);
  assert.deepEqual(esc(), [false]);
  creature.agent.idle = false;
  assert.ok(advance(500).updates >= settled.updates + 4, 'closing work continues');
  creature.agent.idle = true;
  const idle = advance(500);
  page.__jarvisPtr(83, 97, 5500);
  assert.ok(advance(250).updates > idle.updates);
  assert.equal(R.tiles[0].env.mouse.x, 83);
  const asleep = advance(300);
  show(); R.wake(); R.wake();
  assert.equal(advance(16).updates, asleep.updates + 1, 'one frame on immediate wake');
  advance(120);
  assert.deepEqual(esc(), [false, true]);
  page.__jarvisHost({ kind: 'esc' });
  advance(120);
  assert.deepEqual(esc(), [false, true, false]);
  creature.gone = creature.hidden = true;
  advance(500);
  if (platform) {
    const shapes = () => calls.filter(([c]) => c === 'set_hit_rects').map(([, a]) => [...a.rects]);
    R.inkRects = () => [[21, 37, 42, 50]];
    advance(120);
    assert.deepEqual(shapes().at(-1), [13, 29, 58, 66]);
    const n = shapes().length;
    advance(2100);
    assert.equal(shapes().length, n + 1, 'refreshes unchanged regions');
    R.inkRects = () => [];
    advance(120);
    assert.deepEqual(shapes().at(-1), []);
  }
  const before = advance(500);
  show();
  assert.ok(advance(120).updates > before.updates, 'local appearance without a host message');
}

console.log('idle tests: passed');
