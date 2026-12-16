'use strict';
// C3 + C6: the Monday report for each company's managers group, and the owner's monthly PDF (numbers, texts, scheduling, access).
const RP = require('../lib/reports'), PDF = require('../lib/pdf'), MO = require('../lib/monthly');
const SENT = []; const realFetch = global.fetch;
global.fetch = async (u, o) => {
  const url = String(u);
  if (url.startsWith('https://api.telegram.org/bot')) {
    const m = url.split('/').pop(); let b = {}; if (o && typeof o.body === 'string') b = JSON.parse(o.body); else if (o && o.body && typeof o.body.get === 'function') { b = { chat_id: o.body.get('chat_id'), caption: o.body.get('caption') }; const f = o.body.get('document'); if (f) { b.file = f.name; b.type = f.type; b.size = f.size; b.buf = Buffer.from(await f.arrayBuffer()); } }
    SENT.push({ m, b });
    return { json: async () => (m === 'getMe' ? { ok: true, result: { username: 'testbot', id: 7 } } : { ok: true, result: { message_id: SENT.length } }) };
  }
  return realFetch(u, o);
};
(async () => {
  const H = await require('./_h').boot(54348, { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_WEBHOOK_SECRET: 'hooksecret-hooksecret-1234567890' }), { ok, sleep } = H;
  const TG = require('../lib/telegram'), FLOW = require('../lib/tgflow');
  const D = 864e5;

  /* ---------------- pure: periods ---------------- */
  ok(JSON.stringify(RP.weekRange('2026-12-14')) === '{"from":"2026-12-07","to":"2026-12-13"}', 'a Monday report looks at the 7 days before it');
  ok(RP.prevMonth('2026-12-16').ym === '2026-11' && RP.prevMonth('2027-01-01').ym === '2026-12' && RP.monthRange('2026-02').to === '2026-02-28' && RP.monthRange('2028-02').to === '2028-02-29' && RP.monthAdd('2026-01', -1) === '2025-12' && RP.monthAdd('2026-11', 3) === '2027-02', 'months: previous, last day, add');
  ok(RP.monthName('2026-11') === 'November 2026' && RP.usDate('2026-12-03') === '12/03/2026' && RP.money(1234.5) === '$1,234.50', 'month name, date and money formats');

  /* ---------------- pure: numbers (one small fleet) ---------------- */
  const S0 = { comps: [{ id: 'c1', n: 'Alpha Freight' }, { id: 'c2', n: 'Beta Haul' }], stat: [{ id: 's1', n: 'Active', w: true }, { id: 's2', n: 'In Shop', w: false }, { id: 's3', n: 'Out of Service', w: false }], pmWarn: { mi: 5000, days: 30 } };
  const MS = s => Date.parse(s + 'T00:00:00Z');
  const DB0 = {
    trucks: [{ id: 't1', num: '4381', company: 'c1', status: 's1', tg: '-100', miles: 120000, mh: [{ at: '2026-11-01', mi: 100000 }, { at: '2026-12-01', mi: 112000 }, { at: '2026-12-10', mi: 118000 }] },
      { id: 't2', num: '4382', company: 'c1', status: 's2', stAt: MS('2026-11-20'), tg: '-101' }, { id: 't3', num: '4383', company: 'c2', status: 's1', tg: '-102' }, { id: 't4', num: '4384', company: 'c1', status: 's1', archived: true, tg: '-103' }, { id: 't5', num: '4385', company: 'c1', status: 's3', stAt: MS('2026-10-01'), tg: '-104' }],
    trailers: [{ id: 'l1', num: '9001', company: 'c1' }],
    drivers: [{ id: 'd1', name: 'Ali Valiyev', company: 'c1', lic: '2026-12-20' }],
    plans: [{ id: 'p1', truck: 't1', name: 'Oil', lastDate: '2026-06-01', everyDays: 90 }, { id: 'p2', truck: 't2', name: 'Oil', lastDate: '2026-12-01', everyDays: 90 }, { id: 'p3', truck: 't3', name: 'Oil', lastDate: '2026-12-01', everyDays: 90 }, { id: 'p4', truck: 't4', name: 'Oil', lastDate: '2026-01-01', everyDays: 90 }],
    docs: [{ id: 'x1', kind: 'truck', uid: 't1', type: 'ins', exp: '2026-12-25' }, { id: 'x2', kind: 'trailer', uid: 'l1', type: 'reg', exp: '2026-12-01' }, { id: 'x3', kind: 'truck', uid: 't3', type: 'ins', exp: '2026-12-22' }, { id: 'x4', kind: 'truck', uid: 't1', type: 'ann', exp: '2027-06-01' }],
    inv: [
      { id: 'i1', date: '2026-11-10', amt: 1000, truck: 't1', reason: 'tires', who: 'co' },
      { id: 'i2', date: '2026-11-11', amt: 600, truck: 't1', trailer: 'l1', reason: 'parts', who: 'dr' },
      { id: 'i3', date: '2026-11-12', amt: 100, truck: 't1', trailer: 'l1', reason: 'parking', who: 'co' },
      { id: 'i4', date: '2026-11-13', amt: 5000, truck: 't1', reason: 'truck', who: 'co', pend: true },
      { id: 'i5', date: '2026-11-14', amt: 250, truck: 't3', reason: 'fuel', who: 'co' },
      { id: 'i6', date: '2026-11-15', amt: 400, truck: 't2', reason: 'truck', who: 'sp', sby: 'pct', split: [{ p: 'co', v: 50 }, { p: 'dr', v: 50 }] },
      { id: 'i7', date: '2026-11-16', amt: 80, co: 'c1', reason: 'other', who: 'co' },   // not on a unit: the company is the one written on it
      { id: 'i8', date: '2026-10-05', amt: 700, truck: 't1', reason: 'tires', who: 'co' },
      { id: 'i9', date: '2026-12-09', amt: 300, truck: 't1', reason: 'parts', who: 'co' }, { id: 'i10', date: '2026-12-10', amt: 120, truck: 't2', reason: 'parts', who: 'ow' }, { id: 'i11', date: '2026-12-11', amt: 9999, truck: 't1', reason: 'parts', who: 'co', pend: true }, { id: 'i12', date: '2026-12-14', amt: 55, truck: 't1', reason: 'fuel', who: 'co' }],
    issues: [{ id: 'is1', created: MS('2026-12-01'), status: 'open', title: '4381' }, { id: 'is2', created: MS('2026-12-12'), status: 'open', title: '4382' }, { id: 'is3', created: MS('2026-11-03'), closedAt: MS('2026-11-07'), status: 'closed', title: '4381' }, { id: 'is4', created: MS('2026-11-20'), status: 'open', title: '4383' }],
  };
  const unitOf = (L, raw) => { const m = /\d{3,}/.exec(raw || ''); return m && L.find(u => u.num === m[0]); };
  const issueCompany = i => { const u = unitOf(DB0.trucks, i.title) || unitOf(DB0.trailers, i.title); return u ? S0.comps.find(c => c.id === u.company) : null; };
  const X0 = { planState: TG.planState, issueCompany, now: MS('2026-12-14') + 8 * 3600e3, pti: { weeks: { '2026-12-06': { t1: { done: true }, t2: { done: true }, t3: { done: true } }, '2026-11-01': { t1: { done: true } }, '2026-11-08': { t1: { done: true }, t2: { done: true } }, '2026-11-15': {}, '2026-11-22': { t1: { done: true }, t2: { done: true } } }, weekOf: date => { const u = Date.parse(date + 'T00:00:00Z'); return new Date(u - new Date(u).getUTCDay() * D).toISOString().slice(0, 10); }, off: new Set(['s3']) } };

  let sp = RP.spend(DB0, '2026-11-01', '2026-11-30', 'c1');
  ok(sp.total === 2180 && sp.n === 5, 'Alpha, November: a waiting invoice does not count; an invoice with only a company counts for that company (total 2,180)');
  ok(sp.mine === 1000 + 0 + 100 + 200 + 80, 'what the company itself pays: the driver’s share and the split are taken out (1,380)');
  ok(sp.top[0].num === '4381' && sp.top[0].a === 1000 + 300 + 100 && sp.top[1].num === '4382' && sp.top[1].a === 400, 'trucks by cost: a truck+trailer invoice gives the truck its half (default), a parking fee all to the truck');
  ok(sp.reasons[0][0] === 'tires' && sp.reasons.find(r => r[0] === 'parking')[1] === 100, 'costs by category');
  sp = RP.spend(DB0, '2026-11-01', '2026-11-30', 'c2'); ok(sp.total === 250 && sp.top.length === 1, 'Beta: only its own invoice (250)');
  sp = RP.spend(DB0, '2026-11-01', '2026-11-30', ''); ok(sp.total === 2430, 'all companies together (2,430)');
  const wk = RP.weekly(DB0, S0, '2026-12-14', 'c1', X0);
  ok(wk.spend.total === 420 && wk.spend.n === 2 && wk.spend.mine === 300 && wk.top.length === 2 && wk.top[0].num === '4381', 'the weekly numbers: 7 days Mon–Sun, a waiting invoice and today’s are left out (420)');
  ok(wk.pm.n === 2 && wk.pm.over === 1 && wk.pm.pct === 50 && wk.trucks === 3, 'PM on time: 1 of 2 plans (the archived truck’s plan is not counted)');
  ok(wk.pti.n === 2 && wk.pti.done === 2 && wk.pti.pct === 100 && wk.pti.weeks === 1, 'PTI last week (the week that started Sunday 12/06): 2 of 2 (the out-of-service truck is not asked for PTI)');
  ok(wk.issues.open === 2 && wk.issues.oldest === 13 && wk.issues.over7 === 1, 'open issues: 2 (oldest 13 days, one is older than a week); the other company’s issue is not counted');
  ok(wk.docs.length === 3 && wk.docs[0].unit === '9001' && wk.docs[0].left < 0 && wk.docs.some(d => d.unit === 'Ali Valiyev' && d.label === 'lic') && !wk.docs.some(d => d.unit === '4383'), 'documents ending within 30 days: expired first; the driver’s license; not another company’s');
  const noPti = RP.weekly(DB0, S0, '2026-12-14', 'c1', { ...X0, pti: null }); ok(noPti.pti.n === 0 && !/PTI/.test(RP.weeklyText('en', noPti, s => s)), 'PTI not used: no PTI line');
  const mo = RP.monthly(DB0, S0, '2026-11', '2026-12-01', 'c1', { ...X0, changes: new Map([['t2', [{ at: MS('2026-11-20'), from: 's1', to: 's2' }]]]) });
  ok(mo.spend.total === 2180 && mo.months.length === 6 && mo.months[5][0] === '2026-11' && mo.months[4][0] === '2026-10' && mo.months[4][1] === 700 && mo.months[0][1] === 0, 'monthly: the cost, and the last 6 months');
  ok(mo.pti.pct === 83 && mo.pti.weeks === 3 && mo.pti.n === 2, 'PTI in the month = the average of the weeks that started in it that have data (the empty week is left out)');
  ok(mo.issues.opened === 1, 'issues opened in November: 1 (the other company’s issue is not counted)');
  ok(mo.issues.closed === 1 && mo.issues.fixDays === 4, 'issues closed in November: 1, fixed in 4 days on average');
  ok(mo.downtime.rows.some(r => r.num === '4382' && r.days === 11) && mo.downtime.rows.some(r => r.num === '4385' && r.days === 30), 'downtime: 4382 in shop from 11/20 to the end of the month = 11 days; 4385 out of service all month = 30 days');
  ok(mo.downtime.days === 41 && mo.status.total === 3 && mo.status.rows.length === 3, 'downtime total 41 days; 3 trucks counted by status');
  ok(mo.miles.get('t1') === 12000 && !mo.miles.has('t2'), 'miles in the month from the odometer notes (4381: 12,000); none for a truck without notes');
  { const ch = new Map([['t2', [{ at: MS('2026-11-05'), from: 's1', to: 's2' }, { at: MS('2026-11-09'), from: 's2', to: 's1' }, { at: MS('2026-11-25'), from: 's1', to: 's3' }]]]), r = RP.downtime(DB0, S0, '2026-11-01', '2026-11-30', 'c1', ch, MS('2026-12-14')).rows.find(z => z.num === '4382'); ok(r && r.days === 4 + 6, 'downtime from the history: in shop 11/05–11/09 (4 days) + out of service 11/25–11/30 (6 days)'); }
  { const r = RP.downtime(DB0, S0, '2026-11-01', '2026-11-30', 'c1', new Map(), MS('2026-11-12')).rows.find(z => z.num === '4382'); ok(r && r.days === 0 || !r, 'downtime never counts days that have not come yet'); }

  /* ---------------- pure: the texts ---------------- */
  const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const wkx = { ...wk, co: 'A&B <Freight>' };
  const en = RP.weeklyText('en', wkx, esc), ru = RP.weeklyText('ru', wkx, esc), uz = RP.weeklyText('uz', wkx, esc);
  ok(/Weekly report — A&amp;B &lt;Freight&gt;/.test(en) && /12\/07 – 12\/13/.test(en) && /PM on time: <b>50%<\/b> — 1 of 2 plans, 1 overdue/.test(en) && /Open issues: <b>2<\/b> — oldest 13 days/.test(en) && /Spent last 7 days: <b>\$420\.00<\/b> \(2 invoices\)/.test(en) && /Costliest trucks: <b>4381<\/b> \$300 · <b>4382<\/b> \$120/.test(en), 'English text: the title (escaped), period, PM, issues, spend, costliest trucks');
  ok(/PTI done last week: <b>100%<\/b> — 2 of 2 trucks/.test(en) && /Documents ending within 30 days: <b>3<\/b>/.test(en) && /<b>9001<\/b> Registration — expired/.test(en), 'English: PTI, documents and the expired one');
  ok(/Недельный отчёт/.test(ru) && /PM вовремя: <b>50%<\/b>/.test(ru) && /Расходы за 7 дней/.test(ru), 'Russian text');
  ok(/Haftalik hisobot/.test(uz) && /PM o‘z vaqtida: <b>50%<\/b>/.test(uz) && /So‘nggi 7 kun xarajati/.test(uz), 'Uzbek text');
  ok(!/\{\d\}/.test(en + ru + uz), 'no unfilled {0} left in any language');
  const none = RP.weeklyText('en', RP.weekly({ trucks: [], trailers: [], drivers: [], plans: [], docs: [], inv: [], issues: [] }, S0, '2026-12-14', 'c1', X0), esc); ok(/Open issues: <b>0<\/b> ✅/.test(none) && /PM: no plans yet/.test(none) && /Costliest trucks: nothing yet/.test(none), 'an empty company still gets a sensible report');

  /* ---------------- pure: the PDF ---------------- */
  { const buf = MO.build(mo, { lang: 'en', today: '2026-12-01' }), t = buf.toString('latin1');
    ok(t.startsWith('%PDF-1.4') && t.trimEnd().endsWith('%%EOF') && /\/Type \/Pages \/Kids \[[^\]]+\] \/Count [1-9]/.test(t), 'the PDF has a header, pages and a trailer');
    ok(/Alpha Freight/.test(t) && /November 2026/.test(t) && /Monthly fleet report/.test(t) && /\$2,180\.00/.test(t) && /4382/.test(t), 'the PDF shows the company, month, cost and the shop truck');
    const m2 = buf.toString('latin1').match(/xref\n0 (\d+)/), objs = (t.match(/\d+ 0 obj/g) || []).length; ok(m2 && +m2[1] === objs + 1, 'the cross-reference table matches the number of objects');
    const uzp = MO.build(mo, { lang: 'uz', today: '2026-12-01' }).toString('latin1'), rup = MO.build(mo, { lang: 'ru', today: '2026-12-01' }).toString('latin1'); ok(/Oylik avtopark hisoboti/.test(uzp) && /Mesyachnyy otchet/.test(rup), 'the PDF in Uzbek and Russian (the Russian one is written with Latin letters)');
    const big = JSON.parse(JSON.stringify({})); const rows = []; for (let i = 0; i < 400; i++) rows.push([String(i), 'x']); const d = PDF.PDFDoc(595, 842); d.page(); PDF.table(d, 'Long', [{ h: 'A', w: 100 }, { h: 'B', w: 100 }], rows); const pb = d.bytes('f').toString('latin1'); ok(d.pageCount >= 8 && new RegExp('/Count ' + d.pageCount).test(pb), 'a long table runs onto more pages');
    ok(PDF.asc('Привет, Oʻzbek — “x” é') === 'Privet, O\'zbek - "x" e', 'text is folded to plain letters for the PDF'); }

  /* ---------------- the site: settings, scheduling, preview, PDF ---------------- */
  const TZ = ['America/Chicago', 'Europe/London', 'Asia/Tashkent'][0];
  const boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner signs in');
  const setKv = kv => boss.call('POST', '/api/sync', { kv });
  const ptiKv = { weeks: { '2026-12-06': { t1: { done: true }, t2: {}, t3: { done: true } } } };
  r = await setKv({ stat: S0.stat, pmWarn: S0.pmWarn, ptiOff: ['s3'], comps: [{ id: 'c1', n: 'Alpha Freight', mgr: '-1001001' }, { id: 'c2', n: 'Beta Haul', mgr: '-1002002', lang: 'ru' }, { id: 'c3', n: 'Gamma Lines' }], tg: { tz: TZ, ptiOn: true } }); ok(r.s === 200, 'companies saved');
  r = await setKv({ tg: { tz: TZ, wkRep: 'yes' } }); ok(r.s === 400, 'a weekly-report switch that is not true/false is refused');
  r = await setKv({ tg: { tz: TZ, moRep: 1 } }); ok(r.s === 400, 'a monthly-report switch that is not true/false is refused');
  r = await setKv({ tg: { tz: TZ, ptiOn: true, wkRep: true, moRep: true } }); ok(r.s === 200, 'both switches saved');
  const ups = DB0.trucks.map(t => ({ c: 'trucks', id: t.id, d: { ...t } })).concat(DB0.trailers.map(t => ({ c: 'trailers', id: t.id, d: t })), DB0.drivers.map(t => ({ c: 'drivers', id: t.id, d: t })), DB0.plans.map(t => ({ c: 'plans', id: t.id, d: t })), DB0.docs.map(t => ({ c: 'docs', id: t.id, d: t })), DB0.inv.map(t => ({ c: 'inv', id: t.id, d: { ...t, noTg: true } })), DB0.issues.map(t => ({ c: 'issues', id: t.id, d: { ...t, noTg: true } })));
  r = await boss.call('POST', '/api/sync', { upserts: ups }); ok(r.s === 200, 'the little fleet is saved (' + r.s + ')');
  await H.q("INSERT INTO kv(ws,key,value) VALUES('main','ptiBot',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(ptiKv)]);
  const owner = (await H.q('SELECT * FROM users WHERE is_owner')).rows[0];
  r = await boss.call('POST', '/api/users', { name: 'Mia Office', username: 'mia', email: 'mia@example.com', role: 'member', password: 'Blue-Tractor-77', companies: ['c2'] }); ok(r.s === 200 && r.j.id, 'a member (Beta only)'); const mia = r.j.id;
  r = await boss.call('POST', '/api/users', { name: 'Ned NoInv', username: 'ned', email: 'ned@example.com', role: 'member', password: 'Blue-Tractor-77' }); ok(r.s === 200 && r.j.id, 'a member without the Invoices section'); const ned = r.j.id;
  await H.q("INSERT INTO tg_chats(chat_id,user_id,digest) VALUES('5001',$1,false),('5002',$2,false)", [owner.id, mia]);
  { const rr = await boss.call('POST', '/api/page-access', { deny: { [ned]: ['invoices'] } }); if (rr.s !== 200) { await H.q("INSERT INTO kv(ws,key,value) VALUES('main','pageDeny',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ [ned]: ['invoices'] })]); } }

  const load = async () => { const DB = {}, S = {}; for (const c of ['trucks', 'trailers', 'drivers', 'issues', 'plans', 'docs', 'inv']) DB[c] = (await H.q("SELECT data FROM records WHERE ws='main' AND coll=$1", [c])).rows.map(x => x.data); for (const x of (await H.q("SELECT key,value FROM kv WHERE ws='main'")).rows) S[x.key] = x.value; return { DB, S }; };
  const X = TG.MAIN, MON = { date: '2026-12-14', h: 8, hm: '08:05' };
  const to = (chat, m = 'sendMessage') => SENT.filter(x => x.m === m && String(x.b.chat_id) === String(chat));

  // 1) Monday morning: each company that has a managers group gets its own report, in its own language, once
  { const { DB, S } = await load(); const st = {}; SENT.length = 0;
    const d1 = await TG.tickWeekly(X, DB, S, MON, st); await sleep(50);
    ok(d1 === true && to('-1001001').length === 1 && to('-1002002').length === 1 && SENT.filter(x => x.m === 'sendMessage').length === 2, 'Monday 08:05: two reports, one per company that has a managers group (none for the company without one)');
    const a = to('-1001001')[0].b.text, b = to('-1002002')[0].b.text;
    ok(/Weekly report — Alpha Freight/.test(a) && /PM on time: <b>50%<\/b>/.test(a) && /\$420\.00<\/b> \(2 invoices\)/.test(a) && /PTI done last week: <b>50%<\/b> — 1 of 2 trucks/.test(a) && a.length < 4000 && a.indexOf('Beta') < 0, 'Alpha’s report has Alpha’s numbers only (PM 50 %, spend 420, PTI 1 of 2)');
    ok(/Недельный отчёт — Beta Haul/.test(b) && /\$0\.00/.test(b) && !/Alpha/.test(b), 'Beta’s report is in Russian, with Beta’s numbers');
    ok(st.wk.c1 === '2026-12-14' && st.wk.c2 === '2026-12-14' && !st.wk.c3, 'each company is stamped for the day');
    SENT.length = 0; const d2 = await TG.tickWeekly(X, DB, S, { ...MON, hm: '08:06' }, st); ok(d2 === false && SENT.length === 0, 'a minute later: nothing again');
    SENT.length = 0; await TG.tickWeekly(X, DB, S, { date: '2026-12-15', h: 8, hm: '08:00' }, {}); ok(SENT.length === 0, 'Tuesday: nothing');
    SENT.length = 0; await TG.tickWeekly(X, DB, S, { date: '2026-12-14', h: 7, hm: '07:59' }, {}); ok(SENT.length === 0, 'Monday before the morning hour: nothing');
    SENT.length = 0; await TG.tickWeekly(X, DB, S, { date: '2026-12-14', h: 21, hm: '21:00' }, {}); ok(SENT.length === 0, 'Monday evening: too late, nothing');
    SENT.length = 0; await TG.tickWeekly(X, DB, { ...S, tg: { ...S.tg, wkRep: false } }, MON, {}); ok(SENT.length === 0, 'switch off: nothing');
    SENT.length = 0; const st2 = {}; await TG.tickWeekly(X, DB, { ...S, comps: S.comps.map(c => c.id === 'c1' ? { ...c, quiet: { on: true, from: '07:00', to: '09:00' } } : c) }, MON, st2); await sleep(30);
    ok(to('-1001001').length === 0 && to('-1002002').length === 1 && !st2.wk.c1 && st2.wk.c2 === '2026-12-14', 'quiet hours of one company: its report waits (not stamped), the other is not held back');
    SENT.length = 0; await TG.tickWeekly(X, DB, S, { ...MON, hm: '09:01', h: 9 }, st2); await sleep(30); ok(to('-1001001').length === 1 && to('-1002002').length === 0, 'after the quiet hours Alpha’s report goes, Beta’s is not repeated'); }

  // 2) the whole tick, with the clock at Monday morning
  { const RealDate = Date; const at = Date.parse('2026-12-14T14:10:00Z');   // 08:10 in Chicago
    await H.q("DELETE FROM kv WHERE ws='main' AND key='tg_state'"); SENT.length = 0;
    global.Date = class extends RealDate { constructor(...a) { if (a.length === 0) super(at); else super(...a); } static now() { return at; } };
    try { await TG.tickBot(TG.MAIN); } finally { global.Date = RealDate; }
    await sleep(100);
    const stt = ((await H.q("SELECT value FROM kv WHERE ws='main' AND key='tg_state'")).rows[0] || {}).value || {};
    ok(to('-1001001').filter(x => /Weekly report/.test(x.b.text)).length === 1 && to('-1002002').filter(x => /Недельный/.test(x.b.text)).length === 1 && stt.wk && stt.wk.c1 === '2026-12-14', 'the minute-by-minute tick sends the reports on Monday morning and remembers it'); }

  // 3) the preview: to the person’s own chat, only the companies they may see
  SENT.length = 0; r = await boss.call('POST', '/api/reports/weekly/preview', {}); await sleep(50);
  ok(r.s === 200 && r.j.ok && r.j.sent === 3 && to('5001').length === 3 && to('-1001001').length === 0, 'the owner’s preview goes to their private chat (3 companies) and not to the groups');
  const mia1 = H.client(); await mia1.login('mia@example.com', 'Blue-Tractor-77'); SENT.length = 0; r = await mia1.call('POST', '/api/reports/weekly/preview', {}); await sleep(50);
  ok(r.s === 200 && to('5002').length === 1 && /Beta Haul/.test(to('5002')[0].b.text), 'a member gets only her own company in a preview');
  const ned1 = H.client(); await ned1.login('ned@example.com', 'Blue-Tractor-77'); r = await ned1.call('POST', '/api/reports/weekly/preview', {}); ok(r.s === 409 && r.j.error === 'not_linked', 'someone who linked no Telegram chat is told so');

  // 4) the monthly PDF: download, access, send
  const now = TG.nowIn(TZ).date, thisMonth = now.slice(0, 7), lastMonth = RP.prevMonth(now).ym;
  r = await boss.call('GET', '/api/reports/monthly.pdf?month=' + lastMonth + '&co=c1');
  ok(r.s === 200 && /application\/pdf/.test(r.h['content-type']) && new RegExp('attachment; filename="Fleet-report-Alpha-Freight-' + lastMonth + '\\.pdf"').test(r.h['content-disposition'] || '') && r.h['cache-control'] === 'no-store', 'the owner downloads a PDF with a clear file name (' + r.s + ')');
  ok(r.buf.slice(0, 5).toString() === '%PDF-' && /Alpha Freight/.test(r.buf.toString('latin1')) && !/Beta Haul/.test(r.buf.toString('latin1')), 'it is a PDF for Alpha only');
  r = await boss.call('GET', '/api/reports/monthly.pdf?month=' + lastMonth); ok(r.s === 200 && /All companies/.test(r.buf.toString('latin1')) && /Fleet-report-all-/.test(r.h['content-disposition'] || ''), 'all companies in one PDF (' + r.s + ')');
  r = await boss.call('GET', '/api/reports/monthly.pdf?month=' + thisMonth + '&co=c1'); ok(r.s === 200, 'the month that is running can be asked for');
  r = await boss.call('GET', '/api/reports/monthly.pdf?month=2099-01&co=c1'); ok(r.s === 400, 'a month in the future is refused');
  r = await boss.call('GET', '/api/reports/monthly.pdf?month=2026-13&co=c1'); ok(r.s === 400, 'a month that does not exist is refused');
  r = await boss.call('GET', '/api/reports/monthly.pdf?month=' + lastMonth + '&co=' + encodeURIComponent('../x')); ok(r.s === 400, 'a strange company id is refused');
  r = await mia1.call('GET', '/api/reports/monthly.pdf?month=' + lastMonth + '&co=c1'); ok(r.s === 400, 'a member cannot ask for a company she does not see');
  r = await mia1.call('GET', '/api/reports/monthly.pdf?month=' + lastMonth + '&co=c2'); ok(r.s === 200 && /Beta Haul/.test(r.buf.toString('latin1')) && !/Alpha Freight/.test(r.buf.toString('latin1')), 'she gets her own company’s PDF only');
  r = await mia1.call('GET', '/api/reports/monthly.pdf?month=' + lastMonth); ok(r.s === 200 && !/Alpha Freight/.test(r.buf.toString('latin1')) && /All companies/.test(r.buf.toString('latin1')) && !/\$2,180\.00/.test(r.buf.toString('latin1')), 'for “all” she gets her companies together: no Alpha numbers');
  r = await ned1.call('GET', '/api/reports/monthly.pdf?month=' + lastMonth + '&co=c1'); ok(r.s === 403 && r.j.error === 'section', 'a person who may not see Invoices gets no cost report');
  r = await H.client().call('GET', '/api/reports/monthly.pdf?month=' + lastMonth); ok(r.s === 401, 'not signed in: no');
  SENT.length = 0; r = await boss.call('POST', '/api/reports/monthly/send', { month: lastMonth, co: 'c1' }); await sleep(50);
  { const d = SENT.filter(x => x.m === 'sendDocument' && String(x.b.chat_id) === '5001'); ok(r.s === 200 && d.length === 1 && d[0].b.type === 'application/pdf' && /\.pdf$/.test(d[0].b.file) && d[0].b.buf.slice(0, 5).toString() === '%PDF-', 'the PDF is sent to the owner’s private chat as a PDF file'); }
  r = await ned1.call('POST', '/api/reports/monthly/send', { month: lastMonth }); ok(r.s === 403, 'the same access rules for sending');

  // 5) the 1st of the month: the owner gets one PDF per company
  { const { DB, S } = await load(); const st = {}; SENT.length = 0; const ym = RP.prevMonth('2027-01-01').ym;
    const d1 = await TG.tickMonthly(X, DB, S, { date: '2027-01-01', h: 8, hm: '08:00' }, st); await sleep(50);
    const docs = SENT.filter(x => x.m === 'sendDocument' && String(x.b.chat_id) === '5001');
    ok(d1 === true && docs.length === 3 && docs.every(d => d.b.type === 'application/pdf') && docs.every(d => /2026-12\.pdf$/.test(d.b.file)) && /December 2026/.test(docs[0].b.caption) && ym === '2026-12' && st.monthly === '2027-01-01', 'the 1st at 08:00: one PDF per company to the owner, for the month that ended');
    SENT.length = 0; ok((await TG.tickMonthly(X, DB, S, { date: '2027-01-01', h: 8, hm: '08:01' }, st)) === false && SENT.length === 0, 'not twice the same day');
    SENT.length = 0; await TG.tickMonthly(X, DB, S, { date: '2027-01-02', h: 8, hm: '08:00' }, {}); ok(SENT.length === 0, 'the 2nd: nothing');
    SENT.length = 0; await TG.tickMonthly(X, DB, { ...S, tg: { ...S.tg, moRep: false } }, { date: '2027-01-01', h: 8, hm: '08:00' }, {}); ok(SENT.length === 0, 'switch off: nothing'); }

  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
