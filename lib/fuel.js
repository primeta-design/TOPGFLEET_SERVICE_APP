'use strict';
// Fuel-card statements (EFS, Comdata, WEX and the like) as a CSV: read, match each purchase to a truck, flag the unusual ones, and work out fuel per mile.
// The reading and the numbers are pure functions (no database, no network); routes() at the end wires them to the site.
const crypto = require('crypto');
const A = require('./analytics');

/* ---------- reading the file ---------- */
function parseCsv(text) {
  text = String(text || '').replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/, 1)[0] || '', cnt = c => first.split(c).length - 1, delim = cnt('\t') > cnt(',') && cnt('\t') > cnt(';') ? '\t' : cnt(';') > cnt(',') ? ';' : ',';
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"' && cell === '') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(c => c.trim() !== '')) rows.push(row); row = []; }
    else cell += ch;
  }
  row.push(cell); if (row.some(c => c.trim() !== '')) rows.push(row);
  return rows;
}
const hk = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// the names the card companies use for the same thing (compared without spaces, case and signs)
const NAMES = {
  date: ['transactiondate', 'trandate', 'transdate', 'date', 'posteddate', 'purchasedate', 'invoicedate', 'datetime', 'transactiondatetime'],
  time: ['transactiontime', 'trantime', 'transtime', 'time'],
  unit: ['unit', 'unitnumber', 'unitno', 'unitid', 'vehicleid', 'vehicle', 'vehiclenumber', 'vehicleno', 'truck', 'truckid', 'trucknumber', 'equipment', 'equipmentid', 'unitnum'],
  driver: ['driver', 'drivername', 'drivername1', 'drivernumber', 'employee', 'cardholder', 'cardholdername'],
  card: ['card', 'cardnumber', 'cardno', 'cardnum', 'cardlast4', 'accountnumber'],
  merchant: ['merchantname', 'merchant', 'location', 'locationname', 'sitename', 'station', 'vendor', 'truckstop'],
  city: ['city', 'merchantcity', 'locationcity', 'sitecity'],
  st: ['state', 'st', 'merchantstate', 'locationstate', 'sitestate', 'province'],
  product: ['product', 'item', 'itemdescription', 'productdescription', 'productname', 'fueltype', 'description', 'category', 'itemname', 'producttype'],
  qty: ['quantity', 'qty', 'gallons', 'gal', 'units', 'volume', 'fuelquantity', 'galqty', 'numberofgallons'],
  ppg: ['ppu', 'unitprice', 'priceperunit', 'unitcost', 'pricepergallon', 'ppg', 'fuelprice', 'retailprice', 'priceperunitfuel'],
  amt: ['amount', 'totalamount', 'totalcost', 'grossamount', 'netamount', 'total', 'transactionamount', 'extendedamount', 'extendedprice', 'cost', 'netcost', 'grosscost', 'itemamount', 'amountdue'],
  odo: ['odometer', 'odom', 'odo', 'mileage', 'odometerreading', 'miles'],
};
function detect(head) {
  const keys = head.map(hk), map = {};
  for (const [f, L] of Object.entries(NAMES)) { for (const n of L) { const i = keys.indexOf(n); if (i >= 0 && !Object.values(map).includes(i)) { map[f] = i; break; } } }
  const miss = ['date', 'amt'].filter(f => map[f] == null);
  const provider = keys.includes('merchantname') && keys.includes('vehicleid') ? 'wex' : keys.includes('cardnumber') && keys.some(k => /^unit/.test(k)) && keys.includes('item') ? 'efs' : keys.some(k => k === 'ppu') ? 'comdata' : 'generic';
  return { map, miss, provider };
}
const num = v => {
  let s = String(v == null ? '' : v).trim(); if (!s) return null;
  const paren = /^\(.*\)$/.test(s); if (paren) s = s.slice(1, -1);
  s = s.replace(/[$,\s]/g, '');
  const neg = paren || /^-/.test(s), n = parseFloat(s.replace(/^[-+]/, ''));
  return isFinite(n) ? (neg ? -n : n) : null;
};
function dateTime(dv, tv) {   // → { d: 'YYYY-MM-DD', tm: 'HH:MM' | '' }
  let s = String(dv || '').trim(), t = String(tv || '').trim(), d = '';
  const tryT = x => { const m = /(\d{1,2}):(\d\d)(?::\d\d)?\s*([AaPp][Mm])?/.exec(x || ''); if (!m) return ''; let h = +m[1]; const ap = (m[3] || '').toLowerCase(); if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0; return h > 23 ? '' : String(h).padStart(2, '0') + ':' + m[2]; };
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) d = m[1] + '-' + String(+m[2]).padStart(2, '0') + '-' + String(+m[3]).padStart(2, '0');
  else if ((m = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})/.exec(s))) { let y = +m[3]; if (y < 100) y += 2000; d = y + '-' + String(+m[1]).padStart(2, '0') + '-' + String(+m[2]).padStart(2, '0'); }
  if (!d || +d.slice(5, 7) > 12 || +d.slice(8, 10) > 31 || +d.slice(5, 7) < 1 || +d.slice(8, 10) < 1) return null;
  return { d, tm: tryT(t) || tryT(s.replace(/^\S+\s*/, '')) };
}
const kindOf = p => { const s = String(p || '').toLowerCase(); if (/\bdef\b|exhaust fluid|blue def|dsl exh/.test(s)) return 'def'; if (/reefer|rfr|rdsl|reefr/.test(s)) return 'reefer'; if (/diesel|dsl|ulsd|fuel|unleaded|gasoline|gas\b|regular|premium|biodiesel|b20|cng|lng/.test(s)) return 'fuel'; return 'other'; };
const unitKey = s => hk(s).replace(/^(unit|truck|trk|tr|veh|vehicle)/, '').replace(/^0+(?=\d)/, '');
const nameKey = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
// the site's truck for a card line: by the unit number, else by the driver's name (the truck that driver is on)
function matchTruck(DB, unit, driver) {
  const uk = unitKey(unit);
  if (uk) { const L = (DB.trucks || []).filter(t => unitKey(t.num) === uk || (t.sname && unitKey(t.sname) === uk)); if (L.length === 1) return L[0]; if (L.length > 1) return L.find(t => !t.archived) || L[0]; }
  const dk = nameKey(driver);
  if (dk) { const d = (DB.drivers || []).find(x => nameKey(x.name) === dk && x.truck); if (d) return (DB.trucks || []).find(t => t.id === d.truck) || null; }
  return null;
}
// the file → purchases. { tx, bad (lines that could not be read), provider, miss (what the file lacks), n }
function read(text, DB, tz) {
  const rows = parseCsv(text); if (rows.length < 2) return { tx: [], bad: 0, provider: 'generic', miss: ['date', 'amt'], n: 0 };
  const { map, miss, provider } = detect(rows[0]); if (miss.length) return { tx: [], bad: 0, provider, miss, n: rows.length - 1 };
  const g = (r, f) => map[f] == null ? '' : String(r[map[f]] == null ? '' : r[map[f]]).trim(), tx = []; let bad = 0;
  for (const r of rows.slice(1)) {
    const dt = dateTime(g(r, 'date'), g(r, 'time')), amt = num(g(r, 'amt')); if (!dt || amt == null) { bad++; continue; }
    const product = g(r, 'product').slice(0, 60), kind = kindOf(product), gal = num(g(r, 'qty')), ppg = num(g(r, 'ppg')), odo = num(g(r, 'odo'));
    const t = { d: dt.d, tm: dt.tm, unit: g(r, 'unit').slice(0, 30), driver: g(r, 'driver').slice(0, 60), card: g(r, 'card').replace(/\s+/g, '').slice(-8), merchant: g(r, 'merchant').slice(0, 80), city: g(r, 'city').slice(0, 50), st: g(r, 'st').slice(0, 4).toUpperCase(),
      product, kind, gal: gal != null && kind !== 'other' ? Math.abs(gal) : null, ppg: ppg != null && ppg > 0 && ppg < 30 ? ppg : null, amt: Math.round(amt * 100) / 100, odo: odo != null && odo > 0 ? odo : null };
    if (t.gal && t.ppg == null && t.amt > 0) t.ppg = Math.round(t.amt / t.gal * 10000) / 10000;
    const tr = matchTruck(DB, t.unit, t.driver); t.tid = tr ? tr.id : '';
    t.id = crypto.createHash('sha1').update([t.d, t.tm, t.card, t.unit, t.merchant, t.city, t.st, t.product, t.gal, t.amt].join('|')).digest('hex').slice(0, 24);
    tx.push(t);
  }
  return { tx, bad, provider, miss: [], n: rows.length - 1 };
}

/* ---------- what looks wrong ---------- */
const CFG = { tank: 300, nightFrom: '22:00', nightTo: '04:30', far: 30 };
const cfgOf = S => { const f = (S && S.fuel) || {}; return { tank: +f.tank > 0 ? +f.tank : CFG.tank, nightFrom: /^\d\d:\d\d$/.test(f.nightFrom) ? f.nightFrom : CFG.nightFrom, nightTo: /^\d\d:\d\d$/.test(f.nightTo) ? f.nightTo : CFG.nightTo, far: CFG.far }; };
const inNight = (tm, from, to) => !!tm && (from <= to ? tm >= from && tm <= to : tm >= from || tm <= to);
const median = L => { const s = L.filter(v => isFinite(v)).sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
// L: purchases (rows of fuel_tx) → each gets .flags = [ 'tank' | 'night' | 'price' | 'dup' | 'far' | 'nomatch' ]
function flag(L, DB, S) {
  const cfg = cfgOf(S), tr = new Map((DB.trucks || []).map(t => [t.id, t]));
  const ppgAll = median(L.filter(x => x.kind === 'fuel' && x.ppg).map(x => +x.ppg)), byState = new Map();
  L.filter(x => x.kind === 'fuel' && x.ppg && x.st).forEach(x => { if (!byState.has(x.st)) byState.set(x.st, []); byState.get(x.st).push(+x.ppg); });
  const seen = new Map();
  for (const x of L.slice().sort((a, b) => (a.d + a.tm).localeCompare(b.d + b.tm))) {
    x.flags = [];
    const t = tr.get(x.tid), tank = t && +t.tank > 0 ? +t.tank : cfg.tank;
    if (!x.tid) x.flags.push('nomatch');
    if (x.kind === 'fuel' && x.gal && +x.gal > tank) x.flags.push('tank');
    if (x.kind !== 'other' && inNight(x.tm, cfg.nightFrom, cfg.nightTo)) x.flags.push('night');
    if (x.kind === 'fuel' && x.ppg && +x.amt >= 50) { const sm = byState.get(x.st), base = sm && sm.length >= 5 ? median(sm) : ppgAll; if (base && +x.ppg > base * 1.3) x.flags.push('price'); }
    if (x.kind !== 'other') { const k = [x.card, x.d, x.kind, x.unit].join('|'), p = seen.get(k); if (p && x.card && x.tm && p.tm && Math.abs((+x.tm.slice(0, 2) * 60 + +x.tm.slice(3)) - (+p.tm.slice(0, 2) * 60 + +p.tm.slice(3))) <= 10) x.flags.push('dup'); seen.set(k, x); }
    if (x.far != null && +x.far > cfg.far) x.flags.push('far');
  }
  return L;
}

/* ---------- fuel per truck ---------- */
function analyze(L, DB, S, o) {
  flag(L, DB, S);
  const from = o.from, to = o.to, tr = new Map((DB.trucks || []).map(t => [t.id, t])), by = new Map();
  for (const x of L) {
    if (x.d < from || x.d > to) continue;
    const key = x.tid || 'u~' + (unitKey(x.unit) || nameKey(x.driver) || '?'), e = by.get(key) || { id: x.tid || '', unit: x.unit || x.driver || '?', gal: 0, amt: 0, n: 0, def: 0, defAmt: 0, reefer: 0, reeferAmt: 0, other: 0, flags: 0, odo: [] };
    if (x.kind === 'fuel') { e.gal += +x.gal || 0; e.amt += +x.amt; e.n++; } else if (x.kind === 'def') { e.def += +x.gal || 0; e.defAmt += +x.amt; } else if (x.kind === 'reefer') { e.reefer += +x.gal || 0; e.reeferAmt += +x.amt; } else e.other += +x.amt;
    if (x.odo && x.kind === 'fuel') e.odo.push(+x.odo);
    if ((x.flags || []).some(f => f !== 'nomatch')) e.flags++;
    by.set(key, e);
  }
  const rows = [...by.values()].map(e => {
    const t = tr.get(e.id), sp = t ? A.mhSpan(t, from, to) : null;
    let mi = sp ? sp.mi : null, src = sp ? 'notes' : '';
    if (mi == null && e.odo.length >= 2) { const m = Math.max(...e.odo) - Math.min(...e.odo); if (m > 0) { mi = Math.round(m); src = 'card'; } }
    const gal = Math.round(e.gal * 10) / 10, amt = Math.round(e.amt * 100) / 100;
    return { id: e.id, num: t ? t.num : e.unit, company: t ? t.company || '' : '', matched: !!t, n: e.n, gal, amt, ppg: e.gal > 0 ? Math.round(e.amt / e.gal * 1000) / 1000 : null, def: Math.round(e.def * 10) / 10, defAmt: Math.round(e.defAmt * 100) / 100, reefer: Math.round(e.reefer * 10) / 10, reeferAmt: Math.round(e.reeferAmt * 100) / 100, other: Math.round(e.other * 100) / 100,
      mi, miSrc: src, mpg: mi != null && mi >= 100 && gal >= 20 ? Math.round(mi / gal * 100) / 100 : null, perMile: mi != null && mi >= A.CPM_MIN && amt > 0 ? Math.round(amt / mi * 1000) / 1000 : null, flags: e.flags };
  }).sort((a, b) => b.amt - a.amt);
  const inR = L.filter(x => x.d >= from && x.d <= to), fuel = inR.filter(x => x.kind === 'fuel'), gal = fuel.reduce((s, x) => s + (+x.gal || 0), 0), amt = fuel.reduce((s, x) => s + +x.amt, 0);
  const flagged = inR.filter(x => (x.flags || []).some(f => f !== 'nomatch')).sort((a, b) => (b.d + b.tm).localeCompare(a.d + a.tm)).slice(0, 300);
  return { from, to, rows, n: inR.length, gal: Math.round(gal), amt: Math.round(amt * 100) / 100, ppg: gal > 0 ? Math.round(amt / gal * 1000) / 1000 : null, nFlag: flagged.length, nNomatch: inR.filter(x => !x.tid).length, flagged: flagged.map(pub), cfg: cfgOf(S) };
}
const pub = x => ({ id: x.id, d: x.d, tm: x.tm, unit: x.unit, tid: x.tid, driver: x.driver, card: x.card, merchant: x.merchant, city: x.city, st: x.st, product: x.product, kind: x.kind, gal: x.gal == null ? null : +x.gal, ppg: x.ppg == null ? null : +x.ppg, amt: +x.amt, far: x.far == null ? null : +x.far, flags: x.flags || [] });

/* ---------- distances ---------- */
const hav = (a, b) => { const R = 3958.8, rad = d => d * Math.PI / 180, dl = rad(b.lat - a.lat), dg = rad(b.lng - a.lng), x = Math.sin(dl / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dg / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
// the local time of a purchase as UTC milliseconds (the card statement has no zone: the company's own zone is assumed)
function localToMs(d, tm, tz) {
  const [y, m, dd] = d.split('-').map(Number), [h, mi] = (tm || '12:00').split(':').map(Number), guess = Date.UTC(y, m - 1, dd, h, mi);
  try { const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(guess), p = {}; f.forEach(x => { p[x.type] = +x.value; }); return guess - (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - guess); } catch { return guess; }
}

module.exports = { parseCsv, detect, read, unitKey, matchTruck, flag, analyze, cfgOf, pub, hav, localToMs, kindOf, dateTime, num, CFG, median };
