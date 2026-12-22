'use strict';
// Numbers for the weekly manager report (Telegram, Monday morning) and the owner's monthly report (PDF).
// Pure functions: the data in, numbers out. The rules are the same as the site's (pending invoices do not count, a parking fee belongs to the truck, …).
const FLOW = require('./tgflow');
const DOCCUR = require('./doccur');

const U = s => { const [y, m, d] = String(s).split('-').map(Number); return Date.UTC(y, m - 1, d); };
const ymd = ms => new Date(ms).toISOString().slice(0, 10);
const addDays = (s, n) => ymd(U(s) + n * 864e5);
const byId = (L, id) => (L || []).find(x => x.id === id);
const isNA = v => /^(n\s*\/?\s*a|none|no|-+|—|–)$/i.test(String(v || '').trim());
const r2 = v => Math.round(v * 100) / 100;
const money = n => '$' + (+n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usShort = d => { const m = /^\d{4}-(\d\d)-(\d\d)$/.exec(d || ''); return m ? m[1] + '/' + m[2] : String(d || ''); };
const usDate = d => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(d || ''); return m ? m[2] + '/' + m[3] + '/' + m[1] : String(d || ''); };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = ym => { const m = /^(\d{4})-(\d\d)$/.exec(ym || ''); return m ? MONTHS[+m[2] - 1] + ' ' + m[1] : String(ym || ''); };

/* ---------- periods ---------- */
// the 7 days before `today` (a Monday report looks back at the week that just ended)
const weekRange = today => ({ from: addDays(today, -7), to: addDays(today, -1) });
// the month before the one `today` is in
function prevMonth(today) { const [y, m] = today.split('-').map(Number), d = new Date(Date.UTC(y, m - 2, 1)); const ym = d.toISOString().slice(0, 7); return monthRange(ym); }
function monthRange(ym) { const [y, m] = ym.split('-').map(Number), last = new Date(Date.UTC(y, m, 0)).getUTCDate(); return { ym, from: ym + '-01', to: ym + '-' + String(last).padStart(2, '0') }; }
const monthAdd = (ym, n) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };

/* ---------- invoices ---------- */
const invCo = (x, DB) => { const tk = x.truck && byId(DB.trucks, x.truck), tl = x.trailer && byId(DB.trailers, x.trailer); return (tk && tk.company) || (tl && tl.company) || x.co || ''; };
function invAlloc(x) {   // who pays: the company's share is what the report calls "paid by the company"
  const a = { co: 0, ow: 0, vn: 0, dr: 0, br: 0 }, m = x && x.pend ? 0 : +x.amt || 0;
  if (x.who === 'sp') (x.split || []).forEach(r => { const v = x.sby === 'pct' ? m * (+r.v || 0) / 100 : +r.v || 0; a[r.p] = (a[r.p] || 0) + v; }); else a[x.who || 'co'] += m;
  return a;
}
// an invoice on a truck AND a trailer counts each unit's part (the truck's part is tp, half by default; a parking fee is counted once, on the truck)
function invParts(x, DB) {
  const m = +x.amt || 0, a = (x.truck && byId(DB.trucks, x.truck)) || (x.truckT && !isNA(x.truckT) ? { id: 't~' + String(x.truckT).toLowerCase(), num: x.truckT } : null),
    b = (x.trailer && byId(DB.trailers, x.trailer)) || (x.trailerT && !isNA(x.trailerT) ? { id: 'l~' + String(x.trailerT).toLowerCase(), num: x.trailerT } : null);
  if (a && b) { const tp = x.tp === undefined || x.tp === null || x.tp === '' ? (x.reason === 'parking' ? m : r2(m / 2)) : Math.min(m, Math.max(0, +x.tp || 0)); return [{ k: 't', id: a.id, num: a.num, a: tp }, { k: 'l', id: b.id, num: b.num, a: r2(m - tp) }]; }
  if (a) return [{ k: 't', id: a.id, num: a.num, a: m }]; if (b) return [{ k: 'l', id: b.id, num: b.num, a: m }]; return [];
}
function spend(DB, from, to, co) {
  const L = (DB.inv || []).filter(x => !x.pend && x.date && x.date >= from && x.date <= to && (!co || invCo(x, DB) === co));
  const out = { n: L.length, total: 0, mine: 0, byReason: {}, trucks: new Map() };
  for (const x of L) {
    const m = +x.amt || 0; out.total += m; out.mine += invAlloc(x).co;
    const k = x.reason || 'other'; out.byReason[k] = (out.byReason[k] || 0) + m;
    for (const p of invParts(x, DB)) if (p.k === 't') { const e = out.trucks.get(p.id) || { id: p.id, num: p.num, a: 0, n: 0 }; e.a += p.a; e.n++; out.trucks.set(p.id, e); }
  }
  out.total = r2(out.total); out.mine = r2(out.mine);
  out.reasons = Object.entries(out.byReason).map(([k, v]) => [k, r2(v)]).sort((p, q) => q[1] - p[1]);
  out.top = [...out.trucks.values()].map(e => ({ ...e, a: r2(e.a) })).sort((p, q) => q.a - p.a);
  return out;
}

/* ---------- PM, PTI, issues, documents, downtime ---------- */
function pmStats(DB, S, today, co, planState) {
  const trucks = new Map((DB.trucks || []).filter(t => !t.archived && (!co || t.company === co)).map(t => [t.id, t]));
  let n = 0, over = 0, soon = 0;
  for (const p of DB.plans || []) { const tr = trucks.get(p.truck); if (!tr) continue; n++; const s = planState(p, tr, today, S.pmWarn).st; if (s === 'over') over++; else if (s === 'soon') soon++; }
  return { n, over, soon, ok: n - over - soon, onTime: n - over, pct: n ? Math.round(100 * (n - over) / n) : null };
}
// weekMap: { truckId: { done } } for the week that counts; off: Set of status ids that do not need a PTI
function ptiStats(DB, co, weekMap, off) {
  const L = (DB.trucks || []).filter(t => t.tg && !t.archived && !(off && off.has(t.status)) && (!co || t.company === co)), done = L.filter(t => (weekMap && weekMap[t.id] || {}).done).length;
  return { n: L.length, done, pct: L.length ? Math.round(100 * done / L.length) : null, missing: L.filter(t => !(weekMap && weekMap[t.id] || {}).done).map(t => t.num) };
}
const NO_PTI = { n: 0, done: 0, pct: null, missing: [], weeks: 0 };
// x.pti = { weeks: { weekKey: { truckId: { done } } }, weekOf: date => weekKey, off: Set } (the PTI state), or null when PTI is not used
function ptiLast(DB, co, today, x) {   // the week that has just ended (a PTI week starts on Sunday)
  if (!x || !x.pti || !x.pti.weekOf) return NO_PTI;
  const wk = x.pti.weekOf(addDays(x.pti.weekOf(today), -1)), W = (x.pti.weeks || {})[wk];
  return W ? { ...ptiStats(DB, co, W, x.pti.off), weeks: 1 } : NO_PTI;
}
function ptiMonth(DB, co, from, to, x) {   // the average of the weeks that started in the month, only weeks where something was recorded
  if (!x || !x.pti) return NO_PTI;
  const keys = Object.keys(x.pti.weeks || {}).filter(k => k >= from && k <= to && Object.keys(x.pti.weeks[k] || {}).length).sort(), L = keys.map(k => ptiStats(DB, co, x.pti.weeks[k], x.pti.off)).filter(r => r.n);
  if (!L.length) return NO_PTI;
  return { n: Math.round(L.reduce((a, r) => a + r.n, 0) / L.length), done: Math.round(L.reduce((a, r) => a + r.done, 0) / L.length), pct: Math.round(L.reduce((a, r) => a + r.pct, 0) / L.length), missing: [], weeks: L.length };
}
function issueStats(DB, nowMs, co, issueCompany, from, to) {
  const mine = i => !co || ((issueCompany(i) || {}).id === co), all = (DB.issues || []).filter(mine), open = all.filter(i => i.status !== 'closed');
  const ages = open.filter(i => i.created).map(i => Math.max(0, Math.floor((nowMs - i.created) / 864e5)));
  const f0 = from ? U(from) : null, t0 = to ? U(to) + 864e5 : null;
  return { open: open.length, oldest: ages.length ? Math.max(...ages) : 0, avg: ages.length ? Math.round(ages.reduce((s, v) => s + v, 0) / ages.length) : 0, over7: ages.filter(a => a > 7).length,
    opened: f0 == null ? 0 : all.filter(i => i.created >= f0 && i.created < t0).length, closed: f0 == null ? 0 : all.filter(i => i.closedAt >= f0 && i.closedAt < t0).length,
    fixDays: (() => { const L = all.filter(i => f0 != null && i.closedAt >= f0 && i.closedAt < t0 && i.created).map(i => (i.closedAt - i.created) / 864e5); return L.length ? Math.round(L.reduce((s, v) => s + v, 0) / L.length * 10) / 10 : null; })() };
}
const DOC_T = { reg: 'Registration', ins: 'Insurance', ann: 'Annual inspection', perm: 'Permit', other: 'Document' };
// documents that end within `days` (and those already over): the same sources as the Alerts page
function docsSoon(DB, S, today, co, days) {
  const out = [], live = x => x && !x.archived, left = d => Math.round((U(d) - U(today)) / 864e5), hid = S.hideF || { tr: ['plate', 'cab', 'owner'] }, cabOff = Array.isArray(hid.tr) && hid.tr.includes('cab');
  const add = (unit, label, exp, company) => { if (!exp || (co && company !== co)) return; const d = left(exp); if (isNaN(d) || d > days) return; out.push({ unit: String(unit), label, exp, left: d }); };
  for (const x of DOCCUR.current(DB.docs || [])) { const un = x.kind === 'truck' ? byId(DB.trucks, x.uid) : byId(DB.trailers, x.uid); if (live(un)) add(un.num, x.title || DOC_T[x.type] || 'Document', x.exp, un.company); }
  if (!cabOff) for (const t of DB.trucks || []) if (live(t)) add(t.num, 'cab', t.cab, t.company);
  for (const d of DB.drivers || []) { add(d.name || '?', 'lic', d.lic, d.company); add(d.name || '?', 'med', d.med, d.company); }
  return out.sort((a, b) => a.left - b.left);
}
// days a truck was in a status that "cannot work" (In Shop, Out of Service, … = the statuses with w:false) inside [from, to].
// changes: Map(truckId → [{ at: ms, from, to }]) read from the audit log (every status change that was saved through the site);
// without any entry the current status counts from tr.stAt (the moment it was set), or for the whole period when that is older.
function downtime(DB, S, from, to, co, changes, nowMs) {
  const f = U(from), end = Math.min(U(to) + 864e5, nowMs || Date.now()), stat = id => byId(S.stat, id), rows = [];
  for (const tr of DB.trucks || []) {
    if (tr.archived || (co && tr.company !== co)) continue;
    let ch = ((changes && changes.get(tr.id)) || []).filter(c => c.at >= f).sort((a, b) => a.at - b.at);
    if (!ch.length && +tr.stAt >= f && +tr.stAt < U(to) + 864e5) ch = [{ at: +tr.stAt, from: null, to: tr.status }];   // the change is known only from the truck itself
    let cur = ch.length ? ch[0].from : tr.status, t0 = f, ms = 0;
    const add = (a, b, st) => { const s0 = stat(st); if (s0 && s0.w === false && b > a) ms += b - a; };
    for (const c of ch) { if (c.at >= end) break; add(t0, c.at, cur); t0 = c.at; cur = c.to; }
    add(t0, end, cur);
    if (ms > 0) rows.push({ id: tr.id, num: tr.num, days: Math.round(ms / 864e5 * 10) / 10 });
  }
  rows.sort((a, b) => b.days - a.days);
  return { days: Math.round(rows.reduce((s, r) => s + r.days, 0) * 10) / 10, rows };
}
// the periods ONE truck spent in a status that "cannot work", inside [from, to], read the same way as downtime() above. Newest first; a period that is still going has open = true.
// Dates are written for the company time zone (tz). now = where the truck stands at this moment (null when it can work).
const dayIn = (ms, tz) => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms)); } catch { return ymd(ms); } };
function downSpans(tr, S, from, to, changes, nowMs, tz) {
  // when the window ends today (company time) it runs up to this very moment: in the evening the company's date is behind UTC's, and "end of that day in UTC" would already be in the past (a period still going looked closed)
  const now = nowMs || Date.now(), f = U(from), end = to >= dayIn(now, tz) ? now : Math.min(U(to) + 864e5, now), stat = id => byId(S.stat, id), raw = [];
  let ch = ((changes && changes.get(tr.id)) || []).filter(c => c.at >= f).sort((a, b) => a.at - b.at);
  if (!ch.length && +tr.stAt >= f && +tr.stAt < U(to) + 864e5) ch = [{ at: +tr.stAt, from: null, to: tr.status }];
  let cur = ch.length ? ch[0].from : tr.status, t0 = f;
  const add = (a, b, st) => { const s0 = stat(st); if (!(s0 && s0.w === false && b > a)) return; const p = raw[raw.length - 1]; if (p && p.st === st && p.b === a) p.b = b; else raw.push({ st, n: s0.n, a, b }); };
  for (const c of ch) { if (c.at >= end) break; add(t0, c.at, cur); t0 = c.at; cur = c.to; }
  add(t0, end, cur);
  const cs = stat(tr.status), stuck = !!(cs && cs.w === false), r1 = x => Math.round(x * 10) / 10;
  const spans = raw.map((p, i) => ({ st: p.st, n: p.n, from: dayIn(p.a, tz), to: stuck && i === raw.length - 1 && p.b === end && end === now ? null : dayIn(Math.max(p.a, p.b - 1), tz), days: r1((p.b - p.a) / 864e5), open: stuck && i === raw.length - 1 && p.b === end && end === now })).reverse();
  const since = +tr.stAt > 0 && +tr.stAt <= now ? +tr.stAt : raw.length ? raw[raw.length - 1].a : null;
  return { from, to, days: r1(raw.reduce((t, p) => t + (p.b - p.a), 0) / 864e5), spans, now: stuck ? { st: tr.status, n: cs.n, since: since ? dayIn(since, tz) : null, days: since ? r1((now - since) / 864e5) : null } : null };
}
function statusCounts(DB, S, co) {
  const trucks = (DB.trucks || []).filter(t => !t.archived && (!co || t.company === co)), m = new Map();
  for (const t of trucks) { const s = byId(S.stat, t.status), k = s ? s.id : '?'; const e = m.get(k) || { n: s ? s.n : 'No status', w: s ? s.w !== false : true, c: 0 }; e.c++; m.set(k, e); }
  return { total: trucks.length, rows: [...m.values()].sort((a, b) => b.c - a.c) };
}
/* miles driven in [from, to] from the dated odometer readings (a reading lower than the one before it is a typing slip and is left out) */
function milesIn(tr, from, to) {
  const P = []; (Array.isArray(tr.mh) ? tr.mh : []).map(r => r && r.at ? { t: Date.parse(r.at) / 864e5, mi: parseFloat(r.mi) } : null).filter(r => r && isFinite(r.t) && isFinite(r.mi)).sort((p, q) => p.t - q.t).forEach(r => { if (!P.length || r.mi >= P[P.length - 1].mi) P.push(r); });
  if (P.length < 2) return null;
  const at = t0 => { const n = P.length - 1; if (t0 <= P[0].t) return P[0].mi; if (t0 >= P[n].t) return P[n].mi; let i = 0; while (P[i + 1].t < t0) i++; const p = P[i], q = P[i + 1]; return q.t > p.t ? p.mi + (q.mi - p.mi) * (t0 - p.t) / (q.t - p.t) : q.mi; };
  const ta = Math.max(U(from) / 864e5, P[0].t), tb = Math.min(U(to) / 864e5 + 1, P[P.length - 1].t);
  return tb - ta >= 1 ? Math.round(at(tb) - at(ta)) : null;
}

/* ---------- the weekly report for one company ---------- */
// x: { planState, issueCompany, pti: { weekMap, off }, now }
function weekly(DB, S, today, co, x) {
  const w = weekRange(today), sp = spend(DB, w.from, w.to, co), c = byId(S.comps, co) || {};
  return { co: c.n || '', from: w.from, to: w.to, pm: pmStats(DB, S, today, co, x.planState), pti: ptiLast(DB, co, today, x), issues: issueStats(DB, x.now || Date.now(), co, x.issueCompany), spend: { n: sp.n, total: sp.total, mine: sp.mine }, top: sp.top.slice(0, 3), docs: docsSoon(DB, S, today, co, 30), trucks: (DB.trucks || []).filter(t => !t.archived && (!co || t.company === co)).length };
}
const W = {
  head: ['📊 <b>Weekly report — {0}</b>\n{1}', '📊 <b>Недельный отчёт — {0}</b>\n{1}', '📊 <b>Haftalik hisobot — {0}</b>\n{1}'],
  pm: ['🛠 PM on time: <b>{0}%</b> — {1} of {2} plans{3}', '🛠 PM вовремя: <b>{0}%</b> — {1} из {2} планов{3}', '🛠 PM o‘z vaqtida: <b>{0}%</b> — {2} ta rejadan {1} tasi{3}'],
  pmOver: [', {0} overdue', ', просрочено: {0}', ', {0} tasi kechikkan'], pmNone: ['🛠 PM: no plans yet', '🛠 PM: планов пока нет', '🛠 PM: hozircha reja yo‘q'],
  pti: ['📹 PTI done last week: <b>{0}%</b> — {1} of {2} trucks', '📹 PTI за прошлую неделю: <b>{0}%</b> — {1} из {2} грузовиков', '📹 O‘tgan hafta PTI: <b>{0}%</b> — {2} ta truckdan {1} tasi'],
  issues: ['❗ Open issues: <b>{0}</b>{1}', '❗ Открытые проблемы: <b>{0}</b>{1}', '❗ Ochiq issuelar: <b>{0}</b>{1}'],
  issAge: [' — oldest {0}, {1} older than 7 days', ' — самая старая {0}, старше 7 дней: {1}', ' — eng eskisi {0}, 7 kundan eskilari: {1}'],
  spend: ['💵 Spent last 7 days: <b>{0}</b> ({1})', '💵 Расходы за 7 дней: <b>{0}</b> ({1})', '💵 So‘nggi 7 kun xarajati: <b>{0}</b> ({1})'],
  inv: ['{0} invoices', 'инвойсов: {0}', '{0} ta invoys'],
  docs: ['📄 Documents ending within 30 days: <b>{0}</b>', '📄 Документы, срок которых истекает в течение 30 дней: <b>{0}</b>', '📄 30 kun ichida muddati tugaydigan hujjatlar: <b>{0}</b>'],
  top: ['🚛 Costliest trucks: {0}', '🚛 Самые затратные грузовики: {0}', '🚛 Eng qimmat truck’lar: {0}'],
  none: ['nothing yet', 'пока нет', 'hozircha yo‘q'], expired: ['expired', 'просрочено', 'muddati o‘tgan'],
  dLic: ['driver license', 'права', 'guvohnoma'], dMed: ['medical card', 'медкарта', 'tibbiy ma’lumotnoma'], dCab: ['cab card', 'cab card', 'cab card'],
};
const T = (lang, key, ...a) => { const e = W[key]; let s = e ? e[FLOW.LANGS.indexOf(FLOW.norm(lang))] || e[0] : key; a.forEach((v, i) => { s = s.split('{' + i + '}').join(String(v)); }); return s; };
function weeklyText(lang, d, esc) {
  const L = [T(lang, 'head', esc(d.co || '–'), usShort(d.from) + ' – ' + usShort(d.to))];
  L.push(d.pm.n ? T(lang, 'pm', d.pm.pct, d.pm.onTime, d.pm.n, d.pm.over ? T(lang, 'pmOver', d.pm.over) : '') : T(lang, 'pmNone'));
  if (d.pti.n && d.pti.weeks) L.push(T(lang, 'pti', d.pti.pct, d.pti.done, d.pti.n));
  L.push(T(lang, 'issues', d.issues.open, d.issues.open ? T(lang, 'issAge', FLOW.ageWord(lang, d.issues.oldest), d.issues.over7) : ' ✅'));
  L.push(T(lang, 'spend', money(d.spend.total), T(lang, 'inv', d.spend.n)));
  L.push(T(lang, 'docs', d.docs.length));
  const name = k => k === 'lic' ? T(lang, 'dLic') : k === 'med' ? T(lang, 'dMed') : k === 'cab' ? T(lang, 'dCab') : String(k);
  d.docs.slice(0, 5).forEach(x => L.push('   • <b>' + esc(x.unit) + '</b> ' + esc(name(x.label)) + ' — ' + (x.left < 0 ? T(lang, 'expired') : FLOW.whenWord(lang, x.left))));
  if (d.docs.length > 5) L.push('   …');
  L.push(T(lang, 'top', d.top.length ? d.top.map(t => '<b>' + esc(t.num) + '</b> ' + money(t.a).replace(/\.00$/, '')).join(' · ') : T(lang, 'none')));
  return L.join('\n');
}

/* ---------- the owner's monthly report for one company (the PDF is drawn in lib/monthly.js) ---------- */
function monthly(DB, S, ym, today, co, x) {
  const m = monthRange(ym), sp = spend(DB, m.from, m.to, co), c = byId(S.comps, co) || {}, trucks = (DB.trucks || []).filter(t => !t.archived && (!co || t.company === co));
  const months = []; for (let i = 5; i >= 0; i--) { const k = monthAdd(ym, -i), r = monthRange(k); months.push([k, spend(DB, r.from, r.to, co).total]); }
  const dt = downtime(DB, S, m.from, m.to, co, x.changes, x.now);
  const miles = new Map(); trucks.forEach(t => { const v = milesIn(t, m.from, m.to); if (v != null) miles.set(t.id, v); });
  return { ym, month: monthName(ym), from: m.from, to: m.to, co: c.n || 'All companies', trucks: trucks.length, trailers: (DB.trailers || []).filter(t => !t.archived && (!co || t.company === co)).length, drivers: (DB.drivers || []).filter(d => !co || d.company === co).length,
    status: statusCounts(DB, S, co), spend: sp, months, downtime: dt, miles,
    pm: pmStats(DB, S, today, co, x.planState), pti: ptiMonth(DB, co, m.from, m.to, x), issues: issueStats(DB, x.now || Date.now(), co, x.issueCompany, m.from, m.to), docs: docsSoon(DB, S, today, co, 30) };
}

module.exports = { U, ymd, addDays, monthName, weekRange, prevMonth, monthRange, monthAdd, invCo, invAlloc, invParts, spend, pmStats, ptiStats, ptiLast, ptiMonth, issueStats, docsSoon, downtime, downSpans, dayIn, statusCounts, milesIn, weekly, weeklyText, monthly, money, usDate, usShort, DOC_T };
