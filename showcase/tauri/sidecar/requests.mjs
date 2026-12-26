// One scope owns the queued steps and retries of a user request. A correction
// can arrive in the middle of a Live turn, before Gemini assigns a new turn.
import { AsyncLocalStorage } from 'node:async_hooks';

export const normalize = s => String(s ?? '').normalize('NFKC').toLowerCase()
  .replace(/[\u064B-\u065F\u0640]/g, '').replace(/[أإآ]/g, 'ا')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const marker = /(?:^| )(?:(?:لا )*(?:بدل كذا|بدل هذا|بدل ذلك|بدلا من ذلك)|(?:لا )+خلاص|لا(?: لا)*(?= افتح(?: |$))|no instead|no(?= open(?: |$))|instead(?= open(?: |$)))(?= |$)/g;
export function correction(text) {
  const full = normalize(text);
  // Spoken Arabic can attach the preposition to the new app ("بدّل بالآلة
  // الحاسبة"). A bare "بدل" or an unknown destination is still ambiguous.
  const swap = full.match(/(?:^| )(?:لا )*بدل (?:ب ?|افتح(?: لي)? )([^ ]+(?: [^ ]+)?)$/);
  if (swap && applications.has(swap[1])) return 'افتح ' + swap[1];
  const match = [...full.matchAll(marker)].at(-1);
  return match ? full.slice(match.index + match[0].length).trim() : null;
}

const applications = new Map([
  ['اله حاسبة', 'calculator'], ['الاله الحاسبة', 'calculator'], ['حاسبه', 'calculator'],
  ['الحاسبة', 'calculator'], ['الالة الحاسبة', 'calculator'], ['اله حاسبه', 'calculator'],
  ['الاله الحاسبه', 'calculator'], ['الالة الحاسبه', 'calculator'], ['الحاسبه', 'calculator'], ['حاسبة', 'calculator'], ['التقويم', 'calendar'],
  ['تقويم', 'calendar'], ['كروم', 'google chrome'], ['chrome', 'google chrome'],
  ['سفاري', 'safari'], ['ايدج', 'microsoft edge'], ['edge', 'microsoft edge'],
  ['يوتيوب', 'youtube'], ['اليوتيوب', 'youtube'],
]);
const appName = value => {
  const key = normalize(value);
  return applications.get(key) ?? key;
};
const sequence = /(?:^| )(?:ثم|بعدين|وبعدين|then)(?: |$)/;
export const ordered = text => sequence.test(normalize(text));
// "Also open Calculator" adds to the running task; it does not replace it.
const addition = /(?:^| )(?:كمان|ايضا|برضو|برضه|بالاضافة|بالاضافه|وافتح|وتفتح|also|too|as well|and open|after|بعد ما|لما تخلص)(?: |$)/;
export const adds = text => ordered(text) || addition.test(normalize(text));
const screen = new Set(['open', 'act_in_app', 'browser_tab', 'run_command', 'write_file', 'use_connection']);
export const serialized = (name, text) => screen.has(name) || ordered(text);
export const classicContext = new AsyncLocalStorage();

export function requestScope(id, text = '') {
  return { id, text, controller: new AbortController(), opens: new Map(), tail: Promise.resolve() };
}

// Never construct a new action from speech. Only validate the model's choice.
// Unknown or compound instructions still go through the normal tool policy.
export function replacementOpen(text) {
  const rest = correction(text);
  if (rest == null || ordered(rest)) return null;
  const target = rest.replace(/^(?:افتح|open)(?: لي| the)? /, '');
  const name = appName(target);
  if ([...applications.values()].includes(name)) return name;
  // Exact labels also work for apps outside the localized alias list.
  return /^(?:open|افتح) /.test(rest) && /^[a-z0-9]+$/.test(target) ? name : null;
}

// A separate Live utterance can replace active work without a correction
// marker. Require a complete, known app label: "open the" is still partial.
export function directOpen(text) {
  // Live can append the same utterance again without a new user turn.
  const words = normalize(text);
  const phrase = words.match(/^(.+?)(?: \1)+$/)?.[1] ?? words;
  const match = phrase.match(/^(?:(?:(?:ممكن |لو سمحت )?افتح|(?:ابغاك|ابيك|ممكن) تفتح)(?: لي|لي)? (?:تطبيق |برنامج )?|(?:please )?open (?:the )?)(.+?)(?: لو سمحت| please)?$/);
  if (!match) return null;
  const name = appName(match[1]);
  return [...applications.values()].includes(name) ? name : null;
}

// What an open call would show, as the same label the transcript parser uses.
export function opened(args) {
  const target = String(args?.target || args?.app || '').trim();
  return /^https?:\/\/(?:www\.)?youtube\.com\/?$/i.test(target) ? 'youtube' : appName(target);
}

// The model already chose this app, so the words only have to show that nothing
// else was asked: the app's name plus request words. Anything unknown is null.
const filler = new Set(('افتح افتحلي تفتح تفتحلي لي لو سمحت ممكن ابغاك ابغى ابيك ابي تطبيق برنامج طيب خلاص الان الحين لحظه لحظة اوكي يا جارفيس لا '
  + 'ابغا ابغي اريد ودي عطني اعطني شغل وريني بدالها بداله actually i want need show give me launch switch to instead '
  + 'open the up please now okay ok no wait hey jarvis can you could app').split(' '));
export function onlyOpens(text, app) {
  let words = ` ${normalize(text)} `, named = false;
  const labels = [app, ...[...applications].filter(([, name]) => name === app).map(([label]) => label)];
  for (const label of labels.sort((a, b) => b.length - a.length)) {
    if (label && words.includes(` ${label} `)) { named = true; words = words.replaceAll(` ${label} `, ' '); }
  }
  return named && words.split(' ').every(word => !word || filler.has(word)) ? app : null;
}

// A request for another app in free wording ("خلاص أبغى الحاسبة الحين"). It is
// checked while they speak, because the model may hold its call until the old
// action ends. Naming an app is not enough, and neither is the app in use.
const wants = /(?:^| )(?:افتح|افتحي|افتحلي|تفتح|تفتحلي|ابغى|ابغي|ابغا|ابغاك|ابي|ابيك|اريد|ودي|عطني|اعطني|شغل|وريني|open|launch|want|need|show|give|switch)(?: |$)/;
const refuses = /(?:^| )(?:ما|مو|مابي|مابغى|لا (?:تفتح|تفتحلي|ابغى|ابغا|ابي|اريد)|بدون|don t|dont|do not|not|never)(?: |$)/;
const names = [...new Set([...applications.keys(), ...applications.values()])].sort((a, b) => b.length - a.length);
export const namedApps = text => {
  const words = ` ${normalize(text)} `;
  return new Set(names.filter(name => words.includes(` ${name} `)).map(appName));
};
export function wantsApp(text, inUse = new Set()) {
  const words = normalize(text);
  if (!wants.test(words) || refuses.test(words) || adds(text)) return null;
  const apps = [...namedApps(text)];
  return apps.length === 1 && !inUse.has(apps[0]) ? apps[0] : null;
}

// Opening one known app in any plain wording ("ممكن الحين تفتح لي الحاسبة"), for the direct path, where no model reads
// the sentence: an opening word, one app, and nothing but request words around it. Showing or giving can mean what's
// in the app, and a "no" or "wait" left after the correction can turn the meaning round, so those go to the model.
const opens = /(?:^| )(?:افتح|افتحلي|تفتح|تفتحلي|شغل|open|launch)(?: |$)/;
const unsure = /(?:^| )(?:لا|no|wait|لحظه|لحظة|show|give|وريني|عطني|اعطني)(?: |$)/;
export function simpleOpen(text) {
  const said = correction(text) || text, direct = directOpen(said);
  if (direct) return direct;
  const words = normalize(said), app = wantsApp(said);
  return app && opens.test(words) && !unsure.test(words) ? onlyOpens(said, app) : null;
}

export function prepareStep(scope, name, args) {
  scope.controller.signal.throwIfAborted();
  const rest = correction(scope.text);
  if (rest == null && !scope.openOnly) return args;
  if (rest != null && (!rest || /^(?:افتح|افتح لي|open|open the)$/.test(rest))) throw new Error('Wait for the complete replacement request.');
  const expected = scope.openOnly ?? replacementOpen(scope.text);
  if (expected && name !== 'open') throw new Error('Superseded. Only open the requested replacement app.');
  if (name !== 'open') return args;
  const target = String(args.target ?? '').trim();
  if (!target && expected && typeof args.app === 'string' && appName(args.app) === expected && /^[a-zA-Z ]+$/.test(args.app)) {
    // App-only open; never turn a missing URL or file into a different operation.
    args = { ...args, target: args.app };
  }
  return args;
}

export async function executeStep(scope, name, args, execute) {
  const input = prepareStep(scope, name, args);
  // The app that replaced a task opens once, however the request was worded.
  const again = name === 'open' && !!scope.replacedBy && opened(input) === scope.replacedBy;
  if (name !== 'open' || (!again && !scope.openOnly && correction(scope.text) == null)) return execute(input);
  const expected = scope.openOnly ?? replacementOpen(scope.text);
  const target = String(input.target ?? '').trim();
  const website = /^https?:\/\/(?:www\.)?youtube\.com\/?$/i.test(target);
  const app = website ? 'youtube' : /^[\p{L}\p{N} ]+$/u.test(target) ? appName(target) : null;
  // They can name a second app before the transcript catches up. Once the app we
  // know about was opened, allow another one by name, never one from the old task.
  const extra = !!app && !website && app !== expected && correction(scope.text) == null
    && scope.opens.has(expected) && !scope.inUse?.has(app);
  if (expected && expected !== app && !extra) throw new Error('Superseded. Do not retry the previous action.');
  const key = (extra && app) || expected || (again && scope.replacedBy) || JSON.stringify([target, input.app]);
  if (scope.opens.has(key)) return scope.opens.get(key);
  // Reserve before dispatch. A second call id can be a retranscription or a
  // provider retry; an ambiguous effect is never replayed automatically.
  const work = Promise.resolve().then(() => {
    scope.controller.signal.throwIfAborted();
    return execute(input);
  });
  scope.opens.set(key, work);
  return work;
}

export function classicRequests() {
  let serial = 0;
  const pending = new Set();
  // The words of the work that was cut off, until the next request arrives.
  // Push-to-talk cancels when they start speaking, before that request exists.
  let cut = null;
  function cancel() {
    for (const req of pending) {
      req.controller.abort();
      if (req.text) cut = `${cut ?? ''} ${req.text}`;
    }
    pending.clear();
  }
  return {
    cancel,
    accept(text, interrupt) {
      const replacement = correction(text);
      if (replacement !== null) {
        const duplicate = [...pending].find(r => correction(r.text) === replacement && !r.controller.signal.aborted);
        if (duplicate) return null;
      }
      if (interrupt || replacement !== null) cancel();
      const req = requestScope(++serial, text);
      if (text && cut !== null) {
        // The conversation still holds the unfinished task, so the model could
        // carry it on under this request.
        if (!adds(text)) {
          req.inUse = namedApps(cut);
          const app = directOpen(text) ?? wantsApp(text, req.inUse);
          if (app) { req.replacedBy = app; req.openOnly = onlyOpens(text, app); }
          req.note = 'I cut off the previous request with this message. It is cancelled: do only what this message asks and do not resume the unfinished steps.';
        }
        cut = null;
      }
      pending.add(req);
      return req;
    },
    // Retries share the original identity, signal and effect reservations.
    run(req, attempt) {
      return classicContext.run(req, async () => {
        let retry = null;
        do {
          if (req.controller.signal.aborted) return;
          retry = await attempt(retry);
        } while (retry);
      });
    },
    finish(req) { pending.delete(req); },
  };
}
