'use strict';
// Telematics (Samsara now, Motive later). Reads with GET; the only other request is samPost, used for one thing:
// asking Samsara for a dash-cam clip (POST /cameras/media/retrieval, Video Library) when a person asks for a video.
// API keys are sealed with APP_SECRET (AES-256-GCM) in kv 'telem' and never leave the server; the site sees the last 4 characters.
const WATCH = require('./watch');
const CIO = require('./cio');   // the platform owner is "CIO" in every name that is written
const KV = 'telem';
const HOSTS = { us: 'https://api.samsara.com', eu: 'https://api.eu.samsara.com', ca: 'https://api.ca.samsara.com' };
const MI = 1609.344;
const HOURS = [+process.env.TELEM_FROM || 6, +process.env.TELEM_TO || 20];   // automatic mileage pull: every hour between these hours (company time zone)
const cleanVin = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const s = (v, n = 120) => String(v == null ? '' : v).slice(0, n);
class TErr extends Error { constructor(code, status) { super(code); this.code = code; this.status = status; } }

function make(D) {   // D: { q, C, audit, loadAll, loadColls, allowedOf }
  const VCACHE = new Map();   // Violation Report answers, kept for an hour
  // Violation Report: the last 8 days of safety events of every Samsara account, gathered in the background every hour
  // (and on the first request after it goes stale), so the report and the Today card open at once and Samsara is asked once for everyone
  const VSTORE = new Map(), VBUSY = new Map(), VWIN = 8 * 864e5;
  const vFresh = st => Date.now() - st.at < (st.errors.length ? 10 * 60e3 : 2 * 36e5);
  const all = async (ws = 'main') => { const r = (await D.q('SELECT value FROM kv WHERE ws=$1 AND key=$2', [ws, KV])).rows[0]; return Array.isArray(r && r.value) ? r.value : []; };
  const put = (ws, L) => D.q('INSERT INTO kv(ws,key,value) VALUES($1,$2,$3) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [ws, KV, JSON.stringify(L)]);
  const pub = a => ({ id: a.id, n: a.n, p: a.p, co: a.co || null, region: a.region || 'us', last4: a.last4, at: a.at, by: a.by, ok: a.ok !== false, cnt: a.cnt || 0, err: a.err || null, checked: a.checked || null, synced: a.synced || null });
  // which accounts a person may use: an account tied to a company only for people who see that company
  const visible = (L, u) => { const A = u ? D.allowedOf(u) : null; return L.filter(a => !A || (a.co ? A.has(a.co) : false)); };

  /* ---------- Samsara (GET only) ---------- */
  async function sam(a, p, params) {
    let key; try { key = D.C.unseal(a.key); } catch { throw new TErr('key'); }
    const u = new URL((HOSTS[a.region] || HOSTS.us) + p); for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== '') u.searchParams.set(k, v);
    let r; try { r = await fetch(u, { method: 'GET', headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' }, signal: AbortSignal.timeout(25000) }); } catch { throw new TErr('net'); }
    if (!r.ok) {   // what Samsara said (its message and request id) is kept on the error: the camera card shows it, so nobody has to guess
      let j = null; try { j = await r.json(); } catch { }
      const e = new TErr(r.status === 401 ? 'key' : r.status === 403 ? 'scope' : r.status === 429 ? 'busy' : 'http', r.status);
      e.detail = String((j && (j.message || j.error)) || '').slice(0, 200); e.rid = String((j && j.requestId) || '').slice(0, 40); throw e;
    }
    try { return await r.json(); } catch { throw new TErr('http', r.status); }
  }
  async function samPost(a, p, body) {
    let key; try { key = D.C.unseal(a.key); } catch { throw new TErr('key'); }
    let r; try { r = await fetch((HOSTS[a.region] || HOSTS.us) + p, { method: 'POST', headers: { Authorization: 'Bearer ' + key, Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25000) }); } catch { throw new TErr('net'); }
    let j = null; try { j = await r.json(); } catch { }
    if (r.ok) return j;
    const e = new TErr(r.status === 401 ? 'key' : r.status === 403 ? 'scope' : r.status === 429 ? 'busy' : 'http', r.status); e.detail = String((j && (j.message || j.error)) || '').slice(0, 300); if (/permission|scope/i.test(e.detail)) e.code = 'scope'; throw e;
  }
  async function pages(a, p, params, max = 25) {
    const out = []; let after;
    for (let i = 0; i < max; i++) { const j = await sam(a, p, { ...params, after }); out.push(...(Array.isArray(j.data) ? j.data : [])); const pg = j.pagination || {}; if (!pg.hasNextPage || !pg.endCursor) break; after = pg.endCursor; }
    return out;
  }
  const vehicles = async a => (await pages(a, '/fleet/vehicles', { limit: 512 })).map(v => ({ sid: s(v.id, 40), name: s(v.name, 60), vin: cleanVin(v.vin).slice(0, 20), make: s(v.make, 40), model: s(v.model, 40), year: s(v.year, 4), plate: s(v.licensePlate, 20), gw: v.gateway && v.gateway.serial ? s(v.gateway.serial, 20) : '', cam: s(v.cameraSerial, 40).toUpperCase(), tags: (Array.isArray(v.tags) ? v.tags : []).map(t => s(t && t.name, 60)).filter(Boolean).slice(0, 20) })).filter((v, i, L) => v.sid && L.findIndex(x => x.sid === v.sid) === i);
  // the odometer of one statistics row: the engine's (OBD) when Samsara has it, else the GPS one → { mi, at (when Samsara read it), src }
  const reading = z => (Array.isArray(z) ? z[z.length - 1] : z) || null;
  const odoOf = v => { const ob = reading(v.obdOdometerMeters), gp = reading(v.gpsOdometerMeters), has = o => o && o.value != null && isFinite(+o.value), o = has(ob) ? ob : has(gp) ? gp : null; return o ? { mi: Math.round(+o.value / MI), at: o.time || null, src: o === ob ? 'obd' : 'gps' } : null; };
  // the last time Samsara heard from a record: its newest odometer or position (the one that reported last is the one that counts)
  const lastRead = x => Math.max(0, ...['at', 'miAt', 'locAt'].map(k => Date.parse((x && x[k]) || '') || 0));
  async function stats(a) {
    const m = new Map();
    for (const v of await pages(a, '/fleet/vehicles/stats', { types: 'obdOdometerMeters,gpsOdometerMeters,gps' })) {
      const o = odoOf(v), g = (Array.isArray(v.gps) ? v.gps[0] : v.gps) || null;
      m.set(String(v.id), { mi: o ? o.mi : null, at: o ? o.at : null, src: o ? o.src : null,
        loc: g ? s((g.reverseGeo && g.reverseGeo.formattedLocation) || (g.address && g.address.name) || '', 160) : '', lat: g && isFinite(+g.latitude) ? +g.latitude : null, lng: g && isFinite(+g.longitude) ? +g.longitude : null, locAt: g ? g.time : null, sp: g && g.speedMilesPerHour != null && isFinite(+g.speedMilesPerHour) ? Math.round(+g.speedMilesPerHour) : null });
    }
    return m;
  }
  const errText = e => (e && e.code) || 'net';
  const VEH = new Map();   // the vehicles of one account, kept 5 minutes (shared by Video Library and the live map)
  const vehiclesC = async (a, fresh) => { const c = VEH.get(a.id); if (!fresh && c && Date.now() - c.at < 5 * 60e3) return c.v; const v = await vehicles(a); VEH.set(a.id, { v, at: Date.now() }); return v; };

  /* ---------- the Samsara Overview: which trucks Samsara lists with a gateway paired ---------- */
  // Samsara's Fleet Overview shows the vehicles that have a gateway; when a gateway is deactivated its vehicle drops out of it (the record stays, as "no gateway") — and the API has no
  // other flag for a retired vehicle. A vehicle record says it in `gateway` (gw here). So a truck is "in the Overview" when any Samsara record of it has a gateway paired, whatever
  // the last signal: a truck parked or unplugged for weeks is still one of the fleet. Gateway moved, unit added again, one record in each account: one record with a gateway is enough.
  // got = the accounts that answered { a, vs (their vehicles), find (vehicle → truck) }, bad = the accounts that did not.
  // → Map: truck id → 1 (a gateway is paired) | 0 (listed, none paired — or, when `full` (every account was read: nobody is hidden from the person), a truck linked to a vehicle that
  // Samsara no longer lists). A truck an unanswered account could hold is left out: a failed request never takes a truck out of the Overview.
  function pairsOf(got, bad, trucks, full) {
    // an account that lists 3 or more vehicles and not one gateway tells nothing about gateways (Samsara does not send them to that key, or none is installed yet): it counts as one that did not answer
    const blind = g => g.vs.length >= 3 && !g.vs.some(v => v.gw);
    bad = [...bad, ...got.filter(blind).map(g => g.a)]; got = got.filter(g => !blind(g));
    const hit = new Map(), out = new Map();   // hit: truck id → a gateway is paired on one of its records
    for (const g of got) for (const v of g.vs) { const tr = g.find(v); if (tr) hit.set(tr.id, !!hit.get(tr.id) || !!v.gw); }
    for (const t of trucks) {
      if (hit.get(t.id)) { out.set(t.id, 1); continue; }
      if (!full) continue;   // a person who sees only some of the accounts is told what is there, never what is missing
      const cov = a => !a.co || t.company === a.co;
      if (bad.some(cov)) continue;
      if (hit.has(t.id) || (t.tsid && got.some(g => cov(g.a)))) out.set(t.id, 0);
    }
    return out;
  }

  /* ---------- live positions of the trucks (the cards and Trucks → Map): one answer for everybody for 30 seconds ---------- */
  const LIVEC = new Map();
  const posOf = g => ({ lat: +g.latitude, lng: +g.longitude, at: g.time || null, sp: g.speedMilesPerHour != null && isFinite(+g.speedMilesPerHour) ? Math.round(+g.speedMilesPerHour) : null,
    loc: s((g.reverseGeo && g.reverseGeo.formattedLocation) || (g.address && g.address.name) || '', 160) });
  async function gpsAll(a) {   // every vehicle's last position, with its odometer (and when Samsara read it): one paged request per account — Samsara takes three kinds of statistics a request
    const m = new Map();
    for (const v of await pages(a, '/fleet/vehicles/stats', { types: 'gps,obdOdometerMeters,gpsOdometerMeters' })) {
      const g = Array.isArray(v.gps) ? v.gps[0] : v.gps, o = odoOf(v);
      if (g && isFinite(+g.latitude) && isFinite(+g.longitude)) m.set(String(v.id), { ...posOf(g), ...(o ? { mi: o.mi, miAt: o.at, miSrc: o.src } : {}) });
    }
    return m;
  }
  function live(u, ws = 'main') {
    return (async () => {
      const L = visible(await all(ws), u).filter(a => a.p === 'samsara'), A = u ? D.allowedOf(u) : null;
      if (!L.length) return { accounts: 0, trucks: [], errors: [], at: new Date().toISOString() };
      const key = ws + '|' + L.map(a => a.id).sort().join(',') + '|' + (A ? [...A].sort().join(',') : '*'), c = LIVEC.get(key);
      if (c && Date.now() - c.at < 30e3) return c.p;
      const p = (async () => {
        const colls = await D.loadColls(ws, ['trucks', 'trailers']), trucks = (colls.trucks || []).filter(t => !t.archived && (!A || A.has(t.company))), trls = (colls.trailers || []).filter(t => !t.archived && (!A || A.has(t.company))), errors = [], out = new Map(), outT = new Map(), got = [], bad = [];
        await Promise.all(L.map(async a => {   // the accounts are asked at the same time
          try { const [vs, gp] = await Promise.all([vehiclesC(a), gpsAll(a)]), find = matcher(trucks.filter(t => !a.co || t.company === a.co), vs);
            for (const v of vs) { const tr = find(v), g = gp.get(v.sid); if (!tr || !g) continue; const b = out.get(tr.id); if (!b || lastRead(g) > lastRead(b)) out.set(tr.id, { id: tr.id, ...g }); }   // several Samsara records of one truck (in one account or in two): the one that reported last
            got.push({ a, vs, find });
          } catch (e) { errors.push({ acc: a.n, err: errText(e) }); bad.push(a); }
          // the trailers that are on the site (by their Samsara id, or by the same name): where is each one now (Parking check). A failure here never hides the trucks.
          try {
            const mine = trls.filter(t => !a.co || t.company === a.co); if (!mine.length) return;
            const bySid = new Map(mine.filter(t => t.tsid).map(t => [String(t.tsid), t])), byNum = new Map(mine.map(t => [String(t.num || '').trim().toLowerCase(), t]));
            for (const x of await pages(a, '/beta/fleet/trailers/stats', { types: 'gps' })) {
              const t = bySid.get(String(x.id)) || byNum.get(String(x.name || '').trim().toLowerCase()), g = Array.isArray(x.gps) ? x.gps[0] : x.gps; if (!t || !g || !isFinite(+g.latitude) || !isFinite(+g.longitude)) continue;
              const p = posOf(g), b = outT.get(t.id); if (!b || (Date.parse(p.at || '') || 0) > (Date.parse(b.at || '') || 0)) outT.set(t.id, { id: t.id, ...p });
            }
          } catch (e) { /* the trailer positions are an extra */ }
        }));
        const pair = Object.fromEntries(pairsOf(got, bad, trucks, !A));   // truck id → 1 (a gateway is paired: it is in the Samsara Overview) | 0 (it is not); a truck it could not tell about is left out
        return { accounts: L.length, trucks: [...out.values()], trailers: [...outT.values()], pair, errors, at: new Date().toISOString() };
      })();
      if (LIVEC.size > 40) LIVEC.clear(); LIVEC.set(key, { at: Date.now(), p }); p.catch(() => LIVEC.delete(key));
      return p;
    })();
  }

  /* ---------- safety events ---------- */
  const evRow = (e, a, find) => { const v = e.vehicle || {}, tr = find({ sid: String(v.id || ''), name: s(v.name, 60), vin: '' });
    return { id: s(e.id, 60), time: e.time, acc: a.n, aid: a.id, ec: tr ? tr.company : a.co || null, vehicle: s(v.name, 60), truck: tr ? tr.id : null, num: tr ? tr.num : null, driver: s(e.driver && e.driver.name, 80),
      labels: (Array.isArray(e.behaviorLabels) ? e.behaviorLabels : []).map(l => s(l.name || l.label, 60)).filter(Boolean), g: e.maxAccelerationGForce ?? null,
      lat: e.location && isFinite(+e.location.latitude) ? +e.location.latitude : null, lng: e.location && isFinite(+e.location.longitude) ? +e.location.longitude : null, coach: s(e.coachingState, 40),
      video: /^https:\/\//.test(e.downloadForwardVideoUrl || '') ? e.downloadForwardVideoUrl : null }; };
  // one pull at a time per workspace; everyone who asks meanwhile waits for the same pull
  function collectV(ws) {
    if (VBUSY.has(ws)) return VBUSY.get(ws);
    const p = (async () => {
      const L = (await all(ws)).filter(a => a.p === 'samsara'), to = Date.now(), from = to - VWIN, ev = [], errors = [];
      const trucks = L.length ? ((await D.loadColls(ws, ['trucks'])).trucks || []) : [];
      for (const a of L) {
        try { const find = matcher(trucks.filter(t => !a.co || t.company === a.co));
          for (const e of await pages(a, '/fleet/safety-events', { startTime: new Date(from).toISOString(), endTime: new Date(to).toISOString() }, 20)) ev.push(evRow(e, a, find));
        } catch (e) { errors.push({ acc: a.n, aid: a.id, err: errText(e) }); }
      }
      ev.sort((x, y) => String(y.time).localeCompare(String(x.time)));
      const st = { at: Date.now(), from, to, ev: ev.slice(0, 10000), errors, accs: L.map(a => a.id) }; VSTORE.set(ws, st);
      // the Reports page ranks drivers week by week: keep the count per day, driver and company (kv safeHist, 20 weeks) — only from a pull where every account answered
      if (L.length && !errors.length) {
        try {
          const g = (await D.q("SELECT value FROM kv WHERE ws=$1 AND key='tg'", [ws])).rows[0], h = (await D.q("SELECT value FROM kv WHERE ws=$1 AND key='safeHist'", [ws])).rows[0];
          const nh = require('./analytics').safeMerge(h && h.value, ev, from, to, (g && g.value && g.value.tz) || 'America/Chicago');
          await D.q('INSERT INTO kv(ws,key,value) VALUES($1,$2,$3) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [ws, 'safeHist', JSON.stringify(nh)]);
        } catch (e) { console.error('telematics: safety history', e.message); }
      }
      return st;
    })().finally(() => VBUSY.delete(ws));
    VBUSY.set(ws, p); return p;
  }
  // what one person may see from the store: their accounts, the company picked at the top, their companies, the period
  // (want: one unit and/or one driver — applied before the limit, so a busy fleet never cuts that unit's events)
  function vPick(st, L, co, A, trucks, a0, b0, max, want) {
    const ids = new Set(L.map(a => a.id)), byId = new Map(trucks.map(t => [t.id, t])), events = [];
    for (const e of st.ev) {
      if (!ids.has(e.aid) || (co && e.ec !== co) || (A && !(e.ec && A.has(e.ec))) || (want && !want(e))) continue;
      const t = Date.parse(e.time); if (!(t >= a0 && t <= b0)) continue;
      const { aid, ec, ...x } = e, tr = x.truck && byId.get(x.truck); events.push(tr ? { ...x, num: tr.num } : x); if (events.length >= max) break;
    }
    return { events, errors: st.errors.filter(e => ids.has(e.aid)).map(({ aid, ...x }) => x) };
  }

  /* ---------- trucks <-> provider vehicles ---------- */
  // one unit's name in Samsara and on the site: "Truck 180", "unit 180" and "180" are the same (the rule Video Library uses to put the records of a unit together)
  const unitKey = n => String(n || '').toLowerCase().replace(/[^a-z0-9]+/g, '').replace(/^(unit|trk|truck|trl|trailer)/, '');
  // vs (the account's vehicles, when the caller has them): Samsara often keeps several records of one unit — a gateway moved, the unit added again, under another name or the same VIN.
  // The records of one unit (the same VIN, or the same unit number in the name) are one vehicle, so the truck found through any one of them is the truck of all of them.
  function matcher(trucks, vs) {
    const byVin = new Map(), bySid = new Map(), byNum = new Map();
    // the number alone also matches ("Unit 128" in Samsara = 128 on the site); sname = the Samsara name kept when the number was cleaned up
    const key = n => { let s = String(n || '').trim().toLowerCase().replace(/^(unit|trk|truck|trl|trailer)\s*#?\s*/, '').replace(/^#\s*/, ''); s = s.split(/[\s|(\/]/)[0] || ''; return s.replace(/[^a-z0-9]/g, ''); }, byKey = new Map();
    // two rows for one number (a copy of the truck): the one that is not archived and is already linked to Samsara counts, whatever the order the database returns them in
    const rank = t => (t.archived ? 0 : 2) + (t.tsid ? 1 : 0), put = (m, k, t) => { const o = m.get(k); if (!o || rank(t) >= rank(o)) m.set(k, t); };
    trucks.forEach(t => { const v = cleanVin(t.vin); if (v) put(byVin, v, t); if (t.tsid) put(bySid, String(t.tsid), t); [t.num, t.sname].forEach(n => { if (n) put(byNum, String(n).trim().toLowerCase(), t); }); const k = key(t.num); if (k) { const o = byKey.get(k); byKey.set(k, o === undefined ? t : o === null ? null : rank(t) > rank(o) ? t : rank(t) < rank(o) ? o : null); } });
    const direct = v => (v.vin && byVin.get(v.vin)) || bySid.get(v.sid) || (v.name && (byNum.get(v.name.trim().toLowerCase()) || byKey.get(key(v.name)))) || null;
    if (!Array.isArray(vs) || vs.length < 2) return direct;
    const par = new Map(vs.map(v => [v.sid, v.sid])), root = k => { while (par.get(k) !== k) { par.set(k, par.get(par.get(k))); k = par.get(k); } return k; }, tag = new Map();
    const join = (t, sid) => { const o = tag.get(t); if (o === undefined) tag.set(t, sid); else { const x = root(o), y = root(sid); if (x !== y) par.set(x, y); } };
    for (const v of vs) { if (v.vin && v.vin.length >= 11) join('v:' + v.vin, v.sid); const n = unitKey(v.name); if (n) join('n:' + n, v.sid); }
    const hit = new Map();   // a group of records → the trucks its records match
    for (const v of vs) { const g = root(v.sid), tr = direct(v); if (!hit.has(g)) hit.set(g, new Set()); if (tr) hit.get(g).add(tr); }
    return v => { if (!par.has(v.sid)) return direct(v); const one = hit.get(root(v.sid)); return one && one.size === 1 ? [...one][0] : direct(v); };
  }
  // pull odometer + location into the trucks; one Samsara reading per truck per day in the mileage history.
  // A truck can be known by several Samsara records (an old one that went quiet, the same VIN under another name, one in each account): every account is read first and the truck
  // gets the reading that is the newest of all. The truck row is read again just before it is written, so what a person changed meanwhile is never lost.
  async function syncMiles(u, ws = 'main') {
    const L = visible(await all(ws), u).filter(a => a.p === 'samsara'); if (!L.length) return { accounts: 0, updated: 0, matched: 0, unmatched: 0, errors: [] };
    const A = u ? D.allowedOf(u) : null, DB = await D.loadColls(ws, ['trucks']), trucks = (DB.trucks || []).filter(t => !t.archived && (!A || A.has(t.company)));   // an archived row is no truck any more: Samsara never lands on it instead of the truck that works
    const out = { accounts: L.length, updated: 0, matched: 0, unmatched: 0, errors: [] }, full = await all(ws), now = new Date().toISOString(), best = new Map(), got = [], bad = [];
    for (const a of L) {
      const rec = full.find(x => x.id === a.id);
      try {
        const [vs, st] = await Promise.all([vehicles(a), stats(a)]), find = matcher(trucks.filter(t => !a.co || t.company === a.co), vs);
        VEH.set(a.id, { v: vs, at: Date.now() });   // the list just read is the newest there is: the live map and Video Library take it for the next 5 minutes
        for (const v of vs) { const tr = find(v), x = st.get(v.sid); if (!tr) { out.unmatched++; continue; } const b = best.get(tr.id); if (!b || (x && !b.x) || (x && lastRead(x) > lastRead(b.x))) best.set(tr.id, { tr, v, x }); }
        if (rec) Object.assign(rec, { ok: true, err: null, cnt: vs.length, synced: now, checked: now });
        got.push({ a, vs, find });
      } catch (e) { out.errors.push({ acc: a.n, err: errText(e) }); bad.push(a); if (rec) Object.assign(rec, { ok: false, err: errText(e), checked: now }); }
    }
    out.matched = best.size;
    for (const { tr, v, x } of best.values()) {
      if (!x) continue;
      try { if (await writeReading(ws, tr.id, v, x, now)) out.updated++; } catch (e) { console.error('telematics sync', tr.num, e.message); }
    }
    // the Samsara Overview, checked at every sync: a truck whose gateway is paired is one of the fleet, one whose gateway was taken off is not (see pairsOf). Written only when it changed, and never counted as a mileage update.
    out.paired = 0; out.unpaired = 0;
    try {
      const byId = new Map(trucks.map(t => [t.id, t]));
      for (const [id, p] of pairsOf(got, bad, trucks, !A)) {
        if (p) out.paired++; else out.unpaired++;
        const t = byId.get(id); if (t && t.sgw === p) continue;
        try { await writePair(ws, id, p); } catch (e) { console.error('telematics sync (gateway)', id, e.message); }
      }
    } catch (e) { console.error('telematics sync (gateway)', e.message); }
    for (const k of [...LIVEC.keys()]) if (k.startsWith(ws + '|')) LIVEC.delete(k);   // what the sync just found is what the next live answer says (not the one kept for the last 30 seconds)
    await put(ws, full); return out;
  }
  // 1 = Samsara lists the truck with a gateway paired (it is in the Overview), 0 = it does not. The row is read again just before it is written, like the readings.
  async function writePair(ws, id, p) {
    const row = (await D.q("SELECT data FROM records WHERE coll='trucks' AND id=$1 AND ws=$2", [id, ws])).rows[0]; if (!row || !row.data || typeof row.data !== 'object' || row.data.sgw === p) return false;
    const d = row.data; d.sgw = p;
    await D.q("UPDATE records SET data=$2::jsonb, updated_at=now(), updated_by='samsara' WHERE coll='trucks' AND id=$1 AND ws=$3", [id, JSON.stringify(d), ws]);
    return true;
  }
  // what Samsara says now goes onto the truck: the Samsara record that counts, the time it last heard from the truck, the odometer (value, when Samsara read it, engine or GPS), the place
  async function writeReading(ws, id, v, x, now) {
    const row = (await D.q("SELECT data FROM records WHERE coll='trucks' AND id=$1 AND ws=$2", [id, ws])).rows[0]; if (!row || !row.data || typeof row.data !== 'object') return false;
    const d = row.data; let ch = false;
    if (d.tsid !== v.sid) { d.tsid = v.sid; ch = true; }
    { const seen = [x.at, x.locAt].map(z => Date.parse(z || '')).filter(isFinite).sort((p, q) => q - p)[0];   // the last time Samsara heard from this truck (kept to the nearest 6 hours)
      if (seen && (!d.seenAt || Math.abs(Date.parse(d.seenAt) - seen) > 6 * 3600e3)) { d.seenAt = new Date(seen).toISOString(); ch = true; } }
    if (x.mi != null && x.mi >= 0) {
      const at = x.at && isFinite(Date.parse(x.at)) ? x.at : null;   // when Samsara read the odometer: that is the truck's "last update"
      if (String(d.miles) !== String(x.mi)) {
        const prev = d.miles; d.miles = String(x.mi); d.miAt = at || now; ch = true;
        const mh = Array.isArray(d.mh) ? d.mh : [], day = String(at || now).slice(0, 10), e = { mi: x.mi, at: at || now, src: 'samsara', by: 'Samsara' };
        if (!mh.length && prev !== '' && prev != null && +prev !== x.mi) mh.push({ mi: +prev, at: null, src: 'unknown' });
        const same = mh.findIndex(m => m && m.src === 'samsara' && String(m.at || '').slice(0, 10) === day); if (same >= 0) mh[same] = e; else mh.push(e);
        d.mh = mh.sort((p, q) => String(q.at || '').localeCompare(String(p.at || ''))).slice(0, 300);
      } else if (at && !(Date.parse(d.miAt || '') >= Date.parse(at))) { d.miAt = at; ch = true; }   // the same number, read again later: the reading time moves on
      if (x.src && d.miSrc !== x.src) { d.miSrc = x.src; ch = true; }
    }
    if (x.loc && x.loc !== d.loc) { d.loc = x.loc; ch = true; }
    if (x.lat != null) { d.gps = { lat: x.lat, lng: x.lng, at: x.locAt || now }; if (x.sp != null) d.gps.sp = x.sp; ch = true; }
    if (!ch) return false;
    await D.q("UPDATE records SET data=$2::jsonb, updated_at=now(), updated_by='samsara' WHERE coll='trucks' AND id=$1 AND ws=$3", [id, JSON.stringify(d), ws]);
    return true;
  }

  /* ---------- routes ---------- */
  function routes(app, { auth, staff, intOk, wrap, limit, okId, denyOf, roOf, mainOnly, tg }) {
    const sec = (k, write) => wrap(async (req, res, next) => { const d = await denyOf(req.u); if (d.includes(k) || (write && (await roOf(req.u)).includes(k))) return res.status(403).json({ error: 'section' }); next(); });
    app.get('/api/telem', auth(), staff, wrap(async (req, res) => { const L = await all(req.ws); res.json({ accounts: visible(L, req.u).map(pub) }); }));
    app.post('/api/telem', limit('telemadd', 20, 10 * 60e3), auth(), staff, intOk, wrap(async (req, res) => {
      const b = req.body || {}, n = String(b.n || '').trim().slice(0, 60), key = String(b.key || '').trim(), region = HOSTS[b.region] ? b.region : 'us';
      if (b.p === 'motive') return res.status(400).json({ error: 'soon' });
      if (b.p !== 'samsara' || !n || key.length < 20 || key.length > 400 || /\s/.test(key)) return res.status(400).json({ error: 'bad' });
      const co = b.co && okId(b.co) ? b.co : null;
      if (co) { const cr = (await D.q("SELECT value FROM kv WHERE ws=$1 AND key='comps'", [req.ws])).rows[0]; if (!cr || !Array.isArray(cr.value) || !cr.value.some(c => c && c.id === co)) return res.status(400).json({ error: 'bad' }); }
      const a = { id: D.C.uid(), n, p: 'samsara', co, region, key: D.C.seal(key), last4: key.slice(-4), at: new Date().toISOString(), by: CIO.shown(req.u) };
      try { const vs = await vehicles(a); a.ok = true; a.cnt = vs.length; a.checked = new Date().toISOString(); }
      catch (e) { return res.status(400).json({ error: errText(e) }); }
      const L = await all(req.ws); L.push(a); await put(req.ws, L); D.audit(req.u.id, 'telem.add', a.id, { n, co, region }, req.ip);
      res.json({ account: pub(a) });
    }));
    app.post('/api/telem/:id/test', limit('telemtest', 30, 10 * 60e3), auth(), staff, intOk, wrap(async (req, res) => {
      const L = await all(req.ws), a = L.find(x => x.id === req.params.id); if (!a) return res.status(404).json({ error: 'none' });
      try { const vs = await vehicles(a); Object.assign(a, { ok: true, err: null, cnt: vs.length, checked: new Date().toISOString() }); } catch (e) { Object.assign(a, { ok: false, err: errText(e), checked: new Date().toISOString() }); }
      await put(req.ws, L); res.json({ account: pub(a) });
    }));
    // rename an account or move it to another company (the key stays as it is)
    app.patch('/api/telem/:id', limit('telemed', 60, 10 * 60e3), auth(), staff, intOk, wrap(async (req, res) => {
      const L = await all(req.ws), a = L.find(x => x.id === req.params.id), b = req.body || {}; if (!a) return res.status(404).json({ error: 'none' });
      if (b.n !== undefined) { const n = String(b.n || '').trim().slice(0, 60); if (!n) return res.status(400).json({ error: 'bad' }); a.n = n; }
      if (b.co !== undefined) { const co = b.co && okId(b.co) ? b.co : null;
        if (co) { const cr = (await D.q("SELECT value FROM kv WHERE ws=$1 AND key='comps'", [req.ws])).rows[0]; if (!cr || !Array.isArray(cr.value) || !cr.value.some(c => c && c.id === co)) return res.status(400).json({ error: 'bad' }); }
        a.co = co; }
      await put(req.ws, L); D.audit(req.u.id, 'telem.edit', a.id, { n: a.n, co: a.co }, req.ip); res.json({ account: pub(a) });
    }));
    app.delete('/api/telem/:id', auth(), staff, intOk, wrap(async (req, res) => {
      const L = await all(req.ws), i = L.findIndex(x => x.id === req.params.id); if (i < 0) return res.status(404).json({ error: 'none' });
      const [a] = L.splice(i, 1); await put(req.ws, L); D.audit(req.u.id, 'telem.delete', a.id, { n: a.n }, req.ip); res.json({ ok: true });
    }));
    // every vehicle the person's accounts report, with odometer and whether it is already a truck on the site
    app.get('/api/telem/vehicles', limit('telemv', 60, 10 * 60e3), auth(), staff, sec('trucks'), wrap(async (req, res) => {
      const co = req.query.co && okId(String(req.query.co)) ? String(req.query.co) : null;   // the company picked at the top: its own accounts + the shared ones
      const L = visible(await all(req.ws), req.u).filter(a => a.p === 'samsara' && (!co || !a.co || a.co === co)); if (!L.length) return res.json({ accounts: 0, vehicles: [], errors: [] });
      const A = D.allowedOf(req.u), DB = await D.loadColls(req.ws, ['trucks']), trucks = (DB.trucks || []).filter(t => !A || A.has(t.company));
      const out = [], errors = [], seenId = new Map(), per = {};
      L.sort((x, y) => (x.cnt || 1e9) - (y.cnt || 1e9));   // the narrower token first: a vehicle that two keys both see is shown under the smaller account
      for (const a of L) {
        try { const [vs, st] = await Promise.all([vehicles(a), stats(a).catch(() => new Map())]), find = matcher(trucks.filter(t => !a.co || t.company === a.co), vs);
          per[a.id] = vs.length;
          vs.forEach(v => { const k = v.sid || v.vin, dup = k && seenId.get(k); if (dup) { if (!dup.accs.includes(a.id)) dup.accs.push(a.id); return; }
            const tr = find(v), x = st.get(v.sid) || {}; const seen = [x.locAt, x.at].map(z => Date.parse(z || '')).filter(isFinite).sort((p, q) => q - p)[0];   // last time this vehicle reported to Samsara
          const row = { ...v, acc: a.id, accN: a.n, accs: [a.id], co: a.co || null, mi: x.mi ?? null, loc: x.loc || '', seen: seen ? new Date(seen).toISOString() : null, truck: tr ? tr.id : null, num: tr ? tr.num : null }; out.push(row); if (k) seenId.set(k, row); });
        } catch (e) { errors.push({ acc: a.n, err: errText(e) }); }
      }
      res.json({ accounts: L.length, list: L.map(a => ({ id: a.id, n: a.n, cnt: per[a.id] ?? null })), vehicles: out, errors });
    }));
    app.get('/api/telem/find', limit('telemf', 60, 10 * 60e3), auth(), staff, sec('trucks'), wrap(async (req, res) => {
      const qv = String(req.query.q || '').trim().toLowerCase(), qn = cleanVin(qv); if (!qv) return res.status(400).json({ error: 'bad' });
      const L = visible(await all(req.ws), req.u).filter(a => a.p === 'samsara'); if (!L.length) return res.json({ accounts: 0, matches: [] });
      const m = [], errors = [];
      for (const a of L) { try { for (const v of await vehicles(a)) if (v.name.toLowerCase() === qv || (qn.length >= 6 && v.vin.endsWith(qn)) || (qv.length >= 2 && v.name.toLowerCase().includes(qv))) m.push({ ...v, acc: a.id, co: a.co || null }); } catch (e) { errors.push({ acc: a.n, err: errText(e) }); } }
      m.sort((x, y) => (y.name.toLowerCase() === qv) - (x.name.toLowerCase() === qv));
      const top = m.slice(0, 8);
      if (top.length) { const a = L.find(x => x.id === top[0].acc); try { const st = await stats(a), x = st.get(top[0].sid); if (x) top[0].mi = x.mi; } catch {} }
      res.json({ accounts: L.length, matches: top, errors });
    }));
    // Add trailer: find it among the Samsara trailers by name or serial number
    app.get('/api/telem/find-trailer', limit('telemf', 60, 10 * 60e3), auth(), staff, sec('trailers'), wrap(async (req, res) => {
      const qv = String(req.query.q || '').trim().toLowerCase().slice(0, 60), qn = cleanVin(qv); if (!qv) return res.status(400).json({ error: 'bad' });
      const L = visible(await all(req.ws), req.u).filter(a => a.p === 'samsara'); if (!L.length) return res.json({ accounts: 0, matches: [] });
      const m = [], errors = [];
      for (const a of L) {
        try {
          for (const x of await pages(a, '/fleet/trailers', { limit: 512 }, 10)) {
            const name = s(x.name, 60), vin = cleanVin(x.trailerSerialNumber || x.vin || '').slice(0, 30), nm = name.toLowerCase();
            if (nm === qv || (qn.length >= 6 && vin.endsWith(qn)) || (qv.length >= 2 && nm.includes(qv))) m.push({ sid: s(x.id, 40), name, vin, plate: s(x.licensePlate, 20), acc: a.id, co: a.co || null });
          }
        } catch (e) { if (!(e && e.code === 'scope')) errors.push({ acc: a.n, err: errText(e) }); }
      }
      m.sort((x, y) => (y.name.toLowerCase() === qv) - (x.name.toLowerCase() === qv));
      res.json({ accounts: L.length, matches: m.slice(0, 8), errors });
    }));
    // Drivers page: the drivers kept in Samsara (name, phone, license number, the truck assigned to them)
    app.get('/api/telem/drivers', limit('telemd', 30, 10 * 60e3), auth(), staff, sec('drivers'), wrap(async (req, res) => {
      const L = visible(await all(req.ws), req.u).filter(a => a.p === 'samsara'); if (!L.length) return res.json({ accounts: 0, drivers: [] });
      const out = [], errors = [], seen = new Set();
      for (const a of L) {
        try {
          for (const x of await pages(a, '/fleet/drivers', { limit: 512, driverActivationStatus: 'active' }, 10)) {
            const sid = s(x.id, 40); if (!sid || seen.has(sid)) continue; seen.add(sid);
            const v = x.staticAssignedVehicle || {};
            out.push({ sid, name: s(x.name, 80), phone: s(x.phone, 30), lic: s(x.licenseNumber, 30), licSt: s(x.licenseState, 4), veh: s(v.id, 40), vehName: s(v.name, 60), co: a.co || null });
          }
        } catch (e) { errors.push({ acc: a.n, err: errText(e) }); }
      }
      res.json({ accounts: L.length, drivers: out, errors });
    }));
    app.get('/api/telem/live', limit('telemlive', 240, 10 * 60e3), auth(), staff, sec('trucks'), wrap(async (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json(await live(req.u, req.ws)); }));

    /* ---------- Issues → "Samsara codes": every fault code a truck reports now (the hourly snapshot), and which ones the team has looked at ---------- */
    // The serious ones (red lamp) already come as High issues by themselves (Settings → Telegram → Fault codes). This list is for everything else,
    // to work through when the hot issues are done: look at the code, make an issue of it, or mark it checked.
    const FLTAT = new Map(), FLT_OLD = 7 * 864e5, CK_KEEP = 60 * 864e5;   // a refresh on request: at most one in 90 s per workspace; a truck silent for a week is left out
    const ckOf = async ws => { const r = (await D.q("SELECT value FROM kv WHERE ws=$1 AND key='faultCk'", [ws])).rows[0]; return r && r.value && typeof r.value === 'object' && !Array.isArray(r.value) ? r.value : {}; };
    const codeKeys = f => { const k = (Array.isArray(f.codes) ? f.codes : []).map(WATCH.keyOf); return k.length ? k : ['|lamp']; };   // a lamp with no code has one key of its own
    app.get('/api/telem/faults', limit('telemflt', 120, 10 * 60e3), auth(), staff, sec('trucks'), wrap(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const ws = req.ws; let wait = 0, errors = [];
      if (req.query.refresh === '1') {
        const left = 90e3 - (Date.now() - (FLTAT.get(ws) || 0));
        if (left > 0) wait = Math.ceil(left / 1000);
        else { FLTAT.set(ws, Date.now()); try { const o = await watchWs(ws); if (o && Array.isArray(o.errors)) errors = o.errors; } catch (e) { errors = [{ err: errText(e) }]; } }
      }
      const connected = visible(await all(ws), req.u).some(a => a.p === 'samsara');
      const lr = (await D.q("SELECT value FROM kv WHERE ws=$1 AND key='telemLive'", [ws])).rows[0], live = lr && lr.value;
      const A = D.allowedOf(req.u), trucks = ((await D.loadColls(ws, ['trucks'])).trucks || []).filter(t => !t.archived && (!A || A.has(t.company)));
      const ck = await ckOf(ws), rows = [];
      for (const t of trucks) {
        const f = live && live.trucks && live.trucks[t.id] && live.trucks[t.id].f; if (!f) continue;
        const sev = WATCH.severity(f), at = Date.parse(f.at || ''); if (!sev || !isFinite(at) || Date.now() - at > FLT_OLD) continue;
        const keys = codeKeys(f), codes = (Array.isArray(f.codes) && f.codes.length ? f.codes : [{ src: '', code: '', desc: '' }]).map((c, i) => ({ src: s(c.src, 20), code: s(c.code, 80), desc: s(c.desc, 160), k: keys[i], ck: (ck[t.id] || {})[keys[i]] || null }));
        rows.push({ id: t.id, num: s(t.num, 40), company: t.company || null, at: f.at, sev, lights: Array.isArray(f.lights) ? f.lights.slice(0, 6) : [], cel: !!f.cel, codes });
      }
      rows.sort((a, b) => b.sev - a.sev || String(a.num).localeCompare(String(b.num), undefined, { numeric: true }));
      res.json({ at: live ? live.at : null, connected, rows, errors, wait });
    }));
    app.post('/api/telem/faults/check', limit('telemfck', 240, 10 * 60e3), auth(), staff, sec('trucks', true), wrap(async (req, res) => {
      const b = req.body || {}, tid = String(b.truck || ''), keys = (Array.isArray(b.keys) ? b.keys : []).map(k => s(k, 120)).filter(Boolean).slice(0, 60);
      if (!okId(tid) || !keys.length || (b.on !== undefined && typeof b.on !== 'boolean') || (b.issue != null && b.issue !== '' && !okId(String(b.issue)))) return res.status(400).json({ error: 'bad' });
      const A = D.allowedOf(req.u), tr = ((await D.loadColls(req.ws, ['trucks'])).trucks || []).find(t => t.id === tid);
      if (!tr || (A && !A.has(tr.company))) return res.status(404).json({ error: 'none' });
      const ck = await ckOf(req.ws), cur = ck[tid] && typeof ck[tid] === 'object' ? ck[tid] : {}, now = Date.now();
      for (const k of keys) { if (b.on === false) delete cur[k]; else cur[k] = { at: now, by: s(CIO.shown(req.u), 60), ...(b.issue ? { issue: String(b.issue) } : {}) }; }
      if (Object.keys(cur).length) ck[tid] = cur; else delete ck[tid];
      for (const id of Object.keys(ck)) { for (const k of Object.keys(ck[id])) if (!(ck[id][k] && now - ck[id][k].at < CK_KEEP)) delete ck[id][k]; if (!Object.keys(ck[id]).length) delete ck[id]; }   // marks older than 60 days go
      await D.q('INSERT INTO kv(ws,key,value) VALUES($1,$2,$3) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [req.ws, 'faultCk', JSON.stringify(ck)]);
      res.json({ ok: true, marks: ck[tid] || {} });
    }));

    /* ---------- Issues → "Fuel": the trucks that are low on fuel now (the hourly Samsara snapshot) and which of them were told to the driver group ---------- */
    // The bot does not post low fuel into a driver group by itself (Settings → Telegram → "Bot posts low fuel to driver groups by itself" is off unless the owner turns it on).
    // The office sees the list here and sends it from here; a truck that has been filled up leaves the list by itself.
    const fuelTg = async ws => { const r = (await D.q("SELECT value FROM kv WHERE ws=$1 AND key='tg'", [ws])).rows[0]; return r && r.value && typeof r.value === 'object' && !Array.isArray(r.value) ? r.value : {}; };
    const fuelLive = async ws => { const r = (await D.q("SELECT value FROM kv WHERE ws=$1 AND key='telemLive'", [ws])).rows[0]; return r && r.value; };
    const fuelNow = (live, id, low) => {   // the reading of one truck, when it is below the alert level and not older than two days
      const x = live && live.trucks && live.trucks[id] && live.trucks[id].fuel, at = x ? Date.parse(x.at || '') : NaN;
      return low > 0 && x && isFinite(+x.v) && +x.v < low && isFinite(at) && Date.now() - at <= FUEL_OLD ? { v: Math.round(+x.v), at: x.at } : null;
    };
    app.get('/api/telem/fuel', limit('telemfuel', 120, 10 * 60e3), auth(), staff, sec('trucks'), wrap(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const ws = req.ws; let wait = 0, errors = [];
      if (req.query.refresh === '1') {   // the same Samsara pull as the Samsara codes tab: at most one in 90 s per workspace
        const left = 90e3 - (Date.now() - (FLTAT.get(ws) || 0));
        if (left > 0) wait = Math.ceil(left / 1000);
        else { FLTAT.set(ws, Date.now()); try { const o = await watchWs(ws); if (o && Array.isArray(o.errors)) errors = o.errors; } catch (e) { errors = [{ err: errText(e) }]; } }
      }
      const connected = visible(await all(ws), req.u).some(a => a.p === 'samsara'), live = await fuelLive(ws), g = await fuelTg(ws), low = WATCH.lowOf(g.lowPct);
      const A = D.allowedOf(req.u), trucks = ((await D.loadColls(ws, ['trucks'])).trucks || []).filter(t => !t.archived && (!A || A.has(t.company))), sent = await fuelSentOf(ws), rows = [];
      for (const t of trucks) {
        const x = fuelNow(live, t.id, low); if (!x) continue;
        const m = sent[t.id];
        rows.push({ id: t.id, num: s(t.num, 40), company: t.company || null, v: x.v, at: x.at, tg: !!t.tg, sent: m && Date.now() - m.at < FUEL_SENT_KEEP ? { at: m.at, by: s(m.by, 60), v: m.v } : null });
      }
      rows.sort((a, b) => a.v - b.v || String(a.num).localeCompare(String(b.num), undefined, { numeric: true }));
      let bot = false; try { bot = !!(tg && tg.enabled(await tg.botFor(ws))); } catch { }
      res.json({ at: live ? live.at : null, connected, low, auto: g.fuelAuto === true, bot, rows, errors, wait });
    }));
    app.post('/api/telem/fuel/send', limit('telemfsend', 60, 10 * 60e3), auth(), staff, sec('trucks', true), wrap(async (req, res) => {
      const b = req.body || {}, ids = [...new Set((Array.isArray(b.trucks) ? b.trucks : []).map(String))];
      if (!ids.length || ids.length > 100 || !ids.every(okId) || (b.again !== undefined && typeof b.again !== 'boolean')) return res.status(400).json({ error: 'bad' });
      const ws = req.ws, live = await fuelLive(ws), low = WATCH.lowOf((await fuelTg(ws)).lowPct), A = D.allowedOf(req.u);
      const trucks = new Map(((await D.loadColls(ws, ['trucks'])).trucks || []).filter(t => !t.archived && (!A || A.has(t.company))).map(t => [t.id, t])), sent = await fuelSentOf(ws), results = [], told = [];
      for (const id of ids) {
        const t = trucks.get(id), x = t && fuelNow(live, id, low);
        if (!t) { results.push({ id, ok: false, error: 'none' }); continue; }
        if (!x) { results.push({ id, ok: false, error: 'not_low' }); continue; }   // filled up (or no fresh reading) since the list was opened
        if (!t.tg) { results.push({ id, ok: false, error: 'no_group' }); continue; }
        if (sent[id] && Date.now() - sent[id].at < FUEL_SENT_KEEP && !b.again) { results.push({ id, ok: false, error: 'sent' }); continue; }
        let r; try { r = tg ? await tg.sendFuel(ws, id, x.v) : { ok: false, error: 'bot_off' }; } catch (e) { r = { ok: false, error: 'failed' }; }
        if (r && r.ok) { sent[id] = { at: Date.now(), by: s(CIO.shown(req.u), 60), v: x.v }; told.push(t.num); results.push({ id, ok: true, sent: sent[id] }); }
        else results.push({ id, ok: false, error: (r && r.error) || 'failed' });
      }
      if (told.length) { await fuelSentPut(ws, sent); D.audit(req.u.id, 'telem.fuel.send', null, { n: told.length, trucks: told.slice(0, 20) }, req.ip); }
      res.json({ results });
    }));
    app.post('/api/telem/sync-miles', limit('telemsync', 20, 10 * 60e3), auth(), staff, sec('trucks', true), wrap(async (req, res) => {
      const r = await syncMiles(req.u, req.ws); D.audit(req.u.id, 'telem.sync', null, { updated: r.updated }, req.ip); res.json(r);
    }));
    // safety events for the Violation Report (max 31 days a request); the last 8 days come from the hourly store
    app.get('/api/telem/violations', limit('telemev', 60, 10 * 60e3), auth(), staff, sec('violations'), wrap(async (req, res) => {
      const a0 = new Date(String(req.query.from || '')), b0 = new Date(String(req.query.to || '')); if (isNaN(a0) || isNaN(b0) || b0 <= a0 || b0 - a0 > 31 * 864e5) return res.status(400).json({ error: 'bad' });
      const co = req.query.co && okId(String(req.query.co)) ? String(req.query.co) : null;   // the company picked at the top
      // one unit or one driver (the search on the Violation Report): the events are cut to it BEFORE the 2000 limit, so a busy fleet never hides that unit's events
      const unitQ = req.query.unit === undefined || req.query.unit === '' ? '' : String(req.query.unit); if (unitQ && !okId(unitQ)) return res.status(400).json({ error: 'bad' });
      const nm = x => String(x || '').replace(/\s+/g, ' ').trim().toLowerCase(), drvQ = nm(String(req.query.drv || '').slice(0, 80));
      const want = unitQ || drvQ ? (e => (!unitQ || e.truck === unitQ) && (!drvQ || nm(e.driver) === drvQ)) : null;
      const L = visible(await all(req.ws), req.u).filter(a => a.p === 'samsara' && (!co || !a.co || a.co === co)); if (!L.length) return res.json({ accounts: 0, events: [], errors: [] });
      const A = D.allowedOf(req.u), DB = await D.loadColls(req.ws, ['trucks']), trucks = (DB.trucks || []).filter(t => !A || A.has(t.company)), ev = [], errors = [];
      const unitTr = unitQ ? trucks.find(t => t.id === unitQ) : null;
      if (unitQ && !unitTr) return res.json({ accounts: L.length, events: [], errors: [] });   // not a unit this person may see: the same answer as for an unknown one
      // the last 8 days: from the store that is filled every hour (Samsara takes ~40 s for a week of 10 accounts); ?fresh=1 (Refresh) pulls it again
      if (+a0 >= Date.now() - VWIN + 60e3) {
        let st = VSTORE.get(req.ws);
        if (req.query.fresh === '1' || !st || !vFresh(st) || L.some(a => !st.accs.includes(a.id))) st = await collectV(req.ws);
        if (st && +a0 >= st.from) return res.json({ accounts: L.length, ...vPick(st, L, co, A, trucks, +a0, +b0, 2000, want), cached: new Date(st.at).toISOString() });
      }
      // older periods: the same period for the same people within the hour is answered from memory; ?fresh=1 asks again
      const ck = [req.ws, co || '', A ? [...A].sort().join(',') : '*', L.map(a => a.id).join(','), Math.floor(a0 / 36e5), Math.floor(b0 / 36e5), unitQ, drvQ].join('|'), hit = VCACHE.get(ck);
      if (hit && Date.now() - hit.at < 60 * 60e3 && req.query.fresh !== '1') return res.json({ ...hit.v, cached: new Date(hit.at).toISOString() });
      for (const a of L) {
        if (unitTr && a.co && a.co !== unitTr.company) continue;   // that account holds only another company's trucks
        try { const find = matcher(trucks.filter(t => !a.co || t.company === a.co)), q0 = { startTime: a0.toISOString(), endTime: b0.toISOString() };
          let raw = null;
          // one unit whose Samsara id is known: ask Samsara for that vehicle only (quick, and the page limit cannot cut it); if Samsara refuses the filter, ask for everything
          if (unitTr && unitTr.tsid) { try { raw = await pages(a, '/fleet/safety-events', { ...q0, vehicleIds: String(unitTr.tsid) }, 10); } catch (e) { if (e && ['key', 'scope', 'busy', 'net'].includes(e.code)) throw e; } }
          if (!raw) raw = await pages(a, '/fleet/safety-events', q0, 10);
          for (const e of raw) {
            const { aid, ec, ...x } = evRow(e, a, find);
            if (co && ec !== co) continue;   // a shared account: only that company's trucks
            if (A && !(ec && A.has(ec))) continue;   // never another company's events for someone limited to their companies
            if (want && !want(x)) continue;
            ev.push(x);
          }
        } catch (e) { errors.push({ acc: a.n, err: errText(e) }); }
      }
      ev.sort((x, y) => String(y.time).localeCompare(String(x.time)));
      const v = { accounts: L.length, events: ev.slice(0, 2000), errors };
      if (!errors.length) { VCACHE.set(ck, { at: Date.now(), v }); if (VCACHE.size > 60) VCACHE.delete(VCACHE.keys().next().value); }
      res.json(v);
    }));
    // Today: who had the most safety events in the last 7 days — only from the store, never waits for Samsara
    app.get('/api/telem/violations-top', limit('telemtop', 120, 10 * 60e3), auth(), staff, sec('violations'), wrap(async (req, res) => {
      const co = req.query.co && okId(String(req.query.co)) ? String(req.query.co) : null;
      const L = visible(await all(req.ws), req.u).filter(a => a.p === 'samsara' && (!co || !a.co || a.co === co)); if (!L.length) return res.json({ accounts: 0 });
      const st = VSTORE.get(req.ws);
      if (!st || !vFresh(st) || L.some(a => !st.accs.includes(a.id))) { collectV(req.ws).catch(() => {}); if (!st || Date.now() - st.at > 24 * 36e5) return res.json({ accounts: L.length, pending: true }); }
      const A = D.allowedOf(req.u), DB = await D.loadColls(req.ws, ['trucks']), trucks = (DB.trucks || []).filter(t => !A || A.has(t.company)), b0 = Date.now(), a0 = b0 - 7 * 864e5;
      const { events } = vPick(st, L, co, A, trucks, a0, b0, 1e9), cnt = (f) => { const m = new Map(); events.forEach(e => { const k = f(e); if (k) m.set(k, (m.get(k) || 0) + 1); }); return [...m].sort((x, y) => y[1] - x[1]).slice(0, 5); };
      res.json({ accounts: L.length, at: new Date(st.at).toISOString(), total: events.length,
        trucks: cnt(e => e.truck || (e.vehicle ? '~' + e.vehicle : '')).map(([k, n]) => { const tr = k[0] === '~' ? null : trucks.find(t => t.id === k); return { id: tr ? tr.id : null, num: tr ? tr.num : k.slice(1), n }; }),
        drivers: cnt(e => e.driver).map(([name, n]) => ({ name, n })) });
    }));
  }

  /* ---------- low fuel that was sent to a driver group from Issues → Fuel: remembered until the truck is filled up (alert level + 10 points) or 3 days pass (kv "fuelSent": { truckId: { at, by, v } }) ---------- */
  const FUEL_OLD = 48 * 3600e3, FUEL_SENT_KEEP = 3 * 864e5;
  const fuelSentOf = async ws => { const r = (await D.q("SELECT value FROM kv WHERE ws=$1 AND key='fuelSent'", [ws])).rows[0]; return r && r.value && typeof r.value === 'object' && !Array.isArray(r.value) ? r.value : {}; };
  const fuelSentPut = (ws, m) => D.q('INSERT INTO kv(ws,key,value) VALUES($1,$2,$3) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [ws, 'fuelSent', JSON.stringify(m)]);
  async function fuelSentPrune(ws, snap) {   // every new snapshot: a truck that is full again (or was told long ago, or is gone) can be told about again next time it runs low
    try {
      const m = await fuelSentOf(ws), ids = Object.keys(m); if (!ids.length) return;
      const g = (await D.q("SELECT value FROM kv WHERE ws=$1 AND key='tg'", [ws])).rows[0], low = WATCH.lowOf(g && g.value && g.value.lowPct), now = Date.now(); let dirty = false;
      for (const id of ids) {
        const x = snap && snap.trucks && snap.trucks[id] && snap.trucks[id].fuel;
        if (!(m[id] && now - m[id].at < FUEL_SENT_KEEP) || (x && isFinite(+x.v) && +x.v >= low + WATCH.FUEL_BACK)) { delete m[id]; dirty = true; }
      }
      if (dirty) await fuelSentPut(ws, m);
    } catch (e) { console.error('telematics fuel marks', ws, e.message); }
  }

  /* ---------- the live watch: fault codes, fuel and DEF of every truck, kept for the Telegram side (kv "telemLive") ---------- */
  // one snapshot per truck: { f: { at, lights, cel, codes }, fuel: { v, at }, def: { v, at } }; the Telegram tick decides what is news (lib/watch.js)
  async function watchWs(ws = 'main') {
    const L = (await all(ws)).filter(a => a.p === 'samsara'); if (!L.length) return null;
    const { faultsOf } = require('./samlive');
    const trucks = ((await D.loadColls(ws, ['trucks'])).trucks || []).filter(t => !t.archived), out = { at: new Date().toISOString(), trucks: {}, errors: [] }, when = x => Math.max(0, ...[x.f && x.f.at, x.fuel && x.fuel.at, x.def && x.def.at].map(z => Date.parse(z || '') || 0));
    for (const a of L) {
      try {
        const vs = await vehiclesC(a), find = matcher(trucks.filter(t => !a.co || t.company === a.co), vs), bySid = new Map(vs.map(v => [v.sid, v]));
        for (const x of await pages(a, '/fleet/vehicles/stats', { types: 'faultCodes,fuelPercents,defLevelMilliPercent' })) {
          const sid = String(x.id), v = bySid.get(sid) || { sid, name: s(x.name, 60), vin: '' }, tr = find(v); if (!tr) continue;
          const snap = {}, f = faultsOf(Array.isArray(x.faultCodes) ? x.faultCodes[0] : x.faultCodes);
          if (f && f.at) snap.f = { at: f.at, lights: f.lights, cel: !!f.cel, codes: (f.codes || []).slice(0, 8).map(c => ({ src: c.src, code: c.code, desc: s(c.desc, 160) })) };
          // the snapshot call is asked for "fuelPercents" but answers with "fuelPercent" (one reading); a list is read too, in case Samsara ever sends one
          const fr = x.fuelPercent != null ? x.fuelPercent : x.fuelPercents, fu = Array.isArray(fr) ? fr[fr.length - 1] : fr; if (fu && fu.value != null && isFinite(+fu.value)) snap.fuel = { v: Math.round(+fu.value), at: fu.time || null };
          const de = Array.isArray(x.defLevelMilliPercent) ? x.defLevelMilliPercent[0] : x.defLevelMilliPercent; if (de && de.value != null && isFinite(+de.value)) snap.def = { v: Math.round(+de.value / 1000), at: de.time || null };
          if (!snap.f && !snap.fuel && !snap.def) continue;
          const b = out.trucks[tr.id]; if (!b || when(snap) > when(b)) out.trucks[tr.id] = snap;   // several Samsara records of one truck: the one that reported last
        }
      } catch (e) { out.errors.push({ acc: a.n, err: errText(e) }); }
    }
    if (out.errors.length && !Object.keys(out.trucks).length) return out;   // nothing came back: keep what we had
    await D.q('INSERT INTO kv(ws,key,value) VALUES($1,$2,$3) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [ws, 'telemLive', JSON.stringify(out)]);
    await fuelSentPrune(ws, out);
    return out;
  }

  /* ---------- every hour while the office works (each workspace, its own keys and time zone) ---------- */
  const lastHour = {};
  async function wsList() { try { return (await D.q('SELECT id FROM workspaces WHERE NOT disabled')).rows.map(r => r.id); } catch { return ['main']; } }
  async function tickWs(ws) {
    try {
      const L = await all(ws); if (!L.some(a => a.p === 'samsara')) return;
      const tgv = (await D.q("SELECT value FROM kv WHERE ws=$1 AND key='tg'", [ws])).rows[0], tz = (tgv && tgv.value && tgv.value.tz) || 'America/Chicago';   // (every 5 minutes: read one setting, not the whole database)
      let p; try { p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value])); } catch { return; }
      const h = +p.hour, key = `${p.year}-${p.month}-${p.day} ${p.hour}`; if (h < HOURS[0] || h > HOURS[1] || key === lastHour[ws]) return; lastHour[ws] = key;
      const r = await syncMiles(null, ws); if (r.updated) console.log('telematics:', ws, 'updated', r.updated, 'trucks');
      try { const st = await collectV(ws); if (st.errors.length) console.log('telematics: safety events', ws, st.errors.length, 'account(s) failed'); } catch (e) { console.error('telematics safety events', ws, e.message); }
      try { await watchWs(ws); } catch (e) { console.error('telematics watch', ws, e.message); }
    } catch (e) { console.error('telematics tick', ws, e.message); }
  }
  async function tick() { const ws = await wsList(); for (const w of (ws.length ? ws : ['main'])) await tickWs(w); }
  function start() { setInterval(tick, 5 * 60e3).unref(); setTimeout(tick, 30e3).unref(); }
  return { routes, start, syncMiles, tick, collectV, live, watch: watchWs, _all: all, h: { sam, samPost, pages, visible, all, errText, vehicles, vehiclesC, pairsOf } };
}
module.exports = { make, cleanVin };
