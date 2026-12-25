'use strict';
// Issues → "Samsara codes": each of the three lists (High level / Can wait / Closed) is put under its companies, like the PM service page:
//  · a band per company (colour, name, how many trucks) with an arrow that folds it; the company name is not repeated inside the rows
//  · with "All companies" at the top and more than one company in the list; with one company picked (or only one in the list) the list is flat, as before
//  · one fold memory per list (kept in this browser), "Collapse all" / "Expand all", a search shows everything, the jump from Today opens the company first
//  · inside a company the order of the list stays (High level: by severity; Can wait: its three labels; Closed: the newest first)
//  · a read-only person folds and unfolds too
// Samsara is never called: the page gets its list injected.
const { JSDOM, VirtualConsole } = require('jsdom');
let H;
(async () => {
  H = await require('./_h').boot(54369, {}); const { ok } = H;
  const base = 'http://localhost:' + H.port, errs = [];
  const sleepN = ms => new Promise(z => setTimeout(z, ms));
  const now = Date.now(), HR = 36e5;

  const owner = H.client(), vw = H.client();
  await owner.login();
  let r = await owner.call('POST', '/api/sync', { kv: { comps: [{ id: 'c1', n: 'Alpha Haul', c: '#3b82f6' }, { id: 'c2', n: 'Beta Freight', c: '#22c55e' }, { id: 'c3', n: 'Gamma Lines', c: '#f59e0b' }] } }); ok(r.s === 200, 'three companies exist');
  r = await owner.call('POST', '/api/users', { name: 'vw1', username: 'vw1', email: 'vw1@example.com', role: 'viewer', password: 'Purple-Anchor-42' }); ok(r.s === 200, 'a Management (read only) person exists');
  r = await vw.login('vw1@example.com', 'Purple-Anchor-42'); ok(r.s === 200, 'he signs in');
  const T = (id, num, co) => ({ c: 'trucks', id, d: { id, num, company: co, status: 's1', tsid: 's' + num } });
  const IS = (id, title, x) => ({ c: 'issues', id, d: Object.assign({ id, title, desc: '', status: 'open', pr: 'p3', created: now - HR, cby: 'Marcus' }, x || {}) });
  const FA = (id, tid, num, x) => IS(id, num, Object.assign({ src: 'fault', tid, pr: 'p3', desc: 'Samsara: P0420 — Catalyst system efficiency below threshold · lamps: Warning', created: now - 4 * HR }, x || {}));
  const CL = (id, tid, num, h) => FA(id, tid, num, { status: 'closed', closedAt: now - h * HR, closedBy: 'Marcus', cmt: [{ at: now - h * HR, by: 'Marcus', txt: 'Fixed it ' + num, k: 'done' }] });
  r = await owner.call('POST', '/api/sync', { upserts: [
    T('t1', '101', 'c1'), T('t2', '202', 'c1'), T('t6', '606', 'c1'),
    T('t3', '303', 'c2'), T('t7', '707', 'c2'), T('t8', '808', 'c2'),
    T('t4', '404', 'c3'), T('t5', '505', 'c3'), T('t10', '1010', 'c3'),
    T('t9', '909', ''),
    FA('f7', 't7', '707', { pr: 'p2', fcl: now - HR, desc: 'Samsara: P0401 — EGR flow insufficient · lamps: Warning' }),   // open, its code is gone
    CL('k1', 't1', '101', 30), CL('k2', 't2', '202', 40), CL('k3', 't3', '303', 50), CL('k5', 't5', '505', 20),
  ] });
  ok(r.s === 200, 'ten trucks of three companies (and one without), an open and four closed Samsara issues are saved');

  /* ---- the real page ---- */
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
  // what the injected Samsara list holds (the codes of the trucks now); t7 has an issue but no code any more; t10 has a code that somebody marked as checked
  const smf = P => P.ev(`(()=>{const now=Date.now(),iso=k=>new Date(now+k).toISOString(),code=(c,d,ck)=>({src:"OBD2",code:c,desc:d,k:"OBD2|"+c,ck:ck||null});
    SMF.d={at:iso(-120e3),connected:true,errors:[],wait:0,rows:[
     {id:"t1",num:"101",company:"c1",at:iso(-5*60e3),sev:3,lights:["stop","warning"],cel:false,codes:[code("P0299","Turbocharger underboost"),code("P0087","Fuel rail pressure too low")]},
     {id:"t2",num:"202",company:"c1",at:iso(-9*60e3),sev:3,lights:["stop"],cel:false,codes:[code("P0088","Fuel rail pressure too high")]},
     {id:"t3",num:"303",company:"c2",at:iso(-20*60e3),sev:3,lights:["stop"],cel:false,codes:[code("P0401","EGR flow insufficient")]},
     {id:"t9",num:"909",company:"",at:iso(-30*60e3),sev:3,lights:["stop"],cel:false,codes:[code("P0500","Vehicle speed sensor")]},
     {id:"t4",num:"404",company:"c3",at:iso(-50*60e3),sev:2,lights:[],cel:true,codes:[code("P0420","Catalyst system efficiency below threshold")]},
     {id:"t5",num:"505",company:"c3",at:iso(-3*36e5),sev:1,lights:[],cel:false,codes:[code("P0113","Intake air temperature sensor high")]},
     {id:"t6",num:"606",company:"c1",at:iso(-4*36e5),sev:1,lights:[],cel:false,codes:[code("P0128","Coolant thermostat")]},
     {id:"t8",num:"808",company:"c2",at:iso(-5*36e5),sev:2,lights:[],cel:true,codes:[code("P0171","System too lean")]},
     {id:"t10",num:"1010",company:"c3",at:iso(-6*36e5),sev:1,lights:[],cel:false,codes:[code("P0102","Mass air flow low",{at:now-36e5,by:"Ana"})]}]};
    SMF.at=Date.now();SAMN=10})()`);
  // the list on the screen, in the order of the page: [company N] bands (a "-" when folded), {labels}, truck ids
  const seq = P => [...P.d.querySelectorAll('#c .smcg, #c .gh, #c .smr')].map(e => e.classList.contains('smcg') ? '[' + txt(e.querySelector('b')) + ' ' + txt(e.querySelector('.mu')).replace('· ', '') + ']' + (e.classList.contains('fold') ? '-' : '') : e.classList.contains('gh') ? '{' + txt(e) + '}' : e.dataset.smrow).join(' ');
  const mem = (P, tab) => P.ev('ld("tf2_fold_sm_' + tab + '","")');
  const show = async (P, tab, q) => { P.ev('go("issues");PG.fl="sam";PG.smt=' + JSON.stringify(tab) + ';PG.iq=' + JSON.stringify(q || '') + ';page()'); await sleepN(200); };

  const O = await openPage('boss@example.com', 'Correct-Horse-9!');
  ok(O.ev('S.in') === true && O.ev('curCo()') === 'all' && O.ev('S.comps.length') >= 3, 'the owner is signed in with "All companies" at the top: ' + [O.ev('S.in'), O.ev('curCo()'), O.ev('S.comps.length')].join(' / '));
  O.ev('["sm_hi","sm_lt","sm_cl"].forEach(k=>sv("tf2_fold_"+k,""))'); smf(O);

  /* ---- High level ---- */
  await show(O, 'hi');
  ok(seq(O) === '[Alpha Haul 2] t1 t2 [Beta Freight 1] t3 [No company 1] t9', 'High level: a band per company in the order of the company list, the truck without a company last; inside a company the order stays (' + seq(O) + ')');
  { const b = O.d.querySelector('#c .smcg[data-k=c1]'), row = O.d.querySelector('#c .smr[data-smrow=t1]');
    ok(!!b && b.dataset.a === 'coFold' && b.dataset.p === 'sm_hi' && b.getAttribute('aria-expanded') === 'true' && /#3b82f6/i.test(b.innerHTML) && /· 2$/.test(txt(b)), 'the band has the company colour, the name, how many trucks and the fold arrow (' + txt(b) + ')');
    ok(!!b.querySelector('.pmchev svg') && b.tabIndex === 0 && b.getAttribute('role') === 'button' && !!b.title, 'it can be used from the keyboard and has a hover text');
    ok(!/Alpha Haul/.test(txt(row)) && /ago|min|just/i.test(txt(row.querySelector('.smt'))), 'the company name is not repeated inside the row (only the age is)');
    ok(!!row.querySelector('[data-a=smCheck]') && !!row.querySelector('[data-a=fbCopy]') && !!row.querySelector('[data-a=fbTog]') && !!row.querySelector('[data-a=smIssue]'), 'the row keeps its buttons: Close, Add issue, the fault Copy and the arrow'); }
  ok(O.d.querySelectorAll('#c [data-a=smFoldAll]').length === 2 && /Collapse all/.test(txt(O.d.querySelector('#c [data-a=smFoldAll][data-v="1"]'))) && /Expand all/.test(txt(O.d.querySelector('#c [data-a=smFoldAll][data-v="0"]'))) && /Red lamp/.test(txt(O.d.querySelector('#c .smh'))), 'Collapse all / Expand all sit next to the hint of the list');

  // fold one company, remembered for this list only
  O.click('#c .smcg[data-k=c1]'); await sleepN(150);
  ok(seq(O) === '[Alpha Haul 2]- [Beta Freight 1] t3 [No company 1] t9' && mem(O, 'hi') === 'c1' && mem(O, 'lt') === '' && mem(O, 'cl') === '', 'the arrow folds Alpha Haul: its trucks are hidden, the others stay; only this list remembers it (' + seq(O) + ')');
  { const b = O.d.querySelector('#c .smcg[data-k=c1]'); ok(b.getAttribute('aria-expanded') === 'false' && !!b.querySelector('.pmchev svg') && /· 2$/.test(txt(b)), 'a folded band still says how many trucks are under it'); }
  O.click('#c .smcg[data-k=c1]'); await sleepN(150);
  ok(seq(O) === '[Alpha Haul 2] t1 t2 [Beta Freight 1] t3 [No company 1] t9' && mem(O, 'hi') === '', 'a second click opens it again');
  O.click('#c [data-a=smFoldAll][data-v="1"]'); await sleepN(150);
  ok(seq(O) === '[Alpha Haul 2]- [Beta Freight 1]- [No company 1]-' && O.d.querySelectorAll('#c .smr').length === 0 && mem(O, 'hi') === 'c1,c2,_', 'Collapse all: only the bands are left (' + seq(O) + ')');
  // a search shows everything, and the folds come back when it is cleared
  await show(O, 'hi', 'p0');
  ok(seq(O) === '[Alpha Haul 2] t1 t2 [Beta Freight 1] t3 [No company 1] t9' && mem(O, 'hi') === 'c1,c2,_', 'a search shows every match even in folded companies (and keeps the folds)');
  await show(O, 'hi', 'beta');
  ok(seq(O) === 't3', 'a search that leaves one company shows a plain list: ' + seq(O));
  await show(O, 'hi');
  ok(seq(O) === '[Alpha Haul 2]- [Beta Freight 1]- [No company 1]-', 'clearing the search brings the folds back');
  O.click('#c [data-a=smFoldAll][data-v="0"]'); await sleepN(150);
  ok(seq(O) === '[Alpha Haul 2] t1 t2 [Beta Freight 1] t3 [No company 1] t9' && mem(O, 'hi') === '', 'Expand all opens every company');
  O.click('#c .smcg[data-k=_]'); await sleepN(150);
  ok(seq(O) === '[Alpha Haul 2] t1 t2 [Beta Freight 1] t3 [No company 1]-' && mem(O, 'hi') === '_', 'the trucks without a company fold too');
  O.click('#c .smcg[data-k=_]'); await sleepN(100);

  /* ---- Can wait: the three labels stay, inside each company ---- */
  await show(O, 'lt');
  ok(seq(O) === '[Alpha Haul 1] {Codes only · 1} t6 [Beta Freight 2] {Warning / check-engine light · 1} t8 {Issues whose code is gone · 1} t7 [Gamma Lines 2] {Warning / check-engine light · 1} t4 {Codes only · 1} t5',
    'Can wait: company → the labels (warning light, codes only, code gone) → trucks (' + seq(O) + ')');
  ok(O.d.querySelector('#c .smcg').dataset.p === 'sm_lt' && /Warning lights/.test(txt(O.d.querySelector('#c .smh'))), 'this list has its own memory and its own hint');
  O.click('#c .smcg[data-k=c2]'); await sleepN(150);
  ok(seq(O) === '[Alpha Haul 1] {Codes only · 1} t6 [Beta Freight 2]- [Gamma Lines 2] {Warning / check-engine light · 1} t4 {Codes only · 1} t5' && mem(O, 'lt') === 'c2' && mem(O, 'hi') === '', 'folding a company folds its labels with it; the High level list is not touched (' + seq(O) + ')');
  O.click('#c [data-a=smTab][data-v=hi]'); await sleepN(150);
  ok(O.ev('PG.smt') === 'hi' && seq(O) === '[Alpha Haul 2] t1 t2 [Beta Freight 1] t3 [No company 1] t9', 'switching to High level: its companies are open');
  O.click('#c [data-a=smTab][data-v=lt]'); await sleepN(150);
  ok(/\[Beta Freight 2\]-/.test(seq(O)), 'and back: Beta Freight is still folded in Can wait');
  O.click('#c [data-a=smFoldAll][data-v="0"]'); await sleepN(120);

  /* ---- Closed ---- */
  await show(O, 'cl');
  ok(seq(O) === '[Alpha Haul 2] t1 t2 [Beta Freight 1] t3 [Gamma Lines 2] t10 t5', 'Closed: the same bands; inside a company the newest first (a code only marked as checked, then the closed issue) (' + seq(O) + ')');
  { const row = O.d.querySelector('#c .smr[data-smrow=t1]'); ok(/Marcus/.test(txt(row)) && /Fixed it 101/.test(txt(row)) && !/Alpha Haul/.test(txt(row)) && !!row.querySelector('[data-a=smReopen]'), 'a closed row keeps who / when / the note and Reopen, without the company name'); }
  O.click('#c .smcg[data-k=c3]'); await sleepN(150);
  ok(seq(O) === '[Alpha Haul 2] t1 t2 [Beta Freight 1] t3 [Gamma Lines 2]-' && mem(O, 'cl') === 'c3', 'Closed folds on its own (' + seq(O) + ')');

  /* ---- the jump from Today opens the company of that truck ---- */
  O.ev('sv("tf2_fold_sm_hi","c1,c2");sv("tf2_fold_sm_lt","c1");sv("tf2_fold_sm_cl","c3,c1")');
  O.ev('A.smGo({dataset:{tid:"t3"}})'); await sleepN(400);
  ok(O.ev('V') === 'issues' && O.ev('PG.fl') === 'sam' && O.ev('PG.smt') === 'hi' && mem(O, 'hi') === 'c1' && !!O.d.querySelector('#c .smr[data-smrow=t3].smhl') && seq(O).startsWith('[Alpha Haul 2]-'), 'a jump to a truck in a folded company opens that company only, scrolls to the row and lights it (' + seq(O) + ')');
  O.ev('A.smGo({dataset:{tid:"t8"}})'); await sleepN(400);
  ok(O.ev('PG.smt') === 'lt' && mem(O, 'lt') === 'c1' && !!O.d.querySelector('#c .smr[data-smrow=t8].smhl') && mem(O, 'hi') === 'c1', 'the same in Can wait (its own memory), nothing else changes');
  O.ev('A.smGo({dataset:{tid:"t10"}})'); await sleepN(400);
  ok(O.ev('PG.smt') === 'cl' && mem(O, 'cl') === 'c1' && !!O.d.querySelector('#c .smr[data-smrow=t10].smhl'), 'and in Closed');

  /* ---- one company only: a plain list, as before ---- */
  O.ev('sv("tf2_fold_sm_hi","");sv("tf2_fold_sm_lt","");sv("tf2_fold_sm_cl","")');
  await show(O, 'hi'); O.ev('setCur("c1");shellRefresh();page()'); await sleepN(250);
  { const rows = [...O.d.querySelectorAll('#c .smr')].map(e => e.dataset.smrow);
    ok(O.ev('curCo()') === 'c1' && O.d.querySelectorAll('#c .smcg').length === 0 && O.d.querySelectorAll('#c [data-a=smFoldAll]').length === 0 && rows.length >= 1 && rows.every(id => ['t1', 't2', 't6'].includes(id)), 'with one company picked there are no bands and no Collapse all (' + rows.join() + ')');
    ok(rows.length && /Alpha Haul/.test(txt(O.d.querySelector('#c .smr[data-smrow=' + rows[0] + '] .smco'))), 'and each row says its company again, as before'); }
  O.ev('setCur("all");shellRefresh();page()'); await sleepN(250);
  ok(O.d.querySelectorAll('#c .smcg').length === 3, 'back to "All companies": the bands are back');
  // two trucks of one company only → no bands
  O.ev('SMF.d.rows=SMF.d.rows.filter(x=>x.company=="c1");page()'); await sleepN(150);
  ok(seq(O) === 't1 t2' && O.d.querySelectorAll('#c [data-a=smFoldAll]').length === 0 && /Alpha Haul/.test(txt(O.d.querySelector('#c .smr[data-smrow=t1] .smco'))), 'when the list holds one company only it stays plain (' + seq(O) + ')');

  /* ---- a Management (read only) person can fold, but not change anything ---- */
  ok(['smFoldAll', 'coFold', 'smTab', 'smGo'].every(n => O.ev('RO_A.test("' + n + '")')), 'folding is allowed for people who may only read');
  const V = await openPage('vw1@example.com', 'Purple-Anchor-42'); smf(V);
  V.ev('["sm_hi","sm_lt","sm_cl"].forEach(k=>sv("tf2_fold_"+k,""))'); await show(V, 'hi');
  ok(V.ev('curCo()') === 'all' && seq(V) === '[Alpha Haul 2] t1 t2 [Beta Freight 1] t3 [No company 1] t9' && !V.d.querySelector('#c [data-a=smCheck]') && !V.d.querySelector('#c [data-a=smIssue]'), 'he sees the bands, and no Close / Add issue (' + seq(V) + ')');
  V.click('#c .smcg[data-k=c1]'); await sleepN(150);
  ok(seq(V) === '[Alpha Haul 2]- [Beta Freight 1] t3 [No company 1] t9', 'he can fold a company');
  V.click('#c [data-a=smFoldAll][data-v="1"]'); await sleepN(150);
  ok(V.d.querySelectorAll('#c .smr').length === 0 && V.d.querySelectorAll('#c .smcg.fold').length === 3, 'and Collapse all');
  V.click('#c [data-a=smFoldAll][data-v="0"]'); await sleepN(150);
  ok(V.d.querySelectorAll('#c .smr').length === 4, 'and Expand all');

  ok(errs.length === 0, 'no script errors in any page' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  await H.finish();
})().catch(async e => { console.error(e); if (H) { H.ok(false, 'the test stopped on an error: ' + (e && e.message)); await H.finish(); } else process.exit(1); });
