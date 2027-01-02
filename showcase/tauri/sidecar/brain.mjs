// Side calls next to the conversation: folding old turns into a summary, the memory pass that learns
// lasting facts about the user, and the skill pass that keeps a how-to from a request that took many steps. One tool-less turn each, on the cheaper summary model, on this computer's
// own sign-in. What comes back is redacted and checked before anything is stored.
import { Agent } from '@kenkaiiii/gg-agent';
import { REDACTION_MARKER, environmentSecrets, redactText } from '@kenkaiiii/gg-ai';
import { getLowestThinkingLevel, getModel, getSummaryModel } from '@kenkaiiii/gg-core';
import { ClaudeCodeAgent } from './claudecode.mjs';
import { agentEvents } from './agentstream.mjs';
import { redactArgs } from './safety.mjs';

const TIMEOUT_MS = 120_000;
const TIER = { low: 0, medium: 1, high: 2 };

/** gg-core's summary model, unless the current one is already cheaper (Haiku is cheaper than Sonnet). */
export function summaryModelFor(provider, model) {
  const s = getSummaryModel(provider, model), cur = getModel(model);
  if (!s) return model;
  return cur && TIER[cur.costTier] !== undefined && TIER[s.costTier] !== undefined && TIER[cur.costTier] < TIER[s.costTier] ? model : s.id;
}

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
/** The model's lowest thinking level, but never above the chat's (`cap`; null: thinking off). Some models list
 *  only one level in gg-core (high on Gemini), while the chat already runs them at low. */
export function sideThinking(provider, model, cap) {
  const lowest = getLowestThinkingLevel(provider, model);
  if (!lowest || cap === null) return undefined;
  if (cap === undefined || !LEVELS.includes(cap)) return lowest;
  return LEVELS.indexOf(cap) < LEVELS.indexOf(lowest) ? cap : lowest;
}

async function once({ system, text, provider, model, cc, credsFor, cwd, signal, chatThinking }) {
  const thinking = sideThinking(provider, model, chatThinking);
  const common = { model, system, tools: [], maxTurns: 1, thinking, signal };
  const agent = cc
    ? new ClaudeCodeAgent({ ...common, executable: cc.executable, env: cc.env, cwd })
    : new Agent({
      ...common, provider,
      resolveCredentials: async () => { const c = await credsFor(model); return { apiKey: c.accessToken, ...(c.accountId !== undefined ? { accountId: c.accountId } : {}) }; },
      baseUrl: (await credsFor(model).catch(() => null))?.baseUrl,
    });
  let out = '';
  for await (const e of agentEvents(agent.prompt(text))) {
    if (e.type === 'text_delta') out += e.text;
    else if (e.type === 'error') throw e.error;
  }
  if (!out.trim()) throw new Error('empty reply');
  return out;
}

/**
 * One tool-less turn: { system, text, provider, model (the current one), cc (Claude Code route or null),
 * credsFor(modelId), cwd, signal, chatThinking (the chat's level, null when off) }. Runs on the summary model, then once more on the current model if that fails.
 * Resolves { text, model }.
 */
export async function oneShot(o) {
  const signal = AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(o.signal ? [o.signal] : [])]);
  const first = summaryModelFor(o.provider, o.model);
  try {
    return { text: await (o.run ?? once)({ ...o, model: first, signal }), model: first };
  } catch (e) {
    if (first === o.model || signal.aborted) throw e;
    console.error(`[brain] ${first} failed (${String(e?.message ?? e).slice(0, 120)}); retrying on ${o.model}`);
    return { text: await (o.run ?? once)({ ...o, signal }), model: o.model };
  }
}

// ---------- prompts ----------

const textOf = (c) => (typeof c === 'string' ? c : (c ?? []).map((p) => (p.type === 'text' ? p.text : p.type === 'image' ? '[image]' : '')).join(' '));
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** The turns as plain text for a side call: what was said, which tools ran, and the start of their results. */
export function transcript(messages, name = 'User', clean = (t) => t) {
  const lines = [];
  for (const m of messages) {
    if (m.role === 'user') { const t = clean(textOf(m.content)).trim(); if (t) lines.push(`${name}: ${t}`); }
    else if (m.role === 'assistant') {
      const parts = typeof m.content === 'string' ? [m.content] : m.content.map((p) => (p.type === 'text' ? p.text : p.type === 'tool_call' ? `[used ${p.name} ${clip(JSON.stringify(p.args ?? {}), 200)}]` : '')).filter(Boolean);
      if (parts.length) lines.push(`Assistant: ${parts.join(' ')}`);
    } else if (m.role === 'tool') {
      for (const r of m.content) lines.push(`[${r.isError ? 'tool error' : 'tool result'}] ${clip(textOf(r.content).replace(/\s+/g, ' '), 300)}`);
    }
  }
  return lines.join('\n');
}

const FACT_RULES = (name) => `Facts are lasting things about ${name} worth knowing in every future conversation: who they are and what they do, their projects, goals, channels, apps and tools, the people they mention (and who those are), their preferences and how they like to work.
- Only what ${name} said themselves or clearly showed. Nothing guessed, nothing the assistant said or did.
- What they said aloud was written down by a machine that mishears, and at times writes their speech in another language or as unrelated words. So the language or script of their words never shows which languages they speak or want: note one only if they say so ("I speak French"). Words that don't fit the rest of the conversation were misheard: nothing is learned from them.
- Never how they address the assistant (a different name each time is one name misheard), unless they say what they'll call it. Never which language to answer in: that is a setting.
- Not small talk, passing moods, questions they asked, one-off tasks, or anything tied to a date or time (reminders and commitments are kept elsewhere).
- Never secrets: no passwords, keys, codes, card, bank or account numbers.
- Skip anything ${name} asked to forget or said was wrong.
- One short sentence each, naming ${name}, under 200 characters. Use their language for the note and preserve exact names and identifiers.
- Return only facts that are new, or that change a current fact: then set "replaces" to that fact's id. Already known: leave it out. Nothing new: an empty list.`;

const knownFacts = (facts) => (facts.length ? facts.map((f) => `- ${f.id}: ${f.text}`).join('\n') : '(none yet)');

export const foldPrompt = (name) => `You compress the older part of a conversation between ${name} and their desktop companion, so the conversation can carry on without it. You never talk to ${name}; you only write JSON.
Reply with one JSON object and nothing else: {"summary": "...", "facts": [{"text": "...", "replaces": "f123"}]}.
summary: what a companion needs to carry on as if it remembered: what ${name} asked for and what was done (files, apps, pages, results, numbers, names), decisions and preferences stated, anything left open or promised. Merge the earlier summary in if there is one. Plain sentences, oldest first, past tense, at most about 400 words; no greetings, no commentary.
facts: ${FACT_RULES(name)}`;

export const memoryPrompt = (name) => `You read a conversation between ${name} and their desktop companion and pick out what to remember about ${name}. You never talk to ${name}; you only write JSON.
Reply with one JSON object and nothing else: {"facts": [{"text": "...", "replaces": "f123"}]}.
${FACT_RULES(name)}
Also keep a compact work note about a named project of their own, or a completed piece of work the user is likely to refer to later. Use the same facts array. State the project or work, and the confirmed outcome or current status. Never note what they asked the companion to do in this conversation (search, find, compare, open, draw), done or not: it ends with the conversation, and a note of it as a task or as unfinished would make the companion do it again unasked. Save meaningful decisions and relevant artifact names. A request or an assistant's promise alone is not proof of completion. Neither is a tool that was used but has an error, was cancelled or declined, or shows no result: never note that as done, and don't let it change a current fact. Skip incidental searches, sensitive data, and private tool output. When continuing an existing work note, update it using its id.`;

export function foldInput({ facts, summary, turns, name }) {
  return `Current facts (id: text):\n${knownFacts(facts)}\n\n${summary ? `Earlier summary:\n${summary}\n\n` : ''}Turns to fold, oldest first:\n${turns}\n\n${name ? `Write the JSON for ${name} now.` : 'Write the JSON now.'}`;
}
export function memoryInput({ facts, turns }) {
  return `Current facts (id: text):\n${knownFacts(facts)}\n\nConversation, oldest first:\n${turns}\n\nWrite the JSON now.`;
}

// ---------- reading the reply ----------

// Speech written down in the wrong language read as "speaks Hindi", and each mishearing of the assistant's name as a new
// nickname. The prompt says not to; these kinds are also only kept when their own words state them.
const LANGUAGE = /\b(?:arabic|english|spanish|german|hindi|urdu|french|italian|portuguese|russian|turkish|persian|farsi|chinese|mandarin|cantonese|japanese|korean|dutch|polish|hebrew|indonesian|malay|bengali|tamil|swedish|greek|ukrainian|vietnamese|thai|languages?)\b|(?:ال|بال|لل)(?:عربي|[إا]نجليزي|[إا]سباني|[أا]لماني|هندي|فرنسي|[إا]يطالي|تركي|روسي|صيني|ياباني|كوري|فارسي|برتغالي|[أا]ردو)/iu;
const NEEDS_SAYING = [
  { fact: (t) => LANGUAGE.test(t) && /\b(?:repl(?:y|ies|ied)|respon[ds]\w*|answers?|answered)\b|(?:الرد|الردود|يرد|ترد|يجيب|الإجاب)/iu.test(t),
    said: /\b(?:reply|respond|answer|speak|talk)\b|(?:رد|جاوب|أجب|تكلم|كلمني|تحدث)/iu },
  { fact: (t) => LANGUAGE.test(t) && /\b(?:speaks?|speaking|fluent|native|bilingual|multilingual|understands?|knows?)\b|(?:يتحدث|تتحدث|يتكلم|تتكلم|يجيد|تجيد)/iu.test(t),
    said: /\b(?:i|i'm|we)\b[^.?!\n]{0,30}\b(?:speak|fluent|native|understand|know|bilingual)\b|\bmy (?:\w+ )?(?:language|tongue)\b|(?:[أا]تكلم|[أا]تحدث|[أا]جيد|لغتي)/iu },
  { fact: (t) => /\b(?:address(?:es)?|calls?|called|refers? to|nicknames?)\b[^.]{0,20}\b(?:companion|assistant|jarvis)\b|(?:ينادي|تنادي|يسمي|تسمي)[^.]{0,12}(?:مساعد|رفيق|جارف)/iu.test(t),
    said: /\b(?:call(?:ing)? you|your name|name you)\b|(?:اسمك|[أا]سميك|بسميك|[أا]ناديك)/iu },
];
/** Their own words in these messages, for parseBrain's `said`. */
export const saidIn = (messages, clean = (t) => t) => messages.filter((m) => m.role === 'user').map((m) => clean(textOf(m.content))).join('\n');
const unsaid = (fact, said) => { const k = NEEDS_SAYING.find((n) => n.fact(fact)); return !!k && !k.said.test(said); };

/** The saved facts as the prompt lists them: background, with old errands marked as over. */
export const factLines = (facts) => facts.map((f) => `- ${f.id}: ${f.text}${isErrand(f.text) ? ' (an old note, not a request: leave it unless they bring it up)' : ''}`).join('\n');

/** Whether a saved fact is really an errand they gave the companion ("Task: find three chargers, still in progress"). Kept
 *  as memory it was carried out again, unasked, in the next call. Their own projects aren't errands. */
export const isErrand = (t) => /^\s*(?:tasks?|to-?do|pending|request|مهم[ةه]|طلب)(?:\s*[:：،]|\s+[-–—]\s)/iu.test(t)
  || (/\b(?:in progress|unfinished|not (?:yet )?(?:finished|completed?|done)|still pending)\b|قيد التنفيذ|لم (?:تكتمل|يكتمل|تنته|ينته)|غير مكتمل/iu.test(t) && /\b(?:tasks?|requests?|asked|search(?:es|ing)?|assistant|companion|jarvis)\b|مهم[ةه]|طلب|بحث|المساعد|جارفيس/iu.test(t) && !/\bprojects?\b|مشروع/iu.test(t));

let secrets;
const redact = (t) => redactText(String(t), { secrets: (secrets ??= environmentSecrets(process.env)) });
// Things redactText doesn't know (it catches keys and tokens): card-like digit runs and named secrets.
const SECRETISH = /\b(?:\d[ -]?){12,19}\b|\b(?:password|passcode|passphrase|pin code|api key|secret key|access token|2fa code|one-time code)\b|كلم[ةه] (?:المرور|السر)|رمز (?:التحقق|الدخول)|مفتاح (?:سري|خاص)|رقم (?:البطاق[ةه]|الحساب)/i;

/** One fact as it may be stored, or null: too short or long, or it holds something secret. */
export function cleanFact(text) {
  const t = redact(text ?? '').replace(/\s+/g, ' ').trim();
  return t.length < 3 || t.length > 240 || t.includes(REDACTION_MARKER) || SECRETISH.test(t) ? null : t;
}
/** Whether a fact is of a kind only their own words can state (NEEDS_SAYING), and they didn't. Asking to remember it
 *  while naming a language counts as saying it. */
export const notSaid = (fact, said) => unsaid(fact, said) && !(ASKS.test(said) && LANGUAGE.test(said));
const ASKS = /\bremember\b|تذك|احفظ|سجل/iu;

// "Remember that …" said plainly, for when no model can be reached to do it: what follows, in their words, or null.
// Questions ("remember when…", "تذكر وش قلت") are not that.
const REMEMBER = /^\s*(?:(?:hey\s+)?jarvis[\s,،]+|(?:يا\s+)?جارفي?س[\s,،]+)?(?:please\s+|لو سمحت\s+|من فضلك\s+)?(?:remember(?:\s+that\b|\s*:|(?=\s+(?:my|i|i'm|we|our)\b))|(?:تذك[\u064b-\u0652]*ر[\u064b-\u0652]*ي?|[اإ]حفظي?(?=\s+(?:عندك|في\s+(?:ال)?ذاكر|ب?[أإا]ن\s))(?:\s+(?:عندك|في\s+(?:ال)?ذاكر(?:ة|تك)))?|سج[\u064b-\u0652]*ل\s+عندك|لا\s+تنس[ىي]?)(?:\s+لي)?(?:\s*[:،]|\s+(?:ب?[أإا]ن\s+)?(?=\S)))\s*/iu;
const ASKING = /^(?:وش|ايش|إيش|شنو|متى|وين|أين|اين|كيف|من|مين|هل|كم|ليش|لماذا|لما|يوم|what|when|where|how|who|why|if)(?=\s|$)|[?؟]\s*$/iu;
export function rememberText(text) {
  const s = String(text ?? '').trim(), m = REMEMBER.exec(s);
  if (!m || /[?؟]\s*$/.test(s)) return null;
  const rest = s.slice(m[0].length).replace(/[.\s]+$/, '');
  return rest.split(/\s+/).length < 2 || ASKING.test(rest) ? null : cleanFact(rest);
}

/** The one JSON object in a side model's reply. Throws if there's none. */
function jsonOf(text) {
  const raw = String(text ?? '').replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '');
  const a = raw.indexOf('{'), b = raw.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('no JSON in the reply');
  return JSON.parse(raw.slice(a, b + 1));
}
/** Facts as the model wrote them → the ones to keep, cleaned: no errands, nothing they never said (said, when given). */
function cleanFacts(list, knownIds = [], said = null) {
  const known = new Set(knownIds);
  return (Array.isArray(list) ? list : []).flatMap((f) => {
    const t = cleanFact(typeof f === 'string' ? f : f?.text);
    if (!t || isErrand(t) || (said !== null && unsaid(t, said))) return [];
    const replaces = typeof f?.replaces === 'string' && known.has(f.replaces) ? f.replaces : undefined;
    return [replaces ? { text: t, replaces } : { text: t }];
  });
}

/** The model's JSON → { summary, facts: [{ text, replaces? }] }. Throws if there's no usable JSON.
 *  said: their own words (saidIn); facts of the NEEDS_SAYING kinds they never stated are left out. */
export function parseBrain(text, { knownIds = [], wantSummary = false, said = null } = {}) {
  const j = jsonOf(text);
  const facts = cleanFacts(j.facts, knownIds, said).slice(0, 20);
  if (!wantSummary) return { facts };
  const summary = redact(typeof j.summary === 'string' ? j.summary : '').trim();
  if (summary.length < 20) throw new Error('no summary in the reply');
  return { summary: summary.slice(0, 8000), facts };
}

// ---------- the memory pass ----------

/** The memory pass over finished turns (a Classic conversation ending, a Live call hung up): null when nothing was
 *  said, else { model, facts } to learn. ask({ system, text }) → { text, model }: the side model (oneShot). */
export async function memoryFacts({ messages, name, facts = [], ask, clean }) {
  const words = memoryWords({ messages, name, clean });
  return words && learnFrom({ ...words, name, facts, ask });
}

/** What a memory pass reads, as plain text ({ turns, said }), so it can wait for a model that can't be reached now; null
 *  when nothing was said. Exchanges where they had something saved or deleted are left out: that is already done. */
export function memoryWords({ messages, name, clean }) {
  const groups = [];
  for (const m of messages) { if (!groups.length || (m.role === 'user' && groups.at(-1).some((x) => x.role !== 'user'))) groups.push([]); groups.at(-1).push(m); }
  const asked = (g) => g.some((m) => m.role === 'assistant' && Array.isArray(m.content) && m.content.some((p) => p.type === 'tool_call' && /(?:^|__)(?:remember_fact|forget_fact)$/.test(p.name)));
  messages = groups.filter((g) => !asked(g)).flat();
  // What was typed into an app or written into a file (a password, a draft) goes as its length only (redactArgs).
  const told = messages.map((m) => (m.role === 'assistant' && Array.isArray(m.content)
    ? { ...m, content: m.content.map((p) => (p.type === 'tool_call' ? { ...p, args: redactArgs(p.name, p.args ?? {}) } : p)) } : m));
  const turns = transcript(told, name, clean);
  return turns.trim() ? { turns: redact(turns), said: redact(saidIn(messages, clean)) } : null;
}
export async function learnFrom({ turns, said, name, facts = [], ask }) {
  const { text, model } = await ask({ system: memoryPrompt(name), text: memoryInput({ facts, turns }) });
  return { model, ...parseBrain(text, { knownIds: facts.map((f) => f.id), said }) };
}

/** A queue for the memory passes: run(fn) starts fn once every earlier one has settled (a failure too), so two
 *  passes never read and change the facts at the same time. Returns fn's result. */
export function oneAtATime() {
  let last = Promise.resolve();
  return (fn) => { const p = last.then(fn); last = p.catch(() => {}); return p; };
}

// ---------- the skill pass ----------
// After a request that took many steps and worked: is it a how-to worth keeping (a skill), or a better version of a
// skill that was followed? Strict on purpose: most requests are one-offs, and a wrong skill does more harm than none.

/** Whether a finished request may teach a skill: on, enough tools that worked, none that failed, not stopped, a
 *  real request (not a system turn), and no skill saved by hand during it. */
export function shouldLearn({ on = true, okTools = 0, errors = 0, aborted = false, system = false, saved = false, praised = false } = {}) {
  return !!on && okTools >= (praised ? 2 : 5) && errors === 0 && !aborted && !system && !saved;
}

/** Their next message says the last answer was wrong: then nothing is learned from it. */
export const soundsWrong = (text) => /^\s*(?:no+\b|nope\b|wrong\b|that'?s (?:not|wrong)|that is (?:not|wrong)|not (?:right|what|quite)|you (?:got it wrong|messed|broke)|it (?:didn'?t|did not|doesn'?t) work|undo\b|revert\b|stop\b)/i.test(String(text ?? ''))
  || /\b(?:that'?s wrong|that was wrong|wrong (?:one|file|app|thing|place)|didn'?t work|not what i (?:asked|wanted|meant))\b/i.test(String(text ?? ''));

// Short praise and nothing else: "great, now do March" is a new request, not a rating.
const PRAISE = /^(?:(?:oh|wow|yes|yep|yeah|ok|okay|ha)[\s,!.]+)*(?:(?:that'?s|that is|it'?s|this is)\s+)?(?:good( one| job| work| stuff)?|great( job| work| stuff)?|nice( one| job| work)?|well done|nailed it|perfect|perfecto|exactly( right| it)?|spot on|awesome|brilliant|excellent|amazing|fantastic|legend|love it|(?:yes,? )?that'?s (?:it|right|correct|what i wanted)|right|correct|you got it|that worked|it worked|works( now| great| perfectly)?|(?:good|great|nice),? (?:that|it) worked)(?:[\s,!.]+(?:thanks|thank you|thx|ty|cheers|mate|buddy|jarvis?|that worked|it worked|good job|well done))*[\s!.:)\u{1F300}-\u{1FAFF}\u2600-\u27BF\uFE0F]*$/iu;
/** Their next message is short praise for the last answer. */
const soundsRight = (text) => { const t = String(text ?? '').trim(); return t.length > 0 && t.length <= 60 && PRAISE.test(t); };

// "stop", "undo that", "no thanks": acting on it or declining, not saying what was wrong.
const NOT_A_RATING = /^\s*(?:no+|nope)\b[\s,!.]*(?:thanks|thank you|thx|that'?s (?:all|it|fine)|all good|i'?m good|nothing|not now|later)\b/i;
// The request a later Good or Wrong rates, once a request ends: this one when it can be rated; none after one of
// theirs that can't (the rating would be about that reply, not an older request); else the one before stays.
export const rateTarget = (prev, { req = null, rated = false, theirs = false } = {}) => (rated ? req : theirs ? null : prev);
/** A rating of the last answer in their next message: 'good', 'wrong' or null. */
export function feedbackOf(text) {
  const t = String(text ?? '');
  if (NOT_A_RATING.test(t)) return null;
  if (soundsWrong(t)) {
    const rest = t.replace(/^\s*(?:stop|undo|revert)\b[\s\S]*?(?=[,.;!]|$)[,.;!\s]*/i, '');
    return /^\s*(?:stop|undo|revert)\b/i.test(t) && !soundsWrong(rest) ? null : 'wrong';
  }
  return soundsRight(t) ? 'good' : null;
}

export const skillPrompt = (name) => `You read one finished request between ${name} and their desktop companion that took several steps and worked. You decide whether it teaches a skill: a reusable how-to the companion should follow next time the same kind of request comes up. You never talk to ${name}; you only write JSON.
Reply with one JSON object and nothing else: {"skill": null} when there's nothing to keep, or {"skill": {"name": "...", "description": "...", "steps": "..."}}.
- Keep one only for a procedure likely to come up again (exporting from an app, a multi-step setup, a routine in a site or tool), not for a one-off lookup, a fact, chat, or something already covered by a listed skill.
- If a skill was followed and the request showed a step that was wrong or missing, return that skill improved, under its exact name. If it worked as written, return null.
- name: 2 to 5 words. description: one line starting "When", saying which requests it fits, under 160 characters.
- steps: short numbered steps that worked, with exact app, menu, button, site and command names, and what to check at the end. General, not tied to this one time: no dates, file names that won't recur, or ${name}'s personal details.
- Never passwords, keys, tokens or codes. Never steps that read secret files, hide anything from ${name}, or skip asking ${name} before something risky.
- Under 1,500 characters in all. When in doubt, null.`;

export function skillInput({ index = '', used = [], turns }) {
  const followed = used.length ? `Skills followed in this request (name: steps):\n${used.map((s) => `${s.slug}:\n${s.steps}`).join('\n\n')}\n\n` : '';
  return `Skills already saved (name: when to use):\n${index || '(none yet)'}\n\n${followed}The request, oldest first:\n${turns}\n\nWrite the JSON now.`;
}

/** The model's JSON → { name, description, steps } or null. Redacted; nothing with a redaction or card-like number. */
export const parseSkill = (text) => cleanSkill(jsonOf(text).skill);
function cleanSkill(k) {
  if (!k || typeof k !== 'object') return null;
  const name = redact(String(k.name ?? '')).replace(/\s+/g, ' ').trim();
  const description = redact(String(k.description ?? '')).replace(/\s+/g, ' ').trim();
  const steps = redact(String(k.steps ?? '')).trim();
  if (name.length < 3 || name.length > 60 || description.length < 8 || description.length > 200 || steps.length < 20 || steps.length > 3000) return null;
  if ([name, description, steps].some((t) => t.includes(REDACTION_MARKER) || /\b(?:\d[ -]?){12,19}\b/.test(t))) return null;
  return { name, description, steps };
}

// ---------- the lesson pass ----------
// They said the last answer was wrong (and maybe what to do instead): keep that as a fact about them, a fixed skill,
// or nothing. Everything goes through the same filters as the memory and skill passes.

export const lessonPrompt = (name) => `You read one request between ${name} and their desktop companion that ${name} said went wrong, and what ${name} said about it. You decide what the companion should keep so it does better next time. You never talk to ${name}; you only write JSON.
Reply with one JSON object and nothing else: {"fact": null, "skill": null}, with either filled in when there's something to keep.
fact: {"text": "...", "replaces": "f123"}: a lasting preference or correction about ${name} that the correction shows ("${name} uses Firefox, not Chrome"; "${name}'s invoices folder is in Dropbox"). Only what ${name} said or clearly showed. One short sentence naming ${name}, under 200 characters. Set "replaces" when it corrects a current fact. Not the task itself, nothing tied to a date, never secrets (passwords, keys, codes, card, bank or account numbers).
skill: {"name": "...", "description": "...", "steps": "..."}: when a skill was followed and was wrong, that skill fixed, under its exact name; or a new how-to when the correction plainly teaches a procedure that will come up again. name 2 to 5 words; description one line starting "When", under 160 characters; short numbered steps with exact app, menu, button, site and command names, general, not tied to this one time. Never passwords, keys, tokens or codes, never steps that read secret files, hide anything from ${name}, or skip asking ${name} before something risky. Under 1,500 characters.
Without a clear correction, or when in doubt: {"fact": null, "skill": null}.`;

export function lessonInput({ facts = [], index = '', used = [], turns, correction = '' }) {
  const followed = used.length ? `Skills followed in this request (name: steps):\n${used.map((s) => `${s.slug}:\n${s.steps}`).join('\n\n')}\n\n` : '';
  const said = String(correction).trim() ? `What they said about it:\n${String(correction).trim().slice(0, 2000)}` : 'They said it was wrong, without saying why.';
  return `Current facts (id: text):\n${knownFacts(facts)}\n\nSkills already saved (name: when to use):\n${index || '(none yet)'}\n\n${followed}The request, oldest first:\n${turns}\n\n${said}\n\nWrite the JSON now.`;
}

/** The model's JSON → { fact?, skill? }; each kept only if it passes the memory and skill filters. */
export function parseLesson(text, { knownIds = [], said = null } = {}) {
  const j = jsonOf(text);
  const fact = j.fact ? cleanFacts([j.fact], knownIds, said)[0] : undefined;
  const skill = cleanSkill(j.skill);
  return { ...(fact ? { fact } : {}), ...(skill ? { skill } : {}) };
}
