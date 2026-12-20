'use strict';
// Video Library: live truck / trailer info from Samsara (location, odometer, fuel, engine, fault codes) and dash-cam video requests.
// Info is read with GET only. A video is one POST to Samsara's media retrieval (it uses the organization's video quota),
// then the clip is downloaded and, when asked, cut together here with ffmpeg: both cameras side by side, no sound, speed / time on the picture.
const fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process');
const MI = 1609.344, KVJ = 'samvid';
const s = (v, n = 120) => String(v == null ? '' : v).slice(0, n);
const num = v => (v === null || v === undefined || v === '' || !isFinite(+v) ? null : +v);
let FF = 'ffmpeg'; try { FF = require('ffmpeg-static') || 'ffmpeg'; } catch { }
const FONTS = path.join(__dirname, '..', 'assets', 'fonts');

function faultsOf(f) {
  if (!f || typeof f !== 'object') return null; const codes = [], o = { at: f.time || null, cel: false, lights: [] };
  const j = f.j1939; if (j) { const L = j.checkEngineLights || {}; ['warningIsOn', 'emissionsIsOn', 'protectIsOn', 'stopIsOn'].forEach(k => { if (L[k]) o.lights.push(k.replace('IsOn', '')); });
    (Array.isArray(j.diagnosticTroubleCodes) ? j.diagnosticTroubleCodes : []).forEach(c => codes.push({ src: 'J1939', code: `SPN ${c.spnId ?? '?'} · FMI ${c.fmiId ?? '?'}`, desc: s([c.spnDescription, c.fmiDescription || c.fmiText].filter(Boolean).join(' — '), 240), n: num(c.occurrenceCount), ecu: s(c.sourceAddressName || c.txId, 60) })); }
  const b = f.obdii; if (b) { if (b.checkEngineLightIsOn) o.cel = true; (Array.isArray(b.diagnosticTroubleCodes) ? b.diagnosticTroubleCodes : []).forEach(t => ['confirmedDtcs', 'pendingDtcs', 'permanentDtcs'].forEach(k => (Array.isArray(t[k]) ? t[k] : []).forEach(c => codes.push({ src: 'OBD-II' + (k === 'pendingDtcs' ? ' (pending)' : k === 'permanentDtcs' ? ' (permanent)' : ''), code: s(c.dtcShortCode || c.dtcId, 30), desc: s(c.dtcDescription, 240), ecu: s(t.txId, 30) })))); }
  const p = f.passenger || f.oem; if (p && Array.isArray(p.diagnosticTroubleCodes)) p.diagnosticTroubleCodes.forEach(c => codes.push({ src: 'OEM', code: s(c.code || c.dtcShortCode, 30), desc: s(c.description || c.dtcDescription, 240) }));
  if (o.lights.length) o.cel = true; o.codes = codes.slice(0, 60); return o;
}

/* ---------- a truck's trail: the GPS points of a period, shaped for the map ---------- */
// Pure: the points Samsara gave (any order, maybe doubled or broken) → the line to draw (thinned), the places where the truck stood still, and the totals.
const hav = (a, b) => { const r = Math.PI / 180, dLa = (b.la - a.la) * r, dLo = (b.lo - a.lo) * r, x = Math.sin(dLa / 2) ** 2 + Math.cos(a.la * r) * Math.cos(b.la * r) * Math.sin(dLo / 2) ** 2; return 12742017.6 * Math.asin(Math.min(1, Math.sqrt(x))); };   // metres between two points
function simplify(P, tol) {   // Douglas–Peucker on a flat map: the indexes of the points that stay (the line is never off by more than tol metres)
  const n = P.length; if (n <= 2) return P.map((_, i) => i);
  const k = Math.cos(P[n >> 1].la * Math.PI / 180), X = P.map(p => p.lo * 111320 * k), Y = P.map(p => p.la * 110574), keep = new Uint8Array(n), st = [[0, n - 1]]; keep[0] = keep[n - 1] = 1;
  while (st.length) {
    const [a, b] = st.pop(); if (b - a < 2) continue; const dx = X[b] - X[a], dy = Y[b] - Y[a], L2 = dx * dx + dy * dy; let md = -1, mi = -1;
    for (let i = a + 1; i < b; i++) { const u = L2 ? Math.max(0, Math.min(1, ((X[i] - X[a]) * dx + (Y[i] - Y[a]) * dy) / L2)) : 0, d = Math.hypot(X[i] - X[a] - u * dx, Y[i] - Y[a] - u * dy); if (d > md) { md = d; mi = i; } }
    if (md > tol) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  const idx = []; for (let i = 0; i < n; i++) if (keep[i]) idx.push(i); return idx;
}
const TR_STOP_MS = 10 * 60e3, TR_MAXPTS = 1200;
function trailShape(raw, endMs) {   // endMs: the end of the period (when the last point stood still and nothing came after it, the stop goes on until then)
  const P = [], seen = new Set();
  for (const p of Array.isArray(raw) ? raw : []) {
    const t = Date.parse(p && p.time), la = num(p && p.latitude), lo = num(p && p.longitude);
    if (!isFinite(t) || la == null || lo == null || Math.abs(la) > 90 || Math.abs(lo) > 180 || (la === 0 && lo === 0) || seen.has(t)) continue;
    seen.add(t); P.push({ t, la, lo, mph: Math.max(0, num(p.speedMilesPerHour) || 0), ad: s(p.reverseGeo && p.reverseGeo.formattedLocation, 160) });
  }
  P.sort((a, b) => a.t - b.t);
  const out = { n: P.length, pts: [], stops: [], mi: 0, drive: 0, stop: 0, max: 0, last: null };
  if (!P.length) return out;
  let top = 0, meters = 0, driveMs = 0, stopMs = 0; const drv = [false];   // drv[i]: did the truck really move on the way from point i-1 to point i
  for (let i = 0; i < P.length; i++) if (P[i].mph > top) top = P[i].mph;
  for (let i = 1; i < P.length; i++) {
    const a = P[i - 1], b = P[i], d = hav(a, b), dt = b.t - a.t, v = d / 1609.344 / (Math.max(dt, 1000) / 3600e3);   // metres, ms, mph
    const moved = d > 35 && v > 2.5 && !(a.mph <= 1 && b.mph <= 1 && d < 100);   // a few metres of GPS jitter at a standstill is not driving
    drv.push(moved); if (moved) { meters += d; driveMs += dt; } else stopMs += dt;
  }
  const Z = P[P.length - 1], tail = endMs && Z.mph <= 1 && endMs - Z.t >= TR_STOP_MS ? endMs - Z.t : 0; stopMs += tail;   // standing still at the last point, and Samsara sent nothing after it
  // where it stood still: a run of steps without movement that lasted 10 minutes or more (a long gap while the box slept counts too)
  const stops = []; let i = 1;
  while (i < P.length) {
    if (drv[i]) { i++; continue; }
    let j = i; while (j + 1 < P.length && !drv[j + 1]) j++;   // the points i-1 … j stood still
    const a = P[i - 1], b = P[j];
    if (b.t - a.t >= TR_STOP_MS) { let la = 0, lo = 0, ad = ''; for (let k = i - 1; k <= j; k++) { la += P[k].la; lo += P[k].lo; if (!ad && P[k].ad) ad = P[k].ad; } const c = j - i + 2; stops.push({ a: a.t, b: b.t, la: la / c, lo: lo / c, ad, s: i - 1, e: j }); }
    i = j + 1;
  }
  if (tail) { const q = stops[stops.length - 1]; if (q && q.e === P.length - 1) q.b = endMs; else stops.push({ a: Z.t, b: endMs, la: Z.la, lo: Z.lo, ad: Z.ad, s: P.length - 1, e: P.length - 1 }); }
  const M = []; for (const x of stops) { const q = M[M.length - 1]; if (q && x.a - q.b < 5 * 60e3 && hav(q, x) < 400) { q.b = x.b; q.e = x.e; } else M.push(x); }   // two stops a few minutes and a few hundred metres apart are one
  const drop = new Uint8Array(P.length); for (const x of M) for (let k = x.s + 1; k < x.e; k++) drop[k] = 1;   // standing still adds no line
  const Q = P.filter((_, k) => !drop[k]); let tol = 6, idx = simplify(Q, tol); while (idx.length > TR_MAXPTS && tol < 20000) { tol *= 1.7; idx = simplify(Q, tol); }
  // Time resolution: a straight road keeps very few points, so the time (and the speed) between two of them could be off by minutes.
  // A point at least every gapMs (20 s … 5 min, by the length of the period) is kept as well, so the time shown under the mouse is right to a few seconds.
  const span = Q[Q.length - 1].t - Q[0].t, gapMs = Math.max(20e3, Math.min(300e3, Math.round(span / 1500 / 1e3) * 1e3)), keepI = [];
  idx.forEach((k, z) => { if (z) for (let j = idx[z - 1] + 1, prev = idx[z - 1]; j < k; j++) if (Q[j].t - Q[prev].t >= gapMs) { keepI.push(j); prev = j; } keepI.push(k); });
  const f5 = v => Math.round(v * 1e5) / 1e5, L = P[P.length - 1];
  return { n: P.length, pts: keepI.map(k => [Math.round(Q[k].t / 1000), f5(Q[k].la), f5(Q[k].lo), Math.round(Q[k].mph)]),
    stops: M.map(x => ({ a: Math.round(x.a / 1000), b: Math.round(x.b / 1000), la: f5(x.la), lo: f5(x.lo), ad: x.ad, min: Math.round((x.b - x.a) / 60000) })),
    mi: Math.round(meters / 1609.344 * 10) / 10, drive: Math.round(driveMs / 60000), stop: Math.round(stopMs / 60000), max: Math.round(top), last: { t: Math.round(L.t / 1000), la: f5(L.la), lo: f5(L.lo), mph: Math.round(L.mph) } };
}

function make(T, D) {   // T: helpers from telematics (sam, samPost, pages, visible, all, errText, vehicles); D: { q, audit, loadAll, loadColls, allowedOf, dataDir }
  const VDIR = path.join(D.dataDir, 'samvid');
  const cache = new Map();   // per account: the trailers list for a few minutes
  const cached = async (key, ms, fn) => { const c = cache.get(key); if (c && Date.now() - c.at < ms) return c.v; const v = await fn(); cache.set(key, { v, at: Date.now() }); return v; };
  let used = 0;   // when a person last used a Samsara search / live info (the lists are kept warm only while that is recent)
  const accounts = async (u, ws = 'main') => T.visible(await T.all(ws), u).filter(a => a.p === 'samsara');
  const trailersOf = a => cached('tl:' + a.id, 10 * 60e3, async () => (await T.pages(a, '/fleet/trailers', { limit: 512 }, 10)).map(x => ({ sid: s(x.id, 40), name: s(x.name, 80), vin: s(x.trailerSerialNumber || x.vin || '', 30), plate: s(x.licensePlate, 20) })).filter(x => x.sid));
  const vehiclesOf = a => T.vehiclesC(a);   // shared with the live map; warmed in the background (see start)

  /* ---------- the dash cam of a vehicle: connected or not, and when it last connected ---------- */
  // Samsara's Devices API (beta; the token needs "Read Devices", and Samsara may have to switch the API on for the organization).
  // One list of every camera per account, kept 3 minutes: a card that is open asks again every 45 seconds, and the list may be many pages.
  const CAM_MODELS = 'CM31,CM32,CM33,CM34,AIM4,AHD1', CAMS = new Map();
  const isoOf = v => { const t = Date.parse(v); return isFinite(t) ? new Date(t).toISOString() : null; };
  const camShape = d => { if (!d || typeof d !== 'object') return null; const h = d.health && typeof d.health === 'object' ? d.health : {};
    return { aid: s(d.asset && d.asset.id, 40), serial: s(d.serial, 40).toUpperCase(), model: s(d.model, 12), last: isoOf(d.lastConnectedTime), hs: s(h.healthStatus, 24), why: s(h.primaryHealthReason, 40), since: isoOf(h.primaryHealthReasonStartTime) }; };
  const camLoad = async a => {   // never rejects
    try { return { ok: true, L: (await T.pages(a, '/devices', { models: CAM_MODELS, includeHealth: 'true', limit: 100 }, 30)).map(camShape).filter(x => x && (x.aid || x.serial)) }; }
    catch (e) { const code = (e && e.code) || 'net', st = e && e.status;
      return { ok: false, err: code === 'scope' || (code === 'http' && (st === 404 || st === 405 || st === 501)) ? 'scope' : code === 'busy' ? 'busy' : 'err' }; }   // 'scope': no right to read devices, or the Devices API is not on for this organization
  };
  function camsOf(a) {   // one load at a time per account; the answer is kept 3 minutes (a failure: 1 minute; "no right": 15 minutes — not asked again every 45 seconds)
    const c = CAMS.get(a.id); if (c && (c.p || Date.now() - c.at < c.ttl)) return c.p || Promise.resolve(c.v);
    const e = { v: null, at: 0, ttl: 0, p: null };
    e.p = camLoad(a).then(v => { e.v = v; e.at = Date.now(); e.ttl = v.ok ? 3 * 60e3 : v.err === 'scope' ? 15 * 60e3 : 60e3; e.p = null; return v; });
    CAMS.set(a.id, e); return e.p;
  }
  async function camOf(a, sid, serial) {   // { st: 'ok' | 'none' | 'na', … } — never throws; a slow answer from Samsara does not hold the card back (the load goes on and is kept for the next time)
    try { const wait = +process.env.SAM_CAM_WAIT_MS || 7000; let tm;
      const c = await Promise.race([camsOf(a), new Promise(r => { tm = setTimeout(() => r({ ok: false, err: 'busy' }), wait); if (tm.unref) tm.unref(); })]); clearTimeout(tm);
      if (!c.ok) return { st: 'na', why: c.err };
      const ser = String(serial || '').toUpperCase(), m = c.L.filter(x => (x.aid && x.aid === sid) || (ser && x.serial === ser));
      if (!m.length) return { st: 'none' };
      m.sort((x, y) => (Date.parse(y.last || '') || 0) - (Date.parse(x.last || '') || 0)); const x = m[0];   // two cameras on one vehicle: the one that connected last
      return { st: 'ok', model: x.model, serial: x.serial, last: x.last, hs: x.hs, why: x.why, since: x.since, n: m.length };
    } catch { return { st: 'na', why: 'err' }; }
  }
  const jobs = async (ws = 'main') => { const r = (await D.q('SELECT value FROM kv WHERE ws=$1 AND key=$2', [ws, KVJ])).rows[0]; return Array.isArray(r && r.value) ? r.value : []; };
  let saving = Promise.resolve();
  const withJobs = (ws, fn) => (saving = saving.then(async () => { const L = await jobs(ws); const out = await fn(L); await D.q('INSERT INTO kv(ws,key,value) VALUES($1,$2,$3) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [ws, KVJ, JSON.stringify(L.slice(0, 200))]); return out; }).catch(e => { console.error('samvid', e.message); throw e; }));

  /* ---------- find a truck / trailer in Samsara ---------- */
  async function find(u, q0, kinds, co, ws = 'main') {
    used = Date.now();
    const q = String(q0 || '').trim().toLowerCase(), L = await accounts(u, ws), out = [], errors = []; if (!q || !L.length) return { accounts: L.length, list: [], errors };
    const A = D.allowedOf(u), DB = await D.loadColls(ws, ['trucks', 'trailers']), mine = x => !A || A.has(x.company);
    const T1 = (DB.trucks || []).filter(t => mine(t) && !t.archived), T2 = (DB.trailers || []).filter(t => mine(t) && !t.archived);
    const site = T1.filter(t => String(t.num || '').toLowerCase().includes(q)), sids = new Set(site.map(t => String(t.tsid || '')).filter(Boolean));
    const short = n => String(n || '').toLowerCase().replace(/\s*[-–].*$/, '').replace(/^#/, '');
    const perAcc = await Promise.all(L.map(async a => {   // every account at the same time
      const out = [], errors = [];
      if (kinds.includes('vehicle')) try {
        for (const v of await vehiclesOf(a)) { const nm = v.name.toLowerCase(); if (!(sids.has(v.sid) || nm.includes(q) || (q.length >= 6 && v.vin.toLowerCase().endsWith(q)))) continue;
          const tr = T1.find(t => String(t.tsid || '') === v.sid) || T1.find(t => short(t.num) && short(t.num) === short(v.name)); if (A && !(tr || !a.co || A.has(a.co))) continue;
          out.push({ kind: 'vehicle', sid: v.sid, name: v.name, acc: a.id, accN: a.n, vin: v.vin, make: v.make, model: v.model, year: v.year, truck: tr ? tr.id : null, num: tr ? tr.num : null, co: tr ? tr.company : a.co || null, exact: nm === q || short(v.name) === q || (tr && short(tr.num) === q) }); }
      } catch (e) { errors.push({ acc: a.n, err: T.errText(e) }); }
      if (kinds.includes('trailer')) try {
        for (const x of await trailersOf(a)) { const nm = x.name.toLowerCase(); if (!nm.includes(q)) continue; const tl = T2.find(t => short(t.num) && nm.includes(short(t.num)));
          out.push({ kind: 'trailer', sid: x.sid, name: x.name, acc: a.id, accN: a.n, vin: x.vin, trailer: tl ? tl.id : null, num: tl ? tl.num : null, co: tl ? tl.company : a.co || null, exact: nm === q }); }
      } catch (e) { if (!(e && e.code === 'scope')) errors.push({ acc: a.n, err: T.errText(e) }); }
      return { out, errors };
    }));
    perAcc.forEach(r => { out.push(...r.out); errors.push(...r.errors); });
    // Samsara often keeps old records of one unit (a gateway moved, the unit added again, under another name or the same VIN):
    // every record found gets its last report time, and per company only the one that reported last is kept.
    const seen = new Set(), uniq = out.filter(x => { const k = x.kind + x.sid; if (seen.has(k)) return false; seen.add(k); return true; }).filter(x => !co || !x.co || x.co === co);
    const vin = x => String(x || '').trim().toUpperCase();
    for (const a of L) {   // add the records with the same VIN under another name
      const mine = uniq.filter(x => x.acc === a.id && x.kind === 'vehicle'); if (!mine.length) continue;
      const V = new Map(); mine.forEach(x => [vin(x.vin), vin((T1.find(t => t.id === x.truck) || {}).vin)].filter(v => v.length >= 11).forEach(v => V.set(v, x)));
      if (V.size) try { for (const v of await vehiclesOf(a)) { const x = V.get(vin(v.vin)); if (x && !uniq.some(y => y.kind === 'vehicle' && y.sid === v.sid)) uniq.push({ kind: 'vehicle', sid: v.sid, name: v.name, acc: a.id, accN: a.n, vin: v.vin, make: v.make, model: v.model, year: v.year, truck: null, num: null, co: x.co, alias: x.name }); } } catch { }
    }
    uniq.forEach(x => { x.seen = null; x.mph = null; });
    const lookups = [];   // when did each one last report: every account, kind and group of 100 at the same time
    for (const a of L) for (const trl of [false, true]) {
      const R = uniq.filter(x => x.acc === a.id && (x.kind === 'trailer') === trl);
      for (let i = 0; i < R.length; i += 100) lookups.push((async () => { const part = R.slice(i, i + 100), ids = part.map(x => x.sid).join(',');
        try { const j = await T.sam(a, trl ? '/beta/fleet/trailers/stats' : '/fleet/vehicles/stats', trl ? { types: 'gps', trailerIds: ids } : { types: 'gps', vehicleIds: ids });
          ((j && j.data) || []).forEach(d => { const p = Array.isArray(d.gps) ? d.gps[0] : d.gps, x = part.find(y => y.sid === String(d.id)); if (x && p && p.time) { x.seen = p.time; x.mph = num(p.speedMilesPerHour); } }); } catch { part.forEach(x => { x.lk = 1; }); } })());
    }
    await Promise.all(lookups);
    const norm = n => String(n || '').toLowerCase().replace(/[^a-z0-9]+/g, '').replace(/^(unit|trk|truck|trl|trailer)/, ''), groups = new Map();
    uniq.forEach(x => { const k = [x.kind, x.acc, norm(x.alias || x.name)].join('|'); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); });
    const ts = x => Date.parse(x.seen || '') || 0, fresh = [];
    for (const g0 of groups.values()) {   // one account seen by two companies with the same unit number: one result per site unit
      const links = [...new Set(g0.map(x => x.truck || x.trailer).filter(Boolean))], parts = links.length > 1 ? links.map(l => g0.filter(x => (x.truck || x.trailer) === l)) : [g0];
      for (const g of parts) {
      g.sort((p, q) => ts(q) - ts(p)); const ln = g.find(x => x.truck || x.trailer);   // the site's unit link, from whichever record carries it
      fresh.push(Object.assign(g[0], { dups: g.length, exact: g.some(x => x.exact), others: g.slice(1, 8).map(x => ({ kind: x.kind, sid: x.sid, name: x.name, acc: x.acc, accN: x.accN, vin: x.vin, seen: x.seen, mph: x.mph, lk: x.lk ? 1 : 0, num: null })) }, ln && !g[0].truck && !g[0].trailer ? { truck: ln.truck || null, trailer: ln.trailer || null, num: ln.num, co: ln.co } : {}));
      }
    }
    const list = fresh.sort((x, y) => (y.exact ? 1 : 0) - (x.exact ? 1 : 0) || ts(y) - ts(x) || x.name.localeCompare(y.name, 'en', { numeric: true }));
    return { accounts: L.length, list: list.slice(0, 20), errors };
  }

  /* ---------- everything Samsara knows about one vehicle / trailer right now ---------- */
  const gpsOf = g => g ? { lat: num(g.latitude), lng: num(g.longitude), at: g.time || null, addr: s((g.reverseGeo && g.reverseGeo.formattedLocation) || (g.address && g.address.name) || '', 200), mph: num(g.speedMilesPerHour), heading: num(g.headingDegrees), ecu: !!g.isEcuSpeed } : null;
  async function info(u, accId, kind, sid, ws = 'main') {
    const a = (await accounts(u, ws)).find(x => x.id === accId); if (!a) return { error: 'none' };
    const out = { kind, sid, acc: a.id, accN: a.n, fetched: new Date().toISOString(), errors: [] };
    if (kind === 'trailer') {
      const t = (await trailersOf(a).catch(() => [])).find(x => x.sid === sid) || {}; Object.assign(out, { name: t.name || sid, vin: t.vin || '', plate: t.plate || '' });
      try { const j = await T.sam(a, '/beta/fleet/trailers/stats', { types: 'gps,gpsOdometerMeters', trailerIds: sid }), x = (j.data || [])[0] || {};
        out.gps = gpsOf(Array.isArray(x.gps) ? x.gps[0] : x.gps); const o = Array.isArray(x.gpsOdometerMeters) ? x.gpsOdometerMeters[0] : x.gpsOdometerMeters;
        if (o && o.value != null) out.odo = { mi: Math.round(+o.value / MI), src: 'gps', at: o.time || null };
      } catch (e) { out.errors.push(T.errText(e)); }
      return out;
    }
    const v = (await vehiclesOf(a).catch(() => [])).find(x => x.sid === sid) || {}; Object.assign(out, { name: v.name || sid, vin: v.vin || '', make: v.make || '', model: v.model || '', year: v.year || '', plate: v.plate || '' });
    const groups = [['gps', 'obdOdometerMeters', 'gpsOdometerMeters'], ['fuelPercents', 'engineStates', 'faultCodes'], ['defLevelMilliPercent', 'engineCoolantTemperatureMilliC', 'batteryMilliVolts']];   // Samsara takes 3 types a request
    const camP = camOf(a, sid, v.cam);   // at the same time as the statistics (it is the list of the account's cameras, kept for a few minutes)
    const R = await Promise.allSettled(groups.map(g => T.sam(a, '/fleet/vehicles/stats', { types: g.join(','), vehicleIds: sid })));
    const x = {}; R.forEach(r => { if (r.status === 'fulfilled') Object.assign(x, ((r.value && r.value.data) || [])[0] || {}); else out.errors.push(T.errText(r.reason)); });
    out.gps = gpsOf(x.gps);
    const o = x.obdOdometerMeters && x.obdOdometerMeters.value != null ? ['obd', x.obdOdometerMeters] : x.gpsOdometerMeters && x.gpsOdometerMeters.value != null ? ['gps', x.gpsOdometerMeters] : null; if (o) out.odo = { mi: Math.round(+o[1].value / MI), src: o[0], at: o[1].time || null };
    const val = (k, f = z => z) => x[k] && x[k].value != null && isFinite(+x[k].value) ? { v: f(+x[k].value), at: x[k].time || null } : null;
    out.fuel = val('fuelPercents'); out.def = val('defLevelMilliPercent', z => Math.round(z / 1000)); out.coolF = val('engineCoolantTemperatureMilliC', z => Math.round(z / 1000 * 9 / 5 + 32)); out.batt = val('batteryMilliVolts', z => Math.round(z / 100) / 10);
    if (x.engineStates && x.engineStates.value) out.engine = { v: s(x.engineStates.value, 20), at: x.engineStates.time || null };
    out.faults = faultsOf(x.faultCodes);
    out.cam = await camP;
    return out;
  }

  /* ---------- fault code history: what appeared, how many times, since when it is active, when it went away ---------- */
  // snaps = what Samsara reported at each moment the set of codes changed: [{ at, codes:[{ src, code, desc, ecu, n }] }]
  function faultTimeline(snaps) {
    const L = (snaps || []).filter(x => x && x.at && isFinite(Date.parse(x.at))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)), M = new Map();
    for (const sn of L) {
      const here = new Set();
      for (const c of sn.codes || []) {
        const k = String(c.src || '').replace(/ \(.*\)$/, '') + '|' + c.code; here.add(k);
        const o = M.get(k);
        if (!o) { M.set(k, { src: c.src, code: c.code, desc: c.desc || '', ecu: c.ecu || '', first: sn.at, last: sn.at, since: sn.at, active: true, episodes: 1, n: c.n || 0, cleared: null }); continue; }
        if (!o.active) { o.active = true; o.since = sn.at; o.cleared = null; o.episodes++; }
        o.last = sn.at; if (c.n != null && c.n > o.n) o.n = c.n; if (!o.desc && c.desc) o.desc = c.desc;
      }
      for (const [k, o] of M) if (o.active && !here.has(k)) { o.active = false; o.cleared = sn.at; }
    }
    return [...M.values()].sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0) || Date.parse(b.last) - Date.parse(a.last));
  }
  async function faultHistory(u, accId, sid, days, ws = 'main') {
    const a = (await accounts(u, ws)).find(x => x.id === accId); if (!a) return { error: 'none' };
    days = Math.min(90, Math.max(1, Math.round(+days) || 30)); const end = new Date(), st = new Date(end.getTime() - days * 864e5);
    let rows; try { rows = await T.pages(a, '/fleet/vehicles/stats/history', { types: 'faultCodes', vehicleIds: sid, startTime: st.toISOString(), endTime: end.toISOString() }, 12); }
    catch (e) { return { error: T.errText(e), detail: e.detail || null }; }
    const snaps = []; rows.forEach(d => { (Array.isArray(d.faultCodes) ? d.faultCodes : d.faultCodes ? [d.faultCodes] : []).forEach(f => { const o = faultsOf(f); if (o && o.at) snaps.push({ at: o.at, codes: o.codes }); }); });
    return { days, from: st.toISOString(), to: end.toISOString(), snaps: snaps.length, codes: faultTimeline(snaps).slice(0, 80) };
  }

  /* ---------- where a truck drove: the GPS points of a period (one request per page of Samsara's answer), thinned for the map ---------- */
  const TR_MAXD = 7 * 864e5, TR_PAGES = 45, TRC = new Map();   // at most 7 days; at most 45 pages of points; the last answers are kept for 45 seconds (a person clicking the same period twice)
  async function trail(u, accId, sid, from, to, ws = 'main') {
    const a = (await accounts(u, ws)).find(x => x.id === accId); if (!a) return { error: 'none' };
    const now = Date.now(); let t1 = Date.parse(to), t0 = Date.parse(from);
    if (!isFinite(t1) || t1 > now) t1 = now; if (!isFinite(t0)) t0 = t1 - 864e5; if (t0 >= t1) return { error: 'bad' };
    if (t1 - t0 > TR_MAXD) t0 = t1 - TR_MAXD;
    const v = (await vehiclesOf(a).catch(() => [])).find(x => x.sid === sid); if (!v) return { error: 'none' };   // only a vehicle of this account
    const key = [a.id, sid, Math.floor(t0 / 6e4), Math.floor(t1 / 6e4)].join('|'), hit = TRC.get(key); if (hit && now - hit.at < 45e3) return hit.v;
    const raw = []; let after, pages = 0, more = false; const dl = now + 45e3;
    try {
      for (;;) {
        const j = await T.sam(a, '/fleet/vehicles/stats/history', { types: 'gps', vehicleIds: sid, startTime: new Date(t0).toISOString(), endTime: new Date(t1).toISOString(), after }); pages++;
        for (const d of (j && j.data) || []) for (const p of (Array.isArray(d.gps) ? d.gps : d.gps ? [d.gps] : [])) raw.push(p);
        const pg = (j && j.pagination) || {}; if (!pg.hasNextPage || !pg.endCursor) break; after = pg.endCursor;
        if (pages >= TR_PAGES || Date.now() > dl) { more = true; break; }   // a very long period: what came so far is shown, and the page says it is only a part
      }
    } catch (e) { if (!raw.length) return { error: T.errText(e), detail: e.detail || null }; more = true; }
    const out = Object.assign({ sid, acc: a.id, name: v.name, from: new Date(t0).toISOString(), to: new Date(t1).toISOString(), more, pages }, trailShape(raw, more ? 0 : t1));   // read only in part: nothing is said about what came after the last point
    TRC.set(key, { at: now, v: out }); if (TRC.size > 24) TRC.delete(TRC.keys().next().value);
    return out;
  }

  // the truck page already knows the Samsara id: no search first, just the info (the account is the one that holds that vehicle)
  async function infoForTruck(u, truckId, ws = 'main') {
    const r = (await D.q("SELECT data FROM records WHERE ws=$1 AND coll='trucks' AND id=$2", [ws, String(truckId)])).rows[0], tr = r && r.data, A = D.allowedOf(u);
    if (!tr || (A && !A.has(tr.company))) return { error: 'none' };
    const sid = String(tr.tsid || ''); if (!sid) return { error: 'nosid' };
    const L = await accounts(u, ws); if (!L.length) return { error: 'none' };
    const pref = L.filter(a => !a.co || a.co === tr.company), cand = pref.length ? pref : L; let a = cand[0];
    if (cand.length > 1) { const hit = await Promise.all(cand.map(async x => ((await vehiclesOf(x).catch(() => [])).some(v => v.sid === sid) ? x : null))); a = hit.find(Boolean) || cand[0]; }
    const out = await info(u, a.id, 'vehicle', sid, ws); if (!out.error) out.truck = tr.id; return out;
  }

  /* ---------- dash-cam video ---------- */
  const pubJob = j => ({ id: j.id, name: j.name, num: j.num || null, truck: j.truck || null, acc: j.acc, accN: j.accN, start: j.start, end: j.end, o: j.o, status: j.status, err: j.err || null, at: j.at, by: j.by, files: (j.files || []).map((f, i) => ({ i, input: f.input, size: f.size || null })), out: !!j.out, size: j.size || null, done: j.done || null });
  const needsProc = o => o.cams === 'both' || !o.audio || o.speed || o.stamp;
  async function create(u, b, ws = 'main') {
    const a = (await accounts(u, ws)).find(x => x.id === b.acc); if (!a) return { error: 'none' };
    const st = new Date(b.start), sec = Math.round(+b.sec); if (isNaN(st) || !(sec >= 5 && sec <= 600) || st > Date.now() - 60e3 || st < Date.now() - 400 * 864e5) return { error: 'bad' };
    const o = { res: sec <= 60 ? 'high' : 'low', cams: ['road', 'driver', 'both'].includes(b.cams) ? b.cams : 'road', audio: b.audio !== false, speed: !!b.speed, stamp: !!b.stamp, tz: /^[A-Za-z_]+(\/[A-Za-z_+-]+){0,2}$/.test(b.tz || '') ? b.tz : 'America/Chicago' };
    const v = (await vehiclesOf(a).catch(() => [])).find(x => x.sid === String(b.sid)); if (!v) return { error: 'none' };
    const end = new Date(st.getTime() + sec * 1000), inputs = o.cams === 'both' ? ['dashcamRoadFacing', 'dashcamDriverFacing'] : [o.cams === 'driver' ? 'dashcamDriverFacing' : 'dashcamRoadFacing'];
    let r; try { r = await T.samPost(a, '/cameras/media/retrieval', { vehicleId: v.sid, startTime: st.toISOString(), endTime: end.toISOString(), inputs, mediaType: o.res === 'high' ? 'videoHighRes' : 'videoLowRes' }); }
    catch (e) { return { error: T.errText(e), detail: e.detail || null }; }
    const rid = r && r.data && r.data.retrievalId; if (!rid) return { error: 'http' };
    const DB = await D.loadColls(ws, ['trucks']), tr = (DB.trucks || []).find(t => String(t.tsid || '') === v.sid);
    const j = { id: 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ws, rid: s(rid, 80), acc: a.id, accN: a.n, sid: v.sid, name: v.name, truck: tr ? tr.id : null, num: tr ? tr.num : null, co: tr ? tr.company : a.co || null, start: st.toISOString(), end: end.toISOString(), inputs, o, status: 'pending', at: new Date().toISOString(), by: u.name, chk: 0 };
    await withJobs(ws, L => { L.unshift(j); }); D.audit(u.id, 'samvid.request', j.id, { vehicle: v.name, start: j.start, sec, cams: o.cams }, null);
    return { job: pubJob(j) };
  }
  const canSee = (u, j) => { const A = D.allowedOf(u); return !A || (j.co ? A.has(j.co) : false); };
  async function list(u, ws = 'main') { const L = (await jobs(ws)).filter(j => canSee(u, j)); for (const j of L.filter(j => j.status === 'pending').slice(0, 5)) await refresh(u, j.id, ws).catch(() => { }); return (await jobs(ws)).filter(j => canSee(u, j)).map(pubJob); }
  async function media(u, j, ws = 'main') { const a = (await T.all(ws)).find(x => x.id === j.acc); if (!a) throw Object.assign(new Error('none'), { code: 'none' }); const r = await T.sam(a, '/cameras/media/retrieval', { retrievalId: j.rid }); return { a, m: ((r && r.data && r.data.media) || []).filter(x => j.inputs.includes(x.input)) }; }
  async function refresh(u, id, ws = 'main') {
    let j = (await jobs(ws)).find(x => x.id === id); if (!j || !canSee(u, j)) return null; if (j.status !== 'pending' || Date.now() - (j.chk || 0) < 8000) return pubJob(j);
    let m; try { ({ m } = await media(u, j, ws)); } catch (e) { await withJobs(ws, L => { const x = L.find(y => y.id === id); if (x) x.chk = Date.now(); }); return pubJob(j); }
    const wait = m.some(x => x.status === 'pending' || x.status === 'requested') || !m.length, ok = m.filter(x => x.status === 'available' && x.urlInfo && /^https:\/\//.test(x.urlInfo.url || ''));
    j = await withJobs(ws, L => { const x = L.find(y => y.id === id); if (!x) return null; x.chk = Date.now();
      if (wait && !(Date.now() - Date.parse(x.at) > 36 * 3600e3)) return x;
      if (!ok.length) { x.status = 'failed'; x.err = wait ? 'timeout' : 'nomedia'; return x; }
      x.files = ok.map(f => ({ input: f.input, start: f.startTime || x.start })); x.status = needsProc(x.o) ? 'processing' : 'ready'; if (x.status === 'ready') x.done = new Date().toISOString(); return x; });
    if (j && j.status === 'processing') queue(j.id, ok, ws);
    return j && pubJob(j);
  }
  // ---- cut the clip here (one at a time) ----
  let busy = Promise.resolve(); const inQ = new Set();
  function queue(id, m, ws = 'main') { if (inQ.has(id)) return; inQ.add(id); busy = busy.then(() => proc(id, m, ws)).catch(e => console.error('samvid proc', e.message)).finally(() => inQ.delete(id)); }
  const fmtT = (ms, tz) => { try { return new Date(ms).toLocaleString('en-US', { timeZone: tz, month: '2-digit', day: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' }).replace(',', ''); } catch { return new Date(ms).toISOString(); } };
  const assT = sec => { const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, x = (sec % 60).toFixed(2).padStart(5, '0'); return `${h}:${String(m).padStart(2, '0')}:${x}`; };
  function assFile(j, t0, dur, speeds, W, H) {
    const fs1 = Math.round(H / 22), L = [`[Script Info]\nScriptType: v4.00+\nPlayResX: ${W}\nPlayResY: ${H}\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding`,
      `Style: S,DejaVu Sans,${fs1},&H00FFFFFF,&H00000000,&H90000000,-1,0,0,0,100,100,0,0,3,${Math.max(3, Math.round(fs1 / 5))},0,1,${Math.round(fs1 / 2)},${Math.round(fs1 / 2)},${Math.round(fs1 / 2)},1`,
      `Style: T,DejaVu Sans,${fs1},&H00FFFFFF,&H00000000,&H90000000,-1,0,0,0,100,100,0,0,3,${Math.max(3, Math.round(fs1 / 5))},0,3,${Math.round(fs1 / 2)},${Math.round(fs1 / 2)},${Math.round(fs1 / 2)},1`, '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'];
    if (j.o.stamp) for (let i = 0; i < Math.ceil(dur); i++) L.push(`Dialogue: 0,${assT(i)},${assT(Math.min(dur, i + 1))},T,,0,0,0,,${fmtT(t0 + i * 1000, j.o.tz)}`);
    if (j.o.speed && speeds.length) { let prev = null, from = 0; const at = i => { let v = null; for (const p of speeds) { if (p.t <= t0 + i * 1000 + 500) v = p.mph; else break; } return v == null ? speeds[0].mph : v; };
      for (let i = 0; i <= Math.ceil(dur); i++) { const v = i < Math.ceil(dur) ? Math.round(at(i)) : null; if (v !== prev) { if (prev != null) L.push(`Dialogue: 0,${assT(from)},${assT(Math.min(dur, i))},S,,0,0,0,,${prev} MPH`); prev = v; from = i; } } }
    return L.join('\n') + '\n';
  }
  async function proc(id, m, ws = 'main') {
    const j = (await jobs(ws)).find(x => x.id === id); if (!j) return; const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'samvid-'));
    try {
      const order = ['dashcamRoadFacing', 'dashcamDriverFacing'], parts = order.map(k => m.find(x => x.input === k)).filter(Boolean);
      for (let i = 0; i < parts.length; i++) { const r = await fetch(parts[i].urlInfo.url, { signal: AbortSignal.timeout(180000) }); if (!r.ok) throw new Error('download ' + r.status); fs.writeFileSync(path.join(tmp, i + '.mp4'), Buffer.from(await r.arrayBuffer())); }
      const t0 = Date.parse(parts[0].startTime || j.start), dur = Math.max(1, (Date.parse(j.end) - Date.parse(j.start)) / 1000), H = j.o.res === 'high' ? 720 : 480, W = Math.round(H * 16 / 9) * parts.length;
      let speeds = [];
      if (j.o.speed) { try { const a = (await T.all(ws)).find(x => x.id === j.acc); const r = await T.sam(a, '/fleet/vehicles/stats/history', { types: 'gps', vehicleIds: j.sid, startTime: new Date(t0 - 60e3).toISOString(), endTime: new Date(t0 + dur * 1000 + 60e3).toISOString() });
        speeds = ((((r && r.data) || [])[0] || {}).gps || []).map(g => ({ t: Date.parse(g.time), mph: num(g.speedMilesPerHour) })).filter(p => isFinite(p.t) && p.mph != null).sort((p, q) => p.t - q.t); } catch { } }
      const subs = j.o.stamp || (j.o.speed && speeds.length); if (subs) fs.writeFileSync(path.join(tmp, 's.ass'), assFile(j, t0, dur, speeds, W, H));
      const args = ['-hide_banner', '-loglevel', 'error', '-y']; parts.forEach((p, i) => args.push('-i', path.join(tmp, i + '.mp4')));
      let fc = parts.map((p, i) => `[${i}:v]scale=-2:${H},setsar=1[v${i}]`).join(';'), last = 'v0';
      if (parts.length > 1) { fc += `;${parts.map((p, i) => `[v${i}]`).join('')}hstack=inputs=${parts.length}[h]`; last = 'h'; }
      if (subs) { fc += `;[${last}]subtitles=s.ass:fontsdir=${FONTS.replace(/[\\:']/g, '\\$&')}[o]`; last = 'o'; }
      args.push('-filter_complex', fc, '-map', `[${last}]`); if (j.o.audio) args.push('-map', '0:a?', '-c:a', 'aac', '-b:a', '96k'); else args.push('-an');
      args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '25', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', 'out.mp4');
      await new Promise((res, rej) => { const p = spawn(FF, args, { cwd: tmp }); let err = ''; p.stderr.on('data', d => { err = (err + d).slice(-3000); }); p.on('error', rej); p.on('close', c => c === 0 ? res() : rej(new Error('ffmpeg ' + c + ': ' + err.slice(-400)))); });
      fs.mkdirSync(VDIR, { recursive: true }); const dest = path.join(VDIR, id + '.mp4'); fs.copyFileSync(path.join(tmp, 'out.mp4'), dest); const size = fs.statSync(dest).size;
      await withJobs(ws, L => { const x = L.find(y => y.id === id); if (x) { x.status = 'ready'; x.out = id + '.mp4'; x.size = size; x.done = new Date().toISOString(); } });
    } catch (e) { console.error('samvid', id, e.message); await withJobs(ws, L => { const x = L.find(y => y.id === id); if (x) { x.status = 'failed'; x.err = 'proc'; } }); }
    finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  // the finished file (cut here) or a fresh Samsara link (theirs expire after 8 hours)
  async function file(u, id, i, ws = 'main') {
    const j = (await jobs(ws)).find(x => x.id === id); if (!j || !canSee(u, j) || j.status !== 'ready') return null;
    if (j.out) { const p = path.join(VDIR, path.basename(j.out)); return fs.existsSync(p) ? { path: p, name: `${(j.num || j.name || 'video').replace(/[^\w.-]+/g, '_')}_${j.start.slice(0, 16).replace(/[:T]/g, '-')}.mp4` } : null; }
    const { m } = await media(u, j, ws), f = m.filter(x => x.status === 'available' && x.urlInfo)[+i || 0]; return f ? { url: f.urlInfo.url } : null;
  }
  async function drop(u, id, ws = 'main') { const j = await withJobs(ws, L => { const k = L.findIndex(y => y.id === id && canSee(u, y)); return k < 0 ? null : L.splice(k, 1)[0]; }); if (j && j.out) fs.rm(path.join(VDIR, path.basename(j.out)), () => { }); return !!j; }
  function sweep() { try { for (const f of fs.readdirSync(VDIR)) { const p = path.join(VDIR, f); if (Date.now() - fs.statSync(p).mtimeMs > 14 * 864e5) fs.rmSync(p, { force: true }); } } catch { } }   // a cut video is kept 14 days

  function routes(app, { auth, staff, wrap, limit, denyOf, roOf, mainOnly }) {
    const sec = write => wrap(async (req, res, next) => { const d = await denyOf(req.u); if (d.includes('vlib') || (write && req.u.role !== 'viewer' && (await roOf(req.u)).includes('vlib'))) return res.status(403).json({ error: 'section' }); next(); });   // a Management person may ask for a video (auth() lets nothing else that writes through)
    app.get('/api/sam/find', limit('samfind', 120, 10 * 60e3), auth(), staff, sec(), wrap(async (req, res) => { const k = req.query.kind === 'vehicle' ? ['vehicle'] : ['vehicle', 'trailer']; res.json(await find(req.u, String(req.query.q || '').slice(0, 60), k, /^[\w-]{1,40}$/.test(req.query.co || '') ? req.query.co : null, req.ws)); }));
    app.get('/api/sam/info', limit('saminfo', 240, 10 * 60e3), auth(), staff, sec(), wrap(async (req, res) => { const kind = req.query.kind === 'trailer' ? 'trailer' : 'vehicle', sid = String(req.query.sid || ''); if (!/^[\w-]{1,40}$/.test(sid)) return res.status(400).json({ error: 'bad' }); const r = await info(req.u, String(req.query.acc || ''), kind, sid, req.ws); if (r.error) return res.status(404).json(r); res.json(r); }));
    app.get('/api/sam/faults', limit('samflt', 120, 10 * 60e3), auth(), staff, sec(), wrap(async (req, res) => { const sid = String(req.query.sid || ''), acc = String(req.query.acc || ''); if (!/^[\w-]{1,40}$/.test(sid) || !/^[\w-]{1,60}$/.test(acc)) return res.status(400).json({ error: 'bad' }); const r = await faultHistory(req.u, acc, sid, req.query.days, req.ws); if (r.error) return res.status(r.error === 'none' ? 404 : 502).json(r); res.json(r); }));
    app.get('/api/sam/trail', limit('samtrail', 90, 10 * 60e3), auth(), staff, sec(), wrap(async (req, res) => { const sid = String(req.query.sid || ''), acc = String(req.query.acc || ''); if (!/^[\w-]{1,40}$/.test(sid) || !/^[\w-]{1,60}$/.test(acc)) return res.status(400).json({ error: 'bad' }); const r = await trail(req.u, acc, sid, String(req.query.from || '').slice(0, 40), String(req.query.to || '').slice(0, 40), req.ws); if (r.error) return res.status(r.error === 'none' ? 404 : r.error === 'bad' ? 400 : 502).json(r); res.json(r); }));
    app.get('/api/sam/truck-info', limit('saminfo', 240, 10 * 60e3), auth(), staff, sec(), wrap(async (req, res) => { used = Date.now(); const id = String(req.query.truck || ''); if (!/^[\w-]{1,40}$/.test(id)) return res.status(400).json({ error: 'bad' }); const r = await infoForTruck(req.u, id, req.ws); if (r.error) return res.status(404).json(r); res.json(r); }));
    app.get('/api/sam/videos', limit('samvl', 300, 10 * 60e3), auth(), staff, sec(), wrap(async (req, res) => res.json({ jobs: await list(req.u, req.ws) })));
    app.post('/api/sam/videos', limit('samvreq', 40, 60 * 60e3), auth(), staff, sec(true), wrap(async (req, res) => { const r = await create(req.u, req.body || {}, req.ws); if (r.error) return res.status(r.error === 'none' ? 404 : 400).json(r); res.json(r); }));
    app.get('/api/sam/videos/:id', limit('samvl', 300, 10 * 60e3), auth(), staff, sec(), wrap(async (req, res) => { const j = await refresh(req.u, req.params.id, req.ws); if (!j) return res.status(404).json({ error: 'none' }); res.json({ job: j }); }));
    app.get('/api/sam/videos/:id/file', limit('samvdl', 120, 10 * 60e3), auth(), staff, sec(), wrap(async (req, res) => {
      const f = await file(req.u, req.params.id, req.query.i, req.ws); if (!f) return res.status(404).json({ error: 'none' });
      if (f.url) return res.redirect(302, f.url);
      res.setHeader('Cache-Control', 'private, no-store'); res.download(f.path, f.name);
    }));
    app.delete('/api/sam/videos/:id', auth(), staff, sec(true), wrap(async (req, res) => res.json({ ok: await drop(req.u, req.params.id, req.ws) })));
  }
  async function warm() {   // every 4 minutes while somebody used Samsara in the last 30 minutes: the vehicle lists are already there when the next search comes
    if (Date.now() - used > 30 * 60e3) return;
    try { let wss; try { wss = (await D.q('SELECT id FROM workspaces WHERE NOT disabled')).rows.map(r => r.id); } catch { wss = ['main']; }
      for (const ws of (wss.length ? wss : ['main'])) for (const a of await accounts(null, ws)) await T.vehiclesC(a, true).catch(() => { }); } catch { }
  }
  function start() { setInterval(sweep, 6 * 3600e3).unref(); setTimeout(sweep, 60e3).unref(); setInterval(warm, 4 * 60e3).unref();
    // a clip that was being cut when the server restarted: cut it again (every workspace)
    setTimeout(async () => { try {
      let wss; try { wss = (await D.q('SELECT id FROM workspaces WHERE NOT disabled')).rows.map(r => r.id); } catch { wss = ['main']; }
      for (const ws of (wss.length ? wss : ['main'])) for (const j of (await jobs(ws)).filter(x => x.status === 'processing')) { const { m } = await media(null, j, ws); queue(j.id, m.filter(x => x.status === 'available' && x.urlInfo), ws); }
    } catch { } }, 20e3).unref(); }
  return { routes, start, find, info, trail, create, refresh, list, assFile, _proc: proc };
}
module.exports = { make, faultsOf, trailShape };
