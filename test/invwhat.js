'use strict';
// Add / edit invoice: "Truck · Trailer · Both", the same choice as in Parking.
//  · only the field(s) that are needed show; the one that is not needed is saved as N/A (the old “No truck? Type N/A.” hints are gone)
//  · a new invoice starts on Truck; an old invoice opens on what it has (both units → Both, only a trailer → Trailer, otherwise Truck, so an old N/A + N/A one still saves)
//  · what was typed in a field that gets hidden is kept and comes back when the field comes back
//  · each choice asks for what it needs: a message in words and the field marked red; “Both” does not accept N/A
//  · when the program puts a unit into a hidden field (Fill from picture, a kept draft, Create invoice from an issue) the choice follows by itself
//  · the choice goes with the invoice into Book parking
const { JSDOM, VirtualConsole } = require('jsdom');
let H;
(async () => {
  H = await require('./_h').boot(54378, { OPS_OFF: '1' }); const { ok, sleep } = H;
  const base = 'http://localhost:' + H.port, errs = [];
  const boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner signs in');
  r = await boss.call('POST', '/api/sync', { kv: { prio: [{ id: 'p1', n: 'High' }], stat: [{ id: 's1', n: 'Active', w: true }], comps: [{ id: 'c1', n: 'Alpha Freight', c: '#3b82f6' }] },
    upserts: [{ c: 'trucks', id: 't1', d: { id: 't1', num: '07', company: 'c1', status: 's1' } }, { c: 'trucks', id: 't2', d: { id: 't2', num: '906', company: 'c1', status: 's1' } },
      { c: 'trailers', id: 'l1', d: { id: 'l1', num: 'S285186', company: 'c1' } }, { c: 'trailers', id: 'l2', d: { id: 'l2', num: 'HT368325', company: 'c1' } }] }); ok(r.s === 200, 'two trucks and two trailers are saved');
  const txt = el => (el ? el.textContent : '').replace(/\s+/g, ' ').trim();
  const jar = {}; const vc = new VirtualConsole(); vc.on('jsdomError', e => errs.push('JSDOM ' + e.message.slice(0, 200)));
  const html = await (await fetch(base + '/')).text();
  const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v;
    const rr = await fetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc = rr.headers.get('set-cookie'); if (sc) { const m = /(tf_sid=[^;]*)/.exec(sc); jar.v = m && m[1].endsWith('=') ? '' : m && m[1]; } return rr; };
  const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + '/', pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; } });
  const w = dom.window, D0 = w.document; w.print = () => {}; w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = function () {}; await sleep(700);
  const ev = c => w.eval(c), q = s => D0.querySelector(s), qa = s => [...D0.querySelectorAll(s)], click = s => { const e = typeof s === 'string' ? q(s) : s; if (!e) throw new Error('no el ' + s); e.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); };
  const setv = (sel, v) => { const e = q(sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };
  setv('#lem', 'boss@example.com'); setv('#lpw', 'Correct-Horse-9!'); click('[data-a=login]'); await sleep(1300); ev('window.pullRemote=async()=>{}');
  const open = async id => { ev('closeDr();go("invoices");invForm(' + (id ? JSON.stringify(id) : '') + ')'); await sleep(220); };
  const what = () => (q('#f_what') || {}).value, shown = k => q('#f_' + k).closest('.fd').style.display !== 'none', half = k => q('#f_' + k).closest('.fd').classList.contains('h');
  const pick = async v => { click('#dr [data-a=pkWhat][data-v="' + v + '"]'); await sleep(60); };
  const on = () => qa('#dr .pkwhat .tb.on').map(b => b.dataset.v).join();
  const check = o => ev('DR.cfg.check(' + JSON.stringify({ amt: '10', who: 'co', ...o }) + ')');
  const bad = k => q('#f_' + k).classList.contains('bad');

  /* ===== a new invoice ===== */
  await open();
  ok(qa('#dr .pkwhat').length === 1 && qa('#dr .pkwhat .tb').map(b => txt(b)).join() === 'Truck,Trailer,Both', 'the form has the choice: Truck, Trailer, Both (once)');
  ok(what() === 'truck' && on() === 'truck' && q('#dr .pkwhat .tb.on').getAttribute('aria-checked') === 'true' && q('#dr .pkwhat').getAttribute('role') === 'radiogroup', 'a new invoice starts on Truck');
  { const h = qa('#dr .ivsh').find(e => /Unit/i.test(txt(e))), seg = q('#dr .pkwhat').closest('.fd'), tn = q('#f_tn').closest('.fd'), tl = q('#f_tl').closest('.fd');
    ok(!!h && (h.compareDocumentPosition(seg) & 4) && (seg.compareDocumentPosition(tn) & 4) && (tn.compareDocumentPosition(tl) & 4), 'it sits right under the “Unit” heading, above the truck and the trailer fields'); }
  ok(shown('tn') && !shown('tl') && q('#f_tl').value === 'N/A' && q('#f_tn').value === '', 'Truck: the truck field shows, the trailer field is hidden and holds N/A');
  ok(!q('#f_tn').closest('.fd').querySelector('.hn') && /Or write what it is, e\.g\. Broker trailer\./.test(txt(q('#f_tl').closest('.fd'))) && !/Type N\/A/.test(txt(q('#dr'))), 'the “Type N/A” hints are gone; the trailer field says it can also say what it is');
  // switching
  await pick('trailer');
  ok(what() === 'trailer' && on() === 'trailer' && !shown('tn') && shown('tl') && q('#f_tn').value === 'N/A' && q('#f_tl').value === '' && !half('tl') && !half('tn'), 'Trailer: the truck field hides (N/A), the trailer field shows (full width) and is empty (not “N/A”)');
  setv('#f_tl', 'S285186'); await pick('both');
  ok(what() === 'both' && on() === 'both' && shown('tn') && shown('tl') && half('tn') && half('tl') && q('#f_tn').value === '' && q('#f_tl').value === 'S285186', 'Both: two fields side by side, the trailer that was typed stays, the truck field is empty (not “N/A”)');
  ok(q('#f_tl').placeholder === q('#f_tn').placeholder && q('#f_tl').placeholder.length > 0 && q('#f_tl').placeholder.length < 40, 'the trailer field has the same short placeholder as the truck field (the long one would be cut in a half-width field): ' + q('#f_tl').placeholder);
  setv('#f_tn', '07'); await pick('truck');
  ok(!shown('tl') && q('#f_tl').value === 'N/A' && q('#f_tn').value === '07' && !half('tn'), 'back to Truck: the trailer is hidden as N/A, the truck stays');
  await pick('both'); ok(q('#f_tl').value === 'S285186' && q('#f_tn').value === '07', 'Both again: the trailer that was typed comes back');
  await pick('trailer'); await pick('truck'); ok(q('#f_tn').value === '07' && !shown('tl'), 'going round Trailer and back to Truck does not lose the truck');
  // asking for what each choice needs
  await pick('truck'); setv('#f_tn', '');
  ok(check({ tn: '', tl: 'N/A' }) === 'Enter the truck number, or choose Trailer.' && bad('tn'), 'Truck with no truck: it says so, and the field is marked');
  setv('#f_tn', '07'); ok(!bad('tn'), 'the red mark goes away when the field is typed in');
  ok(![1].some(() => /^Enter (the|both)/.test(String(check({ tn: '07', tl: 'N/A' })))), 'Truck with a truck: the unit is fine');
  ok(check({ tn: '07', tl: 'N/A', reason: 'lumper', date: '2999-01-01' }) === ev('t("iv_future")'), 'the other checks of the form still run (an invoice dated in the future is refused)');
  await pick('trailer'); ok(check({ tn: 'N/A', tl: '' }) === 'Enter the trailer number, or choose Truck.' && bad('tl'), 'Trailer with no trailer: it says so');
  ok(!/^Enter (the|both)/.test(String(check({ tn: 'N/A', tl: 'Broker trailer' }))) && !/^Enter (the|both)/.test(String(check({ tn: 'N/A', tl: 'S285186' }))), 'Trailer: a number, or words like Broker trailer, are fine');
  await pick('both'); setv('#f_tn', '07'); setv('#f_tl', '');
  ok(check({ tn: '07', tl: '' }) === 'Enter both the truck and the trailer number.' && bad('tl'), 'Both with one missing: it says both are needed');
  ok(check({ tn: '07', tl: 'N/A' }) === 'Enter both the truck and the trailer number.' && check({ tn: 'n/a', tl: 'S285186' }) === 'Enter both the truck and the trailer number.', 'Both does not accept N/A in either field');
  ok(!/^Enter (the|both)/.test(String(check({ tn: '07', tl: 'S285186' }))) && !/^Enter (the|both)/.test(String(check({ tn: '07', tl: 'Broker trailer' }))), 'Both with two units (or a trailer in words) is fine');

  /* ===== the program puts a unit into a field that is hidden: the choice follows ===== */
  await open(); setv('#f_tl', 'S285186');
  ok(what() === 'trailer' && shown('tl') && !shown('tn') && q('#f_tn').value === 'N/A', 'a trailer put into the hidden trailer field (picture, issue) with no truck → Trailer');
  await open(); setv('#f_tn', '07'); setv('#f_tl', 'S285186'); ok(what() === 'both' && shown('tn') && shown('tl') && q('#f_tn').value === '07', 'a truck is there, then a trailer comes → Both');
  await open(); await pick('trailer'); setv('#f_tn', '07'); ok(what() === 'truck' && shown('tn') && !shown('tl'), 'on Trailer a truck number is put into the hidden truck field → Truck');
  await open(); setv('#f_tl', 'N/A'); ok(what() === 'truck', 'the program’s own “N/A” in the hidden field changes nothing');
  await open(); setv('#f_tn', '07'); ok(what() === 'truck', 'typing in the field that is showing changes nothing');
  await open(); ev('scanFill({unit:"S285186"},{})'); ok(what() === 'trailer' && q('#f_tl').value === 'S285186' && q('#f_tn').value === 'N/A', 'Fill from picture finds a trailer: it goes into the hidden trailer field (it held N/A) and the choice becomes Trailer');
  ev('scanFill({unit:"07"},{})'); ok(what() === 'both' && q('#f_tn').value === '07' && q('#f_tl').value === 'S285186', 'then it finds the truck too: Both');
  await open(); ev('ivdApply({tn:"N/A",tl:"S285186"})'); ok(what() === 'trailer' && q('#f_tl').value === 'S285186' && !shown('tn'), 'a kept draft of a trailer-only invoice opens on Trailer');
  await open(); ev('ivdApply({tn:"07",tl:"S285186"})'); ok(what() === 'both' && q('#f_tn').value === '07' && q('#f_tl').value === 'S285186', 'a kept draft with two units opens on Both');
  await open(); ev('ivdApply({tn:"07",tl:"N/A"})'); ok(what() === 'truck' && q('#f_tn').value === '07', 'a kept draft with a truck only opens on Truck');

  /* ===== saving: what is stored ===== */
  const fill = async (num, o) => {
    await open(); if (o.what !== 'truck') await pick(o.what);
    setv('#f_reason', 'lumper'); setv('#f_amt', '75'); setv('#f_who', 'br'); setv('#f_drv', 'John Driver'); setv('#f_num', num);
    if (o.tn != null) setv('#f_tn', o.tn); if (o.tl != null) setv('#f_tl', o.tl); if (o.nco) setv('#f_nco', o.nco);
    ev('FS.items=[{id:"f' + num.replace(/\W/g, '') + '",name:"a.png",type:"image/png",size:5,done:1}];fsDraw()'); const n0 = ev('DB.inv.length'); click('[data-a=drSave]'); await sleep(350);
    return { n0, n1: ev('DB.inv.length'), rec: JSON.parse(ev('JSON.stringify(DB.inv[DB.inv.length-1]||{})')) };
  };
  { const x = await fill('L-1', { what: 'truck', tn: '07' }); ok(x.n1 === x.n0 + 1 && x.rec.truck === 't1' && x.rec.trailer === '' && x.rec.trailerT === 'N/A' && x.rec.truckT === '', 'Truck: saved with the truck, the trailer is N/A'); }
  { const x = await fill('L-2', { what: 'trailer', tl: 'S285186' }); ok(x.n1 === x.n0 + 1 && x.rec.trailer === 'l1' && x.rec.truck === '' && x.rec.truckT === 'N/A', 'Trailer: saved with the trailer, the truck is N/A'); }
  { const x = await fill('L-3', { what: 'both', tn: '906', tl: 'HT368325' }); ok(x.n1 === x.n0 + 1 && x.rec.truck === 't2' && x.rec.trailer === 'l2', 'Both: saved with both units'); }
  { const x = await fill('L-4', { what: 'trailer', tl: 'Broker trailer', nco: 'c1' }); ok(x.n1 === x.n0 + 1 && x.rec.trailer === '' && x.rec.trailerT === 'Broker trailer' && x.rec.truckT === 'N/A', 'Trailer in words (Broker trailer): kept as words'); }
  const toast = () => txt(q('#ts'));
  { const x = await fill('L-5', { what: 'truck', tn: '' }); ok(x.n1 === x.n0 && bad('tn') && qa('#dr').length === 1 && toast() === 'Enter the truck number, or choose Trailer.' && D0.activeElement && D0.activeElement.id === 'f_tn', 'Truck with no truck: nothing is saved, the field is red and has the cursor, the toast says what is missing: ' + toast()); ev('closeDr()'); }
  { const x = await fill('L-6', { what: 'both', tn: '906', tl: 'N/A' }); ok(x.n1 === x.n0 && bad('tl') && toast() === 'Enter both the truck and the trailer number.', 'Both with N/A in the trailer: nothing is saved, the toast says both are needed: ' + toast()); ev('closeDr()'); }
  { const x = await fill('L-7', { what: 'both', tn: '906', tl: '' }); ok(x.n1 === x.n0 && bad('tl') && !bad('tn') && toast() === 'Enter both the truck and the trailer number.' && D0.activeElement && D0.activeElement.id === 'f_tl', 'Both with the trailer still empty: the same message, the empty field is red and has the cursor'); ev('closeDr()'); }
  { const x = await fill('L-8', { what: 'trailer', tl: '' }); ok(x.n1 === x.n0 && bad('tl') && toast() === 'Enter the trailer number, or choose Truck.', 'Trailer with no trailer: the toast says so: ' + toast()); ev('closeDr()'); }

  /* ===== an old invoice opens on what it has ===== */
  ev(`DB.inv.push({id:"o1",date:today(),amt:11,truck:"t1",trailer:"l1",truckT:"",trailerT:"",who:"co",reason:"truck",method:"efs",num:"O1",vendor:"V",drv:"D",files:[]},{id:"o2",date:today(),amt:12,truck:"",trailer:"l1",truckT:"N/A",trailerT:"",who:"co",reason:"truck",method:"efs",num:"O2",vendor:"V",drv:"D",files:[]},{id:"o3",date:today(),amt:13,truck:"t1",trailer:"",truckT:"",trailerT:"N/A",who:"co",reason:"truck",method:"efs",num:"O3",vendor:"V",drv:"D",files:[]},{id:"o4",date:today(),amt:14,truck:"",trailer:"",truckT:"N/A",trailerT:"N/A",who:"co",reason:"truck",method:"efs",num:"O4",vendor:"V",drv:"D",files:[]})`);
  ev('DB.vend.push({id:"zzv",name:"V",addr:"x",lat:1,lng:1})');
  await open('o1'); ok(what() === 'both' && shown('tn') && shown('tl') && q('#f_tn').value === '07' && q('#f_tl').value === 'S285186', 'an invoice with a truck and a trailer opens on Both');
  await open('o2'); ok(what() === 'trailer' && !shown('tn') && shown('tl') && q('#f_tl').value === 'S285186', 'an invoice with only a trailer opens on Trailer');
  await open('o3'); ok(what() === 'truck' && shown('tn') && !shown('tl') && q('#f_tn').value === '07', 'an invoice with only a truck opens on Truck');
  await open('o4'); ok(what() === 'truck' && q('#f_tn').value === 'N/A' && q('#f_tl').value === 'N/A', 'an old invoice with N/A and N/A opens on Truck with N/A');
  ok(!/^Enter (the|both)/.test(String(check({ tn: 'N/A', tl: 'N/A' }))), 'and its units are accepted as before (it can still be saved)');
  await open('o3'); setv('#f_drv', 'Dan'); click('[data-a=drSave]'); await sleep(300); ok(!q('#dr .dp') && ev('byId(DB.inv,"o3").drv') === 'Dan' && ev('byId(DB.inv,"o3").truck') === 't1' && ev('byId(DB.inv,"o3").trailerT') === 'N/A', 'editing an old invoice keeps its units');
  await open('o2'); await pick('both'); await pick('trailer'); ok(q('#f_tl').value === 'S285186' && q('#f_tn').value === 'N/A', 'switching an old invoice around keeps its trailer'); ev('closeDr()');

  /* ===== the choice goes with the invoice into Book parking ===== */
  await open(); await pick('trailer'); setv('#f_tl', 'S285186');
  click([...qa('#f_reason + .row button')].find(b => txt(b) === 'Parking')); await sleep(300);
  ok(/Book parking/.test(txt(q('#dr'))) && q('#f_what') && q('#f_what').value === 'trailer' && q('#f_tl').value === 'S285186', 'switching the reason to Parking: Book parking opens on Trailer with the trailer'); ev('closeDr()');
  await open(); await pick('both'); setv('#f_tn', '07'); setv('#f_tl', 'S285186');
  click([...qa('#f_reason + .row button')].find(b => txt(b) === 'Parking')); await sleep(300);
  ok(q('#f_what') && q('#f_what').value === 'both' && q('#f_tn').value === '07' && q('#f_tl').value === 'S285186', 'and on Both with both units'); ev('closeDr()');
  await open(); await pick('both'); setv('#f_tn', '07');
  click([...qa('#f_reason + .row button')].find(b => txt(b) === 'Parking')); await sleep(300);
  ok(q('#f_what') && q('#f_what').value === 'both' && shown('tn') && shown('tl'), 'Both with only the truck typed so far still opens Book parking on Both (what was chosen goes along, not a guess from the numbers)'); ev('closeDr()');

  /* ===== three languages ===== */
  for (const lg of ['uz', 'ru']) {
    ev(`S.lang="${lg}";theme()`); await open(); const t0 = txt(q('#dr')); await pick('trailer');
    ok(!/\b(iv_[a-z_0-9]+|pk_[a-z_0-9]+)\b/.test(txt(q('#dr'))) && qa('#dr .pkwhat .tb').length === 3 && qa('#dr .pkwhat .tb').every(b => txt(b).length > 2) && (lg === 'uz' || qa('#dr .pkwhat .tb').map(b => txt(b)).join() !== 'Truck,Trailer,Both'), 'language ' + lg + ': the choice reads in words: ' + qa('#dr .pkwhat .tb').map(b => txt(b)).join('/'));
    setv('#f_tl', ''); const m = check({ tn: 'N/A', tl: '' }); ok(typeof m === 'string' && m.length > 10 && !/Enter the trailer/.test(m) && !/iv_need/.test(m), 'language ' + lg + ': the message is in words: ' + m); ev('closeDr()');
  }
  ev('S.lang="en";theme()');
  ok(errs.length === 0, 'no page error: ' + errs.join(' | '));
  H.finish();
})().catch(e => { console.error(e && e.stack || e); if (H) { H.ok(false, 'the test stopped with an error: ' + (e && e.message)); H.finish(); } else process.exit(1); });
