// The macOS half of directroute.test.mjs: the real sidekick.mjs, spawned with a temp home, driven over its stdin
// protocol. `open` and `lsappinfo` are fakes first on PATH, the main model and Laya are local fake servers.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SIDEKICK = fileURLToPath(new URL('../sidekick.mjs', import.meta.url));
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what, ms = 15000) => { const t0 = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`); await nap(20); } };
const serve = (handler) => new Promise((done) => {
  const s = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => handler(req, b, res)); });
  s.listen(0, '127.0.0.1', () => done({ port: s.address().port, close: () => { s.closeAllConnections(); s.close(); } }));
});

export default async function e2e() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-direct-'))), data = path.join(home, 'data'), bin = path.join(home, 'bin');
  const openLog = path.join(home, 'open.log'), front = path.join(home, 'front'), mode = path.join(home, 'mode');
  fs.mkdirSync(bin); fs.writeFileSync(front, 'com.apple.finder'); fs.writeFileSync(mode, 'ok');
  // open -a Calculator: logs it, then brings it to the front (mode ok), doesn't (hidden), fails (missing) or takes a while (slow).
  fs.writeFileSync(path.join(bin, 'open'), `#!/bin/sh
printf '%s\\n' "$*" >> '${openLog}'
m=$(cat '${mode}')
[ "$m" = missing ] && { echo "Unable to find application named '$2'" >&2; exit 1; }
[ "$m" = slow ] && sleep 1
[ "$m" = hidden ] && exit 0
case "$2" in Calculator) printf com.apple.calculator;; Calendar) printf com.apple.iCal;; *) printf other;; esac > '${front}'
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'lsappinfo'), `#!/bin/sh\nif [ "$1" = front ]; then echo ASN:0x0-0x1:; else printf '"CFBundleIdentifier"="%s"\\n' "$(cat '${front}')"; fi\n`, { mode: 0o755 });
  const opens = () => (fs.existsSync(openLog) ? fs.readFileSync(openLog, 'utf8').trim().split('\n').filter(Boolean) : []);

  const chats = [], asked = [];
  const brain = await serve((req, body, res) => {
    if (req.url === '/v1/models') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ data: [{ id: 'fake', max_model_len: 131072 }, { id: 'fake-two', max_model_len: 131072 }] })); }
    if (!/chat\/completions/.test(req.url)) { res.statusCode = 404; return res.end('{}'); }
    chats.push(JSON.parse(body));
    res.setHeader('content-type', 'text/event-stream');
    for (const c of [{ delta: { role: 'assistant', content: 'From the main model.' } }, { delta: {}, finish_reason: 'stop' }]) res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'fake', choices: [{ index: 0, finish_reason: null, ...c }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  const layaServer = () => serve((req, body, res) => {
    const q = JSON.parse(body); asked.push(q);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ answers: q.questions.route ? { route: { choice: 'CLI_Action', confidence: 0.99 }, action: { choice: 'direct' }, risky: { noul: 0 } } : { opens: { noul: 1 } } }));
  });
  const laya = await layaServer();

  function start() {
    const env = { ...process.env, HOME: home, USERPROFILE: home, JARVIS_DATA_DIR: data, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_HANDS$|^JARVIS_AGENT$/.test(k)) delete env[k];
    const child = spawn(process.execPath, [SIDEKICK], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = []; let buf = '', err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.stdout.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) { try { out.push(JSON.parse(buf.slice(0, i))); } catch {} } });
    const s = {
      out, send: (m) => child.stdin.write(`${JSON.stringify(m)}\n`), get err() { return err; },
      state: () => out.filter((m) => m.type === 'panel' && m.msg?.kind === 'state').at(-1)?.msg.state,
      agent: (from) => out.slice(from).filter((m) => m.type === 'ui' && m.msg?.kind === 'agent').map((m) => m.msg.e),
      async stop() { child.kill(); await new Promise((r) => (child.exitCode != null || child.signalCode ? r() : child.once('exit', r))); },
      // A request, spoken or typed in the ask field; resolves with its overlay events once it ended.
      async say(text, { typed = false, wait = true } = {}) {
        const from = out.length;
        if (typed) {
          s.send({ type: 'menu', id: 'ask' });
          const box = await until(() => out.slice(from).find((m) => m.type === 'ui' && m.msg?.kind === 'ask'), 'the ask field');
          s.send({ type: 'answer', id: box.msg.id, text });
        } else s.send({ type: 'voice', text, ms: 5 });
        if (!wait) return from;
        await until(() => s.agent(from).some((e) => e.type === 'done' || e.type === 'error'), `${text}\n${err.slice(-1500)}`);
        return s.agent(from);
      },
    };
    return s;
  }
  const words = (events) => events.filter((e) => e.type === 'text').map((e) => e.text).join('');
  const logs = () => fs.readdirSync(path.join(data, 'Jarvis', 'Data', 'logs')).map((f) => fs.readFileSync(path.join(data, 'Jarvis', 'Data', 'logs', f), 'utf8')).join('');
  const lines = (kind) => logs().split('\n').filter((l) => l.split(' ')[1] === kind).map((l) => JSON.parse(l.slice(l.indexOf('{'))));
  const saved = () => JSON.parse(fs.readFileSync(path.join(data, 'Jarvis', 'Data', 'settings.json'), 'utf8'));
  let s = start();
  try {
    s.send({ type: 'ob_done' }); s.send({ type: 'panel_open' });
    await until(() => s.state(), `the panel's state\n${s.err}`);
    s.send({ type: 'panel_local_add', label: 'Fake', baseUrl: `http://127.0.0.1:${brain.port}`, key: '', images: true });
    await until(() => s.state()?.model?.provider === 'local', `the main model\n${s.err}`);
    const main = s.state().model.id;

    // Spoken and typed, Arabic and English: opened, seen, answered, and the main model never called.
    let e = await s.say('افتح الآلة الحاسبة');
    assert.deepEqual(opens(), ['-a Calculator']);
    assert.match(words(e), /فتحت لك الحاسبة/);
    assert.deepEqual(e.filter((x) => x.type === 'tool_end').map((x) => x.isError), [false]);
    e = await s.say('open the calendar', { typed: true });
    assert.deepEqual(opens(), ['-a Calculator', '-a Calendar']);
    assert.equal(words(e), 'Calendar is open.');
    await nap(100);
    assert.equal(chats.length, 0, 'the main model was not called');

    // Compound: the main model's, whatever a decision model says; it also hears what was opened meanwhile.
    s.send({ type: 'panel_laya', endpoint: `http://127.0.0.1:${laya.port}` });
    s.send({ type: 'menu', id: 'decision:laya' });
    await until(() => s.state().decision.status?.state === 'ready', 'Laya ready');
    assert.ok(asked.every((q) => q.state === 'Open the calculator'), 'checking sends only the example');
    const n = asked.length;
    e = await s.say('افتح التقويم ثم افتح الحاسبة');
    assert.equal(words(e), 'From the main model.');
    assert.equal(opens().length, 2, 'nothing opened directly');
    assert.ok(chats[0].model.includes('fake'), 'by the main model that was picked');
    assert.match(JSON.stringify(chats[0].messages.at(-1)), /asked for Calculator and it was opened.*asked for Calendar and it was opened/);
    assert.ok(asked.length > n, 'the picked decision model was used from the next request on');
    assert.equal(s.state().model.id, main, 'and the main model is still the one picked');

    // Its server gone: the reason shows, simple opens and the main model carry on.
    laya.close();
    s.send({ type: 'menu', id: 'decision_check' });
    await until(() => s.state().decision.status?.state === 'bad', 'Laya down');
    assert.match(s.state().decision.status.text, /Can't reach the Laya server/);
    fs.writeFileSync(front, 'x');
    await s.say('افتح الحاسبة');
    assert.equal(opens().length, 3);
    assert.equal(words(await s.say('وش رأيك في الفكرة')), 'From the main model.');
    // A key that's missing says so.
    s.send({ type: 'menu', id: 'decision:jev' });
    await until(() => /Jev key/.test(s.state().decision.status?.text ?? ''), 'Jev without a key');
    s.send({ type: 'panel_laya', endpoint: 'http://example.com' });
    await until(() => s.out.some((m) => m.msg?.kind === 'note' && m.msg.bad && /address/.test(m.msg.text)), 'a bad address is refused');

    // Opened but not seen: said so, not called done. Can't be opened: the main model takes it, told what was tried.
    fs.writeFileSync(mode, 'hidden'); fs.writeFileSync(front, 'x');
    assert.match(words(await s.say('open calculator')), /haven't seen it/);
    fs.writeFileSync(mode, 'missing');
    const calls = chats.length;
    e = await s.say('افتح الحاسبة');
    assert.equal(words(e), 'From the main model.');
    assert.match(JSON.stringify(chats[calls].messages.at(-1)), /directly was just tried for this message and failed/);

    // Cut off while it opens: it ends quietly, nothing more is said for it, and the replacement opens once.
    fs.writeFileSync(mode, 'slow'); fs.writeFileSync(front, 'x');
    const before = opens().length, from = await s.say('افتح التقويم', { wait: false });
    await until(() => opens().length === before + 1, 'the first open started');
    fs.writeFileSync(mode, 'ok');
    s.send({ type: 'voice', text: 'لا، بدل كذا افتح الحاسبة', ms: 5 });
    await until(() => /الحاسبة/.test(words(s.agent(from))), 'the replacement');
    await nap(1200);
    assert.deepEqual(opens().slice(before), ['-a Calendar', '-a Calculator']);
    assert.doesNotMatch(words(s.agent(from)), /التقويم/, 'the cancelled one is never reported as done');
    assert.equal(lines('router_result').filter((r) => r.outcome === 'cancelled').length, 1);

    // Switched off: the same words are the main model's. The two choices are kept apart, and over a restart.
    s.send({ type: 'menu', id: 'decision_on' });
    await until(() => s.state().decision.on === false, 'switched off');
    const last = opens().length;
    assert.equal(words(await s.say('افتح الحاسبة')), 'From the main model.');
    assert.equal(opens().length, last);
    s.send({ type: 'menu', id: 'decision_on' });
    s.send({ type: 'menu', id: 'model:local:' + (main.endsWith('-two') ? main.slice(0, -4) : `${main}-two`) });
    const other = await until(() => { const m = s.state().model.id; return m !== main && m; }, 'another main model');
    await until(() => { const c = saved(); return c.model === other && c.decisionRouter.enabled && c.decisionRouter.provider === 'jev' && c.decisionRouter.laya.endpoint.includes(String(laya.port)); }, 'both saved');
    const results = lines('router_result').filter((r) => r.path === 'direct' && r.outcome === 'done');
    assert.ok(results.length >= 4 && results.every((r) => r.right === true && r.firstEffectMs >= 0));
    assert.doesNotMatch(logs(), /[\u0600-\u06ff]/, 'their words are not in the log');
    await s.stop();
    s = start(); s.send({ type: 'panel_open' });
    await until(() => s.state()?.decision.provider === 'jev' && s.state().model?.id === other, 'both picks after a restart');
  } finally {
    await s.stop(); brain.close(); laya.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
