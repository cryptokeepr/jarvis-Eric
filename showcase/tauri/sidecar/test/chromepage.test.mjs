// Working in the tab that's showing in Chrome from inside its page (chromepage.mjs), through the same act_in_app and
// read_window a call uses: a real Chrome with no window and a profile of its own, and a stand-in for the hands helper.
// Skipped where Chrome or its tool isn't there. Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromeTool, createChromePage, inPage, jpegSize, pageSteps, viewOnScreen } from '../chromepage.mjs';
import { isRiskyClick, isSpendingField, riskyKind } from '../safety.mjs';

// ---- what has to be asked about, in Arabic too
for (const t of ['نشر الحملة', 'حذف', 'الحذف نهائيًا', 'إرسال', 'دفع الآن', 'الدفع', 'تأكيد الطلب', 'تسجيل الخروج', 'Publish campaign', 'Delete']) assert.ok(isRiskyClick(t), t);
for (const t of ['متابعة', 'التالي', 'إنشاء حملة', 'شبكة البحث', 'منشور جديد', 'حفظ', 'إلغاء', 'Next', 'Save']) assert.ok(!isRiskyClick(t), t);
assert.equal(riskyKind('نشر الحملة'), 'نشر');
for (const t of ['متوسّط الميزانية اليومية', 'ميزانيّة الحملة', 'Average daily budget', 'Max. bid']) assert.ok(isSpendingField(t), t);
for (const t of ['اسم الحملة', 'Campaign name', 'Forbidden words']) assert.ok(!isSpendingField(t), t);

// ---- what stays with the helper, and where the page is on the screen
assert.ok(pageSteps([{ do: 'click_text', text: 'a' }, { do: 'key', key: 'Return' }, { do: 'scroll' }]));
for (const s of [{ do: 'key', key: 'cmd+l' }, { do: 'scroll', to_end: true }, { do: 'scroll', pane: 'pdf' }, { do: 'full_screen' }]) assert.ok(!pageSteps([s]), JSON.stringify(s));
assert.deepEqual(viewOnScreen({ w: 1680, h: 900, dpr: 2, outer: [0, 25, 1680, 1025] }), { x: 0, y: 150, z: 1 });
assert.equal(viewOnScreen({ w: 1280, h: 900, dpr: 2, outer: [0, 25, 1680, 1025] }), null, 'a side panel is open');
assert.deepEqual(jpegSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc0, 0, 11, 8, 3, 32, 4, 176, 0, 0, 0, 0])), [1200, 800]);
assert.doesNotThrow(() => new Function(`return (${inPage.toString()})`), 'the page script stands on its own');

const CHROME_APP = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (process.platform !== 'darwin' || !fs.existsSync(CHROME_APP) || !chromeTool()) { console.log('chromepage tests: passed (the rest needs Chrome and its tool)'); process.exit(0); }

const PAGE = `<!doctype html><html dir=rtl lang=ar><meta charset=utf-8><title>حملة تجريبية</title><style>body{font:16px system-ui;padding:16px}.c{display:inline-block;border:1px solid;padding:10px;margin:6px;cursor:pointer}dialog{padding:30px}</style>
<div><button data-k=next>متابعة</button><div class=c data-k=custom role=radio aria-checked=false tabindex=0><span>ضبط ميزانية مخصّصة</span></div>
<div class=c data-k=search><span>شبكة</span> <span>البحث</span></div><label class=c><input type=checkbox id=chk> تضمين الشركاء</label>
<button data-k=publish><span>نشر</span> <span>الحملة</span></button><button data-k=off disabled>حفظ</button><a href="/two" data-k=two>الصفحة الثانية</a><a href="/two" target=_blank>نافذة أخرى</a></div>
<table><tr><td>حملة الرياض<td><button data-k=e1>تعديل</button><tr><td>حملة جدة<td><button data-k=e2>تعديل</button></table>
<label>اسم الحملة <input id=f1 value="قديم"></label> <label>الميزانيّة اليومية <input id=f2></label> <textarea aria-label="الوصف" id=f3></textarea>
<div role=textbox contenteditable=true aria-label="ملاحظة" id=f5 style="border:1px solid;min-height:20px">نص</div>
<select aria-label="البلد" id=f4><option>الكويت<option>السعودية</select>
<div role=combobox aria-label="اللغة" tabindex=0 class=c id=cb>اختر</div><div id=list role=listbox hidden><div role=option data-k=ar>العربية</div><div role=option data-k=en>الإنجليزية</div></div>
<button id=slow>افتح</button><div id=later></div><x-box></x-box><iframe srcdoc="<button onclick='parent.hit(&quot;frame&quot;)'>زر داخلي</button>" width=200 height=60></iframe>
<form onsubmit="hit('sent');return false"><input aria-label="رسالة"><button>إرسال</button></form>
<div style=height:1600px></div><div class=c data-k=far role=button tabindex=0>التفاصيل المتقدّمة</div><div style=height:400px></div>
<dialog id=d><p>تنبيه</p><button data-k=ok onclick="d.close()">حسنًا</button></dialog>
<script>window.H=[];window.hit=(k)=>H.push(k);addEventListener('click',(e)=>{const c=e.target.closest('[data-k]');if(c)hit(c.dataset.k)});chk.onchange=()=>hit('chk='+chk.checked);
for(const f of [f1,f2,f3,f4])f.oninput=()=>hit(f.id+'='+f.value);
cb.onclick=()=>setTimeout(()=>{list.hidden=false},300);list.onclick=(e)=>{cb.textContent=e.target.textContent;list.hidden=true};
slow.onclick=()=>setTimeout(()=>{later.innerHTML='<button data-k=late>ظهر متأخرًا</button>'},500);
customElements.define('x-box',class extends HTMLElement{connectedCallback(){this.attachShadow({mode:'open'}).innerHTML='<button>زر الظل</button>';this.shadowRoot.querySelector('button').onclick=()=>hit('shadow')}});</script>`;
const TWO = '<!doctype html><meta charset=utf-8><title>الثانية</title><button onclick="window.H=[1]">رجوع</button>';
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html; charset=utf-8'); r.end(q.url.startsWith('/two') ? TWO : PAGE); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const site = `http://127.0.0.1:${srv.address().port}`, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-chrome-'));
const app = spawn(CHROME_APP, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}/p`, '--no-first-run', '--use-mock-keychain', '--window-size=1200,900', `${site}/`], { stdio: 'ignore' });
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
let port; for (let i = 0; i < 150 && !port; i++) { try { port = fs.readFileSync(`${dir}/p/DevToolsActivePort`, 'utf8').split('\n')[0]; } catch { await nap(100); } }
const frontFile = `${dir}/front.json`, helper = `${dir}/hands.mjs`;
const front = (url, extra = {}) => fs.writeFileSync(frontFile, JSON.stringify({ app: 'Google Chrome', title: 'x', url, ...extra }));
fs.writeFileSync(helper, `import fs from 'node:fs';const c=process.argv[2];fs.appendFileSync(${JSON.stringify(`${dir}/ran`)},c+'\\n');
const f=JSON.parse(fs.readFileSync(${JSON.stringify(frontFile)}));const w={id:7,app:f.app,title:f.title,bounds:[0,0,1200,900]};
console.log(JSON.stringify(c==='front'?f:c==='locate'?{ok:true,window:w}:c==='windows'?{ok:true,windows:[w]}:c==='ui'?{ok:true,window:w,controls:[{id:1,role:'button',label:'helper list',bounds:[0,0,9,9]}],texts:[]}:c==='act'?{ok:true,window:w,done:['helper did it'],controls:[],texts:[]}:{ok:false,error:'no'}));`);
process.env.JARVIS_HANDS = helper;
const { createTools } = await import('../tools.mjs');
const ran = () => { try { return fs.readFileSync(`${dir}/ran`, 'utf8').split('\n'); } catch { return []; } };

// The browser itself, past Jarvis: what the page heard, and a click that isn't Jarvis's.
let ws, n = 0; const wait = new Map();
const cdp = async (method, params = {}) => {
  if (!ws) { const tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page'); ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; }); ws.onmessage = (m) => { const d = JSON.parse(m.data); wait.get(d.id)?.(d.result); }; }
  return new Promise((r) => { wait.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
};
const heard = async () => (await cdp('Runtime.evaluate', { expression: 'H.splice(0)', returnByValue: true })).result.value;
const logs = [], link = (o = {}) => createChromePage({ args: [`--browserUrl=http://127.0.0.1:${port}`], allows: () => true, log: (n, d) => logs.push([n, d]), ...o });
const chrome = link(), user = link();
let asked = [], answer = 'Allow', calling = true; const shown = [];
const t = createTools({ allowActions: () => true, ui: (m) => shown.push(m), ask: async (o) => { asked.push(o.placeholder); return answer; }, openUrl() {}, onCommitments() {}, showList() {}, fmtWhen: String, commitmentsText: () => '', userName: 'Sam', inCall: () => calling, chrome });
t.nextTurn();
const tool = (n) => t.tools.find((x) => x.name === n);
const act = async (...steps) => { const t0 = Date.now(); const r = await tool('act_in_app').execute({ target: 'front', steps }, {}).finally(() => { if (process.env.TIMES) console.log(Date.now() - t0, steps.map((s) => s.do).join()); }); return typeof r === 'string' ? { text: r } : { text: r.content[0].text, image: r.content[1] }; };
const fails = async (re, ...steps) => { let err; await assert.rejects(act(...steps), (e) => { err = e; assert.match(e.message, re); return true; }); return err; };
let side; // the page itself, asked through a connection of its own
const hits = async () => { const r = (await side.look((await side.tab({ app: 'Google Chrome', url: `${site}/` })))); return r; };
try {
  front(`${site}/`);
  // Before Chrome has said yes, nothing runs and she's told to ask for it.
  assert.equal(await chrome.ready(30_000), 'open'); assert.equal(await user.ready(30_000), 'open'); side = user;
  const id = await user.tab({ app: 'Google Chrome', url: `${site}/` }); assert.ok(id != null);
  // What the page heard, read off its title so nothing else has to reach in.
  const page = async () => (await hits());
  const read = async () => tool('read_window').execute({ target: 'front' }, {});

  const list = await read();
  assert.match(list, /حملة تجريبية/); assert.match(list, /\d+ radio "ضبط ميزانية مخصّصة" = "0"/); assert.match(list, /text field "اسم الحملة" = "قديم"/); assert.match(list, /حفظ \(switched off\)/); assert.match(list, /زر الظل/); assert.match(list, /زر داخلي/);
  assert.ok(!ran().includes('ui'), 'read from the page, not off the screen');

  // A click by words, with the page's marks or without, and a picture of the page after it.
  let r = await act({ do: 'click_text', text: 'ضبط ميزانية مخصصة' });
  assert.match(r.text, /clicked "ضبط ميزانية مخصّصة"/); assert.equal(r.image.type, 'image'); assert.match(r.text, /The picture with this is the page as it is now/);
  assert.ok(shown.some((m) => m.step?.bounds?.length === 4), 'it shows where it clicks'); assert.equal(shown.at(-1).on, false);
  assert.ok(!ran().includes('act'), 'never with the real mouse');
  r = await act({ do: 'click_text', text: 'تضمين الشركاء' }); assert.match(r.text, /checkbox "تضمين الشركاء" = "1"/);
  for (const text of ['شبكة البحث', 'زر الظل', 'زر داخلي', 'التفاصيل المتقدمة']) await act({ do: 'click_text', text });
  assert.deepEqual(await heard(), ['custom', 'chk=true', 'search', 'shadow', 'frame', 'far'], 'each landed once, on the thing itself');

  // Fields: replaced, in several lines, and the page's own dropdown and a browser's.
  r = await act({ do: 'fill', field: 'اسم الحملة', text: 'حملة الشتاء' }, { do: 'fill', field: 'الوصف', text: 'سطر\nآخر' }, { do: 'fill', field: 'ملاحظة', text: 'جديد' });
  assert.match(r.text, /"اسم الحملة" = "حملة الشتاء"/); assert.match(r.text, /"الوصف" = "سطر آخر"/); assert.match(r.text, /"ملاحظة" = "جديد"/);
  r = await act({ do: 'choose', field: 'البلد', option: 'السعودية' }, { do: 'choose', field: 'اللغة', option: 'العربية' });
  assert.match(r.text, /dropdown "البلد" = "السعودية"/); assert.match(r.text, /combo box "اللغة"|العربية/);
  await fails(/isn't in that list. It has: "الكويت", "السعودية"/, { do: 'choose', field: 'البلد', option: 'قطر' });
  r = await act({ do: 'click_text', text: 'افتح' }, { do: 'click_text', text: 'ظهر متأخرا' }); assert.match(r.text, /clicked "ظهر متأخرًا"/, 'waited for what the click before it brings');
  assert.deepEqual(asked, [], 'none of these had to be asked about');

  // Two alike: never a guess. The one beside the words given, or by its number.
  const two = await fails(/"تعديل" appears 2 times.*beside "حملة الرياض/, { do: 'click_text', text: 'تعديل' });
  assert.equal(two.pictures.length, 1, 'a refusal comes with a picture too');
  await heard(); await act({ do: 'click_text', text: 'تعديل', near: 'حملة جدة' }); await act({ do: 'click', id: +/id (\d+)/.exec(two.message)[1] });
  assert.deepEqual(await heard(), ['e2', 'e1']);
  const none = await fails(/no visible text "متابعه الان"/, { do: 'click_text', text: 'متابعه الان' }); assert.match(none.message, /Here it is now, so use these ids/);
  await fails(/switched off on the page/, { do: 'click_text', text: 'حفظ' });

  // Publishing, money and sending: asked about, in the page's own words. A no stops there.
  answer = "Don't allow";
  await fails(/said no/, { do: 'click_text', text: 'نشر الحملة' }); assert.match(asked.pop(), /نشر الحملة/);
  await fails(/said no/, { do: 'click_text', text: 'الحملة' }); assert.match(asked.pop(), /نشر الحملة/, 'by what the button says, not what she called it');
  await fails(/said no/, { do: 'fill', field: 'الميزانية اليومية', text: '50' }); assert.match(asked.pop(), /Put "50" in "الميزانيّة اليومية"/);
  await fails(/said no/, { do: 'fill', field: 'رسالة', text: 'مرحبا' }, { do: 'key', key: 'return' }); assert.match(asked.pop(), /إرسال/, 'Return would send the form');
  assert.deepEqual(await heard(), [], 'nothing was pressed or filled on a no');
  answer = 'Allow';
  r = await act({ do: 'fill', field: 'الميزانية اليومية', text: '50' }); assert.equal(asked.length, 1); assert.match(r.text, /"الميزانيّة اليومية" = "50"/); asked = [];

  // By pixels in the picture that came with the last step; then that picture is used up.
  const c = (await page()).controls.find((x) => x.label === 'متابعة');
  r = await act({ do: 'scroll', direction: 'up', amount: 5000 }, { do: 'wait', seconds: 0 });
  const [iw, ih] = jpegSize(Buffer.from(r.image.data, 'base64')), v = (await page()).on;
  if (v) { const b = (await page()).controls.find((x) => x.label === 'متابعة').bounds; r = await act({ do: 'click_at', x: (b[0] + b[2] / 2 - v.x) * iw / 1200, y: (b[1] + b[3] / 2 - v.y) * iw / 1200 }); assert.match(r.text, /clicked "متابعة"/); }
  assert.ok(c && ih);

  // They click while it works: it stops, and says so.
  const going = act({ do: 'wait', seconds: 1.2 }, { do: 'click_text', text: 'شبكة البحث' }); going.catch(() => {});
  await nap(700); for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: 600, y: 880, button: 'left', clickCount: 1 });
  await assert.rejects(going, /Sam clicked or typed in the page, so I stopped there/); assert.ok(!(await heard()).includes('search'));

  // Or goes somewhere else in the middle of it.
  await heard(); const on = act({ do: 'wait', seconds: 1 }, { do: 'click_text', text: 'شبكة البحث' }); on.catch(() => {});
  await nap(600); front('https://elsewhere.example/'); await assert.rejects(on, /went to another tab or window/); assert.deepEqual(await heard(), []); front(`${site}/`);

  // Another page, and another tab: what's read after is the one showing.
  setTimeout(() => front(`${site}/two`), 250);
  r = await act({ do: 'click_text', text: 'الصفحة الثانية' }); assert.match(r.text, /The page changed[\s\S]*Now showing: الثانية[\s\S]*رجوع/);
  await fails(/out of date/, { do: 'click', id: 3 });

  // Not this tab, not this app, not a call: the helper's way, as before.
  front('https://elsewhere.example/'); assert.match((await act({ do: 'click_text', text: 'x' })).text, /helper did it/);
  front('', { app: 'Notes' }); assert.match((await act({ do: 'click_text', text: 'x' })).text, /helper did it/);
  front(`${site}/two`); calling = false; assert.match((await act({ do: 'click_text', text: 'x' })).text, /helper did it/); calling = true;
  assert.match((await act({ do: 'key', key: 'cmd+r' })).text, /helper did it/, 'a shortcut is for the app');

  // Chrome waiting for their Allow, then refused: told once, and the call goes on the old way.
  const slow = createChromePage({ tool: `${dir}/asks.mjs`, args: [], allows: () => true, connectMs: 1500 });
  fs.writeFileSync(`${dir}/asks.mjs`, "process.stdin.on('data',(d)=>{for(const l of String(d).split('\\n')){try{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{}}))}catch{}}})");
  assert.equal(await slow.ready(300), 'asking'); assert.equal(await slow.ready(3000), 'off'); assert.equal(slow.usable, false); slow.begin(); assert.equal(slow.usable, true); slow.close();
  assert.equal(createChromePage({ allows: () => false }).usable, false, 'not switched on in Chrome: never asked');
  assert.ok(logs.every(([n, d]) => n === 'chrome_link' && Object.keys(d).every((k) => ['ok', 'ms'].includes(k))), 'no address or name in the log');
  console.log('chromepage tests: passed');
} finally { ws?.close(); chrome.close(); user.close(); app.kill(); srv.close(); srv.closeAllConnections(); await nap(400); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
process.exit(0);
