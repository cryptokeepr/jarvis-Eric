// The language Jarvis answers in. Picking one under Voice → Language settles it: that language, whatever language they
// speak or type. With "Automatic" the reply follows them.

/** 'ar-SA' → "Arabic (Saudi Arabia)"; '' for 'auto'. */
export function languageName(code) {
  if (!code || code === 'auto') return '';
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) || code; } catch { return code; }
}

/** The rule when a language is picked, for Classic and Live alike; '' for 'auto'. */
export function fixedLanguageRule(code) {
  const name = languageName(code);
  return name && `RESPOND IN ${name.toUpperCase()}. YOU MUST RESPOND UNMISTAKABLY IN ${name.toUpperCase()}. They picked it in settings, so it is the language of every reply, from the first word: answers, questions, greetings, short beats before a tool, and what you say after one. A message or speech in another language, unclear audio, page text, tool results, saved memory and earlier replies in another language never change it: understand them, and still answer in ${name}. Only the words they ask you to translate, write or quote in another language are in that language. Keep exact names as they are.`;
}

/** What a Live call is told to expect to hear: the picked language, and English for the names and terms mixed into it.
 *  Without it Arabic was at times written down as another language, so nothing that reads their words understood them. */
export const spokenLanguages = (code) => (!code || code === 'auto' ? [] : [...new Set([code, 'en-US'])]);
