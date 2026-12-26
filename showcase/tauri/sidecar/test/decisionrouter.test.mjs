// Stage 0, observing (decisionrouter.mjs, decisionmodels.mjs): what it proposes, what it logs beside what really ran,
// and that it never touches the request it watches. No network: the models are a fake fetch. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { askDecision, createDecisionStatus, decisionProvider, decisionWhy, layaUrl } from '../decisionmodels.mjs';
import { actualRoute, createDecisionRouter, decideByRules } from '../decisionrouter.mjs';
import { createLiveBrain } from '../livebrain.mjs';
import { classicRequests, requestScope } from '../requests.mjs';
import { frontLine } from '../tools.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 2000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await sleep(3); } };
const setup = (o = {}) => {
  const lines = [];
  const router = createDecisionRouter({ log: (kind, data) => lines.push({ kind, ...data }), settleMs: 30, ...o });
  return { router, lines, of: (kind) => lines.filter((l) => l.kind === kind) };
};
const CHROME = frontLine({ app: 'Google Chrome', title: 'Secret plan — "x"', url: 'https://private.example/a' });
const answers = (route, action = 'direct') => ({ ok: true, json: async () => ({ answers: { route: { choice: route, confidence: 0.9 }, action: { choice: action }, risky: { noul: 0.1 } } }) });
const jev = () => decisionProvider({ provider: 'jev' }, { key: async () => 'k' });

// ---------- the rules, in both languages ----------
for (const [text, app, route, action, tool] of [
  ['افتح الآلة الحاسبة', '', 'CLI_Action', 'direct', 'open'],
  ['ممكن تفتح لي التقويم لو سمحت', '', 'CLI_Action', 'direct', 'open'],
  ['Open the calculator', '', 'CLI_Action', 'direct', 'open'],
  ['افتح فوتوشوب', '', 'CLI_Action', 'direct', 'open'],
  ['لا، بدل كذا افتح الحاسبة', '', 'CLI_Action', 'direct', 'open'],
  ['افتح يوتيوب', '', 'Browser_Task', 'direct', 'open'],
  ['ابحث في يوتيوب عن مرسيدس', '', 'Browser_Task', 'plan', 'act_in_app'],
  ['ابحث عن مرسيدس', 'Google Chrome', 'Browser_Task', 'clarify', null],
  ['ابحث عن مرسيدس', 'Notes', 'Web_Search', 'direct', 'web_search'],
  ['ابحث في النت عن مرسيدس', 'Google Chrome', 'Web_Search', 'direct', 'web_search'],
  ['انزل تحت', 'Google Chrome', 'Browser_Task', 'plan', 'act_in_app'],
  ['scroll down', 'Notes', 'Desktop_GUI', 'plan', 'act_in_app'],
  ['افتح الحاسبة ثم افتح التقويم', '', 'Complex_Reasoning', 'plan', null],
  ['ابحث عن أسعار الفنادق وقارن بينها واكتب لي ملخص', '', 'Complex_Reasoning', 'plan', null],
  ['وش رأيك في الفكرة', '', 'Complex_Reasoning', 'plan', null],
  ['افتح', '', 'Complex_Reasoning', 'clarify', null],
  ['', '', 'Complex_Reasoning', 'clarify', null],
]) {
  const d = decideByRules(text, { app });
  assert.deepEqual([d.route, d.action, d.tool], [route, action, tool], `${text} | ${app}`);
}
assert.equal(decideByRules('احذف الملف').risk, 'high');
assert.equal(decideByRules('send the email to Sam').risk, 'high');
assert.equal(decideByRules('افتح الحاسبة').risk, 'low');

// ---------- what really ran ----------
const ok = (name, args, result) => ({ name, args, result, ok: true });
assert.equal(actualRoute([ok('open', { target: 'Calculator' })]), 'CLI_Action');
assert.equal(actualRoute([ok('open', { target: 'Calculator' }), ok('open', { target: 'Calendar' })]), 'Complex_Reasoning');
assert.equal(actualRoute([ok('open', { target: 'https://a.com' })]), 'Browser_Task');
assert.equal(actualRoute([ok('read_window', { target: 'front' }), ok('act_in_app', { target: 'current' }, 'In Google Chrome: Search = "x"')]), 'Browser_Task');
assert.equal(actualRoute([ok('act_in_app', { target: 'Notes' }, 'In Notes: typed')]), 'Desktop_GUI');
assert.equal(actualRoute([{ name: 'act_in_app', ok: false }, ok('web_search', {})]), 'Web_Search');
assert.equal(actualRoute([]), 'Complex_Reasoning');

{ // A typed request: the proposal, then the result with its times, and none of the user's words in either.
  let t = 1000;
  const { router, lines, of } = setup({ now: () => t, front: () => CHROME });
  const req = requestScope(1);
  assert.equal(router.start(req, { text: 'افتح الآلة الحاسبة', source: 'voice', endAt: 600 }), undefined, 'gives the caller nothing to wait for or act on');
  await until(() => of('router_decision').length);
  t = 3000; router.tool(req, 'a', 'open', { target: 'Calculator' });
  t = 3400; router.toolEnd(req, 'a', true, 'Opened Calculator');
  assert.equal(of('router_result').length, 0, 'the result waits for the request to end');
  router.finish(req); router.finish(req);
  const [d] = of('router_decision'), [r] = of('router_result');
  assert.deepEqual([d.by, d.route, d.action, d.tool, d.source, d.afterEndMs], ['rules', 'CLI_Action', 'direct', 'open', 'voice', 400]);
  assert.ok(d.ms >= 0 && d.ms < 50);
  assert.deepEqual([r.outcome, r.actual, r.firstToolMs, r.firstEffectMs, r.right, r.match], ['done', 'CLI_Action', 2400, 2800, true, { rules: true }]);
  assert.equal(of('router_result').length, 1);
  assert.doesNotMatch(JSON.stringify(lines), /الحاسبة|calculator|Secret|private|Chrome/i);
}
{ // The wrong app opened is an effect, but not the right one. Failed tools and looking aren't effects.
  const { router, of } = setup();
  const a = requestScope(1), b = requestScope(2);
  router.start(a, { text: 'open Calculator', source: 'text' });
  router.tool(a, 1, 'open', { target: 'Notes' }); router.toolEnd(a, 1, true); router.finish(a);
  router.start(b, { text: 'open Calculator', source: 'text' });
  router.tool(b, 1, 'read_window', {}); router.toolEnd(b, 1, true); router.tool(b, 2, 'open', { target: 'Calculator' }); router.toolEnd(b, 2, false); router.finish(b);
  await until(() => of('router_result').length === 2);
  assert.equal(of('router_result').find((r) => r.requestId === 1).right, false);
  const r = of('router_result').find((x) => x.requestId === 2);
  assert.deepEqual([r.outcome, r.failed, r.firstEffectMs], ['no_effect', 1, undefined]);
}

{ // Cancelled while the model decides: its late answer is dropped without its route, even from a fetch that ignores the abort.
  let answer;
  const { router, lines, of } = setup({ model: jev, fetch: () => new Promise((r) => { answer = r; }) });
  const q = classicRequests(), req = q.accept('ابحث في النت عن مرسيدس', true);
  router.start(req, { text: req.text, source: 'text' });
  await until(() => answer);
  const next = q.accept('لا، بدل كذا افتح الحاسبة', true);
  router.start(next, { text: 'افتح الحاسبة', source: 'text' });
  const late = answer; answer = null;
  late(answers('Web_Search'));
  await until(() => of('router_dropped').length && answer);
  answer(answers('CLI_Action'));
  router.finish(req);
  router.tool(req, 9, 'open', { target: 'Calendar' }); router.toolEnd(req, 9, true);
  router.tool(next, 1, 'open', { target: 'Calculator' }); router.toolEnd(next, 1, true); router.finish(next);
  await until(() => of('router_result').length === 2);
  assert.deepEqual(of('router_dropped').map((l) => [l.requestId, l.by, l.why, l.route]), [[1, 'jev', 'cancelled', undefined]]);
  assert.ok(!lines.some((l) => l.requestId === 1 && l.kind === 'router_decision' && l.by === 'jev'));
  const [old, now] = of('router_result');
  assert.deepEqual([old.requestId, old.outcome, old.match], [1, 'cancelled', undefined]);
  assert.deepEqual([now.requestId, now.right, now.match], [2, true, { rules: true, jev: true }]);
}
{ // Cancelled before it even began, or before the front app is known: nothing proposed.
  let front;
  const { router, of } = setup({ front: () => new Promise((r) => { front = r; }) });
  const gone = requestScope(1), soon = requestScope(2);
  gone.controller.abort();
  router.start(gone, { text: 'open Calculator', source: 'text' });
  router.start(soon, { text: 'open Calculator', source: 'text' });
  await until(() => front);
  soon.controller.abort(); front('');
  await until(() => of('router_dropped').length);
  await sleep(5);
  assert.equal(of('router_decision').length, 0);
  assert.deepEqual(of('router_result').map((r) => r.outcome), ['cancelled', 'cancelled']);
}

{ // A model that's down, slow, unpaid or answering nonsense costs the request nothing; the rules still count.
  for (const [fetch, code] of [
    [async () => ({ ok: false, status: 429 }), 'http_429'], [async () => { throw new TypeError('secret words'); }, 'failed'],
    [async () => answers('rm -rf'), 'bad_answer'], [async () => answers('CLI_Action', 'constructor'), 'bad_answer'], [async () => ({ ok: true, json: async () => null }), 'bad_answer'],
    [(_, { signal }) => new Promise((_r, no) => signal.addEventListener('abort', () => no(signal.reason))), 'timeout'],
  ]) {
    const { router, of } = setup({ model: jev, fetch, timeoutMs: 20 });
    const keep = setTimeout(() => {}, 1000); // AbortSignal.timeout alone doesn't keep Node running
    const req = requestScope(1);
    router.start(req, { text: 'open Calculator', source: 'text' }); router.finish(req);
    await until(() => of('router_result').length);
    clearTimeout(keep);
    assert.equal(of('router_decision').find((d) => d.by === 'jev').error, code);
    assert.deepEqual(Object.keys(of('router_result')[0].match), ['rules']);
    assert.equal(req.controller.signal.aborted, false);
  }
  const { router } = setup({ log: () => { throw new Error('disk full'); }, front: () => { throw new Error('no helper'); } });
  const req = requestScope(1);
  for (const f of [() => router.start(req, { text: 'x', source: 'text' }), () => router.tool(req, 1, 'open', {}), () => router.toolEnd(req, 1, true), () => router.finish(req), () => router.finish({})]) assert.doesNotThrow(f);
  await sleep(10); // and no unhandled rejection
}
{ // Switched off: it watches nothing.
  const { router, lines } = setup({ on: () => false });
  const req = requestScope(1);
  router.start(req, { text: 'open Calculator', source: 'text' }); router.hear(req, 'x'); router.finish(req);
  await sleep(5);
  assert.deepEqual(lines, []);
}

// ---------- the models ----------
{
  const seen = [];
  const fetch = async (url, init) => { seen.push({ url, ...init, body: JSON.parse(init.body) }); return answers('CLI_Action'); };
  const ask = (saved, key = 'k') => askDecision(decisionProvider(saved, { key: async (id) => key && `${key}-${id}` }), { text: 'hi', questions: { q: 1 } }, { fetch });
  await ask({ provider: 'gemini-decision-2' });
  await ask({ provider: 'jev' });
  await ask({ provider: 'laya', laya: { endpoint: 'http://192.168.1.20:8000', model: 'multilingual' } }, null);
  assert.deepEqual(seen.map((s) => [s.url, s.body, s.headers['x-goog-api-key'], s.headers.Authorization, s.redirect]), [
    ['https://generativelanguage.googleapis.com/v1beta/decisions', { model: 'gemini-decision-2', input: 'hi', questions: { q: 1 } }, 'k-gemini', undefined, 'error'],
    ['https://api.typesafe.ai/v1/systemone', { model: 'jev-1.16.0', state: 'hi', questions: { q: 1 } }, undefined, 'Bearer k-jev', 'error'],
    ['http://192.168.1.20:8000/v1/systemone', { model: 'multilingual', state: 'hi', questions: { q: 1 } }, undefined, undefined, 'error'],
  ]);
  await assert.rejects(ask({ provider: 'jev' }, null), { code: 'no_key' });
  await assert.rejects(ask({ provider: 'laya', laya: { endpoint: 'http://example.com' } }), { code: 'bad_address' });
  assert.equal(seen.length, 3, 'nothing is sent without a key or to a bad address');
  for (const none of [null, {}, { provider: 'rules' }, { enabled: false, provider: 'jev' }]) assert.equal(decisionProvider(none), null);
  assert.equal(layaUrl(), 'http://127.0.0.1:8000/v1/systemone');
  assert.equal(layaUrl('http://home-server.local:8000/'), 'http://home-server.local:8000/v1/systemone');
  assert.equal(layaUrl('https://laya.example.com/x'), 'https://laya.example.com/x');
  for (const bad of ['http://10.evil.com', 'http://192.168.1.5.evil.com', 'http://user:pw@127.0.0.1', 'file:///x', 'nope']) assert.equal(layaUrl(bad), null, bad);
}

// ---------- a Live call ----------
const live = async (tools, o = {}) => {
  const s = setup(o), sent = [], out = [];
  let on;
  const brain = createLiveBrain({ emit: (e) => out.push(e), key: 'k', tools, system: () => '', ...(o.noRouter ? {} : { router: s.router }), connect: async (p) => { on = p.callbacks.onmessage; return { sendRealtimeInput() {}, sendToolResponse: (m) => sent.push(m), close() {} }; } });
  await brain.start();
  return { ...s, brain, sent, out, says: (text) => on({ serverContent: { inputTranscription: { text } } }), ends: () => on({ serverContent: { turnComplete: true } }),
    calls: (id, name, args) => on({ toolCall: { functionCalls: [{ id, name, args }] } }) };
};
const z = { parse: (x) => x };
{ // Fragments become one proposal; the result is written at their next turn, or when the call ends.
  const ran = [];
  const c = await live([{ name: 'open', description: '', parameters: z, execute: async (a) => { ran.push(a.target); return `Opened ${a.target}`; } }]);
  c.says('افتح '); c.says('الآلة '); c.says('الحاسبة');
  await until(() => c.of('router_decision').length);
  c.calls('1', 'open', { target: 'Calculator' });
  await until(() => c.sent.length);
  c.ends();
  c.says('شكرا');
  await until(() => c.of('router_result').length);
  const [d] = c.of('router_decision'), [r] = c.of('router_result');
  assert.deepEqual([d.source, d.route, d.tool], ['live', 'CLI_Action', 'open']);
  assert.deepEqual([r.outcome, r.right, r.match, r.requestId], ['done', true, { rules: true }, d.requestId]);
  c.ends(); c.brain.stop();
  await until(() => c.of('router_result').length === 2);
  assert.equal(c.of('router_result')[1].outcome, 'talk', 'a finished request is not called cancelled when the call ends');
  assert.deepEqual(ran, ['Calculator']);
}
{ // Corrected mid-turn: the old request's comparison is cancelled, the new one is its own.
  const c = await live([{ name: 'open', description: '', parameters: z, execute: (a, ctx) => (a.target === 'Calendar' ? new Promise((_, no) => ctx.signal.addEventListener('abort', () => no(new Error('x')))) : `Opened ${a.target}`) }]);
  c.says('افتح التقويم');
  c.calls('1', 'open', { target: 'Calendar' });
  await sleep(5);
  c.says(' لا، بدل كذا افتح الحاسبة');
  c.calls('2', 'open', { target: 'Calculator' });
  await until(() => c.sent.length);
  c.ends(); c.brain.stop();
  await until(() => c.of('router_result').length === 2);
  assert.deepEqual(c.of('router_result').map((r) => [r.outcome, r.right]), [['cancelled', undefined], ['done', true]]);
}
{ // The same call with and without the router: the same tools, answers and events.
  const play = async (noRouter) => {
    const c = await live([{ name: 'open', description: '', parameters: z, execute: async (a) => `Opened ${a.target}` }], { noRouter, model: jev, fetch: async () => answers('Web_Search', 'clarify') });
    c.says('افتح التقويم'); c.calls('1', 'open', { target: 'Calendar' }); await until(() => c.sent.length === 1); c.ends();
    c.says('افتح الحاسبة'); c.calls('2', 'open', { target: 'Calculator' }); await until(() => c.sent.length === 2); c.ends(); c.brain.stop();
    return JSON.stringify([c.sent, c.out]);
  };
  assert.equal(await play(false), await play(true));
}

// ---------- whether the picked model is ready ----------
{
  let saved = { provider: 'jev' }, key = null, reply = async () => answers('CLI_Action'), changes = 0;
  const st = createDecisionStatus({ provider: () => decisionProvider(saved, { key: async () => key }), changed: () => changes++, fetch: (...a) => reply(...a), timeoutMs: 20 });
  assert.equal(st.state().state, 'unknown');
  await st.check();
  assert.deepEqual(st.state(), { state: 'bad', text: 'Add your Jev key below.' });
  key = 'k'; await st.check();
  assert.equal(st.state().state, 'ready');
  st.saw('jev', 'http_429');
  assert.match(st.state().text, /usage limit/, 'a real request says how it is too');
  st.saw('laya'); assert.equal(st.state().state, 'bad', "another model's answer changes nothing");
  st.saw('jev'); assert.equal(st.state().state, 'ready');
  assert.ok(changes >= 4);
  // An answer about the model that was picked before never lands on the new one.
  let late; reply = () => new Promise((r) => { late = r; });
  const old = st.check(); await until(() => late);
  assert.equal(st.state().state, 'checking');
  saved = { provider: 'laya', laya: { endpoint: 'http://127.0.0.1:9' } };
  reply = async () => { throw new TypeError('fetch failed'); };
  await st.check(); late(answers('CLI_Action')); await old;
  assert.match(st.state().text, /Can't reach the Laya server/);
  saved = { provider: 'laya', laya: { endpoint: 'http://example.com' } };
  assert.equal(st.state().state, 'unknown', 'a new address starts over');
  await st.check(); assert.match(st.state().text, /address/);
  saved = null; assert.equal(await st.check(), null); assert.equal(st.state(), null);
  for (const code of ['http_401', 'http_404', 'http_500', 'timeout', 'bad_answer', 'key_store', 'failed']) assert.ok(decisionWhy('laya', code).length < 100);
}

{ // The wiring: nothing in sidekick waits for or reads the watcher; only the direct path acts, by the rules alone.
  const src = fs.readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
  const uses = src.split('\n').filter((l) => /\bstage0\./.test(l));
  assert.equal(uses.length, 6);
  for (const l of uses) assert.doesNotMatch(l, /await stage0|= stage0\.|return stage0|\(stage0\./, l);
  assert.equal(src.match(/directRoute\(/g).length, 1);
  assert.match(src, /stage0On\(\) && await openDirectly\(text, req\)/, 'and only while the router is on');
  assert.doesNotMatch(fs.readFileSync(new URL('../directroute.mjs', import.meta.url), 'utf8'), /askDecision|decideByModel/);
}
console.log('decisionrouter: ok');
