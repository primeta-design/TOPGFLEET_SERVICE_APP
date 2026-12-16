'use strict';
// The numbers behind the Reports page: costs (with cost per mile), the monthly budget, the driver settlement, the shop ratings and the safety ranking of drivers.
// Pure functions: the records in, numbers out. The money rules are the site's own (a pending invoice does not count, a parking fee belongs to the truck,
// an invoice on a truck AND a trailer is split by tp) and come from lib/reports.js, so every report adds up the same way.
const RP = require('./reports');
const { U, addDays, invCo, invAlloc, invParts, monthRange, monthAdd } = RP;

const byId = (L, id) => (L || []).find(x => x.id === id);
const r2 = v => Math.round(v * 100) / 100;
const r4 = v => Math.round(v * 10000) / 10000;
const norm = s => String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');
const CPM_MIN = 50;   // fewer miles than this and a cost per mile says nothing
const BUDGET_WARN = 80;   // % of the monthly budget that already deserves a message

/* ---------- miles from the dated odometer notes (the same rules as the Invoices page) ---------- */
const dayN = s => { const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(String(s || '')); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 864e5 : NaN; };
const dayS = n => new Date(n * 864e5).toISOString().slice(0, 10);
function mhPts(tr) {   // dated readings, oldest first; a reading lower than the one before it is a typing slip and is left out
  const out = [];
  (Array.isArray(tr.mh) ? tr.mh : []).map(r => r && r.at ? { t: Date.parse(r.at) / 864e5, mi: parseFloat(r.mi) } : null).filter(r => r && isFinite(r.t) && isFinite(r.mi)).sort((p, q) => p.t - q.t)
    .forEach(r => { if (!out.length || r.mi >= out[out.length - 1].mi) out.push(r); });
  return out;
}
const odoAt = (P, t0) => { const n = P.length - 1; if (t0 <= P[0].t) return P[0].mi; if (t0 >= P[n].t) return P[n].mi; let i = 0; while (P[i + 1].t < t0) i++; const p = P[i], q = P[i + 1]; return q.t > p.t ? p.mi + (q.mi - p.mi) * (t0 - p.t) / (q.t - p.t) : q.mi; };
// the miles driven inside [a,b] (day strings) and the days that were really measured (first to last reading inside it)
function mhSpan(tr, a, b) {
  const P = mhPts(tr); if (P.length < 2) return null;
  const ta = Math.max(a ? dayN(a) : -Infinity, P[0].t), tb = Math.min(b ? dayN(b) + 1 : Infinity, P[P.length - 1].t);
  if (!(tb - ta >= 1)) return null;
  return { mi: Math.round(odoAt(P, tb) - odoAt(P, ta)), d1: dayS(Math.floor(ta)), d2: dayS(Math.floor(tb - 1e-9)) };
}

const pct = (a, b) => b > 0 ? Math.round(100 * (a - b) / b) : null;
const compName = (S, id) => { const c = byId(S.comps, id); return c ? c.n : id ? String(id) : ''; };

/* ---------- costs ---------- */
function costs(DB, S, o) {
  const from = o.from, to = o.to, co = o.co || '';
  const span = Math.round((U(to) - U(from)) / 864e5) + 1, pf = addDays(from, -span), pt = addDays(from, -1);
  const inv = (a, b) => (DB.inv || []).filter(x => !x.pend && x.date && x.date >= a && x.date <= b && (!co || invCo(x, DB) === co));
  const L = inv(from, to), Pv = inv(pf, pt), sum = A => r2(A.reduce((s, x) => s + (+x.amt || 0), 0));
  const total = sum(L), prevTotal = sum(Pv);

  // the truck part of every invoice (a parking fee is counted once, on the truck); hand-typed units that are not on the site are kept apart
  const parts = new Map(), prevParts = new Map(), unlisted = { a: 0, n: 0 };
  for (const x of L) for (const p of invParts(x, DB)) if (p.k === 't') { if (/^t~/.test(p.id)) { unlisted.a += p.a; unlisted.n++; } else { if (!parts.has(p.id)) parts.set(p.id, []); parts.get(p.id).push({ d: x.date, a: p.a }); } }
  for (const x of Pv) for (const p of invParts(x, DB)) if (p.k === 't' && !/^t~/.test(p.id)) prevParts.set(p.id, (prevParts.get(p.id) || 0) + p.a);
  const byTruck = [];
  for (const tr of (DB.trucks || [])) {
    if (co && tr.company !== co) continue;
    const list = parts.get(tr.id) || [], sp = mhSpan(tr, from, to); if (!list.length && !sp) continue;
    const cost = r2(list.reduce((s, r) => s + r.a, 0)), inSpan = sp ? list.filter(r => r.d >= sp.d1 && r.d <= sp.d2).reduce((s, r) => s + r.a, 0) : 0, prev = r2(prevParts.get(tr.id) || 0);
    byTruck.push({ id: tr.id, num: tr.num, company: tr.company || '', archived: !!tr.archived, cost, n: list.length, mi: sp ? sp.mi : null, d1: sp ? sp.d1 : null, d2: sp ? sp.d2 : null, spanCost: sp ? r2(inSpan) : null,
      cpm: sp && sp.mi >= CPM_MIN ? r4(inSpan / sp.mi) : null, prev, change: pct(cost, prev) });
  }
  byTruck.sort((p, q) => q.cost - p.cost || String(p.num).localeCompare(String(q.num), 'en', { numeric: true }));
  const M = byTruck.filter(r => r.mi != null), mcost = r2(M.reduce((s, r) => s + r.spanCost, 0)), mi = M.reduce((s, r) => s + r.mi, 0);

  // by company: everything the company's invoices say; the cost per mile only from its trucks with measured miles
  const cos = new Map(), prevCo = new Map();
  for (const x of L) { const c = invCo(x, DB); const e = cos.get(c) || { id: c, cost: 0, n: 0 }; e.cost += +x.amt || 0; e.n++; cos.set(c, e); }
  for (const x of Pv) { const c = invCo(x, DB); prevCo.set(c, (prevCo.get(c) || 0) + (+x.amt || 0)); }
  const byCompany = [...cos.values()].map(e => {
    const T = byTruck.filter(r => r.company === e.id), Tm = T.filter(r => r.mi != null), c = Tm.reduce((s, r) => s + r.spanCost, 0), m = Tm.reduce((s, r) => s + r.mi, 0), prev = r2(prevCo.get(e.id) || 0);
    return { id: e.id, name: compName(S, e.id), cost: r2(e.cost), n: e.n, trucks: T.length, mi: Tm.length ? m : null, cpm: m >= CPM_MIN ? r4(c / m) : null, prev, change: pct(e.cost, prev) };
  }).sort((p, q) => q.cost - p.cost);

  // by category
  const cat = new Map(), prevCat = new Map();
  for (const x of L) { const k = x.reason || 'other'; const e = cat.get(k) || { k, amt: 0, n: 0 }; e.amt += +x.amt || 0; e.n++; cat.set(k, e); }
  for (const x of Pv) { const k = x.reason || 'other'; prevCat.set(k, (prevCat.get(k) || 0) + (+x.amt || 0)); }
  const byCategory = [...cat.values()].map(e => ({ k: e.k, amt: r2(e.amt), n: e.n, share: total > 0 ? Math.round(1000 * e.amt / total) / 10 : 0, prev: r2(prevCat.get(e.k) || 0), change: pct(e.amt, prevCat.get(e.k) || 0) })).sort((p, q) => q.amt - p.amt);

  // the last 6 months, ending with the month of "to": the total and each company's part
  const ym = to.slice(0, 7), months = [];
  for (let i = 5; i >= 0; i--) {
    const m = monthRange(monthAdd(ym, -i)), A = inv(m.from, m.to), byCo = {};
    A.forEach(x => { const c = invCo(x, DB); byCo[c] = r2((byCo[c] || 0) + (+x.amt || 0)); });
    months.push({ ym: m.ym, total: sum(A), n: A.length, byCo });
  }
  months.forEach((m, i) => { m.change = i ? pct(m.total, months[i - 1].total) : null; });

  // the invoices that belong to an issue (inv.issue): each invoice is one amount on one issue, so nothing is counted twice
  const iss = new Map((DB.issues || []).map(i => [i.id, i])), per = new Map(); let linked = 0, nLinked = 0;
  for (const x of L) { const i = x.issue && iss.get(x.issue); if (!i) continue; linked += +x.amt || 0; nLinked++; const e = per.get(i.id) || { id: i.id, title: i.title || '', desc: String(i.desc || '').slice(0, 80), status: i.status || '', amt: 0, n: 0 }; e.amt += +x.amt || 0; e.n++; per.set(i.id, e); }
  const issues = { linked: r2(linked), nLinked, unlinked: r2(total - linked), top: [...per.values()].map(e => ({ ...e, amt: r2(e.amt) })).sort((p, q) => q.amt - p.amt).slice(0, 8) };

  return { from, to, co, days: span, total, n: L.length, mine: r2(L.reduce((s, x) => s + invAlloc(x).co, 0)), prev: { from: pf, to: pt, total: prevTotal }, change: pct(total, prevTotal),
    mi: M.length ? mi : null, nTrucks: M.length, cpm: mi >= CPM_MIN ? r4(mcost / mi) : null, noMiles: byTruck.length - M.length, unlisted: { a: r2(unlisted.a), n: unlisted.n },
    byTruck, byCompany, byCategory, months, issues };
}

/* ---------- the monthly budget (kv budget: { all: dollars, <companyId>: dollars }) ---------- */
function budgets(DB, S, today, co) {
  const B = S && S.budget && typeof S.budget === 'object' ? S.budget : {}, m = monthRange(today.slice(0, 7)), day = +today.slice(8, 10), dim = +m.to.slice(8, 10), out = [];
  for (const [k, v] of Object.entries(B)) {
    const limit = +v; if (!(limit > 0)) continue;
    const c = k === 'all' ? '' : k;
    if (co && c && c !== co) continue;   // looking at one company: the whole-fleet budget and that company's own
    const spent = RP.spend(DB, m.from, today, c).total, p = Math.round(100 * spent / limit), proj = day > 0 ? r2(spent / day * dim) : spent;
    out.push({ key: k, co: c, name: c ? compName(S, c) : '', limit: r2(limit), spent, pct: p, proj, ym: m.ym, level: spent >= limit ? 'over' : p >= BUDGET_WARN ? 'warn' : day >= 7 && proj >= limit ? 'pace' : 'ok' });
  }
  return out.sort((p, q) => (p.co ? 1 : 0) - (q.co ? 1 : 0) || String(p.name).localeCompare(q.name));
}

/* ---------- the driver settlement (what the driver owes the company for the invoices that were put on the driver) ---------- */
function settlement(DB, S, o) {
  const dr = byId(DB.drivers, o.driver), name = dr ? dr.name : String(o.driver || '').trim(), key = norm(name), co = o.co || '';
  const rows = []; let others = 0;
  for (const x of DB.inv || []) {
    if (x.pend || !x.date || x.date < o.from || x.date > o.to || norm(x.drv) !== key || (co && invCo(x, DB) !== co)) continue;
    const share = r2(invAlloc(x).dr || 0); if (!(share > 0)) { others++; continue; }
    const tk = x.truck && byId(DB.trucks, x.truck), tl = x.trailer && byId(DB.trailers, x.trailer);
    rows.push({ id: x.id, date: x.date, unit: [tk ? tk.num : x.truckT, tl ? tl.num : x.trailerT].filter(Boolean).join(' / '), vendor: x.vendor || '', reason: x.reason || 'other', num: x.num || '', amt: r2(+x.amt || 0), share, paid: x.dpd || '' });
  }
  rows.sort((p, q) => p.date.localeCompare(q.date) || String(p.id).localeCompare(String(q.id)));
  const share = r2(rows.reduce((s, r) => s + r.share, 0)), paid = r2(rows.filter(r => r.paid).reduce((s, r) => s + r.share, 0));
  return { driver: { id: dr ? dr.id : '', name, truck: dr && dr.truck ? ((byId(DB.trucks, dr.truck) || {}).num || '') : '' }, from: o.from, to: o.to, co, rows, n: rows.length, share, paid, unpaid: r2(share - paid), nPaid: rows.filter(r => r.paid).length, others };
}

/* ---------- shop ratings: price, return visits and days to fix, from the invoices and the issues behind them ---------- */
const median = A => { const s = A.filter(v => isFinite(v)).sort((p, q) => p - q); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
function shopStats(DB, S, o) {
  const co = o.co || '', iss = new Map((DB.issues || []).map(i => [i.id, i])), G = new Map();
  for (const x of DB.inv || []) {
    if (x.pend || !x.date || x.date < o.from || x.date > o.to || (co && invCo(x, DB) !== co)) continue;
    const k = norm(x.vendor); if (!k || x.reason === 'parking' || x.reason === 'lumper') continue;
    if (!G.has(k)) G.set(k, { name: String(x.vendor).trim(), L: [] }); G.get(k).L.push(x);
  }
  const vend = new Map((DB.vend || []).map(v => [norm(v.name), v]));
  const rows = [...G.entries()].map(([k, g]) => {
    const L = g.L.slice().sort((p, q) => p.date.localeCompare(q.date)), total = r2(L.reduce((s, x) => s + (+x.amt || 0), 0)), units = new Set(), last = new Map(); let repeat = 0;
    for (const x of L) {
      const u = x.truck || x.trailer || norm(x.truckT || x.trailerT); if (!u) continue; units.add(u);
      const p = last.get(u); if (p && (U(x.date) - U(p)) / 864e5 <= 30) repeat++; last.set(u, x.date);   // the same unit back within 30 days
    }
    const seen = new Set(), days = [];
    for (const x of L) { const i = x.issue && iss.get(x.issue); if (!i || seen.has(i.id)) continue; seen.add(i.id); if (i.closedAt && i.created && i.closedAt >= i.created) days.push((i.closedAt - i.created) / 864e5); }
    const v = vend.get(k);
    return { name: g.name, vendorId: v ? v.id : '', n: L.length, total, avg: r2(total / L.length), units: units.size, repeat, repeatRate: Math.round(1000 * repeat / L.length) / 10, nIssues: seen.size, days: days.length ? Math.round(10 * days.reduce((s, d) => s + d, 0) / days.length) / 10 : null, nDays: days.length, last: L[L.length - 1].date, stars: null, score: null };
  });
  const mAvg = median(rows.filter(r => r.n >= 3).map(r => r.avg)), mDays = median(rows.map(r => r.days).filter(d => d != null));
  rows.forEach(r => {   // 1-5 stars from three parts: price against the typical shop, days to fix against the typical shop, how often the same unit comes back; needs 3 visits
    if (r.n < 3) return;
    const parts = [clamp(100 - 200 * r.repeat / r.n, 0, 100)];
    if (mAvg) parts.push(clamp(75 - 50 * (r.avg / mAvg - 1), 0, 100));
    if (r.days != null && mDays) parts.push(clamp(75 - 50 * (r.days / mDays - 1), 0, 100));
    r.score = Math.round(parts.reduce((s, v) => s + v, 0) / parts.length); r.stars = Math.round(r.score / 2) / 10;
  });
  rows.sort((p, q) => (q.stars != null) - (p.stars != null) || (q.stars || 0) - (p.stars || 0) || q.n - p.n || p.name.localeCompare(q.name));
  return { from: o.from, to: o.to, co, rows, mAvg: mAvg == null ? null : r2(mAvg), mDays: mDays == null ? null : Math.round(10 * mDays) / 10 };
}

/* ---------- safety events: the store that is filled every hour keeps a count per day, driver and company ---------- */
const dayIn = (ms, tz) => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms); } catch { return new Date(ms).toISOString().slice(0, 10); } };
// events: [{ time, driver, ec, labels[] }] for the window [from, to] (ms). The days that are complete inside the window are rewritten; older days stay as they were.
function safeMerge(hist, events, from, to, tz) {
  const h = hist && hist.days && typeof hist.days === 'object' ? hist : { v: 1, days: {} }, first = addDays(dayIn(from, tz), 1), last = dayIn(to, tz);
  const mine = new Map();
  for (const e of events || []) {
    const t = Date.parse(e.time); if (!isFinite(t)) continue; const d = dayIn(t, tz); if (d < first || d > last) continue;
    const k = d + '|' + (e.driver || '') + '|' + (e.ec || ''), r = mine.get(k) || { d, driver: e.driver || '', ec: e.ec || '', n: 0, lab: {} };
    r.n++; (e.labels || []).slice(0, 4).forEach(l => { if (l) r.lab[l] = (r.lab[l] || 0) + 1; }); mine.set(k, r);
  }
  for (let d = first; d <= last; d = addDays(d, 1)) h.days[d] = [];
  for (const r of mine.values()) h.days[r.d].push([r.driver, r.ec, r.n, r.lab]);
  const cut = addDays(last, -140); Object.keys(h.days).forEach(d => { if (d < cut) delete h.days[d]; });
  h.at = new Date(to).toISOString(); return h;
}
const sunday = d => addDays(d, -new Date(U(d)).getUTCDay());   // the site's week starts on Sunday
function safetyRank(hist, o) {
  const today = o.today, nW = Math.min(26, Math.max(2, o.weeks || 8)), co = o.co || '', A = o.A || null, cur = sunday(today);
  const weeks = []; for (let i = nW - 1; i >= 0; i--) weeks.push(addDays(cur, -7 * i));
  const idx = new Map(weeks.map((w, i) => [w, i])), D = new Map();
  for (const [day, L] of Object.entries((hist && hist.days) || {})) {
    const wi = idx.get(sunday(day)); if (wi == null || day > today) continue;
    for (const [driver, ec, n, lab] of L) {
      if ((co && ec !== co) || (A && !(ec && A.has(ec)))) continue;
      const e = D.get(driver) || { name: driver, cos: new Set(), counts: new Array(nW).fill(0), lab: {} }; e.counts[wi] += n; if (ec) e.cos.add(ec);
      Object.entries(lab || {}).forEach(([l, c]) => { e.lab[l] = (e.lab[l] || 0) + c; }); D.set(driver, e);
    }
  }
  const rows = [...D.values()].map(e => {
    const c = e.counts, total = c.reduce((s, v) => s + v, 0), last = nW >= 2 ? c[nW - 2] : 0, now = c[nW - 1];
    const a = nW >= 3 ? (c[nW - 2] + c[nW - 3]) / 2 : last, b = nW >= 5 ? (c[nW - 4] + c[nW - 5]) / 2 : null;   // the two weeks before this one against the two before them
    const trend = b == null ? 'flat' : a - b >= 1 && a > b * 1.3 ? 'up' : b - a >= 1 && a < b * 0.7 ? 'down' : 'flat';
    return { name: e.name, cos: [...e.cos], counts: c, total, now, last, trend, top: Object.entries(e.lab).sort((p, q) => q[1] - p[1]).slice(0, 3).map(([l, n]) => ({ l, n })) };
  }).sort((p, q) => q.last - p.last || q.total - p.total || p.name.localeCompare(q.name));
  const coach = rows.filter(r => r.name && (r.last >= 3 || (r.trend === 'up' && r.last >= 2) || r.counts.slice(-4).reduce((s, v) => s + v, 0) >= 8));
  return { today, weeks, rows, coach: coach.map(r => r.name), total: rows.reduce((s, r) => s + r.total, 0), at: (hist && hist.at) || null };
}

/* ---------- CSV ---------- */
// a text that starts like a formula (= + - @) gets a leading quote so a spreadsheet shows it as text; a plain number stays a number
const csvCell = v => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const toCsv = rows => '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

module.exports = { costs, budgets, settlement, shopStats, safeMerge, safetyRank, toCsv, mhSpan, mhPts, CPM_MIN, BUDGET_WARN, norm, sunday, dayIn, compName };
