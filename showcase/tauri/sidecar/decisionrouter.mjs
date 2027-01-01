// Stage 0: for each request (typed, Classic speech or a Live utterance) it proposes a route and compares it with what
// the assistant then did. The watcher here only watches: nothing waits for it, nothing reads its answer to act, and its
// failures stay here. The one request carried out without the main model is directroute.mjs's, by the rules below alone. Three log lines, never with the user's words or what a tool was given:
//   router_decision  what was proposed, by whom, and how long deciding took
//   router_dropped   an answer that came after its request was cancelled or its words changed; its route isn't kept
//   router_result    the tools that really ran, the time to the first effect, and whether the proposals matched
import { askDecision } from './decisionmodels.mjs';
import { adds, correction, normalize, opened, ordered, simpleOpen } from './requests.mjs';

export const ROUTES = ['CLI_Action', 'Desktop_GUI', 'Browser_Task', 'Web_Search', 'Complex_Reasoning'];
const TIMEOUT_MS = 1500;
const SETTLE_MS = 400; // Live has no "end of speech" event: this long without new words counts as one
const FRONT_MS = 150;

// ---------- local rules (no model, no network) ----------
// Whole words: \b doesn't know Arabic letters. The text has been through normalize (no marks, hamza folded to ا).
const has = (...words) => new RegExp(`(?:^| )(?:${words.join('|')})(?= |$)`);
const BROWSERS = /\b(chrome|safari|edge|firefox|arc|brave|opera|vivaldi|chromium)\b/i;
const RISKY = has('احذف', 'امسح', 'حذف', 'ارسل', 'ارسلي', 'ارسله', 'رد على', 'اشتري', 'اشتر', 'ادفع', 'حول', 'delete', 'remove', 'erase', 'send', 'reply', 'buy', 'purchase', 'pay', 'order', 'transfer');
const SEARCH = has('ابحث', 'ابحثي', 'ابحث لي', 'تبحث', 'بحث', 'دور', 'دورلي', 'تدور', 'search', 'google', 'look up', 'find');
const ON_PAGE = has('يوتيوب', 'اليوتيوب', 'بيوتيوب', 'باليوتيوب', 'youtube', 'هنا', 'الصفحه', 'الصفحة', 'بالصفحة', 'بالصفحه', 'التبويب', 'this page', 'this tab', 'here');
const ON_WEB = has('النت', 'بالنت', 'الويب', 'الانترنت', 'بالانترنت', 'online', 'the web', 'the internet');
const FRESH = has('اخبار', 'سعر', 'اسعار', 'الطقس', 'نتيجه', 'نتيجة', 'news', 'price', 'prices', 'weather', 'score');
const SCREEN = has('اضغط', 'انقر', 'مرر', 'انزل', 'اطلع', 'اكتب', 'اقفل', 'سكر', 'كبر', 'صغر', 'click', 'press', 'scroll', 'type', 'close', 'quit', 'minimize');
const COMMAND = has('نفذ الامر', 'شغل الامر', 'run', 'execute', 'terminal', 'git', 'npm');
const VERBS = has('و?(?:افتح|ابحث|دور|اكتب|اضغط|اقرا|لخص|ارسل|احفظ|قارن|رتب|سو|سوي|حط|انسخ)', 'open', 'search', 'write', 'type', 'click', 'read', 'summarize', 'send', 'save', 'compare', 'copy', 'play');
const OPEN = /^(?:(?:ممكن |لو سمحت |ابغاك |ابيك )?(?:افتح|تفتح|افتحلي)(?: لي)?|(?:please )?(?:open|launch)(?: the| my)?)(?: (.+))?$/;

/** The proposal: { route, action: direct|plan|clarify, tool, confidence, risk }; expect: the app it would open (never logged). */
export function decideByRules(text, { app = '' } = {}) {
  const said = correction(text) || text, t = normalize(said);
  const risk = RISKY.test(t) ? 'high' : 'low';
  const out = (route, action, tool, confidence, more) => ({ route, action, tool, confidence, risk, ...more });
  const open = t.match(OPEN), verbs = t.split(' ').filter((w) => VERBS.test(w)).length;
  if (!t || (open && !open[1])) return out('Complex_Reasoning', 'clarify', null, 0.3);
  const name = simpleOpen(text);
  if (name) return out(name === 'youtube' ? 'Browser_Task' : 'CLI_Action', 'direct', 'open', 0.95, { expect: name });
  if (ordered(said) || adds(said) || verbs > 1) return out('Complex_Reasoning', 'plan', null, 0.85);
  if (SEARCH.test(t)) {
    if (ON_PAGE.test(t)) return out('Browser_Task', 'plan', 'act_in_app', 0.8);
    // A page is open and they didn't say where: that page or a new search is theirs to pick.
    if (BROWSERS.test(app) && !ON_WEB.test(t)) return out('Browser_Task', 'clarify', null, 0.5);
    return out('Web_Search', 'direct', 'web_search', 0.75);
  }
  if (open && open[1].split(' ').length <= 3) return out('CLI_Action', 'direct', 'open', 0.7);
  if (SCREEN.test(t)) return out(BROWSERS.test(app) ? 'Browser_Task' : 'Desktop_GUI', 'plan', 'act_in_app', 0.7);
  if (COMMAND.test(t)) return out('CLI_Action', 'plan', 'run_command', 0.6);
  if (FRESH.test(t)) return out('Web_Search', 'direct', 'web_search', 0.65);
  return out('Complex_Reasoning', 'plan', null, 0.4);
}

// ---------- a decision model (decisionmodels.mjs; none unless picked) ----------
const QUESTIONS = {
  route: {
    type: 'choice', instructions: 'Which kind of work does this request to a desktop voice assistant need? It may be in Arabic or English.',
    criteria: {
      CLI_Action: 'One simple action on the computer: open or close an app, a file or a folder, or run one command',
      Desktop_GUI: 'Clicking, typing or scrolling inside a desktop app that is not a web browser',
      Browser_Task: 'Working in a website or the open browser tab: opening a site, searching in it, clicking or scrolling',
      Web_Search: 'Looking up a fact or news on the web, with no particular site to work in',
      Complex_Reasoning: 'Several steps, writing, analysis, conversation, or anything else',
    },
  },
  action: {
    type: 'choice', instructions: 'How should the assistant start on this request?',
    criteria: { direct: 'One tool call is enough and its target is clear', plan: 'It needs several steps or reasoning', clarify: 'It is incomplete or ambiguous, so ask first' },
  },
  risky: { type: 'noul', instructions: 'Would doing this delete something, send a message, spend money or change security settings?' },
};
/** The picked model gets the words and the front app's name, and nothing else. Errors carry a code safe to log. */
export async function decideByModel(provider, text, { app = '' } = {}, opts = {}) {
  const a = await askDecision(provider, { text: `Request: ${text}${app ? `\nApp in front: ${app}` : ''}`, questions: QUESTIONS }, opts);
  if (!ROUTES.includes(a.route?.choice) || !Object.hasOwn(QUESTIONS.action.criteria, a.action?.choice)) throw Object.assign(new Error('bad_answer'), { code: 'bad_answer' });
  return { route: a.route.choice, action: a.action.choice, tool: null, confidence: a.route.confidence ?? null, risk: a.risky?.noul >= 0.5 ? 'high' : 'low' };
}

// ---------- what really happened ----------
const LOOKS = new Set(['read_window', 'list_windows', 'take_screenshot', 'plan_steps', 'use_skill', 'recall_memory', 'connection_tools']);
// "front" and "current" name no app; a screen tool's result starts with the one it worked in.
const LOCAL = new Set(['open', 'run_command', 'read_file', 'write_file', 'list_files', 'search_files']);
const SCREENS = new Set(['act_in_app', 'read_window', 'take_screenshot']);
const url = (args) => /^https?:\/\//i.test(String(args?.target ?? ''));
function routeOfTool({ name, args, result }) {
  if (name === 'web_search' || name === 'web_fetch') return 'Web_Search';
  if (name === 'browser_tab' || name === 'site_items') return 'Browser_Task';
  if (name === 'open' && (url(args) || opened(args) === 'youtube')) return 'Browser_Task';
  if (LOCAL.has(name)) return 'CLI_Action';
  if (SCREENS.has(name)) return BROWSERS.test(`${args?.target ?? ''} ${String(result ?? '').slice(0, 60)}`) ? 'Browser_Task' : 'Desktop_GUI';
  return 'Complex_Reasoning';
}
/** One route for all the tools a request ran: mixed kinds, or more than one app opened, took a plan. */
export function actualRoute(tools) {
  const ok = tools.filter((t) => t.ok), did = ok.filter((t) => !LOOKS.has(t.name));
  const kinds = new Set((did.length ? did : ok).map(routeOfTool));
  if (kinds.size !== 1 || did.filter((t) => t.name === 'open').length > 1) return 'Complex_Reasoning';
  return [...kinds][0];
}

// The app's name alone out of the live state's front line (tools.mjs frontLine): no title, no address.
const appOf = (front) => String(front ?? '').match(/ is in (.{1,60}?)(?: — "| \(|\. This was)/)?.[1] ?? '';

/**
 * log(kind, data). front(): what's in front, a string or a promise. on(): whether to watch. model(): the decision model
 * to ask as well as the rules (decisionProvider), or null; both are read for each request. A request is any object with
 * { id, controller } (requests.mjs), and it's the identity: two requests never share a proposal.
 */
export function createDecisionRouter({ log = () => {}, front = () => '', on = () => true, model = () => null, fetch, now = Date.now, timeoutMs = TIMEOUT_MS, settleMs = SETTLE_MS } = {}) {
  const watched = new WeakMap();
  let serial = 0;
  const round = (n) => Math.round(n * 100) / 100;
  // Watching must never break or hold up the request it watches.
  const safe = (fn) => (...args) => { try { return fn(...args); } catch { return undefined; } };

  function open(req, source) {
    let o = watched.get(req);
    if (o) return o;
    o = { n: ++serial, req, source, text: '', chars: 0, endAt: null, round: 0, by: new Map(), tools: new Map(), waiting: new Set(), timer: null, ctl: null, ended: false, cancelled: false, written: false };
    watched.set(req, o);
    const { signal } = req.controller;
    if (signal.aborted) drop(o); else signal.addEventListener('abort', safe(() => { if (!o.ended || working(o)) drop(o); }), { once: true }); // over already: nothing was cut off
    return o;
  }
  const ids = (o) => ({ n: o.n, requestId: o.req.id, source: o.source });

  function drop(o) {
    if (o.written) return;
    o.cancelled = true;
    clearTimeout(o.timer);
    o.ctl?.abort();
    write(o);
  }

  function decide(o) {
    clearTimeout(o.timer); o.timer = null;
    o.ctl?.abort(); // the words grew: what's still being decided about the shorter ones is out of date
    const ctl = o.ctl = new AbortController(), mine = ++o.round, text = o.text;
    o.by.clear(); o.waiting.clear();
    const app = withFront();
    propose(o, mine, 'rules', async (ctx) => decideByRules(text, ctx), app);
    const picked = model();
    if (picked) propose(o, mine, picked.id, (ctx) => decideByModel(picked, text, ctx, { fetch, signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(timeoutMs)]) }), app);
  }
  const withFront = () => new Promise((done) => {
    const t = setTimeout(() => done(''), FRONT_MS);
    Promise.resolve().then(front).then((v) => { clearTimeout(t); done(appOf(v)); }, () => { clearTimeout(t); done(''); });
  });

  const propose = (...args) => { consider(...args).catch(() => {}); };
  async function consider(o, mine, by, ask, app) {
    o.waiting.add(by);
    let out = null, error = null, t0 = 0;
    try {
      const ctx = { app: await app };
      t0 = performance.now();
      if (!o.cancelled && mine === o.round) out = await ask(ctx);
    } catch (e) { error = e?.code && typeof e.code === 'string' ? e.code : e?.name === 'TimeoutError' ? 'timeout' : 'failed'; }
    const ms = round(performance.now() - t0);
    if (o.cancelled || mine !== o.round) { log('router_dropped', { ...ids(o), by, why: o.cancelled ? 'cancelled' : 'words_changed' }); return; }
    if (error) log('router_decision', { ...ids(o), by, error, ms });
    else if (out) {
      o.by.set(by, out);
      const { expect, ...shown } = out;
      log('router_decision', { ...ids(o), by, ...shown, ms, afterEndMs: now() - o.endAt });
    }
    o.waiting.delete(by);
    settle(o);
  }

  const working = (o) => [...o.tools.values()].some((t) => t.ok === undefined);
  const settle = (o) => { if (o.ended && !o.waiting.size && !working(o)) write(o); };
  function write(o) {
    if (o.written) return;
    o.written = true;
    const tools = [...o.tools.values()];
    const line = { ...ids(o), chars: o.chars, ...(o.direct ? { path: 'direct' } : {}), tools: tools.map((t) => t.name), failed: tools.filter((t) => t.ok === false).length };
    if (o.cancelled) { log('router_result', { ...line, outcome: 'cancelled' }); return; }
    const actual = actualRoute(tools);
    // The first thing that changed or fetched something and worked. right: the rules knew which app was asked for,
    // so whether it's that one can be told; null: only the tool's own word that it worked.
    const effect = tools.filter((t) => t.ok && !LOOKS.has(t.name)).sort((a, b) => a.endAt - b.endAt)[0];
    const expect = o.by.get('rules')?.expect;
    log('router_result', {
      ...line, outcome: effect ? 'done' : tools.length ? 'no_effect' : 'talk', actual,
      ...(tools.length ? { firstToolMs: tools[0].at - o.endAt } : {}),
      ...(effect ? { firstEffect: effect.name, firstEffectMs: effect.endAt - o.endAt, right: expect ? effect.name === 'open' && [opened(effect.args), opened({ target: effect.args?.app })].includes(expect) : null } : {}),
      match: Object.fromEntries([...o.by].map(([by, d]) => [by, d.route === actual])),
    });
  }

  return {
    /** A whole request. endAt: when they finished it (the key's release, or Return). */
    start: safe((req, { text, source, endAt = now() }) => {
      if (!on()) return;
      const o = open(req, source);
      if (o.written) return;
      Object.assign(o, { text, chars: text.length, endAt });
      decide(o);
    }),
    /** Live: this request's words so far. Decided once they pause, or when the model starts a tool. */
    hear: safe((req, text) => {
      if (!on()) return;
      const o = open(req, 'live');
      if (o.written || !text.trim() || text === o.text) return;
      o.text = text; o.chars = text.length;
      if (!o.tools.size) o.endAt = now(); // words that arrive after a tool started were said before it
      clearTimeout(o.timer);
      o.timer = setTimeout(safe(() => decide(o)), settleMs);
      o.timer.unref?.();
    }),
    /** This request was carried out by the direct path (directroute.mjs), for the result line. */
    direct: safe((req) => { const o = watched.get(req); if (o) o.direct = true; }),
    tool: safe((req, id, name, args) => {
      const o = watched.get(req);
      if (!o || o.written) return;
      o.tools.set(id, { name, args, at: now() });
      if (o.timer) decide(o);
    }),
    /** ok: true or false; null when the call was cancelled, which cancels the request's comparison. */
    toolEnd: safe((req, id, ok, result) => {
      const o = watched.get(req), t = o?.tools.get(id);
      if (!t || o.written) return;
      if (ok === null) return drop(o);
      Object.assign(t, { ok, endAt: now(), result });
      settle(o);
    }),
    cancel: safe((req) => { const o = watched.get(req); if (o) drop(o); }),
    /** The request is over; the result is written when its last tool and proposal are in. */
    finish: safe((req) => {
      const o = watched.get(req);
      if (!o || o.written) return;
      o.ended = true;
      if (o.timer) decide(o);
      settle(o);
    }),
  };
}
