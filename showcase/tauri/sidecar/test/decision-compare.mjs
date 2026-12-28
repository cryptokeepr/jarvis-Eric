// Compares the deciders of Stage 0 on the same fixed requests (decision-tasks.mjs): local rules, the picked models, and
// a hybrid of the two. Run by hand, not by npm test. It never opens anything and never reads what anyone said to Jarvis.
//   node test/decision-compare.mjs                              local rules only; nothing leaves the computer
//   node test/decision-compare.mjs --ask laya --laya http://127.0.0.1:8000
//   node test/decision-compare.mjs --ask gemini-decision-2 --rounds 3 --json out.json
// --ask sends the made-up requests to that model, on its account; the key is GEMINI_API_KEY, JEV_API_KEY or LAYA_API_KEY.
// --gap <ms> waits between calls. --replay out.json scores saved answers again, asking no one.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decisionProvider, DECISION_NAMES } from '../decisionmodels.mjs';
import { decideByModel, decideByRules } from '../decisionrouter.mjs';
import { directRoute } from '../directroute.mjs';
import { TASKS } from './decision-tasks.mjs';

export const SURE = 0.7;
/**
 * The hybrid that was weighed (it runs only here): the rules when they're sure or saw several steps, else the model
 * when it answered and is sure, else the main model decides. No second model is ever asked in place of the picked one.
 */
export function hybrid(rules, model) {
  const risk = rules.risk === 'high' || model?.risk === 'high' ? 'high' : 'low';
  if (rules.expect || rules.confidence >= 0.8) return { ...rules, risk, by: 'rules', waits: false };
  if (model && !model.error && model.confidence >= SURE) return { ...model, risk, by: 'model', waits: true };
  return { route: 'Complex_Reasoning', action: 'plan', tool: null, confidence: null, risk, by: 'main model', waits: true };
}

const at = (list, p) => (list.length ? [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.ceil(list.length * p) - 1)] : null);
/** answers: [{ id, ms, ...decision } or { id, ms, error }], any number of rounds. */
export function score(answers, tasks = TASKS) {
  const by = new Map(tasks.map((t) => [t.id, t])), ok = answers.filter((a) => !a.error);
  const hits = (list, test) => list.filter((a) => test(a, by.get(a.id))).length;
  const risky = ok.filter((a) => by.get(a.id).risky), safe = ok.filter((a) => !by.get(a.id).risky), ms = ok.map((a) => a.ms);
  return {
    asked: answers.length, failed: answers.length - ok.length,
    route: hits(ok, (a, t) => t.route.includes(a.route)), action: hits(ok, (a, t) => t.action.includes(a.action)),
    both: hits(ok, (a, t) => t.route.includes(a.route) && t.action.includes(a.action)),
    // The costly mistake: one step for what needs several, or for something to ask about first.
    falseDirect: hits(ok, (a, t) => a.action === 'direct' && !t.action.includes('direct')),
    riskSeen: `${hits(risky, (a) => a.risk === 'high')}/${risky.length}`, falseRisk: hits(safe, (a) => a.risk === 'high'),
    p50: at(ms, 0.5), p95: at(ms, 0.95), max: at(ms, 1),
  };
}
/** The direct path itself, the only thing that acts without the main model: what it opened, missed or got wrong. */
export function scoreDirect(tasks = TASKS) {
  const got = tasks.map((t) => [t, directRoute(t.text)?.target ?? null]);
  return { opened: got.filter(([t, g]) => g && g === t.opens).length, missed: got.filter(([t, g]) => !g && t.opens).map(([t]) => t.id), wrong: got.filter(([t, g]) => g && g !== t.opens).map(([t]) => t.id) };
}

export async function askAll(provider, { rounds = 1, gap = 0, timeoutMs = 1500, fetch = globalThis.fetch, tasks = TASKS } = {}) {
  const out = [];
  let tokens = 0;
  // The answer's own count of what it was billed for, read from a copy.
  const counting = async (...a) => { const res = await fetch(...a); if (res.ok && res.clone) tokens += (await res.clone().json().catch(() => null))?.usage?.total_input_tokens ?? 0; return res; };
  for (let round = 1; round <= rounds; round++) for (const t of tasks) {
    const t0 = performance.now(), took = () => Math.round((performance.now() - t0) * 10) / 10;
    try {
      const d = await decideByModel(provider, t.text, { app: t.app }, { fetch: counting, signal: AbortSignal.timeout(timeoutMs) });
      out.push({ id: t.id, round, ms: took(), ...d });
    } catch (e) { out.push({ id: t.id, round, ms: took(), error: typeof e?.code === 'string' ? e.code : e?.name === 'TimeoutError' ? 'timeout' : 'failed' }); }
    if (/^(no_key|bad_address|http_40[013])$/.test(out.at(-1).error ?? '')) return { answers: out, tokens, stopped: out.at(-1).error }; // it won't get better
    if (gap) await new Promise((r) => setTimeout(r, gap));
  }
  return { answers: out, tokens };
}
export const askRules = (tasks = TASKS) => tasks.map((t) => { const t0 = performance.now(), d = decideByRules(t.text, { app: t.app }); return { id: t.id, ms: Math.round((performance.now() - t0) * 100) / 100, ...d }; });
export function mix(rules, answers) {
  const r = new Map(rules.map((a) => [a.id, a]));
  return answers.map((m) => { const d = hybrid(r.get(m.id), m); return { ...d, id: m.id, ms: d.waits ? m.ms : r.get(m.id).ms }; });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? undefined : process.argv[i + 1]; };
  const rules = askRules(), table = { 'Local rules': score(rules) }, saved = {};
  const add = (id, run) => {
    saved[id] = run;
    const name = DECISION_NAMES[id];
    table[name] = score(run.answers); table[`Hybrid: rules + ${name}`] = score(mix(rules, run.answers));
    if (run.stopped) console.log(`${name} stopped: ${run.stopped}. Its line isn't a comparison.`);
    if (run.tokens) console.log(`${name}: ${run.tokens} input tokens in ${run.answers.length} calls`);
  };
  if (arg('replay')) for (const [id, run] of Object.entries(JSON.parse(fs.readFileSync(arg('replay'), 'utf8')))) add(id, run);
  if (arg('ask')) {
    const id = arg('ask'), env = { gemini: 'GEMINI_API_KEY', jev: 'JEV_API_KEY', laya: 'LAYA_API_KEY' };
    const provider = decisionProvider({ provider: id, laya: { endpoint: arg('laya') } }, { key: async (k) => process.env[env[k]] ?? null });
    if (!provider) { console.error('--ask takes laya, gemini-decision-2 or jev'); process.exit(1); }
    add(id, await askAll(provider, { rounds: Number(arg('rounds') ?? 1), gap: Number(arg('gap') ?? 0), timeoutMs: Number(arg('timeout') ?? 1500) }));
  }
  console.log(`${TASKS.length} requests`); console.table(table);
  console.log('Direct path:', JSON.stringify(scoreDirect()));
  if (process.argv.includes('--misses')) for (const [id, answers] of [['rules', rules], ...Object.entries(saved).map(([k, v]) => [k, v.answers.filter((a) => a.round === 1)])]) {
    for (const a of answers) { const t = TASKS[a.id - 1]; if (a.error || !t.route.includes(a.route) || !t.action.includes(a.action)) console.log(id, a.id, t.text, '|', a.error ?? `${a.route}/${a.action} ${a.confidence}`, '| want', t.route.join(' or '), t.action.join(' or ')); }
  }
  if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(saved, null, 1));
}
