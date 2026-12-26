// Decision models: they answer fixed questions about a text (choice, noul = yes/no, score) with probabilities and write
// nothing. One call for all three, so whatever needs a quick decision asks the same way:
//   gemini-decision-2  Google, cloud     Decisions API
//   jev                TypeSafe, cloud   POST /v1/systemone
//   laya               your own server, on this computer or at home: laya-serve answers the same /v1/systemone
const GEMINI = { url: 'https://generativelanguage.googleapis.com/v1beta/decisions', model: 'gemini-decision-2' };
const JEV = { url: 'https://api.typesafe.ai/v1/systemone', model: 'jev-1.16.0' };
const LAYA_URL = 'http://127.0.0.1:8000/v1/systemone';

const fail = (code) => { throw Object.assign(new Error(code), { code }); };

// Without TLS, words only go to this computer or a home network (Tailscale's 100.64/10 included, which is encrypted).
const HOME_HOST = /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|\[::1\]|[a-z0-9-]+\.local)$/i;
/** The server's address as used: the host alone gets /v1/systemone. null: not an address to send words to. */
export function layaUrl(text) {
  let u;
  try { u = new URL(String(text || LAYA_URL).trim()); } catch { return null; }
  if (u.username || u.password || !(u.protocol === 'https:' || (u.protocol === 'http:' && HOME_HOST.test(u.hostname)))) return null;
  return u.origin + (u.pathname.replace(/\/+$/, '') || '/v1/systemone');
}

/**
 * The model picked in settings (`decisionRouter`: { enabled, provider, laya: { endpoint, model }, jev: { model } }), or
 * null for none: { id, url, model, key }. key(id) reads it from the secret store when it's needed.
 */
export function decisionProvider(saved, { key = async () => null } = {}) {
  if (!saved || saved.enabled === false) return null;
  if (saved.provider === 'gemini-decision-2') return { id: 'gemini-decision-2', ...GEMINI, key: () => key('gemini'), needsKey: true };
  if (saved.provider === 'jev') return { id: 'jev', ...JEV, ...(saved.jev?.model ? { model: String(saved.jev.model) } : {}), key: () => key('jev'), needsKey: true };
  if (saved.provider === 'laya') return { id: 'laya', url: layaUrl(saved.laya?.endpoint), model: saved.laya?.model || undefined, key: () => key('laya') };
  return null;
}

/** Asks the questions about `text`: { questionId: answer }. Throws an error whose `code` is safe to log. */
export async function askDecision(provider, { text, questions }, { signal, fetch = globalThis.fetch } = {}) {
  const { id, url, model } = provider;
  if (!url) fail('bad_address');
  const key = await provider.key?.();
  if (!key && provider.needsKey) fail('no_key');
  signal?.throwIfAborted();
  const google = id === 'gemini-decision-2';
  const res = await fetch(url, {
    method: 'POST', signal, redirect: 'error', // never on to an address that wasn't picked
    headers: { 'Content-Type': 'application/json', ...(!key ? {} : google ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${key}` }) },
    body: JSON.stringify({ ...(model ? { model } : {}), [google ? 'input' : 'state']: text, questions }),
  });
  if (!res.ok) fail(`http_${res.status}`);
  const answers = (await res.json())?.answers;
  if (!answers || typeof answers !== 'object') fail('bad_answer');
  return answers;
}

// ---------- whether the picked model can be used, for the Decision Router page ----------
export const DECISION_NAMES = { laya: 'Laya', 'gemini-decision-2': 'Gemini Decision 2', jev: 'Jev' };
/** Why a model isn't ready, in one short line. code: an error's code from askDecision ('ok' has no line). */
export function decisionWhy(id, code) {
  const name = DECISION_NAMES[id] ?? 'The model';
  if (code === 'no_key') return id === 'gemini-decision-2' ? 'No Gemini key. Add one on the Model page.' : `Add your ${name} key below.`;
  if (code === 'bad_address') return 'That address won\'t do: use http on this computer or your home network, https elsewhere.';
  if (code === 'http_401' || code === 'http_403') return `${name} refused the key.`;
  if (code === 'http_400') return `${name} refused the request. The key may be wrong.`;
  if (code === 'http_429') return `${name} is at its usage limit for now.`;
  if (code === 'http_404') return id === 'laya' ? 'Something answers there, but not Laya.' : `${name} isn't available to this account.`;
  if (/^http_5/.test(code)) return `${name} has a problem on its side.`;
  if (code === 'timeout') return `${name} didn't answer in time.`;
  if (code === 'bad_answer') return `${name} answered something I can't read.`;
  if (code === 'key_store') return 'I couldn\'t read the saved key.';
  return id === 'laya' ? 'Can\'t reach the Laya server. Is it running?' : `Can't reach ${name}. Check the connection.`;
}
const codeOf = (e) => (typeof e?.code === 'string' && /^(no_key|bad_address|bad_answer|key_store|http_\d+)$/.test(e.code) ? e.code : e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : 'failed');

/**
 * What's known about the picked model. provider(): it (decisionProvider), or null. check() asks it one made-up question
 * (nothing of theirs is sent); saw(id, code) is how a real request went. An answer about a model, address or key that
 * isn't the current one any more is dropped.
 */
export function createDecisionStatus({ provider, changed = () => {}, fetch, now = Date.now, timeoutMs = 8000 }) {
  let last = null, serial = 0, checking = 0; // last: { of, code, at }; checking: the check still running, or 0
  const of = (p) => `${p.id} ${p.url}`;
  const set = (p, code) => { const was = last; last = { of: of(p), code, at: now() }; if (was?.code !== code || was?.of !== last.of) changed(); };
  return {
    state() {
      const p = provider();
      if (!p) return null;
      const code = last?.of === of(p) ? last.code : null;
      if (checking || !code) return { state: checking ? 'checking' : 'unknown', text: checking ? 'Checking…' : 'Not checked yet.' };
      return code === 'ok' ? { state: 'ready', text: 'Ready' } : { state: 'bad', text: decisionWhy(p.id, code) };
    },
    /** staleMs: skip it when it was checked less than this long ago. */
    async check({ staleMs = 0 } = {}) {
      const p = provider();
      if (!p) { checking = 0; return null; }
      if (staleMs && last?.of === of(p) && now() - last.at < staleMs) return last.code;
      const mine = checking = ++serial;
      changed();
      let code = 'ok';
      try { await askDecision(p, { text: 'Open the calculator', questions: { opens: { type: 'noul', instructions: 'Is this a request to open an app?' } } }, { fetch, signal: AbortSignal.timeout(timeoutMs) }); }
      catch (e) { code = codeOf(e); }
      if (mine !== checking) return null; // a newer check, or forget(), took over
      checking = 0;
      last = null; set(p, code);
      return code;
    },
    saw(id, code) { const p = provider(); if (p?.id === id && !checking) set(p, code ?? 'ok'); },
    forget() { last = null; checking = 0; },
  };
}
