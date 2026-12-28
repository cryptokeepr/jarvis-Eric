// The language of the replies, picked apart from the one they speak: the rule and the app's own lines, what Arabic
// replies need to be spoken well, the beats, an open Live call changing over, and (macOS) the real sidekick.mjs in
// Classic: switched mid-conversation, asked in both languages, and restarted. Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ARABIC_BEATS, beatsFor, failedLine, voiceFailedLine, fixedLanguageRule, languageLine, lineIn, replyLanguage, spokenLanguages } from '../language.mjs';
import { createLiveBrain } from '../livebrain.mjs';
import { BEATS, createSpeaker } from '../speaker.mjs';
import { SpeechText, endsWithQuestion, speakable } from '../speech.mjs';
import { everyLine } from '../errors.mjs';

const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const ARABIC = /\p{Script=Arabic}/u;

{ // The pick wins over the language they speak; with none it's the same as they speak.
  assert.equal(replyLanguage('en-US', 'ar-SA'), 'en-US');
  assert.equal(replyLanguage('ar-SA', 'auto'), 'ar-SA');
  assert.equal(replyLanguage('', 'ar-SA'), 'ar-SA');
  assert.equal(replyLanguage('xx', undefined), 'auto');
  assert.match(fixedLanguageRule('ar-SA'), /^RESPOND IN ARABIC/);
  assert.equal(fixedLanguageRule('auto'), '');
  assert.match(languageLine('en-US'), /English/);
  assert.match(languageLine('auto'), /the one they write or speak/);
  assert.deepEqual(spokenLanguages('ar-SA', 'en-US'), ['ar-SA', 'en-US']);
  assert.deepEqual(spokenLanguages('en-US', 'ar-SA'), ['en-US', 'ar-SA']);
  assert.deepEqual(spokenLanguages('auto', 'ar-SA'), [], 'heard as before');
}
{ // The app's own lines, and every way a reply can fail.
  assert.equal(lineIn('en-US', 'stopping'), 'Okay, stopping.');
  assert.equal(lineIn('auto', 'stopping'), 'Okay, stopping.');
  assert.match(lineIn('ar-SA', 'done', 'milk'), /^تم: milk/);
  for (const l of everyLine().filter((x) => x.area === 'reply')) {
    assert.match(failedLine('ar-SA', l, l.text), ARABIC, l.code);
    assert.equal(failedLine('en-US', l, l.text), l.text);
  }
}
assert.match(voiceFailedLine('ar-SA', 'Gemini is rate limiting (x)', 'Gemini', 'e'), /حد الاستخدام/);
assert.match(voiceFailedLine('ar-SA', 'scope', 'Fish Audio', 'e'), /صلاحية النطق/);
assert.match(voiceFailedLine('ar-SA', 'spend', 'Fish Audio', 'e'), /حد الإنفاق/);
assert.equal(voiceFailedLine('en-US', 'key', 'Gemini', 'e'), 'e');
{ // Arabic said aloud: its question mark ends a sentence and opens the mic, and symbols are said in Arabic.
  const out = [], s = new SpeechText((t) => out.push(t));
  s.push('تبي أفتحها؟ أو أنتظر'); assert.deepEqual(out, ['تبي أفتحها؟']);
  assert.equal(endsWithQuestion('أفتح لك تبويب جديد؟'), true);
  assert.equal(speakable('الحرارة 25°C اليوم.'), 'الحرارة 25 درجة مئوية اليوم.');
  assert.equal(speakable('الحرارة ٢٥°م اليوم.'), 'الحرارة ٢٥ درجة مئوية اليوم.');
  assert.equal(speakable('الناتج 3² تقريبًا.'), 'الناتج 3 تربيع تقريبًا.');
  assert.equal(speakable('It is 25°C in الرياض.'), 'It is 25 degrees Celsius in الرياض.', 'an English reply is as before');
  const src = [], t = new SpeechText((x) => src.push(x));
  t.push('تم.\nالمصادر: موقع\n١. بند\n'); t.flush();
  assert.deepEqual(src, ['تم.'], 'sources and lists stay on screen');
}
{ // Beats: in the reply's language, none for a language without any, and switching back remakes nothing.
  const made = [], out = []; let saved = null;
  class Voice { constructor(o) { Object.assign(this, o); } open() { return this; } say(t) { this.said = t; } end() { made.push(this.said); setImmediate(() => { this.onAudio(new Uint8Array([1, 0])); this.onEnd(); }); } abort() {} }
  const sp = createSpeaker({ emit: (m) => out.push(m), FishVoiceImpl: Voice, account: async () => ({ ok: true, credit: 5 }), beatPhrases: BEATS, bundled: () => null, beatStore: { read: () => null, write: (_, d) => { saved = d; } } });
  const until = async (fn) => { for (let i = 0; !fn(); i++) { assert.ok(i < 500, 'timed out'); await nap(5); } };
  sp.setKey('k'); await until(() => sp.ready === BEATS.length);
  sp.setBeats(beatsFor('ar-SA', BEATS)); await until(() => sp.ready === ARABIC_BEATS.length && saved?.beats[ARABIC_BEATS.at(-1)]);
  assert.ok(saved.beats[BEATS[0]], 'the English ones are still kept');
  const n = made.length; sp.setBeats(beatsFor('en-US', BEATS)); await nap(30);
  assert.equal(made.length, n); assert.equal(sp.ready, BEATS.length);
  sp.setBeats(beatsFor('fr-FR', BEATS)); assert.equal(sp.start().beat(), false);
  // Not made yet: said live, in Arabic.
  const said = []; class Live extends Voice { say(t) { said.push(t); } end() {} }
  const cold = createSpeaker({ emit: () => {}, FishVoiceImpl: Live, account: async () => ({ ok: true, credit: 5 }), beatPhrases: ARABIC_BEATS, bundled: () => null });
  cold.setKey('k'); cold.start().beat(); assert.ok(ARABIC_BEATS.includes(said.at(-1)));
}
{ // An open Live call takes a new pick at its next quiet moment, with the conversation, and news waits for it.
  const calls = [], out = []; let lang = 'en-US';
  const connect = async (params) => { const s = { params, sent: [], close() { s.closed = true; }, sendRealtimeInput: (m) => s.sent.push(m), sendClientContent: (m) => s.sent.push(m), sendToolResponse: (m) => s.sent.push(m), server: (m) => params.callbacks.onmessage(m) }; calls.push(s); return s; };
  const brain = createLiveBrain({ emit: (e) => out.push(e), tools: [], system: 'You are Jarvis.', key: 'k', connect, speechLang: 'ar-SA', replyLang: () => lang });
  const prompt = (i) => calls[i].params.config.systemInstruction;
  await brain.start();
  assert.match(prompt(0), /RESPOND IN AMERICAN ENGLISH[^\n]*$/);
  assert.deepEqual(calls[0].params.config.inputAudioTranscription, { languageCodes: ['ar-SA', 'en-US'] });
  calls[0].server({ sessionResumptionUpdate: { newHandle: 'h1', resumable: true } });
  calls[0].server({ serverContent: { inputTranscription: { text: 'وش الوقت' } } });
  lang = 'ar-SA'; brain.refresh(); await nap(5);
  assert.equal(calls.length, 1, 'never while they are talking');
  calls[0].server({ serverContent: { outputTranscription: { text: 'It is five.' } } });
  brain.news('An agent finished.');
  calls[0].server({ serverContent: { turnComplete: true } });
  await nap(5);
  assert.equal(calls.length, 2); assert.ok(calls[0].closed);
  assert.match(prompt(1), /RESPOND IN ARABIC[^\n]*$/);
  // Regression (2026-12-28): the call was resumed with its handle, and went on in English.
  assert.deepEqual(calls[1].params.config.sessionResumption, {}, 'a new session');
  assert.equal(calls[1].params.config.speechConfig.languageCode, 'ar');
  const [note, news] = calls[1].sent;
  assert.equal(note.turnComplete, false, 'told, not asked');
  assert.match(note.turns[0].parts[0].text, /Them: وش الوقت\nYou: It is five\.[^]*reply language to Arabic/);
  assert.deepEqual(news, { text: 'An agent finished.' });
  assert.ok(out.some((e) => e.type === 'relanguage' && e.code === 'ar-SA'));
  calls[1].server({ serverContent: { inputTranscription: { text: 'open it' }, turnComplete: true } }); await nap(5);
  assert.equal(calls.length, 2, 'once per change');
  assert.ok(!out.some((e) => e.type === 'error' || e.state === 'closed'));
  brain.stop();
}

// Classic, for real: what each request tells the model, what the app says itself, and what a restart keeps.
if (process.platform === 'darwin') {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-language-'))), bin = path.join(home, 'bin'), data = path.join(home, 'data');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'open'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'lsappinfo'), '#!/bin/sh\nif [ "$1" = front ]; then echo ASN:0x0-0x1:; else echo \'"CFBundleIdentifier"="com.apple.calculator"\'; fi\n', { mode: 0o755 });
  const chats = []; let broken = false;
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      if (req.url === '/v1/models') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ data: [{ id: 'fake', max_model_len: 131072 }] })); }
      if (!/chat\/completions/.test(req.url)) { res.statusCode = 404; return res.end('{}'); }
      if (broken) { res.statusCode = 400; return res.end(JSON.stringify({ error: { message: 'maximum context length exceeded' } })); }
      if (/Reply language, as set right now/.test(b)) chats.push(JSON.parse(b)); // the chat's own requests, not the memory pass
      res.setHeader('content-type', 'text/event-stream');
      for (const c of [{ delta: { role: 'assistant', content: 'Fine.' } }, { delta: {}, finish_reason: 'stop' }]) res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'fake', choices: [{ index: 0, finish_reason: null, ...c }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const until = async (fn, what) => { for (const t0 = Date.now(); ;) { const v = fn(); if (v) return v; if (Date.now() - t0 > 15000) throw new Error(`timed out: ${what}`); await nap(20); } };
  const start = () => {
    const env = { ...process.env, HOME: home, USERPROFILE: home, JARVIS_DATA_DIR: data, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_HANDS$|^JARVIS_AGENT$/.test(k)) delete env[k];
    const child = spawn(process.execPath, [fileURLToPath(new URL('../sidekick.mjs', import.meta.url))], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    const out = []; let buf = '';
    child.stdout.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) { try { out.push(JSON.parse(buf.slice(0, i))); } catch {} } });
    const s = {
      out, send: (m) => child.stdin.write(`${JSON.stringify(m)}\n`),
      state: () => out.filter((m) => m.type === 'panel' && m.msg?.kind === 'state').at(-1)?.msg.state,
      async ask(text) {
        const from = out.length, events = () => out.slice(from).filter((m) => m.type === 'ui' && m.msg?.kind === 'agent').map((m) => m.msg.e);
        s.send({ type: 'voice', text, ms: 5 });
        await until(() => events().some((e) => e.type === 'done' || e.type === 'error'), text);
        return events().map((e) => (e.type === 'text' ? e.text : e.type === 'error' ? e.message : '')).join('');
      },
      async pick(id, value) { s.send({ type: 'menu', id: `replylang:${id}` }); await until(() => s.state()?.voice.reply === value, `replylang ${id}`); },
      stop: () => new Promise((r) => { child.once('exit', r); child.kill(); }),
    };
    return s;
  };
  // What the model was told by the newest request: the prompt's rule, and the line on the message itself.
  const told = () => {
    const { messages } = chats.at(-1), text = (m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join(''));
    return { rule: text(messages[0]).match(/RESPOND IN ([A-Z]+(?: ENGLISH)?)/)?.[1], line: text(messages.filter((m) => m.role === 'user').at(-1)).match(/Reply language, as set right now: ([^\n]*)/)?.[1] };
  };
  let round = 0; // each request is its own words: the same ones within one second would be taken for the same message
  const both = async (s, rule, line, direct) => {
    round++;
    for (const q of ['وش رأيك في الفكرة', 'what do you think of it', 'طيب ليش', 'and then what'].map((t) => `${t} ${round}`)) {
      await s.ask(q);
      const t = told(); assert.equal(t.rule, rule, q); assert.match(t.line, line, q);
    }
    for (const q of ['افتح الحاسبة', 'open the calculator']) assert.match(await s.ask(q), direct, q);
  };
  let s = start();
  try {
    s.send({ type: 'ob_done' }); s.send({ type: 'panel_open' });
    await until(() => s.state(), 'the panel');
    s.send({ type: 'panel_local_add', label: 'Fake', baseUrl: `http://127.0.0.1:${server.address().port}`, key: '', images: true });
    await until(() => s.state()?.model?.provider === 'local', 'the model');
    s.send({ type: 'menu', id: 'speechlang:ar-SA' });
    await until(() => s.state().voice.lang === 'ar-SA', 'Speak in');
    assert.equal(s.state().voice.reply, '', 'as before: the language they speak');
    await s.ask('كيف الحال'); assert.equal(told().rule, 'ARABIC');

    await s.pick('en-US', 'en-US');
    await both(s, 'AMERICAN ENGLISH', /^American English/, /^Calculator is open\.$/);
    assert.equal(s.state().voice.lang, 'ar-SA', 'what it hears is left alone');
    // English to Arabic in the same conversation, for several requests in both languages.
    await s.pick('ar-SA', 'ar-SA');
    await both(s, 'ARABIC', /^Arabic/, /^فتحت لك الحاسبة\.$/);
    broken = true;
    assert.match(await s.ask('explain it'), /المحادثة طالت/, 'a failed reply says why in Arabic');
    broken = false;
    s.send({ type: 'menu', id: 'replylang:xx' }); await nap(100);
    assert.equal(s.state().voice.reply, 'ar-SA', 'only what is offered');

    await until(() => JSON.parse(fs.readFileSync(path.join(data, 'Jarvis', 'Data', 'settings.json'), 'utf8')).replyLang === 'ar-SA', 'saved');
    await s.stop(); s = start(); s.send({ type: 'panel_open' });
    await until(() => s.state()?.voice.reply === 'ar-SA', 'kept over a restart');
    await both(s, 'ARABIC', /^Arabic/, /^فتحت لك الحاسبة\.$/);
    await s.pick('en-US', 'en-US');
    await both(s, 'AMERICAN ENGLISH', /^American English/, /^Calculator is open\.$/);
  } finally {
    await s.stop(); server.closeAllConnections(); server.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
console.log('language: ok');
process.exit(0);
