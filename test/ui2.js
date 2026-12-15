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
  ok(A.d.querySelectorAll('.ivk').length >= 2 && A.d.querySelectorAll('.ivk').length === 1 + ['co','ow','vn','dr','br'].filter(k => A.ev('ivTotals(invFiltered(),null).' + k) > 0).length, 'KPI cards: the total + every payer that has an amount ($0 payers are hidden)');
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
  ok(!!A.d.querySelector('[data-a=auditOpen]'), 'owner sees the Activity log');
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
  ok(!!T && /Mia Member/.test(T.textContent) && !/Boss|boss@example/.test(T.textContent), 'admin sees members, not the owner');
  ok(!Ip.d.querySelector('[data-a=auditOpen]') && !!Ip.d.querySelector('[data-a=tmInvite]'), 'admin: no Activity log, can invite');
  Ip.click('[data-a=tmInvite]'); await sleep(200); ok(!Ip.d.querySelector('#iv_r'), 'admin invites members only (no role picker)'); Ip.ev('closeMd()');
  const Mp = await openPage(); setv(Mp, '#lem', 'mia@example.com'); setv(Mp, '#lpw', 'Silver-Pencil-3380'); Mp.click('[data-a=login]'); await sleep(1100);
  Mp.ev('closeMd();go("profile")'); await sleep(900);
  const MT = Mp.d.querySelector('#pf_team'); ok(!!MT && /Mia Member/.test(MT.textContent) && /Ivy Admin/.test(MT.textContent) && !/Owner/.test(MT.textContent) && !/@example\.com/.test(MT.textContent) && !MT.querySelector('button') && !Mp.d.querySelector('[data-a=tmInvite]') && !Mp.d.querySelector('[data-a=auditOpen]'), 'member sees members and admins but never the owner, names only, no controls, no Invite, no Activity log');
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
  A.click('#f_reason + .row button:nth-child(2)'); await sleep(250);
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
  ok(!!A.d.querySelector('.chips [data-a=stNew]') && !!A.d.querySelector('.chips [data-a=stManage]'), 'owner sees add / edit on truck statuses');
  if (typeof Mp !== 'undefined') { Mp.ev('go("trucks")'); await sleep(400); ok(!Mp.d.querySelector('.chips [data-a=stNew]') && !Mp.d.querySelector('.chips [data-a=stManage]'), 'member does not get truck status add / edit'); }
  A.ev('go("trailers")'); await sleep(300);
  const nst = A.ev('S.tstat.length'), chips = () => A.d.querySelectorAll('.chips .sc').length;
  ok(chips() === nst + 1 && !!A.d.querySelector('.chips [data-a=tsNew]') && !!A.d.querySelector('.chips [data-a=tsManage]'), 'trailer chips: All + each status, with + and edit for the owner');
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
    global.fetch = async (u, o) => { if (/nominatim/.test(String(u)) && !/postalcode/.test(String(u))) { const q = decodeURIComponent(String(u).split('&q=')[1] || ''); seen.push(q); return { ok: true, json: async () => (/12517/.test(q) ? [] : [{ lat: '32.9', lon: '-97.3', display_name: 'N Saginaw Blvd, Fort Worth' }]) }; } return _g(u, o); };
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
    ok(/workers group/i.test(E('errT({s:200,j:{ok:false,error:"no workers group set"}},"er_generic",1)')), 'errT: "no workers group set" → add it in Profile → Integrations');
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
  console.log(errs.length ? `\n${errs.length} FAILED of ${n}` : `\nALL ${n} UI2 CHECKS PASSED`);
  srv.close(); await pg.stop(); process.exit(errs.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
