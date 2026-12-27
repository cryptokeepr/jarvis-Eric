// The Live brain: Jarvis's own prompt and tools inside a Gemini Live call. A fake Live transport plays Gemini's side;
// the tools are the real ones from tools.mjs, so Allow, allowActions and skipAllow are the real gates. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { guardTools } from '../loopguard.mjs';
import { createTools } from '../tools.mjs';
import { createLiveBrain, liveDeclarations } from '../livebrain.mjs';
import { SLOW_TOOLS } from '../tools.mjs';

const noop = async () => {};
const base = { allowActions: () => true, ui: () => {}, openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test' };

// Gemini's side of the socket, in the SDK's shape: connect({model, config, callbacks}) → session.
const fakeTransport = () => {
  const calls = [];
  const connect = async (params) => {
    const sent = [];
    const s = {
      params, sent,
      sendRealtimeInput: (m) => sent.push({ realtime: m }),
      sendClientContent: (m) => sent.push({ content: m }),
      sendToolResponse: (m) => sent.push({ tool: m }),
      close: () => {},
      server: (msg) => params.callbacks.onmessage(msg),
    };
    calls.push(s);
    return s;
  };
  return { connect, calls };
};
const until = async (fn, ms = 2000) => {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)); }
};
const responses = (s) => s.sent.filter((m) => m.tool).flatMap((m) => m.tool.functionResponses);
const callTool = (s, id, name, args) => s.server({ toolCall: { functionCalls: [{ id, name, args }] } });
const setup = ({ tools, system = () => 'You are Jarvis.', ...more } = {}) => {
  const t = fakeTransport();
  const out = [];
  const brain = createLiveBrain({ connect: t.connect, emit: (e) => out.push(e), key: 'k', tools, system, ...more });
  return { t, out, brain };
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'livebrain-'));

{ // Every tool becomes one Live function declaration (JSON Schema, no zod), and the slow ones don't block the call.
  const { tools } = createTools({ ...base, ask: async () => null });
  const [{ functionDeclarations: decls }] = liveDeclarations(tools);
  assert.deepEqual(decls.map((d) => d.name), tools.map((t) => t.name));
  const read = decls.find((d) => d.name === 'read_file');
  assert.equal(read.parametersJsonSchema.type, 'object');
  assert.deepEqual(read.parametersJsonSchema.required, ['path']);
  assert.ok(read.description.startsWith('Read a text file.'));
  assert.equal(decls.find((d) => d.name === 'web_search').behavior, 'NON_BLOCKING');
  assert.equal(decls.find((d) => d.name === 'read_file').behavior, undefined);
  JSON.stringify(decls); // plain data, sendable as is
  assert.ok(SLOW_TOOLS.has('take_screenshot'));
}

{ // The call opens with Jarvis's own context plus the spoken-reply guidance, and with every tool declared.
  const { tools } = createTools({ ...base, ask: async () => null });
  const { t, brain } = setup({ tools, system: () => 'You are Jarvis. Memory: likes tea.' });
  await brain.start();
  const { config } = t.calls[0].params;
  assert.ok(config.systemInstruction.startsWith('You are Jarvis. Memory: likes tea.'));
  assert.match(config.systemInstruction, /out loud/i);
  assert.equal(config.tools[0].functionDeclarations.length, tools.length);
  brain.stop();
}

{ // Her reply follows the language they speak (English when unsure), so an English call never gets a Spanish or Chinese reply.
  const { tools } = createTools({ ...base, ask: async () => null });
  const { t, brain } = setup({ tools, voice: 'Charon' });
  await brain.start();
  const { config } = t.calls[0].params;
  assert.match(config.systemInstruction, /reply in the language they're speaking/i);
  assert.match(config.systemInstruction, /not sure, use English/i);
  assert.match(config.systemInstruction, /keep that one language for the whole call/i);
  assert.match(config.systemInstruction, /never switch because a bit of audio was unclear/i);
  assert.match(config.systemInstruction, /only when they clearly switch themselves/i);
  assert.doesNotMatch(config.systemInstruction, /RESPOND IN/, "'auto' (the default) pins no language");
  assert.equal(config.speechConfig.languageCode, undefined, "'auto': no language code");
  brain.stop();
}

{ // A chosen speech language (Voice settings) is named in the prompt, read on every connect; the voice is untouched.
  // Native-audio Live models pick their language from the conversation and the system instruction (Live API guide), so
  // no speechConfig.languageCode is sent.
  const { tools } = createTools({ ...base, ask: async () => null });
  let lang = 'ar-SA';
  const { t, brain } = setup({ tools, voice: 'Charon', speechLang: () => lang });
  await brain.start();
  let { config } = t.calls[0].params;
  // Regression (2026-12-27): set to Arabic, calls opened in Spanish or English. The prompt also said to follow the
  // language they're heard speaking, and English when unsure: only one rule now, and it comes last.
  assert.match(config.systemInstruction, /RESPOND IN ARABIC \(SAUDI ARABIA\)\.[^\n]*$/);
  assert.deepEqual(config.inputAudioTranscription, { languageCodes: ['ar-SA', 'en-US'] }, 'and their words are written down in it');
  assert.doesNotMatch(config.systemInstruction, /language they're speaking|use English|unless they speak another/i);
  assert.equal(config.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Charon');
  assert.equal(config.speechConfig.languageCode, undefined);
  brain.stop();
  lang = 'auto';
  await brain.start();
  ({ config } = t.calls[1].params);
  assert.doesNotMatch(config.systemInstruction, /RESPOND IN/, 'back to auto: read again on the next connect');
  brain.stop();
}

{ // A tool call runs the real tool and the answer goes back under the same call id.
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'note.txt'), 'buy milk');
  const { tools } = createTools({ ...base, ask: async () => null, workdir: dir });
  const { t, out, brain } = setup({ tools });
  await brain.start();
  const s = t.calls[0];
  callTool(s, 'c1', 'read_file', { path: path.join(dir, 'note.txt') });
  await until(() => responses(s).length);
  assert.deepEqual(responses(s), [{ id: 'c1', name: 'read_file', response: { output: 'buy milk' } }]);
  callTool(s, 'c2', 'nope', {});
  await until(() => responses(s).length === 2);
  assert.equal(responses(s)[1].id, 'c2');
  assert.match(responses(s)[1].response.error, /nope/);
  assert.ok(out.some((e) => e.type === 'tool' && e.name === 'read_file'), 'the caller hears which tool ran');
  brain.stop();
  fs.rmSync(dir, { recursive: true, force: true });
}

// A risky tool (run_command with rm, an ASK step) raises the same Allow prompt as in Classic: Allow runs it, a no
// refuses it and tells Gemini so; with skipAllow on, it runs without asking.
for (const { skipAllow, answer, runs, asks } of [
  { skipAllow: false, answer: 'Allow', runs: true, asks: 1 },
  { skipAllow: false, answer: null, runs: false, asks: 1 },
  { skipAllow: true, answer: null, runs: true, asks: 0 },
]) {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'x.txt'), 'hi');
  const asked = [];
  const { tools } = createTools({ ...base, workdir: dir, skipAllow: () => skipAllow, ask: async (o) => { asked.push(o.placeholder); return answer; } });
  const { t, brain } = setup({ tools });
  await brain.start();
  const s = t.calls[0];
  callTool(s, 'rm1', 'run_command', { command: 'rm -f x.txt' });
  await until(() => responses(s).length);
  const [r] = responses(s);
  assert.equal(r.id, 'rm1');
  assert.equal(asked.length, asks, `skipAllow ${skipAllow}: Allow asked ${asks}×`);
  assert.equal(!fs.existsSync(path.join(dir, 'x.txt')), runs, `answer ${answer}: ran ${runs}`);
  if (!runs) assert.match(r.response.error, /said no/);
  brain.stop();
  fs.rmSync(dir, { recursive: true, force: true });
}

{ // A call Gemini cancels (they cut in) is aborted, and no answer is sent for it.
  let seen = null;
  const slowTool = { name: 'web_fetch', description: 'Fetch a page.', parameters: z.object({ url: z.string() }),
    execute: (args, { signal }) => new Promise((_, rej) => { seen = signal; signal.addEventListener('abort', () => rej(new Error('aborted'))); }) };
  const { t, out, brain } = setup({ tools: [slowTool] });
  await brain.start();
  const s = t.calls[0];
  callTool(s, 'w1', 'web_fetch', { url: 'https://example.com' });
  await until(() => seen);
  s.server({ toolCallCancellation: { ids: ['w1'] } });
  await until(() => out.some((e) => e.type === 'toolEnd'));
  assert.equal(seen.aborted, true);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(responses(s), [], 'nothing answered for a cancelled call');
  brain.stop();
}

{ // A screenshot comes back to Gemini as a picture in the call, with its text as the tool's answer.
  const shot = { name: 'take_screenshot', description: 'Look at the screen.', parameters: z.object({}),
    execute: async () => ({ content: [{ type: 'text', text: 'Screenshot of the main display.' }, { type: 'image', mediaType: 'image/jpeg', data: 'SlBH' }] }) };
  const { t, brain } = setup({ tools: [shot] });
  await brain.start();
  const s = t.calls[0];
  callTool(s, 's1', 'take_screenshot', {});
  await until(() => responses(s).length);
  assert.deepEqual(s.sent.filter((m) => m.realtime?.video), [{ realtime: { video: { data: 'SlBH', mimeType: 'image/jpeg' } } }]);
  assert.deepEqual(responses(s), [{ id: 's1', name: 'take_screenshot', response: { output: 'Screenshot of the main display.' } }]);
  brain.stop();
}

{ // Agent news waits for a quiet moment: while she talks or a tool runs it's held, then it goes into the call as text.
  let finish;
  const wait = { name: 'list_windows', description: 'List windows.', parameters: z.object({}), execute: () => new Promise((r) => { finish = r; }) };
  const { t, brain } = setup({ tools: [wait] });
  await brain.start();
  const s = t.calls[0];
  const notes = () => s.sent.filter((m) => m.realtime?.text).map((m) => m.realtime.text);
  assert.equal(brain.quiet(), true);
  s.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AQID' } }] } } });
  assert.equal(brain.quiet(), false, 'speaking is not quiet');
  brain.news('Agent "docs" finished.');
  assert.deepEqual(notes(), []);
  s.server({ serverContent: { turnComplete: true } });
  assert.deepEqual(notes(), ['Agent "docs" finished.'], 'sent once she stops talking');
  callTool(s, 'l1', 'list_windows', {});
  await until(() => finish);
  assert.equal(brain.quiet(), false, 'a running tool is not quiet');
  brain.news('Agent "mail" failed.');
  assert.equal(notes().length, 1);
  finish('Finder');
  await until(() => responses(s).length);
  assert.equal(notes().length, 1, 'still held while she answers the tool result');
  s.server({ serverContent: { turnComplete: true } });
  assert.equal(notes().length, 2);
  assert.equal(notes()[1], 'Agent "mail" failed.');
  brain.stop();
}

{ // Parallel calls in one turn get ONE toolResponse holding every answer, sent once the last is done: one per result
  // made her answer once per result (she said the same thing twice). A cancelled one is left out of the batch.
  const gates = {};
  const mk = (name) => ({ name, description: name, parameters: z.object({}), execute: (args, { signal, toolCallId }) => new Promise((res, rej) => { gates[toolCallId] = res; signal.addEventListener('abort', () => rej(new Error('aborted'))); }) });
  const { t, brain } = setup({ tools: [mk('read_window'), mk('list_windows'), mk('web_fetch')] });
  await brain.start();
  const s = t.calls[0];
  s.server({ toolCall: { functionCalls: [{ id: 'p1', name: 'read_window', args: {} }, { id: 'p2', name: 'list_windows', args: {} }, { id: 'p3', name: 'web_fetch', args: {} }] } });
  await until(() => gates.p1 && gates.p2 && gates.p3);
  gates.p1('window one');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.sent.filter((m) => m.tool).length, 0, 'nothing sent while one of the batch still runs');
  s.server({ toolCallCancellation: { ids: ['p3'] } });
  gates.p2('two windows');
  await until(() => s.sent.some((m) => m.tool));
  await new Promise((r) => setTimeout(r, 20));
  const sent = s.sent.filter((m) => m.tool);
  assert.equal(sent.length, 1, 'one toolResponse');
  assert.deepEqual(sent[0].tool.functionResponses.map((r) => [r.id, r.response.output]), [['p1', 'window one'], ['p2', 'two windows']]);
  brain.stop();
}

{ // A slow call (NON_BLOCKING) never holds back a quick one's answer: Gemini waits on the quick one, so she'd go silent
  // for as long as act_in_app sits on an Allow prompt. And a call they cut off, whose tool ignores the abort, holds
  // nothing back either. toolEnd fires as its answer goes out, so a held drawing starts its wait from the answer.
  const gates = {};
  const mk = (name, { ignoresAbort = false } = {}) => ({ name, description: name, parameters: z.object({}), execute: (args, { signal, toolCallId }) => new Promise((res, rej) => { gates[toolCallId] = res; if (!ignoresAbort) signal.addEventListener('abort', () => rej(new Error('aborted'))); }) });
  const slow = new Set(['act_in_app', 'read_window', 'list_windows']);
  const { t, out, brain } = setup({ slow, tools: [mk('remember_commitment'), mk('draw'), mk('act_in_app'), mk('read_window'), mk('list_windows', { ignoresAbort: true })] });
  await brain.start();
  const s = t.calls[0];
  const answered = () => responses(s).map((r) => r.id);
  const ended = () => out.filter((e) => e.type === 'toolEnd').map((e) => e.id);
  s.server({ toolCall: { functionCalls: [{ id: 'q1', name: 'remember_commitment', args: {} }, { id: 'q2', name: 'draw', args: {} }, { id: 's1', name: 'act_in_app', args: {} }] } });
  await until(() => gates.q1 && gates.q2 && gates.s1);
  gates.q1('saved');
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(ended(), [], 'no toolEnd before its answer goes out');
  gates.q2('drawn');
  await until(() => answered().length === 2);
  assert.deepEqual(answered(), ['q1', 'q2'], 'the quick ones are answered while act_in_app still runs');
  assert.deepEqual(ended(), ['q1', 'q2']);
  gates.s1('done');
  await until(() => answered().length === 3);
  s.server({ toolCall: { functionCalls: [{ id: 'r1', name: 'read_window', args: {} }, { id: 'r2', name: 'list_windows', args: {} }] } });
  await until(() => gates.r1 && gates.r2);
  s.server({ toolCallCancellation: { ids: ['r2'] } });
  gates.r1('the window');
  await until(() => answered().includes('r1'));
  assert.ok(!answered().includes('r2'), 'the cancelled call gets no answer');
  assert.equal(out.find((e) => e.type === 'toolEnd' && e.id === 'r2')?.ok, false);
  brain.stop();
}


{ // Same Live packet as the observed double open. Captions can arrive in fragments.
  const effects = [];
  const open = { name: 'open', description: 'Open', parameters: z.object({ target: z.string(), app: z.string().optional() }),
    execute: async ({ target }) => { effects.push(target); return 'Opened ' + target; } };
  const { t, brain } = setup({ tools: [open] });
  await brain.start();
  const s = t.calls[0], hear = (text) => s.server({ serverContent: { inputTranscription: { text } } });
  const item = (id, target) => ({ id, name: 'open', args: { target } });
  hear('افتح يوتيوب، لا، بدل كذا');
  s.server({ serverContent: { inputTranscription: { text: ' افتح الآلة الحاسبة' } },
    toolCall: { functionCalls: [item('old', 'https://www.youtube.com'), item('new', 'Calculator')] } });
  await until(() => responses(s).length >= 1);
  assert.deepEqual(effects, ['Calculator']);
  hear(' لا، بدل كذا افتح الآلة الحاسبة');
  callTool(s, 'dup', 'open', { app: 'Calculator', target: 'Calculator' });
  await until(() => responses(s).some(r => r.id === 'dup'));
  assert.deepEqual(effects, ['Calculator']);
  hear(' لا بدل كذا افتح التقويم');
  callTool(s, 'last', 'open', { target: 'Calendar' });
  await until(() => responses(s).some(r => r.id === 'last'));
  assert.deepEqual(effects, ['Calculator', 'Calendar']);
  assert.match(JSON.stringify(responses(s).find(r => r.id === 'last')), /Calculator/);
  brain.stop();
}

{ // A replacement stops in-flight work and its queued follow-up, even without provider cancellation.
  let release, oldSignal;
  const effects = [];
  const open = { name: 'open', description: 'Open', parameters: z.object({ target: z.string() }),
    execute: async ({ target }, { signal }) => {
      if (target === 'Calendar') { oldSignal = signal; await new Promise(r => { release = r; }); }
      signal.throwIfAborted();
      effects.push(target);
      return target;
    } };
  const { t, brain } = setup({ tools: [open] });
  await brain.start();
  const s = t.calls[0], hear = text => s.server({ serverContent: { inputTranscription: { text } } });
  hear('افتح التقويم ثم افتح يوتيوب');
  s.server({ toolCall: { functionCalls: ['Calendar', 'YouTube'].map(target => ({ id: target, name: 'open', args: { target } })) } });
  await until(() => release);
  assert.deepEqual(effects, []);
  hear(' لا، بدل كذا افتح الحاسبة');
  assert.ok(oldSignal.aborted);
  release();
  callTool(s, 'new', 'open', { target: 'Calculator' });
  await until(() => responses(s).length);
  assert.deepEqual(effects, ['Calculator']);
  assert.deepEqual(responses(s).map(r => r.id), ['new']);
  brain.stop();
}

{ // Correction before dispatch, including the empty target observed in Live.
  const effects = [];
  const open = { name: 'open', description: 'Open', parameters: z.object({ target: z.string() }),
    execute: async ({ target }) => { effects.push(target); return target; } };
  const { t, brain } = setup({ tools: [open] });
  await brain.start();
  const s = t.calls[0];
  const hear = text => s.server({ serverContent: { inputTranscription: { text } } });
  hear('افتح التقويم');
  callTool(s, 'before', 'open', { target: 'Calendar' });
  hear(' لا، بدل كذا');
  callTool(s, 'too-early', 'open', { target: 'Calendar' });
  await until(() => responses(s).length);
  assert.deepEqual(effects, []);
  hear(' افتح الآلة الحاسبة');
  callTool(s, 'replacement', 'open', { app: 'Calculator', target: '' });
  await until(() => responses(s).some(r => r.id === 'replacement'));
  assert.deepEqual(effects, ['Calculator']);
  assert.ok(!responses(s).some(r => r.id === 'before'));
  brain.stop();
}

{ // A completed effect is not rolled back. A late result in the same group is suppressed.
  const effects = [];
  let release;
  const open = { name: 'open', description: 'Open', parameters: z.object({ target: z.string() }),
    execute: async ({ target }) => { effects.push(target); return 'Opened ' + target; } };
  const hold = { name: 'hold', description: 'hold', parameters: z.object({}), execute: () => new Promise(r => { release = r; }) };
  const { t, brain } = setup({ tools: [open, hold] });
  await brain.start();
  const s = t.calls[0];
  s.server({ serverContent: { inputTranscription: { text: 'Open Calendar' } } });
  s.server({ toolCall: { functionCalls: [{ id: 'a', name: 'open', args: { target: 'Calendar' } }, { id: 'b', name: 'hold', args: {} }] } });
  await until(() => effects.length && release);
  s.server({ serverContent: { turnComplete: true } });
  s.server({ serverContent: { inputTranscription: { text: 'No,' } } });
  s.server({ serverContent: { inputTranscription: { text: ' instead open Calculator' } } });
  release('late');
  callTool(s, 'c', 'open', { target: 'Calculator' });
  await until(() => responses(s).length);
  assert.deepEqual(effects, ['Calendar', 'Calculator']);
  assert.deepEqual(responses(s).map(r => r.id), ['c']);
  assert.match(responses(s)[0].response.previousEffect, /Calendar/);
  brain.stop();
}

{ // Ordered dependencies cross the Live blocking/non-blocking response groups.
  const effects = [];
  let release;
  const tools = ['open', 'act_in_app'].map(name => ({ name, description: name, parameters: z.object({}),
    execute: async () => { if (name === 'open') await new Promise(r => { release = r; }); effects.push(name); return name; } }));
  const { t, brain } = setup({ tools });
  await brain.start();
  const s = t.calls[0];
  s.server({ serverContent: { inputTranscription: { text: 'افتح سفاري ثم ابحث عن الطقس' } } });
  const packet = { toolCall: { functionCalls: tools.map(({ name }) => ({ id: name, name, args: {} })) } };
  s.server(packet);
  await until(() => release);
  assert.deepEqual(effects, []);
  release();
  await until(() => responses(s).length === 2);
  s.server(packet);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(effects, ['open', 'act_in_app']);
  brain.stop();
}

// 18:08: a late browser result and brand new calls under the calculator request.
for (const boundary of ['turnComplete', 'interrupted']) {
  let release, signal;
  const effects = [];
  const tools = ['open', 'read_window', 'act_in_app'].map(name => ({
    name, description: name, parameters: z.object({}),
    execute: async (_, ctx) => {
      effects.push(ctx.toolCallId);
      if (ctx.toolCallId === 'fill') {
        signal = ctx.signal;
        await new Promise(r => { release = r; }); // native result arrives even after abort
      }
      return name;
    },
  }));
  const { t, brain, out } = setup({ tools });
  await brain.start();
  const s = t.calls[0], hear = text => s.server({ serverContent: { inputTranscription: { text } } });
  hear('افتح يوتيوب ثم ابحث عن BMW');
  callTool(s, 'fill', 'act_in_app', {});
  callTool(s, 'queued', 'act_in_app', {});
  await until(() => release);
  s.server({ serverContent: { [boundary]: true } });
  hear('افتح لي ');
  assert.equal(signal.aborted, false);
  hear('الآلة الحاسبة');
  callTool(s, 'calc', 'open', { target: 'Calculator' });
  await until(() => responses(s).some(r => r.id === 'calc'));
  release();
  if (boundary === 'interrupted') hear(' افتح لي الآلة الحاسبة');
  callTool(s, 'retry', 'act_in_app', {});
  callTool(s, 'read', 'read_window', {});
  callTool(s, 'repeat', 'open', { target: 'Calculator' });
  await until(() => responses(s).some(r => r.id === 'repeat'));
  assert.deepEqual(effects, ['fill', 'calc']);
  assert.ok(signal.aborted);
  assert.ok(!responses(s).some(r => ['fill', 'queued'].includes(r.id)));
  assert.equal(out.filter(e => e.type === 'replacement').length, 1);
  s.server({ serverContent: { turnComplete: true } });
  hear('ابحث عن BMW في يوتيوب');
  callTool(s, 'fresh', 'act_in_app', {});
  await until(() => responses(s).some(r => r.id === 'fresh'));
  assert.deepEqual(effects, ['fill', 'calc', 'fresh']);
  brain.stop();
}

// 20:01: Calculator opened in a new turn, but its transcript matched no known
// phrase, so the old fill kept running and pressed Return five seconds later.
// The model's own open is the evidence then, whatever words were transcribed.
for (const boundary of ['turnComplete', 'interrupted']) {
  for (const [text, stops, target = 'Calculator'] of [
    ['طيب افتح لي الحاسبة الحين', true],
    ['الحاسبة', true],
    ['افتحلي الاله الحاسبه يا جارفيس', true],
    ['put the calculator up', true],
    ['افتح برنامج غير معروف', true, 'Notes'],
    ['وبعدين افتح الحاسبة', false],
    ['كمان افتح الحاسبة', false],
    ['وافتح الحاسبة', false],
    ['also open the calculator', false],
    ['open the calculator too', false],
  ]) {
    let release, signal;
    const effects = [];
    const tools = ['open', 'act_in_app', 'web_search'].map(name => ({
      name, description: name, parameters: z.object({ target: z.string().optional() }),
      execute: async (_, ctx) => {
        effects.push(ctx.toolCallId);
        if (ctx.toolCallId === 'fill') { signal = ctx.signal; await new Promise(r => { release = r; }); }
        if (ctx.toolCallId === 'research') await new Promise(r => setTimeout(r, 30));
        return name;
      },
    }));
    const { t, brain, out } = setup({ tools });
    const label = `${boundary}: ${text}`;
    await brain.start();
    const s = t.calls[0], hear = text => s.server({ serverContent: { inputTranscription: { text } } });
    hear('افتح يوتيوب ثم ابحث عن BMW');
    callTool(s, 'fill', 'act_in_app', {});
    callTool(s, 'queued', 'act_in_app', {});
    callTool(s, 'research', 'web_search', {});
    await until(() => release);
    s.server({ serverContent: { [boundary]: true } });
    hear(text);
    callTool(s, 'calc', 'open', { target });
    if (!stops) release();
    await until(() => responses(s).some(r => r.id === 'calc'));
    assert.equal(signal.aborted, stops, label);
    if (stops) release();
    await until(() => responses(s).some(r => r.id === 'research')); // background work is not the replaced task
    assert.deepEqual(effects.filter(id => id !== 'research'), stops ? ['fill', 'calc'] : effects.filter(id => id !== 'research'), label);
    assert.equal(effects.includes('queued'), !stops, label);
    assert.equal(out.filter(e => e.type === 'cancelled').length, stops ? 2 : 0, label);
    const answer = responses(s).find(r => r.id === 'calc').response;
    assert.equal(/cancelled/.test(answer.note ?? ''), stops, label);
    // The rest of the transcript arriving late must not replace the replacement.
    hear(' افتح الحاسبة');
    callTool(s, 'again', 'open', { target });
    await until(() => responses(s).some(r => r.id === 'again'));
    if (stops && target === 'Calculator') assert.equal(effects.includes('again'), false, label);
    // A new request afterwards is free to act in an app again.
    s.server({ serverContent: { turnComplete: true } });
    hear('ابحث عن BMW في يوتيوب');
    callTool(s, 'fresh', 'act_in_app', {});
    await until(() => responses(s).some(r => r.id === 'fresh'));
    assert.ok(effects.includes('fresh'), label);
    brain.stop();
  }
}

// 20:18: the words arrived during the fill, but Gemini held its open until the
// fill had finished. The transcript alone has to stop the old task in time.
for (const boundary of ['turnComplete', 'interrupted']) {
  for (const [text, stops, more = []] of [
    ['طيب خلاص أبغى الحاسبة الحين', true],
    ['طيب خلاص ابغا الآلة الحاسبة', true],
    ['عطني الحاسبة بدالها', true],
    ['actually I want the calculator', true],
    ['افتح الحاسبة واكتب خمسة', true, ['type']],
    ['كمان أبغى الحاسبة', false],
    ['ما أبغى الحاسبة', false],
    ['لا تفتح الحاسبة', false],
    ["I don't want the calculator", false],
    ['أبغى نتائج يوتيوب الجديدة', false], // the app already in use: a refinement, not a switch
    ['وش هي الحاسبة', false],
  ]) {
    let release, signal;
    const effects = [], label = `${boundary}: ${text}`;
    const tools = ['open', 'act_in_app'].map(name => ({ name, description: name, parameters: z.object({ target: z.string().optional() }),
      execute: async (_, ctx) => {
        effects.push(ctx.toolCallId);
        if (ctx.toolCallId === 'fill') { signal = ctx.signal; await new Promise(r => { release = r; }); }
        return name;
      } }));
    const { t, brain, out } = setup({ tools });
    await brain.start();
    const s = t.calls[0], hear = text => s.server({ serverContent: { inputTranscription: { text } } });
    hear('افتح يوتيوب وابحث عن BMW');
    callTool(s, 'fill', 'act_in_app', {});
    await until(() => release);
    s.server({ serverContent: { [boundary]: true } });
    for (const piece of text.split(/(?= )/)) hear(piece);
    assert.equal(signal.aborted, stops, label); // before any tool call
    release();
    if (stops) {
      callTool(s, 'calc', 'open', { target: 'Calculator' });
      callTool(s, 'type', 'act_in_app', {});
      callTool(s, 'again', 'open', { target: 'Calculator' });
      await until(() => responses(s).some(r => r.id === 'again') && responses(s).some(r => r.id === 'type'));
      assert.deepEqual(effects, ['fill', 'calc', ...more], label);
      assert.equal(out.filter(e => e.type === 'replacement').length, 1, label);
    }
    brain.stop();
  }
}

// 20:31: "open Calculator" then "open Edge" in one breath. The model heard both,
// but the transcript still ended at Calculator, and Edge was refused.
{
  const run = async (prior, text, targets) => {
    const effects = [];
    const tools = ['open', 'act_in_app'].map(name => ({ name, description: name, parameters: z.object({ target: z.string().optional(), app: z.string().optional() }),
      execute: async args => { effects.push(args.target ?? name); return name; } }));
    const { t, brain } = setup({ tools });
    await brain.start();
    const s = t.calls[0], hear = text => s.server({ serverContent: { inputTranscription: { text } } });
    hear(prior.text);
    callTool(s, 'prior', 'open', prior.args);
    await until(() => responses(s).length === 1);
    s.server({ serverContent: { turnComplete: true } });
    hear(text);
    s.server({ toolCall: { functionCalls: targets.map((args, i) => ({ id: `n${i}`, name: args.do ?? 'open', args })) } });
    await until(() => responses(s).length === 1 + targets.length);
    brain.stop();
    return effects.slice(1);
  };
  const calendar = { text: 'افتح التقويم', args: { target: 'Calendar' } };
  const youtube = { text: 'افتح يوتيوب في كروم وابحث عن BMW', args: { target: 'https://www.youtube.com', app: 'Google Chrome' } };
  const calc = { target: 'Calculator' }, edge = { target: 'Microsoft Edge' };
  assert.deepEqual(await run(calendar, 'افتح الآلة الحاسبة', [calc, edge, edge]), ['Calculator', 'Microsoft Edge']);
  // The old task still can't come back that way, and a wrong app alone is still refused.
  assert.deepEqual(await run(youtube, 'افتح الآلة الحاسبة', [calc, { target: 'https://www.youtube.com' },
    { target: 'https://www.youtube.com/results?q=BMW', app: 'Microsoft Edge' }, { target: 'Google Chrome' }, { do: 'act_in_app' }]), ['Calculator']);
  assert.deepEqual(await run(youtube, 'افتح الآلة الحاسبة', [{ target: 'Calendar' }]), []);
  assert.deepEqual(await run(calendar, 'لا، بدل كذا افتح الآلة الحاسبة', [calc, edge]), ['Calculator']);
}

// A compound replacement cancels the old task and still runs its own steps.
{
  let release, signal;
  const effects = [];
  const tools = ['open', 'act_in_app'].map(name => ({ name, description: name, parameters: z.object({ target: z.string().optional() }),
    execute: async (_, ctx) => {
      effects.push(ctx.toolCallId);
      if (ctx.toolCallId === 'fill') { signal = ctx.signal; await new Promise(r => { release = r; }); }
      return name;
    } }));
  const { t, brain } = setup({ tools });
  await brain.start();
  const s = t.calls[0], hear = text => s.server({ serverContent: { inputTranscription: { text } } });
  hear('ابحث عن BMW في يوتيوب');
  callTool(s, 'fill', 'act_in_app', {});
  await until(() => release);
  s.server({ serverContent: { turnComplete: true } });
  hear('افتح سفاري وابحث عن الطقس');
  callTool(s, 'safari', 'open', { target: 'Safari' });
  callTool(s, 'weather', 'act_in_app', {});
  await until(() => responses(s).some(r => r.id === 'weather'));
  assert.ok(signal.aborted);
  assert.deepEqual(effects, ['fill', 'safari', 'weather']);
  release();
  brain.stop();
}

// A new utterance can extend a standalone app name into a multi-step task.
{
  const effects = [];
  const tools = ['open', 'act_in_app'].map(name => ({ name, description: name, parameters: z.object({}),
    execute: async (_, ctx) => { effects.push(ctx.toolCallId); return name; } }));
  const { t, brain } = setup({ tools });
  await brain.start();
  const s = t.calls[0], hear = text => s.server({ serverContent: { inputTranscription: { text } } });
  hear('افتح التقويم');
  callTool(s, 'calendar', 'open', { target: 'Calendar' });
  await until(() => responses(s).length);
  s.server({ serverContent: { turnComplete: true } });
  hear('افتح سفاري');
  hear(' ثم ابحث عن الطقس');
  callTool(s, 'safari', 'open', { target: 'Safari' });
  callTool(s, 'weather', 'act_in_app', {});
  await until(() => responses(s).length === 3);
  assert.deepEqual(effects, ['calendar', 'safari', 'weather']);
  brain.stop();
}

// Exercise the real Mac open adapter and safety guard. Replace only the OS
// launcher; never open a real app, even on a failed assertion.
if (process.platform === 'darwin') {
  const dir = tmp(), original = process.env.PATH;
  const { tools } = createTools({ ...base, ask: async () => null });
  const { t, brain, out } = setup({ tools: guardTools(tools) });
  try {
    fs.writeFileSync(path.join(dir, 'open'), '#!/bin/sh\necho "$@" >> "$0.log"\n', { mode: 0o700 });
    process.env.PATH = dir;
    await brain.start();
    const s = t.calls[0];
    s.server({ serverContent: { inputTranscription: { text: 'افتح يوتيوب لا بدل كذا افتح الآلة الحاسبة' } },
      toolCall: { functionCalls: [
        { id: 'web', name: 'open', args: { target: 'https://www.youtube.com' } },
        { id: 'app', name: 'open', args: { app: 'Calculator', target: '' } },
        { id: 'again', name: 'open', args: { target: 'Calculator' } },
      ] } });
    await until(() => responses(s).length === 3);
    assert.equal(fs.readFileSync(path.join(dir, 'open.log'), 'utf8'), '-a Calculator\n');
    assert.deepEqual(out.filter(e => e.type === 'dispatch').map(e => e.id), ['app']);
    assert.deepEqual(out.filter(e => e.type === 'skipped').map(e => e.cause), ['rejected', 'duplicate']);
  } finally {
    process.env.PATH = original;
    brain.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

{ // Scrolling on and on ends when they speak, with an answer. The request's own words arriving late don't end it.
  let spoke = null, aborted = null;
  const tools = [{ name: 'act_in_app', description: 'x', parameters: z.object({}), execute: (a, ctx) => new Promise((res) => {
    spoke = ctx.spoke; aborted = ctx.signal;
    ctx.spoke.addEventListener('abort', () => res('In Chrome: stopped.'), { once: true });
  }) }];
  const { t, brain } = setup({ tools });
  await brain.start(); await until(() => t.calls.length);
  const s = t.calls[0];
  s.server({ setupComplete: {} });
  s.server({ serverContent: { inputTranscription: { text: 'keep scrolling' } } });
  callTool(s, 'k1', 'act_in_app', {});
  await until(() => spoke);
  s.server({ serverContent: { inputTranscription: { text: ' until I say so' } } });
  assert.equal(spoke.aborted, false, 'late words of the same request');
  const now = Date.now; Date.now = () => now() + 5000;
  try { s.server({ serverContent: { inputTranscription: { text: ' stop' } } }); } finally { Date.now = now; }
  assert.equal(spoke.aborted, true);
  assert.equal(aborted.aborted, false, 'told to stop, not cancelled');
  await until(() => responses(s).length);
  assert.match(responses(s)[0].response.output, /stopped/);
  brain.stop();
}

console.log('livebrain: ok');
