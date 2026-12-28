// Saving a Fish Audio key, for real: sidekick.mjs with Fish's servers faked (fetch and the voice's socket, swapped in
// before it loads). Which keys are kept, what is said of the rest, and that no key reaches the log. Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSpeaker, keyRefusedText } from '../speaker.mjs';

const nap = (ms) => new Promise((r) => setTimeout(r, ms));

{ // A check still out for the key before says nothing about the new one.
  const out = {}, logs = [];
  const sp = createSpeaker({ emit() {}, log: (k, d) => logs.push(d), beatPhrases: [], account: (k) => new Promise((r) => { out[k] = r; }) });
  sp.setKey('old'); sp.setKey('new');
  const a = sp.check();
  out.old({ ok: false, reason: 'key', status: 401 }); out.new({ ok: true, credit: 0, status: 200 });
  assert.equal((await a).ok, true);
  assert.equal(sp.model, 's2.1-pro-free');
  assert.equal(logs.length, 1, 'the old answer is dropped');
}
{ // A reply that fails says which it was: the key's permission, or its spending limit.
  for (const [acct, said] of [[{ ok: false, reason: 'scope' }, 'scope'], [{ ok: true, credit: null, spend: true }, 'spend']]) {
    const problems = [];
    class Refused { constructor(o) { Object.assign(this, o); } open() { setTimeout(() => this.onError(Object.assign(new Error('Could not reach Fish Audio'), { heard: false })), 1); return this; } say() {} end() {} abort() {} }
    const sp = createSpeaker({ emit() {}, onProblem: (p) => problems.push(p), FishVoiceImpl: Refused, account: async () => acct, beatPhrases: [] });
    sp.setKey('k'); const r = sp.start(); r.say('Hi.'); r.end(); await nap(60);
    assert.deepEqual(problems, [said]);
  }
}

if (process.platform === 'darwin') {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-fishkey-'))), data = path.join(home, 'data');
  const fake = path.join(home, 'fake.mjs');
  // The key's own name says what kind it is.
  fs.writeFileSync(fake, `
    const json = (status, b) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    const real = globalThis.fetch;
    globalThis.fetch = async (u, o = {}) => {
      const url = new URL(String(u?.url ?? u));
      if (url.hostname !== 'api.fish.audio') { if (/^(127\\.|localhost)/.test(url.hostname)) return real(u, o); throw new TypeError('fetch failed'); }
      const kind = String(o.headers?.Authorization).split('-').at(-1);
      if (kind === 'offline') throw new TypeError('fetch failed');
      if (url.pathname !== '/apikey/self') return json(403, { status: 403, message: 'forbidden' });
      const status = { bad: 401, refused: 403, busy: 429, down: 503 }[kind];
      if (status) return json(status, { status, message: 'no' });
      const scopes = kind === 'mute' ? ['stt:write'] : ['tts:write'];
      return json(200, { key_type: 'scoped', scopes, effective_scopes: scopes, spend_limit_exceeded: kind === 'spent' });
    };
    globalThis.WebSocket = class { constructor() { setTimeout(() => this.onerror?.({}), 5); } send() {} close() {} };
  `);
  const until = async (fn, what) => { for (const t0 = Date.now(); ;) { const v = fn(); if (v) return v; if (Date.now() - t0 > 15000) throw new Error(`timed out: ${what}`); await nap(20); } };
  const start = async () => {
    const env = { ...process.env, HOME: home, USERPROFILE: home, JARVIS_DATA_DIR: data };
    for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_HANDS$|^JARVIS_AGENT$/.test(k)) delete env[k];
    const child = spawn(process.execPath, ['--import', pathToFileURL(fake).href, fileURLToPath(new URL('../sidekick.mjs', import.meta.url))], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const s = { raw: '', err: '', out: [] }; let buf = '';
    child.stderr.on('data', (d) => { s.err += d; });
    child.stdout.on('data', (d) => { s.raw += d; buf += d; for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) { try { s.out.push(JSON.parse(buf.slice(0, i))); } catch {} } });
    s.send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
    s.state = () => s.out.filter((m) => m.type === 'panel' && m.msg?.kind === 'state').at(-1)?.msg.state;
    s.save = async (key) => {
      const from = s.out.length;
      s.send({ type: 'panel_fishkey', key });
      return (await until(() => s.out.slice(from).find((m) => m.type === 'panel' && m.msg?.kind === 'note'), key.split('-').at(-1))).msg;
    };
    s.stop = () => new Promise((r) => { child.once('exit', r); child.kill(); });
    s.send({ type: 'ob_done' }); s.send({ type: 'panel_open' });
    await until(() => s.state(), 'the panel');
    return s;
  };
  const files = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : [path.join(d, e.name)]));
  const kept = () => { const f = files(data).find((x) => path.basename(x) === 'test-secrets.json'); return f ? JSON.parse(fs.readFileSync(f, 'utf8'))['fish-audio'] : undefined; };
  const SECRET = 'sk-fish-SECRETSECRET', FISH = { name: 'Fish Audio', site: 'fish.audio' };
  let s = await start();
  const spoke = [];
  try {
    for (const [kind, reason] of [['bad', 'key'], ['mute', 'scope'], ['refused', 'refused'], ['busy', 'busy'], ['down', 'server'], ['offline', 'network']]) {
      const n = await s.save(`${SECRET}-${kind}`);
      assert.deepEqual([n.text, n.bad], [keyRefusedText(reason, FISH), true], kind);
      assert.equal(kept(), undefined, `${kind}: not kept`);
      await until(() => !s.state().fishKey, `${kind}: not shown as saved`);
    }
    const texts = ['key', 'scope', 'refused', 'busy', 'server', 'network'].map((r) => keyRefusedText(r, FISH));
    assert.equal(new Set(texts).size, texts.length, 'each its own words');
    // The point of it all: may speak, may not read the balance.
    const n = await s.save(`  ${SECRET}-speaks\n`);
    assert.deepEqual([n.text, n.bad], ['Fish Audio key saved. Voice is on.', false]);
    assert.equal(kept(), `${SECRET}-speaks`);
    await until(() => s.state().fishKey, 'shown as saved');
    // A bad one after it leaves the good one in place.
    assert.equal((await s.save(`${SECRET}-bad`)).bad, true);
    assert.equal(kept(), `${SECRET}-speaks`);
    spoke.push(s.raw, s.err);
    await nap(200); await s.stop(); s = await start();
    await until(() => s.state().fishKey, 'kept over a restart');
    const spent = await s.save(`${SECRET}-spent`);
    assert.match(spent.text, /saved, but .*spending limit/); assert.equal(spent.bad, true);
    assert.equal(kept(), `${SECRET}-spent`);
    spoke.push(s.raw, s.err);
    await nap(300);
    const logged = files(data).filter((f) => path.basename(f) !== 'test-secrets.json').map((f) => fs.readFileSync(f, 'utf8'));
    assert.ok(logged.some((t) => /fish_account .*"reason":"scope".*"status":200/.test(t)) && logged.some((t) => /"reason":"key".*"status":401/.test(t)), 'the log says why');
    for (const t of [...logged, ...spoke]) assert.ok(!t.includes('SECRETSECRET'), 'no key outside the secret store');
  } finally {
    await s.stop();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
console.log('fish key: ok');
process.exit(0);
