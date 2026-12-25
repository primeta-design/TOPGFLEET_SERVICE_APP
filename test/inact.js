'use strict';
// "Inactive": a truck Samsara has not heard from for a week (the rule of the PM list) says so wherever its number is shown —
// the Trucks board, table and map list, the truck page and window, Today, Issues, Documents, Invoices, Parking, Drivers, Trailers, Inspections, Hook / drop, the bell.
// "Inactive" = Samsara has no gateway paired for the truck (it is not in the Samsara Overview) and has not heard from it for a week. A truck that is in the Overview is active, however quiet.
// It is only a mark: no status, count or filter changes. Samsara's live answer takes it off by itself; no Samsara account (or the module off) means no marks.
const { JSDOM, VirtualConsole } = require('jsdom');
const realFetch = global.fetch, HR = 36e5, DAY = 864e5;
// A Samsara account with no vehicles in it: the workspace "has Samsara" (the page learns it from /api/state), nothing else changes. No network.
const KEY = 'samsara_api_INACTINACTINACT1234567890abcd', VEH = [];
global.fetch = async (u, o = {}) => {
  const url = String(u);
  if (url.startsWith('https://api.samsara.com/')) {
    const tok = String((o.headers || {}).Authorization || '').replace(/^Bearer /, ''), J = (st, body) => ({ ok: st < 400, status: st, json: async () => body }), p = new URL(url);
    if (tok !== KEY) return J(401, { message: 'Unauthorized' });
    if (p.pathname === '/fleet/vehicles') return J(200, { data: VEH, pagination: { endCursor: '', hasNextPage: false } });
    if (p.pathname === '/fleet/vehicles/stats') return J(200, { data: [], pagination: { endCursor: '', hasNextPage: false } });
    return J(404, {});
  }
  return realFetch(u, o);
};
const ago = ms => new Date(Date.now() - ms).toISOString(), day = n => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
let H;
(async () => {
  H = await require('./_h').boot(54367, { OPS_OFF: '1' }); const { ok, sleep } = H, boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner signs in');
  const D = (n, o) => ({ id: 't' + n, num: String(n), company: 'c1', status: 's1', ...o });
  r = await boss.call('POST', '/api/sync', { kv: { comps: [{ id: 'c1', n: 'Tranzify Inc' }, { id: 'c2', n: 'Other Co' }], stat: [{ id: 's1', n: 'Active', w: true }] }, upserts: [
    { c: 'trucks', id: 't401', d: D(401, { tsid: 'A401', miles: '310000', seenAt: ago(HR) }) },                                   // heard from an hour ago
    { c: 'trucks', id: 't402', d: D(402, { tsid: 'A402', miles: '420000', seenAt: ago(20 * DAY), miAt: ago(20 * DAY) }) },        // 20 days: inactive
    { c: 'trucks', id: 't403', d: D(403, { tsid: 'A403', company: 'c2', miles: '250000', seenAt: ago(9 * DAY) }) },               // another company, 9 days: inactive
    { c: 'trucks', id: 't404', d: D(404, { miles: '77000', miAt: ago(40 * DAY) }) },                                              // no Samsara at all: never marked
    { c: 'trucks', id: 't405', d: D(405, { tsid: 'A405', seenAt: ago(30 * DAY), archived: true }) },                              // archived: never marked
    { c: 'trucks', id: 't406', d: D(406, { tsid: 'A406', miles: '200000' }) },                                                    // nothing known about when: never marked
    { c: 'trucks', id: 't407', d: D(407, { tsid: 'A407', miles: '300000', seenAt: ago(8 * DAY) }) },                              // quiet in the data; Samsara's live answer has it (set below)
    { c: 'trucks', id: 't408', d: D(408, { tsid: 'A408', miles: '150000', seenAt: ago(25 * DAY) }) },                              // quiet for 25 days, but Samsara has its gateway: in the Overview, so active
    { c: 'trucks', id: 't500', d: D(500, { tsid: 'A500', miles: '100000', seenAt: ago(30 * DAY) }) },                             // two trucks with the number 500: this one is quiet ...
    { c: 'trucks', id: 't501', d: D(500, { id: 't501', company: 'c2', miles: '90000' }) },                                        // ... this one is not
    { c: 'drivers', id: 'd401', d: { id: 'd401', name: 'Active Andy', truck: 't401', duty: 'on' } },
    { c: 'drivers', id: 'd402', d: { id: 'd402', name: 'Quiet Quinn', truck: 't402', duty: 'on' } },
    { c: 'trailers', id: 'tl401', d: { id: 'tl401', num: '26V401', company: 'c1', type: 'dry', truck: 't401' } },
    { c: 'trailers', id: 'tl402', d: { id: 'tl402', num: '26V402', company: 'c1', type: 'dry', truck: 't402' } },
    { c: 'issues', id: 'i401', d: { id: 'i401', created: Date.now() - DAY, status: 'open', title: '401 Brake squeal', desc: 'Front axle', pr: 'p2' } },
    { c: 'issues', id: 'i402', d: { id: 'i402', created: Date.now() - 2 * DAY, status: 'open', title: '402 Check engine light', desc: 'Near Waco', pr: 'p1' } },
    { c: 'issues', id: 'i4020', d: { id: 'i4020', created: Date.now() - 3 * DAY, status: 'open', title: '4020 Flat tire', desc: 'Not a truck of ours', pr: 'p1' } },
    { c: 'docs', id: 'dc401', d: { id: 'dc401', kind: 'truck', uid: 't401', type: 'reg', title: 'Registration', exp: day(5) } },
    { c: 'docs', id: 'dc402', d: { id: 'dc402', kind: 'truck', uid: 't402', type: 'reg', title: 'Registration', exp: day(5) } },
    { c: 'inv', id: 'v401', d: { id: 'v401', date: day(-2), vendor: 'Pilot', amt: 310, reason: 'fuel', truck: 't401', trailer: '', co: 'c1', num: 'B-1', method: 'cc', who: 'co' } },
    { c: 'inv', id: 'v402', d: { id: 'v402', date: day(-3), vendor: 'Big Rig Tire', amt: 1234.5, reason: 'tires', truck: 't402', trailer: '', co: 'c1', num: 'A-77', method: 'cc', who: 'co' } },
    { c: 'inv', id: 'v500', d: { id: 'v500', date: day(-4), vendor: 'TA', amt: 640, reason: 'repair', truck: 't500', trailer: '', co: 'c1', num: 'C-90', method: 'cc', who: 'co' } },
    { c: 'inv', id: 'vtl', d: { id: 'vtl', date: day(-5), vendor: 'Pilot', amt: 100, reason: 'trailer', truck: '', trailer: 'tl402', co: 'c1', method: 'cc', who: 'co' } },
    { c: 'park', id: 'pk401', d: { id: 'pk401', status: 'open', kind: 'truck', uid: 't401', loc: 'Love Waco', from: day(-1), to: day(2) } },
    { c: 'park', id: 'pk402', d: { id: 'pk402', status: 'open', kind: 'truck', uid: 't402', loc: 'Pilot Dallas', from: day(-3), to: day(4) } },
    { c: 'insp', id: 'in401', d: { id: 'in401', unit: '401', date: day(-1), result: 'def', driver: 'Active Andy', note: 'Mirror' } },
    { c: 'insp', id: 'in402', d: { id: 'in402', unit: '402', date: day(-5), result: 'def', driver: 'Quiet Quinn', note: 'Cracked mirror' } },
    { c: 'hist', id: 'h402', d: { id: 'h402', at: Date.now() - 5 * DAY, kind: 'hook', trailer: 'tl402', truck: 't402', from: '', driver: 'Quiet Quinn', place: 'Dallas yard', date: day(-5), photos: ['a', 'b'], req: 2, complete: true } }] });
  ok(r.s === 200, 'trucks, drivers, trailers, issues, documents, invoices, parking, inspections saved');

  const base = 'http://localhost:' + H.port, jar = {};
  const vc = new VirtualConsole(); const jerrs = []; vc.on('jsdomError', e => jerrs.push(e.message.slice(0, 200)));
  const html = await (await realFetch(base + '/')).text();
  const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v; const rs = await realFetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc2 = rs.headers.get('set-cookie'); if (sc2) { const m = /(tf_sid=[^;]*)/.exec(sc2); if (m) jar.v = m[1]; } return rs; };
  const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + '/', pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; win.print = () => {}; win.scrollTo = () => {}; } });
  const w = dom.window, d = w.document, ev = c => w.eval(c); await sleep(800);
  const setv = (sel, v) => { const e = d.querySelector(sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); };
  setv('#lem', 'boss@example.com'); setv('#lpw', 'Correct-Horse-9!'); d.querySelector('[data-a=login]').dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await sleep(1500);
  ok(ev('S.in') === true, 'the page is signed in');
  const redraw = async (js, ms = 350) => { ev(js); await sleep(ms); };
  const mark = (root, sel) => { const e = d.querySelector(root + ' ' + sel); return !!e && !!e.querySelector('.inact'); };      // does this element hold a mark?
  const marks = (root = '#c') => d.querySelectorAll(root + ' .inact').length;
  const tip = (root, sel) => { const e = d.querySelector(root + ' ' + sel + ' .inact'); return e ? e.getAttribute('title') : ''; };
  const calls = []; const _fetch = w.fetch; w.fetch = (u, o) => { calls.push(String(u)); return _fetch(u, o); };

  /* ---------------- the rule ---------------- */
  ok(ev('SAMN') === 0, 'no Samsara account in this workspace yet (SAMN = 0)');
  await redraw('try{sv("tf2_trv","board")}catch(e){};PG.tr=null;go("trucks")', 700);
  ok(marks() === 0 && ev('DB.trucks.some(pmOldTr)') === false, 'without a Samsara account nobody is marked, however old the data is');
  // what Samsara lists: the gateway is paired on 401, 406 and 408; it was taken off 402, 403, 407 and 500 (the vehicle records stay, "no gateway")
  [401, 406, 408].forEach(n => VEH.push({ id: 'A' + n, name: String(n), gateway: { serial: 'G-' + n, model: 'VG54NA' } })); [402, 403, 407, 500].forEach(n => VEH.push({ id: 'A' + n, name: String(n) }));
  r = await boss.call('POST', '/api/telem', { p: 'samsara', n: 'Org One', key: KEY }); ok(r.s === 200, 'a Samsara account is added to the workspace');
  r = await boss.call('POST', '/api/telem/sync-miles', {}); ok(r.s === 200 && r.j.paired === 3 && r.j.unpaired === 4, 'the sync checks the Overview: 3 trucks with a gateway, 4 without (' + JSON.stringify(r.j) + ')');
  await redraw('loadRemote().then(()=>page())', 900); ok(ev('SAMN') === 1, 'the page learns it from the server (SAMN = 1)');
  ok(ev('DB.trucks.filter(pmOldTr).map(x=>x.num).sort().join()') === '402,403,407,500', 'inactive = Samsara has no gateway for it and nothing was heard for 7+ days: 402, 403, 407, 500 — not 401 (1 h), 404 (no Samsara), 406 (nothing known), 408 (quiet 25 days, but its gateway is paired: it is in the Overview), 405 (archived) (' + ev('DB.trucks.filter(pmOldTr).map(x=>x.num).sort().join()') + ')');

  /* ---------------- Trucks: board, table, map list, truck page, truck window ---------------- */
  const card = id => '.card.tc[data-id="' + id + '"]', row = id => 'tr.rw[data-id="' + id + '"]';
  ok(['t402', 't403', 't407', 't500'].every(id => mark('#c', card(id))), 'Trucks board: the cards of 402, 403, 407 and 500 carry the mark');
  ok(['t401', 't404', 't406', 't408', 't501'].every(id => !mark('#c', card(id))), 'and the cards of 401, 404, 406, 408 (in the Overview, though quiet) and the other truck numbered 500 do not (the mark follows the truck, not the number)');
  ok(/20 days/.test(tip('#c', card('t402'))) && /9 days/.test(tip('#c', card('t403'))), 'hover says why and how long: "Not in the Samsara Overview (no gateway) · no signal for 20 days" (' + tip('#c', card('t402')) + ')');
  ok(!!d.querySelector(card('t402') + ' .h .sp ~ .inact'), 'it sits at the right end of the top line of the card, after the spacer');
  ok(!!d.querySelector(card('t405')) && !mark('#c', card('t405')), 'an archived truck (still listed on the board) is not marked: it is out of service on purpose');
  ok(d.querySelectorAll('#c .card.tc').length === 10, 'nothing else changed: all 10 trucks are still listed');
  await redraw('PG.tr=null;sv("tf2_trv","table");go("trucks")', 700);
  ok(['t402', 't403', 't407', 't500'].every(id => mark('#c', row(id))) && ['t401', 't404', 't406', 't408', 't501'].every(id => !mark('#c', row(id))), 'Trucks table: the same trucks, beside the unit number');
  ok(!!d.querySelector(row('t402') + ' b ~ .inact'), 'right after the number');
  await redraw('PG.tr=null;sv("tf2_trv","board");TRK="t402";go("truck")', 700);
  ok(!!d.querySelector('#c .tph .inact') && /402/.test(d.querySelector('#c .tph h1').textContent), 'truck page of 402: the mark in the title line');
  await redraw('TRK="t401";go("truck")', 600); ok(!d.querySelector('#c .tph .inact'), 'truck page of 401: none');
  await redraw('truckView("t402")', 500); ok(!!d.querySelector('#dr .dt2 .inact') && !d.querySelector('#dr .df .inact'), 'the truck window of 402: the mark beside the number in the title, nowhere else');
  await redraw('closeDr(); truckView("t401")', 500); ok(!d.querySelector('#dr .inact'), 'the window of 401: none');
  await redraw('closeDr()');
  ok(ev('trPopH("t402")').includes('class="inact"') && !ev('trPopH("t401")').includes('inact'), 'the pop-up on the Trucks map has it for 402 and not for 401');

  /* ---------------- the other pages ---------------- */
  await redraw('go("today")', 900);
  ok(mark('#c', '[data-a="tvOpen"][data-id="t402"]') && mark('#c', '[data-a="tvOpen"][data-id="t407"]'), 'Today, "Not reporting to Samsara": the rows of the quiet trucks');
  ok(mark('#c', '[data-a="openIssue"][data-id="i402"]') && !mark('#c', '[data-a="openIssue"][data-id="i401"]') && !mark('#c', '[data-a="openIssue"][data-id="i4020"]'), 'Today, Issues: "402 Check engine light" is marked; "401 Brake squeal" and "4020 Flat tire" (another number) are not');
  ok(!!d.querySelector('#c [data-a="alOpen"][data-o="doc"][data-id="dc402"] .inact') || !!d.querySelector('#c [data-a="alOpen"][data-id="dc402"] .inact'), 'Today, Needs attention: the document alert of 402');
  await redraw('go("issues")', 700);
  ok(mark('#c', '.ir[data-id="i402"]') && !mark('#c', '.ir[data-id="i401"]') && !mark('#c', '.ir[data-id="i4020"]'), 'Issues: marked on the title line of 402 only');
  ok(d.querySelector('.ir[data-id="i402"] .t b .inact'), 'inside the bold title, so it stays on the first line');
  await redraw('go("documents")', 700);
  ok(mark('#c', 'tr.rw[data-uk="truck:t402"]') && !mark('#c', 'tr.rw[data-uk="truck:t401"]') && !mark('#c', 'tr.rw[data-uk="trailer:tl402"]'), 'Documents: the row of truck 402, not 401 and not the trailer hooked to it');
  await redraw('go("invoices")', 800);
  ok(mark('#c', 'tr.rw[data-id="v402"]') && !mark('#c', 'tr.rw[data-id="v401"]') && !mark('#c', 'tr.rw[data-id="vtl"]'), 'Invoices: the truck chip of 402, not 401, not a trailer chip');
  ok(!mark('#c', 'tr.rw[data-id="v500"]'), 'a number two trucks share ("Truck 500") is not marked: the chip does not say which one it is');
  await redraw('go("parking")', 700);
  ok(mark('#c', 'td[data-a="pkOpen"][data-id="pk402"]') && !mark('#c', 'td[data-a="pkOpen"][data-id="pk401"]'), 'Parking: the chip of 402 only');
  await redraw('go("drivers")', 700);
  ok(mark('#c', 'tr.rw[data-co="c1"]:has(td[data-id="d402"])') || [...d.querySelectorAll('#c tr.rw')].some(x => /Quiet Quinn/.test(x.textContent) && x.querySelector('.inact')), 'Drivers: beside the truck of Quiet Quinn');
  ok([...d.querySelectorAll('#c tr.rw')].some(x => /Active Andy/.test(x.textContent) && !x.querySelector('.inact')), 'and not beside the truck of Active Andy');
  await redraw('PG.tl=null;sv("tf2_tlv","board");go("trailers")', 700);
  ok(mark('#c', '.card.tc[data-id="tl402"]') && !mark('#c', '.card.tc[data-id="tl401"]'), 'Trailers board: the truck a trailer is hooked to, when that truck is inactive');
  await redraw('PG.tl=null;sv("tf2_tlv","table");go("trailers")', 700);
  ok([...d.querySelectorAll('#c tr.rw')].some(x => /26V402/.test(x.textContent) && x.querySelector('.inact')) && [...d.querySelectorAll('#c tr.rw')].some(x => /26V401/.test(x.textContent) && !x.querySelector('.inact')), 'Trailers table: the same');
  await redraw('go("inspections")', 800);
  ok(mark('#c', '[data-a="inView"][data-id="in402"]') && !mark('#c', '[data-a="inView"][data-id="in401"]'), 'Inspections: the card of unit 402, not 401');
  await redraw('inS().tab="hd"; page()', 600);
  ok([...d.querySelectorAll('#c table tr')].some(x => /26V402/.test(x.textContent) && x.querySelector('.inact')), 'Hook / drop history: beside the truck');
  await redraw('go("today")', 600);
  ok(d.querySelector('#bellp [data-a="alOpen"][data-id="dc402"] .inact') && !d.querySelector('#bellp [data-a="alOpen"][data-id="dc401"] .inact'), 'the bell: the alert of 402, not the one of 401 (' + marks('#bellp') + ', items=' + [...d.querySelectorAll('#bellp .pi')].map(x => x.dataset.id).join() + ', V=' + ev('V') + ')');

  setv('#gq', '402'); await sleep(500);
  ok(!!d.querySelector('#gd .pi[data-k="trucks"][data-id="t402"] .inact') && !d.querySelector('#gd .pi[data-k="issues"] .inact'), 'the search box: the truck 402 in the results is marked (an issue that starts with the number is not a truck)');
  setv('#gq', '401'); await sleep(500);
  ok(!!d.querySelector('#gd .pi[data-k="trucks"][data-id="t401"]') && !d.querySelector('#gd .inact'), 'and 401 is not');
  setv('#gq', ''); await sleep(200);

  /* ---------------- it is only a mark ---------------- */
  await redraw('PG.tr=null;sv("tf2_trv","board");go("trucks")', 700);
  ok(d.querySelectorAll('#c .card.tc').length === 10, 'the number of trucks on the board is the same with the marks');
  const txt = ev('trucksFiltered().length'); ok(txt === 10, 'filters and counts are not touched (' + txt + ')');
  ok(ev('S.stat.map(x=>x.n).join()') === 'Active' && ev('DB.trucks.every(x=>x.status==="s1")'), 'the statuses of the trucks are not touched');

  /* ---------------- the Samsara Overview: a paired gateway keeps a truck active, whatever the last signal ---------------- */
  { const flags = Object.fromEntries((await H.q("SELECT id, data->>'sgw' AS g FROM records WHERE coll='trucks'")).rows.map(x => [x.id, x.g]));
    ok(['t401', 't406', 't408'].every(id => flags[id] === '1') && ['t402', 't403', 't407', 't500'].every(id => flags[id] === '0') && flags.t404 == null && flags.t405 == null && flags.t501 == null, 'the sync keeps it on each truck: 1 with a gateway, 0 without; nothing on trucks that are not linked or are archived (' + JSON.stringify(flags) + ')'); }
  ok(ev('LIVE.ok') === true && ev('JSON.stringify(LIVE.pair)') === JSON.stringify({ t401: 1, t402: 0, t403: 0, t406: 1, t407: 0, t408: 1, t500: 0 }), 'Samsara\'s live answer says the same, fresh every time the page asks (' + ev('JSON.stringify(LIVE.pair)') + ')');
  ok(ev('DB.trucks.every(x=>!x.tsid||pmPair(x)!==-1||x.archived)'), 'so the page always knows for a linked truck');
  ok(/Samsara Overview/.test(tip('#c', card('t402'))) && /20 days/.test(tip('#c', card('t402'))), 'the hover says why: "Not in the Samsara Overview (no gateway) · no signal for 20 days" (' + tip('#c', card('t402')) + ')');
  await redraw('LIVE.pair=Object.assign({},LIVE.pair,{t408:0}); page()', 400);
  ok(mark('#c', card('t408')), 'the gateway is taken off 408 (Samsara says so): it is marked');
  await redraw('LIVE.pair=Object.assign({},LIVE.pair,{t408:1}); page()', 400);
  ok(!mark('#c', card('t408')), 'a gateway is paired again: the mark is gone');
  await redraw('LIVE.pair=Object.assign({},LIVE.pair,{t402:1}); page()', 400);
  ok(!mark('#c', card('t402')) && mark('#c', card('t403')) && ev('DB.trucks.filter(x=>!x.archived&&pmOldTr(x)).map(x=>x.num).sort().join()') === '403,407,500', 'a gateway is paired on 402 (a new truck, or an inactive one that is active again): it is active at once, the rest stay (' + ev('DB.trucks.filter(x=>!x.archived&&pmOldTr(x)).map(x=>x.num).sort().join()') + ')');
  await redraw('LIVE.pair=Object.assign({},LIVE.pair,{t402:0}); page()', 400);
  ev('(()=>{const x=DB.trucks.find(y=>y.id==="t403");x.sgw=undefined;delete LIVE.pair.t403})()'); await redraw('page()', 400);
  ok(!mark('#c', card('t403')), 'when nobody has said (no stored answer, none live) a truck counts as active: it is never marked without proof');
  ev('DB.trucks.find(y=>y.id==="t403").sgw=0'); await redraw('LIVE.pair=Object.assign({},LIVE.pair,{t403:0}); page()', 400);
  ok(mark('#c', card('t403')), 'and marked again once it is said');

  /* ---------------- Samsara's live answer ---------------- */
  await redraw('LIVE.by["t407"]={id:"t407",lat:41,lng:-88,at:"' + ago(5 * 60e3) + '",mi:300000,miAt:"' + ago(5 * 60e3) + '",miSrc:"obd"}; liveTags()', 500);
  ok(!mark('#c', card('t407')) && mark('#c', card('t402')), 'the live answer says 407 is moving: its mark goes away by itself, the others stay (407: ' + mark('#c', card('t407')) + ', 402: ' + mark('#c', card('t402')) + ', V=' + ev('V') + ', live=' + ev('Object.keys(LIVE.by).join()') + ')');
  ok(ev('DB.trucks.filter(x=>!x.archived&&pmOldTr(x)).map(x=>x.num).sort().join()') === '402,403,500', 'and it counts as active everywhere (402, 403, 500 are left: ' + ev('DB.trucks.filter(x=>!x.archived&&pmOldTr(x)).map(x=>x.num).sort().join()') + ')');
  ev('delete LIVE.by["t407"]'); await redraw('page()');
  ok(mark('#c', card('t407')), 'without the answer it is marked again (V=' + ev('V') + ', cards=' + d.querySelectorAll('#c .card.tc').length + ')');
  await redraw('LIVE.by["t402"]={id:"t402",lat:41,lng:-88,at:"' + ago(60e3) + '"}; truckView("t402")', 500);
  ok(!d.querySelector('#dr .inact'), 'a window opened after the live answer is not marked either');
  ev('closeDr(); delete LIVE.by["t402"]'); await redraw('page()');

  /* ---------------- no Samsara, module off, no leftovers ---------------- */
  ev('SAMN=0'); await redraw('page()');
  ok(marks() === 0 && marks('#bellp') === 0, 'with no Samsara account every mark is gone');
  ev('SAMN=1'); await redraw('page()'); ok(marks() > 0, 'and back with one');
  ev('S.mods=Object.assign({},S.mods,{sam:false})'); await redraw('page()');
  ok(marks() === 0, 'with the Samsara module switched off in Settings there are none');
  ev('S.mods=Object.assign({},S.mods,{sam:true})'); await redraw('page()'); ok(marks() > 0, 'and they come back when it is on');
  await redraw('go("trucks")'); const n1 = marks(); await redraw('page()'); await redraw('page()'); ok(marks() === n1, 'drawing the page again does not pile marks up (' + n1 + ' = ' + marks() + ')');
  ok(calls.filter(u => /\/api\/telem\/live/.test(u)).length <= 3, 'the marks ask Samsara for a fresh answer at most once in a while, not on every redraw (' + calls.filter(u => /\/api\/telem\/live/.test(u)).length + ' calls)');
  ok(!jerrs.length, 'no script errors on the page' + (jerrs.length ? ': ' + jerrs[0] : ''));
  await H.finish();
})().catch(async e => { console.error(e); if (H) { H.ok(false, 'the test crashed: ' + e.message); await H.finish(); } else process.exit(1); });
