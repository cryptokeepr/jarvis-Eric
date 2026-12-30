// A Live call with Fish Audio (fishlive.mjs over realtime.mjs, in the real livebrain.mjs and livecall.mjs), against a small
// Realtime server on this computer: what it sends, a turn, cutting in, tools (their words first, cancelled, slow, cut short),
// news, the hang-up after a silence (and the socket really closing), every way a call is refused or dropped, and the real
// sidekick.mjs keeping the pick over a restart. Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { createFishLine, FISH_CALL, fishNotes, realtimeTools } from '../fishlive.mjs';
import { createLiveBrain, liveDeclarations } from '../livebrain.mjs';
import { createLiveCall } from '../livecall.mjs';
import { STALLED_BYTES } from '../realtime.mjs';
import { liveIdle, liveProviderOf, setVoiceMode, voiceModeOf } from '../voicemode.mjs';

const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what, ms = 5000) => { for (const t0 = Date.now(); ;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`); await nap(5); } };

// The server: takes the handshake (or answers it with `status`), then says what the test tells it to.
async function realtimeServer() {
  const srv = { conns: [], status: 0, code: '', greet: { type: 'session.created', session: {} } };
  const server = http.createServer();
  server.on('upgrade', (req, socket) => {
    srv.auth = req.headers.authorization;
    socket.on('error', () => {});
    if (srv.status) return socket.end(`HTTP/1.1 ${srv.status} No\r\nx-fish-error-code: ${srv.code}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    const c = { got: [], closed: false, socket };
    const frame = (op, data) => { const n = data.length; const head = n < 126 ? Buffer.from([0x80 | op, n]) : Buffer.from([0x80 | op, 126, n >> 8, n & 255]); if (!socket.destroyed) socket.write(Buffer.concat([head, data])); };
    c.say = (m) => frame(1, Buffer.from(JSON.stringify(m)));
    c.close = (code) => { frame(8, Buffer.from([code >> 8, code & 255])); };
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`);
    let buf = Buffer.alloc(0);
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 6) {
        let n = buf[1] & 127, at = 2;
        if (n === 126) { n = buf.readUInt16BE(2); at = 4; }
        if (buf.length < at + 4 + n) return;
        const mask = buf.subarray(at, at + 4), body = Buffer.from(buf.subarray(at + 4, at + 4 + n)).map((b, i) => b ^ mask[i % 4]), op = buf[0] & 15;
        buf = buf.subarray(at + 4 + n);
        if (op === 8) { frame(8, body); socket.end(); } else if (op === 1) {
          const m = JSON.parse(body); c.got.push(m);
          if (m.type === 'session.update' && !srv.mute) c.say({ type: 'session.updated', session: m.session });
        }
      }
    });
    socket.on('close', () => { c.closed = true; });
    srv.conns.push(c);
    if (srv.greet) c.say(srv.greet);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  srv.url = `ws://127.0.0.1:${server.address().port}/v1/realtime?model=m`;
  srv.end = () => { for (const c of srv.conns) c.socket.destroy(); server.close(); };
  return srv;
}
const srv = await realtimeServer();
const provider = { url: srv.url, headers: (k) => ({ Authorization: `Bearer ${k}` }), session: ({ instructions, tools, voice, lang }) => ({ instructions, tools, lang, audio: { output: { voice } } }) };
const now = { voice: 'v1', lang: 'ar-SA', idle: 60 };

function setup({ key = 'k', answer = null, tools = [], longest, asking, ...opts } = {}) {
  const r = { uis: [], sends: [], asks: [], logs: [], learned: null, idled: 0, classic: 0 };
  r.call = createLiveCall({
    mode: () => ({ ...FISH_CALL, idleSecs: () => now.idle }), longest, asking,
    makeBrain: async (emit) => createLiveBrain({ line: createFishLine, emit, key, provider, tools, system: () => 'You are JARVIS.', voice: () => now.voice, replyLang: () => now.lang, ...opts }),
    ui: (m) => r.uis.push(m), send: (m) => r.sends.push(m), ask: async (o) => { r.asks.push(o); return answer; }, toClassic: () => { r.classic++; },
    log: (k, d) => r.logs.push([k, d]), onEnd: (m) => { r.learned = m; }, onIdle: () => { r.idled++; },
  });
  r.open = async () => { const n = srv.conns.length; await r.call.toggle(); await until(() => r.sends.at(-1)?.on, 'the mic'); return srv.conns[n]; };
  r.speech = () => r.uis.filter((m) => m.kind === 'speech');
  r.end = () => r.logs.find(([k]) => k === 'live_end')?.[1];
  return r;
}
const pcm = Buffer.alloc(640).toString('base64');
const loud = Buffer.from(Int16Array.from({ length: 1600 }, (_, i) => (i % 2 ? 20000 : -20000)).buffer).toString('base64');

const tool = (name, execute, parameters = z.object({})) => ({ name, description: `the ${name} tool`, parameters, execute });

{ // The setting, and what the model is told.
  const c = {};
  assert.equal(setVoiceMode(c, 'hyper'), false); assert.equal(voiceModeOf({ voiceMode: 'hyper' }), 'classic');
  assert.deepEqual([{}, { liveProvider: 'fish' }, { liveProvider: 'x' }].map(liveProviderOf), ['gemini', 'fish', 'gemini']);
  assert.deepEqual([liveIdle(120), liveIdle(undefined), liveIdle(0), liveIdle(1e9)], [120, 60, 60, 60], 'never without a limit');
  assert.match(fishNotes('ar'), /أبغى/); assert.doesNotMatch(fishNotes('en-US'), /أبغى/); assert.match(fishNotes(''), /read_window/);
  const t = realtimeTools(liveDeclarations([tool('open', null, z.object({ target: z.string() })), tool('take_screenshot')]));
  assert.deepEqual(t.map((x) => [x.type, x.name, x.parameters.type, x.parameters.required, '$schema' in x.parameters]), [['function', 'open', 'object', ['target'], false]], 'no pictures for a model that cannot see');
}
{ // What Fish is asked for: its own settings, through the real provider.
  let made;
  class Fake { constructor(url, o) { Object.assign(this, { url, o, readyState: 1, bufferedAmount: 0, sent: [] }); made = this; } send(m) { this.sent.push(JSON.parse(m)); } close() { this.readyState = 3; } }
  const out = [];
  const b = createLiveBrain({ line: createFishLine, emit: (e) => out.push(e), key: 'secret', system: 'You are Sarah.', tools: [tool('open')], voice: 'a'.repeat(32), replyLang: 'ar-SA', WebSocketImpl: Fake });
  await b.start();
  assert.equal(made.url, 'wss://api.fish.audio/v1/realtime?model=realtime-1-mini');
  assert.equal(made.o.headers.Authorization, 'Bearer secret');
  made.onmessage({ data: '{"type":"session.created"}' });
  const { session } = made.sent[0];
  assert.deepEqual(session.audio.input, { format: { type: 'audio/pcm', rate: 16000 }, turn_detection: { type: 'semantic_vad', eagerness: 'low' }, transcription: {} });
  assert.deepEqual(session.audio.output, { format: { type: 'audio/pcm', rate: 24000 }, voice: 'a'.repeat(32) });
  assert.deepEqual(session.fish, { language: 'ar', thinking: true, audio_lead_ms: 200 });
  assert.deepEqual(session.tools.map((t) => t.name), ['open']);
  for (const re of [/You are Sarah/, /live voice call/, /RESPOND IN ARABIC/, /أبغى/]) assert.match(session.instructions, re);
  // A line that lets nothing through is given up on instead of billing on in silence.
  made.onmessage({ data: JSON.stringify({ type: 'session.updated', session: { audio: { output: { voice: null } } } }) });
  assert.ok(out.some((e) => e.type === 'refused' && e.what === 'voice'), 'a voice it will not use is reported');
  made.bufferedAmount = STALLED_BYTES + 1;
  b.pushAudio(pcm);
  assert.equal(out.find((e) => e.type === 'error').reason, 'dropped');
  assert.equal(made.readyState, 3);
}
const says = { start: { type: 'input_audio_buffer.speech_started' }, stop: { type: 'input_audio_buffer.speech_stopped' }, make: { type: 'response.create' } };
const words = (transcript) => ({ type: 'conversation.item.input_audio_transcription.completed', transcript });
const calls = (id, name, args = {}) => ({ type: 'response.function_call_arguments.done', call_id: id, name, arguments: JSON.stringify(args) });
const reply = (id) => [{ type: 'response.created', response: { id } }, { type: 'response.done', response: { id } }];
const results = (c) => c.got.filter((m) => m.item?.type === 'function_call_output').map((m) => [m.item.call_id, m.item.output]);
{ // A tool: it waits for the words that asked for it, its result goes back, and the call is busy meanwhile.
  now.idle = 0.6;
  let go; const ran = [];
  const r = setup({ tools: [tool('web_search', (a, ctx) => { ran.push([a.q, ctx.said()]); return new Promise((ok) => { go = ok; }); }, z.object({ q: z.string() }))] }), c = await r.open();
  c.say(says.start); c.say(says.stop); c.say(reply('r1')[0]); c.say(calls('c1', 'web_search', { q: 'rain' })); c.say(reply('r1')[1]);
  await nap(80); assert.deepEqual(ran, [], 'not before the words');
  c.say(words('Will it rain in Riyadh today?'));
  await until(() => ran.length, 'the tool'); assert.deepEqual(ran, [['rain', 'Will it rain in Riyadh today?']]);
  await nap(900); assert.equal(r.call.open, true, 'a tool at work is not a silence'); assert.equal(r.call.busy(), true);
  assert.equal(r.call.news('An agent finished.'), true);
  go('Rain at five.');
  await until(() => results(c).length, 'the result'); assert.deepEqual(results(c), [['c1', 'Rain at five.']]);
  assert.ok(!c.got.some((m) => m.type === 'response.create'), 'news waits');
  for (const m of reply('r2')) c.say(m);
  await until(() => c.got.at(-1).type === 'response.create', 'the news'); assert.equal(c.got.at(-2).item.content[0].text, 'An agent finished.');
  now.idle = 60; r.call.hangUp('tap');
  assert.ok(r.learned.some((m) => m.role === 'tool'), 'learned from like any Live call');
  assert.equal(r.end().provider, 'fish'); assert.ok(!JSON.stringify(r.logs).includes('Riyadh'), 'no words in the log');
}
{ // No words come (a cough): the tool still runs. Cancelled ones and ones slower than the server waits are answered too.
  const acts = [], open = tool('open', (a, { signal }) => { acts.push(a.target); return a.target === 'Safari' ? new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('stopped')))) : `Opened ${a.target}`; }, z.object({ target: z.string() }));
  let slow; const search = tool('web_search', () => new Promise((ok) => { slow = ok; }));
  const r = setup({ tools: [open, search], wordsMs: 100, stillMs: 300 }), c = await r.open();
  c.say(says.start); c.say(says.stop); c.say(calls('a', 'open', { target: 'Safari' }));
  await until(() => acts.length, 'the tool without words');
  c.say(says.start); c.say(says.stop); c.say(words('No, open Calculator instead')); c.say(calls('b', 'open', { target: 'Calculator' }));
  await until(() => results(c).length === 2, 'both answers');
  assert.match(Object.fromEntries(results(c)).a, /^Cancelled/); assert.match(Object.fromEntries(results(c)).b, /Opened Calculator/);
  for (const m of reply('r1')) c.say(m);
  c.say(calls('s', 'web_search'));
  await until(() => results(c).length === 3, 'an answer in time'); assert.match(results(c)[2][1], /^Still running/);
  for (const m of reply('r2')) c.say(m);
  await nap(30); slow('Found it.');
  await until(() => c.got.at(-1).type === 'response.create', 'the late result'); assert.match(c.got.at(-2).item.content[0].text, /web_search has finished.*Found it\./);
  r.call.hangUp('tap');
}
{ // Said in two breaths before it answers: one turn, both parts. A picture from a tool is named as unseen.
  const said = [], see = tool('see_photo', (a, ctx) => { said.push(ctx.said()); return { content: [{ type: 'text', text: 'A photo.' }, { type: 'image', mediaType: 'image/png', data: 'AA' }] }; });
  const r = setup({ tools: [see] }), c = await r.open();
  c.say(says.start); c.say(says.stop); c.say(words('Have a good look at')); c.say(says.start); c.say(says.stop); c.say(words('this photo')); c.say(calls('p', 'see_photo'));
  await until(() => results(c).length, 'the result'); assert.deepEqual(said, ['Have a good look at this photo']); assert.match(results(c)[0][1], /can't see pictures/);
  assert.ok(!JSON.stringify(c.got).includes('image'));
  r.call.hangUp('tap');
  assert.deepEqual(r.learned?.filter((m) => m.role === 'user').map((m) => m.content), ['Have a good look at', 'this photo']);
}
{ // A turn: the mic goes in, the voice and words come out, cutting in stops it and what comes late is dropped.
  const r = setup(), c = await r.open();
  assert.equal(srv.auth, 'Bearer k');
  assert.ok(r.uis.some((m) => m.hint === 'Live · Connecting…') && r.uis.some((m) => /^Live · Listening/.test(m.hint ?? '')));
  r.call.pcm(pcm);
  await until(() => c.got.some((m) => m.type === 'input_audio_buffer.append' && m.audio === pcm), 'mic audio');
  c.say({ type: 'input_audio_buffer.speech_started' }); c.say({ type: 'input_audio_buffer.speech_stopped' });
  c.say({ type: 'response.created', response: { id: 'r1' } });
  c.say({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: 'هلا' });
  c.say({ type: 'response.output_audio.delta', response_id: 'r1', delta: 'AAAA' });
  await until(() => r.speech().some((m) => m.pcm), 'its voice');
  assert.deepEqual(r.speech().at(-1), { kind: 'speech', id: 'r1', rate: 24000, pcm: 'AAAA' });
  r.call.pcm(loud); r.call.pcm(loud);
  assert.ok(!r.speech().some((m) => m.stop), 'a noise alone does not stop it: the server says what is cutting in');
  c.say({ type: 'input_audio_buffer.speech_started' });
  await until(() => r.speech().some((m) => m.stop), 'the stop');
  const n = r.uis.length;
  c.say({ type: 'response.output_audio.delta', response_id: 'r1', delta: 'BBBB' });
  c.say({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: ' late' });
  c.say({ type: 'response.done', response: { id: 'r1', status: 'cancelled' } });
  c.say({ type: 'input_audio_buffer.speech_stopped' });
  c.say({ type: 'response.created', response: { id: 'r2' } });
  c.say({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'وش اسمك' });
  c.say({ type: 'response.output_audio.delta', response_id: 'r2', delta: 'CCCC' });
  c.say({ type: 'response.done', response: { id: 'r2', status: 'completed' } });
  await until(() => r.speech().some((m) => m.end && m.id === 'r2'), 'the second reply');
  assert.deepEqual(r.uis.slice(n).filter((m) => m.pcm).map((m) => m.pcm), ['CCCC'], 'nothing of the cut reply plays');
  assert.ok(!JSON.stringify(r.uis.slice(n)).includes('late'));
  assert.ok(r.uis.some((m) => m.heard === 'وش اسمك'));
  // New settings go to the same conversation, once it is quiet.
  Object.assign(now, { voice: 'v2', lang: 'en-US' }); r.call.refresh();
  const up = await until(() => c.got.filter((m) => m.type === 'session.update')[1], 'the update');
  assert.equal(up.session.audio.output.voice, 'v2'); assert.equal(up.session.lang, 'en-US');
  Object.assign(now, { voice: 'v1', lang: 'ar-SA' });
  r.call.hangUp('tap');
  await until(() => c.closed, 'the socket to close');
  assert.equal(r.sends.at(-1).on, false);
  assert.ok(!JSON.stringify(r.logs).includes('اسمك'), 'no words in the log');
}
{ // A silence hangs up and closes the socket; talking (theirs or its own) puts it off.
  now.idle = 0.6;
  const r = setup(), c = await r.open();
  c.say({ type: 'input_audio_buffer.speech_started' });
  await nap(900);
  assert.equal(r.call.open, true, 'still talking');
  c.say({ type: 'input_audio_buffer.speech_stopped' }); c.say({ type: 'response.created', response: { id: 'r' } });
  for (let i = 0; i < 6; i++) { await nap(150); c.say({ type: 'response.output_audio.delta', response_id: 'r', delta: 'AAAA' }); }
  assert.equal(r.call.open, true, 'it is still answering');
  c.say({ type: 'response.done', response: { id: 'r' } });
  await until(() => c.closed, 'the hang-up');
  assert.equal(r.call.open, false); assert.equal(r.end().why, 'idle'); assert.equal(r.idled, 1); assert.deepEqual(r.asks, [], 'not an error');
  // They start talking just before it would hang up, and the server is late to say so: it waits for that.
  const late = setup(), l = await late.open();
  late.call.pcm(loud);
  await nap(1100);
  assert.equal(late.call.open, true, 'not cut off as they start talking');
  l.say({ type: 'input_audio_buffer.speech_started' }); l.say({ type: 'input_audio_buffer.speech_stopped' });
  await nap(2600);
  await until(() => l.closed, 'the hang-up after it');
  // Talk that never ends (a TV) doesn't hold it open for ever.
  const tv = setup({ longest: 200 }), t = await tv.open();
  t.say({ type: 'input_audio_buffer.speech_started' });
  await until(() => t.closed, 'the TV call to end');
  // A tool at work holds it; one that only waits for a yes doesn't, but the question gets the whole silence to be answered.
  let open = 0, aborted = false;
  const asks = setup({ asking: () => open, tools: [tool('use_connection', (a, ctx) => new Promise((ok) => { ctx.signal.addEventListener('abort', () => { aborted = true; ok(''); }); }))] }), q = await asks.open();
  q.say(says.start); q.say(says.stop); q.say(reply('r1')[0]); q.say(calls('c1', 'use_connection', {})); q.say(reply('r1')[1]); q.say(words('Read those pages.'));
  await until(() => asks.logs.some(([k]) => k === 'tool'), 'the tool');
  await nap(1500); assert.equal(asks.call.open, true, 'at work');
  open = 1; const t0 = Date.now();
  await until(() => q.closed, 'the hang-up over the question');
  assert.ok(Date.now() - t0 >= 500, 'not the moment it is asked'); assert.equal(asks.end().why, 'idle'); assert.equal(aborted, true, 'what waited is cancelled');
  now.idle = 60;
}
{ // Each way it is refused or lost says its own reason, offers Classic and leaves nothing open.
  const refused = { 401: /didn't accept the key/, 402: /out of credit/, 403: /realtime:write/, 429: /busy/, 503: /busy/ };
  for (const [status, re] of Object.entries(refused)) {
    Object.assign(srv, { status: Number(status), code: status === '403' ? 'insufficient_scope' : '' });
    const r = setup({ answer: { choice: 0 } }); await r.call.toggle();
    await until(() => r.classic, `refused ${status}`);
    assert.match(r.asks[0].placeholder, re); assert.equal(r.call.open, false);
    assert.ok(!r.sends.some((m) => m.on), 'the mic never opened');
  }
  srv.status = 0;
  const fails = async (r, re) => { await until(() => r.asks[0], String(re)); assert.match(r.asks[0].placeholder, re); assert.equal(r.call.open, false); };
  for (const [code, re] of [[4002, /out of credit/], [1012, /busy/], [1011, /lost its connection/]]) { const r = setup(), c = await r.open(); c.close(code); await fails(r, re); }
  { const r = setup(), c = await r.open(); c.socket.destroy(); await fails(r, /lost its connection/); assert.equal(r.sends.at(-1).on, false); }
  srv.greet = { type: 'error', error: { code: 'no_free_session', message: 'full' } };
  { const r = setup(); await r.call.toggle(); await fails(r, /busy/); }
  srv.greet = null; // it never answers
  { const r = setup({ connectMs: 100 }); await r.call.toggle(); await fails(r, /couldn't reach/); await until(() => srv.conns.at(-1).closed, 'the silent one to close'); }
  { const r = setup(); await r.call.toggle(); await nap(50); await r.call.toggle(); assert.equal(r.call.open, false); await until(() => srv.conns.at(-1).closed, 'hung up while connecting'); }
  { const n = srv.conns.length, r = setup({ key: null }); await r.call.toggle(); await fails(r, /Fish Audio needs its key/); assert.equal(srv.conns.length, n); }
  { const got = []; await createFishLine({ emit: (e) => got.push(e), provider }).start(); assert.equal(got[0].reason, 'store'); assert.match(FISH_CALL.errorText('store'), /Keychain/); assert.match(FISH_CALL.errorText('mic'), /microphone/); }
  srv.end(); await nap(20);
  { const r = setup(); await r.call.toggle(); await fails(r, /couldn't reach/); }
}

if (process.platform === 'darwin') { // The real sidecar: picked on the Speaking page, kept over a restart, and the helper told it is a call.
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-fishlive-')));
  const start = () => {
    const env = { ...process.env, HOME: home, USERPROFILE: home, JARVIS_DATA_DIR: path.join(home, 'data') };
    for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_HANDS$|^JARVIS_AGENT$/.test(k)) delete env[k];
    const child = spawn(process.execPath, [fileURLToPath(new URL('../sidekick.mjs', import.meta.url))], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    const s = { out: [] }; let buf = '';
    child.stdout.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) { try { s.out.push(JSON.parse(buf.slice(0, i))); } catch {} } });
    s.send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
    s.state = (ok, what) => until(() => { const x = s.out.filter((m) => m.type === 'panel' && m.msg?.kind === 'state').at(-1)?.msg.state; return x && ok(x) && x; }, what, 15000);
    s.stop = () => new Promise((r) => { child.once('exit', r); child.kill(); });
    s.send({ type: 'ob_done' }); s.send({ type: 'panel_open' });
    return s;
  };
  const a = start();
  const first = await a.state(() => true, 'the panel');
  assert.deepEqual([first.voiceMode, first.live.provider, first.live.idle], ['classic', 'gemini', 60], 'nothing changes until it is picked');
  for (const id of ['voicemode_live', 'liveprovider:fish', 'liveprovider:x', 'liveidle:120', 'liveidle:7']) a.send({ type: 'menu', id });
  await a.state((x) => x.voiceMode === 'live' && x.live.provider === 'fish' && x.live.idle === 120, 'the pick');
  assert.equal(a.out.filter((m) => m.type === 'voice_config').at(-1).live, true);
  const file = path.join(home, 'data', 'Jarvis', 'Data', 'settings.json');
  const saved = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  await until(() => saved().liveIdleSecs === 120, 'the save');
  await a.stop();
  // As the short-lived mode of its own saved it.
  const { liveProvider, liveIdleSecs, ...old } = saved(); fs.writeFileSync(file, JSON.stringify({ ...old, voiceMode: 'hyper', hyperIdleSecs: 120 }));
  const b = start();
  await b.state((x) => x.voiceMode === 'live' && x.live.provider === 'fish' && x.live.idle === 120, 'the pick after a restart');
  b.send({ type: 'live_toggle' }); // no key on this home: said so, nothing opened
  await until(() => b.out.find((m) => JSON.stringify(m).includes('Live call with Fish Audio needs its key')), 'the missing key', 15000);
  await b.stop();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
console.log('fishlive tests: passed');
process.exit(0);
