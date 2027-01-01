// The language Jarvis answers in, whatever language they speak or type: the one under "Answer in" on the Listening page,
// else the one under "Speak in". With neither picked ('auto') the reply follows them.
export const REPLY_LANGS = ['en-US', 'ar-SA'];
/** What replies are in: `reply` ("Answer in", '' = the same as they speak) or `speech` ("Speak in"). */
export const replyLanguage = (reply, speech) => (REPLY_LANGS.includes(reply) ? reply : speech || 'auto');

/** 'ar-SA' → "Arabic (Saudi Arabia)"; '' for 'auto'. */
export function languageName(code) {
  if (!code || code === 'auto') return '';
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) || code; } catch { return code; }
}

/** The rule when a language is picked, for Classic and Live alike; '' for 'auto'. */
export function fixedLanguageRule(code) {
  const name = languageName(code);
  return name && `RESPOND IN ${name.toUpperCase()}. YOU MUST RESPOND UNMISTAKABLY IN ${name.toUpperCase()}. They picked it in settings, so it is the language of every reply, from the first word: answers, questions, greetings, short beats before a tool, what you say after one, and every line and card you draw. A message or speech in another language, unclear audio, page text, tool results, saved memory and earlier replies in another language never change it: understand them, and still answer in ${name}. Only the words they ask you to translate, write or quote in another language are in that language. Keep exact names as they are.`;
}

/** Classic: said again with every request, since a long chat in another language pulls the reply after it. */
export const languageLine = (code) => `- Reply language, as set right now: ${languageName(code) || 'the one they write or speak to you in'}.`;

/** What a Live call is told to expect to hear: the language they speak, the one it answers in, and English for the names
 *  and terms mixed into it. Without it Arabic was at times written down as another language, so nothing that reads their
 *  words understood them. */
export const spokenLanguages = (code, reply = code) => (!code || code === 'auto' ? [] : [...new Set([code, ...(reply && reply !== 'auto' ? [reply] : []), 'en-US'])]);

/** speechConfig.languageCode for a Live call: without it Google's voices lean to American English. Its list has plain
 *  languages, with regions only for English, Portuguese and Chinese. '' for 'auto'. */
export const voiceLanguage = (code) => (!code || code === 'auto' ? '' : code === 'zh-CN' ? 'zh-Hans' : /^(?:en|pt)-/.test(code) ? code : code.split('-')[0]);

/** What a call that changed language is told it was about. Told, not replayed: a resumed call, or its own earlier
 *  replies, kept it in the old language (2026-12-28). */
export const callPassedOn = (said) => `(Not something they said. The call so far, for you to carry on from without mentioning this note:\n${said.map((t) => `${t.who === 'user' ? 'Them' : 'You'}: ${t.text}`).join('\n')})`;
export const callSoFar = (code, said) => `(Not something they said. The call so far, for you to carry on from:\n${said.map((t) => `${t.who === 'user' ? 'Them' : 'You'}: ${t.text}`).join('\n')}\nThey have just set the reply language to ${languageName(code) || 'whatever they speak'}. Every reply from here on is in it, whatever language is above. Don't answer this note.)`;

const isArabic = (code) => /^ar\b/.test(code ?? '');

// What fills the wait before something slow in Arabic; any of them must fit before a search, a page or the screen.
export const ARABIC_BEATS = ['لحظة.', 'ثواني.', 'أبشر.', 'حاضر.', 'تمام.', 'طيب.', 'دقيقة.', 'أشوف لك.', 'خلني أشوف.', 'لحظة بس.', 'أكيد.', 'على طول.'];
const NO_BEATS = [];
/** The beats for a reply language: `english` for English and automatic, none for a language that has none here. */
export const beatsFor = (code, english) => (isArabic(code) ? ARABIC_BEATS : !code || code === 'auto' || /^en\b/.test(code) ? english : NO_BEATS);

// What the app itself says as part of a conversation (the model writes everything else). The panel, its notes and the
// Allow cards are the app's own screens and stay English.
const LINES = {
  stopping: [() => 'Okay, stopping.', () => 'تمام، وقفت.'],
  stalled: [(who) => `${who || 'The AI'} stopped answering for two minutes, so I gave up on that one. Ask me again?`,
    (who) => `${who || 'النموذج'} ما رد لمدة دقيقتين، فوقفت الطلب. تعيد السؤال؟`],
  fresh: [() => 'Fresh start. What are we doing?', () => 'بداية جديدة. وش نسوي؟'],
  done: [(text) => `Done: ${text}. That's what I'm talking about!`, (text) => `تم: ${text}. كفو!`],
  doneAgain: [(text, when) => `Done: ${text}. See you again ${when}!`, (text, when) => `تم: ${text}. الموعد الجاي: ${when}.`],
  reminder: [(text) => `Reminder: ${text}`, (text) => `تذكير: ${text}`],
  unclear: [() => "I heard you but couldn't make out the words. Try again a little closer to the mic?", () => 'سمعتك بس ما فهمت الكلام. تعيدها وأنت أقرب للمايك؟'],
  hearBackup: [() => 'Cohere couldn’t take that down, so I used Apple’s version. The Listening page says why.', () => 'Cohere ما قدر يكتب كلامك، فاستخدمت Apple. السبب في صفحة Listening.'],
  hearFailed: [() => 'Cohere couldn’t take that down. The Listening page says why, and you can switch to Apple there.', () => 'Cohere ما قدر يكتب كلامك. السبب في صفحة Listening، وتقدر ترجع لـApple منها.'],
  unheard: [(how) => `I didn't hear anything. ${how}.`, () => 'ما سمعت شي. جرّب مرة ثانية.'],
  liveIdle: [() => 'It went quiet, so I hung up. Tap the talk keys to call me again.', () => 'ما فيه كلام، فقفلت المكالمة. اضغط مفاتيح الكلام إذا تبغاني.'],
  voiceOn: [() => 'Voice is on. This is how I sound.', () => 'الصوت شغال. هذا صوتي.'],
  savedAnyway: [(why) => `${why} I did save what you asked me to remember, in your own words.`, (why) => `${why} لكن حفظت اللي طلبت مني أتذكره، بكلامك كما هو.`],
  notSaved: [(why) => `${why} What you asked me to remember was not saved either.`, (why) => `${why} واللي طلبت مني أتذكره ما انحفظ.`],
  voiceSample: [() => 'Hi! This is how I sound. What are we doing today?', () => 'هلا! هذا صوتي. وش نسوي اليوم؟'],
  textOnly: [() => 'Text only from now on.', () => 'من الحين أرد بالكتابة فقط.'],
};
export const lineIn = (code, id, ...args) => LINES[id][isArabic(code) ? 1 : 0](...args);

// A reply that failed (errors.mjs, area "reply"), by its code: the same causes in Arabic.
const FAILED = {
  E20: () => 'صار خطأ (E20). اسألني مرة ثانية.',
  E21: () => 'Claude Code يتحدّث الآن. اسألني بعد دقيقة.',
  E22: () => 'انتهى تسجيل الدخول لمزوّد النموذج. سجّل الدخول من جديد.',
  E23: () => 'رصيد هذا الحساب انتهى. اشحنه أو غيّر النموذج.',
  E24: () => 'وصلت حد الاستخدام لهذا النموذج. اختر نموذجًا ثانيًا.',
  E25: () => 'المحادثة طالت كثير. ابدأ محادثة جديدة.',
  E26: () => 'هذا النموذج غير متاح. اختر نموذجًا ثانيًا.',
  E27: () => 'مزوّد النموذج عنده مشكلة الآن. جرّب بعد شوي.',
  E28: () => 'ما قدرت أوصل لمزوّد النموذج. تأكد من الإنترنت.',
  E29: () => 'فلتر المزوّد أوقف الجواب. اسأل بطريقة ثانية.',
  E2A: () => 'النموذج ما اشتغل على الجهاز. افحص تطبيقه أو اختر نموذجًا أصغر.',
};
/** The line for a failed reply: explain()'s own `english`, or the same cause in Arabic. */
export const failedLine = (code, p, english) => (isArabic(code) && Object.hasOwn(FAILED, p.code) ? `${FAILED[p.code]()}${p.where === 'model' ? ' تلقاه في صفحة Model في الإعدادات.' : ''}` : english);

/** The same for a reply that couldn't be spoken: voiceProblemText's own `english`, or in Arabic. */
export const voiceFailedLine = (code, what, name, english) => (!isArabic(code) ? english
  : what === 'key' ? `مفتاح ${name} لا يعمل، فالردود مكتوبة حاليًا.`
  : what === 'scope' ? `مفتاح ${name} ليست له صلاحية النطق، فالردود مكتوبة حاليًا.`
  : what === 'voice' ? `الصوت الذي اخترته غير متاح في ${name}، فالردود مكتوبة حاليًا. اختر غيره من صفحة Speaking.`
  : what === 'spend' ? `مفتاح ${name} وصل حد الإنفاق المحدد له، فالردود مكتوبة حاليًا.`
    : /rate limit/i.test(String(what)) ? `حد الاستخدام لصوت ${name} انتهى حاليًا، فالردود مكتوبة إلى أن يتجدد.`
      : `صوتي لا يعمل الآن، فالردود مكتوبة حاليًا.`);
