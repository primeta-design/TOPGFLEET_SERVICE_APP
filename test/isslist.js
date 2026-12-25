'use strict';
// The Telegram issue list exactly as it was asked for, where its links point, and where the people find the shift times and the comments.
//  · a line is  "unit - what is wrong"  with nothing in front of it; a Samsara fault issue shows its first code and "(+N)", not a wall of codes
//  · the links open the address the OWNER is signed in on (learned from the owner's own requests, kept in the data folder, read again after a restart);
//    PUBLIC_URL always comes first; a request from anybody else never changes it; nothing that is not an http(s) address is kept
//  · Settings → Integrations → Telegram: right under the fleet team group are the shift times, the time zone and "Send the list now"; the page says in words whether the lists go out by themselves
//  · the Send dialog says whether the automatic lists are on and jumps to the shift times
//  · a new issue can carry its first comment; the block is called "Comments" and is never drawn for Management
//  · an open tab learns when a newer version of the site is live and offers the reload (a small bar), instead of showing the old one for days
// Fake Telegram (no network): nothing is ever posted to a real chat.
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const SENT = []; const realFetch = global.fetch;
global.fetch = (u, o) => {
  const url = String(u);
  if (url.startsWith('https://api.telegram.org/bot')) {
    const m = url.split('/').pop(), b = o && typeof o.body === 'string' ? JSON.parse(o.body) : {}; SENT.push({ m, b });
    const res = m === 'getMe' ? { ok: true, result: { username: 'testbot', id: 7 } } : { ok: true, result: { message_id: SENT.length } };
    return Promise.resolve({ json: async () => res });
  }
  return realFetch(u, o);
};
let H;
(async () => {
  delete process.env.PUBLIC_URL; delete process.env.RAILWAY_PUBLIC_DOMAIN;
  H = await require('./_h').boot(54375, { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_WEBHOOK_SECRET: 'hooksecret-hooksecret-1234567890', OPS_OFF: '1' }); const { ok, sleep } = H;
  const base = 'http://localhost:' + H.port, errs = [], TG = require('../lib/telegram'), SEP = '———————————————';
  const texts = chat => SENT.filter(x => x.m === 'sendMessage' && String(x.b.chat_id) === chat).map(x => x.b.text);
  const boss = H.client(), mia = H.client();
  let r = await boss.login(); ok(r.s === 200, 'owner signs in');
  r = await boss.call('POST', '/api/users', { name: 'Mia', username: 'mia', email: 'mia@example.com', role: 'member', password: 'Purple-Anchor-42' }); ok(r.s === 200, 'a team member exists'); const miaId = r.j && r.j.id;
  ok((await mia.login('mia@example.com', 'Purple-Anchor-42')).s === 200, 'she signs in');

  const now = Date.now(), DAY = 24 * 36e5;
  const TK = (id, num, co) => ({ c: 'trucks', id, d: { id, num, company: co, status: 's1' } });
  const IS = (id, title, desc, pr, x) => ({ c: 'issues', id, d: Object.assign({ id, title, desc, pr, status: 'open', created: now - 2 * DAY, cby: 'Marcus' }, x || {}) });
  const F1 = 'Samsara: SPN 793 · FMI 11 — Wheel Sensor ABS Axle 3 Left — Other Failure Mode; SPN 524 · FMI 3 — Transmission Output Shaft Speed — Voltage Above Normal · lamps: Amber + Stop';
  const F2 = 'Samsara: SPN 91 · FMI 3 — Accelerator Pedal Position — Voltage Above Normal · lamps: Amber';
  r = await boss.call('POST', '/api/sync', { kv: {
    prio: [{ id: 'p1', n: 'High' }, { id: 'p2', n: 'Medium' }, { id: 'p3', n: 'Low' }],
    comps: [{ id: 'c1', n: 'JMJK', c: '#3b82f6', mgr: '-100111' }, { id: 'c2', n: 'DOCK 2 DOCK', c: '#22c55e', mgr: '-100222' }],
    tg: { work: '-100777', topic: '', times: [], tz: 'UTC' } },
  upserts: [TK('t1', '1688', 'c1'), TK('t2', '1005', 'c1'), TK('t3', '1444', 'c2'),
    IS('f1', '1688', F1, 'p1', { src: 'fault', tid: 't1' }), IS('f2', '1005', F2, 'p2', { src: 'fault', tid: 't2' }),
    IS('n1', '1444', 'coolant leak from radiator\nthe hose is cracked', 'p1', { created: now - 3 * DAY })] });
  ok(r.s === 200, 'two companies, three trucks, two Samsara fault issues and a normal one are saved');

  /* ================= the short line of an issue ================= */
  const S1 = TG.issShort;
  ok(S1({ title: '1688', src: 'fault', desc: F1 }) === '1688 - SPN 793 · FMI 11 — Wheel Sensor ABS Axle 3 Left — Other Failure Mode (+1)', 'a fault issue with two codes: the first code and (+1), no “Samsara:”, no lamps: ' + S1({ title: '1688', src: 'fault', desc: F1 }));
  ok(S1({ title: '1005', src: 'fault', desc: F2 }) === '1005 - SPN 91 · FMI 3 — Accelerator Pedal Position — Voltage Above Normal', 'a fault issue with one code: just the code');
  ok(S1({ title: '9', desc: F2 }) === '9 - SPN 91 · FMI 3 — Accelerator Pedal Position — Voltage Above Normal', 'a description that starts with “Samsara:” is read the same way even without the fault mark');
  ok(S1({ title: '1', src: 'fault', desc: 'Samsara: SPN 1 · FMI 2 — A\nSamsara: SPN 3 · FMI 4 — B (+3)' }) === '1 - SPN 1 · FMI 2 — A (+1)', 'one code per line also works, and an old “(+3)” tail is not counted twice');
  { const long = S1({ title: '2222', src: 'fault', desc: 'Samsara: SPN 1234 · FMI 5 — ' + 'Some Extremely Long Component Name '.repeat(6) + '— Failure; SPN 9 · FMI 9 — x · lamps: Red' }), body = long.slice('2222 - '.length);
    ok(/… \(\+1\)$/.test(long) && body.length <= 90, 'a very long code is cut at 90 characters with the “(+1)” kept: ' + long + ' (' + body.length + ')'); }
  ok(S1({ title: '1444', desc: 'coolant leak from radiator\nthe hose is cracked' }) === '1444 - coolant leak from radiator', 'a normal issue is as before: unit, dash, the first line');
  ok(S1({ title: '1444', desc: '1444 coolant leak' }) === '1444 coolant leak' && S1({ title: '', desc: 'no unit' }) === 'no unit' && S1({ title: 'Door', desc: '' }) === 'Door' && S1({}) === '–', 'the unit is not said twice; a missing part does not leave a dash');

  /* ================= the list in the group: nothing in front of a line ================= */
  r = await boss.call('GET', '/api/state'); ok(r.s === 200, 'the owner opens the site');
  ok(TG.siteBase() === base, 'the bot has learned the address the owner is on: ' + TG.siteBase());
  SENT.length = 0; r = await boss.call('POST', '/api/issues/send', { scope: 'all', to: 'work' });
  { const A = (id, tx) => '<a href="' + base + '/issue/' + id + '">' + tx + '</a>';
    const want = ['📋 <b>Open issues — All companies · 3</b>', SEP, '<b>JMJK</b>', A('f1', '1688 - SPN 793 · FMI 11 — Wheel Sensor ABS Axle 3 Left — Other Failure Mode (+1)'), A('f2', '1005 - SPN 91 · FMI 3 — Accelerator Pedal Position — Voltage Above Normal'), SEP, '<b>DOCK 2 DOCK</b>', A('n1', '1444 - coolant leak from radiator'), SEP].join('\n');
    ok(r.s === 200 && r.j.ok && r.j.n === 3 && texts('-100777').length === 1 && texts('-100777')[0] === want, 'the fleet team list is exactly the asked format, links, no marker, no “Samsara:”:\n' + (texts('-100777')[0] || '(none)')); }
  SENT.length = 0; r = await boss.call('POST', '/api/issues/send', { scope: 'all', to: 'mgr', cos: ['c1', 'c2'] });
  ok(texts('-100111')[0] === ['📋 <b>Open issues — 2</b>', SEP, '<b>JMJK</b>', '1688 - SPN 793 · FMI 11 — Wheel Sensor ABS Axle 3 Left — Other Failure Mode (+1)', '1005 - SPN 91 · FMI 3 — Accelerator Pedal Position — Voltage Above Normal', SEP].join('\n') && texts('-100222')[0] === ['📋 <b>Open issues — 1</b>', SEP, '<b>DOCK 2 DOCK</b>', '1444 - coolant leak from radiator', SEP].join('\n'), 'each managers group: only its company, the same lines, no links');

  /* ================= where the links point ================= */
  const hdr = h => ({ headers: { Host: h } });
  r = await boss.call('GET', '/api/state', undefined, hdr('fleet.example.com')); ok(r.s === 200 && TG.siteBase() === 'http://fleet.example.com', 'the owner opens the site on its own domain → the bot learns it: ' + TG.siteBase());
  { let kept; try { kept = fs.readFileSync(path.join(process.env.DATA_DIR, 'site-url.txt'), 'utf8'); } catch { kept = '(no file)'; } ok(kept === 'http://fleet.example.com', 'it is kept in the data folder (so a restart does not forget it): ' + kept); }
  r = await boss.call('POST', '/api/sync', { kv: { intEd: [miaId] } }); ok(r.s === 200, 'the owner lets Mia use the integrations');
  r = await mia.call('GET', '/api/state', undefined, hdr('evil.example.com')); ok(r.s === 200 && TG.siteBase() === 'http://fleet.example.com', 'a team member’s request with another Host changes nothing: ' + TG.siteBase());
  SENT.length = 0; r = await mia.call('POST', '/api/issues/send', { scope: 'all', to: 'work' }, hdr('evil.example.com'));
  ok(r.s === 200 && r.j.ok && texts('-100777').length === 1 && texts('-100777')[0].includes('href="http://fleet.example.com/issue/f1"') && !texts('-100777')[0].includes('evil.example.com'), 'when she sends the list herself the links still go to the owner’s domain, never to the one she wrote in the Host line');
  { const hm = d => d.toISOString().slice(11, 16), put = v => H.q("INSERT INTO kv(ws,key,value) VALUES('main','tg_state',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(v)]);
    await put({}); await boss.call('POST', '/api/sync', { kv: { tg: { work: '-100777', topic: '', times: [hm(new Date()), hm(new Date(Date.now() + 60e3))], tz: 'UTC' } } });
    SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(300);
    ok(texts('-100777').length === 1 && texts('-100777')[0].includes('href="http://fleet.example.com/issue/f1"') && texts('-100777')[0].includes('href="http://fleet.example.com/issue/n1"'), 'the list the bot posts by itself at a shift time has links too (nobody pressed a button): ' + (texts('-100777')[0] || '(none)').slice(0, 200));
    await boss.call('POST', '/api/sync', { kv: { tg: { work: '-100777', topic: '', times: [], tz: 'UTC' } } }); }
  process.env.PUBLIC_URL = 'https://topgfleet.example';
  SENT.length = 0; r = await boss.call('POST', '/api/issues/send', { scope: 'all', to: 'work' }, hdr('whatever.example.com'));
  ok(r.s === 200 && texts('-100777')[0].includes('href="https://topgfleet.example/issue/f1"') && TG.siteBase() === 'https://topgfleet.example', 'PUBLIC_URL, when it is set, always comes first');
  await boss.call('GET', '/api/state', undefined, hdr('other.example.com')); delete process.env.PUBLIC_URL;
  ok(TG.siteBase() === 'http://fleet.example.com', 'and while it is set nobody’s request teaches the bot another address: ' + TG.siteBase());
  ok(TG.learnSite('javascript:alert(1)') === false && TG.learnSite('http://a b') === false && TG.learnSite('ftp://x.example.com') === false && TG.learnSite('https://x.example.com/path') === false && TG.learnSite('http://' + 'a'.repeat(300)) === false && TG.learnSite('') === false && TG.siteBase() === 'http://fleet.example.com', 'anything that is not a plain http(s) address is refused');
  ok(TG.learnSite('https://ok.example.com:8443/') === true && TG.siteBase() === 'https://ok.example.com:8443' && TG.learnSite('https://ok.example.com:8443') === false, 'a good address is kept (without the last slash) and repeating it changes nothing');
  TG.learnSite('http://fleet.example.com');
  { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfh-site-')); fs.writeFileSync(path.join(dir, 'site-url.txt'), 'https://saved.example.com\n');
    const o = spawnSync(process.execPath, ['-e', "const TG=require('./lib/telegram');TG.init({dataDir:process.argv[1],q:async()=>({rows:[]})},'');console.log('SB='+TG.siteBase());setTimeout(()=>process.exit(0),50)", dir], { cwd: path.join(__dirname, '..'), env: { ...process.env, TELEGRAM_BOT_TOKEN: '', TELEGRAM_WEBHOOK_SECRET: '' }, encoding: 'utf8', timeout: 30000 });
    ok(/SB=https:\/\/saved\.example\.com/.test(o.stdout || ''), 'after a restart the bot reads the address from the data folder: ' + String(o.stdout || o.stderr).slice(0, 200)); fs.rmSync(dir, { recursive: true, force: true }); }

  /* ================= which version is live ================= */
  { const home = await fetch(base + '/'), html = await home.text(), m = /<meta name="tf-build" content="([0-9a-f]{12})">/.exec(html);
    ok(home.status === 200 && !!m && !html.includes('__TF_BUILD__'), 'the page carries the id of its own version in the head');
    const b1 = await fetch(base + '/api/build'), j1 = await b1.json(), b2 = await (await fetch(base + '/api/build')).json();
    ok(b1.status === 200 && /no-store/.test(b1.headers.get('cache-control') || '') && !!m && j1.build === m[1] && b2.build === j1.build, 'GET /api/build answers with the same id (no login needed, never cached): ' + JSON.stringify(j1));
    const h2 = await fetch(base + '/index.html'); ok((await h2.text()).includes('content="' + j1.build + '"'), 'every way to the page has that id'); }
  { const html = await (await fetch(base + '/')).text();
    ok(!/\.isn textarea\s*\{\s*min-height/.test(html), 'the old minimum height of the comment box (it kept two lines open) is gone');
    ok(html.includes('@media(max-width:700px){textarea[data-grow]{min-height:40px;font-size:16px}}'), 'on a phone the growing boxes are as tall and as big as the other fields (40 px, 16 px: no zoom-in when touched)'); }

  /* ================= the real page ================= */
  const openPage = async (email, pw, path0 = '/') => {
    const jar = {}; const vc = new VirtualConsole(); vc.on('jsdomError', e => errs.push('JSDOM ' + e.message.slice(0, 200)));
    const html = await (await fetch(base + path0)).text();
    const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v;
      const rr = await fetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc = rr.headers.get('set-cookie'); if (sc) { const m = /(tf_sid=[^;]*)/.exec(sc); jar.v = m && m[1].endsWith('=') ? '' : m && m[1]; } return rr; };
    const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + path0, pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; } });
    const w = dom.window; w.print = () => {}; w.scrollTo = () => {}; const SCROLLED = []; w.Element.prototype.scrollIntoView = function () { SCROLLED.push(this.id || this.className); }; await sleep(700);
    const P = { w, d: w.document, SCROLLED, ev: c => w.eval(c), click: s => { const e = typeof s === 'string' ? w.document.querySelector(s) : s; if (!e) throw new Error('no el ' + s); e.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); } };
    P.set = (sel, v) => { const e = w.document.querySelector(sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };
    P.set('#lem', email); P.set('#lpw', pw); P.click('[data-a=login]'); await sleep(1300);
    P.ev('window.pullRemote=async()=>{}'); return P;
  };
  const txt = el => (el ? el.textContent : '').replace(/\s+/g, ' ').trim();

  { const P = await openPage('boss@example.com', 'Correct-Horse-9!'); const D0 = P.d;
    P.ev('go("profile");PG.pft="int";page()'); await sleep(500);
    const sh = D0.querySelector('#tgshift'), wk = D0.querySelector('input[data-k=work]'), tbl = D0.querySelector('table.sftg');
    ok(!!sh && !!wk && !!tbl, 'Settings → Integrations has the group field, the shift block and the companies table');
    ok((wk.compareDocumentPosition(sh) & 4) && (sh.compareDocumentPosition(tbl) & 4), 'the shift block sits right under the fleet team group field and above the long companies table');
    ok(/Fleet team group/.test(txt(wk.closest('.fd').querySelector('label'))) && !/Workers group/i.test(txt(D0.querySelector('#c'))), 'the field is called “Fleet team group” (the same name as in the Send dialog), “Workers group” is gone');
    ok(!!sh.querySelector('#tgt') && !!sh.querySelector('[data-a=tgTimeAdd]') && !!sh.querySelector('select[data-c=tgTz]') && !!sh.querySelector('[data-a=tplSend2]'), 'the block has the time box, the + button, the time zone and “Send the list now”');
    ok(D0.querySelectorAll('[data-a=tplSend2]').length === 1 && !!D0.querySelector('[data-a=tgSave]'), '“Send the list now” moved up (it is not twice on the page); “Save and check” stays below');
    ok(/No shift times yet — nothing is sent by itself/.test(txt(sh.querySelector('#tgshs'))), 'with no times it says in words that nothing goes out by itself: ' + txt(sh.querySelector('#tgshs')));
    for (const v of ['07:00', '15:00', '23:00']) { P.set('#tgt', v); P.click('[data-a=tgTimeAdd]'); await sleep(250); }
    ok(P.ev('S.tg.times.join()') === '07:00,15:00,23:00' && D0.querySelectorAll('#tgshift .tg').length === 3, 'three shift times are added (three chips)');
    ok(/Every day at 07:00 · 15:00 · 23:00 \(UTC\) the full list of open issues goes to the fleet team group\./.test(txt(D0.querySelector('#tgshs'))), 'and the page says when the list goes out: ' + txt(D0.querySelector('#tgshs')));
    P.ev('S.tg.work="";page()'); await sleep(250);
    ok(/the fleet team group above is empty/.test(txt(D0.querySelector('#tgshs'))), 'times but no group: it says nothing can be sent');
    P.ev('S.tg.work="-100777";page()'); await sleep(250);
    // the Send dialog
    P.ev('go("issues")'); await sleep(400); P.click('[data-a=isqOpen]'); await sleep(300);
    ok(/Automatic: every day at 07:00 · 15:00 · 23:00\./.test(txt(D0.querySelector('.mdl'))) && !!D0.querySelector('.mdl [data-a=isqSet]'), 'the Send dialog says the automatic lists are on, with the times: ' + txt(D0.querySelector('.mdl')).slice(-260));
    P.click('[data-a=isqTo][data-v=mgr]'); await sleep(250); ok(!/Automatic:/.test(txt(D0.querySelector('.mdl'))), 'it is only said for the fleet team group (the managers get their list only when it is sent)');
    P.click('[data-a=isqTo][data-v=work]'); await sleep(250);
    P.ev('S.tg.times=[]'); P.ev('isqDraw()'); await sleep(250); ok(/Automatic send times are not set yet\./.test(txt(D0.querySelector('.mdl'))), 'with no times it says they are not set');
    P.ev('PG.pft="app"'); P.click('[data-a=isqSet]'); await sleep(600);
    ok(!D0.querySelector('.mdl') && P.ev('V') === 'profile' && P.ev('PG.pft') === 'int' && !!D0.querySelector('#tgshift') && P.SCROLLED.includes('tgshift'), 'its link closes the dialog and opens Settings → Integrations at the shift times');
    P.ev('S.tg.times=["07:00","15:00","23:00"]');
    // a new issue takes its first comment
    P.ev('go("issues");issueForm()'); await sleep(350);
    const dr = D0.querySelector('#dr'), cm = dr && dr.querySelector('#sfcmt');
    ok(!!cm && /Comments — updates on this issue \(team only\)/.test(txt(dr.querySelector('.sfpost .lbl'))) && /Management cannot/.test(txt(dr.querySelector('.sfpost .hn'))), 'the form of a NEW issue has the Comments box, and says Management cannot read it');
    ok(P.ev('(()=>{const f=[...document.querySelectorAll("#dr .fg > .fd")],a=f.findIndex(x=>x.querySelector("#f_desc")),b=f.findIndex(x=>x.querySelector("#sfcmt"));return a>=0&&b==a+1})()'), 'it sits right under the description, as on an old issue');
    // the Description and the Comments start as ONE line and get a line more whenever the text needs it.
    // (jsdom has no layout, so a small model of it stands in: 19 px a line + 16 px padding, 2 px border, and like a real box it never reports less than the height it was given; the real browser run is in the report)
    P.ev('(()=>{const T=HTMLTextAreaElement.prototype,def=(k,f)=>Object.defineProperty(T,k,{configurable:true,get:f}),own=e=>e.value.split("\\n").length*19+16,ch=e=>{const h=parseFloat(e.style.height);return isNaN(h)?own(e):h-2};def("clientHeight",function(){return ch(this)});def("scrollHeight",function(){return Math.max(own(this),ch(this))});def("offsetHeight",function(){return ch(this)+2})})()');
    const gh = s => P.ev('document.querySelector(' + JSON.stringify(s) + ').style.height'), oy = s => P.ev('document.querySelector(' + JSON.stringify(s) + ').style.overflowY');
    ok(P.ev('["#f_desc","#sfcmt"].every(s=>{const e=document.querySelector(s);return e.getAttribute("rows")=="1"&&e.hasAttribute("data-grow")})'), 'the Description and the Comments boxes are one line to begin with (rows=1, they grow)');
    P.set('#f_desc', 'Left mirror is cracked'); ok(gh('#f_desc') === '37px', 'one line of text: one line of box (' + gh('#f_desc') + ')');
    P.set('#f_desc', 'Left mirror is cracked\nGlass is on order'); ok(gh('#f_desc') === '56px', 'a second line adds one line, not more (' + gh('#f_desc') + ')');
    P.set('#f_desc', 'a\nb\nc\nd'); ok(gh('#f_desc') === '94px', 'four lines: four lines of box (' + gh('#f_desc') + ')');
    P.set('#f_desc', 'a\nb'); ok(gh('#f_desc') === '56px', 'lines taken away: the box gets smaller again (' + gh('#f_desc') + ')');
    P.set('#f_desc', ''); ok(gh('#f_desc') === '37px', 'empty: one line again (' + gh('#f_desc') + ')');
    P.set('#sfcmt', 'one\ntwo\nthree'); ok(gh('#sfcmt') === '75px' && gh('#f_desc') === '37px', 'the Comments box grows the same way, on its own (' + gh('#sfcmt') + ')');
    const cap = P.ev('Math.max(120,Math.round(innerHeight*.5))');
    P.set('#f_desc', Array.from({ length: 80 }, (_, i) => 'line ' + i).join('\n')); ok(gh('#f_desc') === cap + 'px' && oy('#f_desc') === 'auto', 'a very long text stops at half of the window and scrolls inside (' + gh('#f_desc') + ', ' + oy('#f_desc') + ')');
    P.set('#f_desc', 'x'); ok(oy('#f_desc') === 'hidden' && gh('#f_desc') === '37px', 'and shrinks back when the text is short again');
    P.set('#f_desc', ''); P.set('#sfcmt', '');
    P.set('#f_title', '1005'); P.set('#f_desc', 'Left mirror is cracked'); P.set('#sfcmt', '  Tom takes it on Friday, glass ordered  '); P.click('[data-a=drSave]'); await sleep(500);
    ok(P.ev('(()=>{const i=DB.issues.find(x=>x.desc=="Left mirror is cracked");return !!i&&Array.isArray(i.cmt)&&i.cmt.length==1&&i.cmt[0].txt=="Tom takes it on Friday, glass ordered"&&!!i.cmt[0].by&&i.cmt[0].at>0})()'), 'the issue is saved with the comment, signed with the name and the time');
    P.ev('go("issues");issueForm()'); await sleep(350); P.set('#f_title', '1005'); P.set('#f_desc', 'Wiper blade torn'); P.click('[data-a=drSave]'); await sleep(500);
    ok(P.ev('(()=>{const i=DB.issues.find(x=>x.desc=="Wiper blade torn");return !!i&&i.cmt===undefined})()'), 'without a comment no empty comment is made');
    ok(P.ev('(()=>{const i=DB.issues.find(x=>x.desc=="Left mirror is cracked");issueForm(i.id);return 1})()') === 1, 'the saved issue opens again'); await sleep(300);
    ok(/Tom takes it on Friday/.test(txt(D0.querySelector('#sfcm'))) && /Add comment/.test(txt(D0.querySelector('[data-a=sfCmtAdd]'))), 'its comment is in the history, the button says “Add comment”');
    // a newer version of the site goes live while this tab stays open
    const mine = P.ev('NV_MINE'); ok(/^[0-9a-f]{12}$/.test(mine), 'the page knows its own version: ' + mine);
    ok(await P.ev('nvCheck()') === false && !D0.querySelector('#nvbar'), 'the same version is live: no bar');
    const wf0 = P.w.fetch; P.w.fetch = (u, o) => String(u).includes('/api/build') ? Promise.resolve({ ok: true, json: async () => ({ build: '0123456789ab' }) }) : wf0(u, o);
    ok(await P.ev('nvCheck()') === true && !!D0.querySelector('#nvbar') && /A new version of the site is ready\./.test(txt(D0.querySelector('#nvbar'))) && !!D0.querySelector('#nvbar [data-a=nvGo]'), 'another version is live: a bar says so, with an Update button');
    ok(await P.ev('nvCheck()') === false && D0.querySelectorAll('#nvbar').length === 1, 'asking again does not draw a second bar');
    P.ev('window.__nv=0;A.nvGo=()=>{window.__nv++}'); P.click('#nvbar [data-a=nvGo]'); ok(P.ev('window.__nv') === 1, 'the Update button reloads the page (here: its handler ran once)');
    P.w.fetch = (u, o) => String(u).includes('/api/build') ? Promise.reject(new Error('offline')) : wf0(u, o); D0.querySelector('#nvbar').remove();
    ok(await P.ev('nvCheck()') === false && !D0.querySelector('#nvbar'), 'no connection: nothing happens, no error');
    P.w.fetch = (u, o) => String(u).includes('/api/build') ? Promise.resolve({ ok: true, json: async () => ({ build: '<img src=x onerror=alert(1)>' }) }) : wf0(u, o);
    ok(await P.ev('nvCheck()') === false && !D0.querySelector('#nvbar'), 'a strange answer is ignored'); P.w.fetch = wf0;
    // an old issue with a long description opens with ALL of it showing; a comment that is added leaves the box one line again
    P.ev('closeDr()'); await sleep(250);
    P.ev('(()=>{const i=DB.issues.find(x=>x.desc=="Wiper blade torn");i.desc="Wiper blade torn\\nleft side\\nright side\\nneeds both";issueForm(i.id)})()'); await sleep(250);
    ok(gh('#f_desc') === '94px' && gh('#sfcmt') === '37px', 'an old issue with four lines opens with four lines showing, its comment box is one line (' + gh('#f_desc') + ', ' + gh('#sfcmt') + ')');
    ok(P.ev('["#f_desc","#sfcmt"].every(s=>{const e=document.querySelector(s);return e.getAttribute("rows")=="1"&&e.hasAttribute("data-grow")})'), 'on an old issue too the boxes are one line to begin with (rows=1, they grow)');
    P.set('#sfcmt', 'first\nsecond'); ok(gh('#sfcmt') === '56px', 'two lines in the comment box (' + gh('#sfcmt') + ')');
    P.click('[data-a=sfCmtAdd]'); await sleep(250);
    ok(P.ev('document.querySelector("#sfcmt").value') === '' && gh('#sfcmt') === '37px' && /first/.test(txt(D0.querySelector('#sfcm'))), 'after “Add comment” the comment is in the history and the box is empty and one line again (' + gh('#sfcmt') + ')');
    ok(P.ev('document.querySelector("#sfcmt").closest(".row").style.flexWrap') === 'wrap', 'the Add comment button may drop under the box on a narrow screen');
    P.ev('closeDr()'); await sleep(200);
  }
  // Management: never a comment box, not even on a new issue
  { r = await boss.call('POST', '/api/users', { name: 'Vee', username: 'vee', email: 'vee@example.com', role: 'viewer', password: 'Purple-Anchor-42' }); ok(r.s === 200, 'a Management person exists');
    const P = await openPage('vee@example.com', 'Purple-Anchor-42'); P.ev('go("issues");try{issueForm()}catch(e){}'); await sleep(350);
    ok(!P.d.querySelector('#sfcmt') && !P.d.querySelector('.sfpost') && P.ev('sfIssFirst()') === '', 'Management: no comment box (the function itself draws nothing for them)'); }

  ok(errs.length === 0, 'no page errors: ' + errs.join(' | ').slice(0, 300));
  await H.finish();
})().catch(e => { console.error('CRASH', e); process.exit(1); });
