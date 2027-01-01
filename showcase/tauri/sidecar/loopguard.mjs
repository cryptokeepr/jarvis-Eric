import { classicContext, executeStep } from './requests.mjs';
// Every tool call's outcome, and a stop for loops: Classic, Live and the operator agent run the same tools, so their
// execute is wrapped here once. Each call logs a 'tool_outcome' line (ok or not, whether its result differs from that
// tool's last one, how many identical calls in a row saw nothing change, a short reason): counts only, never what the
// screen showed or what was typed. A screen tool's failure also logs its own words (errorText), with everything quoted
// in them (screen text, what was typed), web addresses, emails and paths taken out. The change signal is the tool's own result (act_in_app's text ends with the window's
// title and controls as they are after the steps; a screenshot's picture), so nothing extra is captured for it.
import { createHash } from 'node:crypto';

// ponytail: identical calls that saw nothing change before the next one is refused. 3 because Eric's Live call
// scrolled a page behind a modal 17 times; a real retry rarely needs more than two. Raise it if real retries get cut off.
export const LOOP_LIMIT = 3;
export const LOOP_MESSAGE = `nothing changed after ${LOOP_LIMIT} tries: stop, take_screenshot, look at what's actually on screen and try a different step (e.g. open the control first), or ask the user.`;

// ponytail: with goals on, the same goal failing twice, or 3 failed act_in_app calls, ends act_in_app for the request.
// Eric's Live call tried one goal (tick Public, then Save) 12 ways in one turn; raise these if real work gets cut off.
export const GOAL_LIMIT = 2;
export const FAIL_LIMIT = 3;
// ponytail: checks that ran nothing (a stale screenshot) that are free per request before they count as failures, so
// take_screenshot then a stale click_at can't alternate forever. Eric's v0.2.9 Live call needed 2 in one turn.
export const RAN_NOTHING_FREE = 3;
export const STUCK_MESSAGE = "these app steps keep failing: stop, take_screenshot once to see what's actually on screen, then either hand it to the operator (send_agent with type operator and a complete brief; in a voice call only if they asked for an agent) or tell the user what's blocking it. No more act_in_app this request.";
// ponytail: with goals on, web searches in one request: SEARCH_ALIKE much the same, SEARCH_MAX in all. A Live call looked
// for one brand's earphones 10 ways in one turn, on a paid line; comparing a few different things took it 5.
export const SEARCH_ALIKE = 4;
export const SEARCH_MAX = 8;
export const SEARCH_MESSAGE = "you've searched enough for this request: no more web_search until they speak again. Tell them now what you found, say plainly what you couldn't find, and ask what they'd like next.";
// Up, down, then up again (or the reverse) in one request, with nothing done in between, is hunting.
export const SCROLL_MESSAGE = "you've already scrolled both ways here: stop scrolling. If what they want is on screen, use it; if not, tell them you can't find it on this page and ask.";
// ponytail: marks on things on screen that couldn't be placed, or pages site_items couldn't read, per request: a Live
// call tried one ring 9 times, scrolling for minutes in between.
export const PLACE_LIMIT = 2;
export const PLACE_MESSAGE = "that failed twice: stop. Don't scroll or try it another way. Tell them in one short sentence that you couldn't do it, and what they could do or point at instead.";
const placing = (name, args) => name === 'site_items' || (name === 'draw' && (args?.beats ?? []).some((b) => (b?.marks ?? []).some((m) => m?.at || m?.tie)));
const wordsOf = (q) => new Set(String(q ?? '').toLowerCase().replace(/\bsite:\S+/g, ' ').match(/[\p{L}\p{N}]+/gu) ?? []);
// Much the same search: at least half of the shorter one's words are in the other, and one's first word (what it's about,
// mostly) too, so "Rolex price SAR" after "Omega price SAR" is a comparison.
const alike = (a, b) => {
  const n = [...a].filter((w) => b.has(w)).length, [x] = a, [y] = b;
  return n > 0 && n * 2 >= Math.min(a.size, b.size) && (b.has(x) || a.has(y));
};
// Which way a plan of only scrolls goes, up or down; null for anything else, and for a jump to the end.
const wayOf = (name, args) => {
  const s = name === 'act_in_app' && Array.isArray(args?.steps) ? args.steps : [];
  const ways = new Set(s.map((x) => (x?.do === 'scroll' && !x.to_end ? x.direction ?? 'down' : null)));
  const [way] = ways;
  return ways.size === 1 && (way === 'up' || way === 'down') ? way : null;
};
// A goal: act_in_app's first click, by its text or id, so rewordings of one attempt count as one. Clicks by screenshot
// pixels (click_at) are one goal, AT, wherever they land.
const AT = 'act_in_app|@pixels';
const goalOf = (name, args) => {
  const s = name === 'act_in_app' && Array.isArray(args?.steps) ? args.steps.find((x) => x?.do === 'click' || x?.do === 'click_text' || x?.do === 'click_at') : null;
  return !s ? null : s.do === 'click_at' ? AT : `${name}|${String(s.text ?? s.id ?? '').trim().toLowerCase()}`;
};

// Select all, or a delete key: a plan that clears what's there.
const wipes = (args) => (Array.isArray(args?.steps) ? args.steps : []).some((x) => x?.do === 'key'
  && /^((cmd|command|meta)\+a|delete|backspace|forward_?delete)$/i.test(String(x.key ?? '').replace(/\s/g, '')));
const sorted = (v) => (Array.isArray(v) ? v.map(sorted)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
/** What makes two calls "the same action": the tool and its arguments, except that scrolls are the same scroll on the
 *  same target whatever the amount. */
export function actionKey(name, args = {}) {
  const steps = args?.steps;
  if (name === 'act_in_app' && Array.isArray(steps) && steps.length && steps.every((s) => s?.do === 'scroll')) {
    return `act_in_app|scroll|${String(args.target ?? 'front').toLowerCase()}|${steps.map((s) => [s.direction ?? 'down', s.text ?? '', s.id ?? '', s.to_end ? 'end' : '', ...(s.pane ? [s.pane, s.page ?? '', s.heading ?? ''] : [])].join(':')).join(',')}`;
  }
  return `${name}|${JSON.stringify(sorted(args ?? {}))}`;
}
// A result's change signal: its text, plus each picture's bytes (a screenshot's text is a fixed caption, so the
// picture is what shows the screen moved).
const signalOf = (raw) => {
  const c = typeof raw === 'string' ? raw : raw?.content ?? '';
  return typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b?.type === 'text' ? b.text : b?.type === 'image' ? `image:${b.data ?? ''}` : '')).join('\n') : '';
};
// Looking is never refused: it is the step the guard itself asks for, and it changes nothing.
const LOOKS = new Set(['take_screenshot']);
// act_in_app without "Now showing:" (the helper sent no controls) says nothing about the screen, so it can't show a loop.
const saysNothing = (name, raw) => name === 'act_in_app' && typeof raw === 'string' && !/\nNow showing: |is already at its|already in view/.test(raw);
const digest = (s) => createHash('sha1').update(String(s)).digest('hex').slice(0, 12);
// Why a call failed, as a short code from the helper's and the tools' error wording: never the message itself, which
// holds screen text and what was asked for. First match wins.
const REASONS = [
  [/^Blocked for safety/, 'blocked'], [/switched off/, 'actions_off'], [/said no/, 'declined'],
  [/^Stopped before (clicking|choosing)/, 'needs_yes'],
  [/Accessibility|Screen Recording permission/, 'permission'],
  [/timed out/i, 'timeout'],
  [/No matching window/i, 'no_window'],
  [/no visible text|no text "/, 'no_visible_text'],
  [/no control with id|id is out of date|No control \d+/, 'stale_id'],
  [/appears \d+ times on screen/, 'ambiguous'],
  [/typed, but the text field still shows|cursor isn't in a text field/, 'not_typed'],
  [/Take a (new )?screenshot( first)?[.,]|Look again first|Call read_window on this window first/, 'needs_look'],
  [/is in front instead of|came to the front|Couldn't bring/, 'wrong_app'],
  [/no text field called|no dropdown called/, 'no_field'],
];
const reasonOf = (msg) => REASONS.find(([re]) => re.test(msg))?.[1] ?? 'error';
// The tools whose error wording is Jarvis's own, with what came off the screen or from the model always in quotes.
// Not run_command or the web tools: their errors carry command output and page text.
const SCREEN_TOOLS = new Set(['act_in_app', 'read_window', 'take_screenshot', 'list_windows', 'browser_tab', 'draw', 'under_mouse']);
/** A failure's words, safe for the log, at most 200 characters. Out: everything from a message's first quote to its
 *  last (quoted text can hold quotes of its own, 5' 11" tall), and all after a quote left open; the user's name before
 *  "said no"; a window target, password lengths and key names; web addresses, domains, emails and paths. */
/** Comes before a window's contents in an error that carries them; nothing from here on is logged. */
export const WINDOW_NOW = ' Here it is now, so use these ids:\n';
export const errorText = (msg) => String(msg).split(WINDOW_NOW)[0]
  .replace(/[“”]/g, '"')
  .replace(/"[\s\S]*"|"[^"]*$/, '"…"')
  .replace(/'[^'\s][^']*?'(?=[\s.,:;)]|$)/g, "'…'")
  .replace(/^[^,.:"]*? said no\b/, '… said no')
  .replace(/(No matching window is open for )[^.]+\./, '$1….')
  .replace(/(the password field shows )[^.]*\./, '$1…')
  .replace(/(unknown (?:key|action) ).*$/, '$1…')
  .replace(/\b[a-z][\w+.-]*:\/\/\S+/gi, '[url]')
  .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
  .replace(/\b[A-Za-z]:\\\S+/g, '[path]')
  .replace(/(^|[\s(])~?\/[^\s,;)]+/g, '$1[path]')
  .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi, '[domain]')
  .replace(/\s+/g, ' ').trim().slice(0, 200);
// Escape (closing a menu or popup that came up) is never what got stuck: a plan of just that, and waits, always runs.
const harmless = (args) => Array.isArray(args?.steps) && args.steps.length > 0 && args.steps.some((x) => x?.do === 'key')
  && args.steps.every((x) => x?.do === 'wait' || (x?.do === 'key' && /^(escape|esc)$/i.test(String(x.key ?? '').trim())));

/** Wraps each tool's execute in place (tools added later aren't wrapped) and returns the same array. request: the
 *  current request's number (a Classic message or a Live turn); the repeat count starts over with each new one.
 *  goals: also stop failing act_in_app by goal and count (GOAL_LIMIT, FAIL_LIMIT), the same web search over and over
 *  (SEARCH_ALIKE, SEARCH_MAX) and scrolling back and forth; off for the operator agent, whose
 *  whole job is one request. */
export function guardTools(tools, { log = () => {}, request = () => 0, goals = false } = {}) {
  let last = null; // the latest call that ran in this request: { key, sig, same, req }
  let fails = { req: null, n: 0, by: new Map(), free: 0 }; // failed act_in_app calls this request, in all and by goal
  let hunt = { req: null, searches: [], target: null, way: null, turns: 0 }; // this request's searches, and its scrolling back and forth
  const lastSig = new Map(); // tool name → its latest result's digest
  for (const t of tools) {
    const run = t.execute;
    if (typeof run !== 'function' || run.guarded) continue;
    t.execute = async function execute(args, ctx) {
      const key = actionKey(t.name, args), id = ctx?.toolCallId, t0 = Date.now(), req = request();
      if (last && last.req !== req) last = null;
      if (last?.key === key && last.same >= LOOP_LIMIT && !LOOKS.has(t.name)) {
        log('tool_outcome', { id, name: t.name, ok: false, reason: 'loop_guard', same: last.same });
        throw new Error(LOOP_MESSAGE);
      }
      if (goals) {
        if (hunt.req !== req) hunt = { req, searches: [], target: null, way: null, turns: 0 };
        if (t.name === 'web_search') {
          const words = wordsOf(args?.query);
          if (hunt.searches.length >= SEARCH_MAX || hunt.searches.filter((w) => alike(w, words)).length >= SEARCH_ALIKE) {
            log('tool_outcome', { id, name: t.name, ok: false, reason: 'loop_guard', searches: hunt.searches.length });
            throw new Error(SEARCH_MESSAGE);
          }
          hunt.searches.push(words);
        }
        const way = wayOf(t.name, args), target = String(args?.target ?? 'front').toLowerCase();
        if (way) {
          if (hunt.target !== target) Object.assign(hunt, { target, way: null, turns: 0 });
          if (hunt.way && hunt.way !== way && hunt.turns >= 1) {
            log('tool_outcome', { id, name: t.name, ok: false, reason: 'loop_guard', turns: hunt.turns });
            throw new Error(SCROLL_MESSAGE);
          }
          if (hunt.way && hunt.way !== way) hunt.turns++;
          hunt.way = way;
        } else if (t.name === 'act_in_app' || t.name === 'open' || t.name === 'draw') Object.assign(hunt, { way: null, turns: 0 }); // something was done there
      }
      const goal = goals ? goalOf(t.name, args) : null;
      if (fails.req !== req) fails = { req, n: 0, by: new Map(), pixels: 0, free: 0, places: 0 };
      const place = goals && placing(t.name, args);
      if (place && fails.places >= PLACE_LIMIT) {
        log('tool_outcome', { id, name: t.name, ok: false, reason: 'loop_guard', fails: fails.places });
        throw new Error(PLACE_MESSAGE);
      }
      const mine = fails; // counted into the request this call started in, even if it ends in a later one
      // FAIL_LIMIT spent on words or ids still leaves clicking by pixels GOAL_LIMIT tries in all (worked or not: a
      // click_at rarely fails): a canvas page (Google Docs) has no words for click_text to find, and a click_at from a
      // fresh screenshot is a different way in. Never one that selects all or deletes: stuck is no time to wipe a page.
      const stuck = fails.n >= FAIL_LIMIT;
      if (goals && t.name === 'act_in_app' && !harmless(args) && ((stuck && (goal !== AT || fails.pixels >= GOAL_LIMIT || wipes(args))) || (goal && (fails.by.get(goal) ?? 0) >= GOAL_LIMIT))) {
        log('tool_outcome', { id, name: t.name, ok: false, reason: 'loop_guard', fails: fails.n });
        throw new Error(STUCK_MESSAGE);
      }
      if (goals && stuck && goal === AT) fails.pixels++;
      let raw, err = null;
      try {
        const owner = classicContext.getStore();
        const execute = input => {
          ctx?.signal?.throwIfAborted();
          return run.call(this, input, ctx);
        };
        raw = await (owner ? executeStep(owner, t.name, args, execute) : execute(args));
      } catch (e) { err = e; }
      if (ctx?.signal?.aborted) log('tool_outcome', { id, name: t.name, ok: false, reason: 'aborted', ms: Date.now() - t0 });
      else {
        const blind = !err && saysNothing(t.name, raw);
        const msg = String(err?.message ?? err).split(WINDOW_NOW)[0]; // the same failure, whatever the window shows
        const sig = err ? `error:${digest(msg)}` : digest(signalOf(raw));
        const prev = blind ? null : lastSig.get(t.name);
        const same = !blind && last?.key === key && last.sig === sig ? last.same + 1 : 1;
        last = { key, sig, same, req };
        if (!err && !blind) lastSig.set(t.name, sig);
        log('tool_outcome', { id, name: t.name, ok: !err, changed: err || prev == null ? null : sig !== prev, same, ms: Date.now() - t0, ...(err ? { reason: reasonOf(msg), ...(SCREEN_TOOLS.has(t.name) ? { error: errorText(msg) } : {}) } : {}) });
      }
      if (place && err && !err.ranNothing && !ctx?.signal?.aborted) mine.places++;
      // A goal that worked starts over (every page of a wizard ends in "Next": one goal, many pages). A check that
      // stopped the call before anything ran (ranNothing: the screenshot was out of date) isn't a try at it, for the first RAN_NOTHING_FREE in a request.
      if (goals && t.name === 'act_in_app' && !ctx?.signal?.aborted && !(err?.ranNothing && mine.free++ < RAN_NOTHING_FREE)) { if (err) { mine.n++; if (goal) mine.by.set(goal, (mine.by.get(goal) ?? 0) + 1); } else if (goal) mine.by.delete(goal); }
      if (err) throw err;
      return raw;
    };
    t.execute.guarded = true;
  }
  return tools;
}
