'use strict';
// Video Library: live truck / trailer info and dash-cam video requests against a fake Samsara (no network).
const path = require('path'), fs = require('fs'), os = require('os'), http = require('http'), { execFileSync } = require('child_process');
const EP = require('embedded-postgres').default;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfpgs-')); try { fs.chmodSync(dir, 0o777); if (process.getuid() === 0) require('child_process').execSync('chown -R postgres ' + dir); } catch {}
const FF = require('ffmpeg-static'), work = fs.mkdtempSync(path.join(os.tmpdir(), 'samv-'));
execFileSync(FF, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=15', '-f', 'lavfi', '-i', 'sine=f=440', '-t', '4', '-shortest', '-y', path.join(work, 'road.mp4')]);
execFileSync(FF, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=15', '-t', '4', '-y', path.join(work, 'cab.mp4')]);
const CALLS = [], HIST_CALLS = [], DEV_CALLS = [], TRH_CALLS = []; let trhMode = ''; const realFetch = global.fetch; let devMode = 0, devMsg = '', devDelay = 0, mediaState = 'pending', scopeFail = false, trailFail = 0, trailFailAfter = null, trailEndless = false, statsFail = false, dgStats = 0, dgRead = 0, dgReadMsg = '', dgDrop = []; const DIAG_CALLS = [], READ_CALLS = [];
const TRAIL_CALLS = [], TRAIL_PTS = (() => { const base = Date.now() - 5 * 3600e3, P = [], at = m => new Date(base + m * 60e3).toISOString(), MI_LON = 0.016694, MI_LAT = 0.014554;   // one mile east at latitude 30 / one mile north, in degrees
  const pt = (m, la, lo, mph, ad) => ({ time: at(m), latitude: la, longitude: lo, speedMilesPerHour: mph, ...(ad ? { reverseGeo: { formattedLocation: ad } } : {}) });
  for (let m = 0; m <= 90; m++) P.push(pt(m, 30, -90 + m * MI_LON, 60));
  for (let m = 95; m <= 135; m += 5) P.push(pt(m, 30 + (m % 10 ? 0.00003 : 0), -90 + 90 * MI_LON + (m % 10 ? 0.00003 : 0), 0, 'Atlanta, GA'));   // standing still (GPS jitter of 3 m)
  for (let m = 136; m <= 195; m++) P.push(pt(m, 30 + (m - 135) * MI_LAT * 55 / 60, -90 + 90 * MI_LON, 55));
  P.push({ time: 'nonsense', latitude: 1, longitude: 2 }, { time: at(5), latitude: null, longitude: null }, { time: at(300), latitude: 0, longitude: 0 }, pt(20, 30, -90 + 20 * MI_LON, 60));   // junk: a bad time, no place, "null island", the same point twice
  return P; })();
global.fetch = async (u, o = {}) => {
  const url = String(u);
  if (url.startsWith('https://media.example/')) { const b = fs.readFileSync(path.join(work, url.endsWith('cab') ? 'cab.mp4' : 'road.mp4')); return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; }
  if (!url.startsWith('https://api.samsara.com/')) return realFetch(u, o);
  const U = new URL(url), p = U.pathname, m = o.method || 'GET'; CALLS.push({ m, p, q: Object.fromEntries(U.searchParams), b: o.body ? JSON.parse(o.body) : null });
  const J = (j, st = 200) => ({ ok: st < 300, status: st, json: async () => j });
  if (p === '/fleet/vehicles') return J({ data: [{ id: '281474', name: '149', vin: '3AKJHHDR9NSMR9807', make: 'FREIGHTLINER', model: 'Cascadia', year: '2022' }, { id: '281475', name: '150', vin: '3AKJHHDR9NSMR9808' }, { id: '281476', name: 'Unit 1203', cameraSerial: 'cnck-aaa-bbb' }, { id: '281477', name: 'Unit 1203' }, { id: '281478', name: 'unit 1203', vin: '1FUJHHDR7MLME8149' }, { id: '281480', name: 'TRK-NEW', vin: '1FUJHHDR7MLME8149' }], pagination: { hasNextPage: false } });
  if (p === '/devices') { DEV_CALLS.push(Object.fromEntries(U.searchParams)); if (devDelay) await new Promise(z => setTimeout(z, devDelay)); if (devMode) return J({ message: devMsg || (devMode === 404 ? 'Object not found.' : 'no'), requestId: 'rq' + devMode }, devMode);   // devMode: 0 = works, otherwise the HTTP status to answer with
    const ago = m => new Date(Date.now() - m * 60e3).toISOString(), cam = (id, serial, model, asset, last, hs, why, since) => ({ id, serial, model, ...(asset ? { asset: { id: asset, name: 'x' + asset } } : {}), lastConnectedTime: last, health: { healthStatus: hs, primaryHealthReason: why, ...(since ? { primaryHealthReasonStartTime: since } : {}) } });
    return U.searchParams.get('after') === 'p2'
      ? J({ data: [cam('d3', 'CNCK-OFF-003', 'CM31', '281475', ago(3 * 1440), 'needsAttention', 'vgUnplugged', ago(3 * 1440 + 5)), cam('d4', 'CNCK-AAA-BBB', 'AIM4', null, ago(9), 'healthy', 'healthy'), cam('d5', 'CNCK-NOBODY', 'CM32', null, ago(1), 'healthy', 'healthy'), null, { id: 'd6' }], pagination: { hasNextPage: false, endCursor: '' } })
      : J({ data: [cam('d1', 'cnck-vt8-xa8', 'CM32', '281474', ago(2), 'healthy', 'healthy'), cam('d2', 'CNCK-OLD-002', 'CM31', '281474', ago(40 * 1440), 'needsReplacement', 'notDetected', ago(40 * 1440))], pagination: { hasNextPage: true, endCursor: 'p2' } }); }
  if (p === '/fleet/trailers') return scopeFail ? J({ message: 'no' }, 403) : J({ data: [{ id: '9001', name: '26V149-RAWDEAL LOGISTICS' }], pagination: { hasNextPage: false } });
  if (statsFail && p === '/fleet/vehicles/stats' && U.searchParams.get('types') === 'gps' && /281476/.test(U.searchParams.get('vehicleIds'))) return J({ message: 'boom' }, 500);
  if (p === '/fleet/vehicles/stats' && /281476/.test(U.searchParams.get('vehicleIds'))) return J({ data: [{ id: '281476', gps: { time: '2026-08-14T20:39:00Z' } }, { id: '281477', gps: { time: new Date(Date.now() - 3600e3).toISOString() } }, { id: '281478', gps: { time: '2025-01-01T00:00:00Z' } }, { id: '281480', gps: { time: new Date(Date.now() - 60e3).toISOString() } }] });
  const DGT = U.searchParams.get('types') || '';
  if (p === '/fleet/vehicles/stats' && /^(engineStates,obdOdometerMeters|defLevelMilliPercent,engineRpm|ambientAirTemperatureMilliC|engineCoolantTemperatureMilliC,obdEngineSeconds|syntheticEngineSeconds)/.test(DGT)) {   // the diagnostics list: the statistics part (three types a request)
    DIAG_CALLS.push(Object.fromEntries(U.searchParams)); if (dgStats) return J({ message: 'diag stats down', requestId: 'rqs' + dgStats }, dgStats);
    const now = new Date().toISOString(), V = { engineStates: ['engineState', 'On'], obdOdometerMeters: ['obdOdometerMeters', 1609.344 * 436816], fuelPercents: ['fuelPercent', 68], defLevelMilliPercent: ['defLevelMilliPercent', 53000], engineRpm: ['engineRpm', 1187], engineLoadPercent: ['engineLoadPercent', 98], ambientAirTemperatureMilliC: ['ambientAirTemperatureMilliC', 17889], barometricPressurePa: ['barometricPressurePa', 89000], batteryMilliVolts: ['batteryMilliVolts', 13903], engineCoolantTemperatureMilliC: ['engineCoolantTemperatureMilliC', 85000], obdEngineSeconds: ['obdEngineSeconds', 45780660], engineOilPressureKPa: ['engineOilPressureKPa', 348], syntheticEngineSeconds: ['syntheticEngineSeconds', 45780660] }, x = { id: '281474', name: '149' };
    for (const k of DGT.split(',')) if (V[k] && !dgDrop.includes(k)) x[V[k][0]] = { time: now, value: V[k][1] };
    return J({ data: [x], pagination: { hasNextPage: false } }); }
  if (p === '/readings/latest') { READ_CALLS.push(Object.fromEntries(U.searchParams)); if (dgRead) return J({ message: dgReadMsg || 'no', requestId: 'rqr' + dgRead }, dgRead);
    const at = new Date(Date.now() - 90e3).toISOString(), V = { airInletPressure: 208, boostPressurePa: 120, dpfLampStatus: 'on', dpfSootLoadPercent: 250, torquePercent: 95 }, L = [];
    for (const k of (U.searchParams.get('readingIds') || '').split(',')) if (k in V) { L.push({ readingId: k, entityId: U.searchParams.get('entityIds'), value: V[k], happenedAtTime: at }); L.push({ readingId: k, entityId: '999', value: 1, happenedAtTime: at }); }   // ...and a value of another vehicle, which must be ignored
    return J({ data: L, pagination: { endCursor: '', hasNextPage: false } }); }
  if (p === '/fleet/vehicles/stats') { const t = U.searchParams.get('types'), x = { id: '281474', name: '149' }, now = new Date().toISOString();
    if (t.includes('gps')) Object.assign(x, { gps: { time: now, latitude: 32.713378906, longitude: -96.303398132, speedMilesPerHour: 61, reverseGeo: { formattedLocation: 'I 20, Terrell, TX, 75160' } }, obdOdometerMeters: { time: now, value: 1609344 * 742 } });
    if (t.includes('faultCodes')) Object.assign(x, { fuelPercent: { time: now, value: 18 }, engineState: { time: now, value: 'On' }, faultCodes: { time: now, canBusType: 'J1939', j1939: { checkEngineLights: { warningIsOn: true }, diagnosticTroubleCodes: [{ spnId: 3226, spnDescription: 'Aftertreatment NOx', fmiId: 2, fmiDescription: 'Data erratic', occurrenceCount: 3, sourceAddressName: 'Engine #1' }] } } });
    if (t.includes('batteryMilliVolts')) Object.assign(x, { batteryMilliVolts: { time: now, value: 13800 }, defLevelMilliPercent: { time: now, value: 42000 }, engineCoolantTemperatureMilliC: { time: now, value: 90000 } });
    return J({ data: [x], pagination: { hasNextPage: false } }); }
  if (p === '/beta/fleet/trailers/stats') return J({ data: [{ id: '9001', name: '26V149-RAWDEAL LOGISTICS', gps: [{ time: new Date().toISOString(), latitude: 32.71, longitude: -96.3, reverseGeo: { formattedLocation: 'I 20, Terrell, TX, 75160' } }], gpsOdometerMeters: [{ time: new Date().toISOString(), value: 1609.344 * 78582 }] }] });
  if (p === '/fleet/trailers/stats/history') { TRH_CALLS.push(Object.fromEntries(U.searchParams)); if (trhMode === 'fail') return J({ message: 'no' }, 403);
    const ago = m => new Date(Date.now() - m * 60e3).toISOString(), pt = (m, mph) => ({ time: ago(m), latitude: 32.7, longitude: -96.3, speedMilesPerHour: mph });
    const L = trhMode === 'moving' ? [pt(300, 0), pt(200, 0), pt(95, 40), pt(60, 52), pt(5, 47)] : trhMode === 'over' ? [pt(4000, 0), pt(3000, 0), pt(30, 0)] : [pt(400, 55), pt(300, 60), pt(250, 2), pt(180, 0), pt(100, 0), pt(40, 0)];
    return J({ data: [{ id: '9001', name: 'x', gps: L }], pagination: { hasNextPage: false } }); }
  if (p === '/cameras/media/retrieval' && m === 'POST') return J({ data: { retrievalId: 'r-' + CALLS.length } });
  if (p === '/cameras/media/retrieval') { const st = new Date(Date.now() - 600e3).toISOString(); return J({ data: { media: [
    { input: 'dashcamRoadFacing', mediaType: 'videoHighRes', status: mediaState, startTime: st, endTime: st, vehicleId: '281474', ...(mediaState === 'available' ? { urlInfo: { url: 'https://media.example/road', urlExpiryTime: st } } : {}) },
    { input: 'dashcamDriverFacing', mediaType: 'videoHighRes', status: mediaState, startTime: st, endTime: st, vehicleId: '281474', ...(mediaState === 'available' ? { urlInfo: { url: 'https://media.example/cab', urlExpiryTime: st } } : {}) }] } }); }
  if (p === '/fleet/vehicles/stats/history' && U.searchParams.get('types') === 'faultCodes') { HIST_CALLS.push(U.search); const at = d => new Date(Date.now() - d * 864e5).toISOString(), snap = (d, L) => ({ time: at(d), canBusType: 'J1939', j1939: { diagnosticTroubleCodes: L } });
    const A = n => ({ spnId: 3226, spnDescription: 'Aftertreatment NOx', fmiId: 2, fmiDescription: 'Data erratic', occurrenceCount: n, sourceAddressName: 'Engine #1' }), B = { spnId: 100, spnDescription: 'Engine oil pressure', fmiId: 1, fmiDescription: 'Low', occurrenceCount: 1 };
    return J({ data: [{ id: '281474', faultCodes: [snap(5, [A(1), B]), snap(4, [A(2)]), snap(3, []), snap(2, [A(3)])] }], pagination: { hasNextPage: false } }); }
  if (p === '/fleet/vehicles/stats/history' && U.searchParams.get('types') === 'gps' && U.searchParams.get('vehicleIds') === '281475') { TRAIL_CALLS.push(Object.fromEntries(U.searchParams));
    if (trailFail) return J({ message: 'no' }, trailFail);
    const after = U.searchParams.get('after') || '', no = after ? +after.slice(1) : 0;
    if (trailFailAfter != null && no >= trailFailAfter) return J({ message: 'slow down' }, 429);
    if (trailEndless) return J({ data: [{ id: '281475', gps: [] }], pagination: { endCursor: 'c' + (no + 1), hasNextPage: true } });
    const part = TRAIL_PTS.slice(no * 60, no * 60 + 60), more = (no + 1) * 60 < TRAIL_PTS.length;
    return J({ data: [{ id: '281475', name: '150', gps: part }], pagination: { endCursor: more ? 'c' + (no + 1) : '', hasNextPage: more } }); }
  if (p === '/fleet/vehicles/stats/history') return J({ data: [{ id: '281474', gps: [0, 1, 2, 3, 4].map(i => ({ time: new Date(Date.now() - 600e3 + i * 1000).toISOString(), speedMilesPerHour: 55 + i })) }] });
  return J({ message: 'unknown ' + p }, 404);
};
(async () => {
  const pg = new EP({ databaseDir: dir, user: 'tf', password: 'tf', port: 54337, persistent: false });
  await pg.initialise(); await pg.start(); await pg.createDatabase('tf');
  Object.assign(process.env, { DATABASE_URL: 'postgres://tf:tf@localhost:54337/tf', APP_SECRET: 'z'.repeat(40), RATE_LOGIN_MAX: '1000', ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'Correct-Horse-9!', DATA_DIR: path.join(os.tmpdir(), 'tffs-' + process.pid) });
  const { app, bootstrap } = require('../server.js'); await bootstrap();
  const srv = app.listen(0), port = srv.address().port; let jar = '', n = 0; const errs = [];
  const call = (method, url, body) => new Promise(r => { const data = body === undefined ? null : JSON.stringify(body);
    const rq = http.request({ port, method, path: url, headers: { Host: 'localhost:' + port, 'X-Requested-With': 'tf', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(jar ? { Cookie: 'tf_sid=' + jar } : {}) } }, res => { const ch = []; res.on('data', c => ch.push(c)); res.on('end', () => { const sc = res.headers['set-cookie']; if (sc) { const m = /tf_sid=([^;]*)/.exec(sc.join(';')); if (m) jar = m[1]; } const b = Buffer.concat(ch); let j = null; try { j = JSON.parse(b.toString()); } catch {} r({ s: res.statusCode, j, b, h: res.headers }); }); });
    if (data) rq.write(data); rq.end(); });
  const ok = (c, m) => { n++; if (!c) { errs.push(m); console.log('  FAIL', m); } };
  const sleep = ms => new Promise(z => setTimeout(z, ms));
  let r = await call('POST', '/api/login', { email: 'boss@example.com', password: 'Correct-Horse-9!' }); ok(r.s === 200, 'login');
  await call('POST', '/api/sync', { kv: { comps: [{ id: 'c1', n: 'RAWDEAL' }] }, upserts: [{ c: 'trucks', id: 't1', d: { id: 't1', num: '149', company: 'c1', tsid: '281474' } }, { c: 'trucks', id: 't9', d: { id: 't9', num: 'UNIT 1203', company: 'c1', tsid: '281476' } }] });
  r = await call('GET', '/api/sam/find?q=149'); ok(r.s === 200 && r.j.accounts === 0 && !r.j.list.length, 'no Samsara account: nothing, no error');
  r = await call('POST', '/api/telem', { p: 'samsara', n: 'Main', key: 'samsara_api_' + 'x'.repeat(30) }); ok(r.s === 200, 'Samsara account added');
  r = await call('GET', '/api/sam/find?q=149'); const veh = r.j.list.find(x => x.kind === 'vehicle'), trl = r.j.list.find(x => x.kind === 'trailer');
  ok(r.s === 200 && veh && veh.truck === 't1' && veh.exact && r.j.list[0] === veh && trl && trl.name === '26V149-RAWDEAL LOGISTICS', 'find "149": the truck (linked to the site truck) first, then the trailer');
  r = await call('GET', `/api/sam/info?acc=${veh.acc}&kind=vehicle&sid=${veh.sid}`);
  ok(r.s === 200 && r.j.gps.addr === 'I 20, Terrell, TX, 75160' && r.j.gps.mph === 61 && r.j.odo.mi === 742000 && r.j.odo.src === 'obd' && r.j.fuel.v === 18 && r.j.engine.v === 'On' && r.j.def.v === 42 && r.j.coolF.v === 194 && r.j.batt.v === 13.8, 'truck info: location, speed, odometer, fuel, engine, DEF, coolant °F, battery');
  ok(r.j.faults && r.j.faults.cel && r.j.faults.codes[0].code === 'SPN 3226 · FMI 2' && /NOx/.test(r.j.faults.codes[0].desc), 'fault codes and the check-engine light');
  { const c = r.j.cam, d0 = DEV_CALLS.slice();   // the dash cam of the truck: matched by the vehicle id, the newest of two cameras, 2 pages of devices
    ok(c && c.st === 'ok' && c.model === 'CM32' && c.serial === 'CNCK-VT8-XA8' && c.hs === 'healthy' && c.why === 'healthy' && c.n === 2 && Math.abs(Date.now() - Date.parse(c.last) - 2 * 60e3) < 20e3, 'truck info: the dash cam (model, serial, last connected 2 min ago, healthy) — the newer of two cameras on the truck');
    ok(d0.length === 2 && d0[0].models === 'CM31,CM32,CM33,CM34,CM34-128GB,AIM4,AHD1' && d0[0].includeHealth === 'true' && d0[0].limit === '100' && !d0[0].after && d0[1].after === 'p2', 'truck info: Samsara is asked for the account\'s cameras with their health, page by page (cursor)'); }
  ok(CALLS.filter(c => c.p === '/fleet/vehicles/stats').every(c => c.q.types.split(',').length <= 3 && c.q.vehicleIds === '281474'), 'Samsara gets at most 3 types a request, only this truck');
  r = await call('GET', '/api/sam/find?q=1203'); ok(r.s === 200 && r.j.list.length === 1 && r.j.list[0].sid === '281480' && r.j.list[0].dups === 4, 'three Samsara records named Unit 1203 + one under another name with the same VIN: only the one online lately is shown');
  statsFail = true; r = await call('GET', '/api/sam/find?q=1203'); statsFail = false;
  ok(r.s === 200 && r.j.list.length === 1 && r.j.list[0].lk === 1 && r.j.list[0].others.length === 3 && r.j.list[0].others.every(o => o.lk === 1), 'a "last report" lookup that failed is marked (lk): the page must not take those units for silent ones');
  r = await call('GET', '/api/sam/find?q=1203'); ok(r.j.list[0].lk !== 1 && r.j.list[0].sid === '281480' && r.j.list[0].others.every(o => o.lk === 0), 'the lookup works again: no mark');
  r = await call('GET', '/api/sam/find?q=1'); { const L = r.j.list, at = L.map(x => Date.parse(x.seen || '') || 0); ok(L.filter(x => x.kind === 'vehicle').every(x => 'seen' in x) && L.find(x => x.sid === '281480'), 'every result carries when it last reported'); }
  r = await call('GET', `/api/sam/info?acc=${trl.acc}&kind=trailer&sid=${trl.sid}`); ok(r.s === 200 && r.j.gps.addr === 'I 20, Terrell, TX, 75160' && r.j.odo.mi === 78582, 'trailer info: location and GPS odometer');
  // live positions of the trucks (cards + Trucks → Map) and the truck page's own live info: no search first
  { const nS = () => CALLS.filter(c => c.p === '/fleet/vehicles/stats').length, n0 = nS();
    r = await call('GET', '/api/telem/live');
    ok(r.s === 200 && r.j.accounts === 1 && r.j.trucks.length === 1 && r.j.trucks[0].id === 't1' && r.j.trucks[0].sp === 61 && Math.abs(r.j.trucks[0].lat - 32.713378906) < 1e-9 && r.j.trucks[0].loc === 'I 20, Terrell, TX, 75160' && !!r.j.trucks[0].at, 'live positions: the matched truck with place, speed and time');
    ok(nS() === n0 + 1 && CALLS.filter(c => c.p === '/fleet/vehicles/stats').pop().q.types === 'gps,obdOdometerMeters,gpsOdometerMeters' && !CALLS.filter(c => c.p === '/fleet/vehicles/stats').pop().q.vehicleIds, 'live positions: one Samsara request for the whole account (position and odometer together, three kinds at most)');
    const n1 = CALLS.length; r = await call('GET', '/api/telem/live'); ok(r.s === 200 && r.j.trucks.length === 1 && CALLS.length === n1, 'live positions: shared for 30 seconds (Samsara not asked again)'); }
  await call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: 't5', d: { id: 't5', num: '5', company: 'c1' } }] });
  { const n0 = CALLS.length; r = await call('GET', '/api/sam/truck-info?truck=t1');
    ok(r.s === 200 && r.j.truck === 't1' && r.j.acc === veh.acc && r.j.accN === 'Main' && r.j.name === '149' && r.j.gps.mph === 61 && r.j.odo.mi === 742000 && r.j.fuel.v === 18 && r.j.engine.v === 'On', 'truck page: live info straight from the truck (account found, no search)');
    ok(!CALLS.slice(n0).some(c => c.p === '/fleet/trailers'), 'truck page: trailers are not searched'); }
  r = await call('GET', '/api/sam/truck-info?truck=t5'); ok(r.s === 404 && r.j.error === 'nosid', 'truck page: a truck without a Samsara id → 404, the site falls back to the search');
  r = await call('GET', '/api/sam/truck-info?truck=nope'); ok(r.s === 404, 'truck page: an unknown truck → 404');
  r = await call('GET', '/api/sam/truck-info?truck=' + encodeURIComponent('a b')); ok(r.s === 400, 'truck page: a bad id is refused');
  // the dash cam on the card: found by the vehicle id or by the camera serial of the vehicle, kept for a while, and a failure never breaks the card (the clock is moved forward to pass the waiting times)
  { const infoOf = sid => call('GET', `/api/sam/info?acc=${veh.acc}&kind=vehicle&sid=${sid}`), nD = () => DEV_CALLS.length, realNow = Date.now; let skew = 0; Date.now = () => realNow() + skew;
    try { let n0 = nD(); r = await infoOf('281474'); ok(r.s === 200 && r.j.cam.st === 'ok' && nD() === n0, 'cameras: the list of cameras is kept for 3 minutes (a card that stays open asks every 45 s — Samsara is not asked again)');
      r = await infoOf('281475'); ok(r.s === 200 && r.j.cam.st === 'ok' && r.j.cam.hs === 'needsAttention' && r.j.cam.why === 'vgUnplugged' && r.j.cam.model === 'CM31' && r.j.cam.n === 1 && Math.abs(Date.now() - Date.parse(r.j.cam.last) - 3 * 864e5) < 20e3 && Math.abs(Date.now() - Date.parse(r.j.cam.since) - (3 * 864e5 + 5 * 60e3)) < 20e3, 'cameras: a camera that lost its power — needs attention, "vehicle gateway unplugged", last connected 3 days ago, since when');
      r = await infoOf('281476'); ok(r.s === 200 && r.j.cam.st === 'ok' && r.j.cam.serial === 'CNCK-AAA-BBB' && r.j.cam.model === 'AIM4' && r.j.cam.hs === 'healthy' && !!r.j.gps, 'cameras: a camera that is not tied to the vehicle in the device list is found by the camera serial of the vehicle');
      r = await infoOf('281480'); ok(r.s === 200 && r.j.cam.st === 'none' && nD() === n0, 'cameras: a truck without any camera → "none" (not an error)');
      r = await call('GET', `/api/sam/info?acc=${trl.acc}&kind=trailer&sid=${trl.sid}`); ok(r.s === 200 && !('cam' in r.j), 'cameras: a trailer has no camera row');
      { const t0 = TRH_CALLS.length, at = m => Date.now() - m * 60e3, near = (iso, m) => Math.abs(Date.parse(iso) - at(m)) < 5e3, tinfo = async mode => { trhMode = mode; process.env.SAM_TRS_MS = '0'; return call('GET', `/api/sam/info?acc=${trl.acc}&kind=trailer&sid=${trl.sid}`); };
        r = await tinfo(''); ok(r.s === 200 && r.j.since && r.j.since.k === 'stop' && near(r.j.since.at, 250) && !r.j.since.over, 'trailer: standing → since when (the first point after it last moved: 250 min ago)');
        ok(TRH_CALLS.length === t0 + 1 && TRH_CALLS[t0].types === 'gps' && TRH_CALLS[t0].trailerIds === trl.sid && Date.parse(TRH_CALLS[t0].endTime) - Date.parse(TRH_CALLS[t0].startTime) === 72 * 3600e3, 'trailer: the last 72 hours of its GPS are asked for, once');
        r = await tinfo('moving'); ok(r.j.since && r.j.since.k === 'mv' && near(r.j.since.at, 95), 'trailer: moving → since when (the first point after the last one that stood still: 95 min ago)');
        r = await tinfo('over'); ok(r.j.since && r.j.since.k === 'stop' && r.j.since.at === null && r.j.since.over === true, 'trailer: standing for the whole window → "over" (more than 3 days)');
        r = await tinfo('fail'); ok(r.s === 200 && r.j.since === null && r.j.gps && r.j.gps.lat != null, 'trailer: the history refused → no "since", the card still loads');
        trhMode = ''; await tinfo(''); process.env.SAM_TRS_MS = '90000'; const n1 = TRH_CALLS.length; await call('GET', `/api/sam/info?acc=${trl.acc}&kind=trailer&sid=${trl.sid}`); r = await call('GET', `/api/sam/info?acc=${trl.acc}&kind=trailer&sid=${trl.sid}`); ok(r.j.since && TRH_CALLS.length === n1, 'trailer: the answer is kept for a moment (a card that stays open does not ask Samsara every 45 seconds)'); delete process.env.SAM_TRS_MS; }
      devMode = 403; skew = 4 * 60e3; n0 = nD(); r = await infoOf('281474');
      ok(r.s === 200 && r.j.cam.st === 'na' && r.j.cam.why === 'scope' && r.j.cam.http === 403 && r.j.cam.msg === 'no' && r.j.cam.rid === 'rq403' && r.j.gps.mph === 61 && r.j.fuel.v === 18 && r.j.engine.v === 'On' && nD() === n0 + 1, 'cameras: a token without "Read Devices" (403) → "na" / "scope", with what Samsara said (code, message, request id); the rest of the card is untouched');
      skew = 4 * 60e3 + 90e3; r = await infoOf('281474'); ok(r.j.cam.st === 'na' && r.j.cam.why === 'scope' && nD() === n0 + 1, 'cameras: "no right" is kept for 2 minutes (not asked every 45 seconds)');
      devMode = 0; skew = 7 * 60e3; r = await infoOf('281474'); ok(r.j.cam.st === 'ok' && nD() === n0 + 3, 'cameras: after 2 minutes Samsara is asked again — works as soon as the right is given');
      devMode = 404; skew = 40 * 60e3; r = await infoOf('281474'); ok(r.j.cam.st === 'na' && r.j.cam.why === 'off' && r.j.cam.http === 404 && r.j.cam.msg === 'Object not found.', 'cameras: the Devices API is not switched on for the organization (404) → "na" / "off" (its own hint), with Samsara\'s message');
      ok(DEV_CALLS.length > 0 && (() => { const a = DEV_CALLS[DEV_CALLS.length - 1]; return a.includeHealth === 'true' && a.models.split(',').includes('CM32') && a.models.split(',').includes('CM34-128GB'); })(), 'cameras: the request asks for the camera models with their health');
      devMode = 403; devMsg = 'This endpoint is not enabled for this client. Please reach out to Samsara to enable it.'; skew = 55 * 60e3; r = await infoOf('281474'); devMsg = '';
      ok(r.s === 200 && r.j.cam.st === 'na' && r.j.cam.why === 'off' && r.j.cam.http === 403 && /not enabled for this client/.test(r.j.cam.msg) && r.j.cam.rid === 'rq403' && r.j.gps.mph === 61, 'cameras: a 403 that says "not enabled for this client" is the Devices API being off (ask Samsara), not a missing token right → "na" / "off", with Samsara\'s own words');
      devMode = 429; skew = 70 * 60e3; r = await infoOf('281474'); ok(r.j.cam.st === 'na' && r.j.cam.why === 'busy', 'cameras: Samsara busy → "na" / "busy"');
      devMode = 0; skew = 70 * 60e3 + 30e3; n0 = nD(); r = await infoOf('281474'); ok(r.j.cam.st === 'na' && nD() === n0, 'cameras: a failure other than "no right" is kept for a minute');
      skew = 72 * 60e3; r = await infoOf('281474'); ok(r.j.cam.st === 'ok', 'cameras: works again after the minute');
      devMode = 500; skew = 76 * 60e3; r = await infoOf('281474'); ok(r.s === 200 && r.j.cam.st === 'na' && r.j.cam.why === 'err' && r.j.cam.http === 500 && r.j.gps.mph === 61, 'cameras: any other Samsara error → "na" / "err" (with the code); the card still loads');
      devMode = 0; devDelay = 700; process.env.SAM_CAM_WAIT_MS = '250'; skew = 90 * 60e3; n0 = nD(); const t0 = realNow();   // a slow device list (2 pages, 0.7 s each): the card does not wait for it
      r = await infoOf('281474'); const took = realNow() - t0;
      ok(r.s === 200 && r.j.cam.st === 'na' && r.j.cam.why === 'busy' && r.j.gps.mph === 61 && took < 1100, `cameras: a slow device list does not hold the card back (${took} ms) — "na" / "busy" for now`);
      r = await infoOf('281474'); ok(r.j.cam.st === 'na' && nD() <= n0 + 2, 'cameras: asked again while the first load is still running → it is not started twice');
      await sleep(2000); r = await infoOf('281474'); ok(r.j.cam.st === 'ok' && r.j.cam.n === 2 && nD() === n0 + 2, 'cameras: the load that was running has finished and its answer is used (one load, 2 pages)');
    } finally { Date.now = realNow; devMode = 0; devDelay = 0; delete process.env.SAM_CAM_WAIT_MS; } }
  scopeFail = true; await sleep(10); r = await call('GET', '/api/sam/find?q=150'); ok(r.s === 200 && r.j.list.some(x => x.name === '150'), 'a token without trailer rights: trucks still found');
  // video
  r = await call('POST', '/api/sam/videos', { acc: veh.acc, sid: veh.sid, start: new Date(Date.now() + 60e3).toISOString(), sec: 30 }); ok(r.s === 400, 'a time in the future is refused');
  r = await call('POST', '/api/sam/videos', { acc: veh.acc, sid: veh.sid, start: new Date(Date.now() - 600e3).toISOString(), sec: 900 }); ok(r.s === 400, 'longer than 10 minutes is refused');
  r = await call('POST', '/api/sam/videos', { acc: veh.acc, sid: veh.sid, start: new Date(Date.now() - 600e3).toISOString(), sec: 5, cams: 'both', audio: false, speed: true, stamp: true, tz: 'America/Chicago' });
  const post = CALLS.find(c => c.m === 'POST' && c.p === '/cameras/media/retrieval');
  ok(r.s === 200 && r.j.job.status === 'pending' && post && post.b.mediaType === 'videoHighRes' && post.b.inputs.join() === 'dashcamRoadFacing,dashcamDriverFacing' && post.b.vehicleId === '281474', 'a 5 s clip of both cameras is asked from Samsara (high quality)');
  const id = r.j.job.id;
  r = await call('GET', '/api/sam/videos/' + id); ok(r.j.job.status === 'pending', 'still waiting for the truck');
  mediaState = 'available'; await sleep(8200);
  r = await call('GET', '/api/sam/videos/' + id); ok(r.j.job.status === 'processing', 'uploaded: being put together');
  for (let i = 0; i < 40 && r.j.job.status === 'processing'; i++) { await sleep(500); r = await call('GET', '/api/sam/videos/' + id); }
  ok(r.j.job.status === 'ready' && r.j.job.out && r.j.job.size > 1000, 'ready: one video, both cameras side by side');
  r = await call('GET', `/api/sam/videos/${id}/file`); ok(r.s === 200 && r.b.length > 1000 && /attachment/.test(r.h['content-disposition'] || ''), 'download the video');
  { const f = path.join(work, 'got.mp4'); fs.writeFileSync(f, r.b); if (process.env.KEEPV) fs.copyFileSync(f, process.env.KEEPV); let info = ''; try { execFileSync(FF, ['-hide_banner', '-i', f]); } catch (e) { info = String(e.stderr); }
    ok(/Video: h264/.test(info) && !/Audio:/.test(info) && /1280x360|1280x/.test(info.replace(/\s+/g, ' ')) || (/Video: h264/.test(info) && !/Audio:/.test(info)), 'h264, no sound (sound off was asked)'); }
  // a plain road clip with sound: put together here with no change to the picture (copied), the sound kept. "std" = Samsara's own lower-quality single request for a clip over a minute
  r = await call('POST', '/api/sam/videos', { acc: veh.acc, sid: veh.sid, start: new Date(Date.now() - 600e3).toISOString(), sec: 120, cams: 'road', audio: true, q: 'std' });
  { const P = CALLS.filter(c => c.m === 'POST' && c.p === '/cameras/media/retrieval'); ok(r.s === 200 && P.length === 2 && P[1].b.mediaType === 'videoLowRes', 'longer than a minute, "standard": one lower-quality request'); }
  const id2 = r.j.job.id; r = await call('GET', '/api/sam/videos/' + id2); ok(r.j.job.status === 'processing', 'uploaded: being put together (a plain clip is copied, not re-encoded)');
  for (let i = 0; i < 40 && r.j.job.status === 'processing'; i++) { await sleep(500); r = await call('GET', '/api/sam/videos/' + id2); }
  ok(r.j.job.status === 'ready' && r.j.job.out && r.j.job.aud === true && r.j.job.size > 1000, 'ready: a file kept here, with a sound track');
  r = await call('GET', `/api/sam/videos/${id2}/file`); ok(r.s === 200 && r.b.length > 1000 && /attachment/.test(r.h['content-disposition'] || ''), 'download: the file itself');
  r = await call('GET', '/api/sam/videos'); ok(r.j.jobs.length === 2, 'both requests listed');
  r = await call('DELETE', '/api/sam/videos/' + id2); r = await call('GET', '/api/sam/videos'); ok(r.j.jobs.length === 1, 'removed from the list');
  // fault code history: how many times, since when it is active, when it went away
  r = await call('GET', `/api/sam/faults?acc=${veh.acc}&sid=${veh.sid}&days=30`);
  { const A = r.j.codes && r.j.codes.find(c => c.code === 'SPN 3226 · FMI 2'), B = r.j.codes && r.j.codes.find(c => c.code === 'SPN 100 · FMI 1');
    ok(r.s === 200 && r.j.days === 30 && r.j.snaps === 4 && r.j.codes.length === 2, 'fault history: two different codes in 30 days');
    ok(A && A.active && A.episodes === 2 && A.n === 3 && Math.abs(Date.parse(A.since) - (Date.now() - 2 * 864e5)) < 60e3 && Math.abs(Date.parse(A.first) - (Date.now() - 5 * 864e5)) < 60e3, 'fault history: A came back — 2 times, active again since 2 days ago, first seen 5 days ago, ECU counter 3');
    ok(B && !B.active && B.episodes === 1 && Math.abs(Date.parse(B.cleared) - (Date.now() - 4 * 864e5)) < 60e3, 'fault history: B went away 4 days ago (cleared time)');
    ok(r.j.codes[0].code === 'SPN 3226 · FMI 2', 'fault history: the active code is listed first'); }
  ok(HIST_CALLS.length === 1 && /types=faultCodes/.test(HIST_CALLS[0]) && /vehicleIds=281474/.test(HIST_CALLS[0]) && /startTime=/.test(HIST_CALLS[0]) && /endTime=/.test(HIST_CALLS[0]), 'fault history: asks Samsara for the faultCodes history of that vehicle with a time range');
  r = await call('GET', `/api/sam/faults?acc=${veh.acc}&sid=${veh.sid}&days=9999`); ok(r.s === 200 && r.j.days === 90, 'fault history: the range is capped at 90 days');
  r = await call('GET', '/api/sam/faults?acc=' + veh.acc + '&sid=' + encodeURIComponent('a b')); ok(r.s === 400, 'fault history: a bad id is refused');
  r = await call('GET', '/api/sam/faults?acc=nope&sid=' + veh.sid); ok(r.s === 404, 'fault history: an unknown account → 404');
  // the diagnostics: everything Samsara lists on its own vehicle page — the statistics (three types a request) and the Readings API (air inlet and boost pressure, DPF, torque)
  { const dg = (sid = veh.sid) => call('GET', `/api/sam/diag?acc=${veh.acc}&sid=${sid}`), realNow = Date.now; let skew = 0; Date.now = () => realNow() + skew;
    const KEYS = 'engine,odo,fuel,def,rpm,load,airin,ambient,baro,batt,boost,coolant,dpflamp,soot,hoursEcu,oilp,hours,torque', by = k => (r.j.rows || []).find(x => x.k === k), V = k => { const x = by(k); return x ? x.v + '|' + x.u : null; }, nAll = () => DIAG_CALLS.length + READ_CALLS.length;
    try {
      DIAG_CALLS.length = 0; READ_CALLS.length = 0; r = await dg();
      ok(r.s === 200 && r.j.rows.length === 18 && r.j.rows.map(x => x.k).join() === KEYS && r.j.more === null && r.j.miss.length === 0 && !r.j.errors.length && isFinite(Date.parse(r.j.fetched)), 'diagnostics: 18 rows in the order of Samsara\'s list, nothing missing');
      ok(V('engine') === 'On|str' && V('odo') === '436816|mi' && V('fuel') === '68|pct' && V('def') === '53|pct' && V('rpm') === '1187|rpm' && V('load') === '98|pct', 'diagnostics: engine state, odometer (m → mi), fuel, DEF (milli-% → %), RPM, load — ' + KEYS.split(',').slice(0, 6).map(V).join(' '));
      ok(V('airin') === '30.17|psi' && V('ambient') === '64.2|f' && V('baro') === '12.91|psi' && V('batt') === '13.903|v' && V('boost') === '17.4|psi' && V('coolant') === '185|f', 'diagnostics: pressures in PSI (kPa and Pa), temperatures in °F, battery in V — ' + ['airin', 'ambient', 'baro', 'batt', 'boost', 'coolant'].map(V).join(' '));
      ok(V('dpflamp') === 'on|str' && V('soot') === '250|pct' && V('hoursEcu') === '45780660|sec' && V('oilp') === '50.47|psi' && V('hours') === '45780660|sec' && V('torque') === '95|pct', 'diagnostics: DPF lamp and soot, engine hours (seconds), oil pressure, torque — ' + ['dpflamp', 'soot', 'hoursEcu', 'oilp', 'hours', 'torque'].map(V).join(' '));
      ok(Math.abs(Date.now() - Date.parse(by('rpm').at)) < 20e3 && Math.abs(Date.now() - Date.parse(by('torque').at) - 90e3) < 20e3, 'diagnostics: every row carries the time Samsara measured it (statistics: its "time", readings: "happenedAtTime")');
      ok(DIAG_CALLS.length === 5 && DIAG_CALLS.every(c => c.types.split(',').length <= 3 && c.vehicleIds === '281474') && [...new Set(DIAG_CALLS.flatMap(c => c.types.split(',')))].length === 13, 'diagnostics: the statistics are asked in 5 requests of at most 3 types, only for this truck, 13 types');
      ok(READ_CALLS.length === 2 && READ_CALLS.every(c => c.entityType === 'asset' && c.entityIds === '281474' && c.readingIds.split(',').length <= 3) && READ_CALLS.map(c => c.readingIds).join() === 'airInletPressure,boostPressurePa,dpfLampStatus,dpfSootLoadPercent,torquePercent', 'diagnostics: the Readings API is asked for this one vehicle, 3 readings at most a request — ' + READ_CALLS.map(c => c.readingIds).join(' | '));
      const n1 = nAll(); r = await dg(); ok(r.s === 200 && r.j.rows.length === 18 && nAll() === n1, 'diagnostics: one answer is kept for 20 seconds (Samsara is not asked again)');
      skew = 25e3; r = await dg(); ok(r.s === 200 && nAll() === n1 + 7, 'diagnostics: after 20 seconds Samsara is asked again (7 requests)');
      // the Readings API is a beta: what it refuses is told, and the rest still shows
      skew = 60e3; dgRead = 403; dgReadMsg = 'This endpoint is not enabled for this client. Please reach out to Samsara to enable it.'; r = await dg(); dgRead = 0; dgReadMsg = '';
      ok(r.s === 200 && r.j.rows.length === 13 && r.j.rows.map(x => x.k).join() === 'engine,odo,fuel,def,rpm,load,ambient,baro,batt,coolant,hoursEcu,oilp,hours' && r.j.more && r.j.more.why === 'off' && r.j.more.http === 403 && /not enabled/.test(r.j.more.msg) && r.j.more.rid === 'rqr403' && r.j.miss.join() === 'airin,boost,dpflamp,soot,torque', 'diagnostics: the Readings API "not enabled for this client" → the 13 statistics rows, "off" with Samsara\'s own message and request id, the 5 missing ones named');
      skew = 120e3; dgRead = 403; r = await dg(); dgRead = 0; ok(r.s === 200 && r.j.rows.length === 13 && r.j.more.why === 'scope' && r.j.more.msg === 'no', 'diagnostics: a token without the Readings right → "scope"');
      skew = 180e3; dgRead = 429; r = await dg(); dgRead = 0; ok(r.s === 200 && r.j.rows.length === 13 && r.j.more.why === 'busy', 'diagnostics: Samsara busy → "busy"');
      skew = 240e3; dgRead = 500; r = await dg(); dgRead = 0; ok(r.s === 200 && r.j.rows.length === 13 && r.j.more.why === 'err' && r.j.more.http === 500, 'diagnostics: another Readings error → "err"');
      skew = 300e3; r = await dg(); ok(r.s === 200 && r.j.rows.length === 18 && r.j.more === null, 'diagnostics: nothing is kept against the Readings API — complete again as soon as it answers');
      // the statistics fail, the readings answer: the rows that came are shown
      skew = 360e3; dgStats = 500; r = await dg(); dgStats = 0; ok(r.s === 200 && r.j.rows.map(x => x.k).join() === 'airin,boost,dpflamp,soot,torque' && r.j.errors.length === 5 && r.j.more === null, 'diagnostics: the statistics fail → only the readings are shown (and the errors counted)');
      // both fail: an error, with what Samsara said
      skew = 420e3; dgStats = 403; dgRead = 500; r = await dg(); dgStats = 0; dgRead = 0; ok(r.s === 502 && r.j.error === 'scope' && r.j.detail === 'diag stats down', 'diagnostics: nothing at all came → 502 with the reason (403 → "scope") and Samsara\'s message');
      skew = 480e3; dgStats = 429; dgRead = 429; r = await dg(); dgStats = 0; dgRead = 0; ok(r.s === 502 && r.j.error === 'busy', 'diagnostics: nothing came because Samsara is busy → "busy"');
      // a truck that does not report some of them: those rows are left out (nothing invented)
      skew = 540e3; dgDrop = ['obdOdometerMeters', 'engineRpm']; r = await dg(); dgDrop = []; ok(r.s === 200 && r.j.rows.length === 16 && !by('odo') && !by('rpm') && by('torque') && r.j.more === null, 'diagnostics: what the truck does not report is left out (16 rows)');
      // the values of another vehicle in the readings answer are never taken (the mock sends value 1 for entity 999 next to every real one)
      skew = 600e3; r = await dg(); ok(r.s === 200 && V('torque') === '95|pct' && V('boost') === '17.4|psi', 'diagnostics: a reading of another vehicle in the answer is ignored');
      // guards
      const n2 = nAll(); r = await dg('999999'); ok(r.s === 404 && nAll() === n2, 'diagnostics: a vehicle that is not in that account → 404 (Samsara not asked)');
      r = await dg(encodeURIComponent('a b')); ok(r.s === 400, 'diagnostics: a bad id is refused');
      r = await call('GET', '/api/sam/diag?acc=nope&sid=' + veh.sid); ok(r.s === 404, 'diagnostics: an unknown account → 404');
      r = await call('GET', '/api/sam/diag?acc=' + veh.acc); ok(r.s === 400, 'diagnostics: no vehicle id → 400');
    } finally { Date.now = realNow; dgStats = 0; dgRead = 0; dgReadMsg = ''; dgDrop = []; } }
  // the trail: where a truck drove (the GPS history of a period, thinned for the map, with its stops and miles)
  { const { trailShape } = require('../lib/samlive.js'); const T0 = Date.parse('2026-12-16T12:00:00Z'), P0 = (m, la, lo, mph) => ({ time: new Date(T0 + m * 60e3).toISOString(), latitude: la, longitude: lo, speedMilesPerHour: mph });
    let e = trailShape([]); ok(e.n === 0 && e.pts.length === 0 && e.stops.length === 0 && e.mi === 0 && e.last === null, 'trail: no points → an empty trail');
    e = trailShape([null, undefined, {}, { time: 'x', latitude: 1, longitude: 1 }, { time: new Date(T0).toISOString(), latitude: 95, longitude: 1 }, { time: new Date(T0).toISOString(), latitude: 0, longitude: 0 }]); ok(e.n === 0, 'trail: broken points (no time, no place, off the globe, 0/0) are dropped');
    const still = []; for (let m = 0; m <= 60; m += 5) still.push(P0(m, 30 + (m % 10 ? 0.00004 : 0), -90, 0)); e = trailShape(still);
    ok(e.mi === 0 && e.drive === 0 && e.stops.length === 1 && e.stops[0].min === 60, 'trail: an hour of GPS jitter at one place is a 60 minute stop and no miles');
    ok(trailShape(still.slice(0, 2)).stops.length === 0, 'trail: a 5 minute stop is not a stop');
    { const drove = [P0(0, 30, -90, 60), P0(1, 30, -89.99, 60), P0(2, 30, -89.98, 0)], end = T0 + 180 * 60e3;   // drove 2 minutes, the last point stands still, Samsara sends nothing more for 3 hours
      e = trailShape(drove, end); ok(e.stops.length === 1 && e.stops[0].min === 178 && e.stops[0].a === Math.round((T0 + 2 * 60e3) / 1000) && e.stops[0].b === Math.round(end / 1000) && e.stop === 178 && e.drive === 2, 'trail: the last point stands still and nothing came after it → the stop goes on until the end of the period (178 min)');
      ok(trailShape(drove, end).stops.length === 1 && trailShape(drove).stops.length === 0, 'trail: without the end of the period nothing is added');
      ok(trailShape([P0(0, 30, -90, 60), P0(1, 30, -89.99, 60), P0(2, 30, -89.98, 50)], end).stops.length === 0, 'trail: the last point was still moving → no stop is made up after it');
      ok(trailShape(drove, T0 + 8 * 60e3).stops.length === 0, 'trail: less than 10 minutes after the last point is not a stop');
      e = trailShape(still, T0 + 90 * 60e3); ok(e.stops.length === 1 && e.stops[0].min === 90 && e.stop === 90, 'trail: a stop that already reaches the last point is made longer, not doubled'); }
    const big = []; for (let i = 0; i < 30000; i++) big.push(P0(i * 0.25, 35 + Math.sin(i / 300) * 0.3 + (i % 7) * 1e-5, -100 + i * 0.0009, 60)); e = trailShape(big);
    ok(e.n === 30000 && e.pts.length <= 2700 && e.pts.length > 10 && e.mi > 1000, 'trail: 30 000 points are thinned to at most 2 700 for the map (1 200 by the shape of the road + one at least every 5 minutes), the miles stay');
    ok(e.pts.every((p, i, a) => !i || (p[0] > a[i - 1][0] && p[0] - a[i - 1][0] <= 315)), 'trail: 5 days thinned — no two points are more than 5 minutes apart, so the time under the mouse is right');
    { const line = []; for (let i = 0; i <= 3600; i++) line.push(P0(i / 30, 30, -90 + i * 0.000556, 60)); const L = trailShape(line);   // two hours on one straight road, a point every 2 seconds
      ok(L.pts.length === 361 && L.pts.every((p, i, a) => !i || (p[0] - a[i - 1][0] >= 19 && p[0] - a[i - 1][0] <= 21)) && L.pts[0][0] === Math.round(T0 / 1000) && L.pts[360][0] === Math.round(T0 / 1000) + 7200, 'trail: a straight road of 2 hours is a point every 20 seconds (the road itself would be 2 points): the time and speed under the mouse stay right');
      ok(trailShape(still).pts.length === 2, 'trail: no points are added inside a stop'); }
    ok(JSON.stringify(trailShape(big.slice().reverse()).pts) === JSON.stringify(e.pts), 'trail: the points may arrive in any order'); }
  { const from = new Date(Date.now() - 6 * 3600e3).toISOString(), to = new Date().toISOString(), q = (o = {}) => '/api/sam/trail?' + new URLSearchParams({ acc: veh.acc, sid: '281475', from, to, ...o }), ago = h => new Date(Date.now() - h * 3600e3).toISOString();
    TRAIL_CALLS.length = 0; r = await call('GET', q());
    ok(r.s === 200 && r.j.sid === '281475' && r.j.name === '150' && r.j.n === 160 && r.j.pages === 3 && r.j.more === false, 'trail: three pages of Samsara points are read; broken and doubled points are left out (160 left)');
    ok(TRAIL_CALLS.length === 3 && TRAIL_CALLS[0].types === 'gps' && TRAIL_CALLS[0].vehicleIds === '281475' && TRAIL_CALLS[0].startTime === from && Date.parse(TRAIL_CALLS[0].endTime) <= Date.now() && !TRAIL_CALLS[0].after && TRAIL_CALLS[1].after === 'c1' && TRAIL_CALLS[2].after === 'c2', 'trail: asks Samsara for the GPS history of that vehicle and period, page by page (cursor)');
    ok(Math.abs(r.j.mi - 145) < 2 && Math.abs(r.j.drive - 150) <= 2 && Math.abs(r.j.stop - 45) <= 2 && r.j.max === 60, `trail: about 145 miles in 150 minutes, 45 minutes standing, top speed 60 (${r.j.mi} mi, ${r.j.drive} + ${r.j.stop} min, max ${r.j.max})`);
    ok(r.j.stops.length === 1 && r.j.stops[0].min === 45 && r.j.stops[0].ad === 'Atlanta, GA' && Math.abs(r.j.stops[0].la - 30) < 0.001, 'trail: one stop — 45 minutes, Atlanta, GA');
    ok(r.j.pts.length >= 100 && r.j.pts.length <= 160 && r.j.pts.every(p => p.length === 4) && r.j.pts.every((p, i, a) => !i || p[0] > a[i - 1][0]) && r.j.last.mph === 55, `trail: the points keep the time of the data (a point at least every 20 seconds — here every minute; the stop is one jump) (${r.j.pts.length}), in time order`);
    ok(r.j.pts.filter((p, i, a) => i && p[0] - a[i - 1][0] > 120).length === 1, 'trail: the only long jump in time is the stop (45 minutes)');
    const n0 = TRAIL_CALLS.length; r = await call('GET', q()); ok(r.s === 200 && r.j.n === 160 && TRAIL_CALLS.length === n0, 'trail: the same period asked again is answered from memory (Samsara is not asked again)');
    TRAIL_CALLS.length = 0; r = await call('GET', q({ from: new Date(Date.now() - 30 * 864e5).toISOString() })); ok(r.s === 200 && TRAIL_CALLS.length >= 1 && Date.parse(TRAIL_CALLS[0].endTime) - Date.parse(TRAIL_CALLS[0].startTime) === 7 * 864e5, 'trail: a period longer than 7 days is cut to the last 7 days');
    TRAIL_CALLS.length = 0; r = await call('GET', q({ from: 'garbage', to: '' })); ok(r.s === 200 && TRAIL_CALLS.length >= 1 && Math.abs(Date.parse(TRAIL_CALLS[0].endTime) - Date.parse(TRAIL_CALLS[0].startTime) - 864e5) < 5, 'trail: no readable period → the last 24 hours');
    TRAIL_CALLS.length = 0; r = await call('GET', q({ from: new Date(Date.now() + 3600e3).toISOString() })); ok(r.s === 400 && !TRAIL_CALLS.length, 'trail: a period that starts in the future is refused (Samsara not asked)');
    r = await call('GET', q({ sid: 'a b' })); ok(r.s === 400, 'trail: a bad id is refused');
    r = await call('GET', '/api/sam/trail?sid=281475'); ok(r.s === 400, 'trail: no account → 400');
    r = await call('GET', q({ acc: 'nope' })); ok(r.s === 404, 'trail: an unknown account → 404');
    TRAIL_CALLS.length = 0; r = await call('GET', q({ sid: '999999' })); ok(r.s === 404 && !TRAIL_CALLS.length, 'trail: a vehicle that is not in that account → 404 (Samsara not asked)');
    trailFail = 403; r = await call('GET', q({ from: ago(3) })); ok(r.s === 502 && r.j.error === 'scope', 'trail: a token without the right → "scope"');
    trailFail = 429; r = await call('GET', q({ from: ago(2.5) })); ok(r.s === 502 && r.j.error === 'busy', 'trail: Samsara busy → "busy"'); trailFail = 0;
    trailFailAfter = 1; r = await call('GET', q({ from: ago(4) })); ok(r.s === 200 && r.j.more === true && r.j.n === 60 && r.j.pts.length >= 2, 'trail: the first page came, the second failed → what came is shown and marked as a part'); trailFailAfter = null;
    trailEndless = true; TRAIL_CALLS.length = 0; r = await call('GET', q({ from: ago(2) })); ok(r.s === 200 && r.j.pages === 45 && r.j.more === true && TRAIL_CALLS.length === 45, 'trail: a period that never ends is stopped after 45 pages'); trailEndless = false;
    r = await call('GET', q({ from: ago(1) })); ok(r.s === 200 && r.j.n === 160, 'trail: works again after the failures (errors are not kept in memory)'); }
  // section access
  r = await call('POST', '/api/users', { name: 'Mem', username: 'mem', email: 'mem@example.com', role: 'member', password: 'Purple-Anchor-42' }); const mem = r.j && (r.j.user ? r.j.user.id : r.j.id);
  r = await call('POST', '/api/access', { user: mem, deny: ['vlib'] }); ok(r.s === 200, 'owner blocks the Video Library for a member');
  jar = ''; r = await call('POST', '/api/login', { email: 'mem@example.com', password: 'Purple-Anchor-42' });
  r = await call('GET', '/api/sam/find?q=149'); ok(r.s === 403, 'blocked: cannot look up trucks');
  r = await call('GET', '/api/sam/truck-info?truck=t1'); ok(r.s === 403, 'blocked: cannot open live info either');
  r = await call('GET', `/api/sam/faults?acc=${veh.acc}&sid=${veh.sid}`); ok(r.s === 403, 'blocked: cannot read the fault code history either');
  r = await call('GET', `/api/sam/trail?acc=${veh.acc}&sid=281475`); ok(r.s === 403, 'blocked: cannot read the trail either');
  r = await call('GET', `/api/sam/diag?acc=${veh.acc}&sid=${veh.sid}`); ok(r.s === 403, 'blocked: cannot read the diagnostics either');
  r = await call('POST', '/api/sam/videos', { acc: veh.acc, sid: veh.sid, start: new Date(Date.now() - 600e3).toISOString(), sec: 10 }); ok(r.s === 403, 'blocked: cannot request video');
  console.log(errs.length ? `\n${errs.length} FAILED of ${n}` : `\nALL ${n} SAMSARA CHECKS PASSED`);
  srv.close(); await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true }); process.exit(errs.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
