// Hear with (macOS): Apple or Cohere for Classic takes. Nothing is downloaded until asked; the pick is kept; a model that
// fails or goes missing says why and leaves Apple. Never the real model: a local stand-in. Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COHERE, createHearing, hearEngineOf } from '../hearing.mjs';

const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-hearing-')));
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }));

assert.equal(hearEngineOf({}), 'apple', 'Apple unless picked');
assert.equal(hearEngineOf({ hearEngine: 'banana' }), 'apple');
assert.match(COHERE.base, /\/resolve\/[0-9a-f]{40}\/$/, 'pinned to a commit');

// A download that's stopped, carried on, used, failed and removed.
{
  const body = Buffer.alloc(200_000, 7); let hits = 0, slow = true;
  const server = http.createServer((req, res) => {
    hits++;
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0);
    res.writeHead(from ? 206 : 200);
    if (slow) return void res.write(body.subarray(from, from + 50_000)); // and hangs there
    res.end(body.subarray(from));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const model = { id: 'm', base: `http://127.0.0.1:${server.address().port}/`, files: [{ name: 'm.gguf', size: body.length, sha256: createHash('sha256').update(body).digest('hex') }] };
  const dir = path.join(home, 'm'), config = {}, told = [];
  const make = () => createHearing({ config: () => config, dir, model, onChange: (w) => told.push(w) });
  let h = make();
  assert.equal(h.file(), '');
  config.hearEngine = 'cohere';
  assert.equal(h.file(), '', 'picked but not downloaded: Apple');
  assert.equal(h.state().status, 'missing');
  await nap(30); assert.equal(hits, 0, 'picking it downloads nothing');

  const first = h.get();
  while (!h.state().pct) await nap(10);
  assert.equal(h.state().status, 'downloading'); assert.equal(h.file(), '');
  h.stop(); await first;
  assert.deepEqual([h.state().status, h.state().error], ['missing', ''], 'stopping is not an error');
  slow = false; told.length = 0;
  await h.get();
  assert.equal(h.state().status, 'ready'); assert.equal(told.at(-1), 'config', 'the helper is told');
  assert.equal(h.file(), path.join(dir, 'm.gguf'));
  assert.equal(make().file(), h.file(), 'and still there after a restart');

  // Trouble: said once, shown until a take works again.
  assert.equal(h.took({ ok: false, reason: 'crashed' }), true);
  assert.equal(h.took({ ok: false, reason: 'crashed' }), false);
  assert.match(h.state().trouble, /stopped/); assert.ok(h.file(), 'the next take tries it again');
  h.took({ ok: true }); assert.equal(h.state().trouble, '');

  await h.remove(); assert.ok(fs.existsSync(h.file()), 'not deleted while it is the one in use');
  fs.rmSync(path.join(dir, 'm.gguf')); told.length = 0;
  assert.equal(h.took({ ok: false, reason: 'model' }), true);
  assert.equal(h.file(), ''); assert.match(h.state().error, /missing or damaged/); assert.deepEqual(told, ['config']);
  assert.match(make().state().error, /missing or damaged/, 'and a restart says so too');
  await h.get(); assert.ok(h.file());
  config.hearEngine = 'apple';
  assert.equal(h.file(), ''); await h.remove();
  assert.equal(fs.existsSync(dir), false); assert.equal(h.state().status, 'missing'); assert.equal(make().state().error, '');
  server.closeAllConnections(); server.close();
}

// The app itself: what the voice helper is told, what the page shows, and what a restart keeps.
if (process.platform === 'darwin') {
  const data = path.join(home, 'data'), dir = path.join(data, 'Jarvis', 'Data', 'models', COHERE.id), file = path.join(dir, COHERE.files[0].name);
  const put = () => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, ''); fs.truncateSync(file, COHERE.files[0].size); fs.writeFileSync(path.join(dir, 'ready.json'), JSON.stringify({ id: COHERE.id })); };
  const until = async (fn, what) => { for (const t0 = Date.now(); ;) { const v = fn(); if (v) return v; if (Date.now() - t0 > 15000) throw new Error(`timed out: ${what}`); await nap(20); } };
  const start = () => {
    const env = { ...process.env, HOME: home, USERPROFILE: home, JARVIS_DATA_DIR: data };
    for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_HANDS$|^JARVIS_AGENT$/.test(k)) delete env[k];
    const child = spawn(process.execPath, [fileURLToPath(new URL('../sidekick.mjs', import.meta.url))], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    const out = []; let buf = '';
    child.stdout.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) { try { out.push(JSON.parse(buf.slice(0, i))); } catch {} } });
    return {
      out, send: (m) => child.stdin.write(`${JSON.stringify(m)}\n`),
      hear: () => out.filter((m) => m.type === 'panel' && m.msg?.kind === 'state').at(-1)?.msg.state.voice.hear,
      told: () => out.filter((m) => m.type === 'voice_config').at(-1)?.hear,
      says: () => out.filter((m) => m.type === 'ui' && /Cohere/.test(JSON.stringify(m.msg))).length,
      stop: () => new Promise((r) => { child.once('exit', r); child.kill(); }),
    };
  };
  put();
  let s = start();
  try {
    s.send({ type: 'ob_done' }); s.send({ type: 'panel_open' });
    await until(() => s.hear(), 'the panel');
    assert.equal(s.hear().engine, 'apple'); assert.equal(s.told(), '', 'Apple is the default, even with the model there');
    s.send({ type: 'menu', id: 'hear:banana' }); s.send({ type: 'menu', id: 'hear:cohere' });
    await until(() => s.hear().engine === 'cohere' && s.told() === file, 'Cohere');
    const saved = () => { try { return JSON.parse(fs.readFileSync(path.join(data, 'Jarvis', 'Data', 'settings.json'), 'utf8')).hearEngine; } catch { return null; } }; // not written yet
    await until(() => saved() === 'cohere', 'saved');
    await s.stop(); s = start(); s.send({ type: 'panel_open' });
    await until(() => s.told() === file && s.hear()?.engine === 'cohere', 'kept over a restart');

    s.send({ type: 'voice_hear', ok: false, reason: 'crashed', backup: true });
    await until(() => s.hear().trouble && s.says() === 1, 'said why');
    s.send({ type: 'voice_hear', ok: false, reason: 'crashed', backup: true }); await nap(150);
    assert.equal(s.says(), 1, 'once'); assert.equal(s.told(), file);
    fs.rmSync(file);
    s.send({ type: 'voice_hear', ok: false, reason: 'model', backup: true });
    await until(() => s.told() === '' && /missing/.test(s.hear().error), 'a missing file goes back to Apple');
    assert.equal(s.hear().engine, 'cohere', 'the pick is kept');
    s.send({ type: 'menu', id: 'hear:apple' });
    await until(() => s.hear().engine === 'apple', 'Apple');
  } finally { await s.stop(); }
}
console.log('hearing: ok');
process.exit(0);
