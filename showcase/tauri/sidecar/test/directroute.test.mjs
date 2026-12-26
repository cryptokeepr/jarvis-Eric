// Stage 0's direct path (directroute.mjs): which words open an app without the main model, looking whether it came up,
// and, on a Mac, the real sidecar end to end: typed requests with a fake `open` and `lsappinfo` first on PATH, and a
// main model that is a local fake server. Nothing real opens. Run: npm test
import assert from 'node:assert/strict';
import { cameToFront, DIRECT_APPS, directReply, directRoute } from '../directroute.mjs';
import { decideByRules } from '../decisionrouter.mjs';
import { simpleOpen } from '../requests.mjs';

for (const [text, target] of [
  ['افتح الآلة الحاسبة', 'Calculator'], ['ممكن تفتح لي التقويم لو سمحت', 'Calendar'], ['Open the calculator', 'Calculator'],
  ['please open Safari', 'Safari'], ['افتح كروم', 'Google Chrome'], ['افتح تطبيق ايدج', 'Microsoft Edge'],
  ['لا، بدل كذا افتح الحاسبة', 'Calculator'], ['no, instead open Calendar', 'Calendar'],
  // Looser words around it, as after cutting in.
  ['طيب الحين افتح لي التقويم', 'Calendar'], ['خلاص ابغاك تفتح التقويم الحين', 'Calendar'], ['يا جارفيس افتح التقويم', 'Calendar'],
  ['Hey Jarvis, can you open the calendar now', 'Calendar'],
]) assert.equal(directRoute(text)?.target, target, text);

for (const text of [
  // More than one thing.
  'افتح التقويم ثم افتح الحاسبة', 'افتح التقويم وبعدين الحاسبة', 'افتح الحاسبة والتقويم', 'افتح الحاسبة وشوف كم خمسة في ثلاثة', 'افتح الحاسبة واحسب 5 في 3',
  'open Calendar then open Calculator', 'open Safari and search for the weather', 'open calculator and calendar', 'also open Calculator', 'كمان افتح الحاسبة',
  'لا، بدل كذا افتح التقويم ثم الحاسبة',
  // Not a request to open it.
  'لا تفتح الحاسبة', 'لا ابغاك تفتح الحاسبة', 'ما ابغى افتح الحاسبة', "don't open Calculator", 'no wait open calculator please', 'خلاص لا تفتح التقويم', 'كيف افتح الحاسبة', 'how do I open Calendar',
  // About what's in it, a site, something unknown, or unfinished.
  'وريني التقويم', 'show me the calendar', 'وش عندي في التقويم', 'افتح يوتيوب', 'open https://example.com', 'افتح فوتوشوب', 'افتح ملف التقويم', 'افتح', 'open the', 'الحاسبة', '',
]) assert.equal(directRoute(text), null, text);
for (const name of ['constructor', '__proto__', 'toString']) assert.equal(directRoute(`open ${name}`), null);
assert.equal(simpleOpen('افتح يوتيوب'), 'youtube');
assert.deepEqual([decideByRules('طيب الحين افتح لي التقويم').action, decideByRules('افتح التقويم ثم الحاسبة').action], ['direct', 'plan']);

{ // Seen only when that app is the one in front; cancelling stops the looking.
  const app = DIRECT_APPS.calculator, front = (list) => async () => (list.length > 1 ? list.shift() : list[0]);
  assert.equal(await cameToFront(app, { front: front(['com.apple.finder', '', app.bundle]), everyMs: 1 }), true);
  assert.equal(await cameToFront(app, { front: front(['com.apple.finder']), everyMs: 1, waitMs: 20 }), false);
  const ctl = new AbortController();
  const p = cameToFront(app, { front: front(['x']), everyMs: 5, signal: ctl.signal });
  setTimeout(() => ctl.abort(new Error('cut')), 12);
  await assert.rejects(p, /cut/);
  await assert.rejects(cameToFront(app, { front: front([app.bundle]), signal: ctl.signal }), /cut/, 'cancelled before it looked');
}
assert.match(directReply(DIRECT_APPS.calculator, 'افتح الحاسبة', true), /الحاسبة/);
assert.equal(directReply(DIRECT_APPS.calculator, 'open calculator', true), 'Calculator is open.');
assert.match(directReply(DIRECT_APPS.calculator, 'open calculator', false), /haven't seen/);
// A language picked in settings wins over the one they asked in.
assert.match(directReply(DIRECT_APPS.calculator, 'open calculator', true, 'ar-SA'), /الحاسبة/);
assert.equal(directReply(DIRECT_APPS.calculator, 'افتح الحاسبة', true, 'en-US'), 'Calculator is open.');

if (process.platform === 'darwin') await (await import('./directroute-e2e.mjs')).default();
console.log('directroute: ok');
process.exit(0);
