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
