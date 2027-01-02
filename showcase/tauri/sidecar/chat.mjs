// The chat agent: what older requests' tools returned is shortened in what the model is sent, and kept whole in the
// conversation itself. Without it every call carried every old page, file and search again (62K tokens a call in one
// long chat, 43K with it).
// From KenKaiii/Roamies 0.1.62 (AGPL-3.0), less its on-demand tool loading: a tool added midway changes the start of
// the request, and the provider's cache of the whole conversation with it.
import { Agent } from '@kenkaiiii/gg-agent';
import { forDisk } from './store.mjs';

// Old requests are shortened in batches, so a small tool call doesn't change the cached conversation on every turn.
const TOOL_BATCH_CHARS = 16_000;
const SMALL = 400, ERROR_KEEP = 600, ARGS_KEEP = 240, ARGS_MAX = 360;
// An old result goes whole, and the model is told so here and in the system prompt (sidekick.mjs). With a piece of it
// kept, DeepSeek took the piece for everything: "the file doesn't mention it", or a made-up number. With this wording
// and thinking on it looked again every time it needed to (16 of 16); with thinking off 13 of 16, so there nothing is
// removed (sidekick.mjs).
const GONE = '[Removed to save space';
const NOTE = `${GONE}. You can't see what it says or doesn't say: call this tool again with the same arguments before answering about it.]`;
// Only what looks something up, so calling it again is harmless. What a command, a click or a message returned stays
// whole: told only in words not to, DeepSeek sent a report a second time to see its result (1 of 16, made-up data).
const LOOKUPS = new Set(['read_file', 'list_files', 'find_files', 'search_files', 'web_search', 'web_fetch', 'read_window', 'take_screenshot', 'see_photo', 'site_items', 'connection_tools', 'about_jarvis', 'use_skill']);
const resultText = (c) => (typeof c === 'string' ? c : (c ?? []).map((p) => (p.type === 'text' ? p.text : `[${p.type}]`)).join('\n'));
const excerpt = (s, n) => `${s.slice(0, n * 3 / 4)} … ${s.slice(-n / 4)}`;
/** A message that starts a request; what the agent adds to go on after a cut-off reply belongs to the one before. */
export const isUserRequest = (m) => m.role === 'user' && m.provenance?.kind !== 'continuation';

/**
 * The conversation as the model is sent it: once about 16,000 characters of tool traffic have piled up, the finished
 * requests before the newest one have theirs shortened. The newest finished request stays whole unless it is that big
 * by itself, and the one in progress always does. Words said by either side are never touched.
 */
export function chatHistory(messages) {
  let cut = 0, size = 0, turn = 0, turnSize = 0;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (isUserRequest(m)) {
      if (turnSize > TOOL_BATCH_CHARS) { cut = i; size = 0; }
      else if (size + turnSize > TOOL_BATCH_CHARS) { cut = turn; size = turnSize; }
      else size += turnSize;
      turn = i; turnSize = 0;
    } else if (Array.isArray(m.content)) {
      for (const p of m.content) {
        if (p.type === 'tool_call') turnSize += JSON.stringify(p.args ?? {}).length;
        if (p.type === 'tool_result') turnSize += resultText(p.content).length;
      }
    }
  }
  if (!cut) return messages;
  const names = new Map();
  for (const m of messages) if (m.role === 'assistant' && Array.isArray(m.content)) for (const p of m.content) if (p.type === 'tool_call') names.set(p.id, p.name);
  return messages.map((m, i) => (i >= cut || !['assistant', 'tool'].includes(m.role) || !Array.isArray(m.content) ? m : { ...m, content: m.content.map((p) => shorter(p, names)) }));
}
function shorter(p, names) {
  if (p.type === 'tool_result') {
    if (!p.isError && !LOOKUPS.has(names.get(p.toolCallId))) return p;
    const text = resultText(p.content);
    if (text.length <= (p.isError ? ERROR_KEEP * 1.1 : SMALL) || text.startsWith(GONE)) return p; // short, or done already
    return { ...p, content: p.isError ? excerpt(text, ERROR_KEEP) : NOTE };
  }
  if (p.type !== 'tool_call') return p;
  const args = JSON.stringify(p.args ?? {});
  if (args.length <= ARGS_MAX) return p;
  // What a drawing said out loud can be the only answer they heard.
  const say = p.name === 'draw' && Array.isArray(p.args?.beats) ? p.args.beats.map((b) => b?.say).filter(Boolean) : [];
  if (p.name === 'draw' && Array.isArray(p.args?.say)) return p; // shortened already
  return { ...p, args: say.length ? { say } : { excerpt: excerpt(args, ARGS_KEEP) } };
}

/** gg-agent replaces its own messages with what transformContext returns; this one keeps the real conversation too. */
export class ChatAgent extends Agent {
  #before = null;
  prompt(content) {
    if (this.running) throw new Error('Agent is already running');
    this.#before = [...forDisk(this.getMessages()), { role: 'user', content }];
    return super.prompt(content);
  }
  getMessages() {
    const sent = super.getMessages();
    if (!this.#before) return sent;
    const last = sent.findLastIndex(isUserRequest);
    return last < 0 ? [...this.#before] : [...this.#before, ...sent.slice(last + 1)];
  }
}
