// Jarvis's own brain inside a Live call (live.mjs with Gemini, or another line with the same shape): the same prompt Classic builds, plus a few lines for talking
// out loud, and the same tools. The tools are declared to Gemini here, in one place, and every call Gemini makes runs
// through that tool's own execute, so Allow prompts, allowActions, skipAllow and read-only folders work as in Classic.
// Everything else (the hotkey, playback, captions, the panel) stays with the caller, which hears it through emit():
// every live.mjs event except toolCall/toolCancel (handled here), plus
//   {type:'tool', id, name, args}      a tool started (args as Gemini sent them)
//   {type:'toolEnd', id, name, ok, output}  it finished (ok false: it failed, was refused or was cancelled); output: its
//                                      answer's text or error (none when cancelled)
// A cancelled call (they cut in) is aborted and gets no answer. A picture in a tool's result (a screenshot) goes with
// its text in the answer (a line that can't take one gets it through pushImage). news() holds a background agent's report until the call is quiet.
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { unknownToolMessage } from '@kenkaiiii/gg-agent';
import { createLive, val } from './live.mjs';
import { adds, correction, directOpen, executeStep, namedApps, onlyOpens, opened, replacementOpen, requestScope, serialized, wantsApp } from './requests.mjs';
import { callPassedOn, callSoFar, fixedLanguageRule, spokenLanguages, voiceLanguage } from './language.mjs';
import { SLOW_TOOLS } from './tools.mjs';

export const LIVE_GUIDANCE = `You're in a live voice call: everything you say is heard out loud, the moment you say it, and they can cut in any time. A standalone request to open another app during a task replaces that task. Stop after opening it unless they request more. When they correct themselves (لا، بدل كذا or no, instead), call only the replacement once. Never resume cancelled steps. Act only on what they ask for in this call: small talk, a question or a pause is not a request, and nothing you remember from before is one either. When you're not sure they asked for something to be done, ask before you open, search or type anything. Mention any already completed action when relevant. For an app name use open with the name in target. Talk like on the phone: one to three short sentences, plain words, contractions. No markdown, lists, emoji, links, code, file paths, bracketed cues or tags like [happy]: they'd be read aloud. Name the site, file or app instead. Before anything slow (the web, a page, the screen, an app, a command), say a short beat like "On it, one sec." and keep talking with them while it runs. To connect a service, or when they ask for the place to paste its key, call add_connection at once: talking about it opens nothing. When a result comes back, tell them briefly. Never say you don't know something about them before looking it up with your tools (their second brain, if they have one).`;

/** The tools as Live function declarations: [{functionDeclarations}] for the session's config.tools. */
export function liveDeclarations(tools, slow = SLOW_TOOLS) {
  const functionDeclarations = [];
  for (const t of tools) {
    let schema;
    try { schema = resolveToolSchema(t); } catch { continue; } // unconvertible schema: left out
    functionDeclarations.push({ name: t.name, description: t.description, parametersJsonSchema: schema, ...(slow.has(t.name) ? { behavior: 'NON_BLOCKING' } : {}) });
  }
  return [{ functionDeclarations }];
}

// What brings figures in: draw doesn't chart any while one is still running (Gemini made prices up, then drew again).
const LOOKUPS = new Set(['web_search', 'web_fetch', 'use_connection', 'site_items']);
const stripNulls = (v) => (Array.isArray(v) ? v.map(stripNulls)
  : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, stripNulls(x)])) : v);
const parse = (tool, args) => {
  try { return tool.parameters.parse(args); } catch (first) {
    try { return tool.parameters.parse(stripNulls(args)); } catch { throw first; }
  }
};

// The call's language, last in the prompt. One rule or the other: with both, she followed whichever language she thought
// she heard, and a call set to Arabic opened in Spanish (2026-12-27).
export const langLine = (code) => `\n${fixedLanguageRule(code) || "Reply in the language they're speaking and keep that one language for the whole call: never switch because a bit of audio was unclear or sounded foreign, only when they clearly switch themselves. If you're not sure, use English."}`;

/**
 * tools: the tool array (or a function returning it, read on every connect and call). system: a function returning the
 * prompt Classic would send (personality, memory, second brain, focus, crew). The rest goes to createLive (key, model,
 * voice, connect). speechLang (heard) and replyLang (spoken back; the same unless given): 'auto' or a locale like 'ar-SA'
 * (values or functions, read on every connect); replyLang is named in the prompt and sent as the voice's language. router (decisionrouter.mjs) only
 * watches: it hears each request's words and tools, and nothing here reads anything back from it.
 * checklist(): a line about the step trail for the model (trail.mjs), sent with its tools' answers, or null.
 * line: what carries the call, made with createLive's options and answering to its methods (fishlive.mjs is the other one).
 */
export function createLiveBrain({ emit, tools, system, slow = SLOW_TOOLS, speechLang = 'auto', replyLang = speechLang, router = null, checklist = () => null, line = createLive, ...liveOpts }) {
  const running = new Map();
  const seen = new Set();
  let serial = 0, scope = requestScope(serial);
  function cancel(entry, cause) {
    if (entry.ac.signal.aborted) return;
    entry.ac.abort();
    emit({ type: 'cancelled', id: entry.id, requestId: entry.owner.id, cause });
  }
  // Counts what they said, not what the model did: a call from an earlier
  // utterance is the old task, even inside the same unfinished Live turn.
  let utterance = 0;
  const CANCELLED = 'The earlier desktop task was cancelled. Do not resume it unless they ask again.';
  const desktop = new Set(['open', 'read_window', 'act_in_app', 'browser_tab']);
  // Transcripts vary too much to be the only trigger. When they spoke and the
  // model answers by opening something, the desktop work from before is replaced.
  // Background work (a search, an agent) keeps going.
  function replaceByOpen(args) {
    if (!scope.text.trim() || adds(scope.text)) return;
    const stale = [...running.values()].filter(e => e.utterance < utterance && desktop.has(e.name) && !e.ac.signal.aborted);
    if (!stale.length) return;
    for (const entry of stale) cancel(entry, 'replacement_open');
    if (stale.some(e => e.owner === scope)) {
      const { text, completed, previous, lastTurnEffect, inUse } = scope;
      router?.cancel(scope);
      scope = requestScope(++serial, text);
      scope.previous = completed ?? previous ?? lastTurnEffect;
      scope.mayReplace = true;
      scope.inUse = inUse;
      router?.hear(scope, correction(text) || text);
      emit({ type: 'replacement', requestId: scope.id });
    }
    scope.replacedBy = opened(args);
    scope.openOnly = onlyOpens(scope.text, scope.replacedBy);
    scope.note = CANCELLED;
  }
  const appsInUse = ({ text, launched = [] }) => new Set([...namedApps(text), ...launched]);
  let captionStart = 0;
  function caption(fullText) {
    const text = fullText.slice(captionStart);
    const direct = scope.mayReplace ? directOpen(text) : null;
    const app = direct ?? (scope.mayReplace ? wantsApp(text, scope.inUse) : null);
    const next = correction(text), previous = correction(scope.text);
    const explicit = next !== null && next !== previous && !(previous !== null && next.startsWith(previous));
    // The open for these words can arrive before the rest of them.
    const handled = scope.replacedBy && scope.replacedBy === (explicit ? replacementOpen(text) : app);
    if (!handled && (explicit || (app && app !== scope.openOnly))) {
      // A correction invalidates older turns too, including non-blocking calls.
      scope.controller.abort();
      // Free wording only stops the desktop; a web search or agent keeps going.
      const free = !explicit && !direct;
      for (const entry of running.values()) if (!free || desktop.has(entry.name)) cancel(entry, free ? 'replacement_wording' : 'replacement');
      const { inUse } = scope;
      const priorEffect = scope.completed ?? scope.previous ?? scope.lastTurnEffect;
      scope = requestScope(++serial);
      scope.previous = priorEffect;
      scope.mayReplace = !!app;
      scope.inUse = inUse;
      if (app) { scope.replacedBy = app; scope.note = CANCELLED; }
      emit({ type: 'replacement', requestId: scope.id });
    }
    // Re-evaluate cumulative captions so "open Calendar" + " then ..." can
    // grow into a sequence. Silence and model-only turns never lift the guard.
    scope.openOnly = direct ?? (scope.replacedBy ? onlyOpens(text, scope.replacedBy) : null);
    scope.text = text;
    router?.hear(scope, correction(text) || text);
  }
  const held = []; // agent news waiting for a quiet moment
  const quiet = () => live.state === 'listening' && !running.size;
  let stale = false; // the settings changed during the call: connect again with them at the next quiet moment
  const flush = () => {
    if (stale && quiet()) {
      const again = live.restart((said) => callSoFar(val(replyLang), said));
      if (again) { stale = false; emit({ type: 'relanguage', code: val(replyLang) }); again.then(flush); return; } // news waits for the new connection
    }
    while (held.length && quiet()) live.pushNote(held.shift());
  };
  // New words while a tool runs ("stop"): scrolling on and on ends there. The first moments are still the request's own words
  // arriving late.
  const LATE_WORDS = 2000;
  const spokeUp = () => { for (const e of running.values()) if (Date.now() - e.began > LATE_WORDS) e.spoke.abort(); };
  const live = line({
    ...liveOpts,
    systemInstruction: () => `${val(system) ?? ''}\n\n${LIVE_GUIDANCE}${langLine(val(replyLang))}`,
    tools: () => liveDeclarations(val(tools), slow),
    voiceLanguage: () => voiceLanguage(val(replyLang)),
    soFar: (said) => callPassedOn(said),
    languages: () => spokenLanguages(val(speechLang), val(replyLang)),
    emit: (e) => {
      if (e.type === 'turn') {
        captionStart = 0;
        utterance++;
        const previous = scope.completed;
        const mayReplace = scope.desktopWork || running.size > 0;
        const inUse = appsInUse(scope);
        router?.finish(scope);
        scope = requestScope(++serial);
        scope.mayReplace = mayReplace;
        scope.inUse = inUse;
        // Keep the prior effect until the first correction is complete. A
        // fragment such as "No," alone is not enough to infer a replacement.
        scope.lastTurnEffect = previous;
      }
      // Live can interrupt before turnComplete, retaining the old transcript.
      if (e.type === 'interrupted' && scope.desktopWork) {
        captionStart += scope.text.length;
        scope.inUse = appsInUse(scope);
        utterance++;
        scope.text = '';
        scope.mayReplace = true;
      }
      if (e.type === 'interrupted' || (e.type === 'caption' && e.who === 'user' && !e.done)) spokeUp();
      if (e.type === 'caption' && e.who === 'user' && !e.done) caption(e.text);
      if (e.type === 'toolCall') return batch(e.calls);
      if (e.type === 'toolCancel') return e.ids.forEach((id) => {
        const entry = running.get(id);
        if (entry) cancel(entry, 'provider');
        if (id != null) seen.add(id);
      });
      emit(e);
      if (e.type === 'state') flush();
    },
  });

  // Parallel calls in one turn are answered together, one toolResponse per kind once the last of that kind is done:
  // one per result made her answer once per result. The quick (blocking) ones and the slow (NON_BLOCKING) ones go
  // separately, so a slow one never holds back what Gemini is waiting on. toolEnd fires as the answer goes out. A
  // cancelled call is dropped at once (its tool may ignore the abort) and gets no answer.
  function batch(calls) {
    const groups = [[], []];
    for (const call of calls) {
      if (call.id != null && seen.has(call.id)) continue;
      if (call.id != null) seen.add(call.id);
      if (call.name === 'open') replaceByOpen(call.args);
      groups[Number(slow.has(call.name))].push(run(call, scope));
    }
    for (const group of groups) if (group.length) answer(group);
  }
  async function answer(group) {
    const done = [];
    for (const { id, key, name, ac, result } of await Promise.all(group)) {
      if (running.get(key)?.ac === ac) running.delete(key);
      if (!result || ac.signal.aborted) {
        emit({ type: 'toolEnd', id, name, ok: false });
        live.dropped?.(id); // Gemini needs no answer to it
        continue;
      }
      const { ok, response, pictures } = result;
      emit({ type: 'toolEnd', id, name, ok, output: response.output ?? response.error });
      done.push({ id, name, response, ...(pictures?.length ? { parts: pictures } : {}) });
    }
    const mark = done.length ? checklist() : null; // after the toolEnds, which tick the trail
    if (mark) done.at(-1).response.checklist = mark;
    if (done.length) live.respond(done);
    flush();
  }

  async function run({ id, name, args }, owner) {
    const ac = new AbortController(), spoke = new AbortController();
    const key = id ?? Symbol(name);
    if (desktop.has(name)) owner.desktopWork = true;
    if (name === 'open') (owner.launched ??= []).push(opened(args), opened({ target: args?.app }));
    running.set(key, { ac, spoke, began: Date.now(), owner, id, name, utterance });
    emit({ type: 'tool', id, name, args, requestId: owner.id });
    router?.tool(owner, key, name, args);
    const cancelled = new Promise(resolve => ac.signal.addEventListener('abort', () => resolve(null), { once: true }));
    let dispatched = false;
    async function work() {
      try {
        ac.signal.throwIfAborted();
        const tool = val(tools).find(t => t.name === name);
        if (!tool) throw new Error(unknownToolMessage(name, val(tools).map(t => t.name)));
        const raw = await executeStep(owner, name, args, input => {
          ac.signal.throwIfAborted();
          const parsed = parse(tool, input);
          dispatched = true;
          emit({ type: 'dispatch', id, requestId: owner.id });
          return tool.execute(parsed, { signal: ac.signal, spoke: spoke.signal, toolCallId: id, requestId: owner.id, said: () => owner.text, awaiting: () => [...running.values()].filter((e) => e.owner === owner && LOOKUPS.has(e.name)).map((e) => e.name) });
        });
        ac.signal.throwIfAborted();
        const content = typeof raw === 'string' ? raw : raw?.content ?? '';
        const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
        const images = parts.filter((b) => b.type === 'image');
        const pictures = live.answersWithPictures ? images.map((b) => ({ inlineData: { data: b.data, mimeType: b.mediaType } })) : [];
        if (!live.answersWithPictures) for (const b of images) live.pushImage(b.data, b.mediaType);
        const output = parts.filter(b => b.type === 'text').map(b => b.text).join('\n');
        if (name === 'open' && dispatched) owner.completed = output;
        if (!dispatched) emit({ type: 'skipped', id, requestId: owner.id, cause: 'duplicate' });
        const response = { output };
        if (owner.previous) {
          response.previousEffect = owner.previous;
          owner.previous = null;
        }
        if (owner.note && name === 'open') {
          response.note = owner.note;
          owner.note = null;
        }
        return { ok: true, response, pictures };
      } catch (err) {
        if (!dispatched && !ac.signal.aborted) emit({ type: 'skipped', id, requestId: owner.id, cause: 'rejected' });
        // A failed step can come with a picture of the window as it is now (tools.mjs).
        const pictures = live.answersWithPictures && !ac.signal.aborted ? (err?.pictures ?? []).map((b) => ({ inlineData: { data: b.data, mimeType: b.mediaType } })) : [];
        return { ok: false, response: { error: err?.message || String(err) }, pictures };
      }
    }
    const ordered = serialized(name, owner.text);
    const task = ordered ? owner.tail.then(work) : work();
    if (ordered) owner.tail = task;
    const result = await Promise.race([task, cancelled]);
    router?.toolEnd(owner, key, result && !ac.signal.aborted ? result.ok : null, result?.response.output);
    return { id, key, name, ac, result };
  }

  return {
    get state() { return live.state; },
    start() {
      if (scope.controller.signal.aborted) { scope = requestScope(++serial); seen.clear(); }
      return live.start();
    },
    stop() {
      live.stop();
      held.length = 0;
      if (!running.size) router?.finish(scope); // over, not cut off
      scope.controller.abort();
      for (const { ac } of running.values()) ac.abort();
    },
    /** True when nothing is going on in the call: she isn't talking or thinking and no tool is running. */
    quiet,
    /** A background agent's news (newsDesk's enqueue text): into the call now if quiet, else at the next quiet moment. */
    news(text) { held.push(String(text)); flush(); },
    /** The reply language changed: the open call carries on in the new one, from its next quiet moment. */
    refresh() { stale = true; flush(); },
    pushAudio: (pcm) => live.pushAudio(pcm),
    pushImage: (data, mimeType) => live.pushImage(data, mimeType),
  };
}
