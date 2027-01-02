// What older requests' tools returned is shortened for the model and kept whole in the conversation (chat.mjs). Run: npm test
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { providerRegistry, StreamResult } from '@kenkaiiii/gg-ai';
import { ChatAgent, chatHistory } from '../chat.mjs';
import { agentEvents } from '../agentstream.mjs';
import { fitContext, forDisk } from '../store.mjs';

const user = (content) => ({ role: 'user', content }), text = (t) => ({ type: 'text', text: t });
const bot = (...content) => ({ role: 'assistant', content });
const call = (name, id, args = {}) => ({ type: 'tool_call', name, id, args });
const result = (toolCallId, content, isError) => ({ role: 'tool', content: [{ type: 'tool_result', toolCallId, content, ...(isError ? { isError } : {}) }] });
const page = `البداية ${'سطر من الصفحة. '.repeat(1500)} النهاية`;
const words = (ms) => ms.filter((m) => m.role !== 'tool').map((m) => [m.role, typeof m.content === 'string' ? m.content : m.content.filter((p) => p.type === 'text')]);

// Small traffic: nothing changes, not even the array. More: what's old is shortened, what's said never is.
for (const n of [1, 2, 4, 5, 6, 10, 30, 60]) {
  const past = Array.from({ length: n }, (_, i) => [user(`سؤال ${i}`), bot(call('read_file', `c${i}`, { path: 'a' })), result(`c${i}`, 'a'.repeat(3900)), bot(text(`جواب ${i}`))]).flat();
  const now = [user('الجديد'), bot(call('web_fetch', 'now')), result('now', page)];
  const all = [...past, ...now], before = structuredClone(all), sent = chatHistory(all);
  assert.deepEqual(all, before, 'the conversation itself is not changed');
  assert.deepEqual(sent.slice(-now.length), now, 'the request in progress stays whole');
  assert.deepEqual(words(sent), words(all), 'words stay');
  if (n <= 4) assert.equal(sent, all);
  else {
    assert.match(sent[2].content[0].content, /^\[Removed to save space\. /);
    assert.equal(sent.at(-5).content[0].content.length, 3900, 'the newest finished request stays whole');
  }
  assert.deepEqual(chatHistory(sent).slice(0, 4), sent.slice(0, 4), 'shortening again changes nothing, so the cache holds');
}
// It moves in batches: over 60 small requests the older part changes only a few times.
{
  let past = [], prev = null, changes = 0;
  for (let i = 0; i < 60; i++) {
    past = [...past, user(`q${i}`), bot(call('read_file', `c${i}`)), result(`c${i}`, 'a'.repeat(2000)), bot(text('ok'))];
    const sent = JSON.stringify(chatHistory([...past, user('next')]).slice(0, -1));
    if (prev && !sent.startsWith(prev.slice(0, -1))) changes++;
    prev = sent;
  }
  assert.ok(changes > 0 && changes <= 10, `the sent history changed ${changes} times in 60 requests`);
}
// One big old request goes as soon as it's finished; an error keeps more; a drawing keeps what it said out loud.
{
  const beats = [{ say: 'هذه الخطوة الأولى.', marks: [{ kind: 'card', heading: 'x'.repeat(900) }] }];
  const sent = chatHistory([user('a'), bot(call('web_fetch', '1'), call('draw', '2', { beats }), call('write_file', '4', { path: '/a', text: 'z'.repeat(2000) })), result('1', page), result('3', 'e'.repeat(5000), true), bot(text('تم')), user('b')]);
  const [fetched, drew, wrote] = sent[1].content;
  assert.deepEqual(fetched.args, {});
  assert.deepEqual(drew.args, { say: ['هذه الخطوة الأولى.'] });
  assert.ok(wrote.args.excerpt.startsWith('{"path":"/a"') && wrote.args.excerpt.length < 360, 'which file it was stays');
  assert.match(sent[2].content[0].content, /^\[Removed to save space\. [^\]]*call this tool again[^\]]*\]$/, 'no piece of it stays');
  assert.equal(sent[3].content[0].content.length, 603, 'an error keeps its start and end');
  assert.deepEqual(chatHistory([...sent, user('c')]).slice(0, 5), sent.slice(0, 5));
  const image = chatHistory([user('a'), bot(call('take_screenshot', '1')), { role: 'tool', content: [{ type: 'tool_result', toolCallId: '1', content: [text('Front: Safari'), { type: 'image', data: 'x' }] }, { type: 'tool_result', toolCallId: '2', content: page }] }, user('b')]);
  assert.ok(Array.isArray(image[2].content[0].content), 'a short result keeps its picture: fitContext decides which pictures go');
  const acted = chatHistory([user('a'), bot(call('run_command', 'r'), call('use_connection', 'u')), result('r', page), result('u', page), user('b')]);
  assert.ok(acted[2].content[0].content === page && acted[3].content[0].content === page, 'what an action returned stays: it must not be run again to see it');
  const long = chatHistory([user('a'), bot(call('take_screenshot', '1')), { role: 'tool', content: [{ type: 'tool_result', toolCallId: '1', content: [text(page), { type: 'image', data: 'x' }] }] }, user('b')]);
  assert.match(long[2].content[0].content, /^\[Removed/);
}

// The real agent loop, only the network replaced: the model gets the short history, the conversation keeps it all.
{
  const real = providerRegistry.get('deepseek'), sent = [], replies = [bot(call('read_file', 'n1')), bot(text('الجواب.')), bot(text('ثاني.')), 'fail', bot(text('بعد الخطأ.'))];
  providerRegistry.register('deepseek', { stream(o) {
    sent.push(structuredClone(o.messages));
    return new StreamResult((async function* () {
      const message = replies.shift();
      if (message === 'fail') throw new Error('bad request');
      for (const p of message.content) yield p.type === 'tool_call' ? { ...p, type: 'toolcall_done' } : { type: 'text_delta', text: p.text };
      const stopReason = message.content[0].type === 'tool_call' ? 'tool_use' : 'end_turn';
      yield { type: 'done', stopReason };
      return { message, stopReason, usage: { inputTokens: 5, outputTokens: 5 } };
    })());
  } });
  try {
    const old = [user('أول'), bot(call('web_fetch', 'o1')), result('o1', page), bot(text('قرأتها.'))];
    const { z } = await import('zod');
    const agent = new ChatAgent({ provider: 'deepseek', model: 'deepseek-flash', system: 's', priorMessages: old, resolveCredentials: async () => ({ apiKey: 'x' }),
      tools: [{ name: 'read_file', description: 'r', parameters: z.object({}), execute: async () => page }], transformContext: (ms) => fitContext(chatHistory(ms), { budgetTokens: 1e6 }) });
    const ask = async (q) => { for await (const e of agentEvents(agent.prompt(q))) if (e.type === 'error') throw e.error; };
    await ask('ثم؟');
    assert.match(JSON.stringify(sent[0]), /Removed to save space/);
    assert.equal(sent[1].at(-1).content[0].content, page, "this request's own result is whole");
    let kept = forDisk(agent.getMessages());
    assert.deepEqual(kept.slice(0, 4), old, 'what is saved is whole');
    assert.equal(kept.length, 8); assert.equal(kept[6].content[0].content, page);
    await ask('وبعد؟');
    assert.deepEqual(forDisk(agent.getMessages()).slice(0, 8), kept, 'and still is a request later');
    assert.equal(forDisk(agent.getMessages()).length, 10);
    await assert.rejects(ask('يفشل'));
    await ask('كمل');
    kept = forDisk(agent.getMessages());
    assert.deepEqual(kept.filter((m) => m.role === 'user').map((m) => m.content), ['أول', 'ثم؟', 'وبعد؟', 'يفشل', 'كمل'], 'every request once, a failed one too');
    assert.equal(kept.at(-1).content[0].text, 'بعد الخطأ.');
  } finally { providerRegistry.register('deepseek', real); }
}
// The chat uses it; Claude Code keeps a conversation of its own.
const side = readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
assert.match(side, /fitContext\(cc \|\| !thinking \? msgs : chatHistory\(msgs\), /);
assert.match(side, /agent = new ChatAgent\(\{/);
assert.doesNotMatch(side, /new Agent\(/);
// Regression: a broader line ("for a question about an old result, call the tool again") made DeepSeek send a report again
// 9 times in 16, with the first result in full view. Scoped to the mark it never did (32 tries, made-up data).
assert.match(side, /\nA tool result that says "\[Removed to save space"[^\n]*call that same tool again before answering[^\n]*Results without that mark are complete[^\n]*Never call a tool that sends, runs or changes something again/);
console.log('chat tests: passed');
