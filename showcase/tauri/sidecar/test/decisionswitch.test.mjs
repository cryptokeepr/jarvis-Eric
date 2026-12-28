// What happens when the picked decision model is unsure, slow, down or changed: the request goes on by the local rules
// or the main model, and nothing is ever sent to a model they didn't pick. Real HTTP to fake servers on this computer;
// any other address fails the test. Also checks decision-compare.mjs, which compares the deciders. Run: npm test
import assert from 'node:assert/strict';
import http from 'node:http';
import { decisionProvider } from '../decisionmodels.mjs';
import { createDecisionRouter } from '../decisionrouter.mjs';
import { directRoute } from '../directroute.mjs';
import { requestScope } from '../requests.mjs';
import { askAll, askRules, hybrid, mix, score, scoreDirect } from './decision-compare.mjs';
import { TASKS } from './decision-tasks.mjs';

const until = async (fn, ms = 4000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 3)); } };
const serve = async (handle) => {
  const got = [];
  const server = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { got.push({ body: JSON.parse(b), auth: req.headers.authorization }); handle(res, got.length); }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { got, url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
};
const reply = (res, route = 'CLI_Action', confidence = 0.9, action = 'direct') => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ answers: { route: { choice: route, confidence }, action: { choice: action }, risky: { noul: 0.1 } } })); };

// Every address asked, the picked one and any other.
const hosts = [];
const watchedFetch = (url, init) => { hosts.push(new URL(url).host); assert.equal(new URL(url).hostname, '127.0.0.1', `words went to ${url}`); return fetch(url, init); };
const setup = (saved, o = {}) => {
  const lines = [], keys = [];
  const router = createDecisionRouter({ log: (kind, d) => lines.push({ kind, ...d }), model: () => decisionProvider(saved.now, { key: async (id) => { keys.push(id); return saved.keys?.[id] ?? null; } }), fetch: watchedFetch, timeoutMs: 150, ...o });
  let n = 0;
  const run = async (text) => { const req = requestScope(++n); router.start(req, { text, source: 'text' }); router.finish(req); await until(() => lines.some((l) => l.kind === 'router_result' && l.requestId === req.id)); return lines.filter((l) => l.requestId === req.id && l.kind === 'router_decision'); };
  return { router, lines, keys, run };
};
const laya = (url) => ({ provider: 'laya', laya: { endpoint: url } });
const beat = setInterval(() => {}, 1000); // AbortSignal.timeout alone doesn't keep Node running

// ---------- unsure, slow, down: the rules' answer still comes, and no other model is asked ----------
for (const [what, handle, error] of [
  ['slow', () => {}, 'timeout'],
  ['its problem', (res) => { res.statusCode = 503; res.end(); }, 'http_503'],
  ['at its limit', (res) => { res.statusCode = 429; res.end(); }, 'http_429'],
  ['drops the call', (res) => res.destroy(), 'failed'],
  ['not JSON', (res) => res.end('<html>'), 'failed'],
  ['sends us elsewhere', (res) => { res.statusCode = 307; res.setHeader('Location', 'https://example.com/v1/systemone'); res.end(); }, 'failed'],
]) {
  const s = await serve(handle), keys = { gemini: 'g', jev: 'j' };
  const { run, keys: read } = setup({ now: laya(s.url), keys });
  hosts.length = 0;
  const [a, b] = await run('افتح الحاسبة');
  assert.deepEqual([a.by, a.action, a.tool, b.by, b.error], ['rules', 'direct', 'open', 'laya', error], what);
  assert.deepEqual(hosts, [new URL(s.url).host], `${what}: asked once, and nobody else`);
  assert.deepEqual(read, ['laya'], `${what}: the keys of the others aren't even read`);
  assert.equal(s.got[0].auth, undefined);
  await s.close();
}
{ // Stopped altogether, then back: the next request finds it, with no switch to anything in between.
  let s = await serve((res) => reply(res));
  const saved = { now: laya(s.url), keys: { gemini: 'g', jev: 'j' } }, { run } = setup(saved);
  assert.equal((await run('open Calculator')).find((d) => d.by === 'laya').route, 'CLI_Action');
  await s.close();
  assert.equal((await run('open Calculator')).find((d) => d.by === 'laya').error, 'failed');
  s = await serve((res) => reply(res)); saved.now = laya(s.url);
  assert.equal((await run('open Calculator')).find((d) => d.by === 'laya').error, undefined);
  await s.close();
}
{ // No key for the picked cloud model: nothing is sent, though another model's key is there.
  const { run, keys } = setup({ now: { provider: 'jev' }, keys: { gemini: 'g' } });
  hosts.length = 0;
  assert.equal((await run('open Calculator')).find((d) => d.by === 'jev').error, 'no_key');
  assert.deepEqual([hosts, keys], [[], ['jev']]);
}

// ---------- only they switch: from the next request, and "Local rules" or off sends nothing ----------
{
  let held;
  const a = await serve((res) => { held = res; }), b = await serve((res) => reply(res));
  const saved = { now: laya(a.url) }, on = { now: true }, { router, lines, run } = setup(saved, { timeoutMs: 2000, on: () => on.now });
  const first = requestScope('first'); router.start(first, { text: 'open Calculator', source: 'text' });
  await until(() => held);
  saved.now = laya(b.url);
  await run('open Calendar');
  reply(held, 'Web_Search'); router.finish(first);
  await until(() => lines.some((l) => l.kind === 'router_result' && l.requestId === 'first'));
  assert.equal(lines.find((l) => l.requestId === 'first' && l.by === 'laya').route, 'Web_Search', 'the request under way keeps the model it began with');
  assert.deepEqual([a.got.length, b.got.length], [1, 1]);
  for (const none of [{ provider: 'rules', laya: saved.now.laya }, null]) { saved.now = none; assert.deepEqual((await run('open Safari')).map((d) => d.by), ['rules']); }
  saved.now = laya(b.url); on.now = false;
  router.start(requestScope('off'), { text: 'open Safari', source: 'text' });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual([a.got.length, b.got.length], [1, 1]);
  await a.close(); await b.close();
}

// ---------- the fixed requests: what acts without the main model never depends on a decision model ----------
assert.equal(new Set(TASKS.map((t) => t.text)).size, TASKS.length);
assert.deepEqual(scoreDirect(), { opened: 6, missed: [], wrong: [] });
for (const t of TASKS.filter((x) => !x.opens)) assert.equal(directRoute(t.text), null, `${t.text}: the main model's`);
const rules = askRules();
assert.equal(score(rules).falseDirect, 0, 'the rules never take several steps, or an unclear request, for one step');
for (const a of rules.filter((x) => x.confidence < 0.9)) assert.equal(directRoute(TASKS[a.id - 1].text), null, 'unsure rules open nothing');

// ---------- the comparison and the hybrid it weighs ----------
{
  const sure = { route: 'CLI_Action', action: 'direct', confidence: 0.95, risk: 'low', expect: 'calculator' }, steps = { route: 'Complex_Reasoning', action: 'plan', confidence: 0.85, risk: 'low' }, lost = { ...steps, confidence: 0.4, risk: 'high' };
  const web = { route: 'Web_Search', action: 'direct', confidence: 0.9, risk: 'low' };
  assert.deepEqual([hybrid(sure, web).by, hybrid(sure, web).waits], ['rules', false]);
  assert.equal(hybrid(steps, web).action, 'plan', 'a model can\'t turn several steps into one');
  assert.deepEqual([hybrid(lost, web).by, hybrid(lost, web).route, hybrid(lost, web).risk], ['model', 'Web_Search', 'high'], 'nor call a risky request safe');
  for (const bad of [{ ...web, confidence: 0.69 }, { ...web, confidence: null }, { error: 'timeout' }, { error: 'http_503' }, null]) {
    const h = hybrid(lost, bad); assert.deepEqual([h.by, h.route, h.action], ['main model', 'Complex_Reasoning', 'plan']);
  }
  const s = await serve((res, n) => (n === 2 ? (res.statusCode = 500, res.end()) : n === 3 ? undefined : reply(res)));
  const run = await askAll(decisionProvider(laya(s.url)), { tasks: TASKS.slice(0, 4), timeoutMs: 150, fetch: watchedFetch });
  assert.deepEqual(run.answers.map((a) => a.error), [undefined, 'http_500', 'timeout', undefined], 'failures are counted, not hidden');
  assert.deepEqual([score(run.answers).asked, score(run.answers).failed, score(run.answers).both], [4, 2, 2]);
  assert.equal(mix(rules, run.answers).length, 4);
  await s.close();
  const none = await askAll(decisionProvider({ provider: 'jev' }), { fetch: watchedFetch });
  assert.deepEqual([none.stopped, none.answers.length], ['no_key', 1]);
}
clearInterval(beat);
console.log('decisionswitch: ok');
