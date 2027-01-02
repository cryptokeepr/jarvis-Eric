import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const noop = () => {}, sounds = [];
const page = { performance, addEventListener: noop, matchMedia: () => ({ matches: false }),
  document: { addEventListener: noop, createElement: () => ({ getContext: noop }) } };
page.window = page;
for (const name of ['core', '10-dither', '12-sidekick']) {
  vm.runInNewContext(fs.readFileSync(new URL(`../../../jarvis/${name}.js`, import.meta.url), 'utf8'), page);
}
let kit;
page.Jarvis.agentPlugin = k => { kit = k; };
page.Jarvis.sfx = { play: n => sounds.push(n) };
const env = { w: 1280, h: 720, mouse: { active: false }, sleepy: 0 };
const pet = page.Jarvis.types.find(t => t.id === 'sidekick').create(env);
for (const sleepy of [0, 1, 0]) {
  env.sleepy = sleepy;
  for (let n = 0; n < 3000; n++) pet.update(1 / 60, env);
}
assert.deepEqual(sounds, [], 'automatic gestures, sleep and waking stay quiet');
kit.startAct('hype');
for (let n = 0; n < 100; n++) pet.update(1 / 60, env);
assert.ok(sounds.includes('hype') && sounds.includes('hop'), 'requested acts still sound');
console.log('idle sound tests: passed');
