// Two installed apps can share a name ("Antigravity" and "Antigravity IDE"), and the model may ask for the shorter one
// when they said the longer: the last word dropped, or the name misheard. What's installed settles which was meant.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

const words = (s) => String(s ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

const appDirs = () => ['/Applications', path.join(os.homedir(), 'Applications'), '/System/Applications'];
/** The Mac's apps, by name. */
export async function installedApps(dirs = appDirs()) {
  const lists = await Promise.all(dirs.map((d) => fs.readdir(d).catch(() => [])));
  return [...new Set(lists.flat().filter((n) => n.endsWith('.app')).map((n) => n.slice(0, -4)))];
}

/** The installed apps named like `name` with more words after it, when `name` is an app itself; the longest first.
 *  said: whether all of those extra words are in what the user said. */
export function longerNames(name, installed, said = '') {
  const want = words(String(name).replace(/\.app$/i, '')), heard = new Set(words(said));
  if (!want.length || !installed.some((a) => words(a).join(' ') === want.join(' '))) return [];
  return installed.map((app) => ({ app, w: words(app) }))
    .filter(({ w }) => w.length > want.length && want.every((x, i) => w[i] === x))
    .sort((a, b) => b.w.length - a.w.length)
    .map(({ app, w }) => ({ app, said: w.slice(want.length).every((x) => heard.has(x)) }));
}

const plistKey = (file, key) => new Promise((done) => execFile('plutil', ['-extract', key, 'json', '-o', '-', file], { timeout: 3000 }, (err, out) => done(err ? '' : String(out))));
/** The installed web browser called this ("Ego Lite" → "ego lite"), or null when that's another kind of app. By what the
 *  app says it does, as macOS lists browsers in its settings, so a browser nobody thought of counts too. */
export async function browserNamed(name, dirs = appDirs()) {
  const want = path.basename(String(name ?? '')).trim().replace(/\.app$/i, '').toLowerCase();
  if (!want) return null;
  for (const d of dirs) {
    const app = (await fs.readdir(d).catch(() => [])).find((n) => n.toLowerCase() === `${want}.app`);
    if (!app) continue;
    const file = path.join(d, app, 'Contents', 'Info.plist');
    const [links, activity] = await Promise.all([plistKey(file, 'CFBundleURLTypes'), plistKey(file, 'NSUserActivityTypes')]);
    return /"https"/i.test(links) && /NSUserActivityTypeBrowsingWeb/.test(activity) ? app.slice(0, -4) : null;
  }
  return null;
}

// Letters as they sound, so a name heard right and spelled another way is the same name ("Light", "Lite").
const sound = (s) => words(String(s).replace(/\.app$/i, '')).join(' ').replace(/ight\b/g, 'ite').replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/(.)\1/g, '$1');
const edits = (a, b) => {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); row = next; }
  return row[b.length];
};
/** For a name no installed app has: { app } when one alone is all but the same, else { maybe } the few like it, to ask about. */
export function nearestApps(name, installed) {
  const want = sound(name), digits = (s) => (s.match(/\d+/g) ?? []).join(' ');
  if (want.length < 3) return { app: null, maybe: [] };
  const like = installed.map((app) => {
    const is = sound(app), part = ` ${is} `.includes(` ${want} `) ? 0.8 : 0; // "Chrome" for "Google Chrome"
    return { app, by: Math.max(part, 1 - edits(want, is) / Math.max(want.length, is.length)) };
  }).filter((x) => x.by >= 0.65).sort((a, b) => b.by - a.by);
  const [one, two] = like, sure = one?.by >= 0.85 && digits(want) === digits(sound(one.app)) && !(two && one.by - two.by < 0.15);
  return { app: sure ? one.app : null, maybe: sure ? [] : like.slice(0, 3).map((x) => x.app) };
}
