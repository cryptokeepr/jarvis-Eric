// A Live call as Jarvis runs it: the glue between the Live brain (livebrain.mjs) and the rest of the app. A tap of the
// talk chord opens or hangs up the call (toggle), the helper's mic frames go in (pcm), her voice goes to the overlay's
// player as speech chunks, cutting in stops it at once, captions become bubbles (yours in the listening bubble, hers
// as a reply in the agent stream, the same one Classic uses), and the tool tags show as in Classic. A failure hangs up
// and shows one card offering Classic. Overlay messages (through ui):
//   {kind:'live', state, hint}  connecting | listening | thinking | closed; hint: the listening bubble's words
//   {kind:'live', heard}        what they're saying, so far
//   {kind:'live', turn:true}    she's answering: the listening bubble makes way for her reply
// The helper hears {type:'live_capture', on} (through send) to start and stop the call's mic. `mode` says who the
// call is with (Gemini, or Fish Audio: fishlive.mjs).
import { toolLog } from './safety.mjs';

const ERRORS = {
  key: 'Live mode needs a Gemini key. Add one on the Speaking page in Settings, or switch to Classic.',
  quota: 'Gemini Live is out of quota for now. Switch to Classic to keep talking?',
  network: "I couldn't reach Gemini Live. Check the internet, or switch to Classic.",
  dropped: 'The Live call dropped. Switch to Classic to keep talking?',
  mic: "I can't use the microphone for the Live call. Switch to Classic?",
  mic_permission: "macOS isn't letting me use the microphone for the Live call. Turn on Jarvis in the Privacy settings I just opened, or switch to Classic.",
};
export const liveErrorText = (reason) => ERRORS[reason] ?? ERRORS.dropped;
const LIVE_CALL = { errorText: liveErrorText };
export const SWITCH_TO_CLASSIC = 'Switch to Classic';
// ponytail: how long held draw marks wait for her voice before drawing anyway (a walkthrough step waiting for a click
// gets no voice until after it). A guess: needs a calibration pass on a real call, with a real mic and speakers.
export const DRAW_HOLD_MS = 5000;
// ponytail: cutting in on her locally (story 10). Mic loudness (RMS, fraction of full scale) held this long while her
// reply plays stops it before Gemini's `interrupted` arrives. A guess: needs a real-mic calibration pass by Eric (echo
// cancellation leaves some of her own voice in; too low and she cuts herself off, too high and she talks over him).
export const CUT_IN = { rms: 0.04, holdMs: 150 };
// After a hang-up the wake word waits until her voice sent so far has had time to play, plus this long, so her goodbye
// ("Very good, Jarvis signing off") can't open a new call.
export const WAKE_SETTLE_MS = 1000;
// The step trail goes this long after she stops, if she doesn't go on: between two steps of one request the server says
// she's done, and she carries on by herself a second or two later when a tool's answer reached her mid-sentence.
export const TRAIL_REST_MS = 3000;
// A hung-up call gets a memory pass only when he said at least this many characters in it.
export const MIN_LEARN_CHARS = 20;

// A call nobody talks in hangs itself up (mode's idleSecs). Someone talking, or a tool at work, keeps it open, but not for
// longer than this without anything new: that's a TV, or a tool that hangs. A tool waiting for his yes isn't at work.
export const LONGEST_BUSY_MS = 5 * 60000;
// Word that they started talking comes a second or more after they did. If the mic heard something this loud (RMS, fraction
// of full scale) just before the hang-up, it waits this much longer, once.
const LOUD = 0.015, LOUD_MS = 2500, GRACE_MS = 4000;

// RMS of a base64 16 kHz s16le mono frame, as a fraction of full scale, and its length in ms.
const frameLevel = (data) => {
  const b = Buffer.from(data, 'base64'), n = b.length >> 1;
  let sum = 0;
  for (let i = 0; i < n; i++) { const v = b.readInt16LE(i * 2) / 32768; sum += v * v; }
  return { rms: n ? Math.sqrt(sum / n) : 0, ms: n / 16 };
};

/**
 * makeBrain(emit): a Live brain for one call (async: the key is looked up first). ask: the app's yes/no card.
 * toClassic: switches the voice mode to Classic. anim(name): a tool's tag, as Classic shows it. hangUpHint: how to hang
 * up, for the listening bubble (a value or a function). newTurn: each of their turns in the call starts a new request,
 * the way Classic starts one per message (per-turn Allows, freshness and the hold after send_agent). onEnd(messages,
 * why): at hang-up, what was said in the call as conversation messages (brain.mjs transcript's shape: his words, hers,
 * the tools and what they returned), for the memory pass Classic runs when a conversation ends; only when he said
 * enough (MIN_LEARN_CHARS). startedAt: when the call began. When the app quits, onQuit(messages, startedAt) instead: a
 * pass would be cut off, so they are only kept for the next launch.
 * asking(): how many yes/no questions are open: the tools behind them are waiting for him, so a silence still ends the call.
 * mode(): who the next call is with, read as it opens: { errorText(reason), log (added to live_start and live_end), cutIn (null: only the
 * server says he cut in), idleSecs (a value or a function: how long a silence hangs it up; none: never) }. onIdle: it did.
 * trail: the step trail (trail.mjs). Here it ticks as tools finish, and goes when the request or the call is over.
 */
const NO_TRAIL = { on: false, error() {}, settle() {}, cut() {}, end() {}, gone() {} };
export function createLiveCall({ makeBrain, ui, send, ask, toClassic, anim = () => null, hangUpHint = '', newTurn = () => {}, log = () => {}, inkStarted = () => {}, onEnd = () => {}, onQuit = () => {}, asking = () => 0, holdMs = DRAW_HOLD_MS, cutIn = CUT_IN, now = Date.now, mode = () => null, onIdle = () => {}, longest = LONGEST_BUSY_MS, trail = NO_TRAIL, restMs = TRAIL_REST_MS }) {
  let kind = LIVE_CALL;
  // The silence so far: activeAt is when something last happened, talking: the server says they are, now.
  let idleTimer = null, activeAt = 0, talking = false, loudAt = 0, graceTill = 0;
  const working = new Map(); // the tools running: id → name
  // For the memory pass: a tool cut off leaves no answer, and what was only asked for was then remembered as done.
  const cutOff = (name) => ({ role: 'tool', content: [{ content: `${name} was cancelled before it finished: it isn't known to be done.`, isError: true }] });
  let asked = 0; // yes/no questions open: each holds one of them. A new one, or an answer, starts the silence over.
  const touch = () => { activeAt = now(); graceTill = 0; };
  function watchIdle() {
    clearTimeout(idleTimer);
    const secs = typeof kind.idleSecs === 'function' ? kind.idleSecs() : kind.idleSecs;
    if (!brain || !secs) return;
    const at = now(), open = asking();
    if (open !== asked) { asked = open; touch(); }
    let left = Math.max(activeAt, playEnd) + (talking || working.size > open ? longest : secs * 1000) - at;
    if (left <= 0 && !talking && at - loudAt < LOUD_MS) graceTill ||= at + GRACE_MS;
    if (graceTill) left = graceTill - at;
    if (left > 0) idleTimer = setTimeout(watchIdle, Math.min(left, 1000)); // often enough to notice a new setting
    else if (hangUp('idle')) onIdle();
  }
  let brain = null, call = 0, capturing = false, opening = false;
  let ready = false, pending = []; // ready: the call is up; pending: crops waiting for it
  let turn = null; // her reply on screen: { shown, speech }
  let request; // the request their turn started (newTurn's), for the log
  let speechId = null; // the reply audio playing now
  let playEnd = 0, wakeAfter = 0; // when her voice received so far ends playing; no wake opens a call before wakeAfter
  let cutId = null, loudMs = 0; // cutId: the reply he cut in on (its late audio is dropped); loudMs: how long he's been loud
  // draw in the call: its lines are said by her after the tool answers, so its overlay segments are held here (by
  // tool call id) and released when her voice after that answer starts. answered: the answer went out.
  const held = new Map(); // id → { segs: [ui message], answered, timer }
  // The call's words, for the memory pass at hang-up. A caption is the whole turn so far; kept: how much of it is in
  // messages already (a tool call keeps his words up to it, so his turn comes before the tool it led to).
  let startedAt = 0, messages = [], words = { user: { text: '', kept: 0 }, jarvis: { text: '', kept: 0 } };
  const keep = (who) => {
    const w = words[who], t = w.text.slice(w.kept).trim();
    w.kept = w.text.length;
    if (t) messages.push(who === 'user' ? { role: 'user', content: t } : { role: 'assistant', content: [{ type: 'text', text: t }] });
  };
  const keepAll = () => { keep('user'); keep('jarvis'); };
  const turnDone = (who) => { keep(who); words[who] = { text: '', kept: 0 }; };
  const release = (id, voiced) => {
    const h = held.get(id);
    if (!h) return;
    held.delete(id); clearTimeout(h.timer);
    for (const m of h.segs) ui(voiced ? m : { ...m, e: { ...m.e, beats: m.e.beats.map((b) => ({ ...b, voiced: false })) } });
  };
  const flushDraws = () => { for (const id of [...held.keys()]) release(id, false); };
  const holdTimer = (id) => { const h = held.get(id); clearTimeout(h.timer); h.timer = setTimeout(() => release(id, false), holdMs); };

  // listening: she's done talking, by the server; resting: and nothing runs, so the request is over unless she goes on;
  // went: a tool of this group succeeded; failed: the tools that failed and haven't worked since (name → its error).
  let listening = false, resting = null, went = false;
  const failed = new Map();
  const stirred = () => { clearTimeout(resting); resting = null; };
  const requestOver = () => { stirred(); if (trail.on) { for (const why of failed.values()) trail.error(why); trail.end(); } failed.clear(); };
  const others = () => [...working.values()].some((n) => n !== 'plan_steps');
  // She marks the next part: the one before is behind her.
  const movedOn = () => { if (others()) return; failed.clear(); trail.settle(); };
  const rest = (ms = restMs) => { stirred(); if (trail.on && !working.size) { resting = setTimeout(requestOver, ms); resting.unref?.(); } };
  // A tool ended. Tools run side by side, so the part being done is settled by the last of them; it failed only if
  // none of them worked. Some did and some didn't: it stays open until what failed works, or the request is over.
  function trailStep({ name, ok, output }) {
    if (name === 'plan_steps') return;
    if (!ok && output == null) { trail.cut(); if (listening) rest(); return; }
    if (ok) { went = true; failed.delete(name); } else if (!/^Unknown tool\b/.test(output)) failed.set(name, output);
    if (others()) return;
    if (!went) { for (const why of failed.values()) trail.error(why); failed.clear(); }
    if (!failed.size) trail.settle();
    went = false;
    if (listening) rest(5 * restMs); // she has its answer to talk about first
  }

  const capture = (on) => { if (capturing !== on) { capturing = on; send({ type: 'live_capture', on }); } };
  const startTurn = () => {
    if (turn) return;
    turn = { shown: '', speech: speechId };
    ui({ kind: 'live', turn: true });
    ui({ kind: 'agent', e: { type: 'start' } });
  };
  const endTurn = () => {
    if (!turn) return;
    ui({ kind: 'agent', e: { type: 'done', speech: turn.speech ?? undefined } });
    turn = null;
  };
  const closed = () => {
    clearTimeout(idleTimer);
    stirred(); listening = went = false; failed.clear(); trail.gone();
    flushDraws();
    ready = false; pending = [];
    capture(false);
    ui({ kind: 'speech', stop: true });
    endTurn();
    speechId = null;
    ui({ kind: 'live', state: 'closed' });
  };

  function onEvent(me, e) {
    if (me !== call) return; // a call already hung up
    touch();
    switch (e.type) {
      case 'turn':
        stats.turns++;
        if (resting) requestOver(); // a new request: the last one's list doesn't stay for it
        request = newTurn();
        return;
      case 'state':
        if (e.state === 'closed') return; // closed() runs once, from hangUp or the error
        listening = e.state === 'listening';
        if (listening) rest(); else stirred();
        if (e.state !== 'connecting') { ready = true; for (const [d, m] of pending.splice(0)) brain?.pushImage(d, m); }
        if (e.state === 'listening') { capture(true); flushDraws(); if (turn && !speechId) endTurn(); }
        if (e.state !== 'speaking') ui({ kind: 'live', state: e.state, hint: e.state === 'listening' ? `Live · Listening… ${typeof hangUpHint === 'function' ? hangUpHint() : hangUpHint}`.trim() : undefined });
        return;
      case 'audio':
        stats.voice++;
        if (e.id === cutId) return;
        for (const [id, h] of [...held]) if (h.answered) release(id, true);
        speechId = e.id;
        playEnd = Math.max(playEnd, now()) + (Buffer.byteLength(e.pcm ?? '', 'base64') / 2 / (e.rate || 24000)) * 1000;
        if (turn) turn.speech ??= e.id;
        ui({ kind: 'speech', id: e.id, rate: e.rate, pcm: e.pcm });
        return;
      case 'audioEnd':
        flushDraws();
        ui({ kind: 'speech', id: e.id, end: true });
        if (speechId === e.id) speechId = null;
        return;
      case 'interrupted':
        turnDone('jarvis'); // her half-said reply
        flushDraws();
        ui({ kind: 'speech', stop: true });
        speechId = null;
        endTurn();
        return;
      case 'caption':
        words[e.who === 'user' ? 'user' : 'jarvis'].text = e.text;
        if (e.done) turnDone(e.who === 'user' ? 'user' : 'jarvis');
        if (e.who === 'user') stats.heard = Math.max(stats.heard, e.text.length);
        if (e.who === 'user') { if (!e.done && !e.late) ui({ kind: 'live', heard: e.text }); return; }
        startTurn();
        if (e.text.length > turn.shown.length && e.text.startsWith(turn.shown)) {
          ui({ kind: 'agent', e: { type: 'text', text: e.text.slice(turn.shown.length) } });
          turn.shown = e.text;
        }
        // Which language it was in, never the words.
        if (e.done) { const n = (re) => e.text.match(re)?.length ?? 0; log('live_reply', { arabic: n(/\p{Script=Arabic}/gu), latin: n(/\p{Script=Latin}/gu) }); endTurn(); }
        return;
      case 'model': log('live_model', { model: e.model, why: e.why }); return;
      case 'relanguage':
      case 'refused':
        log(`live_${e.type}`, { code: e.code, what: e.what });
        return;
      case 'replacement':
        request = newTurn();
        log('live_replacement', { turn: request, requestId: e.requestId });
        return;
      case 'cancelled':
      case 'dispatch':
      case 'skipped':
        log(e.type === 'cancelled' ? 'live_cancel' : 'live_' + e.type, { id: e.id, requestId: e.requestId, cause: e.cause });
        return;
      case 'tool':
        if (e.name === 'plan_steps' && e.args?.now?.length) movedOn();
        working.set(e.id, e.name); stirred();
        log('tool', toolLog({ turn: request, id: e.id, name: e.name, args: e.args }));
        keepAll();
        messages.push({ role: 'assistant', content: [{ type: 'tool_call', name: e.name, args: e.args }] });
        startTurn();
        ui({ kind: 'agent', e: { type: 'tool', id: e.id, anim: anim(e.name) } });
        return;
      case 'toolEnd':
        working.delete(e.id); trailStep(e);
        messages.push(!e.ok && e.output == null ? cutOff(e.name) : { role: 'tool', content: [{ content: String(e.output ?? ''), isError: !e.ok }] });
        // Cancelled or failed: what it held never draws (a cancelled drawing is taken off the overlay).
        if (held.has(e.id)) { if (e.ok) { held.get(e.id).answered = true; holdTimer(e.id); } else { clearTimeout(held.get(e.id).timer); held.delete(e.id); } }
        ui({ kind: 'agent', e: { type: 'tool_end', id: e.id, isError: !e.ok } });
        return;
      case 'speech':
        talking = e.on;
        return;
      case 'error':
        fail(e.reason, e.message);
    }
  }

  // A call still being made: dropped before it opens (whatever it makes is stopped), and its crops with it.
  const dropOpening = () => { opening = false; call++; pending = []; ui({ kind: 'live', state: 'closed' }); };

  // What each call heard, for the log (no words, only counts and levels): mic seconds and level, Gemini's turns,
  // how many characters it transcribed from him, and how many chunks of her voice came back.
  const newStats = () => ({ ms: 0, sq: 0, peak: 0, turns: 0, heard: 0, voice: 0 });
  let stats = newStats();
  const callStats = () => ({ micSecs: +(stats.ms / 1000).toFixed(1), micRms: +(stats.ms ? Math.sqrt(stats.sq / stats.ms) : 0).toFixed(4),
    micPeak: +stats.peak.toFixed(4), turns: stats.turns, heardChars: stats.heard, voiceChunks: stats.voice });

  function hangUp(why = 'tap') {
    if (opening) { dropOpening(); return true; }
    if (!brain) return false;
    const b = brain, open = [...working.values()];
    brain = null; call++;
    b.stop();
    wakeAfter = Math.max(now(), playEnd) + WAKE_SETTLE_MS;
    closed();
    log('live_end', { why, ...callStats(), ...(kind.log ? { ...kind.log, secs: Math.round((now() - startedAt) / 1000) } : {}) });
    keepAll();
    messages.push(...open.map(cutOff));
    const said = messages; messages = [];
    // Quitting cuts a pass off at exit (maybe after forgetting a fact, before adding its replacement); a call where he
    // said under ~20 characters ("Hey", "Stop") has nothing to learn.
    const heard = said.filter((m) => m.role === 'user').reduce((n, m) => n + m.content.length, 0);
    if (heard < MIN_LEARN_CHARS) return true;
    if (why === 'quit') onQuit(said, startedAt);
    else {
      try { Promise.resolve(onEnd(said, why, startedAt)).catch((err) => console.error('[live] memory pass', err?.message)); } catch (err) { console.error('[live] memory pass', err?.message); }
    }
    return true;
  }

  async function fail(reason, message) {
    if (brain) { hangUp(reason); log('live_error', { reason, message: String(message ?? '').slice(0, 200) }); }
    const yes = await ask({ placeholder: kind.errorText(reason), choices: [SWITCH_TO_CLASSIC, 'Not now'] });
    if (yes) toClassic();
  }

  return {
    get open() { return !!brain || opening; },
    /** Whether a wake word may open a call now: none is open, and her last voice has had time to play out. */
    wakeOk() { return !brain && !opening && now() >= wakeAfter; },
    /** Opens the call, or hangs up the open one. */
    async toggle() {
      if (brain) return hangUp('tap');
      if (opening) return hangUp('tap');
      const me = ++call;
      opening = true;
      kind = { ...LIVE_CALL, ...mode() };
      trail.gone(); // one a Classic request left up
      ui({ kind: 'live', state: 'connecting', hint: 'Live · Connecting…' });
      let b;
      try { b = await makeBrain((e) => onEvent(me, e)); } catch (err) {
        if (me !== call) return;
        dropOpening();
        return fail('network', err?.message);
      }
      if (me !== call) return b.stop(); // hung up (a mode switch, sleep) while it was being made
      opening = false;
      brain = b;
      stats = newStats();
      startedAt = now();
      talking = false; loudAt = 0; working.clear(); touch(); watchIdle();
      messages = []; words = { user: { text: '', kept: 0 }, jarvis: { text: '', kept: 0 } };
      log('live_start', { ...kind.log });
      await b.start();
    },
    hangUp,
    /** A problem outside the call itself (the helper's mic): hang up and show the card. */
    fail,
    pcm(data) {
      if (!brain) return;
      brain.pushAudio(data);
      const { rms, ms } = frameLevel(data);
      stats.ms += ms; stats.sq += rms * rms * ms; stats.peak = Math.max(stats.peak, rms);
      if (rms >= LOUD) loudAt = now();
      if (!speechId || kind.cutIn === null) { loudMs = 0; return; }
      loudMs = rms >= cutIn.rms ? loudMs + ms : 0;
      if (loudMs < cutIn.holdMs) return;
      // He's talking over her: stop her now; Gemini's `interrupted` follows and ends the turn.
      loudMs = 0; cutId = speechId; speechId = null;
      ui({ kind: 'speech', stop: true });
    },
    pushImage(data, mimeType) { brain?.pushImage(data, mimeType); },
    /** A crop for the call: straight in when it is up, held until it is listening while it connects, and it opens a call when there is none. */
    async look(data, mimeType) {
      pending.push([data, mimeType]);
      if (!brain && !opening) await this.toggle();
      if (brain && ready) for (const [d, m] of pending.splice(0)) brain.pushImage(d, m);
    },
    /** draw's speak() while the call is open: the line is said by her after the tool answers ('later'). */
    say: () => (brain ? 'later' : false),
    /**
     * draw's overlay messages while the call is open: a segment is held until her voice for it (true: held). The tool
     * is told it started, so it answers and she can say the lines.
     */
    holdDraw(m) {
      if (!brain || m?.kind !== 'agent' || m.e?.type !== 'draw') return false;
      const { id, seg } = m.e;
      if (!held.has(id)) held.set(id, { segs: [], answered: false, timer: null });
      held.get(id).segs.push(m);
      holdTimer(id);
      setImmediate(() => inkStarted(id, seg)); // after draw starts waiting for it
      return true;
    },
    /** Busy: a call is open and something is going on in it (she's talking or thinking, or a tool runs). */
    busy: () => !!brain && !brain.quiet(),
    /** What they said in this call so far, a piece per turn or tool call. */
    words: () => (brain ? messages.filter((m) => m.role === 'user').map((m) => m.content) : []),
    /** The reply language changed: the open call takes it up at its next quiet moment. */
    refresh() { brain?.refresh?.(); },
    /** A background agent's news for the open call; false when there's no call to take it. */
    news(text) { if (!brain) return false; brain.news(text); return true; },
  };
}

/**
 * Holding the highlight keys (⌃⌘) in Live (the voice helper's live_open): open the call right away, so she listens
 * while the circle is drawn. quiet runs first, to stop a Classic reply. An open call is left as it is (a hold never
 * hangs up). True: a call was opened.
 */
export async function openForHighlight(call, { quiet = () => {} } = {}) {
  if (call.open) { heldOpen.delete(call); return false; }
  heldOpen.add(call);
  quiet();
  await call.toggle();
  return true;
}

// The calls the latest highlight hold opened (openForHighlight), so a shortcut caught later hangs up only those.
const heldOpen = new WeakSet();

/**
 * The highlight hold was a shortcut after all (a slow ⌃⌘Q, a ⌃⌘-click; the voice helper's live_cancel): hang up the
 * call that hold opened, even while it's still connecting. A call that was already open is left alone. True: hung up.
 */
export function cancelHighlightOpen(call) {
  if (!heldOpen.has(call)) return false;
  heldOpen.delete(call);
  return call.hangUp('shortcut');
}

/**
 * A circle drawn with the highlight keys in a call (the voice helper's live_look): the circled shot goes in as a look, the
 * same as ⌃⌥A's crop, so it opens a call when there is none. prepare/read/remove: the file steps (sidekick passes
 * fitImage and node:fs); the file is the helper's temp shot and is removed either way. quiet: run before a call opens,
 * to stop a Classic reply still streaming or speaking. False: no area to look at.
 */
export async function lookAtArea(call, area, { prepare = async () => {}, read, remove = () => {}, quiet = () => {} }) {
  const file = area?.file;
  if (typeof file !== 'string' || !file) return false;
  try {
    if (!call.open) quiet(); // opening a call: stop a Classic reply first, the same as a tap of the talk chord
    await prepare(file);
    await call.look(await read(file), 'image/png');
    return true;
  } finally { remove(file); }
}
