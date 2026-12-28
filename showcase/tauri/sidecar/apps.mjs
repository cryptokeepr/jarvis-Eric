// Two installed apps can share a name ("Antigravity" and "Antigravity IDE"), and the model may ask for the shorter one
// when they said the longer: the last word dropped, or the name misheard. What's installed settles which was meant.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const words = (s) => String(s ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The Mac's apps, by name. */
export async function installedApps(dirs = ['/Applications', path.join(os.homedir(), 'Applications'), '/System/Applications']) {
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
