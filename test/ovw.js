'use strict';
// The Samsara Overview: a truck is "in the Overview" when Samsara lists its vehicle with a gateway paired. The site asks at every sync (hourly, and "Sync now") and with every live answer (the page, about every 40 seconds).
// In the Overview = active, whatever the last signal. Not in it and quiet for 7+ days = "Inactive". Samsara has said nothing (no answer, no account) = active: nobody is moved out of sight without proof.
// A gateway paired on a truck (a new unit, or an inactive one that is back) makes it active at the next check; one taken off makes it inactive once it is quiet. Mock Samsara only: no network, nothing is posted anywhere.
const { JSDOM, VirtualConsole } = require('jsdom');
const realFetch = global.fetch, DAY = 864e5;
const KEY1 = 'samsara_api_OVWONEOVWONE1234567890abcdef', KEY2 = 'samsara_api_OVWTWOOVWTWO1234567890abcdef', KEY3 = 'samsara_api_OVWTHREEOVWTHREE1234567890ab';
const VEH = { [KEY1]: [], [KEY2]: [], [KEY3]: [] }, FAIL = new Set();   // FAIL: the accounts whose statistics Samsara refuses right now (it is down)
const gw = n => ({ serial: 'G-' + n, model: 'VG54NA' });
const veh = (key, id, name, paired) => { const L = VEH[key], i = L.findIndex(x => x.id === id), v = { id, name, ...(paired ? { gateway: gw(name) } : {}) }; if (i < 0) L.push(v); else L[i] = v; };   // add or change a vehicle record
global.fetch = async (u, o = {}) => {
  const url = String(u);
  if (url.startsWith('https://api.samsara.com/')) {
    const tok = String((o.headers || {}).Authorization || '').replace(/^Bearer /, ''), J = (st, body) => ({ ok: st < 400, status: st, json: async () => body }), p = new URL(url);
    if (!VEH[tok]) return J(401, { message: 'Unauthorized' });
    if (p.pathname === '/fleet/vehicles') return J(200, { data: VEH[tok], pagination: { endCursor: '', hasNextPage: false } });
    if (p.pathname === '/fleet/vehicles/stats') return FAIL.has(tok) ? J(500, { message: 'down' }) : J(200, { data: [], pagination: { endCursor: '', hasNextPage: false } });
    return J(404, {});
  }
  return realFetch(u, o);
};
const ago = ms => new Date(Date.now() - ms).toISOString();
let H;
(async () => {
  H = await require('./_h').boot(54368, { OPS_OFF: '1' }); const { ok, sleep } = H, boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner signs in');
  const show = m => [...(m instanceof Map ? m.entries() : Object.entries(m || {}))].map(([k, x]) => k + ':' + x).sort().join(' ');

  /* ---------------- the rule on its own ---------------- */
  { const pairsOf = H.server.TM.h.pairsOf, t = (id, o) => ({ id, company: 'c1', ...o }), v = (sid, g) => ({ sid, name: sid, gw: g || '' }), acc = (id, co) => ({ id, co: co || null });
    const t1 = t('t1', { tsid: 's1' }), t2 = t('t2', { tsid: 's2' }), t3 = t('t3', { tsid: 's3a' }), t4 = t('t4', { tsid: 's4' }), t5 = t('t5'), t6 = t('t6', { company: 'c2', tsid: 's6' }), trucks = [t1, t2, t3, t4, t5, t6];
    const who = { s1: t1, s2: t2, s3a: t3, s3b: t3, s6: t6, x5: t5 }, find = x => who[x.sid] || null;
    const A1 = { a: acc('a1'), vs: [v('s1', 'G1'), v('s2'), v('s3a'), v('s3b', 'G3'), v('s6', 'G6')], find };
    ok(show(pairsOf([A1], [], trucks, true)) === 't1:1 t2:0 t3:1 t4:0 t6:1', 'a gateway paired = 1 (t1); listed without one = 0 (t2); two records of one unit, one with a gateway = 1 (t3); linked but no longer listed = 0 (t4); never linked and not listed = nothing (t5) (' + show(pairsOf([A1], [], trucks, true)) + ')');
    ok(show(pairsOf([A1], [], trucks, false)) === 't1:1 t3:1 t6:1', 'a person who sees only some of the accounts is told what is there (1), never what is missing (no 0)');
    ok(show(pairsOf([A1], [acc('a2')], trucks, true)) === 't1:1 t3:1 t6:1', 'an account that did not answer could hold any truck: only the gateways seen count (no 0 at all)');
    ok(show(pairsOf([A1], [acc('a2', 'c2')], trucks, true)) === 't1:1 t2:0 t3:1 t4:0 t6:1', 'an account of company c2 that did not answer says nothing about the trucks of c1 (they are still told)');
    const A1b0 = { a: acc('a1'), vs: [v('s1', 'G1'), v('s2'), v('s3a'), v('s3b', 'G3'), v('s6')], find };
    { const A1b = A1b0;
      ok(show(pairsOf([A1b], [acc('a2', 'c2')], trucks, true)) === 't1:1 t2:0 t3:1 t4:0', 'but a truck of c2 listed without a gateway (t6) is not told 0 while c2\'s account is down: it may have the gateway there'); }
    { const Ac2 = { a: acc('a3', 'c2'), vs: [v('s6')], find: x => x.sid === 's6' ? t6 : null };
      ok(show(pairsOf([Ac2], [], trucks, true)) === 't6:0', 'an account of company c2 never speaks for the trucks of c1 (t4 is not "gone" because c2\'s account does not list it)'); }
    { const blind = { a: acc('a9'), vs: [v('s1'), v('s2'), v('s3a')], find };
      ok(show(pairsOf([blind], [], trucks, true)) === '', 'an account that lists 3 vehicles and not one gateway tells nothing (Samsara does not send them, or none is installed): nobody is told "not in the Overview" (' + show(pairsOf([blind], [], trucks, true)) + ')');
      const blind2 = { a: acc('a9', 'c2'), vs: [v('s6'), v('y1'), v('y2')], find };
      ok(show(pairsOf([blind2, A1b0], [], trucks, true)) === 't1:1 t2:0 t3:1 t4:0', 'such an account of c2 leaves the trucks of c2 unknown, the others are told as usual (' + show(pairsOf([blind2, A1b0], [], trucks, true)) + ')'); }
    { const A5 = { a: acc('a4'), vs: [v('x5', 'G5')], find }, A5n = { a: acc('a4'), vs: [v('x5')], find };
      ok(show(pairsOf([A5], [], [t5], true)) === 't5:1', 'a new unit (no Samsara link yet) that Samsara lists by its name with a gateway is in the Overview');
      ok(show(pairsOf([A5n], [], [t5], true)) === 't5:0' && show(pairsOf([A5n], [], [t5], false)) === '', 'without a gateway it is not (and a person who sees only some accounts is not told)'); }
  }

  /* ---------------- Samsara and the site: every sync checks the Overview ---------------- */
  const D = (n, o) => ({ id: 't' + n, num: String(n), company: 'c1', status: 's1', ...o }), quiet = ago(20 * DAY);
  r = await boss.call('POST', '/api/sync', { kv: { comps: [{ id: 'c1', n: 'Tranzify Inc' }, { id: 'c2', n: 'Other Co' }], stat: [{ id: 's1', n: 'Active', w: true }] }, upserts: [
    { c: 'trucks', id: 't601', d: D(601, { tsid: 'A601', miles: '310000', seenAt: quiet }) },                               // a gateway paired
    { c: 'trucks', id: 't602', d: D(602, { tsid: 'A602', miles: '280000', seenAt: quiet }) },                               // listed, no gateway
    { c: 'trucks', id: 't603', d: D(603, { tsid: 'A603', miles: '260000', seenAt: quiet }) },                               // not listed any more
    { c: 'trucks', id: 't604', d: D(604, { miles: '120000' }) },                                                            // a new unit on the site, not linked yet: Samsara lists a vehicle with its number
    { c: 'trucks', id: 't605', d: D(605, { tsid: 'A605', seenAt: quiet, archived: true }) },                                // archived: never looked at
    { c: 'trucks', id: 't606', d: D(606, { miles: '90000' }) },                                                             // nothing in Samsara at all
    { c: 'trucks', id: 't611', d: D(611, { company: 'c2', tsid: 'B611', miles: '210000', seenAt: quiet }) },                // company c2: one record in each account
    { c: 'trucks', id: 't612', d: D(612, { company: 'c2', tsid: 'B612', miles: '190000', seenAt: quiet }) },
    { c: 'trucks', id: 't613', d: D(613, { company: 'c2', tsid: 'B613', miles: '170000', seenAt: quiet }) }] });
  ok(r.s === 200, 'trucks saved');
  veh(KEY1, 'A601', '601', true); veh(KEY1, 'A602', '602', false); veh(KEY1, 'A604', '604', true); veh(KEY1, 'A999', '999', true); veh(KEY1, 'B611', '611', false);
  veh(KEY2, 'B611', '611', true); veh(KEY2, 'B612', '612', false);
  r = await boss.call('POST', '/api/telem', { p: 'samsara', n: 'Org One', key: KEY1 }); ok(r.s === 200, 'account one (the whole workspace) is added');
  r = await boss.call('POST', '/api/telem', { p: 'samsara', n: 'Org Two', key: KEY2, co: 'c2' }); ok(r.s === 200, 'account two (company c2) is added');
  const fl = async () => { const f = Object.fromEntries((await H.q("SELECT id, data->>'sgw' AS g FROM records WHERE coll='trucks'")).rows.map(x => [x.id, x.g])); return Object.keys(f).filter(k => f[k] != null).sort().map(k => k + ':' + f[k]).join(' '); };
  const stamp = async () => JSON.stringify((await H.q("SELECT id, updated_at FROM records WHERE coll='trucks' ORDER BY id")).rows);
  const sync = async (c = boss) => { const x = await c.call('POST', '/api/telem/sync-miles', {}); ok(x.s === 200, 'the sync answers'); return x.j || {}; };

  r = await sync();
  ok(r.paired === 3 && r.unpaired === 4 && r.updated === 0 && r.unmatched === 1 && r.errors.length === 0, 'the first sync checks the Overview: 3 trucks with a gateway, 4 without; the readings are not touched; the vehicle 999 that is not on the site is counted (' + JSON.stringify(r) + ')');
  ok((await fl()) === 't601:1 t602:0 t603:0 t604:1 t611:1 t612:0 t613:0', 'and keeps it on each truck: 1 / 0; nothing on the archived truck 605 or on 606 that Samsara does not know (' + await fl() + ')');
  { const s0 = await stamp(); await sleep(40); r = await sync();
    ok(r.paired === 3 && r.unpaired === 4 && (await stamp()) === s0, 'the next sync finds the same: not one truck row is written again'); }

  veh(KEY1, 'A601', '601', false); veh(KEY1, 'A602', '602', true); veh(KEY1, 'A603', '603', true);   // the gateway of 601 is taken off; 602 gets one; 603 is back in Samsara with one
  r = await sync();
  ok(r.paired === 4 && r.unpaired === 3 && (await fl()) === 't601:0 t602:1 t603:1 t604:1 t611:1 t612:0 t613:0', 'a gateway taken off a truck, a gateway paired on another, a unit that is back: the next sync moves each of them (601 out, 602 and 603 in) (' + await fl() + ')');

  FAIL.add(KEY2); veh(KEY1, 'A601', '601', true); veh(KEY2, 'B611', '611', false); veh(KEY2, 'B612', '612', true);   // account two is down while 601 gets its gateway back, 611 loses its and 612 gets one
  r = await sync();
  ok(r.errors.length === 1 && r.errors[0].acc === 'Org Two', 'Samsara does not answer for account two: the sync says so');
  ok((await fl()) === 't601:1 t602:1 t603:1 t604:1 t611:1 t612:0 t613:0' && r.paired === 4 && r.unpaired === 0, 'the trucks of account one are told as usual (601 is in again); the c2 trucks keep what they had: a request that failed never moves a truck out (' + await fl() + ')');
  FAIL.delete(KEY2); r = await sync();
  ok(r.errors.length === 0 && (await fl()) === 't601:1 t602:1 t603:1 t604:1 t611:0 t612:1 t613:0' && r.paired === 5 && r.unpaired === 2, 'account two answers again: 611 (no gateway) and 613 (gone) are out, 612 is in');

  // a person who sees one company only: the sync tells them what is in the Overview, never what is missing
  r = await boss.call('POST', '/api/users', { name: 'Cora', username: 'cora', email: 'cora@example.com', role: 'member', password: 'Purple-Anchor-42', companies: ['c2'] }); ok(r.s === 200, 'a member who sees company c2 is added');
  r = await boss.call('POST', '/api/users', { name: 'Dan', username: 'dan', email: 'dan@example.com', role: 'member', password: 'Silver-Pencil-3380', companies: ['c1', 'c2'] }); ok(r.s === 200, 'a second member (c1 and c2) is added');
  const cora = H.client(), dan = H.client(); ok((await cora.login('cora@example.com', 'Purple-Anchor-42')).s === 200 && (await dan.login('dan@example.com', 'Silver-Pencil-3380')).s === 200, 'both sign in');
  veh(KEY2, 'B611', '611', true); veh(KEY2, 'B612', '612', false);   // 611 gets a gateway, 612 loses its
  r = await sync(cora);
  ok(r.accounts === 1 && r.paired === 1 && r.unpaired === 0 && (await fl()) === 't601:1 t602:1 t603:1 t604:1 t611:1 t612:1 t613:0', 'a sync started by a person who sees c2 only writes the good news (611 is in) and not the bad (612 stays as it was) (' + JSON.stringify(r) + ' ' + await fl() + ')');
  r = await sync(); ok((await fl()) === 't601:1 t602:1 t603:1 t604:1 t611:1 t612:0 t613:0', 'the hourly sync (everybody\'s accounts) tells 612 as well');

  /* ---------------- the live answer ---------------- */
  r = await cora.call('GET', '/api/telem/live'); ok(r.s === 200 && show(r.j.pair) === 't611:1', 'live, for a person who sees c2 only: the trucks in the Overview, nothing about the rest (' + show(r.j.pair) + ')');
  r = await boss.call('GET', '/api/telem/live'); ok(r.s === 200 && show(r.j.pair) === 't601:1 t602:1 t603:1 t604:1 t611:1 t612:0 t613:0' && r.j.errors.length === 0, 'live, for the owner: the same as the sync found; the archived truck and the one Samsara does not know are not in it (' + show(r.j.pair) + ')');
  FAIL.add(KEY2); r = await dan.call('GET', '/api/telem/live'); FAIL.delete(KEY2);
  ok(r.s === 200 && r.j.errors.length === 1 && show(r.j.pair) === '', 'live while account two is down: it says so and tells nothing about the trucks (' + show(r.j.pair) + ')');

  /* ---------------- the page ---------------- */
  const base = 'http://localhost:' + H.port, jar = {};
  const vc = new VirtualConsole(); const jerrs = []; vc.on('jsdomError', e => jerrs.push(e.message.slice(0, 200)));
  const html = await (await realFetch(base + '/')).text();
  const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v; const rs = await realFetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc2 = rs.headers.get('set-cookie'); if (sc2) { const m = /(tf_sid=[^;]*)/.exec(sc2); if (m) jar.v = m[1]; } return rs; };
  const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + '/', pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; win.print = () => {}; win.scrollTo = () => {}; } });
  const w = dom.window, d = w.document, ev = c => w.eval(c); await sleep(800);
  const setv = (sel, v) => { const e = d.querySelector(sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); };
  setv('#lem', 'boss@example.com'); setv('#lpw', 'Correct-Horse-9!'); d.querySelector('[data-a=login]').dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await sleep(1500);
  ok(ev('S.in') === true && ev('SAMN') === 2, 'the page is signed in and knows the workspace has two Samsara accounts');
  const redraw = async (js, ms = 350) => { ev(js); await sleep(ms); };
  const liveNow = async () => { for (let i = 0; i < 30 && ev('LIVE.busy'); i++) await sleep(100); ev('liveLoad(true)'); await sleep(200); for (let i = 0; i < 30 && ev('LIVE.busy'); i++) await sleep(100); };
  const tk = n => 'DB.trucks.find(x=>x.num==="' + n + '")', olds = () => ev('DB.trucks.filter(x=>!x.archived&&pmOldTr(x)).map(x=>x.num).sort().join()');
  ev('LIVE.pair={}');
  ok(ev('DB.trucks.map(x=>x.num+":"+pmPair(x)).sort().join(" ")') === '601:1 602:1 603:1 604:1 605:-1 606:-1 611:1 612:0 613:0', 'the flags the sync keeps reach the page (1 = in the Overview, 0 = not, -1 = nobody has said) (' + ev('DB.trucks.map(x=>x.num+":"+pmPair(x)).sort().join(" ")') + ')');
  ok(ev('DB.trucks.filter(x=>pmQuietTr(x)).map(x=>x.num).sort().join()') === '601,602,603,605,611,612,613', 'seven of the trucks have been quiet for 20 days (604 and 606 have no signal on record)');
  ok(olds() === '612,613', 'inactive = no gateway AND quiet 7+ days: only 612 and 613 — 601, 602, 603 and 611 are quiet as well but are in the Overview, so they are active');
  ev('LIVE.pair={t612:1,t613:1,t601:0}');
  ok(olds() === '601', 'the live answer is the freshest word: 601 lost its gateway (inactive), 612 and 613 have one (active)');
  ev('LIVE.pair={}');
  ok(ev('(()=>{const x=Object.assign({},' + tk('612') + ');delete x.sgw;return pmOldTr(x)})()') === false, 'nobody has said (no flag, nothing live): the truck counts as active');
  ok(ev('(()=>{const x=Object.assign({},' + tk('612') + ',{seenAt:new Date().toISOString()});return pmOldTr(x)})()') === false, 'no gateway but heard from today: active');
  ev('LIVE.by.t613={id:"t613",lat:41,lng:-88,at:new Date().toISOString()}'); ok(olds() === '612', 'no gateway, but the live map has it moving now: active (then only 612 is left)'); ev('delete LIVE.by.t613');
  ev('SAMN=0'); ok(olds() === '', 'no Samsara account in the workspace: nobody is inactive'); ev('SAMN=2');
  ev('window.__m0=S.mods;S.mods=Object.assign({},S.mods,{sam:false})'); ok(olds() === '', 'Samsara module off: nobody is inactive'); ev('if(window.__m0===undefined)delete S.mods;else S.mods=window.__m0');   // put it back as it was: the page saves what differs, and a made-up value would be refused

  // "Sync now" says what it found in the Overview
  await redraw('A.syncM()', 1500);
  ok(/Mileage updated on 0 trucks · 1 not matched · Overview: 5 with a gateway, 2 without/.test(d.querySelector('#ts').textContent), 'the Sync now message tells the Overview too (' + d.querySelector('#ts').textContent + ')');

  // the Trucks board, end to end: the gateway is paired / taken off at Samsara, the sync checks, the page follows
  const card = id => '.card.tc[data-id="' + id + '"]', pill = id => !!d.querySelector('#c ' + card(id) + ' .inact'), pills = () => ['t601', 't602', 't603', 't604', 't611', 't612', 't613'].filter(pill).join();
  await redraw('try{sv("tf2_trv","board")}catch(e){};PG.tr=null;go("trucks")', 900); await liveNow(); await sleep(300);
  ok(pills() === 't612,t613', 'Trucks board: 612 and 613 say Inactive; the four that are quiet for 20 days but in the Overview do not, nor does 604 (' + pills() + ')');
  veh(KEY2, 'B612', '612', true);   // somebody pairs a gateway on 612
  r = await sync(); ok((await fl()) === 't601:1 t602:1 t603:1 t604:1 t611:1 t612:1 t613:0', 'a gateway is paired on 612 at Samsara: the next sync has it');
  await redraw('LIVE.at=0;loadRemote().then(()=>page())', 900); await liveNow(); await sleep(300);
  ok(pills() === 't613', 'the board follows: 612 is active again, 613 is the one left (' + pills() + ')');
  veh(KEY1, 'A601', '601', false);   // and the gateway of 601 is taken off
  r = await sync(); ok((await fl()) === 't601:0 t602:1 t603:1 t604:1 t611:1 t612:1 t613:0', 'the gateway of 601 is taken off: the next sync has it');
  await redraw('LIVE.at=0;loadRemote().then(()=>page())', 900); await liveNow(); await sleep(300);
  ok(pills() === 't601,t613', 'the board follows: 601 (no gateway, quiet 20 days) says Inactive now (' + pills() + ')');
  ok(ev('DB.trucks.length') === 9 && d.querySelectorAll('#c .card.tc').length === 9, 'nothing else changed: all nine trucks are on the board');

  /* ---------------- live with an account that is down ---------------- */
  r = await boss.call('POST', '/api/telem', { p: 'samsara', n: 'Org Three', key: KEY3, co: 'c2' }); ok(r.s === 200, 'a third account (company c2) is added'); FAIL.add(KEY3);
  r = await boss.call('GET', '/api/telem/live');
  ok(r.s === 200 && r.j.errors.length === 1 && show(r.j.pair) === 't601:0 t602:1 t603:1 t604:1 t611:1 t612:1', 'live for the owner while the third account is down: the trucks of c1 are told as usual; the c2 trucks only where a gateway was seen (613 is left out: it may be on that account) (' + show(r.j.pair) + ')');
  FAIL.clear();
  ok(!jerrs.length, 'no script errors on the page' + (jerrs.length ? ': ' + jerrs[0] : ''));
  await H.finish();
})().catch(async e => { console.error('CRASH', e && e.stack || e); try { await H.finish(); } catch { process.exit(1); } });
