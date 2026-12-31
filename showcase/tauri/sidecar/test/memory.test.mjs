// Memory they ask for: "remember …" saved on this computer at once and shown, found again in other words after a restart,
// gone after a deletion, honest when the disk or the model fails, and never saved twice. The store and jobs on their
// own, then (macOS) the real sidekick.mjs with a fake model and a data folder of its own. Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-memory-')));
process.env.HOME = process.env.USERPROFILE = TMP;
process.env.JARVIS_DATA_DIR = path.join(TMP, 'unit');
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }); } catch {} });
const S = await import('../store.mjs');
const { memoryWords, notSaid, rememberText } = await import('../brain.mjs');
const { createMemoryJobs } = await import('../memoryjobs.mjs');
const { createLiveCall } = await import('../livecall.mjs');
const { resultLog, toolLog } = await import('../safety.mjs');
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const texts = () => S.listFacts().map((f) => f.text);
const MEM = path.join(S.DIR, 'memory.json');

{ // The same thing said again is one fact; a different number, sign or "not" is another.
  const a = await S.addFact('قهوة سامي المفضلة فلات وايت');
  assert.equal((await S.addFact('قَهوةُ سامي المفضّلة: الفلات وايت.')).id, a.id);
  assert.equal((await S.addFact('قهوه سامى المفضله فلات وايت')).id, a.id);
  const n = S.listFacts().length;
  for (const t of ['سامي يحب الشاي', 'سامي لا يحب الشاي', 'Sami uses C++', 'Sami uses C', 'Sami runs 3.5 km', 'Sami runs 35 km', 'مكتب سامي رقم ٤', 'مكتب سامي رقم 5']) await S.addFact(t);
  assert.equal(S.listFacts().length, n + 8);
  assert.equal((await S.addFact('مكتب سامي رقم 4')).text, 'مكتب سامي رقم ٤');
  assert.equal(await S.addFact('الفلات وايت قهوة سامي', { learned: true }), null, 'the background adds nothing already known');
  assert.equal(S.listFacts().length, n + 8);
}
{ // Found in other words among more facts than fit.
  const car = await S.addFact('سيارة سامي كامري بيضاء');
  await S.addFact('Sami keeps two projects on GitHub');
  for (let i = 0; i < 40; i++) await S.addFact(`Unrelated note number ${i}`);
  for (const q of ['وش لون سيارتي؟', 'السيارة', 'ايش سياره عندي']) assert.ok(S.pickFacts(q, 8).some((f) => f.id === car.id), q);
  assert.ok(S.pickFacts('which project', 8).some((f) => /projects/.test(f.text)));
}
{ // Kept in their own words while no model answered; the model's wording then takes its place.
  const raw = await S.addFact('مواقف سيارتي في الدور الثالث', { raw: true });
  assert.equal((await S.addFact('مواقف سيارتي في الدور الثالث', { raw: true })).id, raw.id, 'tried again');
  const n = S.listFacts().length, now = await S.addFact('مواقف سيارة سامي في الدور الثالث');
  assert.equal(now.id, raw.id); assert.equal(S.listFacts().length, n); assert.equal(now.raw, undefined);
}
if (process.platform !== 'win32' && process.getuid?.() !== 0) { // A disk that can't be written: nothing is called saved or forgotten, and nothing changes.
  const before = JSON.stringify(S.listFacts()), one = S.listFacts()[0], err = console.error; console.error = () => {};
  fs.chmodSync(S.DIR, 0o500);
  try {
    await assert.rejects(S.addFact('سامي عنده قطة'));
    await assert.rejects(S.addFact('سامي يحب القهوة السوداء', { replaces: one.id }));
    await assert.rejects(S.forgetFact(one.id));
    await assert.rejects(S.clearFacts());
    assert.equal(JSON.stringify(S.listFacts()), before); assert.equal(S.forgottenAt(), 0);
  } finally { fs.chmodSync(S.DIR, 0o700); console.error = err; }
  await S.addFact('سامي عنده قطة'); assert.equal(texts().filter((t) => /قطة/.test(t)).length, 1, 'a second try saves it once');
}
{ // Forgotten: out of the file, its backup and the copy sync keeps.
  const f = S.listFacts().find((x) => /كامري/.test(x.text)), copy = path.join(S.DIR, 'memory.before-sync.json');
  fs.copyFileSync(MEM, copy);
  await S.forgetFact(f.id);
  for (const file of [MEM, `${MEM}.bak`, copy]) assert.ok(!fs.readFileSync(file, 'utf8').includes('كامري'), file);
  assert.ok(S.forgottenAt() > 0);
}
{ // The conversation loses the exchanges about it, and only those.
  const f = { id: 'fabc123', text: 'قهوة سامي المفضلة فلات وايت' };
  const u = (content) => ({ role: 'user', content }), a = (text) => ({ role: 'assistant', content: [{ type: 'text', text }] });
  const saved = [u('خلها عندك'), { role: 'assistant', content: [{ type: 'tool_call', id: 't1', name: 'remember_fact', args: {} }] }, { role: 'tool', content: [{ toolCallId: 't1', content: 'Saved as fabc123.' }] }, a('تم')];
  const asked = [u('وش قهوتي المفضلة؟'), a('فلات وايت')], other = [u('افتح لي مقهى قريب يبيع قهوة'), a('فتحته')];
  assert.deepEqual(S.withoutFacts([...saved, ...other, ...asked], [f], 'سامي'), other);
  assert.equal(S.withoutFacts(other, [f], 'سامي'), other);
  const sum = u(`${S.SUMMARY_HEAD}\nSami opened a report. قهوة سامي المفضلة فلات وايت. Then he closed it.`);
  assert.equal(S.withoutFacts([sum], [f], 'سامي')[0].content, `${S.SUMMARY_HEAD}\nSami opened a report. Then he closed it.`);
}
{ // "Remember that …" said plainly, not a question about it.
  for (const [t, want] of [['تذكّر أن قهوتي المفضلة فلات وايت.', 'قهوتي المفضلة فلات وايت'], ['يا جارفيس، احفظ عندك إن موقفي في الدور الثالث', 'موقفي في الدور الثالث'], ['لا تنسى أني أحب الشاي', 'أني أحب الشاي'], ['تذكر: رقم مكتبي 12', 'رقم مكتبي 12'], ['Remember that my desk is 12', 'my desk is 12'], ['Hey Jarvis, remember my desk is 12', 'my desk is 12']]) assert.equal(rememberText(t), want, t);
  for (const t of ['تذكر وش قلت لك أمس', 'تذكر قهوتي المفضلة؟', 'احفظ الملف في سطح المكتب', 'تذكرت شي مهم اليوم', 'ذكرني أتصل بكرة', 'remember when we met', 'remember my name?', 'افتح الحاسبة', 'تذكر أن كلمة المرور حقتي قطة', 'remember that my password is cat']) assert.equal(rememberText(t), null, t);
  // Languages and names for the assistant: only when they said so (651cf3c).
  assert.equal(notSaid('Sami speaks Hindi', 'open the calculator'), true);
  assert.equal(notSaid('Sami speaks Arabic and English', 'remember my languages are Arabic and English'), false);
}
{ // Out of the log: what is remembered.
  assert.ok(!JSON.stringify(toolLog({ name: 'remember_fact', args: { text: 'فلات وايت' } })).includes('فلات'));
  assert.equal(resultLog('recall_memory', '- f1: فلات'), '[10 chars]'); assert.equal(resultLog('open', 'a\n b'), 'a b');
}
{ // A pass that fails waits in a file, runs after the next that works, also in a new run; not from before a deletion.
  const file = path.join(TMP, 'jobs.json'), ran = []; let down = true, gone = 0;
  const make = () => createMemoryJobs({ file, forgottenAt: () => gone, learn: async (j) => { if (down) throw new Error('usage limit'); ran.push(j.turns); return [j.turns]; } });
  let q = make();
  assert.deepEqual(await q.add({ turns: 'one', said: 'one', at: 10e12 }), []);
  assert.deepEqual(await q.add({ turns: 'two', said: 'two', at: 20e12 }, { later: true }), []);
  await S.flushWrites(); assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).jobs.length, 2);
  q = make(); down = false;
  assert.deepEqual(await q.add({ turns: 'three', said: 'three', at: 30e12 }), ['three']);
  for (let i = 0; q.waiting && i < 100; i++) await nap(5);
  assert.deepEqual(ran, ['three', 'one', 'two'], 'each once');
  down = true; await q.add({ turns: 'old', said: 'old', at: 40e12 }); gone = 45e12; await q.prune();
  assert.equal(q.waiting, 0); assert.ok(!fs.readFileSync(file, 'utf8').includes('old'));
}
{ // A Live call cut off by a quit is kept for later, and what was saved in the call isn't learned a second time.
  const kept = []; let emit;
  const call = createLiveCall({ makeBrain: async (e) => { emit = e; return { start() {}, stop() {}, quiet: () => true }; }, ui() {}, send() {}, ask: async () => null, toClassic() {}, onEnd: () => assert.fail('no pass at a quit'), onQuit: (m, at) => kept.push([m, at]), now: () => 77 });
  await call.toggle();
  const say = (who, text) => emit({ type: 'caption', who, text, done: true });
  say('user', 'أشتغل على مشروع الإذاعة هذا الأسبوع'); say('jarvis', 'حلو');
  say('user', 'تذكر أن قهوتي فلات وايت'); emit({ type: 'tool', id: '1', name: 'remember_fact', args: { text: 'x' } }); emit({ type: 'toolEnd', id: '1', name: 'remember_fact', ok: true, output: 'Saved as f1.' }); say('jarvis', 'حفظتها');
  call.hangUp('quit');
  assert.equal(kept[0][1], 77);
  const w = memoryWords({ messages: kept[0][0], name: 'سامي' });
  assert.match(w.turns, /الإذاعة/); assert.doesNotMatch(w.turns + w.said, /فلات/);
}
{ // A tool cut off by the call's end (an Allow nobody answered), or cancelled in it, reads as not done.
  const kept = []; let emit;
  const call = createLiveCall({ makeBrain: async (e) => { emit = e; return { start() {}, stop() {}, quiet: () => true }; }, ui() {}, send() {}, ask: async () => null, toClassic() {}, onEnd: (m) => { kept.push(m); } });
  const use = (id, name) => emit({ type: 'tool', id, name, args: { name: 'notes' } });
  await call.toggle();
  emit({ type: 'caption', who: 'user', text: 'Remove the notes connection please', done: true });
  use('1', 'web_search'); emit({ type: 'toolEnd', id: '1', name: 'web_search', ok: true, output: 'Found it.' });
  use('2', 'open'); emit({ type: 'toolEnd', id: '2', name: 'open', ok: false });
  use('3', 'remove_connection'); emit({ type: 'caption', who: 'jarvis', text: 'I need your OK.', done: true });
  call.hangUp('idle');
  const { turns } = memoryWords({ messages: kept[0], name: 'Sam' });
  assert.deepEqual(turns.match(/\[tool \w+\].*/g), ['[tool result] Found it.', ...['open', 'remove_connection'].map((n) => `[tool error] ${n} was cancelled before it finished: it isn't known to be done.`)]);
}

if (process.platform === 'darwin') {
  const home = path.join(TMP, 'home'), data = path.join(home, 'data'); fs.mkdirSync(home);
  let mode = 'ok', script = []; const chats = []; let passes = 0;
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      if (req.url === '/v1/models') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ data: [{ id: 'fake', max_model_len: 131072 }] })); }
      if (!/chat\/completions/.test(req.url)) { res.statusCode = 404; return res.end('{}'); }
      if (mode === 'down') { res.statusCode = 400; return res.end(JSON.stringify({ error: { message: 'usage limit reached' } })); }
      let delta;
      if (/pick out what to remember/.test(b)) { passes++; delta = { content: '{"facts":[]}' }; }
      else { chats.push(JSON.parse(b)); const next = script.shift() ?? 'Fine.'; delta = typeof next === 'string' ? { content: next } : { tool_calls: [{ index: 0, id: `c${chats.length}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }] }; }
      res.setHeader('content-type', 'text/event-stream');
      for (const c of [{ delta: { role: 'assistant', ...delta } }, { delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }]) res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'fake', choices: [{ index: 0, finish_reason: null, ...c }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const until = async (fn, what) => { for (const t0 = Date.now(); ;) { const v = fn(); if (v) return v; if (Date.now() - t0 > 15000) throw new Error(`timed out: ${what}`); await nap(20); } };
  const start = () => {
    const env = { ...process.env, HOME: home, USERPROFILE: home, JARVIS_DATA_DIR: data };
    for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_HANDS$|^JARVIS_AGENT$/.test(k)) delete env[k];
    const child = spawn(process.execPath, [fileURLToPath(new URL('../sidekick.mjs', import.meta.url))], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    const out = []; let buf = '';
    child.stdout.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) { try { out.push(JSON.parse(buf.slice(0, i))); } catch {} } });
    const s = {
      send: (m) => child.stdin.write(`${JSON.stringify(m)}\n`),
      state: () => out.filter((m) => m.type === 'panel' && m.msg?.kind === 'state').at(-1)?.msg.state,
      facts: () => s.state()?.facts.map((f) => f.text) ?? [],
      async ask(text) {
        const from = out.length, events = () => out.slice(from).filter((m) => m.type === 'ui' && m.msg?.kind === 'agent').map((m) => m.msg.e);
        s.send({ type: 'voice', text, ms: 5 });
        await until(() => events().some((e) => e.type === 'done' || e.type === 'error'), text);
        await until(() => !s.state()?.busy, 'idle');
        return events().map((e) => (e.type === 'text' ? e.text : e.type === 'error' ? e.message : '')).join('');
      },
      stop: () => new Promise((r) => { child.once('exit', r); child.stdin.end(); }),
    };
    return s;
  };
  const all = () => JSON.stringify(chats.at(-1));
  const file = (n) => path.join(data, 'Jarvis', 'Data', n);
  let s = start();
  try {
    s.send({ type: 'ob_done' }); s.send({ type: 'panel_open' });
    await until(() => s.state(), 'the panel');
    s.send({ type: 'panel_local_add', label: 'Fake', baseUrl: `http://127.0.0.1:${server.address().port}`, key: '', images: true });
    await until(() => s.state()?.model?.provider === 'local', 'the model');
    s.send({ type: 'menu', id: 'speechlang:ar-SA' });
    await until(() => s.state().voice.lang === 'ar-SA', 'Arabic');

    script = [{ name: 'remember_fact', args: { text: 'قهوة سامي المفضلة فلات وايت' } }, 'حفظتها.'];
    await s.ask('تذكر أن قهوتي المفضلة فلات وايت');
    assert.deepEqual(s.facts(), ['قهوة سامي المفضلة فلات وايت'], 'in What I remember');
    assert.match(all(), /Saved as f/, 'the model only hears it is saved once it is');
    script = [{ name: 'remember_fact', args: { text: 'قهوة سامي المفضّلة: الفلات وايت' } }, 'محفوظة.'];
    await s.ask('احفظ عندك قهوتي المفضلة فلات وايت');
    assert.equal(s.facts().length, 1, 'asked twice, kept once');
    script = [{ name: 'remember_fact', args: { text: 'كلمة المرور قطة' } }, 'ما أحفظ كلمات المرور.'];
    await s.ask('تذكر كلمة المرور قطة'); assert.equal(s.facts().length, 1); assert.match(all(), /Not saved/);

    await s.stop(); s = start(); s.send({ type: 'panel_open' });
    await until(() => s.state()?.model && s.facts().length === 1, 'kept over a restart');
    script = [{ name: 'recall_memory', args: { query: 'مشروبي' } }, 'فلات وايت.'];
    assert.match(await s.ask('وش أطلب لي من الكوفي؟'), /فلات وايت/);
    assert.match(JSON.stringify(chats.at(-1).messages.at(-1)), /فلات وايت/, 'recalled');

    // Forgotten from the panel: out of the list, the file, the prompt and the conversation, also after a restart.
    s.send({ type: 'menu', id: `forget:${s.state().facts[0].id}` });
    await until(() => s.facts().length === 0, 'forgotten');
    const clean = async (q) => { await s.ask(q); assert.ok(!/فلات/.test(all()), q); };
    await clean('طيب والحين');
    await s.stop(); s = start(); s.send({ type: 'panel_open' });
    await until(() => s.state()?.model, 'the model again');
    await clean('وش قهوتي');
    for (const n of ['memory.json', 'memory.json.bak']) assert.ok(!fs.readFileSync(file(n), 'utf8').includes('فلات'), n);
    // Forgotten by asking.
    script = [{ name: 'remember_fact', args: { text: 'موقف سامي في الدور الثالث' } }, 'حفظته.'];
    await s.ask('تذكر أن موقفي في الدور الثالث');
    script = [{ name: 'forget_fact', args: { id: s.state().facts[0].id } }, 'نسيته.'];
    await s.ask('انس موقفي'); assert.deepEqual(s.facts(), []);
    await s.ask('وين موقفي'); assert.ok(!/الثالث/.test(all()));

    // The model is out: kept in their own words and said so, once however often they try, and reworded once it's back.
    mode = 'down';
    assert.match(await s.ask('تذكر أن مكتبي في برج المملكة'), /لكن حفظت/);
    assert.match(await s.ask('تذكر أن مكتبي في برج المملكة'), /لكن حفظت/);
    assert.deepEqual(s.facts(), ['مكتبي في برج المملكة']);
    assert.doesNotMatch(await s.ask('وش الأخبار اليوم'), /حفظت/);
    mode = 'ok';
    script = [{ name: 'remember_fact', args: { text: 'مكتب سامي في برج المملكة' } }, 'تم.'];
    await s.ask('تذكر أن مكتبي في برج المملكة');
    assert.deepEqual(s.facts(), ['مكتب سامي في برج المملكة']);

    // The disk is out: nothing is claimed.
    if (process.getuid?.() !== 0) {
      fs.chmodSync(path.dirname(file('memory.json')), 0o500);
      try {
        script = [{ name: 'remember_fact', args: { text: 'سامي عنده قطة اسمها ميسو' } }, 'ما انحفظت.'];
        await s.ask('تذكر أن عندي قطة اسمها ميسو');
        assert.match(all(), /Not saved: this computer/); assert.equal(s.facts().length, 1);
      } finally { fs.chmodSync(path.dirname(file('memory.json')), 0o700); }
    }
    assert.ok(passes > 0, 'the background pass still runs for the rest');
    const logs = fs.readdirSync(file('logs')).map((n) => fs.readFileSync(path.join(file('logs'), n), 'utf8')).join('');
    assert.doesNotMatch(logs, /فلات|المملكة|الثالث/, 'nothing remembered is in the log');
  } finally {
    await s.stop(); server.closeAllConnections(); server.close();
  }
}
console.log('memory: ok');
process.exit(0);
