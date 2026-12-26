'use strict';
// The Reports page's server side: cost analysis, monthly budget, driver settlement, shop ratings, safety ranking of drivers, fuel-card statements.
// Numbers come from lib/analytics.js and lib/fuel.js; the PDFs from lib/rpdf.js. Everything here follows the same access rules as the data itself:
// a person limited to some companies sees only those (scopeState), and a section the owner switched off for the person stays closed.
const AN = require('./analytics'), F = require('./fuel'), RPDF = require('./rpdf'), RP = require('./reports');
const CIO = require('./cio');   // the platform owner is "CIO" in every name that is written

const okDay = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && !isNaN(Date.parse(s));
const LANGS = ['en', 'ru', 'uz'];
const FUEL_COLS = 'ws,id,batch,d,tm,tid,unit,driver,card,merchant,city,st,product,kind,gal,ppg,amt,odo';

function mount(app, d) {
  const { q, auth, staff, wrap, limit, okId, loadAll, scopeState, allowedOf, denyOf, roOf, kvGet, saveKv, wsAudit, TG, geo, TM, express } = d;
  const guard = sec => wrap(async (req, res, next) => { if ((await denyOf(req.u)).includes(sec)) return res.status(403).json({ error: 'section' }); next(); });
  const canWrite = sec => wrap(async (req, res, next) => { if ((await roOf(req.u)).includes(sec)) return res.status(403).json({ error: 'ro' }); next(); });
  const ctx = async req => {
    const all = await loadAll(req.ws), A = allowedOf(req.u), DB = A ? scopeState(all.DB, A) : all.DB, S = all.S, tz = (S.tg && S.tg.tz) || 'America/Chicago';
    return { DB, S, A, full: all.DB, tz, today: TG.nowIn(tz).date };
  };
  const period = (req, today) => {
    const f = String(req.query.from || ''), t = String(req.query.to || ''), from = okDay(f) ? f : today.slice(0, 7) + '-01', to = okDay(t) ? t : today;
    return from <= to && (Date.parse(to) - Date.parse(from)) / 864e5 <= 400 ? { from, to } : null;
  };
  const coOf = (req, A) => { const co = String(req.query.co || ''); return !co ? '' : !okId(co) || (A && !A.has(co)) ? null : co; };
  const langOf = req => LANGS.includes(req.query.lang) ? req.query.lang : 'en';
  const file = (res, type, name, buf) => res.set({ 'Content-Type': type, 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end(buf);
  const fmtOf = req => ['csv', 'pdf'].includes(req.query.format) ? req.query.format : 'json';
  const L = (name, max) => limit(name, max, 10 * 60e3);
  // a person limited to some companies sees those companies' budgets only (the whole-fleet limit would be set against a part of the spending)
  const budgetsFor = (c, co) => AN.budgets(c.DB, c.S, c.today, co).filter(b => !c.A || (b.co && c.A.has(b.co)));

  /* ---------- costs ---------- */
  app.get('/api/reports/costs', L('rpcost', 90), auth(), staff, guard('invoices'), wrap(async (req, res) => {
    const c = await ctx(req), p = period(req, c.today), co = coOf(req, c.A); if (!p || co === null) return res.status(400).json({ error: 'bad' });
    const data = AN.costs(c.DB, c.S, { ...p, co }); data.budgets = budgetsFor(c, co); data.today = c.today;
    const fm = fmtOf(req);
    if (fm === 'csv') {
      const rows = [['Unit', 'Company', 'Invoices', 'Cost', 'Miles', 'Cost per mile', 'Previous period', 'Change %']];
      data.byTruck.forEach(r => rows.push([r.num, AN.compName(c.S, r.company), r.n, r.cost, r.mi == null ? '' : r.mi, r.cpm == null ? '' : r.cpm, r.prev, r.change == null ? '' : r.change]));
      wsAudit(req, 'report.costs.csv', null, { co: co || 'all' }); return file(res, 'text/csv; charset=utf-8', `Cost-analysis-${p.from}_${p.to}.csv`, Buffer.from(AN.toCsv(rows), 'utf8'));
    }
    if (fm === 'pdf') { const buf = RPDF.costs(data, c.S, { lang: langOf(req), today: c.today, budgets: data.budgets }); wsAudit(req, 'report.costs.pdf', null, { co: co || 'all', bytes: buf.length }); return file(res, 'application/pdf', RPDF.fileName('costs', data), buf); }
    res.set('Cache-Control', 'no-store').json(data);
  }));
  app.get('/api/reports/budgets', L('rpbud', 120), auth(), staff, guard('invoices'), wrap(async (req, res) => {
    const c = await ctx(req), co = coOf(req, c.A); if (co === null) return res.status(400).json({ error: 'bad' });
    res.set('Cache-Control', 'no-store').json({ today: c.today, budgets: budgetsFor(c, co) });
  }));

  /* ---------- one truck: the days it could not work (In Shop, Out of Service, …) — for the Truck page ---------- */
  app.get('/api/reports/downtime', L('rpdown', 150), auth(), staff, guard('trucks'), wrap(async (req, res) => {
    const c = await ctx(req), id = String(req.query.truck || ''); if (!okId(id)) return res.status(400).json({ error: 'bad' });
    const tr = (c.DB.trucks || []).find(x => x.id === id); if (!tr) return res.status(404).json({ error: 'none' });
    const days = Math.min(365, Math.max(7, parseInt(req.query.days, 10) || 90)), to = c.today, from = RP.addDays(to, -(days - 1));
    const changes = await TG.statusChanges(req.ws, RP.U(from), id);
    res.set('Cache-Control', 'no-store').json({ window: days, ...RP.downSpans(tr, c.S, from, to, changes, Date.now(), c.tz) });
  }));

  /* ---------- the driver settlement ---------- */
  app.get('/api/reports/settlement', L('rpset', 90), auth(), staff, guard('invoices'), guard('drivers'), wrap(async (req, res) => {
    const c = await ctx(req), p = period(req, c.today), co = coOf(req, c.A); if (!p || co === null) return res.status(400).json({ error: 'bad' });
    const id = String(req.query.driver || ''), name = String(req.query.name || '').trim().slice(0, 80);
    if (id && !okId(id)) return res.status(400).json({ error: 'bad' });
    if (id && !c.DB.drivers.some(x => x.id === id)) return res.status(404).json({ error: 'none' });
    if (!id && !name) return res.status(400).json({ error: 'bad' });
    const data = AN.settlement(c.DB, c.S, { driver: id || name, from: p.from, to: p.to, co }), fm = fmtOf(req);
    if (fm === 'csv') {
      const rows = [['Date', 'Unit', 'Shop', 'Category', 'Invoice no.', 'Invoice total', 'Driver share', 'Paid on']];
      data.rows.forEach(r => rows.push([r.date, r.unit, r.vendor, r.reason, r.num, r.amt, r.share, r.paid]));
      wsAudit(req, 'report.settlement.csv', data.driver.name); return file(res, 'text/csv; charset=utf-8', RPDF.fileName('settlement', data).replace(/\.pdf$/, '.csv'), Buffer.from(AN.toCsv(rows), 'utf8'));
    }
    if (fm === 'pdf') { const buf = RPDF.settlement(data, c.S, { lang: langOf(req), today: c.today }); wsAudit(req, 'report.settlement.pdf', data.driver.name, { bytes: buf.length }); return file(res, 'application/pdf', RPDF.fileName('settlement', data), buf); }
    res.set('Cache-Control', 'no-store').json(data);
  }));

  /* ---------- shop ratings ---------- */
  app.get('/api/reports/shops', L('rpshop', 90), auth(), staff, guard('invoices'), wrap(async (req, res) => {
    const c = await ctx(req), co = coOf(req, c.A); let p = period(req, c.today); if (!p || co === null) return res.status(400).json({ error: 'bad' });
    if (!req.query.from) p = { from: `${+c.today.slice(0, 4) - 1}${c.today.slice(4)}`, to: p.to };   // no period asked for: the last 12 months (a shop needs a few visits to be rated)
    const data = AN.shopStats(c.DB, c.S, { ...p, co });
    if (fmtOf(req) === 'csv') {
      const rows = [['Shop', 'Visits', 'Total', 'Average', 'Units', 'Repeat visits', 'Repeat %', 'Avg days to fix', 'Stars']];
      data.rows.forEach(r => rows.push([r.name, r.n, r.total, r.avg, r.units, r.repeat, r.repeatRate, r.days == null ? '' : r.days, r.stars == null ? '' : r.stars]));
      return file(res, 'text/csv; charset=utf-8', `Shop-ratings-${p.from}_${p.to}.csv`, Buffer.from(AN.toCsv(rows), 'utf8'));
    }
    res.set('Cache-Control', 'no-store').json(data);
  }));

  /* ---------- safety events per driver (the hourly store keeps the counts) ---------- */
  app.get('/api/reports/safety', L('rpsafe', 90), auth(), staff, guard('violations'), wrap(async (req, res) => {
    const c = await ctx(req), co = coOf(req, c.A); if (co === null) return res.status(400).json({ error: 'bad' });
    const weeks = Math.min(26, Math.max(2, parseInt(req.query.weeks, 10) || 8)), hist = await kvGet(req.ws, 'safeHist');
    const data = AN.safetyRank(hist, { today: c.today, weeks, co, A: c.A });
    if (fmtOf(req) === 'csv') {
      const rows = [['Driver', ...data.weeks.map(w => 'Week of ' + w), 'Total', 'Trend', 'Top behaviors']];
      data.rows.forEach(r => rows.push([r.name || '(no driver)', ...r.counts, r.total, r.trend, r.top.map(x => x.l + ' x' + x.n).join('; ')]));
      return file(res, 'text/csv; charset=utf-8', `Safety-ranking-${c.today}.csv`, Buffer.from(AN.toCsv(rows), 'utf8'));
    }
    res.set('Cache-Control', 'no-store').json(data);
  }));

  /* ---------- fuel-card statements ---------- */
  const batches = async ws => { const v = await kvGet(ws, 'fuelBatches'); return Array.isArray(v) ? v : []; };
  const rowOf = r => ({ id: r.id, batch: r.batch, d: r.d, tm: r.tm, tid: r.tid, unit: r.unit, driver: r.driver, card: r.card, merchant: r.merchant, city: r.city, st: r.st, product: r.product, kind: r.kind,
    gal: r.gal == null ? null : +r.gal, ppg: r.ppg == null ? null : +r.ppg, amt: +r.amt, odo: r.odo == null ? null : +r.odo, far: r.far == null ? null : +r.far });
  app.post('/api/fuel/import', L('fuelimp', 20), auth(), staff, guard('invoices'), canWrite('invoices'), express.text({ type: ['text/csv', 'text/plain'], limit: '8mb' }), wrap(async (req, res) => {
    const text = typeof req.body === 'string' ? req.body : ''; if (!text.trim()) return res.status(400).json({ error: 'empty' });
    const c = await ctx(req), rd = F.read(text, c.full, c.tz);
    if (rd.miss.length) return res.status(422).json({ error: 'columns', miss: rd.miss, provider: rd.provider });
    if (!rd.tx.length) return res.status(422).json({ error: 'nothing', bad: rd.bad });
    if (rd.tx.length > 20000) return res.status(413).json({ error: 'big' });
    const mine = new Set((c.A ? c.DB.trucks : c.full.trucks).map(t => t.id)), keep = rd.tx.filter(t => c.A ? t.tid && mine.has(t.tid) : true), skipped = rd.tx.length - keep.length;
    const id = require('crypto').randomBytes(8).toString('hex'); let added = 0;
    for (let i = 0; i < keep.length; i += 200) {
      const part = keep.slice(i, i + 200), vals = [], ph = part.map((t, k) => { const b = k * 18; vals.push(req.ws, t.id, id, t.d, t.tm, t.tid, t.unit, t.driver, t.card, t.merchant, t.city, t.st, t.product, t.kind, t.gal, t.ppg, t.amt, t.odo); return '(' + Array.from({ length: 18 }, (_, j) => '$' + (b + j + 1)).join(',') + ')'; });
      const r = await q(`INSERT INTO fuel_tx(${FUEL_COLS}) VALUES ${ph.join(',')} ON CONFLICT (ws,id) DO NOTHING RETURNING id`, vals); added += r.rows.length;
    }
    const days = keep.map(t => t.d).sort(), rec = { id, at: new Date().toISOString(), name: String(req.query.name || 'statement.csv').replace(/[^\w .()-]+/g, '').slice(0, 80) || 'statement.csv', provider: rd.provider, n: keep.length, added, from: days[0] || '', to: days[days.length - 1] || '', by: CIO.shown(req.u) || '' };
    if (added) await saveKv(req.ws, 'fuelBatches', [rec, ...(await batches(req.ws))].slice(0, 60), req.u.id);   // a statement that was imported before adds nothing and is not listed again
    wsAudit(req, 'fuel.import', rec.name, { n: rec.n, added, skipped, provider: rd.provider });
    res.json({ ok: true, batch: added ? rec : null, added, bad: rd.bad, skipped, dupes: keep.length - added, unmatched: keep.filter(t => !t.tid).length });
  }));
  app.get('/api/fuel', L('fuelget', 90), auth(), staff, guard('invoices'), wrap(async (req, res) => {
    const c = await ctx(req), p = period(req, c.today), co = coOf(req, c.A); if (!p || co === null) return res.status(400).json({ error: 'bad' });
    const ids = new Set(c.DB.trucks.filter(t => !co || t.company === co).map(t => t.id));
    const r = await q('SELECT ' + FUEL_COLS.replace('ws,', '') + ',far FROM fuel_tx WHERE ws=$1 AND d>=$2 AND d<=$3 ORDER BY d,tm', [req.ws, p.from, p.to]);
    const L2 = r.rows.map(rowOf).filter(x => x.tid ? ids.has(x.tid) : !c.A && !co);   // the lines that match no truck are seen by people who may see every company
    const data = F.analyze(L2, c.DB, c.S, p); data.batches = (await batches(req.ws)).slice(0, 20);
    if (fmtOf(req) === 'csv') {
      if (req.query.what === 'flagged') {
        const rows = [['Date', 'Time', 'Unit', 'Driver', 'Merchant', 'City', 'State', 'Product', 'Gallons', 'Price/gal', 'Amount', 'Flags']];
        data.flagged.forEach(x => rows.push([x.d, x.tm, x.unit, x.driver, x.merchant, x.city, x.st, x.product, x.gal == null ? '' : x.gal, x.ppg == null ? '' : x.ppg, x.amt, x.flags.join(' ')]));
        return file(res, 'text/csv; charset=utf-8', `Fuel-flagged-${p.from}_${p.to}.csv`, Buffer.from(AN.toCsv(rows), 'utf8'));
      }
      const rows = [['Unit', 'Company', 'Fill-ups', 'Gallons', 'Fuel $', 'Avg $/gal', 'DEF gal', 'DEF $', 'Miles', 'MPG', 'Fuel $ per mile', 'Flagged']];
      data.rows.forEach(r => rows.push([r.num, AN.compName(c.S, r.company), r.n, r.gal, r.amt, r.ppg == null ? '' : r.ppg, r.def, r.defAmt, r.mi == null ? '' : r.mi, r.mpg == null ? '' : r.mpg, r.perMile == null ? '' : r.perMile, r.flags]));
      return file(res, 'text/csv; charset=utf-8', `Fuel-per-truck-${p.from}_${p.to}.csv`, Buffer.from(AN.toCsv(rows), 'utf8'));
    }
    res.set('Cache-Control', 'no-store').json(data);
  }));
  app.delete('/api/fuel/batch/:id', L('fueldel', 30), auth(), staff, guard('invoices'), canWrite('invoices'), wrap(async (req, res) => {
    const id = req.params.id; if (!/^[0-9a-f]{16}$/.test(id)) return res.status(400).json({ error: 'bad' });
    const L2 = await batches(req.ws), b = L2.find(x => x.id === id); if (!b) return res.status(404).json({ error: 'none' });
    const A = allowedOf(req.u); if (A) return res.status(403).json({ error: 'role' });   // a batch can hold every company's cards: only a person who sees every company removes it
    const r = await q('DELETE FROM fuel_tx WHERE ws=$1 AND batch=$2', [req.ws, id]); await saveKv(req.ws, 'fuelBatches', L2.filter(x => x.id !== id), req.u.id);
    wsAudit(req, 'fuel.delete', b.name, { rows: r.rowCount }); res.json({ ok: true, removed: r.rowCount });
  }));
  // is the card used where the truck was? the purchase's city is put on the map and compared with the truck's GPS points around the time (Samsara history)
  app.post('/api/fuel/check', L('fuelchk', 12), auth(), staff, guard('invoices'), canWrite('invoices'), wrap(async (req, res) => {
    const c = await ctx(req), cfg = F.cfgOf(c.S), gap = d.geoGap == null ? 1100 : d.geoGap, since = new Date(Date.parse(c.today) - 14 * 864e5).toISOString().slice(0, 10);
    const accs = (await TM.h.visible(await TM.h.all(req.ws), req.u)).filter(a => a.p === 'samsara'); if (!accs.length) return res.status(409).json({ error: 'nosam' });
    const mine = new Set(c.DB.trucks.map(t => t.id)), tr = new Map(c.DB.trucks.map(t => [t.id, t]));
    const rows = (await q("SELECT " + FUEL_COLS.replace('ws,', '') + ",far FROM fuel_tx WHERE ws=$1 AND d>=$2 AND far IS NULL AND kind='fuel' AND tid<>'' AND city<>'' ORDER BY d DESC,tm DESC LIMIT 200", [req.ws, since])).rows.map(rowOf).filter(x => mine.has(x.tid) && tr.get(x.tid).tsid).slice(0, 25);
    const geoC = new Map(); let checked = 0, far = 0, nodata = 0, last = 0; const errors = [];
    for (const x of rows) {
      const t = tr.get(x.tid), key = (x.city + ',' + x.st).toLowerCase();
      if (!geoC.has(key)) { const w = last + gap - Date.now(); if (w > 0) await new Promise(r => setTimeout(r, w)); last = Date.now(); let g = null; try { g = await geo(x.city + ', ' + x.st + ', USA'); } catch { } geoC.set(key, g); }
      const g = geoC.get(key); if (!g) { nodata++; continue; }
      const ms = F.localToMs(x.d, x.tm || '12:00', c.tz), a0 = new Date(ms - 4 * 36e5).toISOString(), b0 = new Date(ms + 4 * 36e5).toISOString(); let best = null;
      for (const a of accs.filter(a => !a.co || a.co === t.company)) {
        try {
          const j = await TM.h.sam(a, '/fleet/vehicles/stats/history', { types: 'gps', vehicleIds: String(t.tsid), startTime: a0, endTime: b0 });
          for (const v of (j && j.data) || []) for (const p of v.gps || []) if (isFinite(+p.latitude) && isFinite(+p.longitude)) { const m = F.hav({ lat: +p.latitude, lng: +p.longitude }, g); if (best == null || m < best) best = m; }
          if (best != null) break;
        } catch (e) { errors.push(TM.h.errText(e)); }
      }
      if (best == null) { nodata++; continue; }
      best = Math.round(best * 10) / 10; await q('UPDATE fuel_tx SET far=$3 WHERE ws=$1 AND id=$2', [req.ws, x.id, best]); checked++; if (best > cfg.far) far++;
    }
    wsAudit(req, 'fuel.check', null, { checked, far, nodata }); res.json({ ok: true, checked, far, nodata, left: Math.max(0, rows.length >= 25 ? 1 : 0), errors: errors.slice(0, 3) });
  }));
}

module.exports = { mount };
