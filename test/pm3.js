'use strict';
// PM service, "With Samsara" tab: the trucks that are in the Samsara Overview (a gateway paired) or that Samsara still hears from (a signal within 7 days) are the work list, the table and the tiles;
// the ones that are not in the Overview and have not been heard from for a week are folded under them as "Trucks that aren't active" (one click opens it, a search opens it, the choice is remembered).
const { JSDOM, VirtualConsole } = require('jsdom');
const realFetch = global.fetch, HR = 36e5, DAY = 864e5;
// A Samsara account whose vehicles are listed below (a gateway paired = it is in the Overview), with no statistics: the workspace "has Samsara" and says which trucks are in the Overview. No network.
const KEY = 'samsara_api_PMTHREEPMTHREE1234567890abcd', VEH = [];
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
const ago = ms => new Date(Date.now() - ms).toISOString();
let H;
(async () => {
  H = await require('./_h').boot(54366, { OPS_OFF: '1' }); const { ok, sleep } = H, boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner signs in');
  const D = (n, o) => ({ id: 't' + n, num: String(n), company: 'c1', status: 's1', ...o });
  const P = (n, last) => ({ c: 'plans', id: 'p' + n, d: { id: 'p' + n, truck: 't' + n, pm: true, everyMi: '25000', lastMi: String(last), lastDate: '2026-06-01' } });
  r = await boss.call('POST', '/api/sync', { kv: { comps: [{ id: 'c1', n: 'Tranzify Inc' }, { id: 'c2', n: 'Other Co' }], stat: [{ id: 's1', n: 'Active', w: true }] }, upserts: [
    { c: 'trucks', id: 't301', d: D(301, { tsid: 'A301', miles: '310000', miAt: ago(HR), miSrc: 'obd', seenAt: ago(HR) }) },                    // heard from an hour ago
    { c: 'trucks', id: 't302', d: D(302, { tsid: 'A302', miles: '420000', miAt: ago(3 * DAY), seenAt: ago(3 * DAY) }) },                     // three days: still active
    { c: 'trucks', id: 't303', d: D(303, { tsid: 'A303', miles: '500000', miAt: ago(20 * DAY), seenAt: ago(20 * DAY) }) },                   // 20 days: not active
    { c: 'trucks', id: 't304', d: D(304, { tsid: 'A304', company: 'c2', miles: '250000', miAt: ago(9 * DAY), seenAt: ago(9 * DAY) }) },      // another company, 9 days: not active
    { c: 'trucks', id: 't305', d: D(305, { tsid: 'A305', miles: '100000' }) },                                                               // nothing known about when: never hidden
    { c: 'trucks', id: 't306', d: D(306, { tsid: 'A306', miles: '200000', miAt: ago(30 * DAY), seenAt: ago(30 * DAY) }) },                   // quiet in the data, but Samsara's live answer has it (set below)
    { c: 'trucks', id: 't307', d: D(307, { tsid: 'A307', miles: '300000', seenAt: ago(6 * DAY), miAt: ago(6 * DAY), miSrc: 'obd' }) },       // six days: the week is not over
    { c: 'trucks', id: 't308', d: D(308, { tsid: 'A308', miles: '330000', seenAt: ago(8 * DAY), miAt: ago(HR) }) },                          // eight days; a mileage typed by hand an hour ago is not a sign of Samsara
    { c: 'trucks', id: 't309', d: D(309, { miles: '77000', miAt: ago(40 * DAY) }) },                                                         // no Samsara at all
    P(301, 300000), P(302, 396000), P(303, 450000), P(304, 200000), P(306, 150000), P(309, 60000)] });
  ok(r.s === 200, 'trucks and plans saved');
  // Samsara's Overview: the four trucks that still report have a gateway paired; the four quiet ones have lost it (the gateway was taken off). 309 is not linked to Samsara at all.
  [301, 302, 305, 307].forEach(n => VEH.push({ id: 'A' + n, name: String(n), gateway: { serial: 'G-' + n, model: 'VG54NA' } })); [303, 304, 306, 308].forEach(n => VEH.push({ id: 'A' + n, name: String(n) }));
  r = await boss.call('POST', '/api/telem', { p: 'samsara', n: 'Org One', key: KEY }); ok(r.s === 200, 'the workspace has a Samsara account');
  r = await boss.call('POST', '/api/telem/sync-miles', {}); ok(r.s === 200 && r.j.paired === 4 && r.j.unpaired === 4, 'the sync checks the Overview: 4 trucks with a gateway, 4 without (' + JSON.stringify(r.j) + ')');
  { const flags = Object.fromEntries((await H.q("SELECT id, data->>'sgw' AS g FROM records WHERE coll='trucks'")).rows.map(x => [x.id, x.g]));
    ok(['t301', 't302', 't305', 't307'].every(id => flags[id] === '1') && ['t303', 't304', 't306', 't308'].every(id => flags[id] === '0') && flags.t309 == null, 'and keeps it on each truck: 1 / 0, nothing on the manual truck (' + JSON.stringify(flags) + ')'); }

  const base = 'http://localhost:' + H.port, jar = {};
  const vc = new VirtualConsole(); const jerrs = []; vc.on('jsdomError', e => jerrs.push(e.message.slice(0, 200)));
  const html = await (await realFetch(base + '/')).text();
  const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v; const rs = await realFetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc2 = rs.headers.get('set-cookie'); if (sc2) { const m = /(tf_sid=[^;]*)/.exec(sc2); if (m) jar.v = m[1]; } return rs; };
  const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + '/', pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; win.print = () => {}; win.scrollTo = () => {}; } });
  const w = dom.window, d = w.document, ev = c => w.eval(c); await sleep(800);
  const setv = (sel, v) => { const e = d.querySelector(sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); };
  setv('#lem', 'boss@example.com'); setv('#lpw', 'Correct-Horse-9!'); d.querySelector('[data-a=login]').dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await sleep(1500);
  ok(ev('S.in') === true, 'the page is signed in');
  ok(ev('SAMN') === 1, 'the page knows the workspace has Samsara (' + ev('SAMN') + ')');
  const norm = e => e.textContent.replace(/\s+/g, ' ').trim();
  const redraw = async (js, ms = 300) => { ev(js); await sleep(ms); };
  const main = () => [...d.querySelectorAll('#c .pg > .pmtw tr.rw:not(.pmrold) .pmu')].map(x => x.textContent.trim());
  const olds = () => [...d.querySelectorAll('#c .pg > .pmtw tr.pmrold .pmu')].map(x => x.textContent.trim());
  const trs = () => [...d.querySelectorAll('#c .pg > .pmtw tr')];                                    // every row of the one table, in order
  const before = () => { const a = trs(), i = a.findIndex(x => x.classList.contains('pmold')); return i < 0 ? a : a.slice(0, i); };
  const after = () => { const a = trs(), i = a.findIndex(x => x.classList.contains('pmold')); return i < 0 ? [] : a.slice(i + 1); };
  const tiles = () => [...d.querySelectorAll('#c .stt > div > b')].map(x => x.textContent.trim()).join('/');
  const hd = () => d.querySelector('#c .pg > .pmtw tr.pmold');
  const badge = i => norm(d.querySelectorAll('#c .tabs .tb[data-a=pmTab]')[i]);
  await redraw('try{PG.pm=null}catch(e){}; sv("tf2_pmtab","auto"); sv("tf2_pmold",""); sv("tf2_pmcol",""); go("pm")', 900);
  await redraw('PG.pm.tab="auto"; PG.pm.q=""; PG.pm.f=""; page()');

  /* ---------------- the work list: what Samsara still hears from ---------------- */
  ok(main().join(',') === '301,302,305,307', 'the table holds the trucks Samsara has heard from within a week (an hour, three days, six days, nothing known): ' + main());
  ok(tiles() === '4/1/1/0/2', 'the tiles count those trucks only — 4 trucks, 1 ok, 1 due soon, 0 overdue, 2 with no data (' + tiles() + ')');
  ok(/With Samsara 4$/.test(badge(1)) && /Without Samsara 1$/.test(badge(0)), 'the tab says 4 for Samsara trucks and keeps 1 for the manual ones (' + badge(0) + ' | ' + badge(1) + ')');
  ok(!before().some(x => x.classList.contains('pmco') && /Other Co/.test(norm(x))), 'a company whose trucks are all quiet has no row among the active ones');

  /* ---------------- the fold ---------------- */
  ok(!!hd() && /Trucks that aren’t active/.test(norm(hd())) && /· 4(?!\d)/.test(norm(hd())), 'at the bottom of the table: "Trucks that aren’t active · 4" (' + (hd() && norm(hd())) + ')');
  ok(hd().getAttribute('aria-expanded') === 'false' && after().length === 0, 'it is folded: no rows of those trucks are drawn');
  ok(/7\+ days/.test(norm(hd().querySelector('.pmoldn'))), 'and says why: no signal for 7+ days');
  ok(!!hd().querySelector('svg'), 'with its arrow');
  await redraw('document.querySelector("#c .pg > .pmtw tr.pmold").click()');
  ok(hd().getAttribute('aria-expanded') === 'true' && olds().join(',') === '303,306,308,304', 'one click opens it: the quiet trucks, company by company (' + olds() + ')');
  ok(after().filter(x => x.classList.contains('pmco')).map(norm).join('|').match(/Tranzify Inc · 3.*Other Co · 1/) !== null, 'with the company rows (Tranzify Inc · 3, Other Co · 1)');
  ok(tiles() === '4/1/1/0/2' && main().join(',') === '301,302,305,307', 'opening it changes neither the table nor the tiles');
  ok(ev('ld("tf2_pmold","")') === '1', 'the choice is remembered in this browser');
  const overRow = [...d.querySelectorAll('#c tr.pmrold')].find(x => x.querySelector('.pmu').textContent === '303');
  ok(!!overRow && /Overdue/.test(norm(overRow)) && /500,000/.test(norm(overRow)), 'a quiet truck still shows its own mileage and PM status in there (' + (overRow && norm(overRow).slice(0, 80)) + ')');
  await redraw('page()'); ok(hd().getAttribute('aria-expanded') === 'true' && olds().length === 4, 'a redraw keeps it open');
  await redraw('document.querySelector("#c .pg > .pmtw tr.pmold").click()');
  ok(hd().getAttribute('aria-expanded') === 'false' && olds().length === 0 && ev('ld("tf2_pmold","")') === '', 'and one click folds it again');

  /* ---------------- search and the status buttons ---------------- */
  await redraw('PG.pm.q="303"; page()');
  ok(main().length === 0 && /No active trucks right now/.test(norm(d.querySelector('#c .pg'))), 'a search that only matches a quiet truck: the page says there are no active ones, see below');
  ok(hd() && hd().getAttribute('aria-expanded') === 'true' && olds().join(',') === '303', 'and the fold opens by itself with that truck (' + olds() + ')');
  await redraw('PG.pm.q="301"; page()');
  ok(main().join(',') === '301' && !hd(), 'a search for an active truck shows it and no fold');
  await redraw('PG.pm.q=""; PG.pm.f="over"; page()');
  ok(main().length === 0 && !!hd() && /· 3(?!\d)/.test(norm(hd())) && hd().getAttribute('aria-expanded') === 'false', 'the Overdue button: none of the active trucks, and the fold counts the quiet ones that are overdue (' + (hd() && norm(hd())) + ')');
  await redraw('PG.pm.f=""; page()');

  /* ---------------- the phone view ---------------- */
  const cardsMain = () => [...d.querySelectorAll('#c .pg > .pmcards .card b')].map(x => x.textContent.trim());
  ok(cardsMain().sort().join(',') === '301,302,305,307', 'phone cards: the active trucks (' + cardsMain() + ')');
  const ph = d.querySelector('#c .pg > .pmoldp .pmoldh');
  ok(!!ph && /Trucks that aren’t active/.test(norm(ph)) && /· 4$/.test(norm(ph)) && ph.getAttribute('aria-expanded') === 'false' && !d.querySelector('#c .pmoldp .pmcards'), 'phone: the same fold under the cards, folded');
  await redraw('document.querySelector("#c .pmoldp .pmoldh").click()');
  ok([...d.querySelectorAll('#c .pmoldp .pmcards .card b')].map(x => x.textContent.trim()).sort().join(',') === '303,304,306,308', 'phone: open — cards of the quiet trucks');
  await redraw('document.querySelector("#c .pmoldp .pmoldh").click()');

  /* ---------------- Samsara's live answer moves a truck over ---------------- */
  await redraw('LIVE.by["t306"]={id:"t306",lat:41,lng:-88,at:"' + ago(5 * 60e3) + '",mi:200000,miAt:"' + ago(5 * 60e3) + '",miSrc:"obd"}; liveTags()', 500);
  ok(main().join(',') === '301,302,305,306,307' && tiles() === '5/1/1/1/2', 'the live answer shows truck 306 is moving: it leaves the fold by itself and counts in the table and tiles (' + main() + ' / ' + tiles() + ')');
  ok(/· 3(?!\d)/.test(norm(hd())) && /With Samsara 5$/.test(badge(1)), 'the fold is down to 3 and the tab says 5 (' + norm(hd()).slice(0, 40) + ' | ' + badge(1) + ')');
  ev('delete LIVE.by["t306"]'); await redraw('page()');
  ok(main().join(',') === '301,302,305,307', 'without it, 306 is quiet again');

  /* ---------------- the Samsara Overview moves a truck over too ---------------- */
  await redraw('LIVE.pair={t303:1}; page()', 500);
  ok(main().join(',') === '301,302,303,305,307' && /· 3(?!\d)/.test(norm(hd())) && /With Samsara 5$/.test(badge(1)), 'a gateway is paired on 303 (Samsara lists it in the Overview): it comes out of the fold although it has been quiet for 20 days (' + main() + ' | ' + norm(hd()).slice(0, 40) + ' | ' + badge(1) + ')');
  ok(tiles() === '5/1/1/1/2', 'and it counts in the tiles (' + tiles() + ')');
  await redraw('LIVE.pair={t301:0,t302:0,t305:0,t307:0}; page()', 500);
  ok(main().join(',') === '301,302,305,307' && /· 4(?!\d)/.test(norm(hd())), 'no gateway on trucks heard from within the week (301, 302, 305, 307): they stay in the list — the week is the time to move a gateway (' + main() + ')');
  ev('LIVE.pair={}'); await redraw('page()');
  ok(main().join(',') === '301,302,305,307' && /· 4(?!\d)/.test(norm(hd())), 'without a live answer the flags kept by the last sync speak again: the same list');

  /* ---------------- no Samsara account, or the module off: nothing is "not active" ---------------- */
  ev('SAMN=0'); await redraw('page()');
  ok(main().slice().sort().join(',') === '301,302,303,304,305,306,307,308' && !d.querySelector('#c tr.pmold') && tiles() === '8/1/1/3/3', 'a workspace with no Samsara account has no fold: every truck stays on the list (' + main() + ' / ' + tiles() + ')');
  ev('SAMN=1; S.mods=Object.assign({},S.mods,{sam:false})'); await redraw('page()');
  ok(main().length === 8 && !d.querySelector('#c tr.pmold'), 'and neither has one with the Samsara module switched off in Settings (' + main().length + ')');
  ev('S.mods=Object.assign({},S.mods,{sam:true})'); await redraw('page()');
  ok(main().join(',') === '301,302,305,307' && !!hd(), 'with the module back on the fold is back too');

  /* ---------------- Collapse all / Expand all, the manual tab, exports ---------------- */
  await redraw('document.querySelector("#c .pg > .pmtw tr.pmold").click()');
  await redraw('A.pmFoldAll({dataset:{v:"1"}})');
  ok(ev('ld("tf2_pmcol","")').split(',').sort().join(',') === 'c1,o:c1,o:c2', 'Collapse all folds the companies of both lists (' + ev('ld("tf2_pmcol","")') + ')');
  ok(main().length === 0 && olds().length === 0, 'and their rows are hidden');
  await redraw('A.pmFoldAll({dataset:{v:"0"}})'); ok(ev('ld("tf2_pmcol","")') === '' && main().length === 4 && olds().length === 4, 'Expand all brings them back');
  await redraw('document.querySelector("#c .pg > .pmtw tr.pmold").click()');
  await redraw('PG.pm.tab="manual"; page()');
  ok([...d.querySelectorAll('#c tr.rw .pmu')].map(x => x.textContent.trim()).join(',') === '309' && !d.querySelector('#c tr.pmold') && !d.querySelector('#c .pmoldp'), 'the manual tab is as before: truck 309, no fold');
  const all = JSON.parse(ev('JSON.stringify(pmScoped().flatMap(g=>g.rows.map(r=>[r.tr.num,r.auto])))'));
  ok(['301', '302', '303', '304', '305', '306', '307', '308', '309'].every(n => all.some(x => x[0] === n)), 'CSV / PDF still list every truck, quiet or not');
  ok(!jerrs.length, 'no script errors on the page' + (jerrs.length ? ': ' + jerrs[0] : ''));
  await H.finish();
})().catch(async e => { console.error(e); if (H) { H.ok(false, 'the test crashed: ' + e.message); await H.finish(); } else process.exit(1); });
