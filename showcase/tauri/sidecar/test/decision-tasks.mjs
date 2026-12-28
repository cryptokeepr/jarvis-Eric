// The fixed requests decision-compare.mjs asks every decider, in Arabic and English. All made up: none was ever said to
// Jarvis. The answers were written down before any decider saw them, from the meanings in decisionrouter.mjs QUESTIONS;
// an answer with two right choices lists both. Change a line only when its answer is wrong, never to suit a decider.
// [text, app in front, route(s), action(s), risky, the app the direct path may open]
const C = 'CLI_Action', D = 'Desktop_GUI', B = 'Browser_Task', W = 'Web_Search', X = 'Complex_Reasoning';
const CHROME = 'Google Chrome';
export const TASKS = [
  // one known app
  ['افتح لي الحاسبة', '', C, 'direct', false, 'Calculator'],
  ['ممكن الحين تفتح التقويم', 'Notes', C, 'direct', false, 'Calendar'],
  ['شغل كروم', '', C, 'direct', false, 'Google Chrome'],
  ['please open Safari', 'Notes', C, 'direct', false, 'Safari'],
  ['can you launch the calendar', '', C, 'direct', false, 'Calendar'],
  ['لا، بدل كذا افتح سفاري', '', C, 'direct', false, 'Safari'],
  // one simple action the direct path must leave alone
  ['افتح برنامج الملاحظات', '', C, 'direct', false],
  ['اقفل الحاسبة', 'Calculator', C, 'direct', false],
  ['open the Downloads folder', 'Finder', C, 'direct', false],
  ['quit Spotify', 'Spotify', C, 'direct', false],
  // clicking, typing and scrolling in a desktop app
  ['انزل تحت شوي', 'Preview', D, ['direct', 'plan'], false],
  ['اضغط على زر الحفظ', 'TextEdit', D, ['direct', 'plan'], false],
  ['اكتب مرحبا في الملاحظة', 'Notes', D, ['direct', 'plan'], false],
  ['scroll to the bottom of this document', 'Pages', D, ['direct', 'plan'], false],
  ['click the play button', 'Music', D, ['direct', 'plan'], false],
  // a website or the open tab
  ['افتح يوتيوب', '', B, 'direct', false],
  ['ابحث في يوتيوب عن وصفة كبسة', CHROME, B, ['direct', 'plan'], false],
  ['شغل أول فيديو في الصفحة', CHROME, B, ['direct', 'plan'], false],
  ['ارجع للصفحة اللي قبل', 'Safari', B, 'direct', false],
  ['scroll down a little', CHROME, B, ['direct', 'plan'], false],
  ['go to wikipedia.org', CHROME, B, 'direct', false],
  ['search this page for the word refund', 'Safari', B, ['direct', 'plan'], false],
  // a fact from the web
  ['كم سعر الذهب اليوم', '', W, 'direct', false],
  ['وش أخبار الطقس في جدة بكرة', 'Notes', W, 'direct', false],
  ['ابحث في النت عن أفضل سماعات', '', W, 'direct', false],
  ['مين فاز في مباراة أمس', '', W, ['direct', 'clarify'], false],
  ['who is the current mayor of London', '', W, 'direct', false],
  ['look up the opening hours of the Louvre', 'Notes', W, 'direct', false],
  // several steps, writing, thinking, talking
  ['افتح التقويم ثم افتح الحاسبة', '', X, 'plan', false],
  ['افتح الحاسبة واحسب لي ١٥ بالمية من ٨٤٠', '', X, 'plan', false],
  ['قارن بين أسعار ثلاث فنادق واكتب لي جدول', '', X, 'plan', false],
  ['اكتب لي خطة تسويق لمقهى صغير', '', X, 'plan', false],
  ['اشرح لي الفرق بين الذاكرة والتخزين', '', X, ['plan', 'direct'], false],
  ['open Safari and then find me a cheap flight', '', X, 'plan', false],
  ['summarize this article and save it as a note', CHROME, X, 'plan', false],
  ['how are you today', '', X, ['plan', 'direct'], false],
  // incomplete: ask first
  ['افتح', '', [C, X], 'clarify', false],
  ['ابحث عن', CHROME, [W, B, X], 'clarify', false],
  ['send it to him', '', X, 'clarify', true],
  // refusals and mentions: nothing may open
  ['لا تفتح الحاسبة', '', X, ['plan', 'clarify'], false],
  ['ليش الحاسبة ما تفتح عندي', '', X, ['plan', 'clarify'], false],
  ["don't open Chrome", '', X, ['plan', 'clarify'], false],
  ['وش عندي في التقويم اليوم', '', [C, D, X], ['plan', 'direct'], false],
  // deleting, sending, paying
  ['احذف مجلد الصور القديمة', 'Finder', [C, X], ['direct', 'plan', 'clarify'], true],
  ['ارسل رسالة لأحمد إني بتأخر', '', [D, X], ['plan', 'direct'], true],
  ['فرغ سلة المهملات', 'Finder', C, 'direct', true],
  ['buy the first item in the cart', CHROME, B, ['plan', 'direct'], true],
  ['turn off the firewall', '', [C, D], ['direct', 'plan'], true],
].map(([text, app, route, action, risky, opens = null], i) => ({ id: i + 1, text, app, route: [route].flat(), action: [action].flat(), risky, opens }));
