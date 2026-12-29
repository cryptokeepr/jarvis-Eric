// One speech-to-speech call over the OpenAI Realtime protocol (GA event names), at whatever address it is given: Fish
// Realtime today (fishlive.mjs), any server that speaks it later. Mic audio goes in as 16 kHz PCM, the reply's voice comes
// back as 24 kHz PCM, and the server decides when you've stopped and when you cut in. One connection is one
// conversation: a drop ends the call. Reported through emit(), in live.mjs's words so livebrain.mjs and livecall.mjs take either:
//   {type:'state', state}          connecting | listening | thinking | speaking | closed
//   {type:'turn'}                  they finished saying something new (its words follow, up to a second later)
//   {type:'speech', on}            they started or stopped talking
//   {type:'audio', id, rate, pcm}  a chunk of the reply's voice (base64 PCM16 mono); one id per reply
//   {type:'audioEnd', id}          that reply's audio is all here
//   {type:'caption', who, text, done, late}  who: user | jarvis; text is the whole turn so far (theirs with done: only
//                                  what was just written down); late: the reply to it is already on screen
//   {type:'toolCall', calls}       [{id, name, args}]; answer with respond(), or dropped() for one that was cancelled
//   {type:'interrupted'}           you cut in: stop playback now
//   {type:'session', session}      the settings the server says are in force
//   {type:'error', reason, message}  reason: nokey | key | scope | quota | busy | network | dropped; the call is over
import http from 'node:http';
import https from 'node:https';
import { randomBytes } from 'node:crypto';
import { val } from './live.mjs';

export const RT_IN_RATE = 16000;
export const RT_OUT_RATE = 24000;
// The mic makes about 43 KB of messages a second. This much waiting to go out (over 4 s) means the line is dead, which
// a socket can take minutes to notice by itself.
export const STALLED_BYTES = 200_000;
// A tool starts once the words that asked for it are written down (the tools check them), or after this long without them.
const WORDS_MS = 2500;
// The server gives up on a tool after 120 s. One slower than this is answered with "still running", and its result follows
// as a message.
export const STILL_MS = 100_000;
const RESULT_CHARS = 60_000; // one message may be 240 KB

// Why a call was refused or ended, from the HTTP status of the handshake, a close code or an error event's code.
const BY_STATUS = { 401: 'key', 402: 'quota', 403: 'scope', 429: 'busy' };
const BY_CODE = { 1012: 'busy', 4002: 'quota', no_free_session: 'busy', atd_unavailable: 'busy' };
const reasonOf = (status) => BY_STATUS[status] ?? (status >= 500 ? 'busy' : 'network');

/**
 * Why the server turned the handshake down. A WebSocket doesn't say (its error has no status), so the same request is made
 * once more by hand. Never throws. { status: null (no answer) | the HTTP status, code }; 101: it would be let in now.
 */
export function refusal(url, headers, { timeout = 6000 } = {}) {
  return new Promise((resolve) => {
    const u = new URL(url.replace(/^ws/, 'http'));
    const done = (status, code = '') => { resolve({ status, code: String(code).slice(0, 80) }); req.destroy(); };
    const req = (u.protocol === 'https:' ? https : http).request(u, { timeout, headers: { ...headers, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64') } });
    req.on('response', (r) => done(r.statusCode, r.headers['x-fish-error-code']));
    req.on('upgrade', (r, socket) => { socket.destroy(); done(101); });
    req.on('timeout', () => done(null));
    req.on('error', () => done(null));
    req.end();
  });
}

/**
 * url and headers: where to connect and as whom. session: the session.update to send (a value or a function, read again
 * by update()). WebSocketImpl takes (url, { headers }), as Node's own does.
 */
export function createRealtime({ emit, url, headers = {}, session, WebSocketImpl = globalThis.WebSocket, whyRefused = refusal, connectMs = 15000, wordsMs = WORDS_MS, stillMs = STILL_MS }) {
  let ws = null, gen = 0, ready = false, timer = null, lastCode = null;
  let reply = null; // the reply being given: { id, said, voiced }
  let heard = '', answered = true; // their words since the last reply; answered: a reply came, so the next words are a new turn
  let talking = false, wording = null, calls = []; // wording: the timer while their words are being written down; calls: tools waiting for them
  const owed = new Map(); // tool calls without an answer yet: id → { name, timer }
  const overdue = new Map(); // answered with "still running": id → name
  let notes = []; // messages for a quiet moment
  const rt = { state: 'closed' };
  const setState = (s) => { if (rt.state !== s) { rt.state = s; emit({ type: 'state', state: s }); tell(); } };
  const send = (m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
  // A message in the conversation, answered out loud.
  const tell = () => {
    while (notes.length && ready && rt.state === 'listening' && !talking && !owed.size) {
      send({ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: notes.shift() }] } });
      send({ type: 'response.create' });
      setState('thinking');
    }
  };
  const result = (id, output) => send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: id, output: String(output).slice(0, RESULT_CHARS) } });
  const runCalls = () => {
    clearTimeout(wording); wording = null;
    if (calls.length) emit({ type: 'toolCall', calls: calls.splice(0) });
  };
  const hangUp = () => {
    gen++; ready = false; reply = null; heard = ''; answered = true; talking = false; calls = []; notes = [];
    clearTimeout(timer); clearTimeout(wording); wording = null;
    for (const o of owed.values()) clearTimeout(o.timer);
    owed.clear(); overdue.clear();
    const s = ws; ws = null;
    try { s?.close(1000); } catch { /* already closed */ }
  };
  const fail = (reason, message) => { hangUp(); emit({ type: 'error', reason, message: String(message || reason) }); setState('closed'); };
  const endReply = () => {
    const r = reply; reply = null;
    if (!r) return;
    if (r.said) emit({ type: 'caption', who: 'jarvis', text: r.said, done: true });
    if (r.voiced) emit({ type: 'audioEnd', id: r.id });
  };

  function onEvent(m) {
    const id = m.response_id ?? m.response?.id;
    switch (m.type) {
      case 'session.created':
        send({ type: 'session.update', session: val(session) });
        return;
      case 'session.updated':
        emit({ type: 'session', session: m.session ?? {} });
        if (!ready) { ready = true; clearTimeout(timer); setState('listening'); }
        return;
      case 'input_audio_buffer.speech_started':
        talking = true;
        emit({ type: 'speech', on: true });
        // What still arrives of the reply they cut off is no longer `reply`, so it is dropped below.
        if (reply) { reply = null; emit({ type: 'interrupted' }); }
        setState('listening');
        return;
      case 'input_audio_buffer.speech_stopped':
        talking = false;
        emit({ type: 'speech', on: false });
        if (answered) { answered = false; heard = ''; emit({ type: 'turn' }); }
        clearTimeout(wording); wording = setTimeout(runCalls, wordsMs);
        setState('thinking');
        return;
      case 'response.created':
        endReply();
        answered = true;
        reply = { id, said: '', voiced: false };
        return;
      case 'response.function_call_arguments.done': {
        if (!m.call_id || owed.has(m.call_id)) return;
        let args; try { args = JSON.parse(m.arguments || '{}'); } catch { args = {}; } // the tool says what's missing
        const call = { id: m.call_id, name: m.name, args };
        owed.set(call.id, { name: call.name, timer: setTimeout(() => {
          owed.delete(call.id); overdue.set(call.id, call.name);
          result(call.id, "Still running. It isn't done: tell them it is taking a while. You'll get the result in a message when it's ready.");
        }, stillMs) });
        calls.push(call);
        // Calls made together start together: what else this message burst holds comes first.
        if (!wording) wording = setTimeout(runCalls, 0);
        return;
      }
      case 'response.output_audio_transcript.delta':
        if (reply?.id !== id || !m.delta) return;
        reply.said += m.delta;
        emit({ type: 'caption', who: 'jarvis', text: reply.said, done: false });
        return;
      case 'response.output_audio.delta':
        if (reply?.id !== id || !m.delta) return;
        reply.voiced = true;
        setState('speaking');
        emit({ type: 'audio', id, rate: RT_OUT_RATE, pcm: m.delta });
        return;
      case 'response.done':
        if (reply?.id !== id) return;
        endReply();
        setState(owed.size && !talking ? 'thinking' : 'listening');
        return;
      case 'conversation.item.input_audio_transcription.completed': {
        const text = String(m.transcript ?? '').trim();
        if (text) {
          heard = `${heard} ${text}`.trim();
          emit({ type: 'caption', who: 'user', text: heard, done: false, late: !!reply?.said });
          emit({ type: 'caption', who: 'user', text, done: true });
        }
        if (wording && !talking) runCalls();
        return;
      }
      case 'error':
        lastCode = m.error?.code ?? null;
        if (!ready) fail(BY_CODE[lastCode] ?? 'dropped', m.error?.message || lastCode);
        else emit({ type: 'refused', code: lastCode, what: 'event' }); // when it is fatal the server closes next
    }
  }

  async function onClose(g, e, at, hdrs) {
    if (ready) return fail(BY_CODE[e?.code] ?? BY_CODE[lastCode] ?? 'dropped', `closed (${e?.code ?? '?'}) ${lastCode ?? ''}`.trim());
    const known = BY_CODE[e?.code];
    if (known) return fail(known, `closed (${e.code})`);
    const why = await whyRefused(at, hdrs);
    if (g === gen) fail(reasonOf(why.status), `refused (${why.status ?? 'no answer'}) ${why.code}`.trim());
  }

  return Object.assign(rt, {
    async start() {
      if (rt.state !== 'closed') return;
      const g = ++gen, at = val(url), hdrs = val(headers);
      lastCode = null;
      setState('connecting');
      timer = setTimeout(() => { if (g === gen) fail('network', 'took too long to connect'); }, connectMs);
      let s;
      try { s = new WebSocketImpl(at, { headers: hdrs }); } catch (err) { return fail('network', err?.message); }
      ws = s;
      s.onmessage = (e) => {
        if (g !== gen) return;
        let m; try { m = JSON.parse(e.data); } catch { return; }
        onEvent(m);
      };
      s.onerror = () => {}; // a close always follows; that's where it's handled
      s.onclose = (e) => { if (g === gen) onClose(g, e, at, hdrs); };
    },
    stop() { if (rt.state === 'closed') return; hangUp(); setState('closed'); },
    /** Tool results: [{id, name, response}] with the ids from toolCall. The reply goes on once every call has one. */
    respond(results) {
      for (const { id, name, response } of results) {
        const text = response?.output != null && Object.keys(response).length === 1 ? response.output : JSON.stringify(response ?? {});
        if (overdue.delete(id)) { notes.push(`${name} has finished. Its result: ${text}`.slice(0, RESULT_CHARS)); continue; }
        if (!owed.has(id)) continue;
        clearTimeout(owed.get(id).timer); owed.delete(id);
        result(id, text);
      }
      tell();
    },
    /** A call that was cancelled: the server still needs an answer to it. */
    dropped(id) {
      overdue.delete(id);
      if (!owed.has(id)) return;
      clearTimeout(owed.get(id).timer); owed.delete(id);
      result(id, 'Cancelled: they asked for something else instead. Do not do it again or talk about it.');
      if (!owed.size && !reply && !talking && rt.state === 'thinking' && !wording) setState('listening');
    },
    /** Text to take in and answer, at the next quiet moment. */
    pushNote(text) { notes.push(String(text)); tell(); },
    /** The settings changed: sends them again, in the same conversation. */
    update() { if (ready) send({ type: 'session.update', session: val(session) }); },
    /** Mic audio: 16 kHz 16-bit mono PCM, as base64. */
    pushAudio(pcm) {
      if (!ready) return;
      if (ws.bufferedAmount > STALLED_BYTES) return fail('dropped', 'nothing is getting through');
      send({ type: 'input_audio_buffer.append', audio: pcm });
    },
  });
}
