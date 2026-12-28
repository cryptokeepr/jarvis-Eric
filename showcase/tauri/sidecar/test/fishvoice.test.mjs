// A Fish Audio voice picked by its ID: the check, the speaker told it's gone, and the real sidekick.mjs with Fish's
// servers faked: previewed, kept over a restart, refused with the key left alone, and cleared. Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fishVoiceId, fishVoiceInfo } from '../fish.mjs';
import { createSpeaker, voiceRefusedText } from '../speaker.mjs';

const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const id = (c) => c.repeat(32), GOOD = id('a'), GONE = id('b'), MINE = id('c'), LATER = id('d');

{ // An ID, or a link with one in it.
  assert.equal(fishVoiceId(` ${GOOD.toUpperCase()}\n`), GOOD);
  assert.equal(fishVoiceId(`https://fish.audio/m/${GOOD}/?x=1`), GOOD);
  for (const t of ['', null, 'short', 'two words here', 'https://fish.audio/app', `${GOOD}a`.repeat(3)]) assert.equal(fishVoiceId(t), null, String(t));
}
{
  let asked;
  const info = (status, body = {}) => fishVoiceInfo('k', GOOD, { fetchImpl: async (u) => { asked = u; if (status instanceof Error) throw status; return { status, ok: status < 300, json: async () => body }; } });
  assert.deepEqual(await info(200, { type: 'tts', state: 'trained', title: ' A  voice ' }), { ok: true, id: GOOD, title: 'A voice' });
  assert.equal(asked, `https://api.fish.audio/model/${GOOD}`);
  assert.equal((await info(200, { type: 'tts', state: 'training' })).reason, 'unready');
  assert.equal((await info(200, { type: 'tts', state: 'trained', dmca_taken_down: true })).reason, 'missing');
  for (const [s, reason] of [[404, 'missing'], [403, 'private'], [401, 'key'], [429, 'busy'], [503, 'server'], [new Error('offline'), 'network']]) assert.equal((await info(s)).reason, reason);
}
{ // A picked voice that's gone: said as that, with no other model tried. The app's own voices are never asked about.
  const run = async (own, opts) => {
    const made = [], problems = [], asked = [], failed = [];
    class Refused { constructor(o) { Object.assign(this, o); made.push(this); } open() { setTimeout(() => this.onError(Object.assign(new Error('Fish Audio: x'), { heard: false })), 1); return this; } say() {} end() {} abort() {} }
    const sp = createSpeaker({ emit() {}, onProblem: (p) => problems.push(p), FishVoiceImpl: Refused, account: async () => ({ ok: true, credit: 1 }), voiceInfo: async (k, v) => { asked.push(v); return { ok: false, reason: 'missing' }; }, beatPhrases: [] });
    sp.setVoice(GONE, own); sp.setKey('k');
    const r = sp.start(opts?.(failed)); r.say('Hi.'); r.end(); await nap(80);
    return { made, problems, asked, failed };
  };
  const gone = await run(true);
  assert.deepEqual([gone.made.length, gone.problems, gone.asked], [1, ['voice'], [GONE]]);
  const app = await run(false);
  assert.deepEqual([app.made.length, app.asked], [3, []]);
  const preview = await run(false, (f) => ({ as: MINE, fail: (...a) => f.push(a) }));
  assert.deepEqual([preview.made[0].voice, preview.problems, preview.failed], [MINE, [], [['voice', 'missing']]], 'a preview answers for itself');
}

if (process.platform === 'darwin') {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-fishvoice-'))), data = path.join(home, 'data');
  const fake = path.join(home, 'fake.mjs'), spokenLog = path.join(home, 'spoken'), down = path.join(home, 'gone');
  fs.writeFileSync(spokenLog, '');
  fs.writeFileSync(fake, `
    import fs from 'node:fs';
    import { decode, encode } from ${JSON.stringify(new URL('../msgpack.mjs', import.meta.url).href)};
    const json = (status, b) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    const gone = () => (fs.existsSync(${JSON.stringify(down)}) ? '${GOOD}' : '${GONE}');
    globalThis.fetch = async (u) => {
      const url = new URL(String(u?.url ?? u));
      if (url.hostname !== 'api.fish.audio') throw new TypeError('fetch failed');
      if (url.pathname === '/apikey/self') return json(200, { key_type: 'scoped', scopes: ['tts:write'], effective_scopes: ['tts:write'] });
      const v = url.pathname.match(/^\\/model\\/(.+)$/)?.[1];
      if (v === gone()) return json(404, { status: 404, message: 'Model not found' });
      if (v === '${MINE}') return json(403, { status: 403, message: 'no' });
      if (v === '${LATER}') return json(200, { _id: v, type: 'tts', state: 'training', title: 'Later' });
      return v ? json(200, { _id: v, type: 'tts', state: 'trained', title: 'Calm one' }) : json(403, {});
    };
    globalThis.WebSocket = class {
      constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 2); }
      tell(m) { setTimeout(() => this.onmessage?.({ data: encode(m).slice().buffer }), 1); }
      send(b) {
        const m = decode(b);
        if (m.event === 'start') this.v = m.request.reference_id;
        if (m.event === 'text') { fs.appendFileSync(${JSON.stringify(spokenLog)}, this.v + ' ' + m.text + '\\n'); if (this.v === gone()) this.tell({ event: 'error', error: 'nope' }); else this.tell({ event: 'audio', audio: new Uint8Array(64) }); }
        if (m.event === 'stop') this.tell({ event: 'finish', reason: 'stop' });
      }
      close() { this.readyState = 3; }
    };
  `);
  const until = async (fn, what) => { for (const t0 = Date.now(); ;) { const v = fn(); if (v) return v; if (Date.now() - t0 > 15000) throw new Error(`timed out: ${what}`); await nap(20); } };
  const start = async () => {
    const env = { ...process.env, HOME: home, USERPROFILE: home, JARVIS_DATA_DIR: data };
    for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_HANDS$|^JARVIS_AGENT$/.test(k)) delete env[k];
    const child = spawn(process.execPath, ['--import', pathToFileURL(fake).href, fileURLToPath(new URL('../sidekick.mjs', import.meta.url))], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    const s = { out: [] }; let buf = '';
    child.stdout.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) { try { s.out.push(JSON.parse(buf.slice(0, i))); } catch {} } });
    s.send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
    s.state = () => s.out.filter((m) => m.type === 'panel' && m.msg?.kind === 'state').at(-1)?.msg.state;
    s.note = async (m) => { const from = s.out.length; s.send(m); return (await until(() => s.out.slice(from).find((x) => x.type === 'panel' && x.msg?.kind === 'note'), JSON.stringify(m))).msg; };
    // The voice the next line is spoken in.
    s.heard = async (m, words) => { const n = fs.readFileSync(spokenLog, 'utf8').length; s.send(m); return (await until(() => fs.readFileSync(spokenLog, 'utf8').slice(n).split('\n').find((l) => words.test(l)), 'speech')).split(' ')[0]; };
    s.stop = () => new Promise((r) => { child.once('exit', r); child.kill(); });
    s.send({ type: 'ob_done' }); s.send({ type: 'panel_open' });
    await until(() => s.state(), 'the panel');
    return s;
  };
  const pick = (v, preview = false) => ({ type: 'panel_fishvoice', id: v, preview });
  const reply = async (s) => { s.send({ type: 'menu', id: 'replies:text' }); await until(() => s.state().replies === 'text', 'text'); return s.heard({ type: 'menu', id: 'replies:voice' }, /Voice is on/); };
  let s = await start();
  try {
    assert.match((await s.note(pick(GOOD))).text, /key first/);
    await s.note({ type: 'panel_fishkey', key: 'sk-fish-test-key' });
    const own = await reply(s);
    assert.notEqual(own, GOOD);
    // Heard before it's kept.
    assert.equal(await s.heard(pick(GOOD, true), /This is how I sound\. What/), GOOD);
    assert.equal(s.state().fishVoice, null); assert.equal(await reply(s), own);
    assert.deepEqual((({ text, bad }) => [text, bad])(await s.note(pick(`https://fish.audio/m/${GOOD}/`))), ['Voice saved: Calm one.', false]);
    assert.deepEqual(s.state().fishVoice, { id: GOOD, title: 'Calm one' });
    assert.equal(await reply(s), GOOD, 'replies use it');
    assert.equal(await s.heard(pick('', true), /This is how I sound\. What/), GOOD, 'a preview with nothing typed: the voice in use');
    // Refused ones say why, and leave the voice and the key as they were.
    for (const [v, reason] of [[GONE, 'missing'], [MINE, 'private'], [LATER, 'unready'], ['not one', 'format']]) for (const preview of [false, true]) {
      const n = await s.note(pick(v, preview));
      assert.deepEqual([n.text, n.bad], [voiceRefusedText(reason), true]);
    }
    assert.equal(s.state().fishVoice.id, GOOD); assert.equal(s.state().fishKey, true);
    // Each look keeps its own.
    s.send({ type: 'menu', id: 'look:sarah' }); await until(() => s.state().look === 'sarah', 'Sarah');
    assert.equal(s.state().fishVoice, null); assert.notEqual(await reply(s), GOOD);
    s.send({ type: 'menu', id: 'look:jarvis' }); await until(() => s.state().look === 'jarvis', 'Jarvis');
    await nap(200); await s.stop(); s = await start();
    await until(() => s.state().fishKey, 'the key');
    assert.equal(s.state().fishVoice?.id, GOOD, 'kept over a restart'); assert.equal(await reply(s), GOOD);
    // It goes away on Fish's side: the reply says so, the key stays, and clearing it brings the look's own back.
    fs.writeFileSync(down, '');
    await reply(s);
    await until(() => s.out.some((m) => /voice you picked isn't available/.test(JSON.stringify(m))), 'told it is gone');
    assert.equal(s.state().fishKey, true); assert.equal(s.state().fishVoice.id, GOOD);
    assert.match((await s.note(pick(''))).text, /own voice/);
    assert.equal(s.state().fishVoice, null); assert.equal(await reply(s), own);
  } finally {
    await s.stop();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
console.log('fish voice pick: ok');
process.exit(0);
