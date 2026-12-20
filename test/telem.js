'use strict';
// Samsara integration with a fake Samsara API (no network): keys sealed on the server, GET-only, vehicles, mileage, find, safety events, UI.
const path = require('path'), fs = require('fs'), os = require('os');
const EP = require('embedded-postgres').default; const { JSDOM, VirtualConsole } = require('jsdom');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfpgT-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const GOOD = 'samsara_api_GOODTOKEN1234567890abcd', SCOPELESS = 'samsara_api_NOSCOPE1234567890abcdef';
const CALLS = []; let ODO = 160934400, T_V7 = '';   // 100,000 mi in meters
let DUP = false, SEV = 0, VIDFAIL = false; const realFetch = global.fetch;
global.fetch = async (u, o = {}) => {
  const url = String(u);
  if (url.startsWith('https://api.samsara.com/') || url.startsWith('https://api.eu.samsara.com/')) {
    const auth = (o.headers || {}).Authorization || ''; CALLS.push({ url, method: o.method || 'GET', auth });
    const J = (st, body) => ({ ok: st < 400, status: st, json: async () => body });
    if (auth !== 'Bearer ' + GOOD && auth !== 'Bearer ' + SCOPELESS) return J(401, { message: 'Unauthorized' });
    const p = new URL(url);
    if (p.pathname === '/fleet/vehicles') {
      if (!p.searchParams.get('after')) return J(200, { data: [{ id: '281474', name: '1965', vin: '3akjhhdr2nsna6660', make: 'Freightliner', model: 'Cascadia', year: '2022', licensePlate: 'P1345928', gateway: { serial: 'G1AA-BBB-CCC', model: 'VG54NA' }, tags: [{ id: '1', name: 'ESL' }] }, { id: '281475', name: '777', vin: '1XKYD49X0LJ999999', make: 'Kenworth', model: 'T680', year: '2020', licensePlate: 'K777', gateway: null, tags: [{ id: '2', name: 'OTHER MC' }] }], pagination: { endCursor: 'c2', hasNextPage: true } });
      return J(200, { data: [{ id: '281476', name: '4382', vin: '4V4NC9EH7MN283746', make: 'Volvo', model: 'VNL', year: '2021', gateway: { serial: 'G2AA-BBB-CCC', model: 'VG55NA' }, tags: [{ id: '1', name: 'ESL' }] }, { id: '281474', name: '1965', vin: '3akjhhdr2nsna6660' }, ...(DUP ? [{ id: '281479', name: '1965' }] : [])], pagination: { endCursor: '', hasNextPage: false } });
    }
    if (p.pathname === '/fleet/vehicles/stats') { if (auth === 'Bearer ' + SCOPELESS) return J(403, { message: 'forbidden' });
      return J(200, { data: [...(DUP ? [{ id: '281479', name: '1965', obdOdometerMeters: { time: '2026-08-14T20:39:00Z', value: 1609.344 * 100 }, gps: { latitude: 31.2, longitude: -89.1, time: '2026-08-14T20:39:00Z' } }] : []), { id: '281474', name: '1965', obdOdometerMeters: { time: new Date(Date.now() - 3 * 36e5).toISOString(), value: ODO }, gps: { latitude: 41.52, longitude: -88.08, time: new Date(Date.now() - 3 * 36e5).toISOString(), speedMilesPerHour: 61.6, reverseGeo: { formattedLocation: 'Joliet, IL' } } }, { id: '281476', name: '4382', gpsOdometerMeters: { time: new Date(Date.now() - 3 * 36e5).toISOString(), value: 321868800 } }], pagination: { endCursor: '', hasNextPage: false } }); }
    if (p.pathname === '/fleet/safety-events' && Date.parse(p.searchParams.get('startTime') || '') > Date.now() - 10 * 864e5) { SEV++;   // the last days: two recent events
      return J(200, { data: [{ id: 'ev2', time: new Date(Date.now() - 864e5).toISOString(), vehicle: { id: '281474', name: '1965' }, driver: { id: 'd1', name: 'Ali Karimov' }, behaviorLabels: [{ name: 'Mobile Usage' }] },
        { id: 'ev3', time: new Date(Date.now() - 2 * 864e5).toISOString(), vehicle: { id: '281474', name: '1965' }, driver: { id: 'd2', name: 'Bo Lee' }, behaviorLabels: [{ name: 'Following Distance' }] }], pagination: { endCursor: '', hasNextPage: false } }); }
    if (p.pathname === '/fleet/safety-events') { const vid = p.searchParams.get('vehicleIds'); if (VIDFAIL && vid) return J(400, { message: 'vehicleIds is not accepted' });
      if (vid && vid !== '281474') return J(200, { data: [], pagination: { endCursor: '', hasNextPage: false } });   // a vehicle filter: only that vehicle's events
      return J(200, { data: [{ id: 'ev1', time: '2026-11-24T14:03:00.000Z', vehicle: { id: '281474', name: '1965' }, driver: { id: 'd1', name: 'Ali Karimov' }, behaviorLabels: [{ label: 'harshBrake', name: 'Harsh Brake', source: 'automated' }], location: { latitude: 41.5, longitude: -88.1 }, maxAccelerationGForce: 0.52, downloadForwardVideoUrl: 'https://cdn.samsara.com/v.mp4' }], pagination: { endCursor: '', hasNextPage: false } }) }
    return J(404, {});
  }
  return realFetch(u, o);
};
(async () => {
  try { fs.chmodSync(dir, 0o777); if (process.getuid() === 0) require('child_process').execSync('chown -R postgres ' + dir); } catch {}
  const pg = new EP({ databaseDir: dir, user: 'tf', password: 'tf', port: 54334, persistent: false });
  await pg.initialise(); await pg.start(); await pg.createDatabase('tf');
  Object.assign(process.env, { DATABASE_URL: 'postgres://tf:tf@localhost:54334/tf', APP_SECRET: 'q'.repeat(40), ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'Correct-Horse-9!', RATE_LOGIN_MAX: '1000', DATA_DIR: path.join(os.tmpdir(), 'tffT-' + process.pid) });
  const { app, bootstrap } = require('../server.js'); await bootstrap();
  const srv = app.listen(0); const base = 'http://localhost:' + srv.address().port;
  const errs = []; let n = 0; const ok = (c, m) => { n++; if (!c) { errs.push(m); console.log('  FAIL', m); } };
  async function openPage(p = '/') {
    const jar = {}; const vc = new VirtualConsole(); vc.on('jsdomError', e => errs.push('JSDOM ' + e.message.slice(0, 200)));
    const html = await (await realFetch(base + p)).text();
    const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v; const r = await realFetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc = r.headers.get('set-cookie'); if (sc) { const m = /(tf_sid=[^;]*)/.exec(sc); jar.v = m && m[1].endsWith('=') ? '' : m && m[1]; } return r; };
    const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + p, pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; win.print = () => {}; win.scrollTo = () => {}; } });
    const w = dom.window; await sleep(800);
    return { w, d: w.document, ev: c => w.eval(c), click: s => { const e = typeof s === 'string' ? w.document.querySelector(s) : s; if (!e) throw new Error('no el ' + s); e.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); } };
  }
  const setv = (P, sel, v) => { const e = P.d.querySelector(sel); e.value = v; e.dispatchEvent(new P.w.Event('input', { bubbles: true })); };
  const J = async (P, m, u, b) => { const r = await P.w.fetch(u, { method: m, headers: { 'X-Requested-With': 'tf', 'Content-Type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };

  const A = await openPage(); setv(A, '#lem', 'boss@example.com'); setv(A, '#lpw', 'Correct-Horse-9!'); A.click('[data-a=login]'); await sleep(1100);
  ok(A.ev('S.in') === true, 'logged in');
  const c0 = A.ev('S.comps[0].id'), c1 = A.ev('S.comps[1].id');
  A.ev(`DB.trucks.push({id:"t1",num:"1965",company:"${c0}",status:S.stat[0].id,vin:"3AKJHHDR2NSNA6660",year:2022,make:"Freightliner",model:"Cascadia",miles:"529"},{id:"t2",num:"4382",company:"${c0}",status:S.stat[0].id,vin:"",year:2021,make:"Volvo",model:"VNL"});refresh()`); await sleep(1400);

  // ---- adding an account: checked against Samsara, sealed, never shown again ----
  let r = await J(A, 'POST', '/api/telem', { p: 'samsara', n: 'ESL Samsara', key: 'samsara_api_WRONGTOKEN123456789012', co: c0 }); ok(r.s === 400 && r.j.error === 'key', 'a wrong token is refused (key)');
  r = await J(A, 'POST', '/api/telem', { p: 'samsara', n: 'X', key: 'short' }); ok(r.s === 400 && r.j.error === 'bad', 'a short token is refused');
  r = await J(A, 'POST', '/api/telem', { p: 'motive', n: 'M', key: GOOD }); ok(r.s === 400 && r.j.error === 'soon', 'Motive says coming soon');
  r = await J(A, 'POST', '/api/telem', { p: 'samsara', n: 'ESL Samsara', key: GOOD, co: c0 });
  ok(r.s === 200 && r.j.account.cnt === 3 && r.j.account.last4 === 'abcd' && !('key' in r.j.account), 'a good token is checked (3 vehicles over 2 pages) and saved');
  const accId = r.j.account.id;
  const st = await (await A.w.fetch('/api/state')).text(); ok(!st.includes(GOOD) && !st.includes('GOODTOKEN'), 'the token is not in /api/state');
  const { q } = require('../lib/db'); const raw = JSON.stringify((await q("SELECT value FROM kv WHERE key='telem'")).rows[0].value); ok(!raw.includes(GOOD) && /"key":"[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+"/.test(raw), 'the token is stored sealed, not in plain text');
  r = await J(A, 'GET', '/api/telem'); ok(r.s === 200 && r.j.accounts.length === 1 && !JSON.stringify(r.j).includes('GOODTOKEN'), 'account list never carries the token');
  r = await J(A, 'POST', '/api/sync', { kv: { telem: [] } }); ok(r.s === 400 || r.s === 403, 'the site cannot overwrite the stored keys through sync');
  ok(CALLS.every(c => c.method === 'GET'), 'only GET requests go to Samsara (read-only)');

  // ---- vehicles / find / mileage ----
  r = await J(A, 'GET', '/api/telem/vehicles');
  ok(r.s === 200 && r.j.vehicles.length === 3 && r.j.vehicles.find(v => v.name === '1965').truck === 't1' && r.j.vehicles.find(v => v.name === '4382').truck === 't2' && !r.j.vehicles.find(v => v.name === '777').truck, 'vehicles are matched to trucks by VIN or unit number');
  ok(r.j.vehicles.find(v => v.name === '1965').mi === 100000, 'odometer meters become miles');
  r = await J(A, 'GET', '/api/telem/find?q=777'); ok(r.s === 200 && r.j.matches[0].vin === '1XKYD49X0LJ999999' && r.j.matches[0].make === 'Kenworth', 'find by unit number');
  r = await J(A, 'GET', '/api/telem/find?q=LJ999999'); ok(r.s === 200 && r.j.matches[0].name === '777', 'find by the end of the VIN');
  DUP = true; r = await J(A, 'POST', '/api/telem/sync-miles', {}); DUP = false; ok(r.s === 200 && r.j.updated === 2 && r.j.unmatched === 1, 'sync mileage updates the matched trucks (' + JSON.stringify(r.j) + ')');
  let s2 = await J(A, 'GET', '/api/state'); let t1 = s2.j.DB.trucks.find(x => x.id === 't1'), t2 = s2.j.DB.trucks.find(x => x.id === 't2');
  ok(t1.miles === '100000' && t1.loc === 'Joliet, IL' && t1.tsid === '281474' && t1.mh[0].src === 'samsara' && t1.mh.some(m => m.mi === 529), 'truck gets miles, location, Samsara id and a history entry (old value kept) — an old duplicate Samsara record of the same unit is ignored');
  ok(t2.miles === '200000', 'GPS odometer is used when there is no OBD one');
  ODO += 16093.44 * 10; r = await J(A, 'POST', '/api/telem/sync-miles', {});
  s2 = await J(A, 'GET', '/api/state'); t1 = s2.j.DB.trucks.find(x => x.id === 't1');
  ok(t1.miles === '100100' && t1.mh.filter(m => m.src === 'samsara').length === 1, 'the same day keeps one Samsara reading (replaced, not piled up)');
  ok(t1.gps && t1.gps.lat === 41.52 && t1.gps.lng === -88.08 && t1.gps.sp === 62, 'the hourly sync keeps the position with its speed');
  // ---- live positions (truck cards and Trucks → Map): one Samsara pull for everybody ----
  { const nS = () => CALLS.filter(c => c.url.includes('/fleet/vehicles/stats')).length, n0 = nS();
    r = await J(A, 'GET', '/api/telem/live');
    ok(r.s === 200 && r.j.accounts === 1 && r.j.trucks.length === 1 && r.j.trucks[0].id === 't1' && r.j.trucks[0].lat === 41.52 && r.j.trucks[0].lng === -88.08 && r.j.trucks[0].sp === 62 && r.j.trucks[0].loc === 'Joliet, IL' && !!r.j.trucks[0].at && !r.j.errors.length, 'live positions: the matched truck with place, speed and time');
    ok(nS() === n0 + 1, 'live positions: one Samsara request for the whole account');
    r = await J(A, 'GET', '/api/telem/live'); ok(r.s === 200 && r.j.trucks.length === 1 && nS() === n0 + 1, 'live positions: the next call within 30 s is shared (Samsara not asked again)'); }

  // ---- safety events ----
  r = await J(A, 'GET', '/api/telem/violations?from=2026-11-24T00:00:00Z&to=2026-11-25T00:00:00Z');
  ok(r.s === 200 && r.j.events.length === 1 && r.j.events[0].num === '1965' && r.j.events[0].labels[0] === 'Harsh Brake' && r.j.events[0].driver === 'Ali Karimov', 'safety events come with truck, driver and label');
  r = await J(A, 'GET', '/api/telem/violations?from=2026-01-01T00:00:00Z&to=2026-11-25T00:00:00Z'); ok(r.s === 400, 'more than 31 days is refused');
  { const co1965 = A.ev('(DB.trucks.find(t=>t.num=="1965")||{}).company'), other = A.ev('(S.comps.find(c=>c.id!="'+'"+(DB.trucks.find(t=>t.num=="1965")||{}).company)||{}).id');
    r = await J(A, 'GET', '/api/telem/violations?from=2026-11-24T00:00:00Z&to=2026-11-25T00:00:00Z&co=' + co1965); ok(r.s === 200 && r.j.events.length === 1, 'violations for the company of that truck: shown');
    r = await J(A, 'GET', '/api/telem/violations?from=2026-11-24T00:00:00Z&to=2026-11-25T00:00:00Z&co=' + other); ok(r.s === 200 && r.j.events.length === 0, 'another company picked at the top: not shown'); }
  // ---- one unit / one driver (the search on the Violation Report), an older period: asked from Samsara ----
  { const O = '/api/telem/violations?from=2026-11-24T00:00:00Z&to=2026-11-25T00:00:00Z', vids = () => CALLS.filter(c => c.url.includes('/fleet/safety-events') && /[?&]vehicleIds=/.test(c.url));
    let n0 = vids().length; r = await J(A, 'GET', O + '&unit=t1&fresh=1');
    ok(r.s === 200 && r.j.events.length === 1 && r.j.events[0].num === '1965' && r.j.events[0].labels[0] === 'Harsh Brake', 'one unit, an older period: its events');
    ok(vids().length === n0 + 1 && /vehicleIds=281474/.test(vids().pop().url), 'one unit with a known Samsara id: Samsara is asked for that vehicle only');
    r = await J(A, 'GET', O + '&unit=t2&fresh=1'); ok(r.s === 200 && r.j.events.length === 0, 'another unit, the same period: its own answer, not the first unit’s');
    VIDFAIL = true; n0 = CALLS.length; r = await J(A, 'GET', O + '&unit=t1&fresh=1'); VIDFAIL = false;
    ok(r.s === 200 && r.j.events.length === 1 && !(r.j.errors || []).length && CALLS.slice(n0).filter(c => c.url.includes('/fleet/safety-events')).length === 2, 'if Samsara refuses the vehicle filter, the unit is found in the full list');
    r = await J(A, 'GET', O + '&unit=t1'); ok(r.s === 200 && r.j.events.length === 1 && !!r.j.cached, 'the same unit again within the hour: answered from memory');
    r = await J(A, 'GET', O + '&drv=' + encodeURIComponent('ali KARIMOV') + '&fresh=1'); ok(r.s === 200 && r.j.events.length === 1 && r.j.events[0].driver === 'Ali Karimov', 'one driver, an older period');
    r = await J(A, 'GET', O + '&drv=nobody&fresh=1'); ok(r.s === 200 && r.j.events.length === 0, 'a driver without events: an empty list');
    r = await J(A, 'GET', O + '&unit=' + encodeURIComponent('t1; x')); ok(r.s === 400, 'a bad unit id is refused');
    r = await J(A, 'GET', O + '&unit=nope'); ok(r.s === 200 && r.j.events.length === 0, 'an unknown unit: nothing (no hint that it exists)'); }

  // ---- the last 8 days come from the hourly store: one Samsara pull shared by everyone, the report opens at once ----
  { const from = new Date(Date.now() - 7 * 864e5).toISOString(), to = new Date().toISOString(), V7 = `/api/telem/violations?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    let n0 = SEV; r = await J(A, 'GET', V7 + '&fresh=1');   // fresh: the hourly tick may already have filled the store
    ok(r.s === 200 && r.j.events.length === 2 && r.j.events[0].id === 'ev2' && r.j.events[0].num === '1965' && !!r.j.cached && !('aid' in r.j.events[0]) && !('ec' in r.j.events[0]), 'last 7 days: answered from the store (newest first, with the truck)');
    ok(SEV === n0 + 1, 'the store asked Samsara once');
    n0 = SEV; r = await J(A, 'GET', V7); ok(r.s === 200 && r.j.events.length === 2 && SEV === n0, 'opening the report again: from the store, Samsara not asked');
    const at1 = r.j.cached; n0 = SEV; r = await J(A, 'GET', V7.replace(/from=[^&]*/, 'from=' + encodeURIComponent(new Date(Date.now() - 3 * 864e5).toISOString())));
    ok(r.s === 200 && r.j.events.length === 2 && r.j.cached === at1 && SEV === n0, 'another period inside the 8 days: same store, Samsara not asked again');
    r = await J(A, 'GET', V7.replace(/from=[^&]*/, 'from=' + encodeURIComponent(new Date(Date.now() - 1.5 * 864e5).toISOString())));
    ok(r.s === 200 && r.j.events.length === 1 && r.j.events[0].id === 'ev2', 'the period is cut from the store');
    r = await J(A, 'GET', V7 + '&co=' + c1); ok(r.s === 200 && r.j.events.length === 0, 'store: another company picked at the top — nothing');
    await sleep(5); n0 = SEV; r = await J(A, 'GET', V7 + '&fresh=1'); ok(r.s === 200 && SEV === n0 + 1 && r.j.cached > at1, 'Refresh pulls Samsara again');
    r = await J(A, 'GET', '/api/telem/violations-top'); ok(r.s === 200 && r.j.total === 2 && r.j.trucks[0].num === '1965' && r.j.trucks[0].n === 2 && r.j.trucks[0].id === 't1' && r.j.drivers.length === 2, 'Today: top trucks and drivers of the last 7 days');
    r = await J(A, 'GET', '/api/telem/violations-top?co=' + c1); ok(r.s === 200 && !r.j.total && !(r.j.trucks || []).length, 'Today top: another company — nothing');
    A.ev('TDV.at=0;TDV.d=null;go("today")'); await sleep(700);
    ok(/Most safety events/.test(A.d.querySelector('#c').textContent) && !!A.d.querySelector('#c .tdc [data-a=tvOpen][data-id=t1]') && /Ali Karimov/.test(A.d.querySelector('#c').textContent), 'Today shows the trucks and drivers with the most safety events');
    // one unit / one driver, from the store
    r = await J(A, 'GET', V7 + '&unit=t1'); ok(r.s === 200 && r.j.events.length === 2 && r.j.events.every(e => e.num === '1965'), 'last 7 days, one unit: its events from the store');
    r = await J(A, 'GET', V7 + '&unit=t2'); ok(r.s === 200 && r.j.events.length === 0, 'last 7 days, a unit without events: an empty list');
    r = await J(A, 'GET', V7 + '&drv=' + encodeURIComponent('  bo   LEE ')); ok(r.s === 200 && r.j.events.length === 1 && r.j.events[0].driver === 'Bo Lee', 'one driver: the name matches whatever the letter case or spacing');
    r = await J(A, 'GET', V7 + '&unit=t1&drv=' + encodeURIComponent('Ali Karimov')); ok(r.s === 200 && r.j.events.length === 1 && r.j.events[0].id === 'ev2', 'one unit and one driver together');
    n0 = SEV; r = await J(A, 'GET', V7 + '&unit=t1'); ok(SEV === n0, 'a unit search does not ask Samsara again (the same store)');
    T_V7 = V7; }

  // ---- who may do what ----
  await J(A, 'POST', '/api/users', { name: 'Cora', username: 'cora', email: 'cora@example.com', role: 'member', password: 'Purple-Anchor-42', companies: [c1] });
  await J(A, 'POST', '/api/users', { name: 'Mia', username: 'mia', email: 'mia@example.com', role: 'member', password: 'Silver-Pencil-3380', companies: [c0] });
  const M = await openPage(); setv(M, '#lem', 'cora@example.com'); setv(M, '#lpw', 'Purple-Anchor-42'); M.click('[data-a=login]'); await sleep(1100);
  r = await J(M, 'POST', '/api/telem', { p: 'samsara', n: 'Mine', key: GOOD }); ok(r.s === 403, 'a member without Integrations access cannot add a key');
  r = await J(M, 'GET', '/api/telem'); ok(r.s === 200 && r.j.accounts.length === 0, 'a member of another company does not see the account');
  r = await J(M, 'GET', '/api/telem/vehicles'); ok(r.s === 200 && r.j.accounts === 0 && r.j.vehicles.length === 0, '… nor its vehicles');
  const N = await openPage(); setv(N, '#lem', 'mia@example.com'); setv(N, '#lpw', 'Silver-Pencil-3380'); N.click('[data-a=login]'); await sleep(1100);
  r = await J(N, 'GET', '/api/telem/vehicles'); ok(r.s === 200 && r.j.vehicles.length === 3, 'a member of that company can use it');
  r = await J(N, 'POST', `/api/telem/${accId}/test`, {}); ok(r.s === 403, 'but cannot test or change it');
  r = await J(M, 'GET', T_V7); ok(r.s === 200 && r.j.accounts === 0 && !(r.j.events || []).length, 'store: a member of another company sees no events');
  r = await J(M, 'GET', '/api/telem/violations-top'); ok(r.s === 200 && !r.j.total, '… and no Today top list');
  r = await J(N, 'GET', T_V7); ok(r.s === 200 && r.j.events.length === 2, 'store: a member of that company sees them');
  r = await J(M, 'GET', T_V7 + '&unit=t1'); ok(r.s === 200 && r.j.accounts === 0 && !(r.j.events || []).length, 'one unit: a member of another company gets nothing');
  r = await J(N, 'GET', T_V7 + '&unit=t1'); ok(r.s === 200 && r.j.events.length === 2, 'one unit: a member of that company gets its events');
  r = await J(M, 'GET', '/api/telem/live'); ok(r.s === 200 && r.j.accounts === 0 && !r.j.trucks.length, 'live positions: a member of another company sees nothing');
  r = await J(N, 'GET', '/api/telem/live'); ok(r.s === 200 && r.j.trucks.length === 1 && r.j.trucks[0].id === 't1', 'live positions: a member of that company sees the truck');
  r = await J(M, 'GET', '/api/sam/truck-info?truck=t1'); ok(r.s === 404, 'truck info: another company\'s truck is not found');
  r = await J(N, 'GET', '/api/sam/truck-info?truck=t1'); ok(r.s === 200 && r.j.truck === 't1' && r.j.name === '1965' && r.j.acc === accId && r.j.gps && Math.round(r.j.gps.mph) === 62, 'truck info: a member of that company opens it straight from the truck');

  // ---- the site ----
  A.ev('PG.users=null;go("profile")'); await sleep(900);
  ok(/ESL Samsara/.test(A.d.querySelector('#c').textContent) && /••••abcd/.test(A.d.querySelector('#c').textContent) && /3 vehicles/.test(A.d.querySelector('#c').textContent), 'Profile → Integrations shows the account with its status');
  A.click('[data-a=tmAdd]'); await sleep(150); setv(A, '#tln', 'Bad'); setv(A, '#tlk', 'samsara_api_WRONGTOKEN123456789012'); A.d.querySelector('#tls').click(); await sleep(700);
  ok(!A.d.querySelector('#tlm').classList.contains('hide') && /rejected/.test(A.d.querySelector('#tlm').textContent), 'a wrong token shows a clear message in the form'); A.ev('closeMd()');
  A.ev('go("trucks")'); await sleep(300); A.ev('A.syncV()'); await sleep(900);
  ok(/3 vehicles · 1 not on the site yet/.test(A.d.querySelector('.mdl').textContent) && A.d.querySelector('#sv_live').checked, 'Sync vehicles lists what is new, Only connected is on');
  ok(/Nothing matches/.test(A.d.querySelector('#sv_b').textContent), 'the new one has no Samsara device, so it is hidden while Only connected is on');
  A.d.querySelector('#sv_live').checked = false; A.d.querySelector('#sv_live').dispatchEvent(new A.w.Event('change')); await sleep(50);
  ok(/777/.test(A.d.querySelector('#sv_b').textContent) && /no device/.test(A.d.querySelector('#sv_b').textContent), 'turning it off shows it, marked "no device"');
  ok(A.d.querySelectorAll('#sv_b tr').length === 1, 'Only new is on by default');
  A.d.querySelector('#sv_new').checked = false; A.d.querySelector('#sv_new').dispatchEvent(new A.w.Event('change')); await sleep(50);
  ok(A.d.querySelectorAll('#sv_b tr').length === 3, 'a vehicle reported twice is listed once');
  A.ev('(()=>{const s=document.querySelector("#sv_tag");s.value="ESL";s.dispatchEvent(new Event("change"))})()'); await sleep(50);
  ok(A.d.querySelectorAll('#sv_b tr').length === 2 && !/777/.test(A.d.querySelector('#sv_b').textContent), 'the Samsara tag filter works');
  A.ev('(()=>{const s=document.querySelector("#sv_tag");s.value="";s.dispatchEvent(new Event("change"))})()'); setv(A, '#sv_q', '777'); await sleep(50);
  ok(A.d.querySelectorAll('#sv_b tr').length === 1 && /777/.test(A.d.querySelector('#sv_b').textContent), 'search by unit number');
  const cb = A.d.querySelector('#sv_b [data-sv]'); cb.checked = true; cb.dispatchEvent(new A.w.Event('change', { bubbles: true })); await sleep(50);
  ok(/1 selected/.test(A.d.querySelector('#sv_cnt').textContent) && /Add 1 trucks?/.test(A.d.querySelector('#sv_go').textContent), 'the counter follows the selection');
  A.d.querySelector('#sv_go').click(); await sleep(1500);
  s2 = await J(A, 'GET', '/api/state'); const t7 = s2.j.DB.trucks.find(x => x.num === '777');
  ok(t7 && t7.vin === '1XKYD49X0LJ999999' && t7.company === c0 && t7.tsid === '281475', 'the new truck is added with its Samsara data and company');
  A.ev('openTruck()'); await sleep(150); A.d.querySelector('#trf').value = '4382'; A.ev('A.trFind()'); await sleep(700);
  ok(A.d.querySelector('#dr [name=vin]').value === '4V4NC9EH7MN283746' && A.d.querySelector('#dr [name=make]').value === 'Volvo' && A.d.querySelector('#dr [name=tsid]').value === '281476', 'Find at Samsara fills the Add truck form'); A.ev('closeDr()');
  A.ev('go("violations")'); await sleep(200); A.ev('PG.vp="c";PG.vpA="2026-11-24";PG.vpB="2026-11-24";PG.vrKey=null;vpLoad()'); await sleep(900);
  ok(/Harsh Brake/.test(A.d.querySelector('#c').textContent) && /Ali Karimov/.test(A.d.querySelector('#c').textContent) && !!A.d.querySelector('#c [data-a=tvOpen][data-id=t1]'), 'Violation Report shows the events and opens the truck');
  // search a unit, pick the dates, see its events, download the PDF
  { const sug = () => [...A.d.querySelectorAll('#vusug [data-a=vuPick]')], txt = () => A.d.querySelector('#c').textContent, enter = () => A.d.querySelector('#vuq').dispatchEvent(new A.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    ok(!!A.d.querySelector('#vuq') && !!A.d.querySelector('#c [data-a=tvOpen][data-id=t1]'), 'Violation Report: a search box for a unit or a driver, the full list below it');
    { const tk = A.d.querySelector('#c .vtop [data-a=vuPick][data-k=t]'), dk = A.d.querySelector('#c .vtop [data-a=vuPick][data-k=d]');
      ok(!!tk && tk.dataset.id === 't1' && /1965/.test(tk.textContent) && !!dk && dk.dataset.n === 'Ali Karimov', 'Most events: the unit and the driver are links to their events');
      A.click('#c .vtop [data-a=vuPick][data-k=t]'); await sleep(900);
      ok(A.ev('PG.vu&&PG.vu.id') === 't1' && /1 event\b/.test(txt()) && !!A.d.querySelector('#c [data-a=vuPdf]'), 'a click on the unit in Most events opens that unit’s events');
      A.click('#c [data-a=vuClear]'); await sleep(900);
      A.click('#c .vtop [data-a=vuPick][data-k=d]'); await sleep(900);
      ok(A.ev('PG.vu&&PG.vu.t') === 'd' && A.ev('PG.vu.n') === 'Ali Karimov' && /Ali Karimov/.test(txt()) && !!A.d.querySelector('#c [data-a=vuPdf]'), 'a click on the driver in Most events opens his events');
      A.click('#c [data-a=vuClear]'); await sleep(900); }
    setv(A, '#vuq', '196'); ok(sug().some(b => b.dataset.k === 't' && b.dataset.id === 't1' && /1965/.test(b.textContent)), 'typing part of a unit number lists that unit');
    setv(A, '#vuq', 'zzz'); ok(/No unit or driver matches/.test(A.d.querySelector('#vusugw').textContent), 'nothing matches: it says so');
    setv(A, '#vuq', 'ali'); ok(sug().some(b => b.dataset.k === 'd' && b.dataset.n === 'Ali Karimov'), 'a driver is found by the name');
    setv(A, '#vuq', '1965'); enter(); await sleep(900);
    ok(/1965/.test(txt()) && /1 event\b/.test(txt()) && /Harsh Brake/.test(txt()) && /Ali Karimov/.test(txt()) && !!A.d.querySelector('#c [data-a=vuPdf]') && !!A.d.querySelector('#c [data-a=vuClear]') && !A.d.querySelector('#c .vtop'), 'Enter picks the first match: that unit’s events with a PDF button, not the whole fleet');
    ok(A.d.querySelector('#vuA').value === '2026-11-24' && A.d.querySelector('#vuB').value === '2026-11-24', 'the dates are shown in two boxes');
    A.ev('window.__pdf=null;saveBlob=(n,b,ty)=>{window.__pdf={n,ty,len:b.length,txt:Array.from(b,c=>String.fromCharCode(c)).join("")}}');
    A.click('#c [data-a=vuPdf]'); await sleep(100);
    { const f = A.ev('window.__pdf'); ok(!!f && f.n === 'violations-1965-2026-11-24_2026-11-24.pdf' && f.ty === 'application/pdf' && f.txt.startsWith('%PDF-') && /Unit 1965/.test(f.txt) && /Harsh Brake/.test(f.txt) && /Ali Karimov/.test(f.txt) && /Nov 24, 2026/.test(f.txt), 'the PDF of the unit for those dates'); }
    { const b = A.d.querySelector('#vuB'); b.value = '2026-11-25'; b.dispatchEvent(new A.w.Event('change', { bubbles: true })); await sleep(900); }
    ok(A.ev('PG.vp') === 'c' && A.ev('PG.vpB') === '2026-11-25' && /1 event\b/.test(txt()) && A.d.querySelector('#vuB').value === '2026-11-25', 'changing a date loads that unit’s events for the new dates');
    { const a = A.d.querySelector('#vuA'); a.value = '2026-01-01'; a.dispatchEvent(new A.w.Event('change', { bubbles: true })); await sleep(700); }
    ok(/Pick at most 31 days/.test(txt()) && !!A.d.querySelector('#vuq'), 'more than 31 days: the page says so and the search stays');
    { const a = A.d.querySelector('#vuA'); a.value = '2026-11-24'; a.dispatchEvent(new A.w.Event('change', { bubbles: true })); await sleep(700); }
    for (const lg of ['uz', 'ru']) { A.ev(`S.lang="${lg}";page()`); await sleep(150); ok(!/\bvu_[a-z0-9]+\b/.test(txt()) && !/\b(vr_|v_)[a-z0-9]+\b/.test(txt()), lg + ': the unit view has no missing translations'); }
    A.ev('S.lang="en";page()');
    setv(A, '#vuq', '4382'); A.click('#vusug [data-a=vuPick][data-id="t2"]'); await sleep(900);
    ok(/4382/.test(txt()) && /No safety events for 4382/.test(txt()) && !A.d.querySelector('#c table'), 'a unit without events: the page says so');
    A.ev('window.__pdf=null'); A.click('#c [data-a=vuPdf]'); await sleep(100);
    { const f = A.ev('window.__pdf'); ok(!!f && f.txt.startsWith('%PDF-') && /No safety events were recorded/.test(f.txt) && /Unit 4382/.test(f.txt), 'its PDF says that nothing was recorded'); }
    A.click('#c [data-a=vuClear]'); await sleep(900);   // the drivers of the loaded events are offered too, so go back to the list that has events
    setv(A, '#vuq', 'ali'); A.click('#vusug [data-a=vuPick][data-k=d]'); await sleep(900);
    ok(/Ali Karimov/.test(txt()) && /Harsh Brake/.test(txt()) && !!A.d.querySelector('#c [data-a=tvOpen][data-id=t1]') && /Truck/.test(A.d.querySelector('#c table').textContent), 'a driver: his events with the truck of each one');
    A.click('#c [data-a=vuClear]'); await sleep(900);
    ok(!!A.d.querySelector('#vuq') && !A.d.querySelector('#c [data-a=vuPdf]') && !!A.d.querySelector('#c [data-a=tvOpen][data-id=t1]') && !A.ev('PG.vu'), 'back to all units: the whole list again'); }
  for (const lg of ['uz', 'ru']) { A.ev(`S.lang="${lg}";page()`); await sleep(150); ok(!/\b(tl_|sv_|sm_|tf_|vr_)[a-z0-9]+\b/.test(A.d.querySelector('#c').textContent), lg + ': no missing translations'); }
  A.ev('S.lang="en"');
  // the company picked at the top: its own account + shared ones, never another company's
  r = await J(A, 'POST', '/api/telem', { p: 'samsara', n: 'Other MC', key: GOOD, co: c1 }); const acc2 = r.j.account.id;
  r = await J(A, 'GET', '/api/telem/vehicles?co=' + c0); ok(r.s === 200 && r.j.accounts === 1 && r.j.vehicles.every(v => v.acc === accId), 'Sync vehicles for one company leaves out the other company\'s account');
  r = await J(A, 'GET', '/api/telem/vehicles'); ok(r.j.accounts === 2, 'all companies: both accounts');
  ok(r.j.vehicles.length === 3 && r.j.vehicles.every(v => v.accs.length === 2) && r.j.list.length === 2, 'two keys that see the same vehicles: each vehicle listed once, with both accounts');
  r = await J(A, 'PATCH', '/api/telem/' + acc2, { n: 'MC 2 key' }); ok(r.s === 200 && r.j.account.n === 'MC 2 key' && r.j.account.co === c1, 'an account can be renamed');
  r = await J(A, 'PATCH', '/api/telem/' + acc2, { co: 'nope' }); ok(r.s === 400, 'moving it to an unknown company is refused');
  A.ev(`setCur("${c0}");shellRefresh()`); A.ev('go("trucks")'); await sleep(200); A.ev('A.syncV()'); await sleep(900);
  ok(/For /.test(A.d.querySelector('.mdl').textContent) && A.d.querySelector('#sv_co').value === c0, 'the window says which company and pre-picks it');
  A.ev('closeMd();setCur("all")'); await J(A, 'DELETE', '/api/telem/' + acc2);
  r = await J(A, 'DELETE', '/api/telem/' + accId); r = await J(A, 'GET', '/api/telem'); ok(r.j.accounts.length === 0, 'the account can be removed');
  ok(CALLS.every(c => c.method === 'GET'), 'still: only GET requests went to Samsara');
  console.log(errs.length ? `\n${errs.length} FAILED of ${n}` : `\nALL ${n} TELEM CHECKS PASSED`);
  srv.close(); await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(errs.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
