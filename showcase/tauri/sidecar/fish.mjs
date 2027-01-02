// Spoken replies through Fish Audio's live text-to-speech socket (wss://api.fish.audio/v1/tts/live, MessagePack).
// One socket per reply, opened as soon as the request starts so it's ready by the first sentence (opening
// costs 0.4–1.4 s; text to first audio on an open socket is ~0.4 s). Sentences are sent as they're ready, each
// flushed so it's spoken straight away. Raw 16-bit mono PCM comes back in chunks for the overlay to play.
import { encode, decode } from './msgpack.mjs';

export const FISH_API = 'https://api.fish.audio';
export const FISH_LIVE = 'wss://api.fish.audio/v1/tts/live';
// Drama 3 acts out the voice cues far more than S2.1 Pro (measured on all four voices); S2.1 Pro is the paid
// fallback and the free tier the last one, for an account with no credit.
export const FISH_MODELS = ['drama-3', 's2.1-pro', 's2.1-pro-free'];
export const FREE_MODEL = FISH_MODELS[FISH_MODELS.length - 1];
// The two the user picks between (Settings > Voice in the panel), most expressive first. perM: USD per million
// UTF-8 bytes of text sent, from docs.fish.audio Pricing & Rate Limits (Nov 2026); promo: Drama 3's launch price.
export const FISH_CHOICES = [
  { id: 'drama-3', name: 'Drama 3', perM: 50, promo: { perM: 10, until: '2026-12-01T08:00:00Z' } },
  { id: 's2.1-pro', name: 'S2.1 Pro', perM: 15 },
];
// Long replies: how long a reply gets, in UTF-8 bytes (what Fish bills by), before the rest of it goes on in the
// cheaper model picked for long replies. A spoken reply is about 200 characters (1 to 3 short sentences).
export const FISH_LONG_AFTERS = [200, 400, 800];
// Jarvis's own voice (the default look); JARVIS's is in sidekick.mjs LOOKS.
export const DEFAULT_VOICE = '2680da81de8348a68e1f4dbaa79272f1';
export const RATE = 44100;

// The voice's settings: balanced latency measured as fast as "low" (~0.4 s) with better quality. Loudness isn't
// normalized: that flattened a whisper and a shout to the same level (1-8 dB apart; 10-28 dB without it, no clipping).
export const startRequest = (voice, rate = RATE) => ({
  text: '', reference_id: voice, format: 'pcm', sample_rate: rate, latency: 'balanced',
  temperature: 0.7, top_p: 0.7, chunk_length: 100, normalize: true, condition_on_previous_chunks: true,
  prosody: { speed: 1, volume: 0, normalize_loudness: false },
});

/**
 * Will this key speak, and is there credit for the paid models? Never throws. The key itself is asked first
 * (GET /apikey/self: any valid key may, whatever its scopes); the balance after it, as a bonus: reading it takes
 * billing:read, an admin's scope that a key made for speech doesn't have, so a refusal there says nothing about the key.
 * { ok: true, credit: number | null (couldn't be read), spend?: true (at the key's own spending limit), status } or
 * { ok: false, reason: 'key' | 'scope' (no tts:write) | 'refused' | 'busy' | 'server' | 'network', status }.
 */
export async function fishAccount(key, { fetchImpl = fetch, timeout = 6000 } = {}) {
  const get = (p) => fetchImpl(`${FISH_API}${p}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(timeout) });
  let me, status = null;
  try {
    const r = await get('/apikey/self');
    status = r.status;
    if (!r.ok) return { ok: false, reason: { 401: 'key', 403: 'refused', 429: 'busy' }[status] ?? 'server', status };
    me = await r.json();
  } catch {
    return { ok: false, reason: status ? 'server' : 'network', status };
  }
  // A classic key may do everything; a scoped one only what it lists.
  const scopes = me?.effective_scopes ?? me?.scopes, scoped = me?.key_type === 'scoped' && Array.isArray(scopes);
  if (scoped && !scopes.includes('tts:write')) return { ok: false, reason: 'scope', status };
  const spend = me?.spend_limit_exceeded === true ? { spend: true } : {};
  const credit = scoped && !scopes.includes('billing:read') ? null : await get('/wallet/self/api-credit')
    .then((r) => (r.ok ? r.json() : null)).then((j) => Number.parseFloat(j?.credit)).catch(() => NaN);
  return { ok: true, credit: Number.isFinite(credit) ? credit : null, ...spend, status };
}

/** The voice id in what someone pasted: the id itself or a fish.audio link to it. null: neither. */
export function fishVoiceId(text) {
  const t = String(text ?? '').trim();
  return t.match(/(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/i)?.[0].toLowerCase() ?? (/^[\w-]{8,64}$/.test(t) ? t : null);
}

/**
 * May this key speak in this voice? Free: it reads the voice's page (GET /model/{id}, part of tts:write), nothing is
 * spoken. Never throws. { ok: true, id, title } or { ok: false, reason: 'missing' | 'private' | 'unready' | 'key' |
 * 'busy' | 'server' | 'network', status }.
 */
export async function fishVoiceInfo(key, id, { fetchImpl = fetch, timeout = 6000 } = {}) {
  let status = null;
  try {
    const r = await fetchImpl(`${FISH_API}/model/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(timeout) });
    status = r.status;
    if (!r.ok) return { ok: false, reason: { 400: 'missing', 401: 'key', 403: 'private', 404: 'missing', 422: 'missing', 429: 'busy' }[status] ?? 'server', status };
    const j = await r.json();
    if (j.dmca_taken_down || (j.type && j.type !== 'tts')) return { ok: false, reason: 'missing', status };
    if (j.state && j.state !== 'trained') return { ok: false, reason: 'unready', status };
    return { ok: true, id, title: String(j.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) };
  } catch {
    return { ok: false, reason: status ? 'server' : 'network', status };
  }
}

/**
 * One reply's voice. say() as many times as needed, then end(). abort() stops at once, silently.
 * onAudio(Uint8Array) gets PCM (whole 16-bit samples); onEnd() once after the last audio; onError(err) instead
 * of onEnd when it fails (heard = whether any audio had arrived, so a caller can retry on another model).
 */
export class FishVoice {
  constructor({ key, voice = DEFAULT_VOICE, model = FISH_MODELS[0], rate = RATE, WebSocketImpl = globalThis.WebSocket, onAudio, onEnd, onError, openTimeout = 6000, audioTimeout = 8000 }) {
    Object.assign(this, { key, voice, model, rate, WebSocketImpl, onAudio, onEnd, onError, openTimeout, audioTimeout });
    this.queue = []; // encoded messages waiting for the socket to open
    this.state = 'new'; // new → opening → open → ending → done
    this.heard = false;
    this.said = 0;
    this.odd = null; // a byte left over from a chunk with an odd length
    this.timer = null;
  }

  open() {
    if (this.state !== 'new') return this;
    this.state = 'opening';
    let ws;
    try { ws = new this.WebSocketImpl(FISH_LIVE, { headers: { Authorization: `Bearer ${this.key}`, model: this.model } }); }
    catch (e) { return this.fail(e), this; }
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    this.arm(this.openTimeout, 'Fish Audio took too long to connect');
    ws.onopen = () => {
      if (this.state === 'done') return;
      this.state = this.state === 'ending' ? 'ending' : 'open';
      this.clear();
      ws.send(encode({ event: 'start', request: startRequest(this.voice, this.rate) }));
      for (const m of this.queue.splice(0)) ws.send(m);
      if (this.said) this.arm(this.audioTimeout, 'Fish Audio stopped sending audio');
    };
    ws.onmessage = (e) => {
      if (this.state === 'done') return;
      let m;
      try { m = decode(new Uint8Array(e.data)); } catch { return; }
      if (m.event === 'audio' && m.audio?.length) {
        this.heard = true;
        // Audio is flowing: after the last sentence, keep watching until it finishes; before that, the gap until
        // the next sentence is the model thinking (or a tool running), which can be long and is fine.
        if (this.state === 'ending') this.arm(this.audioTimeout, 'Fish Audio stopped sending audio'); else this.clear();
        this.onAudio?.(this.whole(m.audio));
      } else if (m.event === 'finish') {
        if (m.reason === 'error') return this.fail(new Error('Fish Audio could not finish speaking'));
        this.finish();
      } else if (m.event === 'error') this.fail(new Error(`Fish Audio: ${m.error ?? 'error'}`));
    };
    ws.onerror = () => this.fail(new Error(this.heard ? 'Fish Audio connection dropped' : 'Could not reach Fish Audio'));
    ws.onclose = () => { if (this.state !== 'done') this.fail(new Error('Fish Audio closed the connection')); };
    return this;
  }

  send(msg) {
    const m = encode(msg);
    if (this.state === 'open' || (this.state === 'ending' && this.ws?.readyState === 1)) this.ws.send(m); else this.queue.push(m);
  }

  say(text) {
    if (this.state === 'done' || this.state === 'ending' || !text) return;
    if (this.state === 'new') this.open();
    this.said++;
    this.send({ event: 'text', text: `${text} ` });
    this.send({ event: 'flush' });
    if (this.state !== 'opening' && !this.timer) this.arm(this.audioTimeout, 'Fish Audio stopped sending audio');
  }

  end() {
    if (this.state === 'done' || this.state === 'ending') return;
    if (!this.said) return this.close(), this.onEnd?.();
    this.send({ event: 'stop' });
    this.state = 'ending';
    if (!this.timer) this.arm(this.audioTimeout, 'Fish Audio stopped sending audio');
  }

  abort() { this.close(); }

  // A socket opened before its reply (speaker.prewarm, while the user is still talking) takes the reply's callbacks
  // in place of the placeholders it was made with. False once it has closed: then it can't be used.
  rebind({ onAudio, onEnd, onError }) {
    if (this.state === 'done') return false;
    Object.assign(this, { onAudio, onEnd, onError });
    return true;
  }

  // PCM samples are 2 bytes; a chunk can end mid-sample, so carry the odd byte into the next one.
  whole(bytes) {
    let b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (this.odd != null) { const c = new Uint8Array(b.length + 1); c[0] = this.odd; c.set(b, 1); b = c; this.odd = null; }
    if (b.length % 2) { this.odd = b[b.length - 1]; b = b.subarray(0, b.length - 1); }
    return b;
  }

  arm(ms, why) { this.clear(); this.timer = setTimeout(() => this.fail(new Error(why)), ms); }
  clear() { clearTimeout(this.timer); this.timer = null; }

  close() {
    if (this.state === 'done') return;
    this.state = 'done';
    this.clear();
    this.queue.length = 0;
    try { this.ws?.close(); } catch { /* already closed */ }
  }

  finish() { if (this.state === 'done') return; this.close(); this.onEnd?.(); }

  fail(err) {
    if (this.state === 'done') return;
    this.close();
    err.heard = this.heard;
    this.onError?.(err);
  }
}
