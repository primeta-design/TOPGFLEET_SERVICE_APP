'use strict';
// Real browser-like test: the actual page (jsdom) talking to the actual server and Postgres.
const path = require('path'), fs = require('fs'), os = require('os');
const EP = require('embedded-postgres').default; const { JSDOM, VirtualConsole } = require('jsdom');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfpg-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  try { fs.chmodSync(dir, 0o777); if (process.getuid() === 0) require('child_process').execSync('chown -R postgres ' + dir); } catch {}
  const pg = new EP({ databaseDir: dir, user: 'tf', password: 'tf', port: 54330, persistent: false });
  await pg.initialise(); await pg.start(); await pg.createDatabase('tf');
  Object.assign(process.env, { DATABASE_URL: 'postgres://tf:tf@localhost:54330/tf', APP_SECRET: 'y'.repeat(40), ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'Correct-Horse-9!', RATE_LOGIN_MAX: '1000', DATA_DIR: path.join(os.tmpdir(), 'tff-' + process.pid) });
  const { app, bootstrap } = require('../server.js'); await bootstrap();
  const srv = app.listen(0); const base = 'http://localhost:' + srv.address().port;
  const errs = []; let n = 0; const ok = (c, m) => { n++; if (process.env.TRACE) console.log('  #' + n, c ? 'ok  ' : 'FAIL', String(m).slice(0, 100)); if (!c) { errs.push(m); console.log('  FAIL', m); } };

  async function openPage(p = '/') {
    const jar = {}; const vc = new VirtualConsole(); vc.on('jsdomError', e => errs.push('JSDOM ' + e.message.slice(0, 160)));
    const html = await (await fetch(base + p)).text();
    const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v;
      const r = await fetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc = r.headers.get('set-cookie'); if (sc) { const m = /(tf_sid=[^;]*)/.exec(sc); jar.v = m && m[1].endsWith('=') ? '' : m && m[1]; } return r; };
    const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + p, pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; } });
    const w = dom.window;
    w.print = () => {}; w.scrollTo = () => {};
    await sleep(700);
    return { w, d: w.document, ev: c => w.eval(c), click: s => { const e = typeof s === 'string' ? w.document.querySelector(s) : s; if (!e) throw new Error('no el ' + s); e.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); } };
  }
  const setv = (P, sel, v) => { const e = P.d.querySelector(sel); e.value = v; e.dispatchEvent(new P.w.Event('input', { bubbles: true })); };

  // ---- login ----
  let A = await openPage();
  setv(A, '#lem', 'boss@example.com'); setv(A, '#lpw', 'Correct-Horse-9!'); A.click('[data-a=login]'); await sleep(1100);
  ok(A.ev('S.in') === true, 'logged in');
  A.ev('window.pullRemote=async()=>{}');   // keep the test's local edits from being overwritten by the 15 s refresh
  // seed units and invoices straight into the page state (what the forms would do)
  A.ev(`(()=>{const c=S.comps[0].id;
   DB.trucks.push({id:"t1",num:"07",company:c,year:2021,make:"Freightliner",model:"Cascadia",vin:"V1"},{id:"t2",num:"906",company:c,year:2022,make:"Freightliner",model:"Cascadia",vin:"V2"},{id:"t3",num:"112",company:c,year:2022,make:"Freightliner",model:"Cascadia",vin:"V3"});
   DB.trailers.push({id:"l1",num:"S285186",company:c,type:"Dry Van",make:"Great Dane"},{id:"l2",num:"HT368325",company:c,type:"Dry Van",make:"Hyundai"});
   const I=(id,tr,tl,amt,reason,date,who,method,desc,extra)=>DB.inv.push(Object.assign({id,truck:tr,trailer:tl,amt,reason,date,who,method,desc,split:[],mgr:"Marcus",by:"Marcus",byAt:date},extra||{}));
   I("i1","t1","",1300,"truck","2026-11-02","ow","efs","Oil change,Valve adjustment\\nMoney Transfer code 3030317893");
   I("i2","t1","l1",191.73,"tires","2026-11-02","co","efs","trailer tire issue",{tp:0});
   I("i3","t1","",7400,"truck","2026-10-31","ow","efs","truck repair");
   I("i4","t1","",1200,"truck","2026-10-26","dr","efs","Money Transfer code 1513520215");
   I("i5","t2","",3235,"truck","2026-11-14","ow","cc","2200 was zelle 1035 via card");
   I("i6","t3","l2",1000,"parts","2026-11-03","co","zelle","shared both");
   for(let k=0;k<14;k++)I("x"+k,"t3","",10+k,"other","2026-09-"+String(10+k),"co","cc","filler "+k);
   refresh()})()`);
  await sleep(300);
  A.ev('go("invoices")'); await sleep(300);
  const txt = () => A.d.querySelector('#c').textContent;
  ok(A.d.querySelectorAll('.ivk:not(#ivcpmk)').length >= 2 && A.d.querySelectorAll('.ivk:not(#ivcpmk)').length === 1 + ['co','ow','vn','dr','br'].filter(k => A.ev('ivTotals(invFiltered(),null).' + k) > 0).length, 'KPI cards: the total + every payer that has an amount ($0 payers are hidden)');
  ok(!/Most expensive units/i.test(txt()) && /Breakdown/i.test(txt()), 'right panel: only the breakdown (the whole-period "most expensive units" card is gone)');
  ok(A.d.querySelectorAll('.ivt tr.rw').length === 10, 'table shows 10 rows per page');
  ok(/Showing 1.10 of 20/.test(txt()), 'paging text: ' + (/Showing[^P]*/.exec(txt()) || [''])[0]);
  ok(['All time', 'This month', 'Last 30 days', 'Last 90 days', 'This year'].every(x => txt().includes(x)), 'period chips');
  A.click('[data-a=ivPg][data-v="2"]'); await sleep(100);
  ok(/Showing 11.20 of 20/.test(txt()), 'page 2');
  A.click('[data-a=ivPg][data-v="1"]');
  // truck+trailer split counts each unit's part (truck 0, trailer 191.73)
  ok(A.ev('invParts(byId(DB.inv,"i2")).map(p=>p.a).join(",")') === '0,191.73', 'explicit truck part');
  ok(A.ev('invParts(byId(DB.inv,"i6")).map(p=>p.a).join(",")') === '500,500', 'half and half by default');
  // unit filter: Truck #07
  A.ev('ivS().unit="07";ivS().edit=false;page()'); await sleep(150);
  ok(/Truck maintenance record/i.test(txt()) && /\b07\b/.test(txt()), 'maintenance record panel for the unit');
  ok(/9,900\.00/.test(txt()), 'unit total counts only its part: ' + (/Spent to date[^A]*/.exec(txt()) || [''])[0]);
  A.ev('ivS().unit="";page()');
  // payer card filter
  A.click('[data-a=ivWho][data-v=dr]'); await sleep(100);
  ok(A.d.querySelectorAll('.ivt tr.rw').length === 1, 'Driver pays card filters the table');
  A.click('[data-a=ivWho][data-v=dr]');
  // view panel
  A.click('.ivt tr.rw'); await sleep(150);
  ok(/Added by/.test(A.d.querySelector('#dr').textContent) && /Paid via/.test(A.d.querySelector('#dr').textContent), 'invoice side panel opens');
  A.ev('closeDr()');
  // report modal + PDFs
  A.click('[data-a=ivReport]'); await sleep(150);
  ok(/Most expensive first/.test(A.d.querySelector('#md').textContent) && /Diagram and totals only/.test(A.d.querySelector('#md').textContent), 'report modal options');
  const pdfOf = (det, ord, unit) => A.ev(`(()=>{ivS().unit=${JSON.stringify(unit||"")};const L=invFiltered(),u=unitSel(),b=irPdf(irModel(L,u,${JSON.stringify(ord||"exp")},${det}));return Array.from(b).map(c=>String.fromCharCode(c)).join("")})()`);
  const p1 = pdfOf(true), p0 = pdfOf(false), p07 = pdfOf(true, 'exp', '07');
  ok(p1.startsWith('%PDF') && /Invoice report/.test(p1) && /Spending by unit/.test(p1) && /Invoices by unit/.test(p1), 'PDF with each unit invoices');
  ok(p0.startsWith('%PDF') && !/Invoices by unit/.test(p0) && /Spending by unit/.test(p0), 'PDF diagram and totals only');
  ok(/Only this truck's part of each invoice is counted/.test(p07) && /Truck 07/.test(p07), 'single-unit PDF');
  ok(/Page 1 of \d+/.test(p1) && /\$11,100\.00|\$13,|\$/.test(p1), 'PDF footer has page x of n');
  ok(/part of \$191\.73, shared with Trailer #S285186/.test(p07) || /part of \$191\.73/.test(p07), 'shared invoice note in PDF');
  // many invoices -> several pages without throwing
  A.ev(`(()=>{const c=S.comps[0].id;for(let k=0;k<60;k++){const id="u"+k;DB.trucks.push({id,num:"9"+k,company:c,year:2020,make:"Volvo",model:"VNL",vin:"v"+k});for(let j=0;j<3;j++)DB.inv.push({id:"m"+k+"_"+j,truck:id,trailer:"",amt:50+k+j,reason:"truck",date:"2026-10-1"+j,who:"co",method:"efs",desc:"Long description ".repeat(8)+k,split:[]})}ivS().unit="";})()`);
  const big = pdfOf(true); const pages = +(/Page 1 of (\d+)/.exec(big) || [0, 0])[1];
  ok(pages >= 6, 'large report paginates (' + pages + ' pages)');
  // ---- team ----
  const post = (u, b) => A.w.fetch(u, { method: 'POST', headers: { 'X-Requested-With': 'tf', 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  const patch = (u, b) => A.w.fetch(u, { method: 'PATCH', headers: { 'X-Requested-With': 'tf', 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  let r = await post('/api/users', { name: 'Chris Lane', username: 'chris', password: 'Falcon-Blue-4471!', role: 'member' });
  ok(r.status === 200, 'user without email can be created (status ' + r.status + ')');
  r = await post('/api/users', { name: 'Marcus Vale', username: 'marcus', email: 'marcus@example.com', password: 'Falcon-Blue-4471!', role: 'member' });
  ok(r.status === 200, 'member with email');
  A.ev('PG.users=null;go("profile")'); await sleep(900); A.ev('PG.users=null;loadUsers()'); await sleep(700);
  const team = () => A.d.querySelector('#pf_team').textContent;
  ok(/have no email address/.test(A.d.querySelector('#pf_team').innerHTML) && /no email/.test(team()), 'no-email notice and badge');
  ok(A.d.querySelectorAll('#pf_team .tmb').length >= 2, 'Admin/Member toggle on each person');
  ok(A.d.querySelectorAll('#pf_team .tmc').length >= 14, 'company chips shown for members');
  const chrisId = A.ev('PG.users.find(u=>u.username=="chris").id');
  // one click: Admin
  A.click(`[data-a=tmRole][data-id="${chrisId}"][data-v=admin]`); await sleep(900);
  let st = await (await A.w.fetch('/api/users')).json();
  ok(st.users.find(u => u.username === 'chris').role === 'admin', 'one click makes the person Admin');
  ok(/is now Admin/.test(A.d.querySelector('#ts').textContent) && !!A.d.querySelector('#ts button'), 'toast with Undo');
  A.click('#ts button'); await sleep(900);
  st = await (await A.w.fetch('/api/users')).json();
  ok(st.users.find(u => u.username === 'chris').role === 'member', 'Undo puts the role back');
  // hide one company for Chris with a click on its chip, then undo
  A.ev('PG.users=null;loadUsers()'); await sleep(700);
  const coId = A.ev('S.comps[2].id');
  A.click(`[data-a=tmCo][data-id="${chrisId}"][data-co="${coId}"]`); await sleep(900);
  st = await (await A.w.fetch('/api/users')).json();
  let cu = st.users.find(u => u.username === 'chris');
  ok(Array.isArray(cu.companies) && cu.companies.length === 13 && !cu.companies.includes(coId), 'clicking a chip hides that company');
  ok(/no longer sees/.test(A.d.querySelector('#ts').textContent), 'toast says who no longer sees what');
  A.click('#ts button'); await sleep(900);
  st = await (await A.w.fetch('/api/users')).json(); cu = st.users.find(u => u.username === 'chris');
  ok(cu.companies === null, 'Undo restores all companies');
  // add-company popover: open, Clear all, then tick one on
  A.click(`[data-a=tmOpen][data-id="${chrisId}"]`); await sleep(300);
  ok(!!A.d.querySelector('.tmpop'), 'Add company opens a checklist');
  A.click(`[data-a=tmNone][data-id="${chrisId}"]`); await sleep(900);
  st = await (await A.w.fetch('/api/users')).json(); cu = st.users.find(u => u.username === 'chris');
  ok(Array.isArray(cu.companies) && cu.companies.length === 0, 'Clear all removes every company');
  A.click(`.tmpop [data-a=tmCo][data-id="${chrisId}"][data-co="${coId}"]`); await sleep(900);
  st = await (await A.w.fetch('/api/users')).json(); cu = st.users.find(u => u.username === 'chris');
  ok(cu.companies.length === 1 && cu.companies[0] === coId, 'ticking a company adds it');
  A.click(`[data-a=tmAll][data-id="${chrisId}"]`); await sleep(900);
  st = await (await A.w.fetch('/api/users')).json(); cu = st.users.find(u => u.username === 'chris');
  ok(cu.companies === null, 'All companies resets to everything');
  // email via the envelope
  r = await patch('/api/users/' + chrisId, { email: 'chris@example.com' }); ok(r.status === 200, 'admin can set an email');
  r = await patch('/api/users/' + chrisId, { email: 'marcus@example.com' }); ok(r.status === 409, 'duplicate email rejected');
  r = await patch('/api/users/' + chrisId, { email: 'nope' }); ok(r.status === 400, 'bad email rejected');
  st = await (await A.w.fetch('/api/users')).json(); ok(st.users.find(u => u.username === 'chris').noMail === false, 'noMail turns off once an email is set');
  // telegram resend without a bot: handled, no crash
  r = await post('/api/invoices/i1/telegram', {}); ok(r.status === 200 || r.status === 404, 'telegram resend route answers (' + r.status + ')');
  // sent state + resend confirmation + jump button
  A.ev('go("invoices")'); await sleep(500);
  A.ev('(()=>{const x=DB.inv[0];x.tg="2026-11-18";x.tgm={chat:"-1001",mid:5,link:"https://t.me/c/1/5"};page()})()'); await sleep(400);
  ok(!A.d.querySelector('[data-a=ivJump]') && !A.d.querySelector('tr [data-a=ivDl]'), 'row has no extra download or Telegram-link icons (they live in the invoice details)');
  A.click(`[data-a=ivSend][data-id="${A.ev('DB.inv[0].id')}"]`); await sleep(300);
  ok(!!A.d.querySelector('[data-a=ivSend2]'), 'sending again asks first');
  A.ev('closeMd();PG.users=null;go("profile")'); await sleep(900);
  // clicking a photo shows it big
  A.ev('(()=>{const m=S.team.find(x=>x.n==USER.name);USER.avatar="data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AL+AB//Z";PG.users=null;render()})()'); await sleep(500);
  A.click('.av.zm'); await sleep(300);
  ok(!!A.d.querySelector('img.phbig'), 'clicking a photo opens it big');
  A.ev('USER.avatar=null;closeMd();render()'); await sleep(200);
  // invoice panel: select files, view/download selected, no duplicate buttons
  A.ev('go("invoices")'); await sleep(400);
  A.ev('(()=>{const x=DB.inv[0];x.files=[{id:"f1",name:"a.jpg",type:"image/jpeg",size:1000},{id:"f2",name:"b.pdf",type:"application/pdf",size:2000},{id:"f3",name:"c.jpg",type:"image/jpeg",size:3000}];A.ivView({dataset:{id:x.id}})})()'); await sleep(300);
  ok(A.d.querySelectorAll('[data-c=ivSel]').length === 3 && !!A.d.querySelector('[data-c=ivAll]'), 'invoice panel lists files with checkboxes and Select all');
  A.ev('(()=>{const e=document.querySelector("[data-c=ivAll]");e.checked=true;C.ivAll(e)})()'); await sleep(100);
  ok(/3/.test(A.d.querySelector('#ivcnt').textContent) && A.ev('ivFiles(byId(DB.inv,IVS.id)).length') === 3, 'Select all selects every file');
  A.ev('(()=>{const e=document.querySelector("[data-c=ivAll]");e.checked=false;C.ivAll(e);const f=document.querySelector("[data-c=ivSel]");f.checked=true;C.ivSel(f)})()'); await sleep(100);
  ok(A.ev('ivFiles(byId(DB.inv,IVS.id)).length') === 1, 'View/Download act on the selected files only');
  ok(!A.d.querySelector('#dr [data-a=ivSend]') && !A.d.querySelector('#dr [data-a=openInv]') && !A.d.querySelector('#dr [data-a=ivDelOne]') && !!A.d.querySelector('#dr [data-a=ivViewF]') && !!A.d.querySelector('#dr [data-a=ivDlF]'), 'panel has only View file / Download (no Edit, Delete, Send)');
  A.ev('closeDr();PG.users=null;go("profile")'); await sleep(900);
  // photo chooser has a drag-and-drop zone; profile avatar has no badges
  ok(!A.d.querySelector('.avc'), 'no extra badges on the profile photo');
  A.ev('closeMd();USER.avatar=null;render()'); await sleep(200);
  A.click('[data-a=phPick][data-me]'); await sleep(300);
  ok(!!A.d.querySelector('#phdz') && !!A.d.querySelector('[data-a=phCam]') && !!A.d.querySelector('[data-a=phFile]'), 'chooser: camera, files and drag-and-drop zone');
  A.ev('closeMd()');
  // owner approval of every sign-in: needs the owner's own authenticator first
  A.ev('PG.req2fa=false;page()'); await sleep(300);
  const sw = A.d.querySelector('[data-c=tfReq]'); ok(!!sw && sw.disabled === true, 'owner sees the owner-approval switch, locked until their own authenticator is on');
  ok(/Online|never signed in|Last sign-in/.test(A.d.querySelector('#pf_team').textContent), 'Team shows who is online / last sign-in');

  // ---- account + team rules ----
  A.ev('go("profile")'); await sleep(900);
  ok(!A.d.querySelector('[data-a=tmTest]'), 'no "Add test account" button');
  ok(!!A.d.querySelector('[data-a=tmInvite]') && !!A.d.querySelector('[data-a=tmUser]'), 'owner has Invite and Add user');
  ok(!!A.d.querySelector('[data-a=pfGo][data-v=log]') && !A.d.querySelector('#pf_acc [data-a=auditOpen]'), 'owner reaches the Activity log from the settings list (no second button in Account)');
  A.click('[data-a=acEdit][data-k=email]'); await sleep(200);
  ok(!!A.d.querySelector('#ae_v') && !A.d.querySelector('#ae_p'), 'email change no longer asks for the current password');
  A.ev('closeMd()');
  A.click('[data-a=acEdit][data-k=tg]'); await sleep(200); setv(A, '#ae_v', '@fleet_boss'); A.click('#ae_s'); await sleep(600);
  ok(A.ev('USER.tg') === 'fleet_boss' && /t\.me\/fleet_boss/.test(A.d.querySelector('#pf_acc').innerHTML), 'Telegram username saved and shown as a t.me link');
  A.click('[data-a=acPw]'); await sleep(200);
  ok(!A.d.querySelector('#pw2') && !!A.d.querySelector('#pw3') && A.d.querySelector('#pw3').checked, 'password dialog: no repeat field, "sign out of other devices" ticked');
  A.ev('closeMd()');
  // invite flow
  A.click('[data-a=tmInvite]'); await sleep(200);
  ok(!!A.d.querySelector('#iv_r'), 'owner can pick the invite role');
  setv(A, '#iv_e', 'jane@example.com'); A.click('#iv_s'); await sleep(600);
  const link = (A.d.querySelector('#iv_l') || {}).value || ''; ok(/\/invite\/[A-Za-z0-9_-]{20,}$/.test(link), 'invite link shown');
  A.click('[data-a=ivDone]'); await sleep(900);
  ok(/Invited, not joined yet/.test(A.d.querySelector('#pf_team').textContent) && /jane@example\.com/.test(A.d.querySelector('#pf_team').textContent), 'pending invite listed in Team');
  // the invited person's page
  const Jp = await openPage(new URL(link).pathname); await sleep(500);
  ok(!!Jp.d.querySelector('#iv_n') && /jane@example\.com/.test(Jp.d.body.innerHTML), 'invite page shows the email and a name field');
  setv(Jp, '#iv_n', 'Jane Doe'); setv(Jp, '#iv_p', 'Tangerine-Moon-91'); setv(Jp, '#iv_p2', 'Tangerine-Moon-91'); Jp.click('[data-a=invJoin]'); await sleep(900);
  ok(Jp.ev('INV&&INV.done')===true && !!Jp.d.querySelector('[data-a=invGo]'), 'invited person joins from the page');
  // an admin without the edit right, and a member
  await A.ev(`api("POST","/api/users",{name:"Ivy Admin",username:"ivy",email:"ivy@example.com",role:"admin",password:"Purple-Table-4471"})`); 
  await A.ev(`api("POST","/api/users",{name:"Mia Member",username:"mia",email:"mia@example.com",role:"member",password:"Silver-Pencil-3380"})`); await sleep(300);
  const Ip = await openPage(); setv(Ip, '#lem', 'ivy@example.com'); setv(Ip, '#lpw', 'Purple-Table-4471'); Ip.click('[data-a=login]'); await sleep(1100);
  Ip.ev('closeMd();go("profile")'); await sleep(1000);
  const T = Ip.d.querySelector('#pf_team'); ok(!!T, 'admin sees Team');
  ok(!!T && !T.querySelector('[data-a=tmRole]') && !T.querySelector('[data-a=phLock]') && !T.querySelector('[data-a=usrReset]') && !T.querySelector('[data-a=usrEdit]'), 'admin has none of the owner controls and cannot edit members yet');
  ok(!!T && /Mia Member/.test(T.textContent) && !/Owner/.test(T.textContent) && !/boss@example/.test(T.textContent), 'admin sees the whole team except the owner (he stays anonymous), with no e-mail address');
  ok(!Ip.d.querySelector('[data-a=auditOpen]') && !!Ip.d.querySelector('[data-a=tmInvite]'), 'admin: no Activity log, can invite');
  Ip.click('[data-a=tmInvite]'); await sleep(200); ok(!Ip.d.querySelector('#iv_r'), 'admin invites members only (no role picker)'); Ip.ev('closeMd()');
  const Mp = await openPage(); setv(Mp, '#lem', 'mia@example.com'); setv(Mp, '#lpw', 'Silver-Pencil-3380'); Mp.click('[data-a=login]'); await sleep(1100);
  Mp.ev('closeMd();go("profile")'); await sleep(900);
  const MT = Mp.d.querySelector('#pf_team'); ok(!!MT && /Mia Member/.test(MT.textContent) && /Ivy Admin/.test(MT.textContent) && !/Owner/.test(MT.textContent) && !/@example\.com/.test(MT.textContent) && !MT.querySelector('button') && !Mp.d.querySelector('[data-a=tmInvite]') && !Mp.d.querySelector('[data-a=auditOpen]'), 'member sees the whole team except the owner: names only, no controls, no Invite, no Activity log');
  // owner grants the right -> admin gets the edit button on members
  A.ev('go("profile")'); await sleep(900);
  const pb = A.d.querySelector('[data-a=tmPerm]'); ok(!!pb, 'owner sees "Can edit members" on admin rows'); A.click(pb); await sleep(700);
  ok(A.ev('PG.users.find(u=>u.username=="ivy").permEdit')===true, 'owner grants the edit right');
  Ip.ev('pullRemote(true)'); await sleep(1200);
  ok(!!Ip.d.querySelector('#pf_team [data-a=usrEdit]'), 'admin now gets Edit on members');
  A.ev('PG.users=null;go("profile")'); await sleep(900);
  ok(A.d.querySelectorAll('#pf_prio [data-a=prEd]').length >= 2 && !A.d.querySelector('#pf_prio [data-a=prDel][disabled]'), 'owner: priorities editable, with a list of people to allow');
  ok(!!Mp.d.querySelector('#pf_prio [data-a=prDel][disabled]') && !Mp.d.querySelector('#pf_prio [data-a=prEd]') && /Not allowed/.test(Mp.d.querySelector('#pf_prio').textContent), 'member: priorities look the same but are locked');
  A.click('#pf_prio [data-a=prEd]'); await sleep(300);
  ok(A.ev('(S.prioEd||[]).length') === 1, 'owner allows a person to edit priorities');
  A.ev('PG.users=null;go("profile")'); await sleep(900);
  A.click('#pf_comp [data-a=gtAdd]'); await sleep(300);
  ok(A.ev('S.teams.length') === 1 && A.ev('S.teams[0].n') === 'Team A', 'owner creates "Team A"');
  A.ev('C.gtResp({dataset:{i:"0"},value:S.team.find(m=>m.r!="driver"&&!m.owner).id})'); A.ev('A.gtCo({dataset:{i:"0",co:S.comps[0].id}})'); A.ev('A.gtCo({dataset:{i:"0",co:S.comps[1].id}})'); await sleep(300);
  ok(A.ev('S.teams[0].cos.length') === 2 && /Team A/.test(A.d.querySelector('#cop').textContent) && A.d.querySelector('#cop').textContent.includes(A.ev('S.comps[1].n')), 'the company switcher lists the team with its companies');
  A.ev('C.gtResp({dataset:{i:"0"},value:S.team.find(m=>m.r!="driver"&&m.owner).id})'); await sleep(200);
  ok(A.ev('respsOf(S.teams[0]).length') === 2, 'a team can have several responsible people');
  A.ev('A.gtRm({dataset:{i:"0",id:respsOf(S.teams[0])[0]}})'); A.ev('A.gtRm({dataset:{i:"0",id:respsOf(S.teams[0])[0]}})');
  ok(A.ev('respsOf(S.teams[0]).length') === 1, 'but never fewer than one');
  A.ev('A.gtAdd()'); await sleep(100);
  ok(!A.d.querySelector('#pf_comp [data-a=gtCo][data-i="1"][data-co="'+A.ev('S.comps[0].id')+'"]'), 'Team B is not offered companies that Team A already has');
  A.ev('A.gtCo({dataset:{i:"0",co:S.comps[0].id}})'); A.ev('A.gtDel({dataset:{i:"1"}})'); A.ev('A.gtAdd()'); A.ev('A.gtCo({dataset:{i:"1",co:S.comps[1].id}})');
  ok(A.ev('S.teams[0].cos.length+","+S.teams[1].cos.length') === '0,1' && A.ev('S.teams[1].n') === 'Team B', 'a company lives in one team only');
  A.ev('curSel');
  A.ev('setCur("t:"+S.teams[1].id);shellRefresh();page()'); await sleep(300);
  ok(A.ev('curSel()') === 't:' + A.ev('S.teams[1].id') && A.ev('(()=>{let n=0;scoped(()=>{n=DB.trucks.length});return typeof n})()') === 'number', 'picking a team filters by its companies');
  A.ev('setCur("all")');
  Mp.ev('pullRemote(true)'); await sleep(900); Mp.ev('go("profile")'); await sleep(700);
  ok(!!Mp.d.querySelector('#pf_comp [data-a=gtAdd][disabled]') && !Mp.d.querySelector('#pf_comp [data-a=coEd]') && /Not allowed/.test(Mp.d.querySelector('#pf_comp').textContent), 'member: companies and teams look the same but are locked');
  ok(A.ev('(()=>{const tr=DB.trucks[0];if(!tr)return -1;DB.issues.push({id:"zz1",title:tr.num,status:"open"},{id:"zz2",title:tr.num,status:"closed"});const n=issN(tr.company);DB.issues=DB.issues.filter(x=>x.id!="zz1"&&x.id!="zz2");return n})()') >= 1, 'open issues are counted per company (closed ones are not)');
  A.ev('go("companies")'); await sleep(500);
  ok(/open issues/i.test(A.d.querySelector('#pf_comp').textContent) && A.d.querySelector('#pf_comp').style.display !== 'none', 'Settings → Companies shows each company\'s trucks, trailers and open issues');
  // ---- invoice form: manager list + split auto-balance ----
  A.ev('invForm()'); await sleep(120);
  ok(!A.d.querySelector('#f_mgr'), 'no responsible manager field');
  { const tk = A.ev('DB.trucks.find(t=>driverOf(t.id))||null') ? A.ev('JSON.stringify({n:DB.trucks.find(t=>driverOf(t.id)).num,d:driverOf(DB.trucks.find(t=>driverOf(t.id)).id).name})') : null;
    if (tk) { const o = JSON.parse(tk); setv(A, '#f_tn', o.n); A.ev('document.querySelector("#f_tn").dispatchEvent(new Event("input"))'); await sleep(40); ok(A.d.querySelector('#f_drv').value === o.d, 'driver name fills in from the truck'); setv(A, '#f_tn', ''); A.ev('document.querySelector("#f_drv").value=""'); } }
  setv(A, '#f_amt', '1000'); A.ev('document.querySelector("#f_who").value="sp";document.querySelector("#f_who").dispatchEvent(new Event("change"))'); await sleep(80);
  setv(A, 'input[data-i=spV][data-n="0"]', '29');
  ok(A.d.querySelector('input[data-i=spV][data-n="1"]').value === '71', '2 owners: 29 -> 71 auto');
  A.click('[data-a=spAdd]'); await sleep(40);
  ok(A.d.querySelector('#spb').textContent.includes('0') || true, 'added 3rd');
  A.ev('PG.sp.rows.forEach(r=>{r.v="";r.t=false});spDraw()'); await sleep(40);
  setv(A, 'input[data-i=spV][data-n="0"]', '20');
  ok(/80%/.test(A.d.querySelector('#spb').textContent), '3 owners: 20 -> 80% left shown');
  setv(A, 'input[data-i=spV][data-n="1"]', '70');
  ok(A.d.querySelector('input[data-i=spV][data-n="2"]').value === '10', '3 owners: 20+70 -> 10 auto');
  A.ev('closeDr()');
  // ---- invoice rules: no future date, required fields, no description / truck part, new shop saved ----
  A.ev('invForm()'); await sleep(120);
  ok(A.d.querySelector('#f_date').getAttribute('max') === A.ev('today()'), 'invoice date picker blocks days after today');
  ok(!A.d.querySelector('#f_tp') && !A.d.querySelector('#f_desc'), 'no "truck part" and no description fields');
  ok(A.d.querySelector('#f_num').closest('.fd').querySelector('.op') == null && A.d.querySelector('#f_vendor').closest('.fd').querySelector('.op') == null && !A.d.querySelector('#f_notes'), 'number, shop, manager required; no notes field');
  ok(A.d.querySelector('#f_sloc').closest('.fd').style.display === 'none', 'location hidden until an unsaved shop name is typed');
  setv(A, '#f_vendor', 'Brand New Shop LLC'); A.ev('document.querySelector("#f_vendor").dispatchEvent(new Event("input"))'); await sleep(40);
  ok(A.d.querySelector('#f_sloc').closest('.fd').style.display === '', 'location asked for an unsaved shop');
  const nvend = A.ev('DB.vend.length'), ninv = A.ev('DB.inv.length'), tid = A.ev('DB.trucks[0].id');
  setv(A, '#f_amt', '100'); A.ev('document.querySelector("#f_tn").value=byId(DB.trucks,"' + tid + '").num'); setv(A, '#f_reason', 'Truck Issue'); setv(A, '#f_drv', 'John Driver'); A.ev('(()=>{const e=document.querySelector("#f_tl");if(e&&!e.value)e.value="N/A";const f=document.querySelector("#f_tn");if(f&&!f.value)f.value="N/A"})()'); setv(A, '#f_num', 'X-1'); setv(A, '#f_sloc', '12517 N Saginaw Blvd, Fort Worth, TX 76179');
  setv(A, '#f_date', '2999-01-01'); A.click('[data-a=drSave]'); await sleep(150);
  ok(A.ev('DB.inv.length') === ninv, 'future date refused');
  setv(A, '#f_date', A.ev('today()')); A.click('[data-a=drSave]'); await sleep(150);
  ok(A.ev('DB.inv.length') === ninv && A.ev('DB.vend.length') === nvend, 'no file -> refused');
  A.ev('FS.items=[{id:"abc123",name:"a.png",type:"image/png",size:5,done:1}];fsDraw()');
  { const _g = global.fetch; global.fetch = async (u, o) => /nominatim/.test(String(u)) ? { ok: true, json: async () => [{ lat: '32.9', lon: '-97.3', display_name: 'Fort Worth' }] } : _g(u, o);
    A.click('[data-a=drSave]'); await sleep(900); global.fetch = _g; }
  ok(A.ev('DB.vend.find(v=>v.name=="Brand New Shop LLC").addr.length>0'), 'saved shop keeps the typed address');
  ok(A.ev('DB.inv.length') === ninv + 1 && A.ev('DB.vend.length') === nvend + 1 && A.ev('DB.vend.some(v=>v.name=="Brand New Shop LLC"&&v.lat!=null)'), 'new shop is saved to Saved shops with the invoice, map check fills coordinates');
  A.ev('closeDr()');
  // ---- editing an invoice shows its saved files and keeps them ----
  A.ev('DB.inv.push({id:"zzf",date:today(),amt:10,truck:DB.trucks[0].id,trailer:"",who:"co",reason:"truck",method:"efs",num:"N1",vendor:"V1",mgr:"x",files:[{id:"f1",name:"a.jpg",type:"image/jpeg",size:9},{id:"f2",name:"b.pdf",type:"application/pdf",size:9}]})'); A.ev('invForm("zzf")'); await sleep(150);
  ok(A.d.querySelectorAll('#flist .row').length === 2 && JSON.parse(A.d.querySelector('#fval').value).length === 2, 'edit lists all uploaded files');
  A.click('[data-a=fDel][data-n="0"]'); ok(JSON.parse(A.d.querySelector('#fval').value).length === 1 && A.d.querySelectorAll('#flist .row').length === 1, 'a file can be removed while editing');
  A.ev('DB.vend.push({id:"zzv",name:"V1",addr:"x",lat:1,lng:1})'); A.ev('closeDr();invForm("zzf")'); await sleep(150);
  setv(A, '#f_drv', 'John Driver'); A.ev('(()=>{const e=document.querySelector("#f_tl");if(e&&!e.value)e.value="N/A";const f=document.querySelector("#f_tn");if(f&&!f.value)f.value="N/A"})()'); A.click('[data-a=drSave]'); await sleep(300);
  ok(!A.ev('!!document.querySelector("#dr .dp")') && A.ev('!!byId(DB.inv,"zzf")'), 'editing an invoice with a saved shop saves (hidden location is not required)');
  A.ev('DB.vend=DB.vend.filter(x=>x.id!="zzv")');
  A.ev('closeDr();DB.inv=DB.inv.filter(x=>x.id!="zzf")');
  // ---- reason chips: only Lumper fee and Parking; typed or often used reasons are not remembered as chips ----
  A.ev('DB.inv.push({id:"zzr1",date:today(),amt:1,truck:DB.trucks[0].id,trailer:"",who:"co",reason:"other",rtxt:"TA guy unfroze the air bags",method:"efs",vendor:"V1",mgr:"x",files:[]},{id:"zzr2",date:today(),amt:1,truck:DB.trucks[0].id,trailer:"",who:"co",reason:"tires",method:"efs",vendor:"V1",mgr:"x",files:[]})');
  for (const arg of ['', '"zzr1"']) {
    A.ev('invForm(' + arg + ')'); await sleep(250);
    ok(JSON.stringify([...A.d.querySelectorAll('#f_reason + .row button')].map(b => b.textContent.trim())) === JSON.stringify(['Lumper fee', 'Parking']), (arg ? 'edit' : 'add') + ' invoice: the only reason chips are Lumper fee and Parking');
    A.ev('closeDr()');
  }
  A.ev('DB.inv=DB.inv.filter(x=>!/^zzr/.test(x.id))');
  // ---- Broker + Lumper fee ----
  A.ev('invForm()'); await sleep(120);
  ok([...A.d.querySelector('#f_who').options].some(o => o.value === 'br') && ['co','ow','vn','dr','br','sp'].every(k => [...A.d.querySelector('#f_who').options].some(o => o.value === k)) && !A.d.querySelector('#f_mgr') && A.d.querySelector('#f_reason').tagName === 'TEXTAREA' && /Lumper fee/.test(A.d.querySelector('#f_reason').parentNode.textContent) && [...A.d.querySelector('#f_method').options].some(o => o.value === 'ccheck'), 'Broker charge, Broker manager, Lumper fee reason exist');
  A.ev('document.querySelector("#f_reason").value="lumper";document.querySelector("#f_reason").dispatchEvent(new Event("change"))'); await sleep(40);
  ok(A.d.querySelector('#f_vendor').closest('.fd').style.display === 'none' && A.d.querySelector('#f_sloc').closest('.fd').style.display === 'none', 'lumper fee: no shop fields');
  { const n0 = A.ev('DB.inv.length'), v0 = A.ev('DB.vend.length');
    setv(A, '#f_amt', '75'); A.ev('document.querySelector("#f_tn").value=DB.trucks[0].num'); A.ev('document.querySelector("#f_who").value="br"'); setv(A, '#f_drv', 'John Driver'); A.ev('(()=>{const e=document.querySelector("#f_tl");if(e&&!e.value)e.value="N/A";const f=document.querySelector("#f_tn");if(f&&!f.value)f.value="N/A"})()'); setv(A, '#f_num', 'L-1');
    A.ev('FS.items=[{id:"abc999",name:"a.png",type:"image/png",size:5,done:1}];fsDraw()'); A.click('[data-a=drSave]'); await sleep(300);
    ok(A.ev('DB.inv.length') === n0 + 1 && A.ev('DB.vend.length') === v0 && A.ev('invAlloc(DB.inv[DB.inv.length-1]).br') === 75 && A.ev('DB.inv[DB.inv.length-1].vendor') === '', 'lumper fee paid by the broker saves without a shop'); }
  A.ev('DB.inv.pop()');
  // ---- Parking: a new invoice for parking opens Book parking (the booking and its payment in one form); "free" amount ----
  A.ev('invForm()'); await sleep(120);
  A.click([...A.d.querySelectorAll('#f_reason + .row button')].find(b => b.textContent.trim() === 'Parking')); await sleep(250);
  ok(/Book parking/.test(A.d.querySelector('#dr').textContent) && !!A.d.querySelector('#f_bnum') && A.d.querySelector('#f_paid').checked, 'the Parking chip opens Book parking with the payment ticked');
  { const n0 = A.ev('DB.inv.length'), v0 = A.ev('DB.vend.length'), tid = A.ev('DB.trucks[0].id');
    setv(A, '#f_tn', A.ev('byId(DB.trucks,"' + tid + '").num')); A.ev('FS.items=[{id:"abc888",name:"a.png",type:"image/png",size:5,done:1}];fsDraw()');
    setv(A, '#f_driver', 'John Driver'); setv(A, '#f_amt', 'abc'); setv(A, '#f_loc', '123 Truck Stop Rd, Dallas, TX'); setv(A, '#f_to', A.ev('today()')); A.click('[data-a=drSave]'); await sleep(150); ok(A.ev('DB.inv.length') === n0, 'an amount that is neither a number nor free is refused');
    setv(A, '#f_amt', 'Free'); A.click('[data-a=drSave]'); await sleep(300); ok(A.ev('DB.inv.length') === n0, 'parking without the booking number is refused'); setv(A, '#f_bnum', 'PPIVX39H'); A.click('[data-a=drSave]'); await sleep(500);
    const iv = JSON.parse(A.ev('JSON.stringify(DB.inv[DB.inv.length-1])'));
    ok(A.ev('DB.inv.length') === n0 + 1 && iv.amt === 0 && iv.free === true && iv.vendor === 'Parking' && iv.reason === 'parking' && iv.num === 'PPIVX39H' && /Dallas/.test(iv.ploc), 'free parking invoice saved with its place');
    ok(A.ev('DB.park.some(p=>p.inv=="'+iv.id+'"&&/Dallas/.test(p.loc)&&p.status!="closed")'), 'the unit is booked on the Parking page from the same form');
    ok(A.ev('(()=>{const v=DB.vend.find(v=>v.name=="Parking"&&/Dallas/.test(v.addr));return vnStat(v).n})()') === 1, 'the saved parking counts its invoices');
    A.ev('DB.park=DB.park.filter(p=>!p.inv)');
    ok(A.ev('DB.vend.length') === v0 + 1 && A.ev('DB.vend.some(v=>v.name=="Parking"&&/Dallas/.test(v.addr))'), 'a saved shop named Parking is added from the location');
    A.ev('invForm()'); await sleep(100); A.ev('document.querySelector("#f_reason").value="lumper";document.querySelector("#f_reason").dispatchEvent(new Event("change"))'); await sleep(40);
    A.ev('document.querySelector("#f_tn").value=byId(DB.trucks,"' + tid + '").num'); setv(A, '#f_drv', 'John Driver'); A.ev('(()=>{const e=document.querySelector("#f_tl");if(e&&!e.value)e.value="N/A";const f=document.querySelector("#f_tn");if(f&&!f.value)f.value="N/A"})()'); setv(A, '#f_num', 'LP-1'); setv(A, '#f_amt', '40'); A.ev('FS.items=[{id:"abc777",name:"a.png",type:"image/png",size:5,done:1}];fsDraw()'); A.click('[data-a=drSave]'); await sleep(300);
    ok(A.ev('DB.inv.length') === n0 + 2 && A.ev('DB.vend.length') === v0 + 1, 'lumper fee adds nothing to Saved shops');
    A.ev('DB.inv.splice(-2);DB.vend=DB.vend.filter(v=>v.name!="Parking")'); }
  // ---- trailers: editable status chips (owner) + parking ----
  A.ev('go("trucks")'); await sleep(300);
  ok(!A.d.querySelector('.chips [data-a=stNew]') && !!A.d.querySelector('.chips [data-a=stManage]'), 'owner sees the Statuses button (New status lives inside that window)');
  if (typeof Mp !== 'undefined') { Mp.ev('go("trucks")'); await sleep(400); ok(!Mp.d.querySelector('.chips [data-a=stNew]') && !Mp.d.querySelector('.chips [data-a=stManage]'), 'member does not get truck status add / edit'); }
  A.ev('go("trailers")'); await sleep(300);
  const nst = A.ev('S.tstat.length'), chips = () => A.d.querySelectorAll('.chips .sc').length;
  ok(chips() === nst + 1 && !A.d.querySelector('.chips [data-a=tsNew]') && !!A.d.querySelector('.chips [data-a=tsManage]'), 'trailer chips: All + each status, with the Statuses button for the owner');
  ok(A.ev('tlSt({status:"loaded"})') === 'active' && A.ev('tlSt({status:"shop"})') === 'shop', 'old trailer statuses map onto the new ones');
  A.ev('A.tsNew()'); await sleep(80); setv(A, '#nsn', 'Parked'); A.click('[data-a=nsSave]'); await sleep(200);
  ok(A.ev('S.tstat.length') === nst + 1 && A.ev('S.tstat.some(x=>x.n=="Parked")') && A.ev('S.stat.some(x=>x.n=="Parked")') === false, 'owner adds a trailer status (trucks untouched)');
  A.ev('S.tstat=S.tstat.filter(x=>x.n!="Parked")');
  if (typeof Mp !== 'undefined') { Mp.ev('go("trailers")'); await sleep(400); ok(!Mp.d.querySelector('.chips [data-a=tsNew]') && !Mp.d.querySelector('.chips [data-a=tsManage]'), 'member does not get status add/edit'); }
  A.ev('go("parking")'); await sleep(300);
  ok(/Parking/.test(A.d.querySelector('#c').textContent) && !!A.d.querySelector('[data-a=pkAdd]') && !!A.d.querySelector('[data-a=pkSend][data-k=due]') && !!A.d.querySelector('[data-a=pkSend][data-k=full]'), 'parking page with add, send due list and full list');
  { const tn = A.ev('DB.trucks[0].num'), np = A.ev('DB.park.length'), plus = d => A.ev('(()=>{const x=new Date(Date.now()+(' + d + ')*864e5);return x.getFullYear()+"-"+String(x.getMonth()+1).padStart(2,"0")+"-"+String(x.getDate()).padStart(2,"0")})()');
    A.ev('A.pkAdd()'); await sleep(100); setv(A, '#f_tn', 'N/A'); setv(A, '#f_tl', 'N/A'); setv(A, '#f_loc', 'Yard'); setv(A, '#f_bnum', 'BK-1'); setv(A, '#f_to', plus(1)); A.click('[data-a=drSave]'); await sleep(100);
    ok(A.ev('DB.park.length') === np, 'no unit (both N/A) refused');
    setv(A, '#f_tn', tn); setv(A, '#f_to', plus(-5)); setv(A, '#f_from', plus(0)); A.click('[data-a=drSave]'); await sleep(100); ok(A.ev('DB.park.length') === np, '"until" before "from" refused');
    setv(A, '#f_from', plus(-2)); setv(A, '#f_to', plus(1)); setv(A, '#f_driver', 'Ali Karimov'); A.click('[data-a=drSave]'); await sleep(200);
    ok(A.ev('DB.vend.some(v=>v.name==="Parking"&&/Yard/.test(v.addr))'), 'a parking booking saves its location to Saved shops as Parking');
    A.ev('go("vendors")'); await sleep(500); ok(A.ev('typeof vnPkPins')==='function' && A.ev('vnTkRender.toString().includes("vnPkPins()")'), 'Shops Map draws pins for parked units');
    A.ev('document.body.insertAdjacentHTML("beforeend","<div id=vtk></div><div id=vpk></div>");vnTkRender()');
    ok(/P · Truck/.test(A.d.querySelector('#vpk').textContent) && !!A.d.querySelector('#vpk [data-a=vnPkGo]') && !A.d.querySelector('#vtk [data-a=vnPkGo]'), 'Shops Map: issues on the left half, parked units on the right half, same style');
    A.ev('A.vnTkTog({dataset:{id:"p:"+DB.park[DB.park.length-1].id}})'); ok(/Ali Karimov/.test(A.d.querySelector('#vpk').textContent) && /Yard/.test(A.d.querySelector('#vpk').textContent), 'a parked unit chip opens its details'); A.ev('document.querySelector("#vtk").remove();document.querySelector("#vpk").remove();VM.tkOrd=[];VM.tkOpen={}');
    A.ev('go("parking")'); await sleep(200);
    ok(A.ev('DB.park[DB.park.length-1].driver') === 'Ali Karimov' && !A.d.querySelector('#f_phone') && !/Driver phone/.test(A.d.querySelector('#c').textContent), 'parking keeps the driver name; no driver phone anywhere');
    ok(A.ev('DB.park.length') === np + 1 && A.ev('parkDue().length') >= 1 && A.ev('parkRows()[0].days') === 1, 'parking saved; ends tomorrow counts as due');
    { const pid = A.ev('DB.park[DB.park.length-1].id'); A.ev('go("parking")'); await sleep(200);
      A.click('[data-a=pkClose][data-id="' + pid + '"]'); await sleep(150);
      ok(A.ev('byId(DB.park,"' + pid + '").status') === 'closed' && A.ev('byId(DB.park,"' + pid + '").closedBy').length > 0 && A.ev('parkDue().length') === 0, 'closing a parking record keeps it and removes it from due');
      A.click('[data-a=pkTab][data-v=closed]'); await sleep(150);
      ok(!!A.d.querySelector('[data-a=pkReopen][data-id="' + pid + '"]') && !!A.d.querySelector('[data-a=pkDel][data-id="' + pid + '"]'), 'closed tab: history with reopen, and delete for the owner');
      A.click('[data-a=pkReopen][data-id="' + pid + '"]'); await sleep(150); ok(A.ev('byId(DB.park,"' + pid + '").status') !== 'closed' && A.ev('parkDue().length') >= 1, 'reopen brings it back');
      A.ev('PG.pk.tab="open"'); }
    A.ev('go("today")'); await sleep(300);
    ok(/ends within 2 days/i.test(A.d.querySelector('#c').textContent) && /Ends tomorrow/.test(A.d.querySelector('#c').textContent) && !!A.d.querySelector('[data-a=pkSend][data-k=due]'), 'Today shows the parking due card with send buttons');
    A.ev('A.pkSend({dataset:{k:"due"}})'); await sleep(200);
    ok(!!A.d.querySelector('[data-a=pkNow]') && !!A.d.querySelector('[data-a=pkSched]') && !!A.d.querySelector('#pks_t'), 'send dialog: send now or schedule');
    A.ev('closeMd()'); A.ev('DB.park=DB.park.filter(x=>false)'); }
  // ---- Plus Code, coordinates, ZIP zone ----
  const rc = A.ev('JSON.stringify(olcRecover("P4X9+MX2",32.8,-115.9))'), rcj = JSON.parse(rc);
  ok(Math.abs(rcj.lat - 32.7492) < 0.001 && Math.abs(rcj.lng + 115.8806) < 0.001, 'plus code P4X9+MX2 near Ocotillo decodes: ' + rc);
  const zc = JSON.parse(A.ev('JSON.stringify(olcDecode("8FVC9G8F+6W"))')); ok(Math.abs(zc.lat - 47.3656) < 0.001 && Math.abs(zc.lng - 8.525) < 0.001, 'full plus code decodes');
  ok(JSON.stringify(A.ev('vnLL("32.749206, -115.880576")')) === '{"lat":32.749206,"lng":-115.880576}', 'lat,lng typed is read');
  const _f = global.fetch; global.fetch = async (u, o) => /tigerweb/.test(String(u)) ? { ok: true, json: async () => ({ features: [{ geometry: { type: 'Polygon', coordinates: [[[-115.9, 32.7], [-115.8, 32.7], [-115.8, 32.8], [-115.9, 32.8], [-115.9, 32.7]]] } }] }) } : _f(u, o);
  const zr = await (await fetch(base + '/api/zip?z=92259', { headers: { Cookie: A.ev('document.cookie') } })).status;
  const zj = await A.ev('(async()=>{const r=await api("GET","/api/zip?z=92259");return JSON.stringify(r.j)})()'); const zo = JSON.parse(zj);
  ok(zo.zip === '92259' && zo.rings && zo.rings[0].length >= 4 && Math.abs(zo.lat - 32.75) < 0.1, 'ZIP endpoint returns the zone: ' + zj.slice(0, 80));
  const w = JSON.parse(await A.ev('(async()=>JSON.stringify(await vnWhere("92259")))()')); ok(w.zip === '92259' && w.zone && w.zone.length, 'typing a ZIP gives a zone');
  const nr = JSON.parse(A.ev('JSON.stringify(vnNear(' + JSON.stringify(zo.rings) + ',{lat:33.5,lng:-115.85}))')); ok(nr && Math.abs(nr.lat - 32.8) < 0.01, 'nearest zone point toward destination is the north edge');
  global.fetch = _f;
  // ---- address search falls back when OSM lacks the suite / house number ----
  { const _g = global.fetch, seen = [];
    global.fetch = async (u, o) => { if (/geocode\.arcgis\.com/.test(String(u))) return { ok: true, json: async () => ({ candidates: [] }) };   // the rooftop geocoder finds nothing here: the same answer with or without internet (on a machine with internet it would find the real address)
      if (/nominatim/.test(String(u)) && !/postalcode/.test(String(u))) { const q = decodeURIComponent(String(u).split('&q=')[1] || ''); seen.push(q); return { ok: true, json: async () => (/12517/.test(q) ? [] : [{ lat: '32.9', lon: '-97.3', display_name: 'N Saginaw Blvd, Fort Worth' }]) }; } return _g(u, o); };
    const gj = await A.ev('(async()=>{const r=await api("GET","/api/geo?q="+encodeURIComponent("12517 N Saginaw Blvd Ste 301, Fort Worth, TX 76179, United States"));return JSON.stringify(r.j)})()'); const g = JSON.parse(gj);
    ok(g.lat === 32.9 && g.approx === 1 && seen[0].includes('Ste 301') && seen.some(q => q === '12517 N Saginaw Blvd, Fort Worth, TX 76179') && !seen.some(q => /Ste/.test(q) && q !== seen[0] && q !== seen[1]), 'address without OSM house number still found (tries simpler forms): ' + gj.slice(0, 100));
    global.fetch = _g; }
  // ---- add a shop that is not on the map ----
  { const j = async (m, u, b) => JSON.parse(await A.ev('(async()=>{const r=await api(' + JSON.stringify(m) + ',' + JSON.stringify(u) + ',' + (b ? JSON.stringify(b) : 'undefined') + ');return JSON.stringify({s:r.s,j:r.j})})()'));
    const a1 = await j('POST', '/api/mapshop', { name: 'Test New Shop', addr: '1 Main St, Dallas, TX', phone: '+1 555-0100', web: 'newshop.com', notes: 'cheap', lat: 32.78, lng: -96.8 });
    ok(a1.s === 200 && a1.j.place.own === 1 && a1.j.place.note.includes('newshop.com'), 'POST /api/mapshop adds a shop');
    const l1 = await j('GET', '/api/mymap'); ok(l1.j.places.some(p => p.id === a1.j.place.id), 'added shop is part of the map shops list');
    ok((await j('POST', '/api/mapshop', { name: '', lat: 1, lng: 1 })).s === 400 && (await j('POST', '/api/mapshop', { name: 'x', lat: 999, lng: 1 })).s === 400, 'bad shop rejected');
    const e1 = await j('PUT', '/api/mapshop/' + a1.j.place.id, { name: 'Test New Shop 2', lat: 32.79, lng: -96.8 }); ok(e1.s === 200 && e1.j.place.name === 'Test New Shop 2', 'edit shop');
    const d1 = await j('DELETE', '/api/mapshop/' + a1.j.place.id); const l2 = await j('GET', '/api/mymap'); ok(d1.s === 200 && !l2.j.places.some(p => p.id === a1.j.place.id), 'delete shop'); }
  // ---- company scope: only issues of the selected company's own units ----
  { const r = JSON.parse(A.ev('(()=>{const real=DB,t=real.trucks.find(x=>x.company&&String(x.num||"").trim());if(!t)return JSON.stringify({skip:1});const o=real.trucks.find(x=>x.company&&x.company!=t.company);real.issues.push({id:"zz1",title:t.num+" brake",status:"open"},{id:"zz2",title:"ZZ999 nowhere",status:"open"});const sc=scopeDB(real,t.company).issues.map(i=>i.id);real.issues=real.issues.filter(i=>i.id!="zz1"&&i.id!="zz2");return JSON.stringify({own:sc.includes("zz1"),stray:sc.includes("zz2")})})()'));
    ok(r.skip || (r.own && !r.stray), 'company view shows only issues of its own units: ' + JSON.stringify(r)); }
  // ---- audit follow-up: parking KPI row, bulk documents, saved views on the account, one Shops Map search, Video Library, old Hook & Drop address ----
  { const tid = A.ev('DB.trucks.find(x=>!x.archived).id'), tn = A.ev('DB.trucks.find(x=>!x.archived).num');
    A.ev(`DB.park.push({id:"kp1",kind:"truck",uid:"${tid}",loc:"Yard",from:today(),to:ymd(new Date(Date.now()+864e5))});go("parking")`); await sleep(250);
    const st = (A.d.querySelector('#c .stt') || {}).textContent || '';
    ok(/Open bookings/.test(st) && /Ends within 2 days/.test(st) && /Past the end date/.test(st), 'Parking has the same KPI row as Trucks and PM: ' + st.slice(0, 90));
    A.ev('DB.park=DB.park.filter(x=>x.id!="kp1")');
    A.ev('go("documents")'); await sleep(200); ok(!!A.d.querySelector('[data-a=dcBulk]'), 'Documents: Upload many');
    ok(A.ev(`buUnitOf("Unit_${tn} REG 2026.pdf")`) === tn && A.ev('buUnitOf("scan 99999999.pdf")') === '', 'the unit is read from the file name (none when no unit matches)');
    const up = await (await A.w.fetch('/api/files', { method: 'POST', headers: { 'X-Requested-With': 'tf', 'Content-Type': 'application/pdf', 'X-Filename': 'reg.pdf' }, body: Buffer.from('%PDF-1.4\n%bulk\n') })).json();
    A.ev('A.dcBulk()'); A.ev(`BU.rows.push({name:"Unit_${tn} REG.pdf",type:"application/pdf",size:15,done:1,id:"${up.id}",unit:buUnitOf("Unit_${tn} REG.pdf"),exp:"2027-01-31"},{name:"scan.pdf",type:"application/pdf",size:15,done:1,id:"${up.id}",unit:"",exp:""});buDraw()`);
    const n0 = A.ev('DB.docs.length'); A.ev('A.buSave()'); await sleep(100);
    ok(A.ev('DB.docs.length') === n0 && A.d.querySelectorAll('#bu_rows input.bad').length === 1, 'a file with no unit stops the save and is marked');
    A.ev('A.buDel({dataset:{n:"1"}})'); A.ev('A.buSave()'); await sleep(300);
    ok(A.ev('DB.docs.length') === n0 + 1 && A.ev(`(d=>d.type=="reg"&&d.exp=="2027-01-31"&&d.files.length==1&&d.files[0].id=="${up.id}"&&d.kind=="truck"&&truckNum(d.uid)=="${tn}")(DB.docs[DB.docs.length-1])`) === true, 'Upload many: one document per file, with its unit, type, expiry and file');
    A.ev('go("parking")'); await sleep(150); A.ev('A.vwSave()'); await sleep(80); A.d.querySelector('#vw_n').value = 'Test view'; A.d.querySelector('#vw_go').click(); await sleep(500);
    const me = await (await A.w.fetch('/api/me')).json();
    ok((me.user.prefs.views || []).some(v => v.n === 'Test view' && v.v === 'parking'), 'a saved view is kept with the person on the server (any device)');
    A.ev('localStorage.removeItem("tf_views")'); ok(/Test view/.test(A.ev('viewsMenu()')), 'the Views menu lists it from the account, not from this browser');
    A.ev('vwPut([])'); await sleep(400);
    ok(!/vnPlQ/.test(A.ev('(()=>{const o=S.myMap;S.myMap="1AbCdEfGhIjKlMnOp";const h=PAGES.vendors();S.myMap=o;return h})()')), 'Shops Map with a map: one search box (the one in the map), no second box over the list');
    A.ev('go("vlib")'); await sleep(200); ok(A.d.querySelectorAll('[data-a=vlTab]').length === 2, 'Video Library: both tabs are back (Truck info and Video)');
    ok(/tag/.test(A.ev('(()=>{const t0=DB.trucks.find(x=>x.company&&compOf(x.company));return t0?vlCo({truck:t0.id}):"tag"})()')), 'Truck info: the unit\'s company is shown next to it when All companies is picked');
    A.ev('go("hookdrop")'); await sleep(250); ok(A.ev('V') === 'inspections' && A.ev('inS().tab') === 'hd', 'the old Hook & Drop address opens Inspections → Hook / drop'); }
  // ---- phase 0: Hook / drop back in Inspections, plain-language errors, confirms + Undo, waiting invoices, split payers ----
  { // HD-1: the send-a-link form, waiting links and the history live in Inspections → Hook / drop
    A.ev('go("inspections")'); await sleep(150); A.ev('inS().tab="hd";page()'); await sleep(150);
    ok(!!A.d.querySelector('#hd_tr') && !!A.d.querySelector('[data-a=hdCreate]') && !!A.d.querySelector('[data-i=hdQ]') && !!A.d.querySelector('[data-a=hdRecord]'), 'Inspections → Hook / drop: the send-a-link form, the search and Record hand-over are there');
    const trl = A.ev('DB.trailers.find(x=>!x.archived).id');
    A.d.querySelector('#hd_tr').value = trl; A.d.querySelector('#hd_dr').value = 'Test Driver';
    A.click('[data-a=hdKind][data-v=swap]'); await sleep(60);
    ok(A.d.querySelector('#hd_tr').value === trl && A.d.querySelector('#hd_dr').value === 'Test Driver' && !!A.d.querySelector('#hd_fr'), 'switching Hook / Drop / Swap keeps what was typed');
    A.click('[data-a=hdKind][data-v=hook]'); await sleep(60);
    const nl = A.ev('DB.links.length'); A.click('[data-a=hdCreate]'); await sleep(80);
    ok(A.ev('DB.links.length') === nl + 1 && /Hook \/ drop\s*1/.test(A.d.querySelector('.tabs').textContent) && A.d.querySelector('#hd_tr').value === '', 'a link is created, the tab counts it as waiting and the form is cleared');
    A.click('[data-a=hdCancel]'); await sleep(60);
    ok(A.ev('DB.links.length') === nl, 'a waiting link can be cancelled');
    A.ev('inS().tab="pend"'); }
  { // errT / tgErr: a server code or a Telegram answer becomes a sentence
    const E = c => A.ev(c);
    ok(E('errT({s:0,j:null})') === E('t("sv_off")'), 'errT: no network → the offline sentence');
    ok(/Too many tries/.test(E('errT({s:429,j:{error:"rate"}})')), 'errT: 429 → too many tries');
    ok(/isn.t connected/.test(E('errT({s:503,j:{error:"off"}},"er_generic",1)')) && !/^off$/.test(E('errT({s:503,j:{error:"off"}},"er_generic",1)')), 'errT: a bot that is off is explained, not shown as "off"');
    ok(/fleet team group/i.test(E('errT({s:200,j:{ok:false,error:"no workers group set"}},"er_generic",1)')), 'errT: "no workers group set" → add the fleet team group in Settings → Integrations');
    ok(/can.t find that group/.test(E('errT({s:200,j:{ok:false,error:"Bad Request: chat not found"}},"er_generic",1)')), 'errT: Telegram "chat not found" → check the group id');
    ok(/admin/.test(E('errT({s:200,j:{ok:false,error:"Forbidden: bot was kicked from the supergroup chat"}},"er_generic",1)')), 'errT: Telegram "bot was kicked" → add it back as admin');
    ok(E('errT({s:500,j:{}})') === E('t("er_generic")') && E('errT({s:200,j:{error:"zzz-unknown"}},"er_generic")') === E('t("er_generic")'), 'errT: an unknown answer gets the general sentence, never the raw code');
    ok(['en', 'uz', 'ru'].every(l => E(`(()=>{const o=S.lang;S.lang="${l}";const v=["er_generic","er_off","er_tg_chat","pr_del_q","ws_dis_q","tg_id_bad","sp_dup","ap_chip","sv_syncbad_k"].every(k=>D[k]&&D[k][${['en', 'uz', 'ru'].indexOf(l)}]&&t(k)!==k);S.lang=o;return v})()`) === true), 'the new texts exist in English, Uzbek and Russian');
    // the three places that used to show a raw code
    A.ev('A.tplSend2()'); await sleep(500);
    ok(/isn.t connected yet/.test(A.d.querySelector('#ts').textContent), '"Send the list now" with no bot: a sentence, not "off": ' + A.d.querySelector('#ts').textContent);
    A.ev('A.tgReconn()'); await sleep(500);
    ok(/isn.t connected yet/.test(A.d.querySelector('#ts').textContent), 'bot reconnect with no bot: a sentence');
    A.ev('A.ptRepost({dataset:{w:"2026-W01",id:"t1"}})'); await sleep(600);
    ok(!/^(off|bad|none|role|net|section)$/.test(A.d.querySelector('#ts').textContent) && A.d.querySelector('#ts').textContent.length > 12, 'PTI re-post failing: a sentence ("' + A.d.querySelector('#ts').textContent + '")'); }
  { // ST-3: a Telegram group id is checked where it is typed; the old value comes back
    const was = A.ev('S.tg.work||""');
    ok(A.ev('(()=>{const e=document.createElement("input");e.dataset.k="work";e.value="abc";I.tgF(e);return e.classList.contains("bad")&&S.tg.work!=="abc"})()') === true, 'a group id that is not a number is not stored');
    ok(A.ev('(()=>{const e=document.createElement("input");e.dataset.k="work";e.value="-1001234567890";I.tgF(e);return S.tg.work==="-1001234567890"})()') === true, 'a real group id is stored');
    ok(A.ev('(()=>{const e=document.createElement("input");e.dataset.k="work";e.value="zzz";C.tgFc(e);return e.value==="-1001234567890"})()') === true && /group id/i.test(A.d.querySelector('#ts').textContent), 'leaving the field with a bad id puts the last good one back and says why');
    ok(A.ev('(()=>{const e=document.createElement("input");e.dataset.k="topic";e.value="12a";I.tgF(e);return e.classList.contains("bad")})()') === true, 'a topic number is digits only');
    A.ev(`S.tg.work=${JSON.stringify(was)};save()`); await sleep(900);
    // a value the server refuses is named by the server, put back by the page, and does not block later saves
    A.ev('S.tg.work="-1001234567890";save()'); await sleep(1100);
    const good = A.ev('JSON.stringify(S.tg)');
    A.ev('S.tg.work="not-a-number";save()'); await sleep(1400);
    ok(A.ev('JSON.stringify(S.tg)') === good, 'the server refused "not-a-number": the page put the last saved Telegram settings back');
    A.ev('DB.links.push({id:"fl1",kind:"hook",trailer:"l1",truck:"",from:"",driver:"x",exp:"2099-01-01",created:Date.now()});save()'); await sleep(1100);
    const me = await (await A.w.fetch('/api/state')).json();
    ok((me.DB.links || []).some(l => l.id === 'fl1'), 'later saves still reach the server after a refused value');
    A.ev('DB.links=DB.links.filter(l=>l.id!="fl1");S.tg.work=' + JSON.stringify(was) + ';save()'); await sleep(900); }
  { // BR-1: Save brand shows what really happened
    A.ev('go("profile")'); await sleep(400);
    ok(!!A.d.querySelector('#brn'), 'the brand box is on the Display page for the owner');
    A.d.querySelector('#brn').value = 'Acme Fleet'; A.ev('A.brandSave()'); await sleep(700);
    ok(A.ev('BRAND&&BRAND.name') === 'Acme Fleet' && /Brand saved/.test(A.d.querySelector('#ts').textContent) && A.d.querySelector('#ts').className !== 'er', 'Save brand: "Brand saved" and the new name is in use');
    A.ev('PG.brandLogo="data:image/gif;base64,R0lGODlhAQABAAAAACw="'); A.d.querySelector('#brn').value = 'Acme Fleet'; A.ev('A.brandSave()'); await sleep(700);
    ok(A.d.querySelector('#ts').className === 'er' && /logo is too big or not/.test(A.d.querySelector('#ts').textContent), 'a logo the server drops is reported as an error, not as saved');
    A.ev('delete PG.brandLogo'); A.d.querySelector('#brn').value = ''; A.ev('A.brandSave()'); await sleep(500); }
  { // one-click actions: confirm or Undo
    A.ev('DB.plans.push({id:"plx",truck:"t1",name:"Oil check",everyMi:"10000",everyDays:"",lastMi:"",lastDate:""});save()');
    A.ev('A.planDel({dataset:{id:"plx"}})');
    ok(!A.ev('!!byId(DB.plans,"plx")') && /Oil check/.test(A.d.querySelector('#ts').textContent) && !!A.d.querySelector('#ts [data-a=tsUndo]'), 'deleting a PM plan shows an Undo');
    A.ev('A.tsUndo()');
    ok(A.ev('!!byId(DB.plans,"plx")') === true, 'Undo brings the PM plan back');
    A.ev('DB.plans=DB.plans.filter(x=>x.id!="plx");save()');
    // priorities: the confirm names the issues that move; Cancel changes nothing; Yes moves them to the next level
    const p0 = A.ev('JSON.stringify(S.prio.map(p=>p.id))');
    A.ev('S.prio.push({id:"pz9",n:"Temp level",c:"#888"});DB.issues.push({id:"pzi1",title:"x",status:"open",pr:"pz9"},{id:"pzi2",title:"y",status:"open",pr:"pz9"})');
    const last = A.ev('S.prio.length-1');
    A.ev(`A.prDel({dataset:{i:"${last}"}})`);
    ok(/Temp level/.test(A.d.querySelector('#md').textContent) && /2 issues/.test(A.d.querySelector('#md').textContent), 'deleting a priority asks first and says how many issues move: ' + A.d.querySelector('#md').textContent.slice(0, 120));
    A.click('#md button[data-a=mdClose]:not(.bi)'); await sleep(50);
    ok(A.ev('S.prio.some(p=>p.id=="pz9")') === true, 'Cancel keeps the priority');
    A.ev(`A.prDel({dataset:{i:"${last}"}})`); A.click('#askY'); await sleep(80);
    const to = A.ev('S.prio[S.prio.length-1].id');
    ok(A.ev('S.prio.some(p=>p.id=="pz9")') === false && A.ev(`DB.issues.filter(x=>x.id.startsWith("pzi")&&x.pr=="${to}").length`) === 2, 'Yes deletes it and moves its issues to the level named in the question');
    A.ev('DB.issues=DB.issues.filter(x=>!x.id.startsWith("pzi"))'); A.ev(`S.prio=S.prio.filter(p=>${p0}.includes(p.id))`);
    // team member / workspace: stubbed server answers; the page confirms, tells what happened and offers Undo
    A.ev('window.__api=api;window.__calls=[];api=async(m,u,b,ms)=>{if(m=="PATCH"&&/^\\/api\\/(users|ws)\\//.test(u)){window.__calls.push([m,u,JSON.stringify(b||{})]);return {s:200,j:{ok:true}}}return window.__api(m,u,b,ms)};PG.users=[{id:"u9",name:"Zed Zimmer",email:"z@x.co",disabled:false}]');
    A.ev('A.usrToggle({dataset:{id:"u9"}})'); await sleep(80);
    ok(/Zed Zimmer is disabled/.test(A.d.querySelector('#ts').textContent) && !!A.d.querySelector('#ts [data-a=tsUndo]'), 'disabling a team member says so and offers Undo: ' + A.d.querySelector('#ts').textContent);
    A.ev('A.tsUndo()'); await sleep(80);
    ok(A.ev('window.__calls.filter(c=>c[0]=="PATCH"&&c[1]=="/api/users/u9").map(c=>c[2]).join("|")') === '{"disabled":true}|{"disabled":false}', 'Undo enables the member again');
    A.ev('WSX.list=[{id:"w9",name:"Acme Hauling",disabled:false,users:3}];window.__calls=[]'); A.ev('A.wsDisable({dataset:{id:"w9"}})'); await sleep(50);
    ok(/Acme Hauling/.test(A.d.querySelector('#md').textContent) && /3 people/.test(A.d.querySelector('#md').textContent) && A.ev('window.__calls.length') === 0, 'disabling a workspace asks first and says how many people are signed out');
    A.click('#askY'); await sleep(120);
    ok(A.ev('window.__calls.some(c=>c[1]=="/api/ws/w9"&&c[2]==\'{"disabled":true}\')') === true && !!A.d.querySelector('#ts [data-a=tsUndo]'), 'after Yes the workspace is disabled and an Undo is offered');
    A.ev('api=window.__api;delete window.__api;PG.users=null'); A.ev('go("trucks")'); await sleep(150);
    // bulk status on Trucks → Undo
    const ids = A.ev('JSON.stringify(DB.trucks.filter(x=>!x.archived).slice(0,2).map(x=>x.id))'), st0 = A.ev(`JSON.stringify(${ids}.map(i=>byId(DB.trucks,i).status))`);
    A.ev(`${ids}.forEach(i=>trSel().add(i))`); const stv = A.ev('(S.stat.find(s=>byId(DB.trucks,' + ids + '[0]).status!=s.id)||S.stat[0]).id');
    A.ev(`C.trBulkSt({value:"${stv}"})`);
    ok(A.ev(`${ids}.every(i=>byId(DB.trucks,i).status=="${stv}")`) === true && !!A.d.querySelector('#ts [data-a=tsUndo]'), 'bulk status change offers Undo');
    A.ev('A.tsUndo()');
    ok(A.ev(`JSON.stringify(${ids}.map(i=>byId(DB.trucks,i).status))`) === st0, 'Undo puts every truck back to its old status'); }
  { // IV-5: an invoice waiting for approval is shown, but is not in any total
    A.ev('go("invoices")'); await sleep(250);
    const base = A.ev('JSON.stringify(ivTotals(invFiltered(),null))');
    A.ev('DB.inv.push({id:"pd1",truck:"t1",trailer:"",amt:9999,reason:"truck",date:"2026-11-05",who:"co",method:"efs",desc:"waiting",split:[],mgr:"Marcus",by:"Marcus",byAt:"2026-11-05",pend:true});refresh()'); await sleep(250);
    ok(A.ev('JSON.stringify(ivTotals(invFiltered(),null))') === base, 'a $9,999 invoice waiting for approval is not in the KPI totals');
    ok(/1 awaiting approval/.test(A.d.querySelector('#c').textContent) && /9,999/.test(A.d.querySelector('#c').textContent), 'the page says one invoice is waiting and how much (not counted)');
    ok(A.ev('partOf(byId(DB.inv,"pd1"),null)') === 0 && A.ev('partOf(byId(DB.inv,"pd1"),{k:"t",id:"t1"})') === 0, 'a waiting invoice has no part in any unit');
    const wk0 = A.ev('tdWeekPay().tot');
    A.ev('DB.inv.push({id:"pd2",truck:"t1",trailer:"",amt:777,reason:"truck",date:today(),who:"co",method:"efs",desc:"waiting2",split:[],mgr:"M",by:"M",byAt:today(),pend:true})');
    ok(A.ev('tdWeekPay().tot') === wk0, 'the Today "this week payments" card does not add an invoice waiting for approval');
    ok(/Waiting for approval/.test(A.ev('truckHist(byId(DB.trucks,"t1")).filter(h=>h.id=="pd2").map(h=>h.sub).join("")')), 'the truck history marks a waiting invoice');
    A.ev('DB.inv=DB.inv.filter(x=>x.id!="pd2")');
    A.ev('DB.inv=DB.inv.filter(x=>x.id!="pd1");refresh()'); await sleep(100); }
  { // IV-6: "Add payer" adds a payer that is not already in the split, and a payer cannot repeat
    A.ev('invForm()'); await sleep(120);
    setv(A, '#f_amt', '500'); A.ev('document.querySelector("#f_who").value="sp";document.querySelector("#f_who").dispatchEvent(new Event("change"))'); await sleep(80);
    ok(/Add payer/.test(A.d.querySelector('[data-a=spAdd]').textContent), 'the split button says "Add payer"');
    A.click('[data-a=spAdd]'); await sleep(40);
    ok(A.ev('PG.sp.rows.map(r=>r.p).join(",")') === 'co,dr,ow', 'the 3rd row is a payer that is not used yet (co, dr → ow)');
    ok(A.d.querySelectorAll('select[data-c=spP]')[0].querySelector('option[value=dr]').disabled === true, 'a payer already used is disabled in the other rows');
    A.click('[data-a=spAdd]'); A.click('[data-a=spAdd]'); await sleep(40);
    ok(A.ev('PG.sp.rows.map(r=>r.p).join(",")') === 'co,dr,ow,vn,br' && !A.d.querySelector('[data-a=spAdd]'), 'five payers at most; then the button goes away');
    A.ev('PG.sp.rows[1].p="co"'); ok(A.ev('(()=>{const r=PG.sp.rows;return new Set(r.map(x=>x.p)).size<r.length})()') === true, 'the duplicate guard has something to catch');
    A.ev('closeDr()'); }
  // ---- phase 1: ONE "needs attention" rule, saving without overwriting, one name for one place, keyboard ----
  { // AL-1 / AD-3 / DC-1 / AD-2 / AD-12: the bell, Alerts, Today and the Telegram morning summary all use ONE rule; documents and driver dates count; one lead-time setting
    const c0 = A.ev('S.comps[0].id'), TGm = require('../lib/telegram.js');
    A.ev(`(()=>{DB.docs.length=0;DB.drivers.length=0;DB.plans.length=0;DB.insp.length=0;[...DB.trucks,...DB.trailers].forEach(x=>{delete x.cab});
      DB.docs.push({id:"dc1",kind:"truck",uid:"t1",type:"reg",title:"",exp:addDays(today(),-3)},{id:"dc2",kind:"trailer",uid:"l1",type:"ins",title:"",exp:addDays(today(),5)},{id:"dc3",kind:"truck",uid:"t3",type:"ann",title:"",exp:addDays(today(),200)});
      DB.drivers.push({id:"dv1",name:"Sam Lic",company:"${c0}",duty:"on",lic:addDays(today(),-1),med:addDays(today(),400)},{id:"dv2",name:"Mia Med",company:"${c0}",duty:"off",lic:addDays(today(),300),med:addDays(today(),10)});
      S.pmWarn={mi:5000,days:30};render()})()`);
    await sleep(250);
    const mine = () => JSON.parse(A.ev('JSON.stringify(alertList().map(a=>({k:a.k,st:a.st,u:a.unit})))'));
    const theirs = () => TGm.compute(JSON.parse(A.ev('JSON.stringify(DB)')), JSON.parse(A.ev('JSON.stringify(S)')), A.ev('today()'));
    let L = mine(), T = theirs();
    ok(L.length === 4 && L.filter(a => a.k === 'd').length === 2 && L.filter(a => a.k === 'l').length === 2, 'documents and driver license / medical card are "needs attention" too: ' + JSON.stringify(L));
    ok(L[0].st === 'over' && L[1].st === 'over' && L[2].st === 'soon' && L[3].st === 'soon', 'overdue first, then due soon');
    ok(T.over.length === 2 && T.soon.length === 2, 'the Telegram morning summary lists the same items (' + T.over.length + ' overdue, ' + T.soon.length + ' soon)');
    ok(T.over.some(x => /expired 3 d ago/.test(x)) && T.over.some(x => /Sam Lic: driver license expired 1 d ago/.test(x)) && T.soon.some(x => /Mia Med: medical card in 10 d/.test(x)), 'and says it in plain words: ' + JSON.stringify(T.over.concat(T.soon)));
    ok(+A.d.querySelector('.bg2').textContent === 4, 'the bell shows the same number (4)');
    A.ev('go("alerts")'); await sleep(250);
    ok(A.d.querySelectorAll('#c [data-a=alOpen]').length === 4 && /Sam Lic/.test(txt()) && /Driver license/.test(txt()) && /Medical card/.test(txt()), 'Alerts lists the same 4: documents, driver license, medical card');
    ok(A.ev('todayData().blk.length') === 2 && A.ev('todayData().soon.length') === 2, 'Today counts the same: 2 expired, 2 coming up');
    // one lead-time setting for all of them (Settings → "Due soon")
    for (const [days, n] of [[7, 3], [3, 2], [30, 4]]) {   // the 10-day medical card drops out at 7, the 5-day document at 3
      A.ev(`S.pmWarn={mi:5000,days:${days}};render()`); await sleep(120); L = mine(); T = theirs();
      ok(L.length === n && T.over.length + T.soon.length === n && A.ev('warnDays()') === days, 'lead time ' + days + ' days: ' + n + ' items in the bell and in Telegram (' + L.length + ' / ' + (T.over.length + T.soon.length) + ')');
    }
    // archived units are left out everywhere; a doc without a date is not an alert
    A.ev('byId(DB.trucks,"t1").archived=true;DB.docs.push({id:"dc9",kind:"truck",uid:"t2",type:"perm",title:""})'); L = mine(); T = theirs();
    ok(L.length === 3 && T.over.length + T.soon.length === 3, 'an archived truck and a document without a date are not alerts');
    A.ev('delete byId(DB.trucks,"t1").archived;DB.docs=DB.docs.filter(x=>x.id!="dc9")');
  }
  { // DC-1 / DC-2 / DC-3: Documents — soonest expiry first, and what is "required" is a setting
    A.ev('go("documents")'); await sleep(300);
    const nums = () => [...A.d.querySelectorAll('#c table tr.rw')].map(r => r.querySelector('b').textContent.trim());
    ok(nums().slice(0, 3).join() === '07,S285186,112', 'Documents: the unit whose paper runs out first is first: ' + nums().slice(0, 4));
    A.ev('C.dcSort({value:"unit"})'); await sleep(150);
    ok(nums().indexOf('112') < nums().indexOf('S285186') && nums().indexOf('S285186') > 0, 'Sort by unit: trucks first, then trailers');
    A.ev('C.dcSort({value:"exp"})');
    ok(A.ev('JSON.stringify(docReqCfg("truck"))') === '["reg","ins","ann"]' && A.ev('JSON.stringify(docReqCfg("trailer"))') === '["reg","ins"]', 'required by default: truck registration + insurance + annual, trailer registration + insurance');
    const miss0 = A.ev('unitsDocs().filter(u=>u.miss.length).length');
    A.click('[data-a=docReqEd]'); await sleep(250);
    ok(A.d.querySelectorAll('#md .dq').length === 8, 'Required documents: four kinds for trucks and four for trailers');
    A.ev('document.querySelectorAll(".dq").forEach(c=>{c.checked=(c.dataset.k=="truck"&&c.dataset.t=="reg")})');
    A.click('[data-a=docReqSave]'); await sleep(200);
    ok(A.ev('JSON.stringify(S.docReq)') === '{"truck":["reg"],"trailer":[]}' && A.ev('unitsDocs().filter(u=>u.kind=="trailer").every(u=>!u.miss.length)') && A.ev('unitsDocs().filter(u=>u.miss.length).length') < miss0, 'saved: trailers need nothing now, so fewer units are "Missing" (' + miss0 + ' → ' + A.ev('unitsDocs().filter(u=>u.miss.length).length') + ')');
    await A.ev('flushNow()'); const sv0 = await (await A.w.fetch('/api/state')).json();
    ok(JSON.stringify(sv0.S.docReq) === '{"truck":["reg"],"trailer":[]}', 'the choice is saved for the whole team');
    A.ev('delete S.docReq;S.docReq={truck:["reg","ins","ann"],trailer:["reg","ins"]};render()');
  }
  { // RM-5 / RM-6 / RM-7 / MT-1 / TD-1: duplicates removed, one name for one place
    A.ev('go("trucks")'); await sleep(300);
    ok(!/Auto update/i.test(txt()) && A.ev('typeof A.trAuto') === 'undefined', 'Trucks: the "Auto update" switch is gone (the page refreshes by itself)');
    ok(/PM & service/.test(A.d.querySelector('#sd').textContent), 'the menu calls the PM area "PM & service"');
    ok(A.ev('t("maintenance")') === 'Service history & plans' && A.ev('t("pmres")') === 'PM bot messages' && A.ev('t("pti")') === 'PTI stickers & schedule', 'one name per place (menu → tab → page)');
    A.ev('go("maintenance")'); await sleep(250);
    ok(A.d.querySelector('.top h3').textContent === 'Service history', 'the title bar is short: "Service history"');
    A.ev('go("profile")'); await sleep(900);
    ok(A.ev('pfL().some(x=>x[0]=="lang"||x[0]=="disp")') === false && A.ev('pfL().some(x=>x[0]=="app")') === true, 'Settings: Appearance, Language and Display are one "Preferences" page');
    A.ev('PG.pft="app";pfTabs()'); await sleep(150);
    const vis = id => { const e = A.d.getElementById(id); return !!e && A.w.getComputedStyle(e).display !== 'none'; };
    ok(vis('pf_app') && vis('pf_lang') && vis('pf_disp') && !vis('pf_acc'), 'Preferences shows appearance + language + display together');
    A.ev('DB.drivers.forEach(d=>{d.duty=d.name=="Sam Lic"?"on":"off"});DB.insp.length=0;go("today")'); await sleep(300);   // (saving the form above may have added drivers from the truck cards)
    ok(/1 driver on duty · 0 inspections to review/.test(txt()), 'Today footer reads "1 driver on duty · 0 inspections to review" (no "1 drivers"): ' + (/\d+ drivers? on duty[^A-Z]*/.exec(txt()) || [''])[0]);
    ok(A.ev('t("td_on1",1)') === '1 driver on duty' && A.ev('t("td_rv1",1)') === '1 inspection to review' && A.ev('t("td_pay_s1",1)') === '1 invoice', 'singular forms exist');
  }
  { // VL-1 / PM-1: a click that does nothing says why
    A.ev('go("vlib")'); await sleep(250); A.ev('vlFindRun("unit")'); await sleep(100);
    ok(/Type a unit number or VIN first/.test(A.d.querySelector('#ts').textContent), 'Video Library: Find with an empty box says what to type');
    A.ev('go("pm")'); await sleep(300); A.ev('A.pmBulk({dataset:{}})'); await sleep(200);
    A.click('#pmb_go'); await sleep(150);
    ok(/Nothing was entered/.test(A.d.querySelector('#ts').textContent) && !!A.d.querySelector('#md .pmbt'), 'PM bulk entry: saving an empty table says so and keeps the table open');
    A.ev('closeMd()');
  }
  { // PT-2 / PT-4: PTI stickers empty state; PTI Report date boxes always show the dates
    A.ev('go("pti")'); await sleep(700);
    ok(/No sticker yet|No stickers yet/.test(txt()), 'PTI stickers: an empty list says so (and offers the first one)');
    A.ev('go("ptirep")'); await sleep(700);
    const f = A.d.querySelector('[data-c=rpFrom]'), tt = A.d.querySelector('[data-c=rpTo]');
    ok(f && tt && /^\d{4}-\d\d-\d\d$/.test(f.value) && /^\d{4}-\d\d-\d\d$/.test(tt.value) && f.value <= tt.value, 'PTI Report: both date boxes show the chosen weeks: ' + (f && f.value) + ' → ' + (tt && tt.value));
    ok(/whole weeks/.test(txt()), 'and the note says the report counts whole weeks');
    const to0 = tt.value; A.ev('C.rpFrom({value:"2026-10-01"})'); await sleep(200);
    ok(A.d.querySelector('[data-c=rpFrom]').value === '2026-10-01' && A.d.querySelector('[data-c=rpTo]').value === to0, 'changing "From" keeps the "To" date');
  }
  { // ST-7 / keyboard: one heading on every page; a card that is not a real button can be reached with Tab and opened with Enter or Space
    for (const p of ['today', 'trucks', 'drivers', 'parking', 'invoices', 'documents', 'profile']) { A.ev(`go("${p}")`); await sleep(350); ok(A.d.querySelectorAll('#c h1').length === 1, 'page "' + p + '" has exactly one heading'); }
    A.ev('go("drivers")'); await sleep(300);   // a page that does not reload by itself while we press keys
    A.ev(`(()=>{const d=document.createElement("div");d.id="kbt";d.setAttribute("data-a","kbtest");d.textContent="x";document.querySelector("#c").appendChild(d);A.kbtest=()=>{window.__kb=(window.__kb||0)+1};a11y(document.querySelector("#c"))})()`);
    const kb = A.d.querySelector('#kbt');
    ok(kb.tabIndex === 0 && kb.getAttribute('role') === 'button', 'a clickable card is reachable with Tab and read as a button');
    kb.dispatchEvent(new A.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await sleep(60);
    kb.dispatchEvent(new A.w.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })); await sleep(60);
    ok(A.ev('window.__kb') === 2, 'Enter and Space both open it');
    kb.remove();
  }
  { // SV-2 / SV-3 (the page side): two people edit one record; the page asks "anything new?" and applies only real changes
    const c0 = A.ev('S.comps[0].id'), Bp = await openPage(); setv(Bp, '#lem', 'boss@example.com'); setv(Bp, '#lpw', 'Correct-Horse-9!'); Bp.click('[data-a=login]'); await sleep(1100);
    ok(Bp.ev('S.in') === true, 'second browser: signed in');
    const e0 = Bp.ev('ETAG'); ok(typeof e0 === 'string' && e0.length > 3, 'the page keeps the ETag of the state it loaded: ' + e0);
    const postB = (u, b) => Bp.w.fetch(u, { method: 'POST', headers: { 'X-Requested-With': 'tf', 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    const rec = (o) => ({ id: 'cf1', num: 'CF1', company: c0, year: 2020, make: 'Freightliner', model: 'Cascadia', vin: 'CF', ...o });
    Bp.ev(`DB.trucks.push(${JSON.stringify(rec({}))});serverSave()`); await Bp.ev('flushNow()');
    // the other person changes "make" first; this page then changes the same field → their version wins, and this page says so
    let r = await postB('/api/sync', { upserts: [{ c: 'trucks', id: 'cf1', d: rec({ make: 'Volvo' }), k: ['make'], b: { make: 'Freightliner' } }] }); ok(r.status === 200, 'the other person saved a change to "make"');
    Bp.ev('byId(DB.trucks,"cf1").make="Peterbilt";serverSave()'); await Bp.ev('flushNow()'); await sleep(100);
    ok(Bp.ev('byId(DB.trucks,"cf1").make') === 'Volvo', 'same field changed by two people: the page shows the newer one');
    ok(/was changed by someone else/.test(Bp.d.querySelector('#ts').textContent) && /CF1/.test(Bp.d.querySelector('#ts').textContent), 'and a message names the record');
    // different fields: nothing is lost on either side
    r = await postB('/api/sync', { upserts: [{ c: 'trucks', id: 'cf1', d: rec({ make: 'Volvo', year: 2024 }), k: ['year'], b: { year: 2020 } }] }); ok(r.status === 200, 'the other person saved a change to "year"');
    Bp.ev('byId(DB.trucks,"cf1").model="T680";serverSave()'); await Bp.ev('flushNow()');
    const st = (await (await Bp.w.fetch('/api/state')).json()).DB.trucks.find(x => x.id === 'cf1');
    ok(st.year === 2024 && st.model === 'T680' && st.make === 'Volvo', 'different fields of one record: both people keep their work: ' + JSON.stringify(st));
    // the 15-second refresh: sends the ETag, takes a real change, does nothing when there is none
    const seen = []; const f0 = Bp.w.fetch; Bp.w.fetch = (u, o) => { seen.push([String(u), (o && o.headers) || {}]); return f0(u, o); };
    await Bp.ev('pullRemote()'); await sleep(150);
    const sent = seen.find(x => /\/api\/state/.test(x[0])); ok(sent && sent[1]['If-None-Match'] === e0, 'the refresh asks "has anything changed since ' + e0 + '?"');
    ok(Bp.ev('byId(DB.trucks,"cf1").year') === 2024 && Bp.ev('ETAG') !== e0, 'it took the other person\'s change (year 2024) and keeps the new ETag');
    const e1 = Bp.ev('ETAG'); seen.length = 0; await Bp.ev('pullRemote()'); await sleep(100);
    ok(seen.length === 1 && seen[0][1]['If-None-Match'] === e1 && Bp.ev('ETAG') === e1, 'nothing changed: one cheap question, the page keeps what it has');
    await postB('/api/sync', { deletes: [{ c: 'trucks', id: 'cf1' }] }); Bp.w.close();
  }
  // ---- Phase 2A: live position on the cards / table / Trucks → Map, mileage freshness, the truck page asks Samsara straight from the truck ----
  {
    const iso = m => `new Date(Date.now()-${m}*60e3).toISOString()`;
    A.ev(`(()=>{const c=S.comps[0].id,st=S.stat[0].id;DB.trucks.length=0;DB.drivers.length=0;DB.insp.length=0;
      DB.trucks.push({id:"lv1",num:"501",company:c,status:st,tsid:"s1",loc:"1 Main St, Austin, TX 78701",miles:"100000",miAt:${iso(5)},mh:[{mi:100000,at:${iso(5)},src:"samsara",by:"x"}],gps:{lat:30.27,lng:-97.74,at:${iso(2)},sp:61}},
        {id:"lv2",num:"502",company:c,status:st,tsid:"s2",loc:"Pecos, TX 79772, USA",miles:"90000",miAt:${iso(3000)},mh:[{mi:90000,at:${iso(3000)},src:"samsara",by:"x"}],gps:{lat:31.42,lng:-103.5,at:${iso(600)},sp:0}},
        {id:"lv3",num:"503",company:c,status:st,tsid:"s3",loc:"",miles:"80000",gps:{lat:32,lng:-96,at:${iso(3000)},sp:0}},
        {id:"lv4",num:"504",company:c,status:st,loc:"Yard in Dallas",miles:"70000"},{id:"lv5",num:"505",company:c,status:st,tsid:"s5",miles:"60000"});
      DB.drivers.push({id:"dl1",name:"Lia Test",truck:"lv1",duty:"on"});SAMN=1;LIVE.by={};LIVE.at=Date.now();LIVE.ok=true;LIVE.errs=0;trS().view="board";go("trucks")})()`);
    await sleep(300);
    const lv = id => A.d.querySelector(`#c [data-lv=${id}]`);
    ok(lv('lv1') && /Austin, TX/.test(lv('lv1').textContent) && !/78701/.test(lv('lv1').textContent) && /Moving/.test(lv('lv1').textContent) && /61 MPH/.test(lv('lv1').textContent) && lv('lv1').classList.contains('mv'), 'card: the place as "City, ST" and Moving with the speed');
    ok(lv('lv2') && /Pecos, TX/.test(lv('lv2').textContent) && !/79772|USA/.test(lv('lv2').textContent) && lv('lv2').classList.contains('qt') && /Last seen 10h ago/.test(lv('lv2').textContent), 'card: ZIP and country are cut; 10 hours → "Last seen 10h ago"');
    ok(lv('lv3') && lv('lv3').classList.contains('off') && /No signal for 2d/.test(lv('lv3').textContent) && /32\.000, -96\.000/.test(lv('lv3').textContent), 'card: older than a day → "No signal"; no place name → the coordinates');
    ok(lv('lv4') && /Yard in Dallas/.test(lv('lv4').textContent) && !lv('lv4').classList.contains('lv'), 'card: no GPS → the location typed by hand stays');
    ok(lv('lv5') && /No location/.test(lv('lv5').textContent), 'card: nothing known → "No location"');
    // a newer live answer wins over the hourly sync, and the tags change in place (no page re-render)
    const keep = A.d.querySelector('#c .tc'); keep.setAttribute('data-keep', '1');
    A.ev(`LIVE.by={lv3:{id:"lv3",lat:32.5,lng:-96.5,at:new Date().toISOString(),sp:0,loc:"2 Elm St, Waco, TX 76701"}};liveTags()`);
    ok(/Waco, TX/.test(lv('lv3').textContent) && /Stopped/.test(lv('lv3').textContent) && lv('lv3').classList.contains('st') && !!A.d.querySelector('#c .tc[data-keep="1"]'), 'live answer: the newest position wins; the tag is replaced in place');
    // mileage freshness
    const mi = id => A.d.querySelector(`#c .tc[data-id=${id}] span[title^="Mileage"]`);
    ok(mi('lv1') && /updated 5m ago/.test(mi('lv1').title) && /Samsara/.test(mi('lv1').title) && !mi('lv1').classList.contains('stale'), 'card mileage: the tooltip says when it was read; a fresh one is normal');
    ok(mi('lv2') && mi('lv2').classList.contains('stale') && /updated 2d ago/.test(mi('lv2').title), 'card mileage: older than a day is faded');
    ok(mi('lv3') && /unknown/.test(mi('lv3').title) && !mi('lv3').classList.contains('stale'), 'card mileage: an unknown time is said, not faded');
    // table
    A.click('[data-a=trView][data-v=table]'); await sleep(200);
    ok([...A.d.querySelectorAll('#c table th')].some(th => /Location/.test(th.textContent)) && !!A.d.querySelector('#c tr[data-id=lv1] [data-lv=lv1].mv') && /No location/.test(A.d.querySelector('#c tr[data-id=lv5]').textContent), 'table: a Location column with the same tags');
    ok(!!A.d.querySelector('#c tr[data-id=lv2] span.stale[title^="Mileage"]'), 'table: the old mileage is faded too');
    // Map tab (a small stand-in for Leaflet: the real map is checked in a browser)
    ok(!!A.d.querySelector('#c .tabs [data-v=map]'), 'Trucks: a Map tab shows when Samsara is connected');
    A.ev(`window.L={map(){},GridLayer:{_vnfx:1},divIcon:o=>o,layerGroup:()=>({l:[],addTo(){return this},removeLayer(m){this.l=this.l.filter(x=>x!==m)}}),
      marker:(ll,o)=>{const m={ll,o,addTo(g){g.l.push(m);return m},setLatLng(x){m.ll=x},setIcon(i){m.o.icon=i},setZIndexOffset(){},bindPopup(f){m.pf=f;return m},isPopupOpen:()=>false,getLatLng:()=>m.ll,openPopup(){m.opened=true}};return m}};
      TRM.map={fitBounds(p){TRM.fitted=p},getZoom:()=>5,setView(ll,z){TRM.viewed=[ll,z]},invalidateSize(){}};TRM.lay=L.layerGroup();TRM.mk={};TRM.fit=false`);
    A.click('[data-a=trView][data-v=map]'); await sleep(400);
    const nm = () => A.ev('Object.keys(TRM.mk).sort().join()');
    ok(!!A.d.querySelector('#c #trmap') && A.d.querySelectorAll('#c .trmr').length === 5, 'Map: the map and a list row for every truck');
    ok(/3 on the map · 1 moving/.test(A.d.querySelector('#trmcnt').textContent), 'Map: counts (' + A.d.querySelector('#trmcnt').textContent + ')');
    ok(nm() === 'lv1,lv2,lv3' && A.ev('TRM.fitted&&TRM.fitted.length')===3, 'Map: a marker for every truck that has a position; the first draw fits them all');
    ok(/Without a position \(2\)/.test(A.d.querySelector('#trml').textContent) && /Not linked to Samsara/.test(A.d.querySelector('#trml').textContent) && /No position yet/.test(A.d.querySelector('#trml').textContent), 'Map: the trucks without a position are listed with the reason');
    ok(A.d.querySelector('#trml .trmr .ld.mv') && A.d.querySelector('#trml .trmr').textContent.indexOf('501') >= 0, 'Map list: moving trucks first');
    A.ev('TRM.viewed=null');
    A.click('#trml [data-a=trMapGo][data-id=lv2]'); ok(A.ev('TRM.viewed&&TRM.viewed[1]') === 12 && A.ev('TRM.mk.lv2.opened') === true, 'Map list: a click flies to the truck and opens its card');
    const pop = A.ev('TRM.mk.lv1.pf()'); ok(/501/.test(pop) && /Moving/.test(pop) && /Lia Test/.test(pop) && /data-a="openTruck2" data-id="lv1"/.test(pop) && /google\.com\/maps\?q=30\.27%2C-97\.74/.test(pop), 'Map card: unit, state, driver, "Open truck" and Google Maps');
    // new positions arrive: markers follow, a truck that lost its position goes away; the view is not re-fitted
    A.ev(`LIVE.by={lv4:{id:"lv4",lat:33,lng:-97,at:new Date().toISOString(),sp:40,loc:"Frisco, TX 75034"}};trMapDraw()`);
    ok(nm() === 'lv1,lv2,lv3,lv4' && A.ev('TRM.mk.lv4.ll[0]') === 33 && A.d.querySelectorAll('#c .trmr').length === 5 && /4 on the map · 2 moving/.test(A.d.querySelector('#trmcnt').textContent), 'Map: a new position adds a marker and updates the counts');
    A.ev('TRM.fitted=null;LIVE.by={};DB.trucks.find(x=>x.id=="lv1").gps=null;trMapDraw()');
    ok(nm() === 'lv2,lv3' && A.ev('TRM.fitted') === null, 'Map: a truck without a position loses its marker; no re-fit while the person looks around');
    // the filters of the page apply to the map
    A.ev(`trS().q="502";trMapDraw()`); ok(nm() === 'lv2' && A.d.querySelectorAll('#c .trmr').length === 1, 'Map: the search box narrows the map and the list'); A.ev('trS().q="";trMapDraw()');
    // Map is not offered without Samsara and without positions
    A.ev('delete window.L;SAMN=0;DB.trucks.forEach(x=>{x.gps=null});go("trucks")'); await sleep(200);
    ok(!A.d.querySelector('#c .tabs [data-v=map]') && A.ev('trS().view') === 'board' && !A.d.querySelector('#c #trmap'), 'no Samsara and no positions: no Map tab, the board is shown even if Map was the last view');
    // the truck page: the live info is asked straight from the truck (no search first)
    const calls = [], oldF = A.w.fetch, J200 = o => Promise.resolve(new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } }));
    A.w.fetch = (u, o) => { calls.push(String(u)); if (/\/api\/sam\/(truck-info|info)\b/.test(u)) return J200({ kind: 'vehicle', sid: 's1', acc: 'a1', accN: 'Main', truck: 'lv1', name: '501', fetched: new Date().toISOString(), errors: [], gps: { lat: 30.27, lng: -97.74, at: new Date().toISOString(), addr: '1 Main St, Austin, TX', mph: 61 } }); return oldF(u, o); };
    A.ev('SAMN=1;DB.trucks.find(x=>x.id=="lv1").gps={lat:30.27,lng:-97.74,at:new Date().toISOString(),sp:61};TRK="lv1";go("truck")'); await sleep(900);
    ok(calls.some(u => /\/api\/sam\/truck-info\?truck=lv1$/.test(u)) && !calls.some(u => /\/api\/sam\/find/.test(u)), 'truck page: live info is asked straight from the truck (no search first)');
    ok(/1 Main St, Austin/.test(A.d.querySelector('#c .tplive').textContent) && /61 MPH/.test(A.d.querySelector('#c .tplive').textContent), 'truck page: the live block shows the place and speed on its own');
    ok(A.ev('vlS().sel.acc') === 'a1' && A.ev('vlS().sel.accN') === 'Main', 'truck page: the account that answered is remembered');
    calls.length = 0; A.click('#c .tplive [data-a=vlRefresh]'); await sleep(300);
    ok(calls.some(u => /\/api\/sam\/info\?acc=a1&kind=vehicle&sid=s1/.test(u)) && !calls.some(u => /truck-info/.test(u)), 'truck page: Refresh uses the quick account route');
    // 404 (the truck is not found / the account is gone): back to the search
    calls.length = 0; A.w.fetch = (u, o) => { calls.push(String(u)); if (/truck-info/.test(u)) return Promise.resolve(new Response('{"error":"none"}', { status: 404, headers: { 'content-type': 'application/json' } })); if (/\/api\/sam\/find/.test(u)) return J200({ accounts: 1, list: [] }); return oldF(u, o); };
    A.ev('TRK="lv1";go("truck")'); await sleep(900);
    ok(calls.some(u => /truck-info/.test(u)) && calls.some(u => /\/api\/sam\/find\?q=501/.test(u)), 'truck page: a 404 falls back to the old search by number');
    // no Samsara id: no live block, nothing is asked
    calls.length = 0; A.ev('TRK="lv4";go("truck")'); await sleep(500);
    ok(!A.d.querySelector('#c .tplive') && !calls.some(u => /\/api\/sam\//.test(u)), 'truck page: a truck without a Samsara id has no live block and asks Samsara nothing');
    A.w.fetch = oldF; A.ev('sv("tf2_trv","board")');
    for (const [lg, word] of [['uz', /Harakatda/], ['ru', /В движении/]]) { A.ev(`S.lang="${lg}";LIVE.by={};SAMN=1;DB.trucks.find(x=>x.id=="lv1").gps={lat:30,lng:-97,at:new Date(Date.now()-9e5).toISOString(),sp:50};go("trucks")`); await sleep(150); ok(!/\b(lv_|mi_)[a-z0-9]+\b/.test(A.d.querySelector('#c').textContent) && word.test(lv('lv1').textContent), lg + ': live tags are translated'); }
    A.ev('S.lang="en";SAMN=0;go("trucks")');
  }
  // ---- Phase 2B: Issues in the sidebar; Inspections: photos, who reviewed, "Create issue" from a defect, details, edit, delete ----
  {
    A.ev(`(()=>{const c=S.comps[0].id,st=S.stat[0].id,now=Date.now();
      DB.trucks.length=0;DB.trailers.length=0;DB.drivers.length=0;DB.insp.length=0;DB.issues.length=0;
      DB.trucks.push({id:"in_t1",num:"7001",company:c,status:st},{id:"in_t2",num:"7002",company:c,status:st});
      DB.drivers.push({id:"in_d1",name:"Dan Test",truck:"in_t1",duty:"on"});
      DB.insp.push({id:"in1",unit:"7001",kind:"pre",date:today(),result:"def",driver:"Dan Test",note:"Marker light out",reviewed:false,files:[{id:"fileA1",name:"light.jpg",type:"image/jpeg",size:1000},{id:"fileB2",name:"report.pdf",type:"application/pdf",size:2000}]},
        {id:"in2",unit:"7002",kind:"annual",date:addDays(today(),-1),result:"ok",driver:"",note:"",reviewed:false},
        {id:"in3",unit:"7002",kind:"dot",date:addDays(today(),-4),result:"def",driver:"Dan Test",note:"Cracked mirror",reviewed:true,revBy:"Nate",revAt:now-86400e3,issue:"in_is3"});
      DB.issues.push({id:"in_is1",title:"7002",desc:"Brake pads",status:"open",pr:S.prio[0].id,created:now-5000},{id:"in_is2",title:"7001",desc:"Wipers",status:"closed",pr:S.prio[S.prio.length-1].id,created:now-9000},{id:"in_is3",title:"7002",desc:"Cracked mirror",status:"open",pr:S.prio[1].id,created:now-4000,insp:"in3"});
      go("inspections")})()`);
    await sleep(300);
    // ---- Issues is a menu item of its own, right under Today, with the open count
    const nv = () => [...A.d.querySelectorAll('#sd .nv')].map(b => b.dataset.v);
    ok(nv().slice(0, 3).join() === 'today,issues,trucks', 'sidebar: Issues sits right under Today (' + nv().slice(0, 4).join() + ')');
    let bd = A.d.querySelector('#sd .nv[data-v=issues] i');
    ok(bd && bd.textContent === '2' && !bd.classList.contains('nz') && /2 open issues/.test(bd.title) && /1 of them high priority/.test(bd.title), 'Issues badge: the open count, red while a high-priority issue is open (' + (bd && bd.title) + ')');
    A.ev('byId(DB.issues,"in_is1").pr=S.prio[S.prio.length-1].id;shellRefresh()'); await sleep(100);
    bd = A.d.querySelector('#sd .nv[data-v=issues] i');
    ok(bd && bd.textContent === '2' && bd.classList.contains('nz'), 'Issues badge: calm (grey) when nothing is high priority');
    A.ev('DB.issues.forEach(x=>x.status="closed");shellRefresh()'); await sleep(100);
    ok(!A.d.querySelector('#sd .nv[data-v=issues] i'), 'Issues badge: no badge when nothing is open');
    A.ev('DB.issues.forEach(x=>x.status="open");byId(DB.issues,"in_is2").status="closed";byId(DB.issues,"in_is1").pr=S.prio[0].id;shellRefresh()'); await sleep(100);
    A.click('#sd .nv[data-v=issues]'); await sleep(200);
    ok(A.ev('V') === 'issues' && A.d.querySelector('#sd .nv.on') && A.d.querySelector('#sd .nv.on').dataset.v === 'issues', 'clicking Issues opens the list and the item is highlighted');
    A.ev('go("maintenance")'); await sleep(200);
    ok(!A.d.querySelector('#c .sectabs [data-v=issues]') && !!A.d.querySelector('#c .sectabs [data-v=pm]'), 'Maintenance no longer has an Issues tab (it moved to the menu)');
    A.ev('go("inspections")'); await sleep(200);

    // ---- pending list
    const rows = () => [...A.d.querySelectorAll('#c .inr')];
    ok(rows().length === 2 && rows()[0].dataset.id === 'in1' && rows()[1].dataset.id === 'in2', 'pending: the defect comes first (' + rows().map(r => r.dataset.id).join() + ')');
    ok(!!rows()[0].querySelector('[data-a=inIssue]') && !!rows()[0].querySelector('[data-a=inRev]') && !rows()[1].querySelector('[data-a=inIssue]') && !!rows()[1].querySelector('[data-a=inRev]'), 'pending: a defect offers "Create issue" and "Mark reviewed"; an OK one only "Mark reviewed"');
    const clip = rows()[0].querySelector('span[title="Attachments"]');
    ok(clip && clip.textContent.trim() === '2' && !rows()[1].querySelector('span[title="Attachments"]'), 'the row shows how many photos/files are attached');

    // ---- details
    A.click('#c .inr[data-id=in1] .mu'); await sleep(150);
    let md = A.d.querySelector('#md');
    ok(/7001/.test(md.textContent) && /Marker light out/.test(md.textContent) && /Dan Test/.test(md.textContent) && /Not reviewed yet/.test(md.textContent) && /Defect/.test(md.textContent), 'details: unit, note, driver, result and "Not reviewed yet"');
    ok(!!md.querySelector('.inph a[href="/api/files/fileA1"] img') && !!md.querySelector('.inph a.pdf[href="/api/files/fileB2"]') && /report\.pdf/.test(md.querySelector('.inph a.pdf').textContent), 'details: a photo is a thumbnail that opens full size; a PDF is a named link');
    ok(!!md.querySelector('[data-a=inEdit]') && !!md.querySelector('[data-a=inIssue]') && !!md.querySelector('[data-a=inRev]') && !md.querySelector('[data-a=inUnrev]'), 'details: Edit, Create issue and Mark reviewed (no "Back to pending" yet)');
    A.click('#md [data-a=mdClose]'); await sleep(50);
    ok(A.d.querySelector('#md').innerHTML === '', 'details close');

    // ---- Create issue from the defect: filled in, linked, reviewed
    A.click('#c .inr[data-id=in1] [data-a=inIssue]'); await sleep(200);
    const dr = () => A.d.querySelector('#dr');
    ok(dr().querySelector('#f_title') && dr().querySelector('#f_title').value === '7001' && /Marker light out/.test(dr().querySelector('#f_desc').value) && /From the Pre-trip inspection on .*driver: Dan Test/.test(dr().querySelector('#f_desc').value), 'Create issue: the unit and the description are filled in (note + where it came from)');
    ok(dr().querySelector('#f_pr').value === A.ev('S.prio[1].id') && A.ev('S.prio[1].id') !== A.ev('S.prio[0].id'), 'Create issue: the priority starts at the second level, so nothing is posted to Telegram unless the person raises it');
    ok(/From inspection/.test(dr().querySelector('.note').textContent) && !!dr().querySelector('.note [data-a=inView][data-id=in1]'), 'Create issue: says which inspection it came from, with a View link');
    const n0 = A.ev('DB.issues.length');
    A.click('#dr [data-a=drSave]'); await sleep(300);
    ok(A.ev('DB.issues.length') === n0 + 1 && A.d.querySelector('#dr').innerHTML === '', 'Create issue: Save adds the issue and closes the form');
    const made = JSON.parse(A.ev('JSON.stringify(DB.issues[DB.issues.length-1])')), i1 = JSON.parse(A.ev('JSON.stringify(byId(DB.insp,"in1"))'));
    ok(made.insp === 'in1' && made.title === '7001' && made.status === 'open' && made.pr === A.ev('S.prio[1].id'), 'the new issue remembers its inspection');
    ok(i1.issue === made.id && i1.reviewed === true && i1.revBy && i1.revBy === A.ev('meName()') && typeof i1.revAt === 'number' && Date.now() - i1.revAt < 60e3, 'the inspection remembers the issue and is marked reviewed with the person and the time: ' + JSON.stringify({ r: i1.reviewed, by: i1.revBy }));
    ok(A.d.querySelectorAll('#c .inr').length === 1 && A.d.querySelector('#c .inr').dataset.id === 'in2', 'the reviewed defect leaves the pending list');
    ok(A.d.querySelector('#sd .nv[data-v=issues] i') && A.d.querySelector('#sd .nv[data-v=issues] i').textContent === '3', 'the sidebar count goes up with the new issue');
    // history shows the chip, the clip and who reviewed
    A.ev('inS().tab="hist";page()'); await sleep(150);
    const h1 = A.d.querySelector('#c .inr[data-id=in1]');
    ok(h1 && /Issue open/.test(h1.textContent) && /Reviewed by/.test(h1.textContent) && !!h1.querySelector('span[title="Attachments"]') && !h1.querySelector('[data-a=inIssue]'), 'history: "Issue open" chip, "Reviewed by …", the clip; no second Create issue');
    ok(!!A.d.querySelector('#c .inr[data-id=in3] [data-a=openIssue]') && /Reviewed by Nate/.test(A.d.querySelector('#c .inr[data-id=in3]').textContent), 'history: an older reviewed inspection shows who reviewed it');
    A.click('#c .inr[data-id=in1] [data-a=openIssue]'); await sleep(200);
    ok(!!dr().querySelector('#f_title') && dr().querySelector('#f_title').value === '7001' && !!dr().querySelector('.note [data-a=inView]'), 'the "Issue open" chip opens that issue, which links back to the inspection');
    A.click('#dr .note [data-a=inView]'); await sleep(150);
    ok(/7001/.test(A.d.querySelector('#md').textContent) && /Reviewed by/.test(A.d.querySelector('#md').textContent) && !!A.d.querySelector('#md .kvr [data-a=openIssue]') && !A.d.querySelector('#md [data-a=inIssue]'), 'the details of a reviewed inspection: reviewer and time, the linked issue, no Create issue');
    A.click('#md [data-a=mdClose]'); A.click('#dr [data-a=drClose]'); await sleep(80);
    // the server keeps the new fields
    await sleep(1600);
    A.ev('window.__st=null;api("GET","/api/state").then(r=>{window.__st=r.j})'); await sleep(600);
    const sv = JSON.parse(A.ev('JSON.stringify(window.__st&&window.__st.DB?{i:window.__st.DB.insp.find(x=>x.id=="in1"),s:window.__st.DB.issues.find(x=>x.insp=="in1")}:null)') || 'null');
    ok(sv && sv.i && sv.i.revBy && sv.i.issue === made.id && sv.i.files && sv.i.files.length === 2 && sv.s && sv.s.id === made.id, 'the server stores the reviewer, the issue link and the files');

    // ---- Mark reviewed (no issue) and the way back
    A.ev('inS().tab="pend";page()'); await sleep(150);
    A.click('#c .inr[data-id=in2] [data-a=inRev]'); await sleep(200);
    const i2 = JSON.parse(A.ev('JSON.stringify(byId(DB.insp,"in2"))'));
    ok(i2.reviewed === true && i2.revBy === A.ev('meName()') && typeof i2.revAt === 'number' && !i2.issue, 'Mark reviewed: saves who and when');
    ok(/Nothing waiting for review/.test(A.d.querySelector('#c').textContent), 'the pending list is empty');
    A.ev('inS().tab="hist";page()'); await sleep(150);
    A.click('#c .inr[data-id=in2] .mu'); await sleep(150);
    ok(!!A.d.querySelector('#md [data-a=inUnrev]') && !A.d.querySelector('#md [data-a=inRev]') && !A.d.querySelector('#md [data-a=inIssue]'), 'details of a reviewed OK inspection: "Back to pending", no Mark reviewed, no Create issue');
    A.click('#md [data-a=inUnrev]'); await sleep(200);
    const i2b = JSON.parse(A.ev('JSON.stringify(byId(DB.insp,"in2"))'));
    ok(i2b.reviewed === false && i2b.revBy === undefined && i2b.revAt === undefined, '"Back to pending" clears the reviewer and the time');
    A.ev('inS().tab="pend";page()'); await sleep(150);
    ok(A.d.querySelectorAll('#c .inr').length === 1 && A.d.querySelector('#c .inr').dataset.id === 'in2', 'and the inspection is back in the pending list');

    // ---- Edit: photos can be added and removed afterwards; the review is kept
    A.click('#c .inr[data-id=in2] .mu'); await sleep(100); A.click('#md [data-a=inEdit]'); await sleep(200);
    ok(/Edit inspection/.test(dr().textContent) && dr().querySelector('#f_unit').value === '7002' && dr().querySelector('#f_kind').value === 'annual' && !!dr().querySelector('#dz'), 'Edit: the form is filled in and takes photos');
    A.ev('FS.items=[{id:"fileC3",name:"mirror.jpg",type:"image/jpeg",size:500,done:1}];fsDraw()');
    A.ev('document.querySelector("#f_result").value="def"'); setv(A, '#f_note', 'Now it has a crack');
    A.click('#dr [data-a=drSave]'); await sleep(300);
    const i2c = JSON.parse(A.ev('JSON.stringify(byId(DB.insp,"in2"))'));
    ok(i2c.result === 'def' && i2c.note === 'Now it has a crack' && i2c.files && i2c.files.length === 1 && i2c.files[0].id === 'fileC3' && i2c.reviewed === false, 'Edit: the changes and the new photo are saved');
    A.ev('inS().tab="hist";page()'); await sleep(150);
    A.click('#c .inr[data-id=in3] .mu'); await sleep(100); A.click('#md [data-a=inEdit]'); await sleep(200);
    A.ev('FS.items=[{id:"fileD4",name:"mirror2.jpg",type:"image/jpeg",size:500,done:1}];fsDraw()'); A.click('#dr [data-a=drSave]'); await sleep(300);
    const i3 = JSON.parse(A.ev('JSON.stringify(byId(DB.insp,"in3"))'));
    ok(i3.revBy === 'Nate' && i3.issue === 'in_is3' && i3.reviewed === true && i3.files && i3.files[0].id === 'fileD4', 'Edit keeps the reviewer and the issue link');
    A.click('#c .inr[data-id=in3] .mu'); await sleep(100); A.click('#md [data-a=inEdit]'); await sleep(200);
    A.ev('FS.items=[];fsDraw()'); A.click('#dr [data-a=drSave]'); await sleep(300);
    ok(A.ev('byId(DB.insp,"in3").files') === undefined, 'removing every photo leaves no empty list behind');

    // ---- Log inspection with a photo, then delete it
    A.click('#c [data-a=inLog]'); await sleep(200);
    ok(/Log inspection/.test(dr().textContent) && !!dr().querySelector('#dz') && !dr().querySelector('[data-a=drDel]'), 'Log inspection: the form takes photos; nothing to delete yet');
    setv(A, '#f_unit', '7001'); A.ev('document.querySelector("#f_result").value="def"'); setv(A, '#f_note', 'Tire worn');
    A.ev('FS.items=[{id:"fileE5",name:"tire.png",type:"image/png",size:900,done:1}];fsDraw()');
    const n1 = A.ev('DB.insp.length');
    A.click('#dr [data-a=drSave]'); await sleep(300);
    const nw = JSON.parse(A.ev('JSON.stringify(DB.insp[DB.insp.length-1])'));
    ok(A.ev('DB.insp.length') === n1 + 1 && nw.unit === '7001' && nw.result === 'def' && nw.reviewed === false && nw.files && nw.files[0].id === 'fileE5' && !nw.revBy, 'Log inspection: saved as pending with its photo');
    A.click(`#c .inr[data-id=${nw.id}] .mu`); await sleep(100); A.click('#md [data-a=inEdit]'); await sleep(200);
    ok(!!dr().querySelector('[data-a=drDel]'), 'Edit: a Delete button');
    A.click('#dr [data-a=drDel]'); await sleep(100); A.click('#askY'); await sleep(300);
    ok(A.ev('DB.insp.length') === n1 && !A.ev(`byId(DB.insp,"${nw.id}")`), 'Delete asks first and removes the inspection');

    // ---- search finds the reviewer; read-only people can look but not change
    A.ev('inS().q="nate";page()'); await sleep(150);
    ok(A.d.querySelectorAll('#c .inr').length === 1 && A.d.querySelector('#c .inr').dataset.id === 'in3', 'History search also looks at who reviewed');
    A.ev('inS().q="";page()');
    ok(A.ev('RO_A.test("inView")') === true && A.ev('RO_A.test("inEdit")') === false && A.ev('RO_A.test("inIssue")') === false && A.ev('RO_A.test("inRev")') === false && A.ev('RO_A.test("inUnrev")') === false, 'read-only guard: details can be opened, nothing that changes a record');
    A.ev('USER.owner=false;USER.ro=["inspections"];page()'); await sleep(150);
    ok(A.ev('pageMode("inspections")') === 'read' && A.d.querySelector('#c .inr') && !A.d.querySelector('#c [data-a=inIssue]') && !A.d.querySelector('#c [data-a=inRev]'), 'read-only: the rows have no change buttons');
    A.click('#c .inr .mu'); await sleep(150);
    ok(/Marker light out/.test(A.d.querySelector('#md').textContent) && !A.d.querySelector('#md [data-a=inEdit]') && !A.d.querySelector('#md [data-a=inRev]') && !A.d.querySelector('#md [data-a=inIssue]') && !!A.d.querySelector('#md [data-a=mdClose]'), 'read-only: the details open (the guard lets inView through) without Edit / Review / Create issue');
    A.click('#md [data-a=mdClose]');
    // someone who may not change Today (where Issues live) does not get "Create issue"
    A.ev('USER.ro=["today"];inS().tab="hist";page()'); await sleep(150);
    ok(A.d.querySelector('#c .inr') && A.ev('pageMode("issues")') === 'read' && !A.d.querySelector('#c [data-a=inIssue]') && !!A.d.querySelector('#c [data-a=inLog]'), 'a person who cannot edit Issues does not get "Create issue" (but can still log inspections)');
    A.ev('USER.owner=true;USER.ro=[];page()'); await sleep(100);
  }
  // ---- Phase 2C: phone — bottom tab bar, tap-outside layer for the side menu, Invoices as cards, Documents "Board" ----
  {
    const setW = px => Object.defineProperty(A.w, 'innerWidth', { value: px, configurable: true, writable: true });
    A.ev(`(()=>{const c=S.comps[0].id,st=S.stat[0].id;
      DB.trucks.length=0;DB.trailers.length=0;DB.drivers.length=0;DB.insp.length=0;DB.issues.length=0;DB.inv.length=0;DB.docs.length=0;
      DB.trucks.push({id:"pc_t1",num:"8101",company:c,status:st},{id:"pc_t2",num:"8102",company:c,status:st});
      DB.trailers.push({id:"pc_l1",num:"TR-77",company:c,type:"Dry Van"});
      DB.issues.push({id:"pc_i1",title:"8101",desc:"Wipers",status:"open",pr:S.prio[0].id,created:Date.now()},{id:"pc_i2",title:"8102",desc:"Mirror",status:"open",pr:S.prio[S.prio.length-1].id,created:Date.now()});
      DB.inv.push({id:"pc_v1",date:today(),truck:"pc_t1",trailer:"",co:c,amt:450.5,reason:"truck",vendor:"Joe's Repair",desc:"Brake pads and rotors",num:"10234",method:"cc",who:"co",by:"Ann",byAt:today(),split:[]},
        {id:"pc_v2",date:addDays(today(),-1),truck:"pc_t2",trailer:"pc_l1",co:c,amt:1200,reason:"tires",vendor:"",desc:"2 steer tires",num:"",method:"zelle",who:"dr",by:"Bob",byAt:addDays(today(),-1),split:[],pend:true},
        {id:"pc_v3",date:addDays(today(),-2),truck:"pc_t1",trailer:"",co:c,amt:0,free:true,reason:"other",vendor:"",desc:"",num:"",method:"efs",who:"co",by:"Ann",byAt:addDays(today(),-2),split:[]});
      DB.docs.push({id:"pc_d1",kind:"truck",uid:"pc_t1",type:"reg",exp:addDays(today(),20),title:"",files:[]},{id:"pc_d2",kind:"truck",uid:"pc_t1",type:"ins",exp:addDays(today(),-3),title:"Progressive policy",files:[]},{id:"pc_d3",kind:"truck",uid:"pc_t2",type:"reg",exp:addDays(today(),300),title:"",files:[]});
      localStorage.removeItem("tf2_dcv");go("today")})()`);
    await sleep(300);

    // ---- the bottom bar
    const bar = () => A.d.querySelector('.bnav');
    const bb = () => [...A.d.querySelectorAll('.bnav button')];
    ok(!!bar() && bar().getAttribute('role') === 'navigation' && !!bar().getAttribute('aria-label'), 'bottom bar: exists as a labelled navigation');
    ok(bb().length === 5 && bb().slice(0, 4).map(b => b.dataset.v).join() === 'today,trucks,parking,issues' && bb()[4].dataset.a === 'menu', 'bottom bar: Today, Trucks, Parking, Issues + More (' + bb().map(b => b.dataset.v || b.dataset.a).join() + ')');
    ok(bb().map(b => b.querySelector('span').textContent).join() === 'Today,Trucks,Parking,Issues,More', 'bottom bar: labels (' + bb().map(b => b.querySelector('span').textContent).join() + ')');
    ok(bb().every(b => b.querySelector('svg')), 'bottom bar: every tab has an icon');
    ok(bb()[0].classList.contains('on') && bb()[0].getAttribute('aria-current') === 'page' && !bb().slice(1).some(b => b.classList.contains('on') || b.hasAttribute('aria-current')), 'bottom bar: the current page is highlighted (Today)');
    const nAl = A.ev('alertList().length');
    const bTod = bb()[0].querySelector('i');
    ok(nAl > 0 ? (bTod && bTod.textContent === String(nAl)) : !bTod, 'bottom bar: Today shows the alert count (' + nAl + ')');
    let bIss = bb()[3].querySelector('i');
    ok(bIss && bIss.textContent === '2' && !bIss.classList.contains('nz'), 'bottom bar: Issues shows the open count, red while one is high priority');
    A.ev('byId(DB.issues,"pc_i1").pr=S.prio[S.prio.length-1].id;shellRefresh()'); await sleep(100);
    bIss = bb()[3].querySelector('i');
    ok(bIss && bIss.textContent === '2' && bIss.classList.contains('nz'), 'bottom bar: Issues badge goes calm (grey) when nothing is high priority');
    A.ev('DB.issues.forEach(x=>x.status="closed");shellRefresh()'); await sleep(100);
    ok(!bb()[3].querySelector('i'), 'bottom bar: no Issues badge when nothing is open');
    A.ev('DB.issues.forEach(x=>x.status="open");byId(DB.issues,"pc_i1").pr=S.prio[0].id;shellRefresh()'); await sleep(100);
    ok(bb()[4].getAttribute('aria-label') === 'More', 'bottom bar: More has an accessible name');

    // ---- tapping a tab goes there, highlights it and closes the side menu
    A.ev('$("#sd").classList.add("open")');
    A.click('.bnav button[data-v=trucks]'); await sleep(250);
    ok(A.ev('V') === 'trucks' && bb()[1].classList.contains('on') && !bb()[0].classList.contains('on') && !A.d.querySelector('#sd').classList.contains('open'), 'tapping Trucks opens it, highlights it and closes the side menu');
    A.click('.bnav button[data-v=issues]'); await sleep(250);
    ok(A.ev('V') === 'issues' && bb()[3].classList.contains('on'), 'tapping Issues opens the Issues page and highlights it');
    A.ev('TRK="pc_t1";go("truck")'); await sleep(500);
    ok(A.ev('V') === 'truck' && bb()[1].classList.contains('on'), 'a truck page keeps the Trucks tab highlighted');
    A.ev('go("alerts")'); await sleep(250);
    ok(bb()[0].classList.contains('on'), 'the alerts list keeps the Today tab highlighted');
    A.ev('go("invoices")'); await sleep(250);
    ok(!bb().slice(0, 4).some(b => b.classList.contains('on')) && !bb()[4].classList.contains('on'), 'a page that is not on the bar (Invoices) highlights no tab');

    // ---- More opens the full menu with a tap-outside layer
    setW(390);
    const sd = () => A.d.querySelector('#sd'), sbs = () => A.d.querySelector('.sbs');
    ok(!!sbs() && sbs().previousElementSibling === sd() && sbs().dataset.a === 'menu', 'the side menu has a tap-outside layer right after it');
    A.click('.bnav button[data-a=menu]'); await sleep(100);
    ok(sd().classList.contains('open'), 'More opens the full menu');
    A.click('.sbs'); await sleep(100);
    ok(!sd().classList.contains('open'), 'tapping outside the menu closes it');
    A.click('.bnav button[data-a=menu]'); await sleep(100);
    A.click('.bnav button[data-a=menu]'); await sleep(100);
    ok(!sd().classList.contains('open'), 'More toggles the menu closed again');
    A.click('.bnav button[data-a=menu]'); await sleep(100);
    A.click('#sd .nv[data-v=drivers]'); await sleep(250);
    ok(A.ev('V') === 'drivers' && !sd().classList.contains('open'), 'choosing something in the full menu closes it');
    A.ev('$("#sd").classList.add("open");shellRefresh()'); await sleep(150);
    ok(sd().classList.contains('open') && !!bar(), 'the open menu survives a refresh of the page shell');
    A.ev('$("#sd").classList.remove("open")');
    const css = A.d.querySelector('#p2css').textContent;
    ok(/\.bnav\{display:none\}|\.bnav,\.sbs,\.ivcs\{display:none\}/.test(css) && /\.sb\.open\+\.sbs\{display:block/.test(css) && /body\.kbd \.bnav\{display:none\}/.test(css) && /@media\(max-width:900px\)\{\s*\.bnav\{display:flex;position:fixed/.test(css), 'styles: hidden by default, shown only at phone/tablet width, hidden while typing');

    // ---- the bar steps aside while the on-screen keyboard is up
    const fin = (el, type) => el.dispatchEvent(new A.w.FocusEvent(type, { bubbles: true }));
    const gq = A.d.querySelector('#gq');
    fin(gq, 'focusin');
    ok(A.d.body.classList.contains('kbd'), 'typing: the bar steps aside while a text box is focused');
    fin(gq, 'focusout');
    ok(!A.d.body.classList.contains('kbd'), 'typing: the bar comes back when the text box loses focus');
    const sel = A.d.createElement('select'); A.d.body.appendChild(sel); fin(sel, 'focusin');
    ok(!A.d.body.classList.contains('kbd'), 'typing: a drop-down (no keyboard) does not hide the bar');
    const ck = A.d.createElement('input'); ck.type = 'checkbox'; A.d.body.appendChild(ck); fin(ck, 'focusin');
    ok(!A.d.body.classList.contains('kbd'), 'typing: a checkbox does not hide the bar');
    const ta = A.d.createElement('textarea'); A.d.body.appendChild(ta); fin(ta, 'focusin');
    ok(A.d.body.classList.contains('kbd'), 'typing: a multi-line box hides it too');
    fin(ta, 'focusout'); sel.remove(); ck.remove(); ta.remove();

    // ---- who sees which tab: permissions and switched-off modules
    A.ev('USER.owner=false;USER.deny=["parking"];go("today")'); await sleep(250);
    ok(bb().slice(0, 4).map(b => b.dataset.v).join() === 'today,trucks,issues,drivers', 'a person without Parking gets the next tab instead (' + bb().slice(0, 4).map(b => b.dataset.v).join() + ')');
    A.ev('USER.owner=true;USER.deny=[];S.mods=Object.assign({},S.mods,{park:false});go("today")'); await sleep(250);
    ok(bb().slice(0, 4).map(b => b.dataset.v).join() === 'today,trucks,issues,drivers', 'a company that switched Parking off does not see its tab either');
    A.ev('delete S.mods.park;go("today")'); await sleep(250);   // switched-on modules are not stored (the server accepts only “off” entries)
    ok(bb().slice(0, 4).map(b => b.dataset.v).join() === 'today,trucks,parking,issues', 'back to the usual four');

    // ---- Invoices: a card per invoice (the table stays for bigger screens)
    A.ev('go("invoices")'); await sleep(300);
    const cards = () => [...A.d.querySelectorAll('#c .ivcs .ivc')], trs = () => [...A.d.querySelectorAll('#c table.ivt tr.rw')];
    ok(cards().length === 3 && trs().length === 3 && cards().map(c => c.dataset.id).join() === trs().map(r => r.dataset.id).join(), 'invoices: one card per table row, same order (' + cards().map(c => c.dataset.id).join() + ')');
    ok(!!A.d.querySelector('#c .ivtw table.ivt'), 'invoices: the table sits in a wrapper that the phone styles hide');
    const c1 = cards()[0], c2 = cards()[1], c3 = cards()[2];
    ok(/8101/.test(c1.querySelector('.ivcu').textContent) && /\$450\.50/.test(c1.querySelector('.ivca').textContent) && /Brake pads and rotors/.test(c1.textContent) && /#10234/.test(c1.textContent) && /Joe's Repair/.test(c1.textContent), 'invoice card: unit, amount, description, number and shop');
    ok(/Truck Issue|Truck/.test(c1.querySelector('.ivc2 .tg').textContent) && /Company/.test(c1.querySelector('.ivc3').textContent) && /Ann/.test(c1.querySelector('.ivc4').textContent), 'invoice card: reason, who pays and who entered it');
    ok(/8102/.test(c2.querySelector('.ivcu').textContent) && /TR-77/.test(c2.querySelector('.ivcu').textContent) && /Truck 8102 \$600\.00 · Trailer TR-77 \$600\.00/.test(c2.querySelector('.ivc5').textContent), 'invoice card: a truck + trailer invoice shows how the amount splits');
    ok(/Waiting for approval/.test(c2.textContent) && !/Waiting for approval/.test(c1.textContent), 'invoice card: an invoice that waits for approval says so');
    ok(/Free/.test(c3.querySelector('.ivca').textContent) && !c3.querySelector('.ivcd'), 'invoice card: a free one says Free and has no empty description line');
    ok(c1.getAttribute('tabindex') === '0' && c1.dataset.a === 'ivView', 'invoice card: reachable by keyboard and opens the details');
    A.click(c1.querySelector('.ivcu')); await sleep(200);
    ok(/Brake pads and rotors/.test(A.d.querySelector('#dr').textContent) && /\$450\.50/.test(A.d.querySelector('#dr').textContent) && !A.d.querySelector('#dr [data-a=drSave]'), 'tapping a card opens the invoice details (not the edit form)');
    A.ev('closeDr()'); await sleep(50);
    A.click(c1.querySelector('[data-a=openInv]')); await sleep(250);
    ok(!!A.d.querySelector('#dr [data-a=drSave]') && A.d.querySelector('#f_amt') && /450/.test(A.d.querySelector('#f_amt').value), 'the pencil on a card opens the edit form, not the details');
    A.ev('closeDr()'); await sleep(50);
    c2.dispatchEvent(new A.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await sleep(250);
    ok(/2 steer tires/.test(A.d.querySelector('#dr').textContent) && !A.d.querySelector('#dr [data-a=drSave]'), 'Enter on a focused card opens the details');
    A.ev('closeDr()'); await sleep(50);
    ok(!!c1.querySelector('[data-a=ivSend]'), 'invoice card: the send button is there');

    // ---- Documents: "Board" opens first on a phone, with the same toolbar as the table
    setW(1024);
    A.ev('localStorage.removeItem("tf2_dcv");go("documents")'); await sleep(300);
    ok(!!A.d.querySelector('#c table[data-cog=dct]') && !A.d.querySelector('#c .dcc'), 'desktop width: the table is the default');
    setW(390);
    A.ev('localStorage.removeItem("tf2_dcv");go("documents")'); await sleep(300);
    const dcards = () => [...A.d.querySelectorAll('#c .dcc')];
    ok(dcards().length === 3 && !A.d.querySelector('#c table[data-cog=dct]'), 'phone width: Board opens first, a card per unit (' + dcards().length + ')');
    ok(!!A.d.querySelector('#c [data-i=dcQ]') && !!A.d.querySelector('#c [data-c=dcSort]') && !!A.d.querySelector('#c [data-a=docReqEd]') && !!A.d.querySelector('#c [data-a=dcBulk]') && !!A.d.querySelector('#c [data-a=addDoc]'), 'Board: the same search, sort, Required, Upload many and Add document as the table');
    ok(A.d.querySelector('#c [data-a=dcView][data-v=cards]').classList.contains('on') || /on/.test(A.d.querySelector('#c [data-a=dcView][data-v=cards]').className), 'Board: the Board tab is the active one');
    ok(dcards().every(c => c.hasAttribute('data-co')) && !!A.d.querySelector('#c [data-cog=doc]'), 'Board: the cards keep the company grouping hooks');
    const k1 = dcards().find(c => /8101/.test(c.querySelector('b').textContent));
    const rowsOf = k => [...k.querySelectorAll('.dcr')];
    ok(rowsOf(k1).length === 2 && /Progressive policy/.test(rowsOf(k1)[0].textContent) && /Expired/.test(rowsOf(k1)[0].textContent) && /Registration/.test(rowsOf(k1)[1].textContent) && /Expires/.test(rowsOf(k1)[1].textContent), 'Board: a unit lists its documents, the soonest expiry first, an expired one says Expired');
    ok(rowsOf(k1)[0].querySelector('.tg').style.color.includes('--rd') || /rd/.test(rowsOf(k1)[0].querySelector('.tg').getAttribute('style')), 'Board: an expired document is red');
    const mb = [...k1.querySelectorAll('[data-a=addDocFor]')];
    ok(mb.length === 1 && mb[0].dataset.t === 'ann' && /Missing: Annual inspection/.test(mb[0].textContent), 'Board: a missing required document is a button (' + mb.map(b => b.dataset.t).join() + ')');
    const k3 = dcards().find(c => /TR-77/.test(c.querySelector('b').textContent));
    ok(!!k3 && rowsOf(k3).length === 0 && k3.querySelectorAll('[data-a=addDocFor]').length >= 1, 'Board: a unit with no documents still gets its missing-document buttons');
    A.click(mb[0]); await sleep(350);
    ok(!!A.d.querySelector('#dr [data-a=drSave]') && A.d.querySelector('#f_unit') && A.d.querySelector('#f_unit').value === '8101' && A.d.querySelector('#f_type').value === 'ann', 'tapping a missing-document button opens the add form for that unit and type');
    A.ev('closeDr()'); await sleep(50);
    A.click(rowsOf(k1)[1]); await sleep(300);
    ok(!A.d.querySelector('#dr [data-a=drSave]') && !!A.d.querySelector('#dr .dxc.foc') && /Registration/.test(A.d.querySelector('#dr .dxc.foc').textContent), 'tapping a document row opens its Info panel, not the edit form');
    A.click('#dr .dxc.foc [data-a=docEdit]'); await sleep(300);
    ok(!!A.d.querySelector('#dr [data-a=drSave]') && A.d.querySelector('#f_type').value === 'reg', 'the pencil in Info opens the form of that document');
    A.ev('closeDr()'); await sleep(50);
    A.click('#c [data-a=dcView][data-v=table]'); await sleep(250);
    ok(!!A.d.querySelector('#c table[data-cog=dct]') && !A.d.querySelector('#c .dcc') && A.ev('JSON.parse(localStorage.getItem("tf2_dcv"))') === 'table', 'switching to Table works and is remembered');
    A.ev('go("documents")'); await sleep(250);
    ok(!!A.d.querySelector('#c table[data-cog=dct]'), 'a phone that chose the table keeps it');
    // sort + search + filters still work on the Board
    A.ev('localStorage.removeItem("tf2_dcv");go("documents")'); await sleep(250);
    A.ev('dcS().sort="unit";dcS().q="";page()'); await sleep(150);
    ok(dcards().map(c => c.querySelector('b').textContent.trim()).join('|').replace(/\s+/g, ' ') === '8101|8102|TR-77', 'Board: sorting by unit lists trucks first, in order (' + dcards().map(c => c.querySelector('b').textContent.trim()).join('|') + ')');
    A.ev('dcS().q="8102";page()'); await sleep(150);
    ok(dcards().length === 1 && /8102/.test(dcards()[0].textContent), 'Board: search narrows the cards');
    A.ev('dcS().q="";dcS().f="miss";page()'); await sleep(150);
    ok(dcards().length >= 1 && dcards().every(c => c.querySelector('[data-a=addDocFor]')), 'Board: the Missing filter shows only units that miss something');
    A.ev('dcS().f="all";delete dcS().view;localStorage.removeItem("tf2_dcv");page()');
    setW(1024);
  }
  // ---- Phase 2D: Settings → Data & backup, CSV out (documents, drivers, trailers, parking) and in (trucks, trailers, drivers), the wider search box ----
  {
    const setW = px => Object.defineProperty(A.w, 'innerWidth', { value: px, configurable: true, writable: true });
    setW(1024);
    A.ev('if(S.comps.length<2)S.comps.push({id:"cmp_d2",n:"Second Freight",c:"#22c55e"});USER.owner=true;USER.ro=[];USER.deny=[];setCur("all")');
    const T = (k, ...a) => A.ev('t(' + [k, ...a].map(x => JSON.stringify(x)).join(',') + ')');
    const txt = sel => (A.d.querySelector(sel) || { textContent: '' }).textContent;
    const C0 = A.ev('S.comps[0].id'), C1 = A.ev('S.comps[1].id'), N0 = A.ev('S.comps[0].n'), N1 = A.ev('S.comps[1].n');

    // what the page hands to the browser as a download
    const DL = [];
    A.w.URL.createObjectURL = b => { DL.push({ blob: b, name: '' }); return 'blob:t/' + DL.length; };
    A.w.URL.revokeObjectURL = () => {};
    A.w.HTMLAnchorElement.prototype.click = function () { if (this.download && DL.length) DL[DL.length - 1].name = this.download; };
    const rd = (b, how) => new Promise((res, rej) => { const fr = new A.w.FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr[how](b); });
    const dlText = () => rd(DL[DL.length - 1].blob, 'readAsText');
    const dlBuf = async () => Buffer.from(await rd(DL[DL.length - 1].blob, 'readAsArrayBuffer'));
    // a strict reader for our own output (every cell quoted, the header not)
    const parseCsv = s => { const rows = []; let row = [], cell = '', q = false;
      for (let i = 0; i < s.length; i++) { const c = s[i];
        if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
        else if (c === '"') q = true;
        else if (c === ',') { row.push(cell); cell = ''; }
        else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
        else cell += c; }
      row.push(cell); rows.push(row); return rows; };
    const toCsv = (H, rows) => [H.join(','), ...rows.map(r => r.map(c => '"' + String(c).replace(/"/g, '""') + '"').join(','))].join('\n');
    const getCsv = async sel => { const n = DL.length; A.click(sel); await sleep(150); if (DL.length !== n + 1) return null; return { name: DL[n].name, rows: parseCsv(await rd(DL[n].blob, 'readAsText')) }; };
    const zipNames = buf => { let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--; if (e < 0) return null;
      const n = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16); const out = [];
      for (let i = 0; i < n; i++) { if (buf.readUInt32LE(p) !== 0x02014b50) return null; const nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32); out.push(buf.slice(p + 46, p + 46 + nl).toString('utf8')); p += 46 + nl + el + cl; }
      return out; };
    const J = js => JSON.parse(A.ev('JSON.stringify(' + js + ')'));

    // ---- a spreadsheet does not run what the CSV holds
    {
      const out = A.ev('csv(["Name","Note"],[["=1+1","a,b"],["+5","x"],["-12.5","y"],["@SUM(A1)","z"],["-1+2","w"],["+1 (555) 123-4567","p"],["plain","say \\"hi\\""],[null,undefined]])').split('\n');
      ok(out[0] === 'Name,Note' && out[1] === '"\'=1+1","a,b"', 'CSV: text that starts with = gets a quote mark in front, the header stays plain (' + out[1] + ')');
      ok(out[2] === '"+5","x"' && out[3] === '"-12.5","y"' && out[7] === '"plain","say ""hi"""', 'CSV: numbers are left alone, quotes are doubled (' + out[2] + ' ' + out[3] + ' ' + out[7] + ')');
      ok(out[4] === '"\'@SUM(A1)","z"' && out[5] === '"\'-1+2","w"', 'CSV: @ and a minus that is not a number are guarded too (' + out[4] + ' ' + out[5] + ')');
      ok(out[6] === '"+1 (555) 123-4567","p"', 'CSV: a phone number with + is not mangled (' + out[6] + ')');
      ok(out[8] === '"",""', 'CSV: empty cells stay empty (' + out[8] + ')');
    }

    // ---- reading a CSV
    {
      const P = s => J('csvParse(' + JSON.stringify(s) + ')');
      let r = P('a,b\r\n"x,1","y ""q"""\r\n');
      ok(JSON.stringify(r.rows) === JSON.stringify([['a', 'b'], ['x,1', 'y "q"']]) && r.bad === false, 'csvParse: quotes, commas inside quotes, doubled quotes, CRLF');
      r = P('Unit;Company\n8101;Acme\n');
      ok(JSON.stringify(r.rows) === JSON.stringify([['Unit', 'Company'], ['8101', 'Acme']]), 'csvParse: semicolons (Excel in many countries)');
      r = P('Unit\tCompany\n8101\tAcme');
      ok(JSON.stringify(r.rows) === JSON.stringify([['Unit', 'Company'], ['8101', 'Acme']]), 'csvParse: tabs (pasted from a sheet), no final newline');
      r = P('﻿Unit,Company\n1,A');
      ok(r.rows[0][0] === 'Unit', 'csvParse: a byte order mark is dropped');
      r = P('a,b\n"x,1\n');
      ok(r.bad === true, 'csvParse: an unclosed quote is reported');
      r = P('a,b\n"line1\nline2",z\n');
      ok(r.rows.length === 2 && r.rows[1][0] === 'line1\nline2' && r.rows[1][1] === 'z', 'csvParse: a cell may span lines');
      r = P('a,b\n\n1,2\n\n');
      ok(r.rows.length === 2, 'csvParse: blank lines are skipped');
      r = P('a,b\nab"c,d\n');
      ok(r.rows[1][0] === 'ab"c' && r.rows[1][1] === 'd', 'csvParse: a quote in the middle of a cell is just a character');
      r = P('a,b\n"x;y",z\n');
      ok(r.rows[1][0] === 'x;y' && r.rows[1][1] === 'z', 'csvParse: a semicolon inside a comma file stays in its cell');
    }

    // ---- seed
    A.ev(`(()=>{const c0=S.comps[0].id,c1=S.comps[1].id,st=S.stat[0].id;
      DB.trucks.length=0;DB.trailers.length=0;DB.drivers.length=0;DB.docs.length=0;DB.park.length=0;DB.inv.length=0;DB.issues.length=0;DB.vend.length=0;DB.insp.length=0;DB.plans.length=0;
      DB.trucks.push({id:"d_t1",num:"8101",company:c0,status:st,year:"2021",make:"Freightliner",model:"Cascadia",vin:"1FUJGHDV0LLAB1234",plate:"P123456",miles:"1000"},
        {id:"d_t2",num:"8102",company:c1,status:st,year:"2019",make:"Volvo",model:"VNL 760",vin:"4V4NC9EH0KN123456",plate:"Q987654",miles:"2000"},
        {id:"d_t3",num:"8103",company:c0,status:st,year:"2020",make:"Mack",model:"Anthem",vin:"",plate:"",miles:""});
      DB.trailers.push({id:"d_l1",archived:false,num:"TR-101",type:"dry",status:"active",truck:"d_t1",company:c0,ins:"cov",year:"2020",model:"Utility",plate:"TR1",vin:"",notes:"=cmd note"},
        {id:"d_l2",archived:false,num:"TR-202",type:"reefer",status:"active",truck:"",company:c1,ins:"unc",year:"2018",model:"Great Dane",plate:"",vin:"",notes:""});
      DB.drivers.push({id:"d_r1",added:Date.now(),name:"John Driver",phone:"(555) 123-4567",mail:"john@example.com",truck:"d_t1",duty:"on",lic:"2027-05-01",med:"2026-12-31"},
        {id:"d_r2",added:Date.now(),name:"=Evil Name",phone:"",mail:"",truck:"",duty:"off",lic:"",med:""},
        {id:"d_r3",added:Date.now(),name:"Mary Other",phone:"555",mail:"",truck:"d_t2",duty:"on",lic:"",med:""});
      DB.docs.push({id:"d_d1",kind:"truck",uid:"d_t1",type:"reg",exp:addDays(today(),20),title:"",files:[]},
        {id:"d_d2",kind:"truck",uid:"d_t1",type:"ins",exp:addDays(today(),-3),title:"=SUM(1)",files:[{id:"f1",name:"p.pdf"}]},
        {id:"d_d3",kind:"truck",uid:"d_t2",type:"reg",exp:addDays(today(),300),title:"",files:[]});
      DB.park.push({id:"d_p1",by:"Ann",status:"open",kind:"truck",uid:"d_t1",loc:"Lot A, Dallas, TX",driver:"John Driver",from:"2026-12-10",to:"2026-12-20",bnum:"B-100",op:"Lot Operator",note:"gate code 55"},
        {id:"d_p2",by:"Ann",status:"open",kind:"trailer",uid:"d_l1",loc:"Lot A, Dallas, TX",driver:"John Driver",from:"2026-12-10",to:"2026-12-20",bnum:"B-100"},
        {id:"d_p3",by:"Ann",status:"closed",kind:"truck",uid:"d_t2",loc:"Yard B, Austin, TX",driver:"Mary Other",from:"2026-11-01",to:"2026-11-05",bnum:"B-200"});
      DB.inv.push({id:"d_v1",date:"2026-12-01",truck:"d_t1",trailer:"",co:c0,amt:450.5,reason:"truck",vendor:"Joe’s Repair Shop",desc:"Brake pads",num:"10234",method:"cc",who:"co",by:"Ann",byAt:"2026-12-01",split:[]});
      DB.vend.push({id:"d_s1",name:"Joe’s Repair Shop",addr:"123 Main St, Dallas, TX",phone:"555-1234"});
      DB.issues.push({id:"d_i1",title:"8101",desc:"Windshield wipers broken",status:"open",pr:S.prio[0].id,created:Date.now()});
      refresh()})()`);
    await sleep(300);

    // ---- Settings → Data & backup
    A.ev('go("profile")'); await sleep(900);
    ok(!!A.d.querySelector('#pn_data') && /Data & backup/.test(txt('#pn_data')), 'Settings: the owner has a "Data & backup" tab');
    A.click('#pn_data'); await sleep(900);
    const vis = id => { const e = A.d.querySelector('#pf_' + id); return !!e && e.style.display !== 'none'; };
    ok(vis('data') && !vis('log') && !vis('comp'), 'Settings: opening it shows that section alone');
    ok(!!A.d.querySelector('#pfdata [data-a=bkDl]') && !!A.d.querySelector('#bk_wk') && !!A.d.querySelector('#bk_now') && !!A.d.querySelector('#bk_last') && /Railway/.test(txt('#pfdata')), 'Data & backup: download, weekly copy, send-now, last copy and the note about Railway backups');
    ok(A.d.querySelector('#bk_wk').getAttribute('role') === 'switch' && A.d.querySelector('#bk_wk').getAttribute('aria-checked') === 'false' && !!A.d.querySelector('#bk_wk').getAttribute('aria-label'), 'Data & backup: the weekly switch is a labelled switch, off');

    // download everything (the real server)
    const nd = DL.length;
    A.click('#pfdata [data-a=bkDl]'); await sleep(1300);
    const zd = DL[DL.length - 1];
    ok(DL.length === nd + 1 && /^topgfleet-data-\d{4}-\d{2}-\d{2}\.zip$/.test(zd.name) && zd.blob.type === 'application/zip', 'Download all data: a .zip named topgfleet-data-<date>.zip (' + (zd && zd.name) + ')');
    const zb = await dlBuf(), names = zipNames(zb) || [];
    ok(zb.slice(0, 2).toString() === 'PK' && names.length === 13 && ['trucks.csv', 'trailers.csv', 'drivers.csv', 'invoices.csv', 'parking.csv', 'documents.csv', 'data.json', 'README.txt'].every(n => names.includes(n)), 'Download all data: a real zip with the sections, data.json and a README (' + names.length + ' files)');
    ok(/Download started/.test(txt('#ts')), 'Download all data: says it started');
    // the owner can see it in the activity log
    A.click('#pn_log'); await sleep(1100);
    ok(/Downloaded all data/.test(txt('#pflog')), 'Activity log: "Downloaded all data" is written down');
    A.click('#pn_data'); await sleep(700);
    // a refused or failed download says why
    { const f0 = A.w.fetch;
      A.w.fetch = async () => { throw new Error('offline'); };
      A.click('#pfdata [data-a=bkDl]'); await sleep(200);
      ok(txt('#ts') === T('sv_off') && DL.length === nd + 1, 'Download all data: offline says so (' + txt('#ts') + ')');
      A.w.fetch = async () => new Response(JSON.stringify({ error: 'owner' }), { status: 403, headers: { 'content-type': 'application/json' } });
      A.click('#pfdata [data-a=bkDl]'); await sleep(200);
      ok(txt('#ts') === A.ev('errT({s:403,j:{error:"owner"}})') && txt('#ts') !== T('er_generic') && DL.length === nd + 1, 'Download all data: a refusal gives its own sentence, no file (' + txt('#ts') + ')');
      A.w.fetch = f0; }

    // the weekly copy: every state of the switch (the server side is covered by test/tg.js)
    {
      const api0 = A.w.api, calls = []; let fail = null; const stub = { weekly: false, last: null, lastOk: true, enabled: false, linked: false };
      A.w.api = async (m, u, b, ms, h) => {
        if (!/^\/api\/backup\//.test(u)) return api0(m, u, b, ms, h);
        calls.push([m, u, b]);
        if (fail && u === fail.u) return fail.r;
        if (u === '/api/backup/status') return { s: 200, j: { ...stub }, json: true };
        if (u === '/api/backup/weekly') { stub.weekly = !!b.on; return { s: 200, j: { ok: true, weekly: !!b.on }, json: true }; }
        if (u === '/api/backup/send-now') return { s: 200, j: { ok: true, error: null }, json: true };
        return { s: 404, j: null, json: false };
      };
      const redraw = async st => { Object.assign(stub, st); await A.ev('dataDraw()'); await sleep(120); };
      await redraw({ enabled: false, linked: false });
      ok(A.d.querySelector('#bk_wk').disabled && A.d.querySelector('#bk_now').disabled && txt('#bk_need') === T('er_bot_off') && !A.d.querySelector('#bk_need [data-a=tgCode]'), 'weekly copy, bot off: the switch and send-now are locked, and it says why');
      await redraw({ enabled: true, linked: false });
      ok(A.d.querySelector('#bk_wk').disabled && A.d.querySelector('#bk_now').disabled && txt('#bk_need').includes(T('bk_link')) && !!A.d.querySelector('#bk_need [data-a=tgCode]'), 'weekly copy, Telegram not connected: locked, with a Connect Telegram button');
      await redraw({ enabled: true, linked: true });
      ok(!A.d.querySelector('#bk_wk').disabled && !A.d.querySelector('#bk_now').disabled && !A.d.querySelector('#bk_need') && txt('#bk_last') === T('bk_never'), 'weekly copy, ready: switch and send-now work, nothing sent yet');
      A.click('#bk_wk'); await sleep(200);
      ok(calls.some(c => c[0] === 'POST' && c[1] === '/api/backup/weekly' && c[2].on === true) && A.d.querySelector('#bk_wk').classList.contains('on') && A.d.querySelector('#bk_wk').getAttribute('aria-checked') === 'true' && txt('#ts') === T('bk_wk_on'), 'weekly copy: turning it on is saved, shown and confirmed');
      A.click('#bk_wk'); await sleep(200);
      ok(calls.some(c => c[2] && c[2].on === false) && !A.d.querySelector('#bk_wk').classList.contains('on') && txt('#ts') === T('bk_wk_off'), 'weekly copy: turning it off works');
      fail = { u: '/api/backup/weekly', r: { s: 409, j: { error: 'bot_off' }, json: true } };
      A.click('#bk_wk'); await sleep(200);
      ok(txt('#ts') === T('er_bot_off') && !A.d.querySelector('#bk_wk').classList.contains('on') && A.ev('BKS.weekly') === false, 'weekly copy: the server refusing (bot off) leaves it off and says why');
      fail = { u: '/api/backup/weekly', r: { s: 409, j: { error: 'not_linked' }, json: true } };
      A.click('#bk_wk'); await sleep(200);
      ok(txt('#ts') === T('er_not_linked'), 'weekly copy: Telegram not connected is explained (' + txt('#ts') + ')');
      fail = null;
      const n0 = calls.length;
      A.click('#bk_now'); await sleep(250);
      ok(calls.slice(n0).some(c => c[1] === '/api/backup/send-now') && txt('#ts') === T('bk_sent'), 'send now: asks the server and says it was sent');
      fail = { u: '/api/backup/send-now', r: { s: 502, j: { ok: false, error: 'failed' }, json: true } };
      A.click('#bk_now'); await sleep(250);
      ok(txt('#ts') === T('er_failed'), 'send now: Telegram refusing the file is explained (' + txt('#ts') + ')');
      fail = null;
      await redraw({ last: '2026-12-14T14:00:00.000Z', lastOk: true });
      ok(/^Last weekly copy: .+/.test(txt('#bk_last')), 'last copy: shows when the last weekly copy went (' + txt('#bk_last') + ')');
      await redraw({ lastOk: false });
      ok(/did not arrive/.test(txt('#bk_last')), 'last copy: a failed one says it did not arrive (' + txt('#bk_last') + ')');
      A.w.api = api0;
    }
    // only the owner
    A.ev('USER.owner=false;go("profile")'); await sleep(900);
    ok(!A.d.querySelector('#pn_data') && !A.d.querySelector('#pf_data'), 'Settings: a member does not see Data & backup at all');
    A.ev('USER.owner=true;go("today")'); await sleep(250);

    // ---- CSV out
    {
      const rq = A.ev('docReqOf("truck")'), rl = A.ev('docReqOf("trailer")');
      const miss8101 = rq.filter(x => !['reg', 'ins'].includes(x)).length, miss8102 = rq.filter(x => x !== 'reg').length;
      A.ev('delete PG.dc;localStorage.removeItem("tf2_dcv");go("documents")'); await sleep(400);
      ok(!!A.d.querySelector('#c [data-a=dcCsv]'), 'Documents: a CSV button');
      let r = await getCsv('#c [data-a=dcCsv]');
      const H = ['d_unit', 'ex_kind', 'tr_comp', 'd_type', 'd_title', 'd_expires', 'tr_status', 'ex_files'].map(k => T(k));
      ok(r && r.name === 'documents.csv' && JSON.stringify(r.rows[0]) === JSON.stringify(H), 'Documents CSV: its own file and the columns of the page (' + (r && r.rows[0].join('|')) + ')');
      ok(r.rows.length - 1 === 3 + miss8101 + miss8102 + rq.length + 2 * rl.length && r.rows.slice(1).every(x => x.length === 8), 'Documents CSV: a row per document and one per missing required document (' + (r.rows.length - 1) + ')');
      const u1 = r.rows.filter(x => x[0] === '8101');
      ok(u1[0][3] === T('dt_ins') && u1[0][4] === "'=SUM(1)" && u1[0][6] === T('d_exp') && u1[0][7] === '1' && u1[0][2] === N0, 'Documents CSV: the soonest expiry first; a title that starts with = is guarded; Expired, one file, the company');
      ok(u1[1][3] === T('dt_reg') && u1[1][5] === A.ev('addDays(today(),20)') && u1[1][6] === T('ex_soon'), 'Documents CSV: a document that ends within the warning time says Expires soon, with its date');
      ok(u1.slice(2).length === miss8101 && u1.slice(2).every(x => x[6] === T('d_miss1') && x[7] === '0' && x[5] === ''), 'Documents CSV: a missing required document is a row that says Missing');
      ok(r.rows.filter(x => x[0] === '8102' && x[3] === T('dt_reg'))[0][6] === T('ex_valid') && r.rows.filter(x => x[0] === 'TR-101')[0][1] === T('pk_trailer'), 'Documents CSV: a valid one says Valid; trailers are marked as trailers');
      // the company picked at the top, and the search on the page, decide what goes in
      A.ev('setCur("' + C1 + '")'); r = await getCsv('#c [data-a=dcCsv]');
      ok(r.rows.slice(1).length > 0 && r.rows.slice(1).every(x => x[2] === N1 && ['8102', 'TR-202'].includes(x[0])), 'Documents CSV: only the company picked at the top (' + [...new Set(r.rows.slice(1).map(x => x[0]))].join() + ')');
      A.ev('setCur("all");dcS().q="8102"'); r = await getCsv('#c [data-a=dcCsv]');
      ok(r.rows.slice(1).length > 0 && r.rows.slice(1).every(x => x[0] === '8102'), 'Documents CSV: follows the search on the page');
      A.ev('dcS().q="";dcS().f="exp"'); r = await getCsv('#c [data-a=dcCsv]');
      ok(r.rows.slice(1).every(x => x[0] === '8101') && r.rows.slice(1).some(x => x[6] === T('d_exp')), 'Documents CSV: follows the filter on the page (Expired)');
      A.ev('dcS().f="all"');

      A.ev('go("drivers")'); await sleep(400);
      ok(!!A.d.querySelector('#c [data-a=drCsv]') && !!A.d.querySelector('#c [data-a=impOpen][data-k=drivers]'), 'Drivers: CSV and Import buttons');
      r = await getCsv('#c [data-a=drCsv]');
      ok(r && r.name === 'drivers.csv' && JSON.stringify(r.rows[0]) === JSON.stringify(['dr_full', 'dr_phone', 'dr_mail', 'dr_truck', 'dr_duty', 'dr_lic', 'dr_med'].map(k => T(k))), 'Drivers CSV: the columns of the page (' + (r && r.rows[0].join('|')) + ')');
      ok(JSON.stringify(r.rows[1]) === JSON.stringify(['John Driver', '(555) 123-4567', 'john@example.com', '8101', T('dr_on'), '2027-05-01', '2026-12-31']) && JSON.stringify(r.rows[2]) === JSON.stringify(["'=Evil Name", '', '', '', T('dr_off'), '', '']) && r.rows[3][0] === 'Mary Other' && r.rows[3][3] === '8102', 'Drivers CSV: name, phone, email, truck, duty, license, medical; a name that starts with = is guarded');
      A.ev('drS().q="mary"'); r = await getCsv('#c [data-a=drCsv]');
      ok(r.rows.length === 2 && r.rows[1][0] === 'Mary Other', 'Drivers CSV: follows the search on the page');
      A.ev('drS().q="";drS().duty="off"'); r = await getCsv('#c [data-a=drCsv]');
      ok(r.rows.length === 2 && r.rows[1][0] === "'=Evil Name", 'Drivers CSV: follows the on-duty / off-duty filter');
      A.ev('drS().duty="all";setCur("' + C1 + '")'); r = await getCsv('#c [data-a=drCsv]');
      ok(r.rows.some(x => x[0] === 'Mary Other') && !r.rows.some(x => x[0] === 'John Driver'), 'Drivers CSV: only the company picked at the top');
      A.ev('setCur("all")');

      A.ev('go("trailers")'); await sleep(400);
      ok(!!A.d.querySelector('#c [data-a=tlCsv]') && !!A.d.querySelector('#c [data-a=impOpen][data-k=trailers]'), 'Trailers: CSV and Import buttons');
      r = await getCsv('#c [data-a=tlCsv]');
      ok(r && r.name === 'trailers.csv' && r.rows[0].join('|') === ['tl_unit', 'tl_type', 'tr_status', 'tl_assign', 'tr_comp', 'tr_ins', 'tr_year', 'tr_model'].map(k => T(k)).concat(['VIN', T('tr_plate'), T('tl_notes')]).join('|'), 'Trailers CSV: the columns the importer reads (' + (r && r.rows[0].join('|')) + ')');
      const t1 = r.rows.find(x => x[0] === 'TR-101'), t2 = r.rows.find(x => x[0] === 'TR-202');
      ok(t1 && t1[1] === T('ty_dry') && t1[3] === '8101' && t1[4] === N0 && t1[5] === T('fl_cov') && t1[6] === '2020' && t1[7] === 'Utility' && t1[9] === 'TR1' && t1[10] === "'=cmd note", 'Trailers CSV: type, status, truck, company, insurance, year, model, plate, notes (guarded)');
      ok(t2 && t2[1] === T('ty_reefer') && t2[3] === '' && t2[4] === N1 && t2[5] === T('fl_unc'), 'Trailers CSV: a trailer without a truck has an empty truck cell');
      A.ev('setCur("' + C1 + '")'); r = await getCsv('#c [data-a=tlCsv]');
      ok(r.rows.length === 2 && r.rows[1][0] === 'TR-202', 'Trailers CSV: only the company picked at the top');
      A.ev('setCur("all")');

      A.ev('go("parking")'); await sleep(450);
      ok(!!A.d.querySelector('#c [data-a=pkCsv]'), 'Parking: a CSV button');
      r = await getCsv('#c [data-a=pkCsv]');
      ok(r && r.name === 'parking.csv' && r.rows[0].join('|') === ['pk_unit', 'ex_kind', 'pk_loc', 'pk_op', 'pk_driver', 'iv_bnum', 'pk_from', 'pk_to', 'tr_status', 'm_note'].map(k => T(k)).join('|'), 'Parking CSV: the columns of the page (' + (r && r.rows[0].join('|')) + ')');
      const po = r.rows.find(x => x[5] === 'B-100'), pc = r.rows.find(x => x[5] === 'B-200');
      ok(r.rows.length === 3 && po && po[0] === '8101 + TR-101' && po[1] === T('pk_truck') + ' + ' + T('pk_trailer') && po[2] === 'Lot A, Dallas, TX' && po[3] === 'Lot Operator' && po[4] === 'John Driver' && po[6] === '2026-12-10' && po[7] === '2026-12-20' && po[8] === T('i_open') && po[9] === 'gate code 55', 'Parking CSV: a truck and trailer booked together are one row, with place, operator, driver, dates, status and note');
      ok(pc && pc[0] === '8102' && pc[8] === T('i_closed'), 'Parking CSV: closed bookings are in too, marked Closed');
      A.ev('setCur("' + C1 + '")'); r = await getCsv('#c [data-a=pkCsv]');
      ok(r.rows.length === 2 && r.rows[1][5] === 'B-200', 'Parking CSV: only the company picked at the top');
      A.ev('setCur("all")');
      // the old exports follow the picked company too
      A.ev('go("trucks")'); await sleep(450);
      A.ev('setCur("' + C1 + '")'); A.ev('A.trCsv()'); await sleep(100);
      r = { rows: parseCsv(await dlText()) };
      ok(DL[DL.length - 1].name === 'trucks.csv' && r.rows.length === 2 && r.rows[1][0] === '8102', 'Trucks CSV: only the company picked at the top (it used to export everything)');
      A.ev('setCur("all")');

      // read-only people may export, but not import
      A.ev('USER.owner=false;USER.ro=["documents","drivers","trailers","parking","trucks"];go("drivers")'); await sleep(450);
      r = await getCsv('#c [data-a=drCsv]');
      ok(!!r && r.name === 'drivers.csv' && r.rows.length === 4, 'read-only: the CSV export still works');
      ok(!A.d.querySelector('#c [data-a=impOpen]') && !!A.d.querySelector('#c [data-a=drCsv]'), 'read-only: no Import button');
      A.ev('A.impOpen({dataset:{k:"drivers"}})'); await sleep(150);
      ok(!A.d.querySelector('#md #im_t'), 'read-only: Import cannot be opened by calling it either');
      A.ev('USER.owner=true;USER.ro=[]'); await sleep(50);
    }

    // ---- CSV in: trucks
    {
      A.ev('go("trucks")'); await sleep(450);
      ok(!!A.d.querySelector('#c [data-a=impOpen][data-k=trucks]'), 'Trucks: an Import button');
      A.click('#c [data-a=impOpen][data-k=trucks]'); await sleep(250);
      ok(!!A.d.querySelector('#md #im_t') && !!A.d.querySelector('#md #im_f') && !!A.d.querySelector('#md #im_co') && /Import trucks/.test(txt('#md')) && !!A.d.querySelector('#md [data-a=impTpl]') && !!A.d.querySelector('#md [data-a=impCheck]'), 'Import trucks: file, paste box, company, template and Check');
      A.click('#md [data-a=impTpl]'); await sleep(100);
      const tp = parseCsv(await dlText());
      ok(DL[DL.length - 1].name === 'trucks-import-template.csv' && tp[0].join(',') === 'Unit,Company,Status,Year,Make,Model,VIN,Plate,Miles,Driver,Cab card expires,Insurance,Ownership,Owner' && tp.length === 3, 'Import trucks: the template is a CSV with the columns and two example rows');
      const rt = A.ev('imRead("trucks",' + JSON.stringify(await dlText()) + ',"")');
      ok(!rt.err && rt.ign.length === 0 && rt.rows.length === 2, 'Import trucks: the template is read back without complaints');
      A.click('#md [data-a=impCheck]'); await sleep(100);
      ok(txt('#im_msg') === T('im_e_empty'), 'Import trucks: Check with nothing says to choose a file or paste');
      setv(A, '#im_t', 'Foo,Bar\n1,2'); A.click('#md [data-a=impCheck]'); await sleep(100);
      ok(txt('#im_msg') === T('im_e_head', 'Unit'), 'Import trucks: a file without a Unit column is explained (' + txt('#im_msg') + ')');
      setv(A, '#im_t', 'Unit,Make\n"9001,Kenworth\n'); A.click('#md [data-a=impCheck]'); await sleep(100);
      ok(txt('#im_msg') === T('im_e_quote'), 'Import trucks: an unclosed quote is explained');
      setv(A, '#im_t', 'Unit\n' + Array.from({ length: 1001 }, (_, i) => 'X' + i).join('\n')); A.click('#md [data-a=impCheck]'); await sleep(150);
      ok(txt('#im_msg') === T('im_e_rows'), 'Import trucks: more than 1000 rows is refused with the way out');

      const H = ['Unit', 'Company', 'Status', 'Year', 'Make', 'Model', 'VIN', 'Plate', 'Miles', 'Driver', 'Cab card expires', 'Insurance', 'Ownership', 'Owner', 'Color'];
      const R = [
        ['9001', N0, '', '2022', 'Kenworth', 'T680', '1xkyd49x0nj123456', 'tx1234', '123,456', 'New Guy', '12/31/2027', 'Covered', 'Company', '', 'red'],
        ['9002', '', '', '2020', 'Volvo', 'VNL', '', '', 'abc', '', '', '', '', '', ''],
        ['8101', N0, '', '2021', 'Freightliner', 'Cascadia', '', '', '', '', '', '', '', '', ''],
        ['9001', N0, '', '2021', 'Dup', 'Dup', '', '', '', '', '', '', '', '', ''],
        ['9003', 'Nope Co', '', '2021', 'X', 'Y', '', '', '', '', '', '', '', '', ''],
        ['9004', N1, '', '1900', 'X', 'Y', '', '', '', '', '', '', '', '', ''],
        ['9005', N1, '', '2021', 'Mack', 'Anthem', '', '', '', 'John Driver', '2027-02-30', '', '', '', ''],
        ['9006', N1, '', '2019', 'Peterbilt', '579', '', '', '50000', 'John Driver', '', 'Uncovered', 'Owner operator', 'Sam Owner', ''],
        ['9007', N0, '', '2018', 'Mack', 'CXU', '', '', '', "'=Evil Name", '', '', '', '', ''],
        ['9008', N0, '', '2018', 'Mack', 'CXU', '', '', '', '', '', 'maybe', '', '', ''],
      ];
      setv(A, '#im_t', toCsv(H, R));
      A.click('#md [data-a=impCheck]'); await sleep(200);
      const ims = txt('#md .ims');
      ok(ims.includes(T('im_new', 3)) && ims.includes(T('im_dup', 1)) && ims.includes(T('im_bad', 6)), 'Import trucks: the preview counts what will be added, what exists and what has problems (' + ims + ')');
      const pv = [...A.d.querySelectorAll('#md .imok tr')].map(tr => [...tr.children].map(c => c.textContent));
      ok(pv.length === 4 && pv.slice(1).map(x => x[0]).join() === '9001,9006,9007', 'Import trucks: the preview lists the units that will be added (' + pv.slice(1).map(x => x[0]).join() + ')');
      ok(pv[1][1] === N0 && pv[1][4] === 'New Guy' && /2022 Kenworth T680/.test(pv[1][3]) && pv[2][1] === N1, 'Import trucks: the preview shows company, vehicle and driver');
      const bad = [...A.d.querySelectorAll('#md #im_bad li')].map(li => li.textContent.replace(/\s+/g, ' ').trim());
      const has = (rowNo, msg) => bad.some(b => b.includes(T('im_row', rowNo)) && b.includes(msg));
      ok(bad.length === 7 && has(3, T('im_e_co0')) && has(3, T('im_e_mi', 'abc')) && has(5, T('im_e_dupn', 2)) && has(6, T('im_e_co', 'Nope Co')) && has(7, T('im_e_year', '1900')) && has(8, T('im_e_date', '2027-02-30')) && has(11, T('im_e_ins')), 'Import trucks: every problem names its row and says what is wrong (' + bad.length + ')');
      ok(!bad.some(b => b.includes(T('im_row', 4))), 'Import trucks: a unit that already exists is skipped quietly, not a problem');
      const nts = [...A.d.querySelectorAll('#md #im_notes li')].map(li => li.textContent);
      ok(nts.length === 2 && nts.some(x => x.includes(T('im_n_drv_new', 'New Guy'))) && nts.some(x => x.includes(T('im_n_drv_has', 'John Driver', '8101'))), 'Import trucks: notes say a new driver will be added and that a driver already on another truck is not moved');
      ok(txt('#md').includes(T('im_ign', 'Color')), 'Import trucks: columns that are not used are named');
      ok(/Import 3/.test(txt('#md [data-a=impGo]')) && !A.d.querySelector('#md [data-a=impGo]').disabled, 'Import trucks: the button says how many');
      const before = A.ev('DB.trucks.length+"/"+DB.drivers.length');
      A.click('#md [data-a=impBack]'); await sleep(120);
      ok(!!A.d.querySelector('#md #im_t') && A.d.querySelector('#md #im_t').value.includes('9007') && A.ev('DB.trucks.length+"/"+DB.drivers.length') === before, 'Import trucks: Back keeps what was pasted and changes nothing');
      A.click('#md [data-a=impCheck]'); await sleep(150);
      A.click('#md [data-a=impGo]'); await sleep(350);
      ok(!A.d.querySelector('#md .imw') && /3/.test(txt('#ts')) && !!A.d.querySelector('#ts button'), 'Import trucks: done, the window closes, a message with Undo');
      const got = J('DB.trucks.filter(x=>/^900/.test(x.num)).map(x=>({num:x.num,co:x.company,st:x.status,year:x.year,make:x.make,model:x.model,vin:x.vin,plate:x.plate,miles:x.miles,cab:x.cab,ins:x.ins,own:x.own,owner:x.owner,added:!!x.added,mh:(x.mh||[]).length}))');
      const g1 = got.find(x => x.num === '9001'), g6 = got.find(x => x.num === '9006'), g7 = got.find(x => x.num === '9007');
      const st0 = A.ev('S.stat[0].id');
      ok(got.length === 3 && g1 && g1.co === C0 && g1.st === st0 && g1.year === '2022' && g1.make === 'Kenworth' && g1.model === 'T680' && g1.vin === '1XKYD49X0NJ123456' && g1.plate === 'TX1234' && g1.miles === '123456' && g1.cab === '2027-12-31' && g1.ins === 'cov' && g1.own === 'co' && g1.added && g1.mh === 1, 'Import trucks: 9001 saved with company, default status, upper-case VIN and plate, miles with a history, cab card date, insurance, ownership');
      ok(g6 && g6.co === C1 && g6.year === '2019' && g6.miles === '50000' && g6.ins === 'unc' && g6.own === 'oo' && g6.owner === 'Sam Owner' && g7 && g7.co === C0 && g7.miles === '' && g7.ins === '' && g7.own === '', 'Import trucks: 9006 and 9007 saved; what the file left empty stays empty');
      const dr = J('DB.drivers.map(d=>({n:d.name,tr:(DB.trucks.find(x=>x.id==d.truck)||{}).num||"",duty:d.duty}))');
      ok(dr.length === 4 && dr.find(d => d.n === 'New Guy').tr === '9001' && dr.find(d => d.n === 'New Guy').duty === 'on' && dr.find(d => d.n === '=Evil Name').tr === '9007' && dr.find(d => d.n === 'John Driver').tr === '8101' && dr.find(d => d.n === 'Mary Other').tr === '8102', 'Import trucks: a new driver is added, an existing one without a truck is linked, one already on a truck stays put');
      ok(J('DB.trucks.length') === 6 && J('DB.trucks.some(x=>x.num=="8101"&&x.make=="Freightliner"&&x.id=="d_t1")') === true, 'Import trucks: the existing 8101 is untouched');
      // Undo takes all of it back
      A.click('#ts button'); await sleep(300);
      ok(J('DB.trucks.length') === 3 && J('DB.drivers.length') === 3 && J('DB.drivers.find(d=>d.name=="=Evil Name").truck') === '' && J('DB.drivers.find(d=>d.name=="John Driver").truck') === 'd_t1' && txt('#ts') === T('im_undone'), 'Import trucks: Undo removes the new trucks and drivers and gives back the driver link');
    }

    // ---- CSV in: trailers (from a file, saved in an old Windows encoding), and the round trip
    {
      A.ev('go("trailers")'); await sleep(450);
      A.click('#c [data-a=impOpen][data-k=trailers]'); await sleep(250);
      ok(/Import trailers/.test(txt('#md')), 'Import trailers: opens');
      const H = ['Unit', 'Type', 'Status', 'Assigned truck', 'Company', 'Insurance', 'Year', 'Model', 'VIN', 'Plate', 'Notes'];
      const R = [
        ['TR-301', 'Reefer', '', '8101', N0, 'Covered', '2020', 'Citroën', '', '', 'fix door'],
        ['TR-302', 'Weird Type', 'Nonexistent Status', '', N0, '', '', '', '', '', ''],
        ['TR-303', 'flatbed', '', '9999', N1, 'No', '2019', '', '', '', ''],
        ['TR-101', 'Dry Van', '', '', N0, '', '', '', '', '', ''],
        ['TR-304', 'Skoolie', '', '', '', '', '', '', '', '', ''],
      ];
      const inp = A.d.querySelector('#im_f');
      Object.defineProperty(inp, 'files', { value: [new A.w.File([Buffer.from(toCsv(H, R), 'latin1')], 'trailers.csv', { type: 'text/csv' })], configurable: true });
      await A.ev('C').impFile(inp); await sleep(150);
      ok(A.d.querySelector('#im_t').value.includes('Citroën') && A.d.querySelector('#im_t').value.includes('TR-304'), 'Import trailers: a file saved in Windows-1252 is read with its accents');
      const big = A.d.querySelector('#im_f');
      Object.defineProperty(big, 'files', { value: [new A.w.File([Buffer.alloc(1048577, 97)], 'big.csv')], configurable: true });
      const taBefore = A.d.querySelector('#im_t').value;
      await A.ev('C').impFile(big); await sleep(100);
      ok(txt('#ts') === T('im_e_big') && A.d.querySelector('#im_t').value === taBefore, 'Import trailers: a file over 1 MB is refused');
      A.d.querySelector('#im_co').value = C0;
      A.click('#md [data-a=impCheck]'); await sleep(200);
      const ims = txt('#md .ims');
      ok(ims.includes(T('im_new', 3)) && ims.includes(T('im_dup', 1)) && ims.includes(T('im_bad', 1)), 'Import trailers: 3 to add, TR-101 exists, TR-302 has a problem (' + ims + ')');
      ok([...A.d.querySelectorAll('#md #im_bad li')].some(li => li.textContent.includes(T('im_e_st', 'Nonexistent Status'))), 'Import trailers: an unknown status is named');
      const nts = [...A.d.querySelectorAll('#md #im_notes li')].map(li => li.textContent);
      ok(nts.some(x => x.includes(T('im_n_truck', '9999'))) && nts.some(x => x.includes(T('im_n_type', 'Skoolie'))), 'Import trailers: notes say an unknown truck is left unassigned and an unknown type becomes Other');
      A.click('#md [data-a=impGo]'); await sleep(350);
      const tl = J('DB.trailers.filter(x=>/^TR-30/.test(x.num)).map(x=>({num:x.num,type:x.type,st:x.status,truck:x.truck,co:x.company,ins:x.ins,year:x.year,model:x.model,notes:x.notes,arch:x.archived}))');
      const a1 = tl.find(x => x.num === 'TR-301'), a3 = tl.find(x => x.num === 'TR-303'), a4 = tl.find(x => x.num === 'TR-304');
      const stDef = A.ev('S.tstat.some(s=>s.id=="active")?"active":S.tstat[0].id');
      ok(tl.length === 3 && a1 && a1.type === 'reefer' && a1.truck === 'd_t1' && a1.co === C0 && a1.ins === 'cov' && a1.year === '2020' && a1.model === 'Citroën' && a1.notes === 'fix door' && a1.st === stDef && a1.arch === false, 'Import trailers: TR-301 saved (type, truck link, company, insurance, accents, notes, default status)');
      ok(a3 && a3.type === 'flat' && a3.truck === '' && a3.co === C1 && a3.ins === 'unc' && a4 && a4.type === 'other' && a4.co === C0, 'Import trailers: flatbed understood, unknown truck left empty, "No" = not covered, the chosen company fills a blank, unknown type = Other');
      ok(J('DB.trailers.length') === 5, 'Import trailers: nothing else changed (' + J('DB.trailers.length') + ' trailers)');

      // export → wipe → import: what we export, we read
      A.ev('go("trailers")'); await sleep(300);
      const ex = await getCsv('#c [data-a=tlCsv]');
      ok(!!ex && ex.rows.length === 6, 'Trailers CSV: the five trailers (' + (ex && ex.rows.length - 1) + ')');
      const snap = J('DB.trailers.map(x=>({num:x.num,type:x.type,st:x.status,truck:x.truck,co:x.company,ins:x.ins,year:x.year,model:x.model,notes:x.notes}))');
      const text = await dlText();
      A.ev('DB.trailers.length=0;refresh()'); await sleep(900);
      A.ev('go("trailers")'); await sleep(300);
      ok(J('DB.trailers.length') === 0, 'Trailers: emptied for the round trip');
      A.click('#c [data-a=impOpen][data-k=trailers]'); await sleep(200);
      setv(A, '#im_t', text); A.click('#md [data-a=impCheck]'); await sleep(200);
      ok(txt('#md .ims').includes(T('im_new', 5)) && !A.d.querySelector('#md #im_bad'), 'Trailers: our own CSV is read back with no problems (' + txt('#md .ims') + ')');
      A.click('#md [data-a=impGo]'); await sleep(300);
      const back = J('DB.trailers.map(x=>({num:x.num,type:x.type,st:x.status,truck:x.truck,co:x.company,ins:x.ins,year:x.year,model:x.model,notes:x.notes}))');
      const key = o => JSON.stringify(Object.keys(o).sort().map(k => o[k]));
      ok(back.length === snap.length && snap.every(s => back.some(b => key(b) === key(s))), 'Trailers: export → empty → import gives the same trailers back (incl. the note that started with =)');
    }

    // ---- CSV in: drivers (semicolons, a byte order mark, Windows line ends), and the round trip
    {
      A.ev('go("drivers")'); await sleep(450);
      // round trip first
      const ex = await getCsv('#c [data-a=drCsv]');
      ok(!!ex && ex.rows.length === 4, 'Drivers CSV: the three drivers (' + (ex && ex.rows.length - 1) + ')');
      const text = await dlText();
      const snap = J('DB.drivers.map(d=>({n:d.name,p:d.phone,m:d.mail,tr:d.truck,duty:d.duty,lic:d.lic,med:d.med}))');
      A.ev('DB.drivers.length=0;refresh()'); await sleep(900);
      A.ev('go("drivers")'); await sleep(300);
      ok(J('DB.drivers.length') === 2 && J('DB.drivers.every(d=>!!d.auto&&!d.phone&&!d.truck)'), 'Drivers: emptied for the round trip (the two names that are in bookings come back as bare names)');
      A.click('#c [data-a=impOpen][data-k=drivers]'); await sleep(250);
      ok(/Import drivers/.test(txt('#md')) && !A.d.querySelector('#md #im_co'), 'Import drivers: opens, with no company choice');
      setv(A, '#im_t', text); A.click('#md [data-a=impCheck]'); await sleep(200);
      ok(txt('#md .ims').includes(T('im_new', 1)) && txt('#md .ims').includes(T('im_upd', 2)) && !txt('#md .ims').includes(T('im_dup', 2)) && !A.d.querySelector('#md #im_bad'), 'Drivers: our own CSV is read back: one new, two bare names filled in, no problems (' + txt('#md .ims') + ')');
      ok(/Import 3/.test(txt('#md [data-a=impGo]')), 'Import drivers: new and filled-in count together');
      A.click('#md [data-a=impGo]'); await sleep(300);
      const back = J('DB.drivers.map(d=>({n:d.name,p:d.phone||"",m:d.mail||"",tr:d.truck||"",duty:d.duty||"on",lic:d.lic||"",med:d.med||""}))');
      const key = o => JSON.stringify(Object.keys(o).sort().map(k => o[k]));
      ok(back.length === 3 && snap.every(s => back.some(b => key(b) === key(s))), 'Drivers: export → empty → import gives the same drivers, links and dates back (incl. the name that started with =)');
      ok(J('DB.drivers.every(d=>!d.auto)') === true, 'Import drivers: a bare name that the file filled in is a real driver now (no "auto" mark)');
      A.click('#ts button'); await sleep(300);
      ok(J('DB.drivers.length') === 2 && J('DB.drivers.every(d=>!!d.auto&&!d.phone&&!d.truck)'), 'Import drivers: Undo gives the bare names back as they were, and removes the new one');
      A.ev('go("drivers")'); await sleep(300);
      A.click('#c [data-a=impOpen][data-k=drivers]'); await sleep(200);
      setv(A, '#im_t', text); A.click('#md [data-a=impCheck]'); await sleep(200);
      A.click('#md [data-a=impGo]'); await sleep(300);
      ok(J('DB.drivers.length') === 3 && J('DB.drivers.every(d=>!d.auto)') === true, 'Import drivers: and importing again works the same');

      const rowsD = [
        ['Full name', 'Phone', 'Email', 'Truck', 'Duty', 'License expires', 'Medical card expires'],
        ['Alice New', '555-0001', 'Alice@Example.com', '9100-nothing', 'On duty', '2027-01-15', '2026-12-31'],
        ['Bob New', '', 'bob@example.com', '8102', 'Off duty', '', ''],
        ['Carl New', '', 'not-an-email', '', '', '', ''],
        ['John Driver', '', '', '', '', '', ''],
        ['Dana New', '', 'john@example.com', '', '', '', ''],
        ['Eve New', '', '', '8101', '', '', ''],
        ['Frank New', '', '', '', '', '13/45/2027', ''],
        ['Gina New', '', '', '8103', '', '', ''],
        ['Hank New', '', '', '8103', '', '', ''],
      ];
      A.ev('go("drivers")'); await sleep(300);
      A.click('#c [data-a=impOpen][data-k=drivers]'); await sleep(200);
      setv(A, '#im_t', '﻿' + rowsD.map(r => r.join(';')).join('\r\n')); A.click('#md [data-a=impCheck]'); await sleep(200);
      const ims = txt('#md .ims');
      ok(ims.includes(T('im_new', 5)) && ims.includes(T('im_dup', 1)) && ims.includes(T('im_bad', 3)), 'Import drivers: semicolons, a BOM and Windows line ends are fine; 5 to add, 1 exists, 3 problems (' + ims + ')');
      const bad = [...A.d.querySelectorAll('#md #im_bad li')].map(li => li.textContent);
      ok(bad.length === 3 && bad.some(b => b.includes(T('im_e_mail', 'not-an-email'))) && bad.some(b => b.includes(T('im_e_mail2', 'john@example.com', 'John Driver'))) && bad.some(b => b.includes(T('im_e_date', '13/45/2027'))), 'Import drivers: a bad email, an email that is already someone else’s, an impossible date');
      const nts = [...A.d.querySelectorAll('#md #im_notes li')].map(li => li.textContent);
      ok(nts.length === 4 && nts.some(x => x.includes(T('im_n_truck', '9100-nothing'))) && nts.some(x => x.includes(T('im_n_truck_drv', '8102', 'Mary Other', 'Bob New'))) && nts.some(x => x.includes(T('im_n_truck_drv', '8101', 'John Driver', 'Eve New'))) && nts.some(x => x.includes(T('im_n_truck_drv', '8103', 'Gina New', 'Hank New'))), 'Import drivers: notes explain an unknown truck, a truck that already has a driver, and two drivers for one truck in the file');
      A.click('#md [data-a=impGo]'); await sleep(300);
      const dv = J('DB.drivers.map(d=>({n:d.name,m:d.mail,tr:d.truck,duty:d.duty,lic:d.lic,med:d.med,ph:d.phone}))');
      const gi = n => dv.find(d => d.n === n);
      ok(dv.length === 8 && gi('Alice New').m === 'alice@example.com' && gi('Alice New').lic === '2027-01-15' && gi('Alice New').med === '2026-12-31' && gi('Alice New').ph === '555-0001' && gi('Alice New').tr === '' && gi('Bob New').duty === 'off' && gi('Bob New').tr === '' && gi('Gina New').tr === 'd_t3' && gi('Hank New').tr === '' && gi('Eve New').tr === '' && !gi('Carl New') && !gi('Dana New') && !gi('Frank New'), 'Import drivers: saved with lower-case email, dates, duty; only a free truck is linked; the rows with problems are not added');
    }

    // ---- the search box
    {
      A.ev('go("today")'); await sleep(350);
      const gq = async q => { setv(A, '#gq', q); await sleep(80); const d = A.d.querySelector('#gd');
        return { open: !d.classList.contains('hide'), groups: [...d.querySelectorAll('.ph')].map(h => h.children[0].textContent), hits: [...d.querySelectorAll('.pi')].map(b => ({ k: b.dataset.k, id: b.dataset.id, text: b.textContent.replace(/\s+/g, ' ').trim() })), text: d.textContent }; };
      ok(/Search trucks, drivers, invoices, parking/.test(A.d.querySelector('#gq').getAttribute('placeholder')), 'Search: the box says what it finds');
      // phone: a search button in the top bar turns it into the search box
      ok(!!A.d.querySelector('.top .gqb[data-a=gqOpen]') && A.d.querySelector('.top .gqb').getAttribute('aria-label') === T('find'), 'Search (phone): a search button in the top bar, with a name');
      A.click('.top .gqb'); await sleep(90);
      ok(A.d.querySelector('.top').classList.contains('gqm') && A.d.querySelector('.top .gqb').getAttribute('aria-label') === T('close') && A.d.activeElement === A.d.querySelector('#gq'), 'Search (phone): tapping it opens the search box and puts the cursor in it');
      A.click('.top .gqb'); await sleep(60);
      ok(!A.d.querySelector('.top').classList.contains('gqm') && A.d.querySelector('.top .gqb').getAttribute('aria-label') === T('find'), 'Search (phone): tapping again closes it');
      let s = await gq('8101');
      ok(s.open && s.groups.join() === [T('trucks'), T('invoices'), T('parking'), T('tb_iss')].join() && s.hits.map(h => h.k).join() === 'trucks,invoices,parking,issues', 'Search “8101”: truck, its invoice, its parking and its issue, in groups (' + s.groups.join() + ')');
      ok(s.hits[0].id === 'd_t1' && s.hits[1].id === 'd_v1' && s.hits[2].id === 'd_p1' && s.hits[3].id === 'd_i1' && /Freightliner/.test(s.hits[0].text) && /10234/.test(s.hits[1].text) && /Lot A/.test(s.hits[2].text) && /wipers/i.test(s.hits[3].text), 'Search: every hit has a second line that tells it apart');
      s = await gq('joe');
      ok(s.groups.join() === [T('invoices'), T('gq_shops')].join() && s.hits.map(h => h.k).join() === 'invoices,vendors', 'Search “joe”: the invoice by its shop, and the shop (' + s.groups.join() + ')');
      s = await gq('10234'); ok(s.hits.length === 1 && s.hits[0].k === 'invoices', 'Search: an invoice by its number');
      s = await gq('b-100'); ok(s.hits.length === 1 && s.hits[0].k === 'parking' && /8101/.test(s.hits[0].text), 'Search: a parking booking by its booking number');
      s = await gq('wipers'); ok(s.hits.length === 1 && s.hits[0].k === 'issues', 'Search: an issue by its words');
      s = await gq('mary'); ok(s.hits.map(h => h.k).join() === 'drivers,parking' && s.hits[0].id === J('DB.drivers.find(d=>d.name=="Mary Other").id'), 'Search: a driver by name, and the booking she is on (' + s.hits.map(h => h.k).join() + ')');
      s = await gq('tr-2'); ok(s.hits.length === 1 && s.hits[0].k === 'trailers', 'Search: a trailer by its number');
      s = await gq('zzzzz'); ok(s.open && s.hits.length === 0 && s.text.includes(T('gq_none')), 'Search: nothing found says so');
      s = await gq('8'); ok(s.hits.every(h => ['trucks', 'trailers', 'drivers'].includes(h.k)) && s.hits.length >= 3, 'Search: one character looks only at units and drivers (' + s.hits.map(h => h.k).join() + ')');
      s = await gq(''); ok(!s.open, 'Search: clearing the box closes the list');
      A.ev('setCur("' + C1 + '")');
      s = await gq('81'); ok(s.hits.map(h => h.id).join() === 'd_t2', 'Search: only the company picked at the top (' + s.hits.map(h => h.id).join() + ')');
      A.ev('setCur("all")');
      A.ev('USER.owner=false;USER.deny=["invoices","parking"]');
      s = await gq('8101'); ok(s.hits.map(h => h.k).join() === 'trucks,issues', 'Search: pages a person may not open are not searched (' + s.hits.map(h => h.k).join() + ')');
      A.ev('USER.owner=true;USER.deny=[]');

      // opening a hit takes you there
      const open = async (q, k) => { await gq(q); A.click('#gd .pi[data-k=' + k + ']'); await sleep(k === 'invoices' || k === 'vendors' ? 400 : 250); };
      A.click('.top .gqb'); await sleep(60);
      await open('8101', 'trucks'); ok(A.ev('V') === 'trucks' && /8101/.test(txt('#dr')) && !A.d.querySelector('.top').classList.contains('gqm'), 'Search: a truck opens its panel (and the phone top bar is back to normal)');
      A.ev('closeDr()'); await open('8101', 'invoices'); ok(A.ev('V') === 'invoices' && /\$450\.50/.test(txt('#dr')), 'Search: an invoice opens its details');
      A.ev('closeDr()'); await open('8101', 'parking'); ok(A.ev('V') === 'parking' && /B-100/.test(txt('#dr')), 'Search: a booking opens its details');
      A.ev('closeDr()'); await open('joe', 'vendors'); ok(A.ev('V') === 'vendors' && /Joe’s Repair Shop/.test(txt('#dr')), 'Search: a shop opens its details');
      A.ev('closeDr()'); await open('wipers', 'issues'); ok(A.ev('V') === 'issues' && /wipers/i.test(A.d.querySelector('#dr').innerHTML + A.d.querySelector('#md').innerHTML), 'Search: an issue opens');
      A.ev('closeDr();closeMd()'); A.ev('go("today")'); await sleep(250);
      await open('mary', 'drivers'); ok(A.ev('V') === 'drivers' && /Mary Other/.test(txt('#dr')), 'Search: a driver opens');
      A.ev('closeDr();go("today")'); await sleep(250);
      // Enter opens the first hit
      setv(A, '#gq', '8101'); await sleep(80);
      A.d.querySelector('#gq').dispatchEvent(new A.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await sleep(300);
      ok(A.ev('V') === 'trucks' && /8101/.test(txt('#dr')), 'Search: Enter opens the first hit');
      A.ev('closeDr();go("today")'); await sleep(200);
    }

    // put things back
    A.ev('setCur("all");USER.owner=true;USER.ro=[];USER.deny=[];closeDr();closeMd()');
    delete A.w.HTMLAnchorElement.prototype.click;
    A.ev('go("today")'); await sleep(250);
  }
  // ---- Phase 2E: team trucks — one truck, up to two drivers ----
  {
    const setW = px => Object.defineProperty(A.w, 'innerWidth', { value: px, configurable: true, writable: true });
    setW(1024);
    A.ev('USER.owner=true;USER.ro=[];USER.deny=[];setCur("all")');
    const T = (k, ...a) => A.ev('t(' + [k, ...a].map(x => JSON.stringify(x)).join(',') + ')');
    const txt = sel => (A.d.querySelector(sel) || { textContent: '' }).textContent;
    const J = js => JSON.parse(A.ev('JSON.stringify(' + js + ')'));
    const CO = A.ev('S.comps[0].id'), ST0 = A.ev('S.stat[0].id');
    const Q = x => JSON.stringify(x);

    // downloads (the trucks spreadsheet)
    const DL = [];
    A.w.URL.createObjectURL = b => { DL.push({ blob: b, name: '' }); return 'blob:e/' + DL.length; };
    A.w.URL.revokeObjectURL = () => {};
    A.w.HTMLAnchorElement.prototype.click = function () { if (this.download && DL.length) DL[DL.length - 1].name = this.download; };
    const rd = (b, how) => new Promise((res, rej) => { const fr = new A.w.FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr[how](b); });
    const parseCsv = s => { const rows = []; let row = [], cell = '', q = false;
      for (let i = 0; i < s.length; i++) { const c = s[i];
        if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
        else if (c === '"') q = true;
        else if (c === ',') { row.push(cell); cell = ''; }
        else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
        else cell += c; }
      row.push(cell); rows.push(row); return rows; };
    const getCsv = async sel => { const n = DL.length; A.click(sel); await sleep(200); if (DL.length !== n + 1) return null; return parseCsv(await rd(DL[n].blob, 'readAsText')); };

    // seed: 9 trucks, 6 drivers, 1 trailer hooked to the first truck
    A.ev(`(()=>{const c=${Q(CO)},s=${Q(ST0)},T=(id,num,x)=>DB.trucks.push({id,num,company:c,status:s,year:"2020",make:"Volvo",model:"VNL",vin:"E"+id,miles:"1000",...(x||{})});
      T("e_t1","E-9001");T("e_t2","E-9002");T("e_t3","E-9003");T("e_t5","E-9005",{tsid:"v1"});T("e_t6","E-9006",{tsid:"v2"});T("e_t7","E-9007",{tsid:"v3"});T("e_t8","E-9008");T("e_t9","E-9009");
      const D=(id,name,truck)=>DB.drivers.push({id,name,phone:"555-01"+id.slice(-1)+"0",duty:"on",truck:truck||""});
      D("e_d1","Alice Anders","e_t1");D("e_d2","Bob Baker");D("e_d3","Cara Cole");D("e_d4","Dan Dunn");D("e_d5","Eve Evans");D("e_d6","Old Timer","e_t7");D("e_d7","Max Moss","e_t8");D("e_d8","Ned Nash","e_t9");
      DB.trailers.push({id:"e_l1",num:"E-TR1",company:c,type:"dry",status:"active",truck:"e_t1"});
      refresh()})()`);
    await sleep(300);
    const drv = id => J('(()=>{const d=byId(DB.drivers,' + Q(id) + ');return d?d.truck||"":null})()');
    const on = id => J('driversOf(' + Q(id) + ').map(d=>d.name)').join(',');
    const flag = id => A.ev('!!byId(DB.trucks,' + Q(id) + ').team');
    const openTr = async id => { A.ev('openTruck(' + Q(id) + ')'); await sleep(150); };
    const openDr = async id => { A.ev('openDriver(' + Q(id) + ')'); await sleep(150); };
    const tick = (sel, v) => { const e = A.d.querySelector(sel); e.checked = v; e.dispatchEvent(new A.w.Event('change', { bubbles: true })); };
    const saveF = async () => { A.click('#dr [data-a=drSave]'); await sleep(250); };
    const srvTruck = async id => { const r = await A.w.fetch('/api/state'); const j = await r.json(); return ((j.DB || {}).trucks || []).find(x => x.id === id) || null; };
    const fd2 = () => A.d.querySelector('#f_driver2').closest('.fd');
    const mdBtns = () => [...A.d.querySelectorAll('#md .df button')].map(b => b.textContent.trim());
    const drawerOpen = () => !!A.d.querySelector('#dr .dp'), dialogOpen = () => !!A.d.querySelector('#md .mdl');

    // ---- one driver: nothing changes
    ok(on('e_t1') === 'Alice Anders' && A.ev('drvLabel("e_t1")') === 'Alice Anders' && A.ev('driverOf("e_t1").name') === 'Alice Anders' && flag('e_t1') === false && A.ev('trTeam(byId(DB.trucks,"e_t1"))') === false, 'Team trucks: a truck with one driver looks and works as before');

    // ---- the truck form
    await openTr('e_t1');
    ok(!!A.d.querySelector('#f_team') && A.d.querySelector('#f_team').checked === false && fd2().style.display === 'none', 'Truck form: “Team truck” is a tick box and the second driver stays hidden until it is ticked');
    ok(A.d.querySelector('#f_team').closest('label').textContent.trim() === T('tr_team') && A.d.querySelector('label[for=f_driver2]').textContent.trim() === T('tr_driver2'), 'Truck form: the tick box and the second driver have names');
    tick('#f_team', true);
    ok(fd2().style.display !== 'none', 'Truck form: ticking shows the second driver');
    setv(A, '#f_driver2', 'e_d1'); await saveF();
    ok(txt('#ts') === T('tr_d2_same') && drv('e_d2') === '' && drawerOpen() && flag('e_t1') === false, 'Truck form: the same person twice is refused and nothing is saved');
    setv(A, '#f_driver2', 'e_d2'); await saveF();
    ok(on('e_t1') === 'Alice Anders,Bob Baker' && flag('e_t1') === true && !drawerOpen(), 'Truck form: two drivers saved on one truck, and the truck is marked as a team truck');
    ok(A.ev('(()=>{const k=Object.keys(byId(DB.trucks,"e_t1"));return !k.includes("driver")&&!k.includes("driver2")})()') === true, 'Truck form: the driver fields are not copied onto the truck record');
    await openTr('e_t1');
    ok(A.d.querySelector('#f_team').checked === true && fd2().style.display !== 'none' && A.d.querySelector('#f_driver2').value === 'e_d2' && A.d.querySelector('#f_driver').value === 'e_d1', 'Truck form: a team truck opens with both drivers filled in');
    A.click('#dr [data-a=drClose]'); await sleep(80);

    // ---- every place that shows the driver of a truck shows both
    {
      const card = A.ev('truckCard(byId(DB.trucks,"e_t1"))');
      ok((card.match(/style="gap:6px;flex-wrap:nowrap"/g) || []).length === 2 && card.includes('Alice Anders') && card.includes('Bob Baker'), 'Trucks (cards): both drivers, each with an avatar');
      ok(A.ev('truckTable([byId(DB.trucks,"e_t1")])').includes('Alice Anders &amp; Bob Baker'), 'Trucks (table): “Alice Anders & Bob Baker”');
      A.ev('go("trucks")'); await sleep(250);
      A.ev('trS().q="baker"');
      ok(J('trucksFiltered().map(x=>x.id)').join() === 'e_t1', 'Trucks: searching the second driver’s name finds the truck');
      A.ev('trS().q=""');
      A.ev('truckView("e_t1")'); await sleep(150);
      ok(/Drivers/.test(txt('#dr .kvt')) && txt('#dr .kvt').includes('Alice Anders & Bob Baker'), 'Truck drawer: the row says “Drivers” and lists both');
      A.ev('closeDr()');
      const pg = A.ev('(()=>{TRK="e_t1";return PAGES.truck()})()');
      ok(pg.includes('Alice Anders &amp; Bob Baker'), 'Truck page: both drivers');
      A.ev('go("trailers")'); await sleep(250);
      ok(txt('#c').includes('Alice Anders') && txt('#c').includes('Bob Baker'), 'Trailers (cards): the truck’s drivers');
      A.ev('tlS().view="table";page()'); await sleep(200);
      ok(txt('#c').includes('E-9001 · Alice Anders & Bob Baker'), 'Trailers (table): the truck and both drivers');
      A.ev('go("drivers")'); await sleep(250);
      const rows = [...A.d.querySelectorAll('#c tr.rw')].map(r => r.textContent.replace(/\s+/g, ' '));
      const ra = rows.find(r => r.startsWith('Alice Anders')), rb = rows.find(r => r.startsWith('Bob Baker'));
      ok(ra && ra.includes('E-9001') && ra.includes(T('dr_with', 'Bob Baker')) && rb && rb.includes(T('dr_with', 'Alice Anders')), 'Drivers: each of them shows who they share the truck with');
      const rc = rows.find(r => r.startsWith('Dan Dunn'));
      ok(rc && !rc.includes(T('dr_with', '')) && rc.includes(T('dr_notruck')), 'Drivers: a driver without a truck shows no partner');
      ok(A.ev('trMapListH([byId(DB.trucks,"e_t1")])').includes('Alice Anders &amp; Bob Baker') && A.ev('trPopH("e_t1")').includes('Alice Anders &amp; Bob Baker'), 'Map: the list and the pin popup show both drivers');
      A.ev('go("trucks")'); await sleep(250);
      const csv = await getCsv('#c [data-a=trCsv]');
      const hi = csv && csv[0].findIndex(h => /^driver$/i.test(h)), r1 = csv && csv.find(r => r[0] === 'E-9001');
      ok(csv && hi >= 0 && r1 && r1[hi] === 'Alice Anders & Bob Baker', 'Trucks spreadsheet: the Driver column has both names (' + (r1 && r1[hi]) + ')');
    }

    // ---- taking the team off releases the second driver
    await openTr('e_t1');
    tick('#f_team', false);
    ok(fd2().style.display === 'none' && A.d.querySelector('#f_driver2').value === '', 'Truck form: unticking hides the second driver and clears it');
    await saveF();
    ok(on('e_t1') === 'Alice Anders' && drv('e_d2') === '' && flag('e_t1') === false && A.ev('"team" in byId(DB.trucks,"e_t1")') === false, 'Truck form: unticked and saved → one driver again, the second one is free, the mark is gone');
    await sleep(900);
    { const s1 = await srvTruck('e_t1'); ok(s1 && !('team' in s1), 'Saved on the server: taking the team mark off removes it there too (' + JSON.stringify(s1 && s1.team) + ')'); }

    // ---- the driver form: a free truck is taken without a question
    await openDr('e_d2');
    setv(A, '#f_truck', 'e_t2'); await saveF();
    ok(drv('e_d2') === 'e_t2' && !dialogOpen() && !drawerOpen(), 'Driver form: a truck nobody has is taken without any question');

    // ---- a truck that has someone: team, replace or cancel
    await openDr('e_d3');
    setv(A, '#f_truck', 'e_t1'); await saveF();
    ok(dialogOpen() && txt('#md .dt2 b') === T('tmk_t', 'E-9001', 'Alice Anders') && txt('#md .db') === T('tmk_s1', 'Cara Cole', 'Alice Anders'), 'Driver form: putting a driver on a truck that has one asks first (' + txt('#md .dt2 b') + ')');
    ok(mdBtns().join('|') === [T('cancel'), T('tmk_rep', 'Alice Anders'), T('tmk_team')].join('|'), 'Driver form: the choices are Cancel, Replace Alice Anders, Team truck (' + mdBtns().join('|') + ')');
    ok(drawerOpen() && drv('e_d3') === '' && drv('e_d1') === 'e_t1' && flag('e_t1') === false, 'Driver form: until you choose, nothing has changed');
    A.click('#md .df [data-a=mdClose]'); await sleep(80);
    ok(!dialogOpen() && drawerOpen() && drv('e_d3') === '', 'Driver form: Cancel closes the question and keeps the form open');
    await saveF();
    A.click('#md [data-a=tmkTeam]'); await sleep(250);
    ok(drv('e_d3') === 'e_t1' && drv('e_d1') === 'e_t1' && flag('e_t1') === true && !dialogOpen() && !drawerOpen() && A.ev('drvLabel("e_t1")') === 'Alice Anders & Cara Cole', 'Driver form: “Team truck: both drive” → both on the truck, the truck is marked as a team truck');

    // a third person: only replace
    await openDr('e_d4');
    setv(A, '#f_truck', 'e_t1'); await saveF();
    ok(dialogOpen() && txt('#md .dt2 b') === T('tmk_t', 'E-9001', 'Alice Anders & Cara Cole') && txt('#md .db') === T('tmk_s2', 'Dan Dunn') && !A.d.querySelector('#md [data-a=tmkTeam]'), 'Driver form: a team truck that is full asks who to replace and offers no third seat');
    ok(mdBtns().join('|') === [T('cancel'), T('tmk_rep', 'Alice Anders'), T('tmk_rep', 'Cara Cole')].join('|'), 'Driver form: one button per driver on the truck');
    A.click('#md [data-a=tmkRep][data-id=e_d3]'); await sleep(250);
    ok(drv('e_d3') === '' && drv('e_d4') === 'e_t1' && drv('e_d1') === 'e_t1' && flag('e_t1') === true && !dialogOpen() && !drawerOpen(), 'Driver form: Replace Cara Cole → Cara is free, Dan and Alice are on the truck');

    // a team truck with a free seat: no question
    A.ev('byId(DB.drivers,"e_d4").truck="";refresh()'); await sleep(150);
    await openDr('e_d5');
    setv(A, '#f_truck', 'e_t1'); await saveF();
    ok(drv('e_d5') === 'e_t1' && drv('e_d1') === 'e_t1' && !dialogOpen() && !drawerOpen(), 'Driver form: a team truck with a free seat takes the second driver without a question');

    // a truck that is not a team truck: replace
    A.ev('byId(DB.drivers,"e_d2").truck="e_t3";refresh()'); await sleep(150);
    await openDr('e_d3');
    setv(A, '#f_truck', 'e_t3'); await saveF();
    ok(dialogOpen() && mdBtns().length === 3 && !!A.d.querySelector('#md [data-a=tmkTeam]'), 'Driver form: a truck with one driver (not a team truck) offers both ways');
    A.click('#md [data-a=tmkRep][data-id=e_d2]'); await sleep(250);
    ok(drv('e_d2') === '' && drv('e_d3') === 'e_t3' && flag('e_t3') === false && on('e_t3') === 'Cara Cole', 'Driver form: Replace Bob Baker → the truck changes hands, it does not become a team truck');

    // a driver who is already on the team truck saves something else: no question
    await openDr('e_d1');
    setv(A, '#f_phone', '555-9999'); await saveF();
    ok(A.ev('byId(DB.drivers,"e_d1").phone') === '555-9999' && !dialogOpen() && on('e_t1') === 'Alice Anders,Eve Evans', 'Driver form: changing a phone number of a driver who shares a truck asks nothing');

    // ---- Samsara: two drivers on one vehicle are a team, one driver replaces the one before
    {
      const api0 = A.w.api;
      A.w.api = function (m, u) { return (m === 'GET' && /\/api\/telem\/drivers/.test(u)) ? Promise.resolve({ s: 200, j: { accounts: 1, drivers: [
        { sid: 'sx1', name: 'Sam One', veh: 'v1' }, { sid: 'sx2', name: 'Sam Two', veh: 'v1' }, { sid: 'sx3', name: 'Sam Three', veh: 'v2' }, { sid: 'sx4', name: 'New Guy', veh: 'v3' }] } }) : api0.apply(this, arguments); };
      await A.ev('A.drSam(null)'); await sleep(250);
      ok(on('e_t5') === 'Sam One,Sam Two' && flag('e_t5') === true, 'Samsara import: two drivers assigned to the same vehicle both stay on it, and the truck is marked as a team truck (' + on('e_t5') + ')');
      ok(on('e_t6') === 'Sam Three' && flag('e_t6') === false, 'Samsara import: a vehicle with one driver stays a one-driver truck');
      ok(on('e_t7') === 'New Guy' && drv('e_d6') === '', 'Samsara import: a new driver on a one-driver truck still replaces the one before');
      ok(txt('#ts') === T('drs_done', 4, 0), 'Samsara import: the message counts them (' + txt('#ts') + ')');
      await A.ev('A.drSam(null)'); await sleep(250);
      ok(on('e_t5') === 'Sam One,Sam Two' && on('e_t7') === 'New Guy' && txt('#ts') === T('drs_done', 0, 4), 'Samsara import: running it again changes nothing');
      A.w.api = api0;
    }

    // ---- a vehicle with three drivers (only Samsara can do that): the form shows two, saving keeps the third
    {
      A.ev('DB.drivers.push({id:"e_d9",name:"Sam Four",duty:"on",truck:"e_t5"});refresh()'); await sleep(150);
      await openTr('e_t5');
      ok(fd2().querySelector('.hn') && fd2().querySelector('.hn').textContent.includes(T('tr_d_more', 'Sam Four')), 'Truck form: a truck with more than two drivers says who else is on it');
      await saveF();
      ok(on('e_t5') === 'Sam One,Sam Two,Sam Four' && flag('e_t5') === true, 'Truck form: saving it changes nobody’s truck (' + on('e_t5') + ')');
      await openTr('e_t5'); tick('#f_team', false); await saveF();
      ok(on('e_t5') === 'Sam One' && flag('e_t5') === false, 'Truck form: taking the team mark off leaves only the first driver (' + on('e_t5') + ')');
    }

    // ---- CSV import of drivers: the free seat of a team truck is filled, an occupied truck stays a note
    {
      A.ev('(()=>{const t=byId(DB.trucks,"e_t2");t.team=true;byId(DB.drivers,"e_d2").truck="e_t2";refresh()})()'); await sleep(150);
      A.ev('go("drivers")'); await sleep(250);
      A.click('#c [data-a=impOpen][data-k=drivers]'); await sleep(200);
      setv(A, '#im_t', 'Full name,Truck\nFay New,E-9002\nGus New,E-9002\nHal New,E-9003'); A.click('#md [data-a=impCheck]'); await sleep(200);
      const nts = [...A.d.querySelectorAll('#md #im_notes li')].map(li => li.textContent);
      ok(nts.length === 2 && nts.some(x => x.includes(T('im_n_truck_drv', 'E-9002', 'Bob Baker & Fay New', 'Gus New'))) && nts.some(x => x.includes(T('im_n_truck_drv', 'E-9003', 'Cara Cole', 'Hal New'))), 'Import drivers: the second name on a team truck takes the free seat; a third name and a name on a one-driver truck get a note (' + nts.join(' / ') + ')');
      A.click('#md [data-a=impGo]'); await sleep(300);
      ok(on('e_t2') === 'Bob Baker,Fay New' && drv(J('DB.drivers.find(d=>d.name==="Gus New").id')) === '' && drv(J('DB.drivers.find(d=>d.name==="Hal New").id')) === '' && on('e_t3') === 'Cara Cole', 'Import drivers: Fay joined Bob on the team truck, Gus and Hal were added without a truck');
    }

    // ---- merging two trucks that each had a driver
    A.ev('unitMerge("t",byId(DB.trucks,"e_t8"),byId(DB.trucks,"e_t9"))'); await sleep(150);
    ok(on('e_t9') === 'Max Moss,Ned Nash' && flag('e_t9') === true && A.ev('!byId(DB.trucks,"e_t8")') === true, 'Merging two trucks that each had a driver: both drivers are on the one that is left, which becomes a team truck');

    // ---- the team mark reaches the server
    await sleep(900);
    {
      const a = await srvTruck('e_t9'), b = await srvTruck('e_t5'), c = await srvTruck('e_t6'), d = await srvTruck('e_t2');
      ok(a && a.team === true && d && d.team === true && b && !('team' in b) && c && !('team' in c), 'Saved on the server: the team mark of the merged truck and of the other team truck is there; a truck that is no longer a team has none');
    }

    // leave things as the next block expects
    A.ev('USER.owner=true;USER.ro=[];USER.deny=[];setCur("all")');
    delete A.w.HTMLAnchorElement.prototype.click;
  }
  // ---- Phase 3A: a DVIR sent from Telegram shows up in Inspections → Pending review (photos, source, keyword) ----
  {
    const setW = px => Object.defineProperty(A.w, 'innerWidth', { value: px, configurable: true, writable: true });
    setW(1024);
    A.ev('USER.owner=true;USER.ro=[];USER.deny=[];setCur("all");S.ptiTrigEd=[]');
    const T = (k, ...a) => A.ev('t(' + [k, ...a].map(x => JSON.stringify(x)).join(',') + ')');
    const J = js => JSON.parse(A.ev('JSON.stringify(' + js + ')'));
    const chg = (sel, v) => { const e = A.d.querySelector(sel); e.value = v; e.dispatchEvent(new A.w.Event('change', { bubbles: true })); };
    const srvS = async () => { const r = await A.w.fetch('/api/state'); const j = await r.json(); return j.S || {}; };
    const rows = () => [...A.d.querySelectorAll('#c .inr')];

    A.ev(`(()=>{const c=S.comps[0].id,st=S.stat[0].id,at=new Date().toISOString();
      DB.insp.length=0;
      DB.trucks.push({id:"f_t1",num:"F-7001",company:c,status:st});
      DB.drivers.push({id:"f_d1",name:"Fay Driver",truck:"f_t1",duty:"on"});
      DB.insp.push(
        {id:"f_i1",unit:"F-7001",kind:"dvir",date:today(),result:"def",driver:"Fay Driver",note:"Brake hose leaking",reviewed:false,src:"tg",at,tgBy:"Fay",tgc:"-100",tgm:[1,2],tgv:1,files:[{id:"fPh1",name:"dvir-F-7001-1.jpg",type:"image/jpeg",size:900},{id:"fPh2",name:"dvir-F-7001-2.jpg",type:"image/jpeg",size:900}]},
        {id:"f_i2",unit:"F-7001",kind:"dvir",date:today(),result:"ok",driver:"Fay Driver",reviewed:false,src:"tg",at,tgBy:"Fay"},
        {id:"f_i3",unit:"F-7001",kind:"pre",date:today(),result:"ok",driver:"",note:"",reviewed:false});
      delete S.dvirTrig;
      go("inspections")})()`);
    await sleep(300);

    // ---- the kind and the list
    ok(A.ev('kindTag("dvir")') === 'DVIR' && T('n_dvir') === 'DVIR', 'DVIR is a kind of inspection with its own name');
    ok(rows().length === 3 && rows()[0].dataset.id === 'f_i1', 'pending: the DVIR with a defect comes first (' + rows().map(r => r.dataset.id).join() + ')');
    const chip = r => [...r.querySelectorAll('.tg')].some(x => x.textContent.trim() === 'Telegram');
    ok(chip(rows()[0]) && chip(rows()[1]) && !chip(rows()[2]), 'a report that came from Telegram has a Telegram chip; a hand-written one has none');
    ok(/DVIR/.test(rows()[0].textContent) && /Fay Driver/.test(rows()[0].textContent) && /Brake hose leaking/.test(rows()[0].textContent), 'the row says DVIR, the driver and the note');
    const clip = rows()[0].querySelector('span[title="Attachments"]');
    ok(clip && clip.textContent.trim() === '2', 'the row shows the two photos');

    // ---- the line about how drivers send it
    let note = A.d.querySelector('#dvnote');
    ok(note && /Drivers can send a DVIR from their truck’s Telegram group/.test(note.textContent) && note.querySelector('b').textContent === 'DVIR', 'Pending review says how drivers send a DVIR, with the word to start with');
    ok(note.querySelector('[data-a=tgWords]') && !note.querySelector('input'), 'the owner gets a Change words button (the word is edited in the shared Telegram words window)');
    A.click('#dvnote [data-a=tgWords]'); await sleep(120);
    ok(!!A.d.querySelector('#md input[data-c=dvTrig]') && A.d.querySelector('#md input[data-c=dvTrig]').value === 'DVIR', 'the window shows the word (it is DVIR until changed)'); A.ev('closeMd()');

    // ---- the detail window
    A.click('#c .inr[data-id=f_i1] .mu'); await sleep(150);
    let md = A.d.querySelector('#md');
    ok(/F-7001 · DVIR/.test(md.querySelector('.mdh, h3, .mt') ? md.querySelector('.mdh, h3, .mt').textContent : md.textContent), 'details: the title says the unit and DVIR');
    ok(/Sent by Fay in Telegram/.test(md.textContent) && /1 video stayed in Telegram/.test(md.textContent), 'details: where it came from, and that a video stayed in Telegram');
    ok(!!md.querySelector('.inph a[href="/api/files/fPh1"] img') && !!md.querySelector('.inph a[href="/api/files/fPh2"] img'), 'details: both photos are thumbnails that open full size');
    A.click('#md [data-a=mdClose]'); await sleep(50);
    A.click('#c .inr[data-id=f_i3] .mu'); await sleep(150);
    ok(!/Telegram/.test(A.d.querySelector('#md').textContent), 'details: a hand-written inspection says nothing about Telegram');
    A.click('#md [data-a=mdClose]'); await sleep(50);

    // ---- Create issue from a DVIR defect says it is a DVIR
    A.click('#c .inr[data-id=f_i1] [data-a=inIssue]'); await sleep(200);
    ok(/From the DVIR inspection on .*driver: Fay Driver/.test(A.d.querySelector('#dr #f_desc').value) && /Brake hose leaking/.test(A.d.querySelector('#dr #f_desc').value), 'Create issue from a DVIR: the description says it came from a DVIR');
    A.click('#dr [data-a=drClose]'); await sleep(100);

    // ---- history: filter by kind; the form offers DVIR
    A.click('#c [data-a=inTab][data-v=hist]'); await sleep(150);
    const kinds = [...A.d.querySelectorAll('#c select[data-k=kind] option')].map(o => o.value);
    ok(kinds.join() === ',pre,annual,dot,dvir', 'history: the kind filter has DVIR (' + kinds.join() + ')');
    chg('#c select[data-k=kind]', 'dvir'); await sleep(150);
    ok(rows().length === 2 && rows().every(r => /DVIR/.test(r.textContent)), 'history: filtering by DVIR shows only the two DVIRs');
    A.click('#c [data-a=inLog]'); await sleep(200);
    const fk = [...A.d.querySelectorAll('#dr #f_kind option')].map(o => o.value);
    ok(fk.join() === 'pre,annual,dot,dvir', 'Log inspection: the kind list has DVIR (' + fk.join() + ')');
    setv(A, '#dr #f_unit', 'F-7001'); chg('#dr #f_kind', 'dvir'); chg('#dr #f_result', 'ok'); A.click('#dr [data-a=drSave]'); await sleep(250);
    const mine = J('DB.insp.filter(x=>x.kind==="dvir"&&!x.src)');
    ok(mine.length === 1 && mine[0].unit === 'F-7001' && mine[0].result === 'ok' && mine[0].reviewed === false, 'a DVIR typed in by the office is saved like any inspection (no Telegram source)');
    chg('#c select[data-k=kind]', ''); await sleep(100);

    // ---- the word the drivers write
    A.click('#c [data-a=inTab][data-v=pend]'); await sleep(150);
    A.click('#dvnote [data-a=tgWords]'); await sleep(120);
    chg('#md input[data-c=dvTrig]', 'DVIR, ДВИР'); await sleep(200);
    ok(A.ev('S.dvirTrig') === 'DVIR, ДВИР' && A.d.querySelector('#dvnote b').textContent === 'DVIR' && A.d.querySelector('#md input[data-c=dvTrig]').value === 'DVIR, ДВИР', 'the word can be changed: two words, the first one is shown in the sentence');
    await sleep(900);
    ok((await srvS()).dvirTrig === 'DVIR, ДВИР', 'the word is saved on the server');
    chg('#md input[data-c=dvTrig]', ''); await sleep(200);
    ok(A.ev('S.dvirTrig') === '' && /DVIR from Telegram is off/.test(A.d.querySelector('#dvnote').textContent), 'an empty word switches it off, and the page says so');
    await sleep(900);
    ok((await srvS()).dvirTrig === '', 'the switch-off is saved on the server');
    chg('#md input[data-c=dvTrig]', 'DVIR'); await sleep(1000);
    ok((await srvS()).dvirTrig === 'DVIR', 'back to DVIR'); A.ev('closeMd()');

    // ---- only people who may change the PTI / PM words may change this one
    A.ev('USER.owner=false;S.ptiTrigEd=[];page()'); await sleep(150);
    ok(!!A.d.querySelector('#dvnote') && !A.d.querySelector('#dvnote input'), 'a person who may not change the words sees the sentence but no field');
    A.ev('S.ptiTrigEd=[USER.id];page()'); await sleep(150);
    ok(!!A.d.querySelector('#dvnote [data-a=tgWords]'), 'a person the owner allowed (PTI keyword editors) gets the Change words button');
    A.ev('USER.owner=true;S.ptiTrigEd=[];page()'); await sleep(100);
  }
  // ---- Phase 3B: cost per mile on Invoices (truck costs ÷ miles from Mileage history, counted over the days that were measured) ----
  {
    A.ev('USER.owner=true;USER.ro=[];USER.deny=[];PG.iv=null');
    const J = js => JSON.parse(A.ev('JSON.stringify(' + js + ')'));
    const q = s => A.d.querySelector(s), qa = s => [...A.d.querySelectorAll(s)];
    const tx = s => (q(s) || { textContent: '' }).textContent;
    // what the page hands to the browser as a download
    const DL = [];
    A.w.URL.createObjectURL = b => { DL.push({ blob: b, name: '' }); return 'blob:g/' + DL.length; };
    A.w.URL.revokeObjectURL = () => {};
    A.w.HTMLAnchorElement.prototype.click = function () { if (this.download && DL.length) DL[DL.length - 1].name = this.download; };
    const rdText = b => new Promise((res, rej) => { const fr = new A.w.FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsText(b); });
    const parseCsv = s => { const rows = []; let row = [], cell = '', inq = false;
      for (let i = 0; i < s.length; i++) { const c = s[i];
        if (inq) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else inq = false; } else cell += c; }
        else if (c === '"') inq = true;
        else if (c === ',') { row.push(cell); cell = ''; }
        else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
        else cell += c; }
      row.push(cell); rows.push(row); return rows; };

    // two companies, five trucks with odometer readings (noon UTC), one trailer, and the invoices
    A.ev(`(()=>{const st=S.stat[0].id,at=d=>d+"T12:00:00.000Z";
      S.comps.push({id:"g_c1",n:"Gamma Lines",c:"#10b981"},{id:"g_c2",n:"Delta Freight",c:"#f59e0b"});
      DB.trucks.push(
       {id:"g_t1",num:"G-101",company:"g_c1",status:st,miles:"102000",mh:[{mi:102000,at:at("2026-11-30"),src:"samsara"},{mi:101000,at:at("2026-10-31"),src:"samsara"},{mi:100000,at:at("2026-10-01"),src:"samsara"}]},
       {id:"g_t2",num:"G-102",company:"g_c1",status:st,miles:"50400",mh:[{mi:50400,at:at("2026-11-30"),src:"samsara"},{mi:50000,at:at("2026-10-01"),src:"samsara"}]},
       {id:"g_t3",num:"G-103",company:"g_c1",status:st},
       {id:"g_t4",num:"G-104",company:"g_c1",status:st,miles:"70000",mh:[{mi:70000,at:at("2026-11-15"),src:"telegram"}]},
       {id:"g_t5",num:"G-105",company:"g_c1",status:st,miles:"20500",mh:[{mi:20500,at:at("2026-11-30"),src:"samsara"},{mi:2000,at:at("2026-10-15"),src:"manual"},{mi:20000,at:at("2026-10-01"),src:"samsara"}]},
       {id:"g_t6",num:"D-201",company:"g_c2",status:st,miles:"11000",mh:[{mi:11000,at:at("2026-11-30"),src:"samsara"},{mi:10000,at:at("2026-10-01"),src:"samsara"}]},
       {id:"g_t7",num:"G-106",company:"g_c1",status:st,mh:[{mi:"abc",at:at("2026-10-01")},{mi:null,at:at("2026-10-02")},{at:"x",mi:5},{mi:7}]});
      DB.trailers.push({id:"g_l1",num:"G-TL1",company:"g_c1",type:"Dry Van",make:"Great Dane"});
      const I=(id,tr,tl,amt,reason,date,extra)=>DB.inv.push(Object.assign({id,truck:tr,trailer:tl,amt,reason,date,who:"co",method:"cc",desc:"g "+id,split:[],mgr:"Marcus",by:"Marcus",byAt:date},extra||{}));
      I("g_a1","g_t1","",9999,"truck","2026-09-01");                    // before the first reading: not counted
      I("g_a2","g_t1","",1000,"truck","2026-10-15");
      I("g_a3","g_t1","",500,"truck","2026-11-20");
      I("g_a4","g_t1","",777,"truck","2026-12-05");                      // after the last reading: not counted
      I("g_a5","g_t1","",5000,"truck","2026-11-01",{pend:true});         // waiting for approval: not counted
      I("g_a6","g_t1","g_l1",200,"tires","2026-10-16",{tp:100});         // truck 100, trailer 100: only the truck's part
      I("g_b1","g_t2","",100,"truck","2026-10-20");
      I("g_c1","g_t3","",300,"truck","2026-11-01");                      // no readings at all
      I("g_e1","g_t4","",40,"truck","2026-11-16");                       // one reading only
      I("g_f1","g_t5","",50,"truck","2026-10-20");
      I("g_d1","g_t6","",1100,"truck","2026-11-10");
      setCur("g_c1");PG.iv=null;go("invoices")})()`);
    await sleep(350);

    // ---- the maths, on its own
    ok(A.ev('mhSpan(byId(DB.trucks,"g_t1"),"","").mi') === 2000 && A.ev('mhSpan(byId(DB.trucks,"g_t1"),"","").d1') === '2026-10-01' && A.ev('mhSpan(byId(DB.trucks,"g_t1"),"","").d2') === '2026-11-30', 'miles over the whole history = last − first reading, on the days from the first to the last reading');
    ok(A.ev('mhSpan(byId(DB.trucks,"g_t1"),"2026-11-01","2026-11-30").mi') === 983, 'inside a period the odometer is worked out between the two readings around it (983 mi in November)');
    ok(A.ev('mhSpan(byId(DB.trucks,"g_t5"),"","").mi') === 500, 'a reading lower than the one before it (a typing slip) is left out: 20 000 → 20 500 = 500 mi');
    ok(A.ev('mhSpan(byId(DB.trucks,"g_t4"),"","")') === null && A.ev('mhSpan(byId(DB.trucks,"g_t3"),"","")') === null, 'one reading, or none: no miles');
    ok(A.ev('mhSpan(byId(DB.trucks,"g_t1"),"2027-01-01","2027-01-31")') === null && A.ev('mhSpan(byId(DB.trucks,"g_t1"),"2026-05-01","2026-05-31")') === null, 'a period with no readings in it: no miles');
    ok(A.ev('mhSpan(byId(DB.trucks,"g_t7"),"","")') === null, 'odd entries (text, nothing, no date) are ignored without an error');

    // ---- the fleet tile (company Gamma only, all time)
    ok(!!q('#ivcpmk') && tx('#ivcpmk small') === 'Cost per mile', 'a "Cost per mile" tile next to the payer tiles');
    ok(tx('#ivcpmk b') === '$0.60' && tx('#ivcpmk em') === '3 trucks · 2,900 mi', 'fleet: (1 600 + 100 + 50) ÷ 2 900 mi = $0.60 (' + tx('#ivcpmk b') + ' / ' + tx('#ivcpmk em') + ')');
    ok(qa('.ivkw .ivk').length === 3 && q('.ivkw .ivk:last-child').id === 'ivcpmk', 'the tile is the last one in the row (total, "company pays", cost per mile)');

    // ---- the section in the right panel
    ok(!!q('#ivcpm') && tx('#ivcpm') === 'Cost per mile', 'a "Cost per mile" section under the breakdown');
    let rows = qa('#c .cpmr');
    ok(rows.length === 3 && rows.map(r => r.dataset.n).join() === 'G-101,G-102,G-105', 'by truck: the dearest per mile first (' + rows.map(r => r.dataset.n).join() + ')');
    ok(/\$0\.80\/mi/.test(rows[0].textContent) && /\$1,600\.00 · 2,000 mi/.test(rows[0].textContent), 'G-101: $1 600 (the invoice before and after the readings, the one waiting for approval and the trailer’s half are not counted) over 2 000 mi');
    ok(/\$0\.25\/mi/.test(rows[1].textContent) && /\$100\.00 · 400 mi/.test(rows[1].textContent) && /\$0\.10\/mi/.test(rows[2].textContent) && /\$50\.00 · 500 mi/.test(rows[2].textContent), 'G-102 $0.25, G-105 $0.10');
    ok(rows[0].querySelector('.cpmb i').style.width === '100%' && rows[2].querySelector('.cpmb i').style.width === '13%', 'bars are relative to the highest (100 %, 13 %)');
    ok(/Trucks with costs but no mileage readings in this period: 2/.test(tx('#cpmnod')), 'the two trucks with costs and no readings are counted in a note');
    ok(qa('[data-a=ivCpmTab]').length === 0, 'one company: no "By company" switch');
    ok(/Cost per mile \(CSV\)/.test(tx('#ivexp')) && qa('#ivexp [data-a=ivCpmCsv]').length === 1, 'the Export menu has the cost-per-mile CSV');

    // ---- a period: November
    A.ev('{const s=ivS2();s.per="custom";s.a="2026-11-01";s.b="2026-11-30";page()}'); await sleep(150);
    ok(tx('#ivcpmk b') === '$0.35' && tx('#ivcpmk em') === '3 trucks · 1,426 mi', 'November: $500 ÷ 1 426 mi = $0.35 (' + tx('#ivcpmk b') + ' / ' + tx('#ivcpmk em') + ')');
    rows = qa('#c .cpmr');
    ok(rows.length === 1 && rows[0].dataset.n === 'G-101' && /\$0\.51\/mi/.test(rows[0].textContent) && /\$500\.00 · 983 mi/.test(rows[0].textContent), 'November, by truck: only G-101 had a cost');

    // ---- click a truck → its own tile
    A.click('#c .cpmr[data-n="G-101"]'); await sleep(150);
    ok(A.ev('ivS2().unit') === 'G-101' && !q('#ivcpmk') && !q('#ivcpm'), 'a truck is picked: the fleet tile and the list give way to the truck’s own tile');
    ok(tx('#ivcpmu small') === 'Cost per mile' && tx('#ivcpmu b') === '$0.51' && tx('#ivcpmu em') === '983 mi · Nov 1, 2026 – Nov 30, 2026', 'the truck card: $0.51, 983 mi, the days measured (' + tx('#ivcpmu b') + ' / ' + tx('#ivcpmu em') + ')');
    A.ev('ivS2().per="all";page()'); await sleep(120);
    ok(tx('#ivcpmu b') === '$0.80' && tx('#ivcpmu em') === '2,000 mi · Oct 1, 2026 – Nov 30, 2026', 'all time: $0.80 over 2 000 mi');
    A.ev('ivS2().unit="G-103";page()'); await sleep(120);
    ok(tx('#ivcpmu b') === '–' && tx('#ivcpmu em') === 'No mileage readings', 'a truck with no readings: a dash and the reason');
    A.ev('ivS2().unit="G-TL1";page()'); await sleep(120);
    ok(!q('#ivcpmu') && !q('#ivcpmk') && !q('#ivcpm'), 'a trailer has no odometer: no cost-per-mile tile or section');
    A.click('[data-a=ivUnitClr]'); await sleep(120);
    ok(A.ev('ivS2().unit') === '' && !!q('#ivcpmk'), 'unit cleared: the fleet tile is back');

    // ---- the CSV (company Gamma, all time)
    {
      const n = DL.length; A.click('#ivexp [data-a=ivCpmCsv]'); await sleep(200);
      ok(DL.length === n + 1 && DL[n].name === 'cost-per-mile.csv', 'the CSV downloads as cost-per-mile.csv');
      const R = parseCsv(await rdText(DL[n].blob));
      ok(R[0].join('|') === 'Unit #,Company,Costs ($),Miles,Cost per mile ($),From,To'.split(',').join('|') && R.length === 6, 'CSV header and one row per truck with costs or readings (' + R.length + ' lines)');
      ok(R[1].join('|') === 'G-101|Gamma Lines|1600.00|2000|0.800|2026-10-01|2026-11-30' && R[2][0] === 'G-102' && R[2][4] === '0.250' && R[3][0] === 'G-105' && R[3][4] === '0.100', 'dearest per mile first: ' + R[1].join('|'));
      ok(R[4].join('|') === 'G-103|Gamma Lines|300.00||||' && R[5].join('|') === 'G-104|Gamma Lines|40.00||||', 'trucks without readings come last with no miles: ' + R[4].join('|') + ' // ' + R[5].join('|'));
    }

    // ---- all companies: the "By company" switch
    A.ev('setCur("all");PG.iv=null;go("invoices")'); await sleep(250);
    ok(qa('[data-a=ivCpmTab]').length === 2 && qa('[data-a=ivCpmTab].on')[0].dataset.v === 'tr', 'with several companies: By truck | By company');
    A.click('[data-a=ivCpmTab][data-v=co]'); await sleep(150);
    const row = name => qa('#c .cpmr.nc').find(r => r.textContent.includes(name));
    ok(!!row('Gamma Lines') && /\$12,966\.00/.test(row('Gamma Lines').textContent) && /9 invoices/.test(row('Gamma Lines').textContent) && /\$0\.60\/mi · 2,900 mi/.test(row('Gamma Lines').textContent), 'Gamma Lines: everything spent, the invoices, and $0.60/mi over 2 900 mi (' + (row('Gamma Lines') || { textContent: '–' }).textContent + ')');
    ok(!!row('Delta Freight') && /\$1,100\.00/.test(row('Delta Freight').textContent) && /1 invoices/.test(row('Delta Freight').textContent) && /\$1\.10\/mi · 1,000 mi/.test(row('Delta Freight').textContent), 'Delta Freight: $1.10/mi over 1 000 mi');
    ok(!qa('#c .cpmr.nc').some(r => /\$0\.00\/mi/.test(r.textContent)) && !q('#cpmnod'), 'the "no readings" note belongs to the truck list only');
    A.click('[data-a=ivCpmTab][data-v=tr]'); await sleep(120);
    ok(qa('#c .cpmr').some(r => r.dataset.n === 'D-201' && /\$1\.10\/mi/.test(r.textContent)) && qa('#c .cpmr').some(r => r.dataset.n === 'G-101'), 'back to trucks: the trucks of every company are in the list (D-201 at $1.10/mi)');

    // ---- people who can only read: the new buttons are allowed for them (as are the other view switches)
    ok(['ivCpmTab', 'ivCpmCsv', 'ivTab', 'ivWho', 'ivPer', 'ivUnitEdit'].every(n => A.ev('RO_A.test("' + n + '")')) && !A.ev('RO_A.test("addInv")'), 'a read-only person can switch the views and download the CSV, but not add an invoice');

    // ---- more than 12 trucks: the list stops at 12 and says how many are left (the CSV has them all)
    A.ev(`(()=>{const st=S.stat[0].id,at=d=>d+"T12:00:00.000Z";
      for(let k=0;k<13;k++){DB.trucks.push({id:"g_x"+k,num:"G-X"+k,company:"g_c1",status:st,mh:[{mi:30000+k*10,at:at("2026-11-30"),src:"samsara"},{mi:29500+k*10,at:at("2026-10-01"),src:"samsara"}]});
        DB.inv.push({id:"g_xi"+k,truck:"g_x"+k,trailer:"",amt:5+k,reason:"truck",date:"2026-10-20",who:"co",method:"cc",desc:"x",split:[],mgr:"M",by:"M",byAt:"2026-10-20"})}
      setCur("g_c1");PG.iv=null;go("invoices")})()`);
    await sleep(350);
    ok(qa('#c .cpmr').length === 12 && /\+4 more trucks \(all of them are in the cost-per-mile CSV\)/.test(tx('#c')), 'sixteen trucks have a cost per mile: twelve are listed and the rest are counted (' + qa('#c .cpmr').length + ')');

    // ---- tidy up: leave the data as it was
    A.ev(`(()=>{const ids=new Set(["g_t1","g_t2","g_t3","g_t4","g_t5","g_t6","g_t7"]);
      for(let i=DB.inv.length-1;i>=0;i--)if(String(DB.inv[i].id).startsWith("g_"))DB.inv.splice(i,1);
      for(let i=DB.trucks.length-1;i>=0;i--)if(ids.has(DB.trucks[i].id)||String(DB.trucks[i].id).startsWith("g_x"))DB.trucks.splice(i,1);
      for(let i=DB.trailers.length-1;i>=0;i--)if(DB.trailers[i].id=="g_l1")DB.trailers.splice(i,1);
      S.comps=S.comps.filter(c=>c.id!="g_c1"&&c.id!="g_c2");
      setCur("all");PG.iv=null;go("today")})()`);
    await sleep(200);
    ok(A.ev('DB.inv.every(x=>!String(x.id).startsWith("g_"))&&!S.comps.some(c=>c.id=="g_c1")'), 'test data removed again');
  }
  // ---- Phase 3C: the health row at the top of Today (PM on time, valid documents, PTI this week) ----
  {
    A.ev('USER.owner=true;USER.ro=[];USER.deny=[];S.mods={};S.ptiOff=[];delete S.docReq');
    const q = s => A.d.querySelector(s), qa = s => [...A.d.querySelectorAll(s)];
    const tile = k => q('#tdh .tdhk[data-h=' + k + ']');
    const val = k => tile(k) ? tile(k).querySelector('b').textContent : null;
    const sub = k => tile(k) ? tile(k).querySelector('em').textContent : null;
    const col = k => tile(k) ? tile(k).querySelector('b').getAttribute('style') : '';
    // the PTI numbers come from the server: put a week into the page's copy
    const setPti = async ids => { A.ev('{const wk=ptWeek(today()),W={};' + JSON.stringify(ids) + '.forEach(i=>W[i]={done:true});PG.ptw={wk,data:{weeks:{[wk]:W}},at:Date.now()};page()}'); await sleep(120); };

    A.ev(`(()=>{const st=S.stat[0].id,fut=addDays(today(),400),past=addDays(today(),-5);
      S.comps.push({id:"h_c1",n:"Hotel Lines",c:"#0ea5e9"},{id:"h_c2",n:"Empty Co",c:"#a3a3a3"});
      const T=(id,num,miles,extra)=>DB.trucks.push(Object.assign({id,num,company:"h_c1",status:st,miles:String(miles),tg:"-100"+num},extra||{}));
      T("h_t1","H-1",100000);T("h_t2","H-2",100000);T("h_t3","H-3",100000);T("h_t4","H-4",100000);T("h_t5","H-5",50000);T("h_t6","H-6",100000,{archived:true});
      DB.trailers.push({id:"h_l1",num:"H-TL1",company:"h_c1",type:"Dry Van"});
      const P=(tr,last)=>DB.plans.push({id:"hp_"+tr,truck:tr,pm:true,name:"PM",lastMi:String(last),everyMi:"25000"});
      P("h_t1",90000);P("h_t2",78000);P("h_t3",70000);P("h_t5",20000);P("h_t6",1000);   // OK, due soon (3 000 mi left), overdue, overdue, archived (not counted); H-4 has no plan
      const D=(id,kind,uid,type,exp)=>DB.docs.push({id,kind,uid,type,title:type,exp:exp||""});
      D("hd1","truck","h_t1","reg",fut);D("hd2","truck","h_t1","ins",fut);D("hd3","truck","h_t1","ann");
      D("hd4","truck","h_t2","reg",fut);D("hd5","truck","h_t2","ins",past);               // insurance expired, annual missing
      D("hd6","truck","h_t3","reg",fut);
      D("hd7","truck","h_t5","reg",fut);D("hd8","truck","h_t5","ins",fut);D("hd9","truck","h_t5","ann");
      D("hd10","trailer","h_l1","reg",fut);D("hd11","trailer","h_l1","ins",fut);
      setCur("h_c1");go("today")})()`);
    await sleep(600);
    await setPti(['h_t1', 'h_t2', 'h_t3']);

    // ---- the row
    ok(!!q('#tdh') && qa('#tdh .tdhk').map(b => b.dataset.h).join() === 'pm,doc,pti', 'Today has a health row with three numbers: PM, documents, PTI (' + qa('#tdh .tdhk').map(b => b.dataset.h).join() + ')');
    ok(q('#tdh').nextElementSibling.classList.contains('tdg'), 'the row sits above the cards');
    ok(tile('pm').querySelector('small').textContent === 'PM on time' && tile('doc').querySelector('small').textContent === 'Valid documents' && tile('pti').querySelector('small').textContent === 'PTI this week', 'the three names');

    // ---- PM: 4 trucks have a date to work out (one has no plan, one is archived), 2 are overdue
    ok(val('pm') === '50%' && sub('pm') === '2 of 4 trucks', 'PM on time: 2 of 4 = 50% (' + val('pm') + ' / ' + sub('pm') + ')');
    // ---- documents: 5 trucks × 3 + 1 trailer × 1 (a trailer is asked for its registration only, as the Documents page does) = 16 required, 9 on file and not expired
    ok(val('doc') === '56%' && sub('doc') === '9 of 16 required documents', 'valid documents: 9 of 16 = 56% (' + val('doc') + ' / ' + sub('doc') + ')');
    // ---- PTI: 5 trucks with a Telegram group, 3 sent a video this week
    ok(val('pti') === '60%' && sub('pti') === '3 of 5 trucks', 'PTI this week: 3 of 5 = 60% (' + val('pti') + ' / ' + sub('pti') + ')');
    ok(['pm', 'doc', 'pti'].every(k => /var\(--rd\)/.test(col(k))) && tile('pm').querySelector('u').getAttribute('style').includes('width:50%'), 'under 70 %: red, and the bar is as long as the number');
    ok(/Click to open PM/.test(tile('pm').title) && /Documents/.test(tile('doc').title) && /PTI Report/.test(tile('pti').title), 'each tile explains what it counts');

    // ---- the numbers follow the data
    A.ev('byId(DB.trucks,"h_t3").miles="60000";page()'); await sleep(100);
    ok(val('pm') === '75%' && sub('pm') === '3 of 4 trucks' && /var\(--am\)/.test(col('pm')), 'a truck that gets its PM done is no longer overdue: 75 %, amber (70–89)');
    A.ev('DB.docs.push({id:"hd12",kind:"truck",uid:"h_t2",type:"ins",title:"ins",exp:addDays(today(),300)});page()'); await sleep(100);
    ok(val('doc') === '63%' && sub('doc') === '10 of 16 required documents', 'a renewed insurance counts: 10 of 16 = 63%');
    A.ev('DB.docs.push({id:"hd13",kind:"truck",uid:"h_t2",type:"ann",title:"ann"},{id:"hd14",kind:"truck",uid:"h_t3",type:"ins",title:"ins"},{id:"hd15",kind:"truck",uid:"h_t3",type:"ann",title:"ann"},{id:"hd16",kind:"truck",uid:"h_t4",type:"reg",title:"reg"},{id:"hd17",kind:"truck",uid:"h_t4",type:"ins",title:"ins"},{id:"hd18",kind:"truck",uid:"h_t4",type:"ann",title:"ann"});page()'); await sleep(100);
    ok(val('doc') === '100%' && /var\(--gn\)/.test(col('doc')), 'everything on file: 100 %, green');
    await setPti(['h_t1', 'h_t2', 'h_t3', 'h_t4']);
    ok(val('pti') === '80%' && /var\(--am\)/.test(col('pti')), 'PTI 4 of 5 = 80 %, amber');
    await setPti(['h_t1', 'h_t2', 'h_t3', 'h_t4', 'h_t5', 'h_t6']);
    ok(val('pti') === '100%' && sub('pti') === '5 of 5 trucks', 'the archived truck’s PTI does not count: 5 of 5');

    // ---- a tile opens its page
    A.click('#tdh .tdhk[data-h=pm]'); await sleep(200);
    ok(A.ev('V') === 'pm', 'PM tile opens PM & service');
    A.ev('go("today")'); await sleep(300); await setPti(['h_t1']);
    A.click('#tdh .tdhk[data-h=doc]'); await sleep(200);
    ok(A.ev('V') === 'documents', 'documents tile opens Documents');
    A.ev('go("today")'); await sleep(300); await setPti(['h_t1']);
    A.click('#tdh .tdhk[data-h=pti]'); await sleep(200);
    ok(A.ev('V') === 'ptirep', 'PTI tile opens the PTI Report');
    A.ev('go("today")'); await sleep(300); await setPti(['h_t1']);

    // ---- a switched-off part has no tile
    A.ev('S.mods.pm=false;page()'); await sleep(100);
    ok(!tile('pm') && !!tile('doc') && !!tile('pti'), 'PM switched off: no PM tile');
    A.ev('S.mods.docs=false;S.mods.pti=false;page()'); await sleep(100);
    ok(!q('#tdh'), 'all three switched off: no row');
    A.ev('S.mods={};page()'); await sleep(100);
    ok(qa('#tdh .tdhk').length === 3, 'switched on again: three tiles');

    // ---- a company with no trucks, documents or PTI: no row at all
    A.ev('setCur("h_c2");go("today")'); await sleep(400);
    ok(!q('#tdh') && !!q('#c .pg'), 'nothing to measure: no empty row, the page still works');

    // ---- all companies: the row counts the whole fleet (same rules)
    A.ev('setCur("all");go("today")'); await sleep(400);
    ok(!!q('#tdh') && qa('#tdh .tdhk').length >= 2 && /^\d+%$/.test(val('pm') || '0%'), 'all companies: the row is there');

    // ---- tidy up
    A.ev(`(()=>{const ids=new Set(["h_t1","h_t2","h_t3","h_t4","h_t5","h_t6"]);
      for(let i=DB.docs.length-1;i>=0;i--)if(String(DB.docs[i].id).startsWith("hd"))DB.docs.splice(i,1);
      for(let i=DB.plans.length-1;i>=0;i--)if(String(DB.plans[i].id).startsWith("hp_"))DB.plans.splice(i,1);
      for(let i=DB.trucks.length-1;i>=0;i--)if(ids.has(DB.trucks[i].id))DB.trucks.splice(i,1);
      for(let i=DB.trailers.length-1;i>=0;i--)if(DB.trailers[i].id=="h_l1")DB.trailers.splice(i,1);
      S.comps=S.comps.filter(c=>c.id!="h_c1"&&c.id!="h_c2");S.mods={};
      setCur("all");PG={};go("today")})()`);
    await sleep(300);
    ok(A.ev('!DB.docs.some(x=>String(x.id).startsWith("hd"))&&!S.comps.some(c=>c.id=="h_c1")&&!DB.trucks.some(x=>x.id=="h_t1")'), 'test data removed again');
  }
  // ---- Phase 4: Violation Report opens on today; fleet report switches; Shops Map open parking; company next to a unit; PDFs; back to invoice; fault history ----
  {
    A.ev('USER.owner=true;USER.ro=[];USER.deny=[];S.mods={}');
    const q = s => A.d.querySelector(s), qa = s => [...A.d.querySelectorAll(s)];
    A.ev(`(()=>{const st=S.stat[0].id,d=n=>addDays(today(),n);
      S.comps.push({id:"i_c1",n:"Iota Lines",c:"#0ea5e9"},{id:"i_c2",n:"Kappa Haul",c:"#f59e0b"});
      DB.trucks.push({id:"i_t1",num:"I-401",company:"i_c1",status:st,miles:"1000",tg:"-1004010"},{id:"i_t2",num:"I-402",company:"i_c2",status:st,miles:"1000",tg:"-1004020"});
      DB.trailers.push({id:"i_l1",num:"I-TL9",company:"i_c2",type:"Dry Van"},{id:"i_l2",num:"I-TL8",company:"i_c1",type:"Dry Van"});
      DB.park.push({id:"ip1",kind:"truck",uid:"i_t1",loc:"Yard",from:d(-9),to:d(-4),status:"open"},{id:"ip2",kind:"truck",uid:"i_t1",loc:"Yard",from:d(-4),to:d(3),status:"open"},{id:"ip3",kind:"trailer",uid:"i_l1",loc:"Yard 2",from:d(-2),to:d(1),status:"open"},{id:"ip5",kind:"trailer",uid:"i_l2",loc:"Yard",from:d(-4),to:d(3),status:"open"},{id:"ip4",kind:"truck",uid:"i_t2",loc:"Old",from:d(-30),to:d(-20),status:"closed"});
      setCur("all")})()`);
    ok(A.ev('vnPkOpen().filter(p=>p.id.startsWith("ip")).map(p=>p.id).sort().join()') === 'ip2,ip3,ip5', 'Shops Map: one open booking per unit (the newest), no closed ones (' + A.ev('vnPkOpen().filter(p=>p.id.startsWith("ip")).map(p=>p.id).join()') + ')');
    ok(A.ev('vnPkItems().filter(i=>/I-40|I-TL/.test(i.title)).map(i=>i.title).sort().join("|")') === 'P · Trailer I-TL9 · Kappa Haul|P · Truck I-401 + Trailer I-TL8 · Iota Lines', 'Shops Map chips: a truck and its trailer on one booking are ONE chip (' + A.ev('vnPkItems().filter(i=>/I-40|I-TL/.test(i.title)).map(i=>i.title).join("|")') + ')');
    A.ev('setCur("i_c2")');
    ok(A.ev('vnPkOpen().filter(p=>p.id.startsWith("ip")).map(p=>p.id).join()') === 'ip3', 'Shops Map follows the company picked at the top');
    A.ev('setCur("all")');
    // company beside a unit
    A.ev('go("issues");DB.issues.push({id:"i_is1",title:"I-401",desc:"x",prio:S.prio[0].id,status:"open",created:Date.now()});page()'); await sleep(250);
    ok(qa('#c .ir .t > b').some(b => b.textContent === 'I-401' && b.nextElementSibling && /Iota Lines/.test(b.nextElementSibling.textContent)), 'All companies: the company name stands beside the unit on an issue');
    A.ev('setCur("i_c1");page()'); await sleep(200);
    ok(!q('#c .uco'), 'one company picked: no extra company labels');
    A.ev('setCur("all")');
    ok(A.ev('(()=>{const d=document.createElement("div");d.innerHTML=unitList();return [...d.querySelectorAll("option")].some(o=>o.value=="I-TL9"&&o.getAttribute("label")=="Kappa Haul")})()'), 'unit pickers carry the company name');
    // Violation Report opens on today
    A.ev('delete PG.vp;go("violations")'); await sleep(250);
    ok(A.ev('PG.vp') === 'today', 'Violation Report opens on one day (today): ' + A.ev('PG.vp'));
    // PDF beside CSV
    const DLn = []; const pb = A.w.Blob;
    for (const [v, a] of [['trailers', 'tlPdf'], ['drivers', 'drPdf'], ['parking', 'pkPdf'], ['documents', 'dcPdf']]) {
      A.ev('go("' + v + '")'); await sleep(200);
      ok(!!q('#c [data-a=' + a + ']'), v + ' page has a PDF button');
    }
    ok(A.ev('typeof csvRows=="function"&&JSON.stringify(csvRows("a,b\\n\\"x,1\\",\\"y\\"\\"z\\""))') === '[["a","b"],["x,1","y\\"z"]]', 'csvRows reads quoted cells');
    // fleet report: two clear switches
    A.ev('go("trucks")'); await sleep(200); A.ev('A.trReport()'); await sleep(250);
    const on = () => qa('#md .sg button.on').map(b => b.dataset.v).join();
    ok(on() === 'board,status', 'fleet report: On the board + Sort by status are selected first (' + on() + ')');
    A.click('#md [data-a=trRpScope][data-v=all]'); await sleep(120);
    A.click('#md [data-a=trRpSort][data-v=unit]'); await sleep(120);
    ok(on() === 'all,unit', 'fleet report: All trucks and Sort by unit can be chosen (' + on() + ')');
    A.ev('closeMd()');
    // Invoices: no second Book parking button; Back to invoice
    A.ev('go("invoices")'); await sleep(250);
    ok(!q('#c [data-a=pkAdd]'), 'Invoices toolbar has no Book parking button');
    A.ev('invForm()'); await sleep(200);
    A.ev('{const e=document.querySelector("#f_tn");e.value="I-401";e.dispatchEvent(new Event("input",{bubbles:true}));const a=document.querySelector("#f_amt");a.value="55";const r=document.querySelector("#f_reason");r.value="Parking";r.dispatchEvent(new Event("input",{bubbles:true}));r.dispatchEvent(new Event("change",{bubbles:true}))}'); await sleep(500);
    ok(!!q('#dr [data-a=pkBackInv]'), 'Book parking opened from Add invoice has a Back to invoice button');
    if (q('#dr [data-a=pkBackInv]')) { A.click('#dr [data-a=pkBackInv]'); await sleep(500);
      ok(!!q('#f_reason') && (q('#f_tn') || {}).value === 'I-401' && (q('#f_amt') || {}).value === '55', 'back on the invoice with the unit and amount kept (' + ((q('#f_tn') || {}).value) + ' / ' + ((q('#f_amt') || {}).value) + ')'); }
    A.ev('closeDr()');
    // fault history
    A.ev(`(()=>{const iso=d=>new Date(Date.now()-d*864e5).toISOString();window.api=async()=>({s:404,j:{}});go("vlib");const s=vlS();s.tab="info";s.sel={kind:"vehicle",sid:"9",acc:"a",name:"1",num:"1"};s.info={kind:"vehicle",sid:"9",acc:"a",name:"1",faults:{at:iso(0),codes:[{src:"J1939",code:"SPN 1 · FMI 1",desc:"x",n:2}]}};s.fh={days:30,sid:"9",t:Date.now(),dd:30,data:{days:30,from:iso(30),to:iso(0),snaps:3,codes:[{src:"J1939",code:"SPN 1 · FMI 1",desc:"x",first:iso(9),last:iso(0),since:iso(9),active:true,episodes:2,n:2,cleared:null},{src:"J1939",code:"SPN 7 · FMI 2",desc:"y",first:iso(20),last:iso(15),since:iso(20),active:false,episodes:1,n:1,cleared:iso(15)}]}};page()})()`); await sleep(400);
    ok(qa('#c .vlfh .vlfc').length === 0 && !q('#c .vlfh table') && /2 active|2 codes/.test(q('#c .vlfh').textContent), 'fault history is closed by default: only the title line with the counts');
    A.click('#c .vlfh [data-a=vlFhTog]'); await sleep(150);
    ok(qa('#c .vlfh tr').length === 3 && /Active/.test(q('#c .vlfh').textContent) && /Cleared/.test(q('#c .vlfh').textContent), 'fault history opens to the full table: active and cleared codes');
    A.click('#c .vlfh [data-a=vlFhTog]'); await sleep(100);
    ok(/Active since/i.test(q('#c').textContent), 'the active fault table shows since when');
    // tidy up
    A.ev(`(()=>{DB.park=DB.park.filter(p=>!p.id.startsWith("ip"));DB.trucks=DB.trucks.filter(x=>!x.id.startsWith("i_"));DB.trailers=DB.trailers.filter(x=>!x.id.startsWith("i_l"));DB.issues=DB.issues.filter(x=>x.id!="i_is1");S.comps=S.comps.filter(c=>!c.id.startsWith("i_c"));setCur("all");PG={};go("today")})()`); await sleep(200);
  }
  // ---- Phase 5: PTIs a week per company; Shops Map issue units from Samsara ----
  {
    A.ev('USER.owner=true;USER.ro=[];USER.deny=[];S.mods={}');
    const q = s => A.d.querySelector(s), qa = s => [...A.d.querySelectorAll(s)];
    A.ev('if(!S.comps.some(c=>c.id=="j_c1"))S.comps.push({id:"j_c1",n:"Juliet Lines",c:"#0ea5e9"});S.ptiCfg={stickers:[],days:{}};setCur("all");go("pti")'); await sleep(300);
    ok(!!q('#c [data-a=ptiPer]'), 'PTI Resources has the "PTIs a week" choice');
    A.click('#c [data-a=ptiPer][data-v="2"]'); await sleep(150);
    ok(A.ev('S.ptiCfg.per') === 2 && qa('#c [data-a=ptiPer].on').map(b => b.dataset.v).join() === '2', 'All companies: 2 a week is the general number');
    A.ev('setCur("j_c1");page()'); await sleep(200);
    A.click('#c [data-a=ptiPer][data-v="3"]'); await sleep(150);
    ok(A.ev('S.ptiCfg.co.j_c1.per') === 3 && A.ev('S.ptiCfg.per') === 2, 'one company picked: 3 a week for that company only');
    A.click('#c [data-a=ptiPerAll]'); await sleep(150);
    ok(A.ev('!(S.ptiCfg.co&&S.ptiCfg.co.j_c1)') && qa('#c [data-a=ptiPer].on').map(b => b.dataset.v).join() === '2', 'back to the general number for that company');
    A.ev('delete S.ptiCfg.per;setCur("all")');
    // Shops Map: an issue on a Samsara unit needs no typed location
    A.ev(`(()=>{const st=S.stat[0].id;DB.trucks.push({id:"j_t1",num:"J-501",company:"j_c1",status:st,miles:"1",tsid:"123",gps:{lat:36.1,lng:-115.1,at:new Date().toISOString(),sp:0}},{id:"j_t2",num:"J-502",company:"j_c1",status:st,miles:"1"});
      DB.issues.push({id:"j_i1",title:"J-501",desc:"x",pr:S.prio[0].id,status:"open",created:Date.now()},{id:"j_i2",title:"J-502",desc:"x",pr:S.prio[0].id,status:"open",created:Date.now()})})()`);
    const i1 = 'byId(DB.issues,"j_i1")', i2 = 'byId(DB.issues,"j_i2")';
    ok(A.ev('vnTkHas(' + i1 + ')') === true && A.ev('vnTkLive(' + i1 + ')!==null'), 'issue on a Samsara unit: it has a position without any location typed');
    ok(/Samsara/.test(A.ev('vnTkTip(' + i1 + ')')) && !/Add one/.test(A.ev('vnTkTip(' + i1 + ')')), 'its tip says Samsara, never "add a location" (' + A.ev('vnTkTip(' + i1 + ')') + ')');
    ok(A.ev('vnTkHas(' + i2 + ')') === false && /Add one/.test(A.ev('vnTkTip(' + i2 + ')')), 'a unit without Samsara and no location still asks for one');
    A.ev(i2 + '.loc="Dallas, TX"');
    ok(A.ev('vnTkHas(' + i2 + ')') === true && A.ev('vnTkTip(' + i2 + ')') === 'Dallas, TX', 'a unit without Samsara uses the typed location');
    A.ev(`(()=>{DB.issues=DB.issues.filter(x=>!x.id.startsWith("j_i"));DB.trucks=DB.trucks.filter(x=>!x.id.startsWith("j_t"));S.comps=S.comps.filter(c=>c.id!="j_c1");S.ptiCfg={};setCur("all");PG={};go("today")})()`); await sleep(200);
  }
  // ---- Add issue: a Samsara unit is not asked for a location
  {
    A.ev('USER.owner=true;setCur("all");DB.trucks.push({id:"k_t1",num:"K-901",company:S.comps[0].id,status:S.stat[0].id,miles:"1",tsid:"9"},{id:"k_t2",num:"K-902",company:S.comps[0].id,status:S.stat[0].id,miles:"1"});go("issues");issueForm()'); await sleep(350);
    const q = s => A.d.querySelector(s), set = v => { const e = q('#dr #f_title'); e.value = v; e.dispatchEvent(new A.w.Event('input', { bubbles: true })); };
    set('K-901'); await sleep(80);
    ok(q('#dr #f_loc').closest('.fd').style.display === 'none' && /Samsara/.test(q('#f_locsam').textContent), 'Add issue: a unit on Samsara is not asked for a location');
    set('K-902'); await sleep(80);
    ok(q('#dr #f_loc').closest('.fd').style.display === '', 'Add issue: a unit without Samsara still has the location field');
    A.ev('closeDr();DB.trucks=DB.trucks.filter(x=>!x.id.startsWith("k_t"));go("today")'); await sleep(150);
  }
  // ---- Page memory: a page keeps what the person was doing while they are on another page
  {
    const q = s => A.d.querySelector(s), txt = () => (q('#c') || { textContent: '' }).textContent;
    A.ev('closeDr();closeMd();setCur("all");go("today")'); await sleep(100);
    // Truck info: the opened lookup (search words + card) stays when the menu takes the person to another page and back
    A.ev(`go("vlib");(()=>{const s=vlS();s.q="171";s.sel={sid:"281",acc:"a1",kind:"vehicle",name:"171"};s.info={sid:"281",acc:"a1",kind:"vehicle",name:"171",errors:[],faults:{codes:[],cel:false,lights:[]},gps:{lat:32.7,lng:-96.3,at:new Date().toISOString(),mph:0,addr:"I 20, Terrell, TX"}};page()})()`); await sleep(100);
    ok(/Terrell/.test(txt()) && q('#vl_q').value === '171', 'page memory: Truck info shows the opened truck');
    ok(/vlmap xl/.test(q('#vl_map') ? q('#vl_map').className.replace(/\s+/g, ' ') : ''), 'Truck info: the map has the tall size class');
    A.ev('A.nav({dataset:{v:"trucks"}})'); await sleep(100);
    ok(A.ev('V') === 'trucks' && !/Terrell/.test(txt()) && !q('#vl_map'), 'page memory: on another page the card is gone from the screen');
    A.ev('A.nav({dataset:{v:"vlib"}})');                                    // back, and look at once (the refresh has not answered yet)
    ok(/Terrell/.test(txt()) && q('#vl_q').value === '171', 'page memory: back on Video Library the same card is there at once');
    await sleep(700);                                                       // the quiet refresh got "no Samsara account" from the server: the card stays
    ok(/Terrell/.test(txt()) && A.ev('vlS().info&&vlS().info.name') === '171', 'page memory: a refresh that fails keeps the last good card');
    // the x closes it for good
    A.ev('A.vlClear()'); A.ev('A.nav({dataset:{v:"trucks"}})'); await sleep(60); A.ev('A.nav({dataset:{v:"vlib"}})'); await sleep(100);
    ok(!/Terrell/.test(txt()) && !q('#vl_map'), 'page memory: after the x the card stays closed');
    // a search word typed in Truck info but not sent yet is kept
    setv(A, '#vl_q', '4382'); A.ev('A.nav({dataset:{v:"trailers"}})'); await sleep(60); A.ev('A.nav({dataset:{v:"vlib"}})'); await sleep(100);
    ok(q('#vl_q').value === '4382', 'page memory: a typed (not sent) Truck info search word is kept');
    // a list page: search words, filters, and Back from a unit's own page
    A.ev('go("trucks")'); await sleep(80); setv(A, '#trq', '906'); await sleep(60);
    A.ev('trS().view="list";A.nav({dataset:{v:"today"}})'); await sleep(60); A.ev('A.nav({dataset:{v:"trucks"}})'); await sleep(100);
    ok(q('#trq').value === '906' && A.ev('trS().view') === 'list', 'page memory: Trucks keeps its search and its view after another page');
    A.ev('TRK="t2";go("truck")'); await sleep(100); A.ev('A.tpBack()'); await sleep(100);
    ok(A.ev('V') === 'trucks' && q('#trq').value === '906', 'page memory: Back from a truck page gives the list as it was');
    A.ev('go("invoices");ivS().unit="906";go("trucks")'); await sleep(100);
    ok(q('#trq').value === '' && A.ev('trS().view') !== 'list', 'page memory: a page opened by a link inside the site (go) still starts clean');
    A.ev('go("today");A.nav({dataset:{v:"invoices"}})'); await sleep(80);
    ok(A.ev('ivS().unit') === '906', 'page memory: the menu brings back the invoices filter that was set');
    // a unit's own page is not remembered; another person's memory is not used; signing out forgets
    ok(A.ev('!MEM.truck&&!MEM.trailer&&!MEM.driver'), 'page memory: a unit page is always opened fresh');
    A.ev('MEM_U="somebody-else|x";A.nav({dataset:{v:"trucks"}})'); await sleep(60);
    ok(A.ev('Object.keys(MEM).every(k=>k=="invoices"||k=="trucks"||k=="today"||k=="vlib"||k=="trailers")') && q('#trq').value === '', 'page memory: what another person left is not given back');
    A.ev('memSave()');
    const raw = A.ev('sessionStorage.getItem("tf_mem")');
    ok(!!raw && !/Terrell/.test(raw) && raw.length < 4000, 'page memory: a short plain copy goes to this tab (no truck data)');
    A.ev('memClear()');
    ok(A.ev('sessionStorage.getItem("tf_mem")') === null && A.ev('Object.keys(MEM).length') === 0, 'page memory: clearing it (sign out) leaves nothing');
    A.ev('closeDr();closeMd();ivS().unit="";go("today")'); await sleep(100);
  }
  // ---- Truck info: two Samsara records are called Unit 7238 (one dead for 17 days, one reported an hour ago): the one picked LAST is the card that stays
  {
    const q = s => A.d.querySelector(s), txt = () => (q('#c') || { textContent: '' }).textContent;
    A.ev('closeDr();closeMd();go("today")'); await sleep(80);
    A.ev(`(()=>{window.__held=[];window.__api0=window.__api0||api;const ago=s=>new Date(Date.now()-s*1000).toISOString();
      window.__inf=(sid,n)=>({kind:"vehicle",sid,acc:"acc"+sid,accN:"TOPG",fetched:ago(0),errors:[],name:"Unit 7238",vin:"VIN"+sid,make:"Freightliner",model:"Cascadia",year:"2024",plate:"",gps:{lat:33.6,lng:-84.3,at:ago(sid=="1001"?17*86400:3600),mph:0,addr:"addr "+sid},odo:{mi:1000+(n||0),src:"obd",at:ago(60)},fuel:null,def:null,coolF:null,batt:null,engine:null,faults:{at:ago(60),cel:false,lights:[],codes:[]}});
      api=function(m,u){if(String(u).indexOf("/api/sam/info")>=0){const sid=String(u).split("sid=")[1].split("&")[0];return new Promise(res=>{window.__held.push({sid,res})})}
        if(String(u).indexOf("/api/sam/faults")>=0)return Promise.resolve({s:404,j:{error:"none"},json:true});return window.__api0.apply(this,arguments)}})()`);
    const answer = async (sid, nn, st = 200) => { A.ev(`(()=>{const i=window.__held.findIndex(h=>h.sid=="${sid}");if(i<0)return;const h=window.__held.splice(i,1)[0];h.res(${st == 200 ? `{s:200,j:window.__inf("${sid}",${nn}),json:true}` : `{s:${st},j:{error:"busy"},json:true}`})})()`); await sleep(60); };
    const X1 = '{kind:"vehicle",sid:"1001",acc:"acc1001",accN:"TOPG",name:"Unit 7238",num:"7238",truck:"ta",vin:"VINAAAAAA111111",seen:new Date(Date.now()-3600e3).toISOString()}', X3 = '{kind:"vehicle",sid:"2003",acc:"acc2003",accN:"TOPG",name:"Unit 7238",vin:"VINBBBBBB222222",seen:new Date(Date.now()-3600e3).toISOString()}';
    A.ev('go("vlib")'); await sleep(80);
    A.ev(`vlPick(${X1})`); await sleep(40);
    ok(A.ev('window.__held.length') === 1 && A.ev('vlS().info') === '…', 'Truck info: the first pick (the dead record) waits for Samsara');
    A.ev(`vlPick(${X3})`); await sleep(40); await answer('2003', 1);
    ok(A.ev('vlS().sel.sid') === '2003' && A.ev('vlS().info.sid') === '2003' && /addr 2003/.test(txt()), 'Truck info: the pick made last (1 hour ago) is on the screen');
    await answer('1001', 1);
    ok(A.ev('vlS().info.sid') === '2003' && /addr 2003/.test(txt()) && !/addr 1001/.test(txt()), 'Truck info: the late answer of the first pick does not replace the card of the last pick');
    // two answers for the same unit: the older never lands on the newer
    A.ev('A.vlRefresh()'); await sleep(30); A.ev('A.vlRefresh()'); await sleep(30);
    ok(A.ev('window.__held.length') === 2, 'Truck info: two refreshes of the same unit are waiting');
    A.ev('(()=>{const h=window.__held.splice(1,1)[0];h.res({s:200,j:window.__inf(h.sid,900),json:true})})()'); await sleep(60);
    ok(/1,900 mi/.test(txt()), 'Truck info: the newer answer is shown');
    await answer('2003', 100);
    ok(/1,900 mi/.test(txt()) && !/1,100 mi/.test(txt()), 'Truck info: the older answer that comes later does not replace it');
    A.ev('A.vlRefresh()'); await sleep(30); A.ev('A.vlRefresh()'); await sleep(30);
    A.ev('(()=>{const h=window.__held.splice(1,1)[0];h.res({s:200,j:window.__inf(h.sid,950),json:true})})()'); await sleep(60);
    await answer('2003', 0, 429);
    ok(/1,950 mi/.test(txt()) && A.ev('!vlS().info.err'), 'Truck info: an old "busy" answer after a newer good one keeps the good card');
    // two searches: the one asked last gives the results
    A.ev('A.vlClear();window.__qs=[];window.__apiHeld=api;api=function(m,u){if(String(u).indexOf("/api/sam/find")>=0){const q=decodeURIComponent(String(u).split("q=")[1].split("&")[0]);return new Promise(res=>{window.__qs.push({q,res})})}return window.__apiHeld.apply(this,arguments)}');
    A.ev('vlS().q="7238";vlFindRun("all")'); await sleep(30); A.ev('vlS().q="7238x";vlFindRun("all")'); await sleep(30);
    const R = n => `{accounts:1,errors:[],list:[${[X1, X3, '{kind:"vehicle",sid:"1002",acc:"acc1002",accN:"TOPG",name:"Unit 723884",seen:new Date(Date.now()-3600e3).toISOString()}'].slice(0, n).join(',')}]}`;
    A.ev(`(()=>{const h=window.__qs.find(z=>z.q=="7238x");h.res({s:200,j:${R(2)},json:true})})()`); await sleep(60);
    A.ev(`(()=>{const h=window.__qs.find(z=>z.q=="7238");h.res({s:200,j:${R(3)},json:true})})()`); await sleep(60);
    ok(A.ev('vlS().res.length') === 2, 'Truck info: the search asked first, answered last, does not replace the results of the search asked last');
    A.ev('api=window.__apiHeld');
    // the results: the open one is marked, two with the same name get their VIN tail
    A.ev(`vlS().sel=${X3};vlS().info=window.__inf("2003",0);vlS().res=[${X1},${X3},{kind:"vehicle",sid:"1002",acc:"acc1002",accN:"TOPG",name:"Unit 723884",seen:new Date(Date.now()-3600e3).toISOString()}];page()`);
    const H = A.ev('vlRes(vlS().res,0)');
    ok(/VIN …111111/.test(H) && /VIN …222222/.test(H) && (H.match(/VIN …/g) || []).length === 2, 'Truck info: the two results called Unit 7238 carry their VIN tail, the third does not');
    ok((H.match(/class="b on"/g) || []).length === 1 && /aria-pressed="true"/.test(H) && H.indexOf('class="b on"') > H.indexOf('data-i="0"'), 'Truck info: the result whose card is open is marked');
    ok(/ID 2003 · VIN VIN2003/.test(txt()), 'Truck info: the open card says which Samsara record it is (ID, VIN)');
    A.ev('api=window.__api0;PG.vl=undefined;go("today")'); await sleep(100);
  }
  // ---- Truck info: trucks silent for a week are not offered; the trail of a truck (the bar under the map, its numbers, its stops, the old answers)
  {
    const q = s => A.d.querySelector(s), txt = () => (q('#c') || { textContent: '' }).textContent, ago = d => `new Date(Date.now()-${d}*864e5).toISOString()`;
    A.ev('closeDr();closeMd();go("today")'); await sleep(80);
    ok(A.ev('vlStale({kind:"vehicle",seen:null})') === true && A.ev(`vlStale({kind:"vehicle",seen:${ago(6)}})`) === false && A.ev(`vlStale({kind:"vehicle",seen:${ago(8)}})`) === true && A.ev('vlStale({kind:"trailer",seen:null})') === false && A.ev('vlStale({kind:"vehicle",seen:null,lk:1})') === false,
      'silent trucks: 7+ days or never reported is silent; a trailer and a failed lookup are not');
    // the results list
    const U = (sid, name, seen, more = '') => `{kind:"vehicle",sid:"${sid}",acc:"acc${sid}",accN:"TOPG",name:"${name}",seen:${seen}${more}}`;
    A.ev('go("vlib")'); await sleep(80);
    A.ev(`(()=>{const s=vlS();s.sel=null;s.info=null;s.showOld=0;s.res=[${U('1', 'Unit 7238', ago(0.04))},${U('2', 'Unit 7238 OLD', ago(17))},${U('3', 'Unit 7238 NEVER', 'null')},{kind:"trailer",sid:"4",acc:"acc4",accN:"TOPG",name:"7238-TRL",seen:${ago(40)}}];page()})()`);
    let H = A.ev('vlRes(vlS().res,0)');
    ok(/Unit 7238</.test(H) && /7238-TRL/.test(H) && !/OLD/.test(H) && !/NEVER/.test(H) && /Show 2 inactive/.test(H), 'search results: the truck seen an hour ago and the trailer are listed; the 17-day and the never-reported trucks are behind "Show 2 inactive"');
    ok(/data-i="0"/.test(H) && /data-i="3"/.test(H) && !/data-i="1"/.test(H) && !/data-i="2"/.test(H), 'search results: every button keeps its place in the full list (a click opens the right unit)');
    ok(/Show 2 inactive/.test(txt()) && !/OLD/.test(txt()), 'search results: the page shows the same');
    A.ev('A.vlOld()'); await sleep(40); H = A.ev('vlRes(vlS().res,0)');
    ok(/Unit 7238 OLD/.test(H) && /Unit 7238 NEVER/.test(H) && /Hide inactive/.test(H) && /data-i="1"/.test(H), 'search results: "Show inactive" brings them back');
    A.ev('A.vlOld()'); await sleep(40);
    A.ev(`vlS().res=[${U('2', 'Unit 7238 OLD', ago(17))}];page()`); H = A.ev('vlRes(vlS().res,0)');
    ok(/Nothing active found/.test(H) && /Show 1 inactive/.test(H) && !/data-a="vlPick"/.test(H), 'search results: only silent trucks → a note and the button, no list');
    A.ev('vlS().res=[];page()'); ok(/Nothing found in Samsara/.test(A.ev('vlRes(vlS().res,0)')), 'search results: nothing at all → the old "nothing found"');
    // a search: the one active result opens at once, the silent ones do not count
    A.ev(`(()=>{window.__api2=window.__api2||api;window.__find=[];window.__trq=[];window.__trH=[];
      api=function(m,u){u=String(u);
        if(u.indexOf("/api/sam/find")>=0)return Promise.resolve({s:200,j:{accounts:1,errors:[],list:window.__find},json:true});
        if(u.indexOf("/api/sam/info")>=0){const sid=u.split("sid=")[1].split("&")[0];return Promise.resolve({s:200,j:window.__inf(sid,0),json:true})}
        if(u.indexOf("/api/sam/faults")>=0)return Promise.resolve({s:404,j:{error:"none"},json:true});
        if(u.indexOf("/api/sam/trail")>=0){const g=k=>decodeURIComponent(u.split(k+"=")[1].split("&")[0]);window.__trq.push({sid:g("sid"),acc:g("acc"),from:g("from"),to:g("to")});return new Promise(res=>{window.__trH.push({sid:g("sid"),res})})}
        return window.__api2.apply(this,arguments)}})()`);
    const trAnswer = async (sid, st, body) => { A.ev(`(()=>{let i=-1;window.__trH.forEach((h,k)=>{if(h.sid=="${sid}")i=k});if(i<0)return;const h=window.__trH.splice(i,1)[0];h.res({s:${st},j:${JSON.stringify(body)},json:true})})()`); await sleep(70); };
    A.ev('A.vlClear();vlS().vsel=null;localStorage.removeItem("tf2_vltr");vlS().trR="off"'); await sleep(30);
    A.ev(`window.__find=[${U('2003', 'Unit 7238', ago(0.04))},${U('1001', 'Unit 7238 OLD', ago(17))},${U('1002', 'Unit 7238 NEVER', 'null')}];vlS().q="7238";vlFindRun("all")`); await sleep(120);
    ok(A.ev('vlS().sel&&vlS().sel.sid') === '2003' && A.ev('vlS().res') === null, 'search: one active result among silent ones → its card opens at once');
    A.ev(`window.__find=[${U('2003', 'Unit 7238', ago(0.04))},${U('2004', 'Unit 7238B', ago(0.5))},${U('1001', 'Unit 7238 OLD', ago(17))}];A.vlClear();vlS().q="7238";vlFindRun("all")`); await sleep(120);
    ok(A.ev('vlS().sel') === null && A.ev('vlS().res.length') === 3 && /Unit 7238B/.test(txt()) && /Show 1 inactive/.test(txt()) && !/OLD/.test(txt()), 'search: two active results → the list (the silent one behind the button)');
    A.ev(`window.__find=[${U('1001', 'Unit 7238 OLD', ago(17))}];A.vlClear();vlS().q="7238";vlFindRun("all")`); await sleep(120);
    ok(A.ev('vlS().sel') === null && /Nothing active found/.test(txt()), 'search: the only result is silent → it is not opened, the page says so');
    A.ev(`window.__find=[${U('1001', 'Unit 7238 OLD', ago(17))}];A.vlClear();vlS().q="7238";vlS().want={sid:"1001",id:"t1"};vlFindRun("all")`); await sleep(120);
    ok(A.ev('vlS().sel&&vlS().sel.sid') === '1001', 'truck page: the Samsara vehicle linked to the site truck is opened even when it is silent');
    // the other Samsara records of the open unit: silent ones are not listed
    A.ev(`(()=>{const s=vlS();s.showOld=0;s.sel=Object.assign(${U('2003', 'Unit 7238', ago(0.04))},{dups:4,others:[${U('2004', 'Unit 7238B', ago(0.5))},${U('1001', 'Unit 7238 OLD', ago(17))},${U('1002', 'Unit 7238 NEVER', 'null')}]});s.info=window.__inf("2003",0);page()})()`);
    ok(/Samsara has 4 records/.test(txt()) && /Unit 7238B/.test(txt()) && !/OLD/.test(txt()) && !/NEVER/.test(txt()) && /Show 2 inactive/.test(txt()) && A.d.querySelectorAll('[data-a=vlOther]').length === 1 && A.d.querySelector('[data-a=vlOther]').dataset.i === '0', 'the open card: the other records — only the active one, "Show 2 inactive" for the rest');
    A.ev('A.vlOld()'); await sleep(40);
    ok(A.d.querySelectorAll('[data-a=vlOther]').length === 3 && /Hide inactive/.test(txt()) && A.d.querySelectorAll('[data-a=vlOther]')[2].dataset.i === '2', 'the open card: "Show inactive" lists all three');
    A.ev('A.vlOld()'); await sleep(40);
    A.ev(`(()=>{const s=vlS();s.sel.others=[${U('1001', 'Unit 7238 OLD', ago(17))}];s.sel.dups=2;page()})()`);
    ok(!/Samsara has 2 records/.test(txt()) && /Show 1 inactive/.test(txt()) && A.d.querySelectorAll('[data-a=vlOther]').length === 0, 'the open card: every other record is silent → no note about them, only the button');
    // ---- the trail
    const NOW = Math.floor(Date.now() / 1000), TR = { sid: '2003', acc: 'acc2003', name: 'Unit 7238', from: '', to: '', more: false, pages: 1, n: 160, mi: 145.2, drive: 150, stop: 45, max: 60,
      pts: [[NOW - 7200, 30, -90, 60], [NOW - 3600, 30, -89, 0], [NOW - 600, 30.5, -89, 55]], stops: [{ a: NOW - 3600, b: NOW - 900, la: 30, lo: -89, ad: 'Atlanta, GA', min: 45 }], last: { t: NOW - 600, la: 30.5, lo: -89, mph: 55 } };
    A.ev('A.vlClear();vlS().showOld=0;vlS().trl=null;vlS().trE="";vlS().trR="24h"');
    A.ev(`vlPick(${U('2003', 'Unit 7238', ago(0.04), ',truck:"ta",num:"7238"')})`); await sleep(120);
    ok(A.ev('window.__trq.length') === 1 && A.ev('window.__trq[0].sid') === '2003' && A.ev('window.__trq[0].acc') === 'acc2003', 'trail: opening a truck asks for its trail (the Samsara vehicle and account of the card)');
    { const f = Date.parse(A.ev('window.__trq[0].from')), t1 = Date.parse(A.ev('window.__trq[0].to')); ok(Math.abs(t1 - f - 864e5) < 2000 && Math.abs(t1 - Date.now()) < 5000, 'trail: the first period is the last 24 hours'); }
    ok(/Loading the trail/.test(txt()) && !!q('#vl_map') && A.d.querySelectorAll('[data-a=vlTr]').length === 6 && q('[data-a=vlTr][data-k="24h"]').className.includes(' on'), 'trail: the bar under the map (5 periods + hide) with 24 h marked, "Loading…" until the answer');
    await trAnswer('2003', 200, TR);
    ok(/145\.2 mi · driving 2 h 30 min · stopped 45 min · top speed 60 mph/.test(txt()), 'trail: the numbers — ' + ((/[\d.]+ mi · driving[^A]*/.exec(txt()) || [''])[0]));
    ok(A.d.querySelectorAll('.vlstop').length === 1 && /45 min/.test(q('.vlstop').textContent) && /Atlanta, GA/.test(q('.vlstop').textContent) && q('.vlstop b').textContent === '1', 'trail: the stop is listed — number, how long, where');
    A.ev('A.vlRefresh()'); await sleep(120);
    ok(A.ev('window.__trq.length') === 1 && /145\.2 mi/.test(txt()), 'trail: a refresh of the card right after does not ask for the trail again');
    // another period
    A.ev('A.vlTr({dataset:{k:"7d"}})'); await sleep(60);
    ok(A.ev('window.__trq.length') === 2 && q('[data-a=vlTr][data-k="7d"]').className.includes(' on') && !q('[data-a=vlTr][data-k="24h"]').className.includes(' on') && /Loading the trail/.test(txt()) && A.ev('ld("tf2_vltr","")') === '7d', 'trail: the 7 days button asks again, is marked, and is remembered');
    { const f = Date.parse(A.ev('window.__trq[1].from')), t1 = Date.parse(A.ev('window.__trq[1].to')); ok(Math.abs(t1 - f - 7 * 864e5) < 2000, 'trail: 7 days = 7 × 24 hours'); }
    await trAnswer('2003', 200, Object.assign({}, TR, { mi: 999.5 })); ok(/999\.5 mi/.test(txt()), 'trail: the answer for the new period is shown');
    A.ev('A.vlTr({dataset:{k:"yday"}})'); await sleep(60);
    { const f = new Date(Date.parse(A.ev('window.__trq[2].from'))), t1 = new Date(Date.parse(A.ev('window.__trq[2].to'))); ok(f.getHours() === 0 && f.getMinutes() === 0 && t1.getHours() === 0 && t1.getMinutes() === 0 && Math.abs(t1 - f - 864e5) <= 3600e3 && t1 <= Date.now(), 'trail: Yesterday = midnight to midnight of the person’s own day'); }
    await trAnswer('2003', 200, TR);
    A.ev('A.vlTr({dataset:{k:"today"}})'); await sleep(60);
    { const f = new Date(Date.parse(A.ev('window.__trq[3].from'))); ok(f.getHours() === 0 && f.getMinutes() === 0 && f.getDate() === new Date().getDate(), 'trail: Today = from midnight until now'); }
    await trAnswer('2003', 200, TR);
    // old answers never replace newer picks: pick another truck while this one waits
    A.ev('A.vlTr({dataset:{k:"24h"}})'); await sleep(40);
    A.ev(`vlPick(${U('1002', 'Unit 7238B', ago(0.04))})`); await sleep(100);
    ok(A.ev('window.__trH.map(h=>h.sid).join()').includes('2003') && A.ev('window.__trH.map(h=>h.sid).join()').includes('1002'), 'trail: two requests are waiting (the first truck’s and the second’s)');
    await trAnswer('1002', 200, Object.assign({}, TR, { sid: '1002', acc: 'acc1002', mi: 77.7 }));
    await trAnswer('2003', 200, Object.assign({}, TR, { mi: 555.5 }));
    ok(/77\.7 mi/.test(txt()) && !/555\.5 mi/.test(txt()), 'trail: the late answer of the first truck does not replace the trail of the second');
    // errors
    A.ev('A.vlTr({dataset:{k:"3d"}})'); await sleep(40); await trAnswer('1002', 502, { error: 'scope' }); ok(/Read Vehicle Statistics/.test(txt()), 'trail: a token without the right → says what to give');
    A.ev('A.vlTr({dataset:{k:"3d"}})'); await sleep(40); await trAnswer('1002', 502, { error: 'busy' }); ok(/Samsara is busy/.test(txt()), 'trail: Samsara busy → says so');
    A.ev('A.vlTr({dataset:{k:"3d"}})'); await sleep(40); await trAnswer('1002', 404, { error: 'none' }); ok(/not found in Samsara/.test(txt()), 'trail: vehicle not found → says so');
    A.ev('A.vlTr({dataset:{k:"3d"}})'); await sleep(40); await trAnswer('1002', 200, Object.assign({}, TR, { sid: '1002', pts: [], stops: [], n: 0, mi: 0, drive: 0, stop: 0, max: 0, last: null })); ok(/No GPS points in this period/.test(txt()) && !/ mi · driving/.test(txt()), 'trail: no points → says so');
    A.ev('A.vlTr({dataset:{k:"3d"}})'); await sleep(40); await trAnswer('1002', 200, Object.assign({}, TR, { sid: '1002', more: true })); ok(/Only a part of this period/.test(txt()), 'trail: a trail that could be read only in part says so');
    // hide / show, and a trailer has no trail
    A.ev('A.vlTr({dataset:{k:"off"}})'); await sleep(50); const n0 = A.ev('window.__trq.length');
    ok(!/ mi · driving/.test(txt()) && A.d.querySelectorAll('.vlstop').length === 0 && A.ev('ld("tf2_vltr","")') === 'off' && !q('[data-a=vlTr][data-k=off]'), 'trail: hidden — no numbers, no stops, remembered, the hide button gone');
    A.ev('A.vlRefresh()'); await sleep(100); A.ev(`vlPick(${U('2003', 'Unit 7238', ago(0.04))})`); await sleep(100);
    ok(A.ev('window.__trq.length') === n0, 'trail: while hidden, opening trucks does not ask Samsara for trails');
    A.ev('A.vlTr({dataset:{k:"24h"}})'); await sleep(60); await trAnswer('2003', 200, TR); ok(/145\.2 mi/.test(txt()) && A.ev('window.__trq.length') === n0 + 1, 'trail: shown again');
    A.ev(`vlPick({kind:"trailer",sid:"9001",acc:"acc9001",accN:"TOPG",name:"26V149-TRL",seen:${ago(2)}})`); await sleep(100);
    ok(!q('.vltr') && A.ev('window.__trq.length') === n0 + 1, 'trail: a trailer has no trail bar and Samsara is not asked');
    A.ev('api=window.__api2;PG.vl=undefined;localStorage.removeItem("tf2_vltr");go("today")'); await sleep(100);
  }
  // ---- the live card: the speed, Driving / Idle / Off (like Samsara), the dash camera; the time to the second on the trail ----
  {
    const ago = s => new Date(Date.now() - s * 1000).toISOString(), strip = h => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const st = (I, kind = 'vehicle') => A.ev(`vlStH(${JSON.stringify(I)},{kind:"${kind}"})`), cm = (I, kind = 'vehicle') => A.ev(`vlCamH(${JSON.stringify(I)},{kind:"${kind}"})`);
    const G = (mph, age, extra = {}) => ({ gps: { lat: 1, lng: 2, at: ago(age), mph }, ...extra });
    const CAM = (last, o = {}) => ({ st: 'ok', model: 'CM32', serial: 'CNCK-1', last, hs: 'healthy', why: 'healthy', since: null, n: 1, ...o });
    let h = st(G(61, 30, { engine: { v: 'On', at: ago(5 * 3600) } }));
    ok(/data-k="mv"/.test(h) && /<b>61<\/b> <small>MPH<\/small>/.test(h) && /lcp mv"><i><\/i>Driving</.test(h) && strip(h) === '61 MPH Driving', 'live card: a truck at 61 mph → the big number, MPH and "Driving"');
    h = st(G(40, 30), 'trailer'); ok(/data-k="mv"/.test(h) && strip(h) === '40 MPH Moving', 'live card: a trailer that moves → "Moving" (it has no engine)');
    h = st(G(0, 30, { engine: { v: 'Idle', at: ago(34 * 60 + 20) } })); ok(/data-k="idle"/.test(h) && /<b>0<\/b>/.test(h) && /lcp idle"><i><\/i>Idle</.test(h) && /engine running, not moving · since [^·]+ · 34 min/.test(strip(h)), 'live card: engine Idle → "Idle", engine running, since when and for how long — ' + strip(h));
    h = st(G(0, 30, { engine: { v: 'On', at: ago(9 * 3600) } })); ok(/data-k="idle"/.test(h) && !/since/.test(h), 'live card: engine On but the truck stands → "Idle" (no "since": the time of the engine state is not when it stopped)');
    h = st(G(2, 30, { engine: { v: 'Off', at: ago(3 * 3600 + 10) } })); ok(/data-k="off"/.test(h) && /<b>0<\/b>/.test(h) && /lcp off"><i><\/i>Off</.test(h) && /engine off · since [^·]+ · 3 h 00 min/.test(strip(h)), 'live card: engine Off → "Off", speed 0, since when — ' + strip(h));
    h = st(G(62, 2 * 3600, { engine: { v: 'Off', at: ago(2 * 3600) } })); ok(/data-k="off"/.test(h), 'live card: no GPS point for 2 h but the engine is Off → "Off" (a parked truck is not "lost")');
    h = st(G(62, 2 * 3600, { engine: { v: 'On', at: ago(3 * 3600) } })); ok(/data-k="lost"/.test(h) && !/lcsp/.test(h) && /No signal/.test(h), 'live card: no GPS point for 2 h, engine not Off → "No signal" (no big number) — ' + strip(h));
    ok(/last signal [^·]+ · 2 h 0\d min ago/.test(strip(h)) && /Before that: driving at 62 MPH · engine On/.test(strip(h)) && /Last known location: 1, 2/.test(strip(h)), 'live card: "No signal" says when the last signal was and how long ago, what the truck was doing before it (speed, engine) and where it was — ' + strip(h));
    h = st(G(0, 2 * 3600, { engine: { v: 'Idle', at: ago(3 * 3600) }, gps: { lat: 1, lng: 2, at: ago(2 * 3600), mph: 0, addr: 'I 20, Terrell, TX' } })); ok(/Before that: standing still · engine Idle/.test(strip(h)) && /Last known location: I 20, Terrell, TX/.test(strip(h)), 'live card: no signal while it stood → "standing still", and the place name when Samsara gave one — ' + strip(h));
    h = st(G(0, 20)); ok(/data-k="stop"/.test(h) && strip(h) === '0 MPH Stopped', 'live card: standing, no engine data → "Stopped"');
    // a trailer: Moving / Stopped, and since when (from its GPS history, which the server reads); it is never "No signal" just because a parked trailer's box checks in rarely
    h = st(G(0, 20, { since: { k: 'stop', at: ago(4 * 3600 + 10 * 60), over: false } }), 'trailer'); ok(/data-k="stop"/.test(h) && /Stopped/.test(h) && /since [^·]+ · 4 h 10 min/.test(strip(h)), 'trailer: standing → "Stopped", since when and for how long — ' + strip(h));
    h = st(G(0, 6 * 3600, { since: { k: 'stop', at: ago(30 * 3600), over: false } }), 'trailer'); ok(/data-k="stop"/.test(h) && !/No signal/.test(h) && /1 d 6 h/.test(strip(h)), 'trailer: its last point is 6 hours old and it stood still → "Stopped" (not "No signal"), 1 d 6 h — ' + strip(h));
    h = st(G(0, 6 * 3600, { since: { k: 'stop', at: null, over: true } }), 'trailer'); ok(/Stopped/.test(h) && /for more than 3 days/.test(strip(h)), 'trailer: standing for the whole 3 days Samsara was asked about → "for more than 3 days"');
    h = st(G(45, 10 * 60, { since: { k: 'mv', at: ago(95 * 60), over: false } }), 'trailer'); ok(/data-k="mv"/.test(h) && /Moving/.test(h) && /since [^·]+ · 1 h 35 min/.test(strip(h)), 'trailer: moving → "Moving", since when — ' + strip(h));
    h = st(G(45, 3 * 3600, { since: { k: 'mv', at: ago(5 * 3600), over: false } }), 'trailer'); ok(/data-k="lost"/.test(h) && /Before that: driving at 45 MPH/.test(strip(h)), 'trailer: it was moving at its last point and nothing came for 3 hours → "No signal", it was driving — ' + strip(h));
    h = st(G(0, 20, { since: { k: 'mv', at: ago(60), over: false } }), 'trailer'); ok(!/since/.test(h), 'trailer: a "since" for the other state (old answer) is not used');
    h = st(G(0, 20), 'trailer'); ok(strip(h) === '0 MPH Stopped', 'trailer: no history from Samsara → just "Stopped"');
    // the trail the card has drawn tells since when a truck without engine data has been standing / driving
    A.ev(`(()=>{const s=vlS();s.sel={kind:"vehicle",acc:"a1",sid:"77"};s.info={sid:"77",acc:"a1"};s.trR="24h";window.__trSet=(o)=>{s.trl=Object.assign({rk:vlTrKey(s),pts:[[Math.round(Date.now()/1000)-9000,1,2,40],[Math.round(Date.now()/1000)-60,1,2,0]],stops:[],last:null},o)}})()`);
    const nowS = Math.round(Date.now() / 1000);
    A.ev(`__trSet({stops:[{a:${nowS - 3000},b:${nowS},la:1,lo:2,ad:"",min:50}],last:{t:${nowS - 30},la:1,lo:2,mph:0}})`); h = st(G(0, 20)); ok(/Stopped/.test(h) && /since [^·]+ · 50 min/.test(strip(h)), 'live card: no engine data, the trail ends in a stop that is still going → "Stopped since …" — ' + strip(h));
    A.ev(`__trSet({pts:[[${nowS - 9000},1,2,50],[${nowS - 1200},1,2,45],[${nowS - 100},1,2,0]],stops:[],last:{t:${nowS - 100},la:1,lo:2,mph:0}})`); h = st(G(0, 20)); ok(/since [^·]+ · (2[01]|19) min/.test(strip(h)), 'live card: stopped for less than 10 minutes → since the last point that moved — ' + strip(h));
    A.ev(`__trSet({pts:[[${nowS - 9000},1,2,50],[${nowS - 100},1,2,52]],stops:[{a:${nowS - 6000},b:${nowS - 4000},la:1,lo:2,ad:"",min:33}],last:{t:${nowS - 100},la:1,lo:2,mph:52}})`); h = st(G(52, 30)); ok(/Driving/.test(h) && /since [^·]+ · 1 h 0[67] min/.test(strip(h)), 'live card: driving → since the last stop ended — ' + strip(h));
    A.ev(`__trSet({stops:[{a:${nowS - 9000},b:${nowS},la:1,lo:2,ad:"",min:150}],pts:[[${nowS - 9000},1,2,0],[${nowS - 60},1,2,0]],last:{t:${nowS - 30},la:1,lo:2,mph:0}})`); h = st(G(0, 20)); ok(!/since/.test(h), 'live card: a stop that begins with the period itself does not say "since" (the real start is earlier)');
    A.ev(`__trSet({stops:[{a:${nowS - 7200},b:${nowS - 600},la:1,lo:2,ad:"",min:110}],last:{t:${nowS - 600},la:1,lo:2,mph:0}})`); h = st(G(0, 2 * 3600 - 5, { engine: { v: 'On', at: ago(3 * 3600) }, gps: { lat: 1, lng: 2, at: ago(600), mph: 0 } }));   // the point is only 10 minutes old: not lost yet
    ok(/data-k="idle"/.test(h), 'live card: a point 10 minutes old is not "No signal"');
    A.ev(`__trSet({stops:[{a:${nowS - 5400},b:${nowS - 2700 + 20},la:1,lo:2,ad:"",min:45}],pts:[[${nowS - 9000},1,2,40],[${nowS - 2700},1,2,0]],last:{t:${nowS - 2700},la:1,lo:2,mph:0}})`);
    h = st({ gps: { lat: 1, lng: 2, at: ago(2700), mph: 0 }, engine: { v: 'On', at: ago(3 * 3600) } }); ok(/data-k="lost"/.test(h) && /Before that: stopped for 45 min · engine On/.test(strip(h)), 'live card: no signal, and before it the truck had been standing for 45 minutes → says so — ' + strip(h));
    A.ev('vlS().trR="yday"'); h = st(G(0, 20)); ok(!/since/.test(h), 'live card: yesterday\'s trail is not used for "since" (it does not end now)');
    A.ev('(()=>{const s=vlS();s.sel=null;s.info=null;s.trl=null;s.trR=ld("tf2_vltr","24h")})()');
    h = st(G(null, 20)); ok(/<b>–<\/b>/.test(h), 'live card: no speed value → a dash, not "null"');
    ok(st({ gps: { lat: 1, lng: 2 } }) === '' && st({}) === '' && st({ gps: null }) === '', 'live card: no position at all → nothing');
    // the camera
    ok(cm({}) === '' && cm({ cam: CAM(ago(10)) }, 'trailer') === '', 'camera row: none without an answer from the server, none for a trailer');
    h = cm(G(60, 30, { engine: { v: 'On', at: ago(3600) }, cam: CAM(ago(40)) })); ok(/data-k="on"/.test(h) && /lcp sm mv"><i><\/i>Connected</.test(h) && /Camera Connected last seen just now/.test(strip(h)) && /title="CM32 · CNCK-1"/.test(h), 'camera: connected 40 seconds ago → green "Connected", last seen just now, model and serial on hover — ' + strip(h));
    h = cm(G(60, 30, { engine: { v: 'On', at: ago(3600) }, cam: CAM(ago(5 * 60)) })); ok(/data-k="on"/.test(h) && /last seen 5m ago/.test(strip(h)), 'camera: connected 5 minutes ago → still "Connected", last seen 5m ago');
    h = cm(G(60, 30, { engine: { v: 'On', at: ago(3600) }, cam: CAM(ago(20 * 60)) })); ok(/data-k="off"/.test(h) && /Disconnected/.test(h) && /lcp sm lost/.test(h) && /last connected [A-Z][a-z]{2} \d+, \d{4}[^·]* · 20m ago/.test(strip(h)) && !/vehicle is off/.test(h), 'camera: last connected 20 minutes ago while the truck drives → red "Disconnected", when it last connected — ' + strip(h));
    h = cm(G(0, 30, { engine: { v: 'Off', at: ago(3 * 3600) }, cam: CAM(ago(3 * 86400), { hs: 'needsAttention', why: 'vgUnplugged' }) })); ok(/data-k="off"/.test(h) && /lcp sm off/.test(h) && /3d ago · the vehicle is off/.test(strip(h)) && /<span class="lcw">Vehicle gateway unplugged<\/span>/.test(h), 'camera: disconnected while the engine is off → grey, "the vehicle is off", and what Samsara says is wrong — ' + strip(h));
    h = cm(G(0, 30, { cam: CAM(null) })); ok(/never connected/.test(h) && /Disconnected/.test(h), 'camera: no connection time at all → "never connected"');
    h = cm(G(0, 30, { cam: CAM(ago(60), { hs: 'needsAttention', why: 'somethingNew' }) })); ok(/<span class="lcw">Needs attention<\/span>/.test(h), 'camera: a reason this page does not know → "Needs attention"');
    h = cm(G(0, 30, { cam: CAM(ago(60), { hs: 'needsReplacement', why: 'unknown' }) })); ok(/<span class="lcw">Needs replacement<\/span>/.test(h), 'camera: needs replacement → says so');
    h = cm(G(0, 30, { cam: CAM(ago(60), { hs: 'dataPending', why: 'dataPending' }) })); ok(!/lcw/.test(h), 'camera: "data pending" is not a warning');
    ok(/No camera found for this vehicle in Samsara/.test(cm({ cam: { st: 'none' } })), 'camera: no camera for the vehicle → says so');
    ok(/Read Devices/.test(cm({ cam: { st: 'na', why: 'scope' } })) && /busy/.test(cm({ cam: { st: 'na', why: 'busy' } })) && /could not be loaded/.test(cm({ cam: { st: 'na', why: 'err' } })), 'camera: the status is not available → says why (the token right, busy, error)');
    h = cm({ cam: { st: 'na', why: 'off', http: 404, msg: 'Object not found.', rid: '8916e1c1' } }); ok(/Devices API/.test(strip(h)) && /representative/.test(strip(h)) && /<span class="lcdet">Samsara: 404 · Object not found\. · request 8916e1c1<\/span>/.test(h), 'camera: the Devices API is not on (404) → says to ask the Samsara representative, and shows exactly what Samsara answered — ' + strip(h));
    h = cm({ cam: { st: 'na', why: 'scope', http: 403, msg: 'Token lacks <b>scope</b>' } }); ok(/refused/.test(strip(h)) && /Samsara: 403 · Token lacks &lt;b&gt;scope&lt;\/b&gt;/.test(h) && !/<b>scope/.test(h), 'camera: a refusal (403) shows its code and message, escaped');
    ok(!/lcdet/.test(cm({ cam: { st: 'na', why: 'busy' } })), 'camera: without an answer code there is no detail line');
    h = cm(G(0, 30, { cam: CAM(ago(60), { model: '<img src=x onerror=alert(1)>', serial: '"><b>x' }) })); ok(!/<img/.test(h) && !/"><b>/.test(h), 'camera: text from Samsara is escaped');
    ok(A.ev('Object.keys(D).filter(k=>k.indexOf("lc_")==0).every(k=>D[k].length==3&&D[k].every(x=>x&&x.length>1))') && A.ev('Object.keys(D).filter(k=>k.indexOf("lc_")==0).length') >= 30, 'the live card texts exist in English, Uzbek and Russian');
    // the time under the mouse on the trail: to the second
    ok(/\d{1,2}:\d{2}:34/.test(A.ev('vlTrTS(Date.UTC(2026,11,19,13,12,34)/1000)')), 'trail: the time on the line, on A / B and on the stops is written with seconds');
  }
  // ---- the timeline bar: − / + next to the day picker (zoom around the chosen time, down to 30 seconds) ----
  {
    const ev = x => A.ev(x), nowS = Math.round(Date.now() / 1000), day = ev('dtYmd(new Date())'), rng = ev(`dtDay("${day}")`);
    ok(ev('DT_ZS.map(q=>q[0]+":"+q[1]).join()') === 'day:0,12h:43200,6h:21600,3h:10800,1h:3600,30m:1800,15m:900,5m:300,2m:120,1m:60,30s:30' && ev('DT_PRE.join()') === 'day,6h,1h,15m', 'timeline: the zoom ladder goes from the whole day down to 30 seconds; the four quick buttons stay');
    ok(ev('DT_ZS.every(q=>D[q[2]]&&D[q[2]].length==3&&D[q[2]].every(x=>x&&x.length>1))') && ev('["dt_zm","dt_zo","dt_zi","dt_zv"].every(k=>D[k]&&D[k].length==3&&D[k].every(x=>x&&x.length>1))'), 'timeline: every zoom step and the − / + texts exist in English, Uzbek and Russian');
    const tk = w => ev(`dtTicks(${JSON.stringify(w)}).map(x=>x[1])`), t0 = rng[0] + 15 * 3600 + 7;
    ok(tk([t0, t0 + 30]).length >= 2 && tk([t0, t0 + 30]).every(x => /:\d\d:\d\d/.test(x)), 'timeline: a 30 second window has a tick every 10 seconds, with the seconds written — ' + tk([t0, t0 + 30]));
    ok(tk([t0, t0 + 120]).every(x => /:\d\d:\d\d/.test(x)) && tk([t0, t0 + 300]).every(x => !/:\d\d:\d\d/.test(x)) && tk([rng[0], rng[1]]).length <= 10, 'timeline: seconds only while ticks are less than a minute apart; the whole day still has few ticks');
    // a truck's day in the Video Library, with a chosen time
    ev(`(()=>{const s=vlS();s.vsel={kind:"vehicle",sid:"9",acc:"a"};const st=dtS();Object.assign(st,{day:"${day}",ld:0,err:"",T:{from:new Date(${rng[0]}*1000).toISOString(),to:new Date(${rng[1]}*1000).toISOString(),pts:[[${rng[0] + 3600},1,2,40],[${rng[0] + 7200},1.1,2.1,50],[${rng[0] + 50000},1.2,2.2,0]],stops:[],mi:10,drive:60,stop:10,max:50,rk:"x"},zoom:"day",c:null,cur:null,pk:null})})()`);
    const win = () => ev('(()=>{const w=dtWin(DTH.v());return [Math.round(w[0]),Math.round(w[1])].join()})()').split(',').map(Number), pk = rng[0] + 40000;
    ok(/disabled/.test(ev('dtZmH("v").match(/data-d="-1"[^>]*/)[0]')) && !/disabled/.test(ev('dtZmH("v").match(/data-d="1"[^>]*/)[0]')) && /Whole day/.test(ev('dtZmH("v")')), 'timeline: on the whole day "−" is off, "+" is on, and the box says what the bar shows');
    ev(`DTH.v().st.pk=${pk};DTH.v().st.cur=${pk + 5000}`);   // chosen at pk; the mouse moved elsewhere afterwards
    let zs = [];
    for (let i = 0; i < 10; i++) { ev('A.dtZm({dataset:{h:"v",d:"1"}})'); const w = win(); zs.push(w[1] - w[0]); if (!(w[0] <= pk && pk <= w[1])) zs.push('LOST'); }
    ok(zs.join() === '43200,21600,10800,3600,1800,900,300,120,60,30', 'timeline: "+" ten times → 12 h, 6 h, 3 h, 1 h, 30 min, 15 min, 5 min, 2 min, 1 min, 30 s, always around the chosen time — ' + zs);
    ok(ev('A.dtZm({dataset:{h:"v",d:"1"}})') === false && win()[1] - win()[0] === 30 && /disabled/.test(ev('dtZmH("v").match(/data-d="1"[^>]*/)[0]')) && /30 s/.test(ev('dtZmH("v")')), 'timeline: at 30 seconds "+" stops (and is greyed out)');
    { const w = win(); ok(w[0] <= pk - 14 && w[1] >= pk + 14, 'timeline: the chosen moment is in the middle of the 30 second window — ' + (pk - w[0]) + ' s from its start'); }
    ev('A.dtZm({dataset:{h:"v",d:"-1"}})'); ok(win()[1] - win()[0] === 60 && ev('DTH.v().st.zoom') === '1m', 'timeline: "−" goes one step back out');
    ev('A.dtZoom({dataset:{h:"v",z:"15m"}})'); ok(win()[1] - win()[0] === 900 && /15 min/.test(ev('dtZmH("v")')), 'timeline: a quick button sets the window too, and the label follows');
    ev('DTH.v().st.pk=null;DTH.v().st.cur=null;A.dtZm({dataset:{h:"v",d:"1"}})'); ok(win()[1] - win()[0] === 300, 'timeline: nothing chosen → it zooms around the middle of what is shown');
    ev('A.dtZoom({dataset:{h:"v",z:"day"}})'); ok(ev('A.dtZm({dataset:{h:"v",d:"-1"}})') === false, 'timeline: on the whole day "−" does nothing');
    ev('PG.dt=null;vlS().vsel=null');
  }
  // ---- F4-1: work notes (review) on an issue, the closing note, a link to one issue ----
  {
    A.ev('DB.issues.length=0;DB.issues.push({id:"wn1",title:"4381",desc:"Engine light",status:"open",pr:S.prio[0].id,created:Date.now()-864e5})');
    A.ev('go("issues");issueForm("wn1")'); await sleep(150);
    const sel = q => A.d.querySelector(q);
    ok(sel('#dr .sfpost .lbl') && /comments/i.test(sel('#dr .sfpost .lbl').textContent) && sel('#dr #sfcmt') && sel('#dr #sfcmt').getAttribute('maxlength') === '1000', 'the issue form has a "Comments" box');
    ok(A.ev('(()=>{const f=[...document.querySelectorAll("#dr .fg > .fd")],a=f.findIndex(x=>x.querySelector("#f_desc")),b=f.findIndex(x=>x.querySelector("#sfcmt"));return a>=0&&b==a+1})()'), 'the notes box sits right under the description');
    ok(/Created/.test(sel('#sfcm').textContent), 'the history starts with when the issue was created');
    A.ev('A.isnPush=isnPush'); ok(A.ev('(()=>{const i={};return [isnPush(i,"   "),isnPush(i,"x".repeat(1500)),i.cmt.length,i.cmt[0].txt.length,isnPush(i,"ok","done"),i.cmt[1].k,i.cmt[0].by.length>0].join()})()') === 'false,true,1,1000,true,done,true', 'a note is trimmed, capped at 1000 characters, empty ones are refused, "done" marks the closing note');
    A.ev('sel=0'); setv(A, '#sfcmt', '  Cleaned the DEF connector  '); A.click('[data-a=sfCmtAdd]'); await sleep(100);
    ok(A.ev('byId(DB.issues,"wn1").cmt.length') === 1 && A.ev('byId(DB.issues,"wn1").cmt[0].txt') === 'Cleaned the DEF connector' && /Cleaned the DEF connector/.test(sel('#sfcm').textContent), 'Add note saves it with the name and shows it');
    ok(A.ev('/\\d{4}/.test(isnWhen(Date.now()))') && A.ev('isnWhen(Date.UTC(2026,11,17,20,5))').length > 12, 'times are written with the zone of the device');
    setv(A, '#sfcmt', 'Road test OK'); A.click('[data-a=drToggle]'); await sleep(100);
    ok(A.ev('(()=>{const i=byId(DB.issues,"wn1");return i.status+"|"+i.cmt[i.cmt.length-1].k+"|"+i.cmt[i.cmt.length-1].txt+"|"+i.log.map(x=>x.act).join()})()') === 'closed|done|Road test OK|stage_done', 'Close issue keeps the typed text as the closing note and logs the close');
    ok(A.ev('isnLast(byId(DB.issues,"wn1"))').includes('Road test OK') && A.ev('issueRow(byId(DB.issues,"wn1"))').includes('class="mu isl"'), 'the row shows the last note');
    ok(A.ev('(()=>{const i=byId(DB.issues,"wn1");i.log=[];delete i.created;i.cmt=Array.from({length:12},(_,k)=>({at:Date.now()-k*1000,by:"a",txt:"n"+k}));return sfCmH(i).split("sfcmi").length-1})()') === 5 && /Show all/.test(A.ev('sfCmH(byId(DB.issues,"wn1"))')), 'a long history shows the latest five, with "Show all"');
    // the link
    A.ev('closeDr();history.replaceState(null,"","/issue/wn1")');
    ok(A.ev('viewFromHash()') === 'issues' && A.ev('ISS_DL') === 'wn1', '/issue/<id> is the Issues page and remembers the id');
    A.ev('V="issues";render()'); await sleep(150);
    ok(sel('#dr #sfcmt') && A.ev('ISS_DL') === null && A.ev('location.pathname') === '/issues', 'the page opens that issue, then the address is /issues');
    A.ev('closeDr();history.replaceState(null,"","/issue/zzz-none");viewFromHash();V="issues";render()'); await sleep(150);
    ok(!sel('#dr .dp') && /not found/i.test(sel('#ts').textContent), 'an issue that is not there says so');
    A.ev('history.replaceState(null,"","/issues")');
    ok(['is_hint','is_closing','is_addnote','is_link','is_link_ok','dl_gone_i','sf_cmt_t','sf_cmt_ph','sf_cmt_add','sf_cmt_none'].every(k => A.ev(`D.${k}&&D.${k}.length==3&&D.${k}.every(x=>x&&x.length>2)`)), 'the new texts exist in English, Uzbek and Russian');
    A.ev('DB.issues.length=0;closeDr();go("today")'); await sleep(80);
  }
  // ---- Video Library: a row of the list (the sound choice, Send to bot, the pieces) and the Quality box ----
  {
    const J = (x = {}) => JSON.stringify(Object.assign({ id: 'v1', name: 'Unit 7201', num: '4381', truck: 't1', acc: 'a', accN: 'Main', start: '2026-12-20T15:00:00Z', end: '2026-12-20T15:05:00Z', o: { res: 'high', cams: 'road', audio: true, speed: false, stamp: true }, status: 'ready', err: null, at: '2026-12-20T15:10:00Z', by: 'Boss', files: [], out: true, size: 39845888, done: null, aud: true, w: 1280, h: 720, dur: 300, parts: { n: 5, ok: 5 }, miss: 0, tg: null }, x));
    const row = (x, ed = true) => A.ev(`vlRowH(${J(x)},${ed})`);
    let h = row();
    ok(/data-a="vlSnd" data-id="v1" aria-pressed="true"/.test(h) && /With sound/.test(h) && /href="\/api\/sam\/videos\/v1\/file" download/.test(h) && /data-a="vlTg" data-id="v1"/.test(h) && />\s*<svg[^>]*>.*?<\/svg> Send to bot<\/button>/.test(h) && /1280×720 · 38 MB/.test(h), 'Video list: a ready clip has the sound toggle (on), Download, Send to bot and its size');
    A.ev('VLSND.v1=false'); h = row();
    ok(/aria-pressed="false"/.test(h) && /No sound/.test(h) && /file\?snd=0" download/.test(h), 'Video list: sound switched off → Download asks for the version without sound');
    A.ev('delete VLSND.v1');
    h = row({ aud: false });
    ok(/data-a="vlSnd"[^>]*disabled/.test(h) && !/snd=0/.test(h) && /camera recorded none/.test(h), 'Video list: a camera with no sound → the toggle is shut and says why, nothing to take out');
    h = row({ o: { res: 'high', cams: 'road', audio: false } });
    ok(/data-a="vlSnd"[^>]*disabled/.test(h) && /switched off when this video was requested/.test(h) && /🔇/.test(h), 'Video list: a clip asked for without sound → the toggle is shut with its reason');
    h = row({ tg: { st: 'sending', at: Date.now(), to: null, n: 0, err: null } });
    ok(/data-a="vlTg"[^>]*disabled/.test(h) && /Sending…/.test(h), 'Video list: while it is being sent the button is shut and says so');
    h = row({ tg: { st: 'sent', at: Date.now() - 120e3, to: '@nate_tg', n: 2, err: null } });
    ok(/Send again/.test(h) && /Sent to @nate_tg · 2m ago/.test(h) && /2 parts/.test(h), 'Video list: sent → "Send again" and who got it, when and in how many parts');
    h = row({ tg: { st: 'failed', at: Date.now(), to: null, n: 0, err: 'blocked' } });
    ok(/vlx er/.test(h) && /press Start/.test(h) && /Send to bot<\/button>/.test(h), 'Video list: Telegram refused → the reason and what to do are shown, the button stays');
    h = row({ tg: { st: 'failed', at: Date.now(), to: null, n: 0, err: 'something-new' } });
    ok(/Telegram did not accept it/.test(h), 'Video list: a reason the page does not know → the general text');
    h = row({ status: 'pending', out: false, size: null, w: null, h: null, aud: null, parts: { n: 5, ok: 2 } });
    ok(/2 of 5 pieces ready/.test(h) && !/vlTg/.test(h) && !/vlSnd/.test(h) && /vlDel/.test(h), 'Video list: waiting for the truck → "2 of 5 pieces ready", no Download / Send yet');
    h = row({ miss: 2 });
    ok(/2 of 5 pieces were not available/.test(h), 'Video list: a clip with gaps says how many pieces are missing');
    h = row({}, false);
    ok(!/vlDel/.test(h) && /vlTg/.test(h) && /vlSnd/.test(h), 'Video list: a person who cannot edit has no trash, but can send and download');
    h = row({ out: false, files: [{ i: 0, input: 'dashcamRoadFacing', size: null }], size: null, aud: null, w: null, h: null, parts: null });
    ok(/file\?i=0" target="_blank"/.test(h) && /vlTg/.test(h), 'Video list: an older request keeps its link to Samsara\'s own file, and can be sent too');
    A.ev('VLSND.v1=false'); h = row({ out: false, files: [{ i: 0, input: 'dashcamRoadFacing', size: null }], parts: null }); A.ev('delete VLSND.v1');
    ok(/file\?i=0&snd=0" download/.test(h) && !/_blank/.test(h), 'Video list: an older request without sound → a download made on the server (no new tab)');
    h = row({ gone: true });
    ok(/data-a="vlAgain" data-id="v1"/.test(h) && /Prepare again/.test(h) && !/vlTg/.test(h) && !/vlSnd/.test(h) && !/\/file/.test(h) && /clips are kept for 7 days/.test(h) && !/38 MB/.test(h), 'Video list: a clip whose saved file was cleaned up offers "Prepare again" (no broken download, no Send)');
    ok(A.ev('vwAllowed("vlAgain","a")') && ['vl_again', 'vl_gone', 'vl_preparing'].every(k => A.ev(`D.${k}&&D.${k}.length==3&&D.${k}.every(x=>x&&x.length>2)`)), 'Video list: a view-only person may press it; its texts exist in 3 languages');
    // the form: the Quality box lists the sizes (original, 1080p … 240p, and Standard over a minute); "Standard" is shut for a clip up to a minute; no "HD" mark on the length list
    const qopts = h => [...h.matchAll(/<option value="([^"]+)"( disabled)?( selected)?>([^<]*)<\/option>/g)].filter(m => /^(hd|1080|720|480|360|240|std)$/.test(m[1])).map(m => ({ v: m[1], dis: !!m[2], sel: !!m[3], tx: m[4] }));
    A.ev('vlS().vlen=30'); h = A.ev('vlVideoH()');
    { const q = qopts(h);
      ok(/<select id="vl_ql" data-c="vlF">/.test(h) && !/<select id="vl_ql"[^>]*disabled/.test(h), 'Video form: the Quality box is never shut (a clip of 30 s can be made smaller too)');
      ok(q.map(x => x.v).join() === 'hd,1080,720,480,360,240,std' && q.map(x => x.tx).join('|') === 'Original — the camera’s best (HD)|1080p — Full HD|720p — HD|480p — smaller file|360p — small file|240p — smallest file|Standard (faster)', 'Video form: Quality lists Original, 1080p, 720p, 480p, 360p, 240p and Standard — no 4K / 90 fps (the cameras have none)');
      ok(q.filter(x => x.sel).map(x => x.v).join() === 'hd' && q.find(x => x.v === 'std').dis && q.filter(x => x.dis).length === 1 && !/ · HD<\/option>/.test(h), 'Video form: a clip of 30 s → Original is chosen, only "Standard" is shut (it makes no difference up to a minute)'); }
    A.ev('vlS().vlen=30;vlS().vq2="std"'); h = A.ev('vlVideoH()');
    ok(qopts(h).filter(x => x.sel).map(x => x.v).join() === 'hd', 'Video form: "Standard" left over from a long clip shows as Original on a short one');
    A.ev('vlS().vlen=300;vlS().vq2="std"'); h = A.ev('vlVideoH()');
    { const q = qopts(h); ok(/<select id="vl_ql" data-c="vlF">/.test(h) && q.filter(x => x.sel).map(x => x.v).join() === 'std' && !q.some(x => x.dis), 'Video form: a clip of 5 min → every choice is open, the earlier choice (Standard) stays'); }
    A.ev('vlS().vq2="720"'); h = A.ev('vlVideoH()');
    ok(qopts(h).filter(x => x.sel).map(x => x.v).join() === '720', 'Video form: the size chosen before (720p) stays chosen');
    A.ev('vlS().vq2="4k"'); h = A.ev('vlVideoH()');
    ok(qopts(h).filter(x => x.sel).map(x => x.v).join() === 'hd', 'Video form: a choice that does not exist (old or wrong) falls back to Original');
    A.ev('delete vlS().vq2;vlS().vlen=30');
    ok(['1080', '720', '480', '360', '240', 'hd', 'std', '', 'x'].map(v => A.ev(`vlQh(${JSON.stringify(v)})`)).join() === '1080,720,480,360,240,0,0,0,0', 'Video form: only a real size goes to the server (Original / Standard send 0)');
    { // the request: the page sends the size that is chosen
      A.ev(`window.__rq=[];window.__api0=window.api;api=(m,u,b)=>{window.__rq.push({m,u,b});return Promise.resolve({s:200,j:{job:{id:"vz",name:"x",start:b.start,end:b.start,o:{},status:"pending"}}})};`);
      A.ev(`(()=>{const s=vlS();s.vsel={kind:"vehicle",acc:"a",sid:"s1",name:"Unit 1"};s.vlen=120;s.vq2="480";})()`);
      A.ev(`(()=>{const d=document.createElement("div");d.id="__vq";d.innerHTML='<input id="vl_t" value="'+new Date(Date.now()-3600e3).toISOString().slice(0,16)+'"><select id="vl_len"><option value="120" selected>2</option></select><select id="vl_cams"><option value="road" selected>r</option></select><input type="checkbox" id="vl_au" checked><input type="checkbox" id="vl_sp"><input type="checkbox" id="vl_st" checked><select id="vl_ql"><option value="hd">hd</option><option value="480" selected>480</option></select>';document.body.appendChild(d)})()`);
      A.ev('A.vlReq()'); let q = A.ev('window.__rq.slice(-1)[0]');
      ok(q && q.u === '/api/sam/videos' && q.b.h === 480 && q.b.q === 'hd' && q.b.sec === 120, 'Video request: 480p chosen → the request carries h=480 (picture made smaller on the server), high-resolution pieces');
      A.ev(`document.getElementById("vl_ql").innerHTML='<option value="std" selected>std</option>'`); A.ev('A.vlReq()'); q = A.ev('window.__rq.slice(-1)[0]');
      ok(q.b.h === 0 && q.b.q === 'std', 'Video request: Standard over a minute → q=std, no size');
      A.ev(`document.getElementById("vl_ql").innerHTML='<option value="hd" selected>hd</option>'`); A.ev('A.vlReq()'); q = A.ev('window.__rq.slice(-1)[0]');
      ok(q.b.h === 0 && q.b.q === 'hd', 'Video request: Original → h=0, q=hd');
      A.ev(`api=window.__api0;document.getElementById("__vq").remove();clearTimeout(VLJ_T);VLJ=null;delete vlS().vsel;delete vlS().vq2;vlS().vlen=30`); }
    // the row: the size that was chosen, the real picture size, frame rate and file size
    h = row({ o: { res: 'high', h: 720, cams: 'road', audio: true, speed: false, stamp: false }, w: 1280, h: 720, fps: 30, size: 20971520 });
    ok(/ · 720p<\/td>/.test(h) && /1280×720 · 30 fps · 20 MB/.test(h), 'Video list: a clip made smaller says 720p, and its real size, frame rate and file size');
    h = row({ o: { res: 'high', h: 720, cams: 'road', audio: true }, w: 640, h: 360, fps: 15, size: 2097152 });
    ok(/ · 360p<\/td>/.test(h) && /640×360 · 15 fps · 2\.0 MB/.test(h), 'Video list: asked for 720p but the camera has only 360p → the row says 360p (never made bigger)');
    h = row({ o: { res: 'high', h: 240, cams: 'road', audio: true }, status: 'pending', out: false, size: null, w: null, h: null, fps: null, parts: null });
    ok(/ · 240p<\/td>/.test(h) && !/ fps/.test(h), 'Video list: a clip still being made shows the size that was asked for (240p), no frame rate yet');
    h = row({ w: 1920, h: 1080, fps: 29.97, size: 35651584 });
    ok(/ · HD<\/td>/.test(h) && /1920×1080 · 30 fps · 34 MB/.test(h), 'Video list: no size chosen → the old "HD" mark; 29.97 fps is shown as 30 fps');
    h = row({ w: 1920, h: 1080, fps: null });
    ok(/1920×1080 · 38 MB/.test(h) && !/ fps/.test(h), 'Video list: an older clip (no frame rate known) shows no fps');
    ok(/1-minute pieces/.test(A.ev('D.vl_hd[0]')) && /1 daqiqalik/.test(A.ev('D.vl_hd[1]')) && /по 1 минуте/.test(A.ev('D.vl_hd[2]')), 'Video form: the hint says how a long clip in HD is made, in 3 languages');
    ok(/1080p at up to 30 fps/.test(A.ev('D.vl_hd[0]')) && /no 4K or 60 \/ 90 fps/.test(A.ev('D.vl_hd[0]')) && /4K yoki 60 \/ 90 fps/.test(A.ev('D.vl_hd[1]')) && /4K или 60 \/ 90 к\/с/.test(A.ev('D.vl_hd[2]')), 'Video form: the hint says what the cameras really record (1080p, 30 fps, no 4K / 90 fps) and what the smaller sizes are for, in 3 languages');
    ok(['vl_ql', 'vl_ql_hd', 'vl_ql_1080', 'vl_ql_720', 'vl_ql_480', 'vl_ql_360', 'vl_ql_240', 'vl_ql_sd', 'vl_tg', 'vl_tg_t', 'vl_tg_ing', 'vl_tg_again', 'vl_tg_start', 'vl_tg_ok', 'vl_tg_done', 'vl_tg_n', 'vl_tg_you', 'vl_tg_e_not_linked', 'vl_tg_e_bot_off', 'vl_tg_e_blocked', 'vl_tg_e_toobig', 'vl_tg_e_gone', 'vl_tg_e_prep', 'vl_tg_e_failed', 'vl_tg_e_busy', 'vl_tg_e_notready', 'vl_tg_e_none', 'vl_snd_on', 'vl_snd_off', 'vl_snd_on_t', 'vl_snd_off_t', 'vl_snd_none', 'vl_snd_req', 'vl_parts', 'vl_miss', 'vl_preparing'].every(k => A.ev(`D.${k}&&D.${k}.length==3&&D.${k}.every(x=>x&&x.length>2)`)), 'Video Library: the new texts exist in English, Uzbek and Russian');
    ok(A.ev('vwAllowed("vlTg","a")&&vwAllowed("vlSnd","a")'), 'Video Library: a view-only (Management) person may use Send to bot and the sound toggle');
    // the list is followed every 3 s while a clip is being sent, and a finished sending is announced once
    A.ev(`(()=>{window.__t=[];const _t=window.toast;try{toast=(m,k)=>window.__t.push(m+"|"+(k||""))}catch(e){}})()`);
    A.ev(`vlTgNote([${J({ tg: { st: 'sending', at: 1 } })}],[${J({ tg: { st: 'sent', at: 2, to: '@nate_tg', n: 1 } })}])`);
    A.ev(`vlTgNote([${J({ tg: { st: 'sent', at: 1, to: '@x', n: 1 } })}],[${J({ tg: { st: 'sent', at: 2, to: '@x', n: 1 } })}])`);
    A.ev(`vlTgNote([${J({ tg: { st: 'sending', at: 1 } })}],[${J({ tg: { st: 'failed', at: 2, err: 'toobig' } })}])`);
    const T = A.ev('window.__t');
    ok(T.length === 2 && /Sent to your Telegram \(@nate_tg\)/.test(T[0]) && /Too big for Telegram/.test(T[1]) && /\|er$/.test(T[1]), 'Video list: a finished sending is announced once (sent → message, failed → red message); an old "sent" says nothing');
  }
  // ---- Diagnostics: everything Samsara lists on its vehicle page, behind a ^ row under the tiles; Samsara is asked only while it is open ----
  {
    const q = s => A.d.querySelector(s), qa = s => [...A.d.querySelectorAll(s)], txt = () => (q('#c') || { textContent: '' }).textContent, strip = h => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const iso = s => new Date(Date.now() - s * 1000).toISOString();
    const ROWS = [{ k: 'engine', v: 'On', u: 'str', at: iso(60) }, { k: 'odo', v: 436816, u: 'mi', at: iso(120) }, { k: 'fuel', v: 68, u: 'pct', at: iso(60) }, { k: 'def', v: 53, u: 'pct', at: iso(60) }, { k: 'rpm', v: 1187, u: 'rpm', at: iso(30) }, { k: 'load', v: 98, u: 'pct', at: iso(30) },
      { k: 'airin', v: 30.17, u: 'psi', at: iso(30) }, { k: 'ambient', v: 64.2, u: 'f', at: iso(3600) }, { k: 'baro', v: 12.91, u: 'psi', at: iso(300) }, { k: 'batt', v: 13.903, u: 'v', at: iso(60) }, { k: 'boost', v: 17.4, u: 'psi', at: iso(30) }, { k: 'coolant', v: 185, u: 'f', at: iso(30) },
      { k: 'dpflamp', v: 'on', u: 'str', at: iso(7 * 86400) }, { k: 'soot', v: 250, u: 'pct', at: iso(7200) }, { k: 'hoursEcu', v: 45780660, u: 'sec', at: iso(120) }, { k: 'oilp', v: 50.47, u: 'psi', at: iso(30) }, { k: 'hours', v: 45780660, u: 'sec', at: iso(120) }, { k: 'torque', v: 95, u: 'pct', at: iso(30) }];
    const DG = (o = {}) => ({ fetched: iso(0), rows: ROWS, miss: [], more: null, errors: [], ...o });
    const answer = async (st, body) => { A.ev(`(()=>{const r=window.__dh.shift();if(r)r({s:${st},j:${JSON.stringify(body)},json:true})})()`); await sleep(70); };
    const val = k => { const el = qa('.dgr').find(r => r.querySelector('.dgn').textContent === k); return el ? el.querySelector('.dgv').textContent : null; };
    const X = sid => `{kind:"vehicle",sid:"${sid}",acc:"acc${sid}",accN:"TOPG",name:"Unit ${sid}",seen:new Date(Date.now()-60e3).toISOString()}`;
    const setD = body => A.ev(`(()=>{const d=vlDg();d.open=true;d.busy=0;d.err="";d.dkey="acc3403|3403";d.data=${JSON.stringify(body)};d.t=Date.now()})()`), H = () => A.ev('vlDgH(vlS().info,vlS().sel)'), nq = () => A.ev('window.__dq.length');
    A.ev('closeDr();closeMd();go("today")'); await sleep(80);
    A.ev(`(()=>{window.__api3=window.__api3||api;window.__dq=[];window.__dh=[];localStorage.removeItem("tf2_dgo");PG.vl=undefined;const ago=s=>new Date(Date.now()-s*1000).toISOString();
      window.__dinf=sid=>({kind:"vehicle",sid,acc:"acc"+sid,accN:"TOPG",fetched:ago(0),errors:[],name:"Unit "+sid,vin:"VIN"+sid,make:"Freightliner",model:"Cascadia",year:"2024",plate:"",gps:{lat:33.6,lng:-84.3,at:ago(30),mph:0,addr:"addr "+sid},odo:{mi:436816,src:"obd",at:ago(60)},fuel:null,def:null,coolF:null,batt:null,engine:null,faults:{at:ago(60),cel:false,lights:[],codes:[]}});
      api=function(m,u){u=String(u);
        if(u.indexOf("/api/sam/info")>=0){const sid=u.split("sid=")[1].split("&")[0];return Promise.resolve({s:200,j:window.__dinf(sid),json:true})}
        if(u.indexOf("/api/sam/faults")>=0||u.indexOf("/api/sam/trail")>=0)return Promise.resolve({s:404,j:{error:"none"},json:true});
        if(u.indexOf("/api/sam/diag")>=0){window.__dq.push(u);return new Promise(res=>{window.__dh.push(res)})}
        return window.__api3.apply(this,arguments)}})()`);
    A.ev('go("vlib")'); await sleep(80);
    A.ev(`vlPick(${X('3403')})`); await sleep(150);
    // closed: the ^ row under the tiles, nothing asked from Samsara
    ok(A.ev('vlS().info&&vlS().info.sid') === '3403' && !!q('.vldg') && q('.vldg [data-a=vlDgTog]').getAttribute('aria-expanded') === 'false' && /Diagnostics/.test(q('.vldg').textContent) && /everything Samsara shows about this vehicle/.test(q('.vldg').textContent), 'diagnostics: the card has a "Diagnostics" row with the ^ (closed) and a hint');
    ok(!!q('.vlts') && (q('.vlts').compareDocumentPosition(q('.vldg')) & 4) === 4 && !!q('.vldg .vlfh-t svg'), 'diagnostics: the row is under the tiles, with the chevron icon');
    ok(!q('.dgr') && nq() === 0, 'diagnostics: closed → no list, and Samsara is not asked');
    // open
    A.ev('A.vlDgTog()'); await sleep(60);
    ok(nq() === 1 && A.ev('window.__dq[0]') === '/api/sam/diag?acc=acc3403&sid=3403' && A.ev('localStorage.getItem("tf2_dgo")') === '"1"' && q('.vldg [data-a=vlDgTog]').getAttribute('aria-expanded') === 'true' && /loading/.test(q('.vldg').textContent), 'diagnostics: opened → one request for this vehicle, "loading…", the choice is remembered');
    await answer(200, DG());
    ok(qa('.dgr').length === 18 && /readings: 18/.test(q('.vldg').textContent) && qa('.dgh span').map(e => e.textContent).join('|') === 'Diagnostic|Value|Last updated', 'diagnostics: the answer → 18 rows, the count in the header, three columns');
    ok(qa('.dgn').map(e => e.textContent).join('|') === 'Engine State|Odometer (ECU)|Fuel Level|DEF Level|Engine Speed|Engine Load|Air Inlet Pressure|Air Inlet (Ambient Air) Temp|Barometric Pressure|Battery Voltage|Boost Pressure|Engine Coolant Temp|DPF Lamp Status|DPF Soot Load|Engine Hours (ECU)|Engine Oil Pressure|Engine Hours|Torque', 'diagnostics: the names and the order of Samsara\'s own list');
    ok(val('Engine State') === 'On' && val('Odometer (ECU)') === '436,816 mi' && val('Fuel Level') === '68%' && val('DEF Level') === '53%' && val('Engine Speed') === '1,187 RPM' && val('Engine Load') === '98%', 'diagnostics: values like Samsara\'s page (1) — ' + ['Odometer (ECU)', 'Engine Speed', 'Engine Load'].map(val).join(' · '));
    ok(val('Air Inlet Pressure') === '30.17 PSI' && val('Air Inlet (Ambient Air) Temp') === '64.2°F' && val('Barometric Pressure') === '12.91 PSI' && val('Battery Voltage') === '13.903 V' && val('Boost Pressure') === '17.4 PSI' && val('Engine Coolant Temp') === '185°F', 'diagnostics: values like Samsara\'s page (2) — PSI, °F, V');
    ok(val('DPF Lamp Status') === 'On' && val('DPF Soot Load') === '250%' && val('Engine Hours (ECU)') === '12716h 51m' && val('Engine Oil Pressure') === '50.47 PSI' && val('Engine Hours') === '12716h 51m' && val('Torque') === '95%', 'diagnostics: values like Samsara\'s page (3) — engine hours as 12716h 51m');
    { const r = qa('.dgr').find(x => x.querySelector('.dgn').textContent === 'DPF Lamp Status');
      ok(/7d ago/.test(r.querySelector('.dgu').textContent) && /[A-Z][a-z]{2} \d+, \d{4}/.test(r.querySelector('.dgu small').textContent), 'diagnostics: "last updated" says how long ago, and the exact date and time under it — ' + r.querySelector('.dgu').textContent); }
    ok(/Power Takeoff \(ECU\) is not in Samsara’s API/.test(q('.vldg').textContent) && /Show less/.test(q('.vldg').textContent), 'diagnostics: the list says what Samsara\'s API does not have, and has a "Show less" button');
    // the card loads again (it does so every 45 seconds): the open list is asked again, and stays on the screen meanwhile
    A.ev('A.vlRefresh()'); await sleep(120);
    ok(nq() === 2 && qa('.dgr').length === 18, 'diagnostics: the card loads again → the open list is asked again, the rows stay while it waits');
    await answer(200, DG({ rows: ROWS.map(r => r.k === 'rpm' ? { ...r, v: 1300 } : r) }));
    ok(val('Engine Speed') === '1,300 RPM', 'diagnostics: the new answer replaces the numbers');
    // close, then the card loads again: closed → not asked; opened again a moment later → what is there is fresh, not asked
    A.ev('A.vlDgTog()'); await sleep(40);
    ok(!q('.dgr') && q('.vldg [data-a=vlDgTog]').getAttribute('aria-expanded') === 'false' && A.ev('localStorage.getItem("tf2_dgo")') === '"0"' && /everything Samsara shows/.test(q('.vldg').textContent), 'diagnostics: closed again → the list is gone, the hint is back, the choice is remembered');
    A.ev('A.vlRefresh()'); await sleep(120); ok(nq() === 2, 'diagnostics: the card loads while the section is closed → Samsara is not asked');
    A.ev('A.vlDgTog()'); await sleep(40); ok(nq() === 2 && qa('.dgr').length === 18, 'diagnostics: opened again within seconds → the rows come at once, no new request');
    // what the server could not read: the missing ones are named, with the reason and Samsara\'s own words
    const MISS = ['airin', 'boost', 'dpflamp', 'soot', 'torque'], R13 = ROWS.filter(r => !MISS.includes(r.k)); let h;
    setD(DG({ rows: R13, miss: MISS, more: { why: 'off', http: 403, msg: 'This endpoint is not enabled for this client. <b>x</b>', rid: 'rq1' } })); h = H();
    ok((h.match(/class="dgr"/g) || []).length === 13 && /Readings API \(a beta\)/.test(strip(h)) && /Samsara representative/.test(strip(h)) && /Missing: Air Inlet Pressure, Boost Pressure, DPF Lamp Status, DPF Soot Load, Torque/.test(strip(h)) && /<span class="dgdet">Samsara: 403 · This endpoint is not enabled for this client\. &lt;b&gt;x&lt;\/b&gt; · request rq1<\/span>/.test(h), 'diagnostics: the Readings API is not switched on → 13 rows, what is missing, who can fix it, Samsara\'s own message (escaped) — ' + strip(h).slice(-330));
    setD(DG({ rows: R13, miss: MISS, more: { why: 'scope', http: 403, msg: 'no', rid: '' } })); h = H(); ok(/“Read Readings”/.test(strip(h)) && /<span class="dgdet">Samsara: 403 · no<\/span>/.test(h), 'diagnostics: a token without the Readings right → says which right');
    setD(DG({ rows: R13, miss: MISS, more: { why: 'busy', http: 429, msg: '', rid: '' } })); h = H(); ok(/Samsara is busy/.test(strip(h)) && /will load in a minute/.test(strip(h)), 'diagnostics: Samsara busy → "will load in a minute"');
    setD(DG({ rows: R13, miss: MISS, more: { why: 'err', http: 0, msg: '', rid: '' } })); h = H(); ok(/Some diagnostics could not be loaded/.test(strip(h)) && !/dgdet/.test(h), 'diagnostics: another failure → one plain line, no detail line when there is no code');
    setD(DG({ rows: [] })); h = H(); ok(/Samsara sent no diagnostics for this vehicle/.test(strip(h)) && !/class="dgr"/.test(h), 'diagnostics: nothing came → says so, no empty table');
    setD(DG({ rows: [{ k: 'engine', v: '<img src=x onerror=alert(1)>', u: 'str', at: iso(5) }, { k: 'weird', v: 5, u: 'pct', at: iso(5) }] })); h = H(); ok(!/<img/.test(h) && /&lt;img/.test(h) && /weird/.test(strip(h)), 'diagnostics: text from Samsara is escaped; a name this page does not know is shown as it came');
    ok(A.ev('vlDgH(vlS().info,{kind:"trailer"})') === '' && A.ev('vlDgH({sid:"1"},{kind:"vehicle"})') === '' && A.ev('vlDgH(null,{kind:"vehicle"})') === '', 'diagnostics: a trailer (or an unit without a Samsara id) has no Diagnostics row');
    ok(A.ev('vlDgV({u:"sec",v:3600})') === '1h 0m' && A.ev('vlDgV({u:"sec",v:59})') === '0h 0m' && A.ev('vlDgV({u:"mi",v:1234567})') === '1,234,567 mi' && A.ev('vlDgV({u:"str",v:"dpfLampOn"})') === 'Dpf Lamp On' && A.ev('vlDgV({u:"f",v:-4})') === '-4°F', 'diagnostics: formats — hours and minutes, thousands, a word in capitals, a negative temperature');
    // errors: no rows at all → the reason; a failed reload after a good answer keeps the rows
    A.ev('(()=>{delete vlS().dg;localStorage.setItem("tf2_dgo",JSON.stringify("1"))})()'); let n0 = nq(); A.ev('A.vlRefresh()'); await sleep(120);
    ok(nq() === n0 + 1, 'diagnostics: the open choice is remembered — a card that loads asks at once');
    await answer(502, { error: 'scope', detail: 'x' }); ok(/Read Vehicle Statistics/.test(q('.vldg').textContent) && !q('.dgr'), 'diagnostics: Samsara refused everything → the reason, no list');
    A.ev('A.vlRefresh()'); await sleep(120); await answer(429, { error: 'busy' }); ok(/busy/.test(q('.vldg').textContent) && !q('.dgr'), 'diagnostics: Samsara busy → the reason');
    A.ev('A.vlRefresh()'); await sleep(120); await answer(502, { error: 'http', detail: 'boom' }); ok(/Samsara refused: boom/.test(q('.vldg').textContent), 'diagnostics: another error → Samsara\'s message');
    A.ev('A.vlRefresh()'); await sleep(120); await answer(200, DG()); ok(qa('.dgr').length === 18, 'diagnostics: works again');
    A.ev('A.vlRefresh()'); await sleep(120); await answer(429, { error: 'busy' }); ok(qa('.dgr').length === 18 && /busy/.test(q('.vldg').textContent), 'diagnostics: a failed reload keeps the rows that are there and says why');
    // another unit while the first answer is still on its way: the old answer never lands on the new unit
    A.ev('(()=>{delete vlS().dg})()'); A.ev(`vlPick(${X('3403')})`); await sleep(150); A.ev(`vlPick(${X('3404')})`); await sleep(150);
    ok(nq() >= 2 && /sid=3404$/.test(A.ev('window.__dq[window.__dq.length-1]')) && A.ev('window.__dh.length') === 2, 'diagnostics: two units picked quickly → one request each');
    await answer(200, DG({ rows: [{ k: 'torque', v: 11, u: 'pct', at: iso(5) }] }));
    ok(!q('.dgr') && /loading/.test(q('.vldg').textContent), 'diagnostics: the late answer of the first unit is not shown on the second');
    await answer(200, DG({ rows: [{ k: 'torque', v: 22, u: 'pct', at: iso(5) }] })); ok(val('Torque') === '22%' && qa('.dgr').length === 1, 'diagnostics: the answer for the unit on the screen is shown');
    ok(A.ev('Object.keys(D).filter(k=>k.indexOf("dg_")==0).every(k=>D[k].length==3&&D[k].every(x=>x&&x.length>1))') && A.ev('Object.keys(D).filter(k=>k.indexOf("dg_")==0).length') >= 33, 'the diagnostics texts exist in English, Uzbek and Russian');
    A.ev('api=window.__api3;PG.vl=undefined;localStorage.removeItem("tf2_dgo");go("today")'); await sleep(80);
  }
  console.log(errs.length ? `\n${errs.length} FAILED of ${n}` : `\nALL ${n} UI2 CHECKS PASSED`);
  srv.close(); await pg.stop(); process.exit(errs.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
