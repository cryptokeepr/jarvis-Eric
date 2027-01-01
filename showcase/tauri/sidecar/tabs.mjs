// Which browser tab a request is about. The user's words settle it where they can: "a new tab", "go back to YouTube",
// "here". A search on a site that's open in a tab they aren't on is theirs to settle: Jarvis asks first, and changes
// nothing until they answer. Also which profile they named when the browser asks. No model reads any of this.
import { normalize } from './requests.mjs';

// title: how the site's tabs are named (a tab's address isn't in the accessibility tree unless it's showing).
export const SITES = [{
  id: 'youtube', name: 'YouTube', ar: 'يوتيوب', host: /(^|\.)youtube\.com$/i,
  title: /(?:^(?:\(\d+\+?\)\s*)?|\s[-–—]\s)YouTube(?=$|\s[-–—]\s(?!Google))/, words: '(?:[وبل]?ال|لل?|[وبل])?(?:يوتيوب|يوتوب|يو تيوب|يو توب|يتيوب)|youtube|you tube',
}];
const SEARCH = /(?:^| )(?:و?(?:ابحث|ابحثي|تبحث|ابحثلي|بحث|دور|دورلي|تدور)|search|look up|look for|find)(?= |$)/;
const TAB = '(?:ال)?(?:تبويب|تبويبه|تبويبة|تاب|صفحه|صفحة|نافذه|نافذة)', NEW = 'جديد(?:ه|ة)?';
const OPENS = '(?:و?(?:افتح|افتحي|تفتح|افتحلي|تفتحلي)|open|launch)(?: لي| the| up)?';
const has = (re, t) => new RegExp(`(?:^| )(?:${re})(?= |$)`).test(t);

const hostOf = (url) => { try { return new URL(url).hostname; } catch { return ''; } };
export const siteOf = (url) => SITES.find((s) => s.host.test(hostOf(url))) ?? null;
export const siteIn = (text) => { const t = normalize(text); return SITES.find((s) => has(s.words, t)) ?? null; };
export const tabsFor = (site, tabs) => tabs.filter((t) => site.title.test(t.title ?? ''));
/** Whether a link is only the site's front page. */
export const isHome = (url) => { try { const u = new URL(url); return u.pathname === '/' && !u.search; } catch { return false; } };
export const searches = (text) => SEARCH.test(normalize(text));

/** Where they said to work: 'new' (another tab), 'open' (one that's there), or null when they didn't say. The words have
 *  to be about a tab or the site ("search it for his new album" isn't), or be a short answer on their own ("الجديد"). */
export function destination(text) {
  // "Don't open a new page, search in the open tab" names both and means one. A bare "no, a new tab" is a correction.
  const FILL = '(?: (?:ابي|ابغي|ابغى|اريد|ما|في|لي|a|an|any|in|to|want|up|me))*', MAKE = ' (?:تفتح|تفتحي|تفتحلي|افتح|فتح|تسوي|استخدم|open|opening|make|making|use|using)';
  const NOT = new RegExp(`(?:^| )(?:(?:لا|ما|بدون|بلا|من غير|مو|مش|not|don t|dont|without|never)${FILL}${MAKE}${FILL}|بدون|بلا|مو|مش|not|without|no)(?: ${TAB} (?:${NEW}|(?:ال)?(?:ثاني|ثانيه|ثانية))| (?:new|another) (?:tab|page|window))(?= |$)`, 'g');
  const whole = normalize(text), t = whole.replace(NOT, ' ').replace(/\s+/g, ' ').trim(), negated = t !== whole;
  const short = t.split(' ').length <= 4 && !searches(text);
  const place = `(?:${TAB}|${SITES.map((s) => s.words).join('|')})`;
  const OPEN = '(?:ال)?(?:مفتوح|حالي|موجود|قديم)(?:ه|ة)?', NTH = '(?:ال)?(?:اول|اولى|ثاني|ثانيه|ثانية|ثالث|ثالثه|ثالثة|اخير|اخيره|اخيرة)';
  const fresh = has(`${place} (?:ال)?${NEW}|(?:a |the )?new (?:tab|page|window|youtube)|another tab|${OPENS} (?:موقع )?(?:${SITES.map((s) => s.words).join('|')})`, t)
    || (short && has(`(?:ال)?${NEW}|(?:a |the )?new(?: one)?`, t));
  const there = has(`${place} (?:${OPEN}|${NTH}|هذا|هذي|هذه)|(?:هذا|هذي|هذه|نفس|اول|ثاني|ثالث|اخر) ${place}|هنا|ارجع|ارجعي|ارجعلي|ترجع|رجعني|رجعيني`
    + '|(?:this|that|same|current|existing|open|opened|first|second|third|last) (?:tab|page)|(?:back|return|switch) to (?:the |my )?(?:youtube|you tube|tab|page)|(?:search|look|in|on) here|here(?: please| now)?$|here for', t)
    || (short && has(`${OPEN}|${NTH}|(?:the )?(?:open|first|second|third|last|current|existing) one|here|the open`, t));
  // Both ("not a new tab, the open one"): words alone don't settle it.
  if (negated && !fresh) return 'open';
  return fresh === there ? null : fresh ? 'new' : 'open';
}

/** The site a request wants searched without saying in which tab, or null. */
export const unclearSearch = (text) => (searches(text) && !destination(text) ? siteIn(text) : null);

/** What to ask, in both languages they use Jarvis in; the model says it in the reply's language. */
export const tabQuestion = (tabs) => (tabs.length > 1
  ? '"Should I search in one of the open pages, or open a new tab?" (Arabic: «أبحث في وحدة من الصفحات المفتوحة أو أفتح لك تبويب جديد؟»)'
  : '"Should I search in the open page, or open a new tab?" (Arabic: «أبحث في الصفحة المفتوحة أو أفتح لك تبويب جديد؟»)');
/** The tabs as the model reads them; n is what browser_tab's tab takes. */
export const tabLines = (tabs) => tabs.map((t) => `${t.n}. ${t.app}, window ${t.window + 1}: "${String(t.title ?? '').replace(/\s+/g, ' ').slice(0, 90)}"${t.showing ? ' (showing)' : ''}`).join('\n');

// ---------- the browser's profile picker ----------
const DIGITS = { واحد: 1, الاول: 1, اول: 1, اثنين: 2, الثاني: 2, ثاني: 2, ثلاثه: 3, ثلاثة: 3, الثالث: 3, ثالث: 3, اربعه: 4, اربعة: 4, الرابع: 4, رابع: 4, خمسه: 5, خمسة: 5, الخامس: 5, خامس: 5, one: 1, first: 1, two: 2, second: 2, three: 3, third: 3, four: 4, fourth: 4, five: 5, fifth: 5 };
const fold = (s) => normalize(s).split(' ').map((w) => {
  const n = w.replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660);
  return String(DIGITS[n] ?? n.replace(/^ال(?=.{2})/, '').replace(/ة$/, 'ه'));
}).filter(Boolean);
/** The one profile their words name ("الشخص الثالث" for "الشخص 3"), or null: then they're asked. */
export function namedProfile(text, names) {
  const said = fold(text), whole = ` ${said.join(' ')} `;
  if (said.some((w) => ['مو', 'مش', 'ليس', 'غير', 'not', 'don', 'dont', 'except'].includes(w))) return null;
  let hits = names.filter((n) => fold(n).length && whole.includes(` ${fold(n).join(' ')} `));
  // "Work" and "Work 2": the longer name that was said.
  hits = hits.filter((n) => !hits.some((m) => m !== n && ` ${fold(m).join(' ')} `.includes(` ${fold(n).join(' ')} `)));
  if (!hits.length && said.length <= 4) { // "رقم ٣" as an answer
    // "واحد" and "one" also mean "any one", so on their own they name nobody.
    const nums = has('واحد|one', normalize(text)) ? [] : said.filter((w) => /^\d+$/.test(w));
    if (nums.length === 1) hits = names.filter((n) => fold(n).includes(nums[0]));
  }
  return hits.length === 1 ? hits[0] : null;
}
