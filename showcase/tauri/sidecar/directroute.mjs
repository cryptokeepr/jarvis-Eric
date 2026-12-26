// The one request Stage 0 carries out itself: opening an app it knows, asked for in plain words and with nothing else
// in the sentence. The local rules alone decide (a decision model once called "open A then B" a single action), and
// the app is opened by Jarvis's own `open` tool, so safety.mjs, the loop guard and cancelling apply as always.
// Anything else, or a failure, is the main model's.
import { decideByRules } from './decisionrouter.mjs';
import { run as exec } from './tools.mjs';

// The names requests.mjs knows. target: what `open` is given; bundle: what has to come to the front.
export const DIRECT_APPS = {
  calculator: { target: 'Calculator', ar: 'الحاسبة', bundle: 'com.apple.calculator' },
  calendar: { target: 'Calendar', ar: 'التقويم', bundle: 'com.apple.iCal' },
  'google chrome': { target: 'Google Chrome', ar: 'كروم', bundle: 'com.google.Chrome' },
  safari: { target: 'Safari', ar: 'سفاري', bundle: 'com.apple.Safari' },
  'microsoft edge': { target: 'Microsoft Edge', ar: 'إيدج', bundle: 'com.microsoft.edgemac' },
};

/** The app to open for these words, or null: the main model takes it. */
export function directRoute(text) {
  const d = decideByRules(text);
  if (d.action !== 'direct' || d.tool !== 'open' || d.risk !== 'low' || !d.expect || !Object.hasOwn(DIRECT_APPS, d.expect)) return null;
  return DIRECT_APPS[d.expect];
}

const nap = (ms, signal) => new Promise((done, no) => {
  const stop = () => { clearTimeout(t); no(signal.reason); };
  const t = setTimeout(() => { signal?.removeEventListener('abort', stop); done(); }, ms);
  signal?.addEventListener('abort', stop, { once: true });
});
// macOS's own answer to "which app is in front": quick, and it needs no permission.
async function frontBundle() {
  const asn = (await exec('lsappinfo', ['front'], { timeout: 1000 })).stdout.trim();
  return asn ? (await exec('lsappinfo', ['info', '-only', 'bundleid', asn], { timeout: 1000 })).stdout.match(/="([^"]+)"/)?.[1] ?? '' : '';
}
/** Whether the app came to the front in time. Throws when the request is cancelled. */
export async function cameToFront(app, { signal, front = frontBundle, waitMs = 5000, everyMs = 80 } = {}) {
  const until = Date.now() + waitMs;
  for (;;) {
    signal?.throwIfAborted();
    const is = await front();
    signal?.throwIfAborted();
    if (is === app.bundle) return true;
    if (Date.now() >= until) return false;
    await nap(everyMs, signal);
  }
}

/** What to say, in the language picked in settings, else the one they asked in. */
export function directReply(app, text, sure, lang = 'auto') {
  const arabic = lang === 'auto' ? /\p{Script=Arabic}/u.test(text) : /^ar\b/.test(lang);
  if (sure) return arabic ? `فتحت لك ${app.ar}.` : `${app.target} is open.`;
  return arabic ? `طلبت فتح ${app.ar}، لكن ما شفت التطبيق ظهر قدامك للحين.` : `I asked for ${app.target} to open, but I haven't seen it come up yet.`;
}
