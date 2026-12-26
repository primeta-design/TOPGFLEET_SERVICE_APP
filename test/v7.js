'use strict';
// This round of changes, server + the real page (jsdom):
//  · parking records can be deleted only by the owner and the people the owner approved (open and closed ones, in the list and in the booking form)
//  · the notes of a parking booking show on its invoice (Info panel and list)
//  · a truck's live chip says "City, ST", the long address is only in the hover text
//  · Issues = only the issues the team wrote; "Samsara codes" = High level / Can wait / Closed (who, when, the note), Close with a note, Reopen
//  · the text of a Samsara fault is read, copied and folded, never typed over
//  · Today: one small Issues card that folds, and a Samsara row jumps straight to that truck in the Samsara tab
//  · Shops Map: only the issues somebody chose to show (name next to the button, a button to take it off), grouped by company, folded with an arrow
// Samsara is never called: the page gets its list injected, the "checked" marks go to the real server.
const { JSDOM, VirtualConsole } = require('jsdom');
let H;
(async () => {
  H = await require('./_h').boot(54362, { ANTHROPIC_API_KEY: 'sk-test' }); const { ok } = H;
  const base = 'http://localhost:' + H.port, errs = [];
  const sleepN = ms => new Promise(z => setTimeout(z, ms));
  const pad = n => String(n).padStart(2, '0'), ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const day = k => { const d = new Date(); d.setDate(d.getDate() + k); return ymd(d); };
  const now = Date.now(), iso = k => new Date(now + k).toISOString(), HR = 36e5;

  /* ================= 1. the server: who may delete a parking record ================= */
  const owner = H.client(), ad = H.client(), mb = H.client(), vw = H.client();
  await owner.login();
  let r = await owner.call('POST', '/api/sync', { kv: { comps: [{ id: 'c1', n: 'Alpha Haul' }, { id: 'c2', n: 'Beta Freight' }, { id: 'c3', n: 'Gamma Lines' }] } }); ok(r.s === 200, 'three companies exist');
  const mkU = async (u, role, c) => { const x = await owner.call('POST', '/api/users', { name: u, username: u, email: u + '@example.com', role, password: 'Purple-Anchor-42' }); const l = await c.login(u + '@example.com', 'Purple-Anchor-42'); return { id: x.j && x.j.id, s: x.s, l: l.s }; };
  const U = { ad: await mkU('ad1', 'admin', ad), mb: await mkU('mb1', 'member', mb), vw: await mkU('vw1', 'viewer', vw) };
  ok(U.ad.s === 200 && U.mb.s === 200 && U.vw.s === 200 && U.ad.l === 200 && U.mb.l === 200 && U.vw.l === 200, 'an admin, a member and a Management person sign in');
  const T = (id, num, co, x) => ({ c: 'trucks', id, d: Object.assign({ id, num, company: co, status: 's1' }, x || {}) });
  const PK = (id, uid, x) => ({ c: 'park', id, d: Object.assign({ id, kind: 'truck', uid, loc: 'Dock Yard LLC', from: day(-2), to: day(5), driver: 'Sam' }, x || {}) });
  const IS = (id, title, x) => ({ c: 'issues', id, d: Object.assign({ id, title, desc: '', status: 'open', pr: 'p3', created: now - HR, cby: 'Marcus' }, x || {}) });
  const FA = (id, tid, num, x) => IS(id, num, Object.assign({ src: 'fault', tid, pr: 'p2', desc: 'Samsara: P0420 — Catalyst system efficiency below threshold · lamps: Warning', created: now - 4 * HR }, x || {}));
  r = await owner.call('POST', '/api/sync', { upserts: [
    T('t1', '101', 'c1', { tsid: 's101' }), T('t2', '202', 'c1', { tsid: 's202' }), T('t3', '303', 'c2', { tsid: 's303' }), T('t4', '404', 'c3', { tsid: 's404' }), T('t5', '505', 'c3', { tsid: 's505' }), T('t6', '606', 'c2', { tsid: 's606' }),
    { c: 'trailers', id: 'l1', d: { id: 'l1', num: 'L-1', company: 'c1', type: 'Dry Van' } },
    PK('pk1', 't1', { note: 'Gate code 4411, park behind the fence', inv: 'iv1' }), PK('pk2', 't2', { status: 'closed', closedAt: day(-1), closedBy: 'Ana', to: day(-1) }), PK('pk3', 't3', { note: 'Back row only', inv: 'iv2' }),
    PK('pa1', 't4'), PK('pa2', 't5', { status: 'closed', closedAt: day(-1), closedBy: 'Ana', to: day(-1) }), PK('pa3', 't6'),
    { c: 'inv', id: 'iv1', d: { id: 'iv1', by: 'Owner', byAt: day(-2), date: day(-2), amt: 50, reason: 'parking', rtxt: '', vendor: 'Dock Yard LLC', ploc: 'Dock Yard LLC', pfrom: day(-2), pto: day(5), method: 'cc', who: 'co', drv: 'Sam', files: [], truck: 't1', trailer: '', truckT: '', trailerT: '', co: 'c1', split: [], sby: 'pct', tp: null, pkIds: ['pk1'], notes: 'Paid at the window' } },
    { c: 'inv', id: 'iv2', d: { id: 'iv2', by: 'Owner', byAt: day(-1), date: day(-1), amt: 25, reason: 'parking', rtxt: '', vendor: 'Other Yard', ploc: 'Other Yard', pfrom: day(-1), pto: day(6), method: 'cc', who: 'co', files: [], truck: 't3', trailer: '', truckT: '', trailerT: '', co: 'c2', split: [], sby: 'pct', tp: null, pkIds: ['pk3'] } },
    // our own issues (High first), one closed, and the Samsara ones (open, "code gone", closed with a note)
    IS('i1', '101', { desc: 'Brake chamber leaking on the rear axle', pr: 'p1' }), IS('i2', '303', { desc: 'Vibration over 60 mph', pr: 'p2', loc: 'Dallas, TX' }), IS('i3', '404', { desc: 'Door latch broken', pr: 'p3', created: now - 5 * 24 * HR }),
    IS('i4', '202', { desc: 'Replaced both mudflaps', status: 'closed', closedAt: now - 24 * HR, closedBy: 'Ana' }),
    FA('f1', 't1', '101', { pr: 'p1', desc: 'Samsara: SPN 3251 FMI 0 — DPF differential pressure — data valid but above normal; P0299 — Turbocharger underboost (+1) · lamps: Stop + Warning' }),
    FA('f2', 't6', '606', { pr: 'p2', fcl: now - HR, desc: 'Samsara: P0401 — EGR flow insufficient · lamps: Warning' }),
    FA('f3', 't5', '505', { status: 'closed', closedAt: now - 30 * HR, closedBy: 'Marcus', created: now - 4 * 24 * HR, cmt: [{ at: now - 30 * HR, by: 'Marcus', txt: 'Replaced the alternator belt and cleaned the terminals.', k: 'done' }] }),
  ] });
  ok(r.s === 200, 'trucks, a trailer, parking records, invoices and issues are saved');

  // who may delete (the list of approved people is kv "pkDel")
  r = await mb.call('POST', '/api/sync', { deletes: [{ c: 'park', id: 'pa1' }] }); ok(r.s === 403 && r.j.error === 'owner', 'a member cannot delete an open parking record');
  r = await mb.call('POST', '/api/sync', { deletes: [{ c: 'park', id: 'pa2' }] }); ok(r.s === 403 && r.j.error === 'owner', 'nor a closed one');
  r = await ad.call('POST', '/api/sync', { deletes: [{ c: 'park', id: 'pa1' }] }); ok(r.s === 403, 'an admin who is not approved cannot either: the owner decides');
  r = await vw.call('POST', '/api/sync', { deletes: [{ c: 'park', id: 'pa1' }] }); ok(r.s === 403, 'nor a Management person');
  r = await mb.call('POST', '/api/sync', { kv: { pkDel: [U.mb.id] } }); ok(r.s === 403, 'a member cannot approve himself');
  r = await owner.call('GET', '/api/state'); ok(((r.j.DB || r.j).park || []).filter(p => /^pa/.test(p.id)).length === 3, 'nothing was deleted so far');
  r = await owner.call('POST', '/api/sync', { kv: { pkDel: [U.mb.id] } }); ok(r.s === 200, 'the owner approves the member');
  r = await owner.call('GET', '/api/state'); ok(Array.isArray(r.j.S.pkDel) && r.j.S.pkDel.includes(U.mb.id), 'and every page is told');
  r = await mb.call('POST', '/api/sync', { deletes: [{ c: 'park', id: 'pa1' }] }); ok(r.s === 200, 'the approved member can delete an open parking record');
  r = await mb.call('POST', '/api/sync', { deletes: [{ c: 'park', id: 'pa2' }] }); ok(r.s === 200, 'and a closed one');
  r = await ad.call('POST', '/api/sync', { deletes: [{ c: 'park', id: 'pa3' }] }); ok(r.s === 403, 'the admin is still not allowed');
  r = await owner.call('POST', '/api/sync', { kv: { pkDel: [] } }); ok(r.s === 200, 'the owner takes the approval back');
  r = await mb.call('POST', '/api/sync', { deletes: [{ c: 'park', id: 'pa3' }] }); ok(r.s === 403, 'and the member is stopped again');
  r = await owner.call('POST', '/api/sync', { deletes: [{ c: 'park', id: 'pa3' }] }); ok(r.s === 200, 'the owner can always delete');

  // an issue on the map is just a field of the issue (the name of the person and the time); taking it off removes the field
  r = await owner.call('POST', '/api/sync', { upserts: [IS('i2', '303', { desc: 'Vibration over 60 mph', pr: 'p2', loc: 'Dallas, TX', map: { by: 'Nate', at: now }, })] }); ok(r.s === 200, 'an issue is saved with the person who put it on the map');
  r = await owner.call('GET', '/api/state'); { const i = ((r.j.DB || r.j).issues || []).find(x => x.id === 'i2'); ok(i && i.map && i.map.by === 'Nate' && i.map.at === now, 'it comes back with that name and time'); }
  r = await owner.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i2', d: { id: 'i2', title: '303', desc: 'Vibration over 60 mph', status: 'open', pr: 'p2', created: now - HR, cby: 'Marcus', loc: 'Dallas, TX' }, k: ['map'], b: { map: { by: 'Nate', at: now } } }] }); ok(r.s === 200, '"Remove from the map" is saved as a field-level change');
  r = await owner.call('GET', '/api/state'); { const i = ((r.j.DB || r.j).issues || []).find(x => x.id === 'i2'); ok(i && i.map === undefined && i.loc === 'Dallas, TX', 'the issue is off the map and the rest of it is untouched'); }

  /* ================= 2. the real page ================= */
  const openPage = async (email, pw) => {
    const jar = {}; const vc = new VirtualConsole(); vc.on('jsdomError', e => errs.push('JSDOM ' + e.message.slice(0, 200)));
    const html = await (await fetch(base + '/')).text();
    const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v;
      const rr = await fetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc = rr.headers.get('set-cookie'); if (sc) { const m = /(tf_sid=[^;]*)/.exec(sc); jar.v = m && m[1].endsWith('=') ? '' : m && m[1]; } return rr; };
    const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + '/', pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; } });
    const w = dom.window; w.print = () => {}; w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = function () {}; await sleepN(700);
    const P = { w, d: w.document, ev: c => w.eval(c), click: s => { const e = typeof s === 'string' ? w.document.querySelector(s) : s; if (!e) throw new Error('no el ' + s); e.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); } };
    P.set = (sel, v) => { const e = w.document.querySelector(sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };
    P.set('#lem', email); P.set('#lpw', pw); P.click('[data-a=login]'); await sleepN(1300);
    P.ev('window.pullRemote=async()=>{}'); return P;
  };
  const txt = el => (el ? el.textContent : '').replace(/\s+/g, ' ').trim();

  /* ---- a member the owner has NOT approved: no delete button anywhere ---- */
  const M = await openPage('mb1@example.com', 'Purple-Anchor-42');
  ok(M.ev('S.in') === true && M.ev('canPkDel()') === false, 'the member is signed in and may not delete parking');
  M.ev('go("parking")'); await sleepN(300);
  { const pq = (tab) => { M.ev('pkQ().tab=' + JSON.stringify(tab) + ';page()'); }; await sleepN(100);
    ok(M.d.querySelectorAll('#c tr.rw').length >= 1 && M.d.querySelectorAll('#c [data-a=pkDel]').length === 0 && !!M.d.querySelector('#c [data-a=pkClose]'), 'Open tab: the rows have End and Extend, but no trash button');
    pq('closed'); await sleepN(150);
    ok(M.d.querySelectorAll('#c tr.rw').length >= 1 && !!M.d.querySelector('#c [data-a=pkReopen]') && M.d.querySelectorAll('#c [data-a=pkDel]').length === 0, 'Closed tab: Reopen stays, no trash button');
    M.ev('pkForm("pk1")'); await sleepN(250);
    ok(!!M.d.querySelector('#dr [data-a=drSave]') && !M.d.querySelector('#dr [data-a=drDel]'), 'the booking form has no Delete button');
    M.ev('closeDr()');
    const n0 = M.ev('DB.park.length'); M.click('[data-a=pkTab][data-v=open]'); await sleepN(80); M.ev('A.pkDel({dataset:{id:"pk1"}})'); await sleepN(150);
    ok(M.ev('DB.park.length') === n0 && !M.d.querySelector('#md [data-a=askYes], #md .bp'), 'even a call to the delete action does nothing for him'); }

  /* ---- the owner approves him: a new page of his has the trash button in both tabs and in the form ---- */
  r = await owner.call('POST', '/api/sync', { kv: { pkDel: [U.mb.id] } }); ok(r.s === 200, 'approved again');
  const M2 = await openPage('mb1@example.com', 'Purple-Anchor-42');
  ok(M2.ev('canPkDel()') === true, 'after the approval the page allows it (the list comes with the settings)');
  M2.ev('go("parking")'); await sleepN(300);
  ok(M2.d.querySelectorAll('#c [data-a=pkDel]').length >= 1, 'Open tab: the trash button is there');
  M2.ev('pkQ().tab="closed";page()'); await sleepN(150);
  ok(M2.d.querySelectorAll('#c [data-a=pkDel]').length >= 1, 'Closed tab: the trash button is there');
  M2.ev('pkForm("pk1")'); await sleepN(250); ok(!!M2.d.querySelector('#dr [data-a=drDel]'), 'the booking form has Delete');
  M2.ev('closeDr()');
  await owner.call('POST', '/api/sync', { kv: { pkDel: [] } });

  /* ---- the owner ---- */
  const O = await openPage('boss@example.com', 'Correct-Horse-9!');
  ok(O.ev('S.in') === true && O.ev('canPkDel()') === true, 'the owner is signed in and may delete parking');
  O.ev('window.__clip="";Object.defineProperty(navigator,"clipboard",{value:{writeText:async t=>{window.__clip=t}},configurable:true})');
  const smf = () => O.ev(`(()=>{const now=Date.now(),iso=k=>new Date(now+k).toISOString(),code=(src,c,d,ck)=>({src,code:c,desc:d,k:src+"|"+c,ck:ck||null});
    SMF.d={at:iso(-120e3),connected:true,errors:[],wait:0,rows:[
     {id:"t1",num:"101",company:"c1",at:iso(-5*60e3),sev:3,lights:["stop","warning"],cel:false,codes:[code("J1939","SPN 3251 FMI 0","DPF differential pressure — data valid but above normal"),code("OBD2","P0299","Turbocharger underboost"),code("J1939","SPN 5246","SCR operator inducement severity")]},
     {id:"t3",num:"303",company:"c2",at:iso(-50*60e3),sev:2,lights:[],cel:true,codes:[code("OBD2","P0420","Catalyst system efficiency below threshold")]},
     {id:"t4",num:"404",company:"c3",at:iso(-3*36e5),sev:1,lights:[],cel:false,codes:[code("J1939","SPN 521049","Ambient air temperature sensor circuit")]},
     {id:"t2",num:"202",company:"c1",at:iso(-8*36e5),sev:1,lights:[],cel:false,codes:[code("OBD2","P0113","Intake air temperature sensor high",{at:now-36e5,by:"Ana"})]}]};
    SMF.at=Date.now();SAMN=10})()`);
  smf();

  /* ---- the invoice: the notes of the parking booking show on it (Info panel + the list) ---- */
  O.ev('go("invoices");page()'); await sleepN(500);
  ok(O.ev('ivPkNote(byId(DB.inv,"iv1"))') === 'Gate code 4411, park behind the fence' && O.ev('ivPkNote(byId(DB.inv,"iv2"))') === 'Back row only', 'the note of the linked booking is found (by the booking id on the invoice, and by the invoice id on the booking)');
  { const L = [...O.d.querySelectorAll('#c .dsc')].map(d => txt(d)); ok(L.includes('Back row only'), 'the list: an invoice with no description of its own shows the booking note (' + L.join(' | ') + ')'); }
  O.ev('A.ivView({dataset:{id:"iv1"}})'); await sleepN(300);
  { const rows = [...O.d.querySelectorAll('#md .w2, #dr .w2, .mdl .w2')].map(e => txt(e)), all = rows.join(' | ');
    ok(/Notes\s*Paid at the window/.test(all) && /Parking notes\s*Gate code 4411, park behind the fence/.test(all) && all.indexOf('Notes') < all.indexOf('Parking notes'), 'the Info panel shows the invoice notes and, under them, the parking notes (' + all.slice(0, 220) + ')'); }
  O.ev('closeMd();closeDr()');
  O.ev('(()=>{const p=byId(DB.park,"pk1");p.note="Paid at the window";})()'); ok(O.ev('ivPkNote(byId(DB.inv,"iv1"))') === '', 'a booking note that repeats the invoice notes is not shown twice');
  O.ev('byId(DB.park,"pk1").note="Gate code 4411, park behind the fence"');

  /* ---- the truck's chip: "City, ST" in the chip, the whole address in the hover text ---- */
  { const lp = s => O.ev('lvPlace(' + JSON.stringify(s) + ')');
    ok(lp('3781 Sullivant Ave, Columbus, OH 43228, USA') === 'Columbus, OH' && lp('Dallas, TX') === 'Dallas, TX' && lp('Dallas, TX, 75201') === 'Dallas, TX' && lp('Dallas, TX 75201-1234, United States') === 'Dallas, TX' && lp('I-70 W, Columbus, OH') === 'Columbus, OH', 'an address becomes "City, ST" (a ZIP, with or without a comma, and the country are dropped)');
    ok(lp('') === '' && lp('Somewhere in the desert') === 'Somewhere in the desert' && lp('Edmonton, USA') === 'Edmonton', 'no state: the text stays (only the country goes)');
    const h = O.ev('lvTag({id:"t1",loc:"3781 Sullivant Ave, Columbus, OH 43228, USA",gps:{lat:39.9,lng:-83.1,at:new Date().toISOString(),sp:0}})');
    ok(/class="lvp">Columbus, OH</.test(h) && /title="[^"]*3781 Sullivant Ave, Columbus, OH 43228, USA/.test(h) && !/class="lvp">[^<]*Sullivant/.test(h), 'the chip shows Columbus, OH; the full address is in its hover text');
    const css = [...O.d.querySelectorAll('style')].map(s => s.textContent).join('\n');
    ok(/\.lv \.lvp\{[^}]*overflow:hidden[^}]*text-overflow:ellipsis/.test(css) && /\.lv \.lvs\{[^}]*white-space:nowrap/.test(css), 'a long place is cut with … inside the chip instead of running out of the card'); }

  /* ---- Issues: the team's own issues in the main tabs; Samsara only in its own tab ---- */
  O.ev('go("issues");PG.fl="open";PG.so="prio";PG.iq="";page()'); await sleepN(300);
  { const c = O.ev('issueList().cnt'), ids = f => O.ev('PG.fl="' + f + '";issueList().L.map(i=>i.id).join()');
    ok(c.open === 3 && c.high === 1 && c.closed === 1, 'the tabs count only the issues the team wrote (open 3, high 1, closed 1): ' + JSON.stringify(c));
    ok(ids('open') === 'i1,i2,i3', 'Open: our issues, the High one first');
    ok(ids('high') === 'i1' && ids('closed') === 'i4' && ids('owner') === 'i1,i2,i3' && ids('mine') === '' && ids('sched') === '', 'High priority, Closed, Needs owner, Mine and Scheduled hold no Samsara issue');
    ok(['open', 'high', 'owner', 'mine', 'sched', 'closed'].every(f => O.ev('PG.fl="' + f + '";issueList().L.every(i=>i.src!="fault")')), 'in no other tab is there a Samsara issue'); }
  O.ev('PG.fl="open";page()'); await sleepN(200);
  { const tabs = [...O.d.querySelectorAll('#c .tabs .tb')].map(b => txt(b)), rows = [...O.d.querySelectorAll('#c .ir')].map(e => e.dataset.id);
    ok(tabs.some(x => /Samsara codes/.test(x)) && rows.join() === 'i1,i2,i3', 'the page: the Samsara codes tab is there and the list is only ours (' + rows.join() + ')'); }
  // each of our issues has a button: show it on the Shops Map
  ok(!!O.d.querySelector('#c .ir [data-a=issMapOn][data-id=i1]') && !O.d.querySelector('#c .ir [data-a=issMapOff]') && !O.d.querySelector('#c .ir .ismp.on'), 'every row has "Show on map"; none is on the map yet');

  /* ---- Samsara codes: High level / Can wait / Closed ---- */
  smf(); O.ev('PG.fl="sam";PG.smt="hi";page()'); await sleepN(250);
  const rowsOf = () => [...O.d.querySelectorAll('#c .smr')].map(e => e.dataset.smrow);
  { const sub = [...O.d.querySelectorAll('#c .smtabs .tb')].map(b => txt(b));
    ok(sub.length === 3 && /High level\s*1/.test(sub[0]) && /3/.test(sub[1]) && /Closed\s*2/.test(sub[2]), 'three tabs with their counts: ' + sub.join(' | '));
    ok(rowsOf().join() === 't1', 'High level: the red-lamp truck (and any truck whose issue has the top priority)');
    O.ev('PG.smt="lt";page()'); await sleepN(150); ok(rowsOf().join() === 't3,t6,t4', 'Can wait: under their companies (Beta Freight: the warning light, then the issue whose code is gone; Gamma Lines: codes only): ' + rowsOf().join());
    ok(/Code gone|code is gone|gone/i.test(txt(O.d.querySelector('#c .smr[data-smrow=t6]'))), 'the "code gone" truck says so');
    O.ev('PG.smt="cl";page()'); await sleepN(150); const cl = rowsOf(); ok(cl.length === 2 && cl.includes('t5') && cl.includes('t2'), 'Closed: the closed Samsara issue and the code that was only marked checked (' + cl.join() + ')');
    const k = txt(O.d.querySelector('#c .smr[data-smrow=t5]'));
    ok(/Marcus/.test(k) && /Replaced the alternator belt/.test(k) && !!O.d.querySelector('#c .smr[data-smrow=t5] [data-a=smReopen]'), 'a closed issue says who closed it, when, and shows the note, with Reopen: ' + k.slice(0, 160)); }
  // the tab buttons switch the list
  O.ev('PG.smt="hi";page()'); await sleepN(100); O.click('#c .smtabs [data-a=smTab][data-v=lt]'); await sleepN(150); ok(O.ev('PG.smt') === 'lt' && rowsOf().length === 3, 'the sub-tab buttons switch the list');

  // Close with a note → Closed (who, when, note); the server keeps the mark; Reopen puts it back
  smf(); O.ev('PG.fl="sam";PG.smt="hi";page()'); await sleepN(150);
  O.click('#c .smr[data-smrow=t1] [data-a=smCheck]'); await sleepN(200);
  ok(!!O.d.querySelector('#md #smnote') && /Close/.test(txt(O.d.querySelector('#md'))), 'Close opens a small window with a note box');
  O.set('#smnote', 'Swapped the DPF sensor, cleared the codes.'); O.click('#md [data-a=smDoClose]'); await sleepN(900);
  { const i = O.ev('JSON.parse(JSON.stringify(byId(DB.issues,"f1")))');
    ok(i.status === 'closed' && i.closedBy === 'CIO' && i.closedAt > 0 && (i.cmt || []).some(c => c.txt === 'Swapped the DPF sensor, cleared the codes.' && c.k === 'done'), 'the Samsara issue is closed by him, with the note saved on it');
    const ck = (await H.q("SELECT value FROM kv WHERE ws='main' AND key='faultCk'")).rows[0];
    ok(ck && ck.value.t1 && Object.values(ck.value.t1).every(m => m.issue === 'f1' && m.by), 'the server keeps the "checked" marks of that truck, tied to the issue');
    O.ev('PG.smt="cl";page()'); await sleepN(150); ok(rowsOf().includes('t1') && /Swapped the DPF sensor/.test(txt(O.d.querySelector('#c .smr[data-smrow=t1]'))) && O.ev('smCounts().hi') === 0, 'it moved to Closed with its note; High level is empty'); }
  O.click('#c .smr[data-smrow=t1] [data-a=smReopen]'); await sleepN(900);
  { const i = O.ev('JSON.parse(JSON.stringify(byId(DB.issues,"f1")))'), ck = (await H.q("SELECT value FROM kv WHERE ws='main' AND key='faultCk'")).rows[0];
    ok(i.status === 'open' && !i.closedAt, 'Reopen opens the issue again');
    ok(!ck || !ck.value.t1, 'and takes the marks back on the server');
    O.ev('PG.smt="hi";page()'); await sleepN(150); ok(rowsOf().join() === 't1', 'the truck is back in High level'); }
  // a truck with a code but no issue: Close makes a closed issue (so Closed can say who and when)
  O.ev('PG.smt="lt";page()'); await sleepN(100); O.click('#c .smr[data-smrow=t3] [data-a=smCheck]'); await sleepN(200); O.click('#md [data-a=smDoClose]'); await sleepN(900);
  ok(O.ev('DB.issues.some(i=>i.src=="fault"&&i.tid=="t3"&&i.status=="closed"&&i.closedBy=="CIO")') && O.ev('smCounts().lt') === 2, 'closing a code that has no issue yet records a closed Samsara issue for it');
  // the server does not take the mark: nothing changes (no half-closed issue)
  { O.ev('window.__api=window.api;window.api=(m,u,b)=>/faults\\/check/.test(u)?Promise.resolve({s:500,j:{}}):window.__api(m,u,b)');
    const was = JSON.stringify(O.ev('byId(DB.issues,"f1")')), n0 = O.ev('DB.issues.length');
    O.ev('PG.smt="hi";page()'); await sleepN(100); O.click('#c .smr[data-smrow=t1] [data-a=smCheck]'); await sleepN(150); O.click('#md [data-a=smDoClose]'); await sleepN(500);
    ok(JSON.stringify(O.ev('byId(DB.issues,"f1")')) === was && O.ev('DB.issues.length') === n0 && /Nothing was changed/.test(txt(O.d.querySelector('#ts'))), 'when the server does not take the marks, the issue stays as it was and he is told');
    O.ev('window.api=window.__api'); }
  O.ev('(async()=>{await flushNow()})()'); await sleepN(500);

  /* ---- the text of a Samsara fault: read, copy, fold ---- */
  O.ev('issueForm("f1")'); await sleepN(300);
  { const ta = [...O.d.querySelectorAll('#dr textarea')].map(x => x.name || x.id);
    ok(!ta.includes('desc') && ta.includes('sfcmt') && !O.d.querySelector('#dr [name=desc]'), 'a Samsara issue has no description box to type in (only the notes box)');
    ok(!!O.d.querySelector('#dr .fbx.on') && O.d.querySelectorAll('#dr .fbc').length >= 3 && /Stop \+ Warning/.test(txt(O.d.querySelector('#dr .fbx'))) && /read only/i.test(txt(O.d.querySelector('#dr'))), 'its codes are listed, open, with the lamps, and the form says it is read only');
    O.click('#dr [data-a=fbCopy]'); await sleepN(200);
    const clip = O.ev('window.__clip');
    ok(/^Truck 101 — Samsara fault codes\nSPN 3251 FMI 0 — DPF differential pressure/.test(clip) && /\nP0299 — Turbocharger underboost\n/.test(clip) && /Lamps: Stop \+ Warning/.test(clip) && /\+1 more codes/.test(clip), 'Copy puts the truck and all the codes on the clipboard: ' + JSON.stringify(clip.slice(0, 90)));
    O.click('#dr [data-a=fbTog]'); await sleepN(60); ok(!O.d.querySelector('#dr .fbx.on') && O.d.querySelector('#dr [data-a=fbTog]').getAttribute('aria-expanded') === 'false', 'the arrow folds it to the first code'); O.click('#dr [data-a=fbTog]'); await sleepN(60); ok(!!O.d.querySelector('#dr .fbx.on'), 'and opens it again');
    const d0 = O.ev('byId(DB.issues,"f1").desc'); O.ev('closeDr()'); ok(O.ev('byId(DB.issues,"f1").desc') === d0, 'looking at it changed nothing');
    O.ev('issueForm("i1")'); await sleepN(250); ok(!!O.d.querySelector('#dr textarea[name=desc]') && !O.d.querySelector('#dr .fbx'), 'our own issues keep their description box'); O.ev('closeDr()'); }

  /* ---- Today: one small card, our issues and the Samsara faults apart, a fold, a direct jump ---- */
  smf(); O.ev('sv("tf_tdis",true);go("today");page()'); await sleepN(400);
  { const card = O.d.querySelector('#c .tdis'), rows = [...O.d.querySelectorAll('#c .tdis .tdr')];
    ok(!!card && rows.length >= 4 && rows.length <= 10, 'Today has one Issues card with short rows (' + rows.length + ')');
    ok(rows.filter(e => e.dataset.a === 'openIssue').length === 3 && rows.filter(e => e.dataset.a === 'smGo').length === 2, 'our issues (3) and the Samsara faults (2) are in two groups: ' + rows.map(e => e.dataset.a).join());
    ok(/high/i.test(txt(card.querySelector('.ch'))) && /\b5\b/.test(txt(card.querySelector('.ch .tg'))), 'the header says how many are open (5) and how many are High');
    O.click('#c .tdis [data-a=tdIssTog]'); await sleepN(100); ok(O.d.querySelectorAll('#c .tdis .tdr').length === 0 && O.d.querySelector('#c .tdis [data-a=tdIssTog]').getAttribute('aria-expanded') === 'false', 'the arrow folds the card to its header');
    O.click('#c .tdis [data-a=tdIssTog]'); await sleepN(100); ok(O.d.querySelectorAll('#c .tdis .tdr').length === rows.length, 'and opens it again (the choice is remembered)');
    O.click('#c .tdis .tdr[data-a=smGo][data-tid=t1]'); await sleepN(400);
    ok(O.ev('V') === 'issues' && O.ev('PG.fl') === 'sam' && O.ev('PG.smt') === 'hi' && !!O.d.querySelector('#c .smr[data-smrow=t1].smhl'), 'a Samsara row opens the Samsara tab on that truck, highlighted'); }

  /* ---- the Shops Map: only the issues somebody chose, by company ---- */
  O.ev('PG.fl="open";PG.smt="hi";go("issues");page()'); await sleepN(250);
  O.click('#c .ir [data-a=issMapOn][data-id=i1]'); await sleepN(200);
  { const i = O.ev('JSON.parse(JSON.stringify(byId(DB.issues,"i1")))');
    ok(i.map && i.map.by === 'CIO' && i.map.at > 0, 'the button puts the issue on the map under his name (the owner shows as CIO)');
    const row = O.d.querySelector('#c .ir[data-id=i1]');
    ok(/On map/.test(txt(row.querySelector('.ismp.on'))) && /CIO/.test(txt(row.querySelector('.ismp.on'))) && !!row.querySelector('[data-a=issMapOff]') && !row.querySelector('[data-a=issMapOn]'), 'next to the button: who is working on it, and a button to take it off'); }
  ok(O.ev('issMapH(byId(DB.issues,"f1"))') === '' && O.ev('issMapH(byId(DB.issues,"i4"))') === '', 'a Samsara issue and a closed issue have no map button');
  O.ev('A.issMapOn({dataset:{id:"f1"}})'); ok(O.ev('byId(DB.issues,"f1").map') === undefined, 'a Samsara issue cannot be put on the map');
  O.ev('byId(DB.issues,"i2").map={by:"Nate",at:Date.now()-36e5};byId(DB.issues,"i3").map={by:"Ana",at:Date.now()-2*36e5}');
  O.ev('byId(DB.issues,"f2").map={by:"Nate",at:Date.now()};byId(DB.issues,"i4").map={by:"Nate",at:Date.now()}');   // a Samsara issue and a closed one must stay off even if the field is there
  ok(O.ev('vnTkIss().map(i=>i.id).sort().join()') === 'i1,i2,i3', 'the map list holds only the picked, open issues the team wrote (not the Samsara one, not the closed one, not the ones nobody picked): ' + O.ev('vnTkIss().map(i=>i.id).join()') + ' / ' + O.ev('curSel()'));
  O.ev('A.issMapOff({dataset:{id:"i3"}})'); ok(O.ev('byId(DB.issues,"i3").map') === undefined && O.ev('vnTkIss().map(i=>i.id).sort().join()') === 'i1,i2', 'Remove takes it off the map again');
  await O.ev('flushNow()'); await sleepN(300);
  r = await owner.call('GET', '/api/state'); { const L = (r.j.DB || r.j).issues; ok(L.find(x => x.id === 'i1').map.by === 'CIO' && L.find(x => x.id === 'i2').map.by === 'Nate' && L.find(x => x.id === 'i3').map === undefined, 'the server has the same picture (who put it on, and that it was taken off)'); }
  // the two corner lists
  { O.ev('["vtk","vpk"].forEach(id=>{let e=document.getElementById(id);if(e)e.remove();e=document.createElement("div");e.id=id;document.body.appendChild(e)});VM.vkS=null;localStorage.removeItem("tf_vkd");VM.tkOpen={};VM.tkOrd=[]');
    O.ev('vnTkRender()');
    const tk = () => O.d.querySelector('#vtk'), pk = () => O.d.querySelector('#vpk');
    ok(tk().querySelectorAll('.vkd').length === 1 && /Issues on map/.test(txt(tk().querySelector('.vkh'))) && /2/.test(txt(tk().querySelector('.vkh b'))), 'a small panel "Issues on map · 2"');
    ok(tk().querySelectorAll('.vkgh').length === 2 && [...tk().querySelectorAll('.vkgh')].map(b => b.title).sort().join() === 'Alpha Haul,Beta Freight' && tk().querySelectorAll('.vkr > div').length === 2, 'the chips are grouped by company (one fold per company), only the two picked issues');
    ok(!/Dallas|Brake/.test(txt(tk().querySelector('.vkh'))) && [...tk().querySelectorAll('[data-a=vnTkGo]')].map(b => txt(b)).sort().join() === '101,303', 'a chip is the unit number');
    O.click('#vtk [data-a=vnDkGrp][data-k="is:c1"]'); await sleepN(60); ok(tk().querySelectorAll('.vkr > div').length === 1 && tk().querySelector('[data-a=vnDkGrp][data-k="is:c1"]').getAttribute('aria-expanded') === 'false', 'the arrow of a company folds its chips');
    O.click('#vtk [data-a=vnDkGrp][data-k="is:c1"]'); await sleepN(60); ok(tk().querySelectorAll('.vkr > div').length === 2, 'and opens them again');
    O.click('#vtk [data-a=vnDkTog][data-k=is]'); await sleepN(60); ok(!tk().querySelector('.vkb') && tk().querySelector('.vkh').getAttribute('aria-expanded') === 'false', 'the arrow of the panel folds everything to one line');
    ok(O.ev('JSON.stringify(ld("tf_vkd",null))').includes('"is":false'), 'and the choice is remembered in this browser'); O.click('#vtk [data-a=vnDkTog][data-k=is]'); await sleepN(60); ok(!!tk().querySelector('.vkb'), 'opens again');
    // many issues: the panel stays small, the companies start folded and each opens on a click
    O.ev(`(()=>{const T=["101","202","303","404","505","606"];for(let n=0;n<12;n++)DB.issues.push({id:"m"+n,title:T[n%6],desc:"x",status:"open",pr:"p3",created:Date.now()-n,map:{by:"Nate",at:Date.now()}})})()`);
    O.ev('VM.vkS.g={};vnTkRender()');
    ok(O.ev('vnTkIss().length') === 14 && tk().querySelectorAll('.vkgh').length === 3 && tk().querySelectorAll('.vkr').length === 0 && /14/.test(txt(tk().querySelector('.vkh b'))), '14 issues: the header says 14 and every company starts folded, so the panel stays one short list of names');
    O.click('#vtk [data-a=vnDkGrp][data-k="is:c3"]'); await sleepN(60); ok(tk().querySelectorAll('.vkr').length === 1 && tk().querySelectorAll('.vkr > div').length === 4, 'a click opens one company (Gamma Lines: 404 and 505, twice and once more → 4 chips)');
    // parked units: the same, in the other corner
    O.ev('DB.issues=DB.issues.filter(i=>!/^m\\d+$/.test(i.id))');
    O.ev('go("vendors")'); O.ev('["vtk","vpk"].forEach(id=>{let e=document.getElementById(id);if(e)e.remove();e=document.createElement("div");e.id=id;document.body.appendChild(e)});vnTkRender()');
    ok(/Parked units/.test(txt(pk().querySelector('.vkh'))) && pk().querySelectorAll('[data-a=vnPkGo]').length >= 1 && !tk().querySelector('[data-a=vnPkGo]') && !pk().querySelector('[data-a=vnTkGo]'), 'parked units are in their own panel (the other corner), apart from the issues');
    O.ev('["vtk","vpk"].forEach(id=>{const e=document.getElementById(id);if(e)e.remove()})'); }
  // who may do what: people who may only read can look and fold, not close, reopen or put on the map
  ok(['fbTog', 'fbCopy', 'smTab', 'smGo', 'tdIssTog', 'vnDkTog', 'vnDkGrp'].every(n => O.ev('RO_A.test("' + n + '")')), 'a read-only person can fold, copy, switch tabs and jump');
  ok(['smCheck', 'smDoClose', 'smReopen', 'smUncheck', 'issMapOn', 'issMapOff'].every(n => !O.ev('RO_A.test("' + n + '")')), 'but not close, reopen or change the map');

  /* ---- a Management person (read only) ---- */
  const V = await openPage('vw1@example.com', 'Purple-Anchor-42');
  V.ev('window.pullRemote=async()=>{}'); V.ev(`(()=>{SAMN=10;SMF.d={at:new Date().toISOString(),connected:true,errors:[],wait:0,rows:[{id:"t1",num:"101",company:"c1",at:new Date().toISOString(),sev:3,lights:["stop"],cel:false,codes:[{src:"J1939",code:"SPN 110",desc:"Coolant",k:"J1939|SPN 110",ck:null}]}]};SMF.at=Date.now()})()`);
  V.ev('byId(DB.issues,"i2").map={by:"Nate",at:Date.now()}'); V.ev('PG.fl="open";go("issues");page()'); await sleepN(300);
  ok(V.ev('pageMode("issues")') === 'read' && !V.d.querySelector('#c [data-a=issMapOn]') && !V.d.querySelector('#c [data-a=issMapOff]') && /Nate/.test(txt(V.d.querySelector('#c .ir[data-id=i2] .ismp.on'))), 'he sees who put an issue on the map, but has no button to change it');
  V.ev('PG.fl="sam";PG.smt="hi";page()'); await sleepN(250);
  ok(V.d.querySelectorAll('#c .smr').length === 1 && !V.d.querySelector('#c [data-a=smCheck]') && !!V.d.querySelector('#c .smr [data-a=fbCopy]'), 'in the Samsara codes tab he can read and copy, but there is no Close button');
  V.click('#c .smtabs [data-a=smTab][data-v=lt]'); await sleepN(100); ok(V.ev('PG.smt') === 'lt', 'and switch the tabs');
  V.ev('go("today");page()'); await sleepN(250); V.click('#c .tdis [data-a=tdIssTog]'); await sleepN(100); ok(V.d.querySelectorAll('#c .tdis .tdr').length === 0, 'and fold the card on Today');
  { V.ev('PG.fl="open";go("issues");page()'); await sleepN(150);
    V.ev('document.body.insertAdjacentHTML("beforeend","<button id=zzoff data-a=issMapOff data-id=i2></button><button id=zzon data-a=issMapOn data-id=i3></button>")');
    V.click('#zzoff'); V.click('#zzon'); await sleepN(150);
    ok(V.ev('RO_A.test("issMapOn")') === false && V.ev('RO_A.test("issMapOff")') === false && !!V.ev('byId(DB.issues,"i2").map') && V.ev('byId(DB.issues,"i3").map') === undefined, 'the map actions are blocked for him even if a button were there'); }

  ok(errs.length === 0, 'no script errors in any page' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  await H.finish();
})().catch(async e => { console.error(e); if (H) { H.ok(false, 'the test stopped on an error: ' + (e && e.message)); await H.finish(); } else process.exit(1); });
