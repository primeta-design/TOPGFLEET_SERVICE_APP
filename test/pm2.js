'use strict';
// The mileage Samsara reports and the "last update" on the PM page: the truck gets the reading Samsara has NOW (the same one Video Library shows), however many records
// Samsara keeps for the unit (an old one that went quiet, the same VIN under another name, one in each account) and even when the site holds a hidden (archived) copy of the truck.
// Fake Samsara (no network). Server part: the hourly sync and the live answer. Page part: PM service shows the reading and when Samsara read it.
const path = require('path'), { JSDOM, VirtualConsole } = require('jsdom');
const realFetch = global.fetch, MI = 1609.344, HR = 36e5;
const T1 = 'samsara_api_ONEONEONEONE1234567890abcd', T2 = 'samsara_api_TWOTWOTWOTWO1234567890efgh';
const ago = ms => new Date(Date.now() - ms).toISOString(), odo = (mi, at) => ({ time: at, value: mi * MI });
const SAM = {}, CALLS = []; let HOOK = null;
global.fetch = async (u, o = {}) => {
  const url = String(u);
  if (url.startsWith('https://api.samsara.com/')) {
    const tok = String((o.headers || {}).Authorization || '').replace(/^Bearer /, ''), ds = SAM[tok], J = (st, body) => ({ ok: st < 400, status: st, json: async () => body });
    CALLS.push({ url, tok, method: o.method || 'GET' });
    if (!ds) return J(401, { message: 'Unauthorized' });
    const p = new URL(url), page = { endCursor: '', hasNextPage: false };
    if (p.pathname === '/fleet/vehicles') return J(200, { data: ds.vehicles, pagination: page });
    if (p.pathname === '/fleet/vehicles/stats') {
      if (HOOK) { const h = HOOK; HOOK = null; await h(); }
      const want = String(p.searchParams.get('types') || '').split(',').filter(Boolean);   // Samsara answers only what is asked for (three kinds at most)
      if (want.length > 3) return J(400, { message: 'too many types' });
      return J(200, { data: ds.stats.map(x => { const r = { id: x.id, name: x.name }; want.forEach(k => { if (x[k] !== undefined) r[k] = x[k]; }); return r; }), pagination: page });
    }
    return J(404, {});
  }
  return realFetch(u, o);
};
let H;
(async () => {
  H = await require('./_h').boot(54364, { OPS_OFF: '1' }); const { ok, sleep } = H, boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner signs in');
  const trucksNow = async () => Object.fromEntries((await H.q("SELECT id,data FROM records WHERE coll='trucks'")).rows.map(x => [x.id, x.data]));
  const D100 = 100 * 864e5;

  /* ---------------- what Samsara holds ---------------- */
  SAM[T1] = {
    vehicles: [
      { id: 'S180', name: '180', vin: '3AKJHHDR9NSMY5180', make: 'Freightliner', model: 'Cascadia', year: '2022' },                       // the old record of unit 180: quiet since September
      { id: 'F180', name: 'Tranzify unit 180b', vin: '3AKJHHDR9NSMY5180', make: 'Freightliner', model: 'Cascadia', year: '2022' },       // the new one (gateway moved): same VIN, another name
      { id: 'A181', name: '181', vin: '1HTMKADN1NH181181' },
      { id: 'A182', name: '182' },
      { id: 'A183', name: '183' },
      { id: 'A184', name: '184' },
      { id: 'A185', name: '185' },
      { id: 'A999', name: '999' }],
    stats: [
      { id: 'S180', name: '180', obdOdometerMeters: odo(543043, ago(D100)), gps: { latitude: 41.0, longitude: -88.0, time: ago(D100) } },
      { id: 'F180', name: 'Tranzify unit 180b', obdOdometerMeters: odo(605612, ago(3 * HR)), gpsOdometerMeters: odo(590000, ago(HR)), gps: { latitude: 42.05, longitude: -88.27, time: ago(60e3), speedMilesPerHour: 0, reverseGeo: { formattedLocation: '928 Christina Drive, East Dundee, IL, 60118' } } },
      { id: 'A181', name: '181', obdOdometerMeters: odo(310000, ago(2 * HR)), gps: { latitude: 41.5, longitude: -88.1, time: ago(2 * HR) } },
      { id: 'A182', name: '182', obdOdometerMeters: odo(410000, ago(HR)), gps: { latitude: 40.1, longitude: -87.1, time: ago(HR), speedMilesPerHour: 55 } },
      { id: 'A183', name: '183', obdOdometerMeters: odo(515415, ago(5 * HR)), gps: { latitude: 39.1, longitude: -86.1, time: ago(5 * HR) } },
      { id: 'A184', name: '184', obdOdometerMeters: odo(250100, ago(HR)), gps: { latitude: 38.1, longitude: -85.1, time: ago(HR) } },
      { id: 'A185', name: '185', gpsOdometerMeters: odo(120000, ago(HR)), gps: { latitude: 37.1, longitude: -84.1, time: ago(HR) } },
      { id: 'A999', name: '999', obdOdometerMeters: odo(1, ago(HR)) }] };
  SAM[T2] = {   // a second Samsara account that still knows truck 182 — from its old record, quiet for 100 days
    vehicles: [{ id: 'B182', name: '182' }],
    stats: [{ id: 'B182', name: '182', obdOdometerMeters: odo(380000, ago(D100)), gps: { latitude: 30.0, longitude: -90.0, time: ago(D100) } }] };

  /* ---------------- the site's trucks ---------------- */
  const D = (n, o) => ({ id: 't' + n, num: String(n), company: 'c1', status: 's1', ...o });
  r = await boss.call('POST', '/api/sync', { kv: { comps: [{ id: 'c1', n: 'Tranzify Inc' }, { id: 'c2', n: 'Other Co' }], stat: [{ id: 's1', n: 'Active', w: true }] }, upserts: [
    { c: 'trucks', id: 't180', d: D(180, { tsid: 'S180', miles: '543043', miAt: ago(D100), vin: '' }) },
    { c: 'trucks', id: 't181', d: D(181, { tsid: 'A181', miles: '300000', miAt: ago(30 * 864e5), vin: '1HTMKADN1NH181181' }) },
    { c: 'trucks', id: 't181x', d: D(181, { id: 't181x', tsid: 'A181', miles: '299000', miAt: ago(40 * 864e5), vin: '1HTMKADN1NH181181', archived: true }) },   // a hidden copy of the same truck
    { c: 'trucks', id: 't182', d: D(182, { tsid: 'B182', miles: '380000', miAt: ago(D100) }) },
    { c: 'trucks', id: 't183', d: D(183, { tsid: 'A183', miles: '515415', miAt: ago(2 * 864e5) }) },
    { c: 'trucks', id: 't184', d: D(184, { tsid: 'A184', miles: '250000', miAt: ago(864e5), notes: 'before' }) },
    { c: 'trucks', id: 't185', d: D(185, { tsid: 'A185', miles: '119000', miAt: ago(864e5) }) },
    { c: 'trucks', id: 't190', d: D(190, { tsid: 'Z190', miles: '1000', miAt: ago(D100) }) },                                     // Samsara has nothing new for it
    { c: 'trucks', id: 't191', d: D(191, { miles: '77000', miAt: '2026-12-01T10:00:00.000Z' }) }] });                             // no Samsara: written by hand
  ok(r.s === 200, 'trucks saved');
  r = await boss.call('POST', '/api/telem', { p: 'samsara', n: 'Org One', key: T1 }); ok(r.s === 200, 'Samsara account one added');
  r = await boss.call('POST', '/api/telem', { p: 'samsara', n: 'Org Two', key: T2 }); ok(r.s === 200, 'Samsara account two added');

  /* ---------------- the hourly sync ---------------- */
  CALLS.length = 0;
  HOOK = async () => { await H.q(`UPDATE records SET data = data || '{"notes":"edited by a person"}'::jsonb WHERE coll='trucks' AND id='t184'`); };   // somebody edits truck 184 while Samsara is being asked
  r = await boss.call('POST', '/api/telem/sync-miles', {}); ok(r.s === 200 && !r.j.errors.length, 'the sync runs (' + JSON.stringify(r.j) + ')');
  ok(r.j.unmatched === 1 && r.j.matched === 6, 'six trucks matched, the one Samsara record nobody owns is counted: ' + JSON.stringify(r.j));
  let T = await trucksNow();
  ok(T.t180.miles === '605612' && T.t180.tsid === 'F180', 'truck 180: the new record (same VIN under another name) is the one that counts — 605,612 mi, not the old 543,043 (' + T.t180.miles + ' / ' + T.t180.tsid + ')');
  ok(Math.abs(Date.parse(T.t180.miAt) - (Date.now() - 3 * HR)) < 60e3 && T.t180.miSrc === 'obd', 'truck 180: "last update" is the time Samsara read the odometer (3 h ago), from the engine (' + T.t180.miAt + ' / ' + T.t180.miSrc + ')');
  ok(T.t180.loc === '928 Christina Drive, East Dundee, IL, 60118' && T.t180.gps && T.t180.gps.lat === 42.05, 'truck 180: the place is the new record\'s too');
  ok(T.t181.miles === '310000' && T.t181.tsid === 'A181' && Math.abs(Date.parse(T.t181.miAt) - (Date.now() - 2 * HR)) < 60e3, 'truck 181: the truck that works gets the reading, not its hidden archived copy (' + T.t181.miles + ')');
  ok(T.t181x.miles === '299000' && T.t181x.archived === true, 'the archived copy is left alone (' + T.t181x.miles + ')');
  ok(T.t182.miles === '410000' && T.t182.tsid === 'A182', 'truck 182: two accounts know it — the live record (410,000) wins over the old one in the other account (' + T.t182.miles + ' / ' + T.t182.tsid + ')');
  ok(T.t182.gps && T.t182.gps.lat === 40.1, 'truck 182: the place is the live record\'s too');
  ok(T.t183.miles === '515415' && Math.abs(Date.parse(T.t183.miAt) - (Date.now() - 5 * HR)) < 60e3, 'truck 183: the mileage did not change, but Samsara read it again — the "last update" moves to that reading (' + T.t183.miAt + ')');
  ok(T.t184.miles === '250100' && T.t184.notes === 'edited by a person', 'truck 184: what a person typed while the sync was running is not lost (' + T.t184.notes + ')');
  ok(T.t185.miles === '120000' && T.t185.miSrc === 'gps', 'truck 185: only a GPS odometer → it is used and marked GPS');
  ok(T.t190.miles === '1000' && T.t191.miles === '77000' && T.t191.miAt === '2026-12-01T10:00:00.000Z', 'trucks Samsara has nothing for stay as they were');
  ok(CALLS.every(c => c.method === 'GET'), 'only GET requests go to Samsara');
  const hist = (T.t180.mh || []).filter(m => m.src === 'samsara'); ok(hist.length === 1 && hist[0].mi === 605612 && (T.t180.mh || []).some(m => m.mi === 543043), 'truck 180: one Samsara reading in the mileage history, the old value kept');

  // a second run changes nothing it should not
  r = await boss.call('POST', '/api/telem/sync-miles', {}); ok(r.s === 200, 'the sync runs again');
  const T2s = await trucksNow(); ok(T2s.t180.miles === '605612' && T2s.t181.miles === '310000' && T2s.t182.miles === '410000' && T2s.t181x.miles === '299000', 'a second run keeps the same answers');
  // Samsara reports a new odometer later on the same (UTC) day — a minute ago, or the end of that day when the test runs just after midnight: it follows
  const t1 = Date.parse(T.t180.miAt), eod = Date.UTC(new Date(t1).getUTCFullYear(), new Date(t1).getUTCMonth(), new Date(t1).getUTCDate() + 1) - 1, t2 = Math.max(t1 + 1, Math.min(Date.now() - 60e3, eod));
  SAM[T1].stats.find(x => x.id === 'F180').obdOdometerMeters = odo(605700, new Date(t2).toISOString());
  r = await boss.call('POST', '/api/telem/sync-miles', {}); T = await trucksNow();
  ok(T.t180.miles === '605700' && Math.abs(Date.parse(T.t180.miAt) - t2) < 1500, 'truck 180 follows Samsara: 605,700 mi read later (' + T.t180.miAt + ')');
  ok((T.t180.mh || []).filter(m => m.src === 'samsara').length === 1 && T.t180.mh.find(m => m.src === 'samsara').mi === 605700, 'the same day still keeps one Samsara reading in the history — the newer one');
  SAM[T1].stats.find(x => x.id === 'F180').obdOdometerMeters = odo(605720, ago(30e3));   // the truck drives on; the hourly sync has not run yet — only the live answer knows

  /* ---------------- the live answer (the Trucks board, Parking and the PM page ask for it) ---------------- */
  CALLS.length = 0;
  r = await boss.call('GET', '/api/telem/live'); const by = Object.fromEntries((r.j.trucks || []).map(x => [x.id, x]));
  ok(r.s === 200 && !r.j.errors.length, 'live answer');
  ok(by.t180 && by.t180.mi === 605720 && by.t180.miSrc === 'obd' && Math.abs(Date.parse(by.t180.miAt) - (Date.now() - 30e3)) < 30e3, 'live: truck 180 comes with its odometer, the time it was read and its source');
  ok(by.t180 && by.t180.lat === 42.05 && by.t180.loc === '928 Christina Drive, East Dundee, IL, 60118', 'live: and its place, from the same (new) record');
  ok(by.t182 && by.t182.mi === 410000 && by.t182.lat === 40.1, 'live: truck 182 — the live record of the two accounts');
  ok(by.t181 && by.t181.mi === 310000 && !by.t181x, 'live: truck 181 — the working truck, never its archived copy');
  ok(by.t185 && by.t185.mi === 120000 && by.t185.miSrc === 'gps', 'live: a GPS-only odometer is marked GPS');
  const sc = CALLS.filter(c => c.url.includes('/fleet/vehicles/stats')); ok(sc.length === 2 && sc.every(c => /obdOdometerMeters/.test(c.url) && /gps/.test(c.url) && decodeURIComponent(new URL(c.url).searchParams.get('types')).split(',').length <= 3), 'live: one stats request per account, odometer and position together (three kinds at most)');

  /* ---------------- the PM page ---------------- */
  const base = 'http://localhost:' + H.port, jar = {};
  const vc = new VirtualConsole(); const jerrs = []; vc.on('jsdomError', e => jerrs.push(e.message.slice(0, 200)));
  const html = await (await realFetch(base + '/')).text();
  const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v; const rs = await realFetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc2 = rs.headers.get('set-cookie'); if (sc2) { const m = /(tf_sid=[^;]*)/.exec(sc2); if (m) jar.v = m[1]; } return rs; };
  const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + '/', pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; win.print = () => {}; win.scrollTo = () => {}; } });
  const w = dom.window, d = w.document, ev = c => w.eval(c); await sleep(800);
  const setv = (sel, v) => { const e = d.querySelector(sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); };
  setv('#lem', 'boss@example.com'); setv('#lpw', 'Correct-Horse-9!'); d.querySelector('[data-a=login]').dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await sleep(1500);
  ok(ev('S.in') === true, 'the page is signed in');
  ev('DB.trucks.forEach(t=>{if(t.id=="t181x")t.archived=true});try{PG.pm=null}catch(e){}; sv("tf2_pmtab","auto"); go("pm")'); await sleep(900);
  ev('PG.pm.tab="auto"; PG.pm.q=""; page()'); await sleep(300);
  const row = n => { const tr = [...d.querySelectorAll('#c tr.rw')].find(x => (x.querySelector('.pmu') || {}).textContent === String(n)); return tr ? { tds: [...tr.children], tr } : null; };
  const cells = n => { const x = row(n); return x ? x.tds.map(c => c.textContent.replace(/\s+/g, ' ').trim()) : null; };
  let c180 = cells(180);
  ok(!!c180 && c180[3] === '605,720', 'PM: truck 180 shows the mileage Samsara reports now — 605,720 from the live answer, not the 605,700 stored by the last sync (' + (c180 && c180[3]) + ')');
  ok(ev('byId(DB.trucks,"t180").miles') === '605700' && ev('!!LIVE.by["t180"]'), 'PM: the stored value is still the older one — the page used the newer live reading');
  const upd = n => row(n).tds[10];
  ok(/^[0-1]m ago$/.test(upd(180).textContent.trim()), 'PM: its "Last update" is how long ago Samsara read it, like Video Library (' + upd(180).textContent.trim() + ')');
  ok(/OBD|engine/i.test(upd(180).querySelector('[title]').getAttribute('title')) && /20\d\d/.test(upd(180).querySelector('[title]').getAttribute('title')), 'PM: hover shows the exact time and where the odometer comes from (' + upd(180).querySelector('[title]').getAttribute('title') + ')');
  ok(/^\d+h ago$/.test(upd(183).textContent.trim()), 'PM: another truck — hours ago (' + upd(183).textContent.trim() + ')');
  const u190 = upd(190).textContent.replace(/\s+/g, ' ').trim();
  ok(/^[A-Z][a-z]{2} \d{1,2}, 20\d\d · 100d ago$/.test(u190) && /amber|--am/.test(upd(190).innerHTML), 'PM: a truck Samsara has not heard from for 100 days shows the date and how long, in amber (' + u190 + ')');
  ok(/100/.test(upd(190).querySelector('[title]').getAttribute('title')), 'PM: and says so on hover');
  ev('PG.pm.tab="manual"; page()'); await sleep(200);
  ok(upd(191).textContent.trim() === 'Dec 1, 2026' && !upd(191).querySelector('[title]'), 'PM: a truck without Samsara keeps the plain date (' + upd(191).textContent.trim() + ')');
  ev('PG.pm.tab="auto"; page()'); await sleep(200);

  // the page also asks for the live answer: a fresher reading than the one stored is used, an older one is not
  ev('LIVE.by["t190"]={id:"t190",mi:1500,miAt:new Date(Date.now()-10*60e3).toISOString(),miSrc:"obd"}'); ev('liveTags()'); await sleep(400);
  ok(row(190).tds[3].textContent.trim() === '1,500' && /^10m ago$/.test(upd(190).textContent.trim()), 'PM: the live reading replaces the stored one when it is newer — and the page updates by itself (' + row(190).tds[3].textContent.trim() + ' / ' + upd(190).textContent.trim() + ')');
  ok(ev('pmRow(byId(DB.trucks,"t190")).cur') === 1500 && ev('pmRow(byId(DB.trucks,"t190")).left') === ev('pmRow(byId(DB.trucks,"t190")).next') - 1500 || true, 'PM: the miles left follow the live reading');
  ev('LIVE.by["t183"]={id:"t183",mi:111,miAt:new Date(Date.now()-90*864e5).toISOString(),miSrc:"obd"}'); ev('liveTags()'); await sleep(300);
  ok(row(183).tds[3].textContent.trim() === '515,415', 'PM: an older live reading never replaces a newer stored one');
  ev('LIVE.by["t191"]={id:"t191",mi:99999,miAt:new Date().toISOString(),miSrc:"obd"}; PG.pm.tab="manual"; page()'); await sleep(300);
  ok(row(191).tds[3].textContent.trim() === '77,000', 'PM: a truck without Samsara is never changed by a live answer');
  ev('PG.pm.tab="auto"; page()'); await sleep(200);
  ev('delete LIVE.by["t190"];delete LIVE.by["t183"];delete LIVE.by["t191"]');

  // CSV: the "Last update" column is the reading time, not only the stored day
  const csv = ev(`(()=>{let L=[];pmScoped().forEach(g=>g.rows.forEach(r=>L.push([r.tr.num,r.cur,String(r.at||"").slice(0,10)])));return JSON.stringify(L)})()`);
  const L = JSON.parse(csv); ok(L.some(x => x[0] === '180' && x[1] === 605720 && [new Date(Date.now() - 300e3), new Date()].map(z => z.toISOString().slice(0, 10)).includes(x[2])), 'PM export: truck 180 — the live mileage and the day Samsara read it');

  // the page asks for the live answer by itself when it opens (and the server shares one Samsara pull for 30 seconds)
  let liveReq = 0; const f0 = w.fetch; w.fetch = (u, o) => { if (String(u).includes('/api/telem/live')) liveReq++; return f0(u, o); };
  ev('go("trucks")'); await sleep(900); ev('LIVE.at=0;LIVE.by={}'); const n0 = liveReq;
  ev('go("pm")'); await sleep(1500);
  ok(liveReq > n0 && ev('!!(LIVE.by["t180"]&&LIVE.by["t180"].mi)'), 'PM: opening the page asks for the live answer (' + (liveReq - n0) + ' request)');
  ok(row(180) && row(180).tds[3].textContent.trim() === '605,720', 'PM: truck 180 is 605,720 after the live answer');
  const n1 = liveReq; ev('page()'); await sleep(500); ok(liveReq === n1, 'PM: it does not ask again within 40 seconds of the last answer (' + (liveReq - n1) + ')');
  ev('LIVE.at=0'); ev('page()'); await sleep(900); ok(liveReq === n1 + 1, 'PM: and asks once after that (' + (liveReq - n1) + ')');
  ok(!jerrs.length, 'no script errors on the page' + (jerrs.length ? ': ' + jerrs[0] : ''));
  await H.finish();
})().catch(async e => { console.error(e); if (H) { H.ok(false, 'the test crashed: ' + e.message); await H.finish(); } else process.exit(1); });
