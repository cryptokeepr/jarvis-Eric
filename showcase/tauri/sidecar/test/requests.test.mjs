// No GUI: test the Classic/text dispatch boundary including provider retries.
import assert from 'node:assert/strict';
import { classicContext, classicRequests, correction, directOpen, executeStep, requestScope } from '../requests.mjs';
import { guardTools } from '../loopguard.mjs';
import { createTools, oneYesNoAtATime, run } from '../tools.mjs';

assert.equal(correction('افتح التقويم ثم افتح الآلة الحاسبة'), null);
assert.equal(correction('لا تفتح التقويم'), null);
assert.equal(correction('No, instead open Calculator'), 'open calculator');
assert.equal(correction('لا، افتح التقويم'), 'افتح التقويم');
assert.equal(correction('لا خلاص افتح الحاسبة'), 'افتح الحاسبة');
assert.equal(correction('افتح كروم لا لا لا افتح سفاري'), 'افتح سفاري');

for (const text of ['لا بدل بالآلة الحاسبة', 'لا بدّل بالآلة الحاسبة', 'لا بدل افتح لي الحاسبة']) {
  const req = requestScope(1, text);
  const effects = [];
  const dispatch = target => executeStep(req, 'open', { target }, async args => effects.push(args.target));
  await assert.rejects(dispatch('Calendar'), /Superseded/);
  await dispatch('Calculator');
  await assert.rejects(executeStep(req, 'read_window', {}, async () => effects.push('read')), /Superseded/);
  assert.deepEqual(effects, ['Calculator']);
}
assert.equal(correction('لا تبدل بالآلة الحاسبة'), null);
assert.equal(correction('لا بدل'), null);
assert.equal(directOpen('أبغاك تفتح لي الآلة الحاسبة'), 'calculator');
assert.equal(directOpen('ثم افتح الحاسبة'), null);
assert.equal(directOpen('افتح الحاسبة وابحث عن BMW'), null);
assert.equal(directOpen('لا تفتح الحاسبة'), null);

for (const interrupt of [false, true]) {
  const queue = classicRequests();
  const active = queue.accept('open Calendar', interrupt);
  const waiting = queue.accept('open YouTube', false);
  const replacement = queue.accept('لا، بدل كذا افتح الآلة الحاسبة', interrupt);
  assert.ok(active.controller.signal.aborted && waiting.controller.signal.aborted);
  assert.equal(queue.accept('لا بدل كذا افتح الآلة الحاسبة', interrupt), null);
  const effects = [];
  const [tool] = guardTools([{ name: 'open', execute: async args => effects.push(args.target) }]);
  const dispatch = (req, args) => classicContext.run(req, () => tool.execute(args, { signal: req.controller.signal }));
  await assert.rejects(dispatch(waiting, { target: 'YouTube' }), /aborted/);
  await assert.rejects(dispatch(active, { target: 'Calendar' }), /aborted/);
  await assert.rejects(dispatch(replacement, { target: 'Calendar' }), /Superseded/);
  await dispatch(replacement, { app: 'Calculator', target: '' });
  await dispatch(replacement, { target: 'Calculator' });
  assert.deepEqual(effects, ['Calculator']);
  queue.cancel();
  await assert.rejects(dispatch(replacement, { target: 'Calculator' }), /aborted/);
}

{
  let calls = 0;
  const req = requestScope(1, 'No, instead open Calculator');
  const dispatch = () => executeStep(req, 'open', { target: 'Calculator' }, async () => { calls++; throw new Error('unknown effect'); });
  await assert.rejects(dispatch(), /unknown effect/);
  await assert.rejects(dispatch(), /unknown effect/);
  assert.equal(calls, 1);
}

{
  const ctl = new AbortController();
  ctl.abort();
  const ask = oneYesNoAtATime(() => assert.fail('cancelled question shown'));
  assert.equal(await ask({ choices: ['yes'] }, ctl.signal), null);
  const { tools } = createTools({ allowActions: () => true, ui: () => assert.fail('no UI'), userName: 'Test' });
  await assert.rejects(tools.find(t => t.name === 'open').execute({ target: 'Calendar' }, { signal: ctl.signal }), /aborted/);
}

// The parent sends a cooperative stop to the same pipe the Swift helper polls.
{
  const ctl = new AbortController();
  const result = await run(process.execPath, ['-e', 'process.stdin.once("data", b => {console.log(b.toString());process.exit(0)});console.error("ready")'],
    { stopAtBoundary: ctl.signal, onLine: () => ctl.abort(), timeout: 5000 });
  assert.equal(result.err, null);
  assert.equal(result.stdout.trim(), 'stop');
}
{
  const queue = classicRequests();
  const first = queue.accept('open Calendar');
  const waiting = queue.accept('another step');
  const calls = [];
  let replacement;
  await queue.run(first, async () => {
    calls.push(classicContext.getStore().id);
    replacement = queue.accept('No, instead open Calculator');
    return { count: 1 };
  });
  await queue.run(waiting, () => assert.fail('stale queued work started'));
  await queue.run(replacement, retry => {
    calls.push(classicContext.getStore().id);
    return retry ? null : { count: 1 };
  });
  assert.deepEqual(calls, [first.id, replacement.id, replacement.id]);
}
// 20:52, typed: the interrupted search was aborted, then the model opened
// Calculator, read Chrome again and searched for BMW under the new request.
for (const how of ['typed', 'spoken']) for (const [text, steps, done, told] of [
  ['افتح الآلة الحاسبة', [['open', 'Calculator'], ['read_window'], ['act_in_app'], ['open', 'https://www.youtube.com'], ['open', 'Calculator']], ['open Calculator'], true],
  ['خلاص أبغى الحاسبة', [['open', 'Calculator'], ['act_in_app']], ['open Calculator'], true],
  ['افتح الحاسبة ثم اكتب خمسة', [['open', 'Calculator'], ['act_in_app']], ['open Calculator', 'act_in_app'], false],
  ['ابحث عن الطقس في يوتيوب', [['act_in_app']], ['act_in_app'], true],
]) {
  const queue = classicRequests();
  const old = queue.accept('افتح يوتيوب في كروم وابحث عن BMW');
  if (how === 'spoken') queue.cancel(); // push-to-talk stops the reply before the words exist
  const next = queue.accept(text, true);
  assert.ok(old.controller.signal.aborted);
  assert.equal(!!next.note, told, text);
  const effects = [];
  for (const [name, target] of steps) {
    await executeStep(next, name, { target }, async () => effects.push([name, target].filter(Boolean).join(' '))).catch(e => assert.match(e.message, /Superseded/));
  }
  assert.deepEqual(effects, done, text);
  queue.finish(next);
  // Nothing was running this time: an ordinary request keeps every step.
  const later = queue.accept('افتح الآلة الحاسبة', true);
  assert.equal(later.openOnly ?? null, null);
  assert.equal(later.note ?? null, null);
}

console.log('request cancellation: ok');
