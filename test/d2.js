'use strict';
// D2–D8 server side: cost analysis, monthly budget (+ Telegram alert), driver settlement, shop ratings, safety ranking of drivers,
// fuel-card statements (EFS / Comdata / WEX), live trailer positions. Pure numbers first, then the site.
const AN = require('../lib/analytics'), F = require('../lib/fuel'), RP = require('../lib/reports'), RPDF = require('../lib/rpdf');
const SENT = []; const realFetch = global.fetch; const CALLS = [];
const GOOD = 'samsara_api_GOODTOKEN1234567890abcd';
let HIST_POINTS = [{ time: '', latitude: 32.80, longitude: -96.79 }];
global.fetch = async (u, o = {}) => {
  const url = String(u), J = (st, body) => ({ ok: st < 400, status: st, json: async () => body, text: async () => JSON.stringify(body) });
  if (url.startsWith('https://api.telegram.org/bot')) {
    const m = url.split('/').pop(); let b = {}; if (o && typeof o.body === 'string') b = JSON.parse(o.body);
    SENT.push({ m, b }); return { json: async () => (m === 'getMe' ? { ok: true, result: { username: 'testbot', id: 7 } } : { ok: true, result: { message_id: SENT.length } }) };
  }
  if (url.startsWith('https://nominatim.openstreetmap.org/')) { CALLS.push(url); const q = decodeURIComponent(url.split('q=')[1] || ''); return J(200, /DALLAS/i.test(q) ? [{ lat: '32.78', lon: '-96.80', display_name: 'Dallas, TX' }] : /MIAMI/i.test(q) ? [{ lat: '25.76', lon: '-80.19', display_name: 'Miami, FL' }] : []); }
  if (url.startsWith('https://api.samsara.com/')) {
    const p = new URL(url), auth = (o.headers || {}).Authorization || ''; CALLS.push(url);
    if (auth !== 'Bearer ' + GOOD) return J(401, { message: 'Unauthorized' });
    if (p.pathname === '/fleet/vehicles') return J(200, { data: [{ id: 'sv1', name: '4381', vin: '1FUJGHDV0CLBP8834' }], pagination: { endCursor: '', hasNextPage: false } });
    if (p.pathname === '/fleet/vehicles/stats') return J(200, { data: [{ id: 'sv1', name: '4381', gps: { latitude: 32.8, longitude: -96.8, time: new Date().toISOString(), speedMilesPerHour: 0 } }], pagination: { endCursor: '', hasNextPage: false } });
    if (p.pathname === '/beta/fleet/trailers/stats') return J(200, { data: [{ id: 'st1', name: '9001', gps: [{ latitude: 33.1, longitude: -97.1, time: new Date().toISOString(), speedMilesPerHour: 0 }] }, { id: 'zzz', name: 'NOT-ON-SITE', gps: [{ latitude: 1, longitude: 1, time: new Date().toISOString() }] }], pagination: { endCursor: '', hasNextPage: false } });
    if (p.pathname === '/fleet/vehicles/stats/history') return J(200, { data: [{ id: 'sv1', gps: HIST_POINTS }] });
    if (p.pathname === '/fleet/safety-events') return J(200, { data: [
      { id: 'e1', time: new Date(Date.now() - 864e5).toISOString(), vehicle: { id: 'sv1', name: '4381' }, driver: { name: 'Ali Valiyev' }, behaviorLabels: [{ name: 'Following Distance' }] },
      { id: 'e2', time: new Date(Date.now() - 864e5 + 3600e3).toISOString(), vehicle: { id: 'sv1', name: '4381' }, driver: { name: 'Ali Valiyev' }, behaviorLabels: [{ name: 'Mobile Usage' }] },
      { id: 'e3', time: new Date(Date.now() - 2 * 864e5).toISOString(), vehicle: { id: 'sv1', name: '4381' }, driver: { name: 'Bo Lee' }, behaviorLabels: [{ name: 'Following Distance' }] }], pagination: { endCursor: '', hasNextPage: false } });
    return J(404, {});
  }
  return realFetch(u, o);
};
(async () => {
  const H = await require('./_h').boot(54350, { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_WEBHOOK_SECRET: 'hooksecret-hooksecret-1234567890', FUEL_GEO_GAP: '0' }), { ok, sleep } = H;
  const TG = require('../lib/telegram'), { TM } = require('../server.js');
  const MS = s => Date.parse(s + 'T00:00:00Z'), addDays = RP.addDays;

  /* ---------------- pure: one small fleet ---------------- */
  const S0 = { comps: [{ id: 'c1', n: 'Alpha Freight' }, { id: 'c2', n: 'Beta Haul' }], budget: { all: 2000, c1: 1000, c2: 5000 } };
  const DB0 = {
    trucks: [{ id: 't1', num: '4381', company: 'c1', tsid: 'sv1', mh: [{ at: '2026-11-01', mi: 100000 }, { at: '2026-12-01', mi: 112000 }, { at: '2026-12-10', mi: 118000 }] },
      { id: 't2', num: '4382', company: 'c1' }, { id: 't3', num: '4383', company: 'c2', mh: [{ at: '2026-11-01', mi: 50000 }, { at: '2026-12-01', mi: 53000 }] }],
    trailers: [{ id: 'l1', num: '9001', company: 'c1', tsid: 'st1' }],
    drivers: [{ id: 'd1', name: 'Ali Valiyev', truck: 't1' }, { id: 'd2', name: 'Bo Lee', truck: 't3' }],
    issues: [{ id: 'is1', title: '4381', status: 'closed', created: MS('2026-12-01'), closedAt: MS('2026-12-06') }],
    vend: [{ id: 'v1', name: 'Alpha Diesel' }],
    inv: [
      { id: 'i1', date: '2026-11-10', amt: 1000, truck: 't1', reason: 'parts', who: 'dr', drv: 'ali valiyev', dpd: '2026-11-25', vendor: 'Alpha Diesel' },
      { id: 'i2', date: '2026-11-20', amt: 500, truck: 't1', trailer: 'l1', reason: 'tires', who: 'co', vendor: 'Alpha Diesel' },
      { id: 'i3', date: '2026-12-02', amt: 400, truck: 't1', reason: 'tow', who: 'dr', drv: 'Ali Valiyev', issue: 'is1', vendor: 'Alpha Diesel' },
      { id: 'i4', date: '2026-12-05', amt: 300, truck: 't2', reason: 'parts', who: 'co', drv: 'Ali Valiyev', vendor: 'Beta Tires' },
      { id: 'i5', date: '2026-12-08', amt: 700, truck: 't3', reason: 'fuel', who: 'co', vendor: 'Gamma Parts' },
      { id: 'i6', date: '2026-12-09', amt: 200, truck: 't1', reason: 'parking', who: 'sp', sby: 'pct', split: [{ p: 'co', v: 50 }, { p: 'dr', v: 50 }], drv: 'Ali Valiyev' },
      { id: 'i7', date: '2026-12-03', amt: 150, truck: 't1', reason: 'parts', pend: true, who: 'dr', drv: 'Ali Valiyev' },
      { id: 'i8', date: '2026-12-04', amt: 90, trailer: 'l1', reason: 'trailer', who: 'co' },
      { id: 'i9', date: '2026-12-06', amt: 120, truckT: '9999', co: 'c1', reason: 'other', who: 'co' },
      { id: 'i10', date: '2026-11-03', amt: 100, truck: 't2', reason: 'parts', vendor: 'Fast Fix' }, { id: 'i11', date: '2026-11-08', amt: 120, truck: 't3', reason: 'parts', vendor: 'Fast Fix' }, { id: 'i12', date: '2026-11-12', amt: 110, truck: 't1', reason: 'parts', vendor: 'Fast Fix' },
    ],
  };
  { const c = AN.costs(DB0, S0, { from: '2026-12-01', to: '2026-12-14', co: '' });
    ok(c.total === 1810 && c.n === 6 && c.prev.total === 500 && c.prev.from === '2026-11-17' && c.prev.to === '2026-11-30' && c.change === 262, 'costs: the period total, the same-length period before it, the change (' + c.total + '/' + c.prev.total + '/' + c.change + ')');
    ok(c.byTruck.map(r => r.num).join() === '4383,4381,4382' && c.byTruck[1].cost === 600 && c.byTruck[1].n === 2 && c.unlisted.a === 120 && c.unlisted.n === 1, 'costs: per truck (parking fee on the truck, the trailer-only and hand-typed units kept apart)');
    ok(c.byTruck[1].mi === 6000 && c.byTruck[1].d1 === '2026-12-01' && c.byTruck[1].d2 === '2026-12-09' && c.byTruck[1].cpm === 0.1 && c.cpm === 0.1 && c.mi === 6000 && c.noMiles === 2 && c.byTruck[0].cpm === null, 'costs: cost per mile = the truck costs on the measured days ÷ the miles (0.10), the same rule as the Invoices page');
    ok(c.byCompany.map(r => r.id + ':' + r.cost).join() === 'c1:1110,c2:700' && c.byCompany[0].cpm === 0.1 && c.byCompany[1].cpm === null && c.byCompany[0].trucks === 2 && c.byCompany[0].prev === 500, 'costs: per company (all of its invoices; its cost per mile from its measured trucks)');
    ok(c.byCategory[0].k === 'fuel' && c.byCategory[0].amt === 700 && c.byCategory[0].share === 38.7 && c.byCategory.map(r => r.k).join() === 'fuel,tow,parts,parking,other,trailer' && c.byCategory.find(r => r.k === 'tow').change === null, 'costs: per category, biggest first, with the share and the change');
    const nov = c.months.find(m => m.ym === '2026-11'), dec = c.months.find(m => m.ym === '2026-12');
    ok(c.months.length === 6 && c.months[0].ym === '2026-07' && nov.total === 1830 && dec.total === 1810 && dec.change === -1 && nov.byCo.c1 === 1710 && nov.byCo.c2 === 120, 'costs: the last 6 months, each with its companies');
    ok(c.issues.linked === 400 && c.issues.nLinked === 1 && c.issues.unlinked === 1410 && c.issues.top[0].id === 'is1' && c.issues.linked + c.issues.unlinked === c.total, 'costs: the invoices on an issue (inv.issue) are counted once, nothing twice');
    const one = AN.costs(DB0, S0, { from: '2026-12-01', to: '2026-12-14', co: 'c2' }); ok(one.total === 700 && one.byTruck.length === 1 && one.byCompany.length === 1 && one.months.every(m => !Object.keys(m.byCo).some(k => k !== 'c2')), 'costs: one company only');
    const none = AN.costs({ trucks: [], trailers: [], inv: [], issues: [] }, {}, { from: '2026-12-01', to: '2026-12-14' }); ok(none.total === 0 && none.cpm === null && none.change === null && none.byTruck.length === 0, 'costs: an empty fleet gives zeros, no division by zero'); }
  { const B = AN.budgets(DB0, S0, '2026-12-14', ''), by = Object.fromEntries(B.map(b => [b.key, b]));
    ok(B.length === 3 && B[0].key === 'all' && by.all.spent === 1810 && by.all.pct === 91 && by.all.level === 'warn' && by.c1.spent === 1110 && by.c1.level === 'over' && by.c2.pct === 14 && by.c2.level === 'ok' && by.c2.proj === 1550, 'budget: spent, percent, level (warn at 80%, over at 100%), month-end pace');
    ok(AN.budgets(DB0, S0, '2026-12-14', 'c2').map(b => b.key).join() === 'all,c2', 'budget: looking at one company shows the fleet budget and its own');
    ok(AN.budgets(DB0, { budget: { c2: 1000, all: 0, c1: -5 } }, '2026-12-20', '')[0].level === 'pace' && AN.budgets(DB0, { budget: { c2: 1000, all: 0, c1: -5 } }, '2026-12-20', '').length === 1, 'budget: a zero or negative limit is off; “on pace to pass it” needs a week of data'); }
  { const s = AN.settlement(DB0, S0, { driver: 'd1', from: '2026-11-01', to: '2026-12-14' });
    ok(s.n === 3 && s.share === 1500 && s.paid === 1000 && s.unpaid === 500 && s.nPaid === 1 && s.others === 1 && s.driver.name === 'Ali Valiyev' && s.driver.truck === '4381', 'settlement: the invoices put on the driver, his share (the split counts its driver part), paid / unpaid (' + s.share + '/' + s.paid + ')');
    ok(s.rows.map(r => r.id).join() === 'i1,i3,i6' && s.rows[2].share === 100 && s.rows[2].amt === 200 && !s.rows.some(r => r.id === 'i7'), 'settlement: oldest first, a pending invoice does not count, a split invoice counts the driver’s part only');
    ok(AN.settlement(DB0, S0, { driver: 'ALI  valiyev', from: '2026-12-01', to: '2026-12-14' }).share === 500 && AN.settlement(DB0, S0, { driver: 'Nobody', from: '2026-11-01', to: '2026-12-14' }).n === 0, 'settlement: a driver typed by name (any case) is found; someone without invoices gets an empty statement'); }
  { const s = AN.shopStats(DB0, S0, { from: '2025-12-14', to: '2026-12-14' }), by = Object.fromEntries(s.rows.map(r => [r.name, r]));
    ok(by['Alpha Diesel'].n === 3 && by['Alpha Diesel'].total === 1900 && by['Alpha Diesel'].avg === 633.33 && by['Alpha Diesel'].repeat === 2 && by['Alpha Diesel'].days === 5 && by['Alpha Diesel'].vendorId === 'v1', 'shops: visits, total, average, the same unit back within 30 days, days from issue opened to closed');
    ok(by['Fast Fix'].stars === 5 && by['Fast Fix'].repeat === 0 && by['Alpha Diesel'].stars > 0 && by['Alpha Diesel'].stars < by['Fast Fix'].stars && by['Beta Tires'].stars === null && s.rows[0].name === 'Fast Fix', 'shops: stars only from 3 visits, the cheaper shop without return visits ranks first (' + by['Alpha Diesel'].stars + ' vs ' + by['Fast Fix'].stars + ')');
    ok(!s.rows.some(r => /parking|lumper/i.test(r.name)) && AN.shopStats({ inv: [], issues: [], vend: [] }, {}, { from: '2026-01-01', to: '2026-12-31' }).rows.length === 0, 'shops: empty is fine'); }

  /* ---------------- pure: safety events ---------------- */
  { const ev = [{ time: '2026-12-06T20:00:00Z', driver: 'Zed', ec: 'c1', labels: ['X'] }, { time: '2026-12-07T10:00:00Z', driver: 'Ali', ec: 'c1', labels: ['Following'] }, { time: '2026-12-07T11:00:00Z', driver: 'Ali', ec: 'c1', labels: ['Following', 'Phone'] }, { time: '2026-12-08T09:00:00Z', driver: 'Bob', ec: 'c2', labels: [] }, { time: '2026-12-08T03:00:00Z', driver: 'Cid', ec: 'c1', labels: [] }];
    const old = { v: 1, days: { '2026-12-03': [['Old', 'c1', 2, {}]], '2026-12-07': [['Stale', 'c1', 9, {}]] } };
    const h = AN.safeMerge(old, ev, Date.UTC(2026, 11, 6, 15), Date.UTC(2026, 11, 14, 15), 'UTC');
    ok(h.days['2026-12-03'][0][2] === 2 && !h.days['2026-12-06'] && h.days['2026-12-07'].length === 1 && h.days['2026-12-07'][0][0] === 'Ali' && h.days['2026-12-07'][0][2] === 2 && h.days['2026-12-07'][0][3].Following === 2 && h.days['2026-12-07'][0][3].Phone === 1 && h.days['2026-12-14'].length === 0, 'safety history: the days that are complete in the window are rewritten, the first partial day and older days are left alone');
    const h2 = AN.safeMerge(null, ev, Date.UTC(2026, 11, 6, 15), Date.UTC(2026, 11, 14, 15), 'America/Chicago'); ok(h2.days['2026-12-07'].some(r => r[0] === 'Cid') && h2.days['2026-12-07'].some(r => r[0] === 'Ali'), 'safety history: the day is the company’s own day (an event at 03:00 UTC is the evening before in Chicago)');
    const big = { v: 1, days: { '2026-01-01': [['Old', 'c1', 1, {}]] } }; ok(!AN.safeMerge(big, [], Date.UTC(2026, 11, 6), Date.UTC(2026, 11, 14), 'UTC').days['2026-01-01'], 'safety history: days older than 20 weeks are dropped'); }
  { const hist = { days: { '2026-12-08': [['Ali', 'c1', 2, { Following: 2 }], ['Bob', 'c2', 1, {}]], '2026-12-10': [['Ali', 'c1', 3, { Following: 2, Phone: 1 }]], '2026-12-14': [['Ali', 'c1', 1, {}]], '2026-12-01': [['Ali', 'c1', 1, {}], ['Cid', 'c1', 4, { Speeding: 4 }]], '2026-11-24': [['Cid', 'c1', 1, {}]], '2026-12-20': [['Future', 'c1', 5, {}]] } };
    const r = AN.safetyRank(hist, { today: '2026-12-14', weeks: 6 }), by = Object.fromEntries(r.rows.map(x => [x.name, x]));
    ok(r.weeks.join() === '2026-11-08,2026-11-15,2026-11-22,2026-11-29,2026-12-06,2026-12-13' && by.Ali.counts.join() === '0,0,0,1,5,1' && by.Ali.total === 7 && by.Ali.last === 5 && by.Ali.now === 1 && by.Ali.trend === 'up' && by.Bob.trend === 'flat' && by.Cid.trend === 'up' && !by.Future, 'safety rank: weekly counts per driver (weeks start on Sunday), this week, last week, trend; the future is ignored');
    ok(r.rows.map(x => x.name).join() === 'Ali,Bob,Cid' && r.coach.join() === 'Ali' && by.Ali.top[0].l === 'Following' && by.Ali.top[0].n === 4, 'safety rank: the worst last week first, a coaching list, the behaviors to coach on');
    ok(AN.safetyRank(hist, { today: '2026-12-14', weeks: 6, co: 'c2' }).rows.map(x => x.name).join() === 'Bob' && AN.safetyRank(hist, { today: '2026-12-14', weeks: 6, A: new Set(['c2']) }).rows.length === 1 && AN.safetyRank(null, { today: '2026-12-14' }).rows.length === 0, 'safety rank: one company, a person limited to a company, no history yet'); }
  ok(AN.toCsv([['a', 'b,c', '=cmd', '-5', 'say "hi"']]) === '﻿a,"b,c",\'=cmd,-5,"say ""hi"""\r\n', 'csv: quoting, a text that starts like a formula is made harmless, a number stays a number');
  ok(Buffer.from(RPDF.costs(AN.costs(DB0, S0, { from: '2026-12-01', to: '2026-12-14' }), S0, { lang: 'uz', today: '2026-12-14', budgets: AN.budgets(DB0, S0, '2026-12-14') })).toString('latin1').startsWith('%PDF-1.4') && /Driver share/.test(RPDF.settlement(AN.settlement(DB0, S0, { driver: 'd1', from: '2026-11-01', to: '2026-12-14' }), S0, {}).toString('latin1')), 'PDFs: the cost analysis and the settlement are valid PDFs');

  /* ---------------- pure: fuel statements ---------------- */
  const EFS = 'Card Number,Transaction Date,Transaction Time,Merchant Name,City,State,Item,Unit Price,Qty,Amount,Odometer,Driver Name,Unit\n1234567890,12/02/2026,14:30,PILOT #123,DALLAS,TX,Diesel,3.50,100.0,350.00,118500,Ali Valiyev,4381\n1234567890,12/02/2026,14:31,"PILOT, #123",DALLAS,TX,DEF,4.00,5.0,20.00,,Ali Valiyev,4381\n1234567890,12/02/2026,14:35,PILOT #123,DALLAS,TX,Diesel,3.50,20.0,70.00,,Ali Valiyev,4381\n1234567890,12/03/2026,09:10,CASH ADV,DALLAS,TX,Cash Advance,,,100.00,,Ali Valiyev,4381\n1234567890,12/03/2026,10:10,LOVES 7,TULSA,OK,Diesel,5.60,60.0,336.00,,,9999\n';
  const COM = 'Transaction Date,Transaction Time,Card #,Unit #,Driver,Merchant Name,City,State,Product,Quantity,PPU,Gross Amount,Net Amount,Odometer\n2026-12-03,23:15,555566,4382,,LOVES 44,TULSA,OK,Diesel,320.5,3.40,1089.70,1089.70,\n2026-12-04,12:00,555566,4382,,LOVES 44,TULSA,OK,Diesel,50,3.40,170.00,170.00,\n';
  const WEX = 'Transaction Date;Transaction Time;Account Number;Card Number;Vehicle ID;Driver Name;Merchant Name;Merchant City;Merchant State;Product Description;Units;Unit Cost;Total Cost;Odometer\n12/04/2026;08:10;99;7788;4383;;SHELL;AMARILLO;TX;ULSD;150.0;3.60;540.00;53500\n';
  { const a = F.read(EFS, DB0, 'x'), b = F.read(COM, DB0, 'x'), c = F.read(WEX, DB0, 'x');
    ok(a.provider === 'efs' && a.tx.length === 5 && a.bad === 0 && a.tx[0].kind === 'fuel' && a.tx[0].gal === 100 && a.tx[0].amt === 350 && a.tx[0].tid === 't1' && a.tx[0].tm === '14:30' && a.tx[0].d === '2026-12-02' && a.tx[1].kind === 'def' && a.tx[1].merchant === 'PILOT, #123' && a.tx[3].kind === 'other' && a.tx[3].gal === null && a.tx[4].tid === '', 'fuel: an EFS-style file (quoted commas, DEF line, cash advance, an unknown unit)');
    ok(b.provider === 'comdata' && b.tx[0].gal === 320.5 && b.tx[0].amt === 1089.7 && b.tx[0].tid === 't2' && c.provider === 'wex' && c.tx[0].tid === 't3' && c.tx[0].kind === 'fuel' && c.tx[0].ppg === 3.6 && c.tx[0].odo === 53500 && c.tx[0].d === '2026-12-04', 'fuel: a Comdata-style file and a WEX-style file with “;” between the columns');
    ok(F.read('a,b\n1,2\n', DB0, 'x').miss.join() === 'date,amt' && F.read('', DB0, 'x').tx.length === 0 && F.read('Date,Amount\nnot-a-date,5\n12/01/2026,x\n12/01/2026,$1,2\n', DB0, 'x').bad === 2, 'fuel: a file without date and amount columns is refused, unreadable lines are counted');
    ok(F.unitKey('Unit 0438') === '438' && F.unitKey('#4381') === '4381' && F.unitKey('TRK-12') === '12' && F.dateTime('3/4/26', '').d === '2026-03-04' && F.dateTime('2026-12-04 2:30 PM', '').tm === '14:30' && F.dateTime('13/45/2026', '') === null, 'fuel: unit numbers and dates are read in the usual ways');
    const all = [...a.tx, ...b.tx, ...c.tx].map(x => ({ ...x })), r = F.analyze(all, DB0, {}, { from: '2026-12-01', to: '2026-12-14' }), by = Object.fromEntries(r.rows.map(x => [x.num, x]));
    const fl = id => (r.flagged.find(x => x.id === id) || {}).flags || [], big = all.find(x => x.gal === 320.5), dup = all.find(x => x.gal === 20);
    ok(fl(big.id).includes('tank') && fl(big.id).includes('night') && fl(dup.id).includes('dup') && !fl(all[0].id).length, 'fuel flags: over the tank size, at night, the same card twice within 10 minutes; a normal fill-up is clean');
    ok(by['4381'].n === 2 && by['4381'].gal === 120 && by['4381'].amt === 420 && by['4381'].def === 5 && by['4381'].mi === 6000 && by['4381'].miSrc === 'notes' && by['4381'].mpg === 50 && by['4381'].perMile === 0.07 && by['4381'].ppg === 3.5, 'fuel per truck: gallons, dollars, DEF, miles from the odometer notes, miles per gallon and fuel $ per mile');
    ok(by['9999'].matched === false && by['9999'].gal === 60 && r.nNomatch === 1 && r.gal === 701 && r.n === 8 && r.amt === Math.round((350 + 70 + 336 + 1089.7 + 170 + 540) * 100) / 100, 'fuel: purchases that match no truck are counted apart, the totals add up (' + r.gal + ' gal, ' + r.n + ' lines)');
    const px = F.read('Transaction Date,Unit,Product,Quantity,PPU,Amount,State\n' + Array.from({ length: 8 }, (_, i) => `12/0${i + 1}/2026,4381,Diesel,100,3.50,350.00,TX`).join('\n') + '\n12/09/2026,4381,Diesel,100,5.50,550.00,TX\n', DB0, 'x'), pr = F.analyze(px.tx.map(x => ({ ...x })), DB0, {}, { from: '2026-12-01', to: '2026-12-31' });
    ok(pr.flagged.length === 1 && pr.flagged[0].flags.includes('price') && pr.flagged[0].ppg === 5.5, 'fuel flags: a price more than 30% above the usual one is flagged'); }
  ok(Math.round(F.hav({ lat: 32.78, lng: -96.8 }, { lat: 25.76, lng: -80.19 })) > 1000 && F.localToMs('2026-12-02', '12:00', 'America/Chicago') === Date.UTC(2026, 11, 2, 18, 0) && F.localToMs('2026-07-02', '12:00', 'America/Chicago') === Date.UTC(2026, 6, 2, 17, 0), 'fuel: distances and local time (with the daylight-saving change)');

  /* ---------------- the site ---------------- */
  const TZ = 'America/Chicago', boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner signs in');
  const now = TG.nowIn(TZ).date, thisMonth = now.slice(0, 7);
  const setKv = kv => boss.call('POST', '/api/sync', { kv });
  r = await setKv({ comps: [{ id: 'c1', n: 'Alpha Freight', mgr: '-1001001' }, { id: 'c2', n: 'Beta Haul', mgr: '-1002002', lang: 'ru' }], tg: { tz: TZ } }); ok(r.s === 200, 'companies saved');
  r = await setKv({ budget: { all: 2000, c1: 1000 } }); ok(r.s === 200, 'a budget is saved');
  r = await setKv({ budget: { all: -1 } }); ok(r.s === 400, 'a negative budget is refused'); r = await setKv({ budget: { 'bad id!': 5 } }); ok(r.s === 400, 'a budget for a strange company id is refused');
  r = await setKv({ budget: { all: '5' } }); ok(r.s === 400, 'a budget that is not a number is refused'); r = await setKv({ budget: [1] }); ok(r.s === 400, 'a budget list is refused');
  r = await setKv({ fuel: { tank: 250, nightFrom: '21:30', nightTo: '05:00' } }); ok(r.s === 200, 'fuel settings are saved'); r = await setKv({ fuel: { tank: 5 } }); ok(r.s === 400, 'a tank of 5 gallons is refused');
  r = await setKv({ fuel: { nightFrom: '25:00' } }); ok(r.s === 400, 'a night hour that is not a time is refused');
  r = await setKv({ budget: {}, fuel: {} }); ok(r.s === 200, 'both can be cleared');
  const ups = [...DB0.trucks.map(t => ({ c: 'trucks', id: t.id, d: t })), ...DB0.trailers.map(t => ({ c: 'trailers', id: t.id, d: t })), ...DB0.drivers.map(t => ({ c: 'drivers', id: t.id, d: t })), ...DB0.issues.map(t => ({ c: 'issues', id: t.id, d: t })), ...DB0.vend.map(t => ({ c: 'vend', id: t.id, d: t })), ...DB0.inv.map(t => ({ c: 'inv', id: t.id, d: t }))];
  r = await boss.call('POST', '/api/sync', { upserts: ups }); ok(r.s === 200, 'the little fleet is saved (' + r.s + ')');
  const owner = (await H.q('SELECT * FROM users WHERE is_owner')).rows[0];
  r = await boss.call('POST', '/api/users', { name: 'Mia Office', username: 'mia', email: 'mia@example.com', role: 'member', password: 'Blue-Tractor-77', companies: ['c2'] }); const mia = r.j.id;
  r = await boss.call('POST', '/api/users', { name: 'Ned NoInv', username: 'ned', email: 'ned@example.com', role: 'member', password: 'Blue-Tractor-77' }); const ned = r.j.id;
  r = await boss.call('POST', '/api/users', { name: 'Rae ReadOnly', username: 'rae', email: 'rae@example.com', role: 'member', password: 'Blue-Tractor-77' }); const rae = r.j.id;
  await H.q("INSERT INTO tg_chats(chat_id,user_id,digest) VALUES('5001',$1,false)", [owner.id]);
  await H.q("INSERT INTO kv(ws,key,value) VALUES('main','pageDeny',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ [ned]: ['invoices', 'violations'] })]);
  await H.q("INSERT INTO kv(ws,key,value) VALUES('main','pageRead',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ [rae]: ['invoices'] })]);
  const mia1 = H.client(); await mia1.login('mia@example.com', 'Blue-Tractor-77'); const ned1 = H.client(); await ned1.login('ned@example.com', 'Blue-Tractor-77'); const rae1 = H.client(); await rae1.login('rae@example.com', 'Blue-Tractor-77');
  const Q = '?from=2026-12-01&to=2026-12-14';

  // costs
  r = await boss.call('GET', '/api/reports/costs' + Q);
  ok(r.s === 200 && r.j.total === 1810 && r.j.cpm === 0.1 && r.j.byTruck.length === 3 && r.h['cache-control'] === 'no-store', 'costs: the owner gets the analysis (' + r.s + ')');
  r = await boss.call('GET', '/api/reports/costs' + Q + '&co=c2'); ok(r.s === 200 && r.j.total === 700 && r.j.byCompany.length === 1, 'costs: one company');
  r = await mia1.call('GET', '/api/reports/costs' + Q); ok(r.s === 200 && r.j.total === 700 && r.j.byTruck.map(x => x.num).join() === '4383' && r.j.byCompany.length === 1 && r.j.unlisted.n === 0, 'costs: a member sees her own company only, in every part');
  r = await mia1.call('GET', '/api/reports/costs' + Q + '&co=c1'); ok(r.s === 400, 'costs: a company she does not see is refused');
  r = await ned1.call('GET', '/api/reports/costs' + Q); ok(r.s === 403 && r.j.error === 'section', 'costs: no Invoices section, no analysis');
  r = await H.client().call('GET', '/api/reports/costs' + Q); ok(r.s === 401, 'costs: not signed in');
  r = await boss.call('GET', '/api/reports/costs?from=2026-12-14&to=2026-12-01'); ok(r.s === 400, 'costs: an upside-down period is refused'); r = await boss.call('GET', '/api/reports/costs?from=2020-01-01&to=2026-12-01'); ok(r.s === 400, 'costs: a period over 400 days is refused');
  r = await boss.call('GET', '/api/reports/costs?from=abc&to=' + now); ok(r.s === 200 && r.j.from === thisMonth + '-01', 'costs: a bad “from” falls back to the first of the month');
  r = await boss.call('GET', '/api/reports/costs' + Q + '&format=csv'); ok(r.s === 200 && /text\/csv/.test(r.h['content-type']) && /attachment; filename="Cost-analysis-2026-12-01_2026-12-14\.csv"/.test(r.h['content-disposition']) && /^﻿Unit,Company,Invoices,Cost,Miles,Cost per mile/.test(r.b) && /4381,Alpha Freight,2,600,6000,0\.1,/.test(r.b), 'costs: CSV download');
  r = await boss.call('GET', '/api/reports/costs' + Q + '&format=pdf&lang=ru'); ok(r.s === 200 && /application\/pdf/.test(r.h['content-type']) && r.buf.slice(0, 5).toString() === '%PDF-' && /Analiz raskhodov/.test(r.buf.toString('latin1')) && /filename="Cost-analysis-all-2026-12-01_2026-12-14\.pdf"/.test(r.h['content-disposition']), 'costs: PDF download in the person’s language');
  r = await mia1.call('GET', '/api/reports/costs' + Q + '&format=pdf'); ok(r.s === 200 && !/Alpha Freight/.test(r.buf.toString('latin1')), 'costs: her PDF has no other company');

  // budgets (this month, from the real clock)
  await boss.call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'b1', d: { id: 'b1', date: now, amt: 850, truck: 't1', reason: 'parts', who: 'co' } }, { c: 'inv', id: 'b2', date: now, amt: 400, truck: 't3', reason: 'parts', who: 'co' }] });
  await setKv({ budget: { all: 1000, c1: 800, c2: 5000 } });
  r = await boss.call('GET', '/api/reports/budgets'); const bm = r.j.budgets || [];
  ok(r.s === 200 && bm.map(b => b.key).join() === 'all,c1,c2' && bm[0].level === 'over' && bm[1].level === 'over' && bm[1].spent >= 850 && bm[2].level === 'ok' && bm[2].limit === 5000, 'budgets: this month’s spending against the limits (' + JSON.stringify(bm.map(b => [b.key, b.spent, b.level])) + ')');
  r = await mia1.call('GET', '/api/reports/budgets'); ok(r.s === 200 && r.j.budgets.map(b => b.key).join() === 'c2', 'budgets: a member sees her own company’s budget only, not the whole-fleet one');
  r = await mia1.call('GET', '/api/reports/costs?from=' + thisMonth + '-01&to=' + now); ok(r.s === 200 && r.j.budgets.map(b => b.key).join() === 'c2', 'budgets: the cost analysis carries the same, for the same person');
  r = await ned1.call('GET', '/api/reports/budgets'); ok(r.s === 403, 'budgets: no Invoices section, no budgets');

  // settlement
  r = await boss.call('GET', '/api/reports/settlement?driver=d1&from=2026-11-01&to=2026-12-14');
  ok(r.s === 200 && r.j.n === 3 && r.j.share === 1500 && r.j.paid === 1000 && r.j.unpaid === 500, 'settlement: the driver’s statement (' + r.s + ')');
  r = await boss.call('GET', '/api/reports/settlement?driver=d1&from=2026-11-01&to=2026-12-14&format=pdf'); ok(r.s === 200 && r.buf.slice(0, 5).toString() === '%PDF-' && /Ali Valiyev/.test(r.buf.toString('latin1')) && /filename="Settlement-Ali-Valiyev-2026-11-01_2026-12-14\.pdf"/.test(r.h['content-disposition']) && /Driver signature/.test(r.buf.toString('latin1')), 'settlement: a PDF with the driver’s name and a place to sign');
  r = await boss.call('GET', '/api/reports/settlement?driver=d1&from=2026-11-01&to=2026-12-14&format=csv'); ok(r.s === 200 && /^﻿Date,Unit,Shop/.test(r.b) && /2026-11-10,4381,Alpha Diesel,parts,,1000,1000,2026-11-25/.test(r.b), 'settlement: CSV');
  r = await boss.call('GET', '/api/reports/settlement?name=Ali%20Valiyev&from=2026-12-01&to=2026-12-14'); ok(r.s === 200 && r.j.share === 500, 'settlement: a driver written on invoices only (by name)');
  r = await boss.call('GET', '/api/reports/settlement?driver=nope&from=2026-11-01&to=2026-12-14'); ok(r.s === 404, 'settlement: unknown driver'); r = await boss.call('GET', '/api/reports/settlement?from=2026-11-01&to=2026-12-14'); ok(r.s === 400, 'settlement: a driver is needed');
  r = await mia1.call('GET', '/api/reports/settlement?driver=d1&from=2026-11-01&to=2026-12-14'); ok(r.s === 404, 'settlement: a driver of another company does not exist for her');
  r = await mia1.call('GET', '/api/reports/settlement?driver=d2&from=2026-11-01&to=2026-12-14'); ok(r.s === 200 && r.j.n === 0, 'settlement: her own driver (nothing put on him)');
  r = await ned1.call('GET', '/api/reports/settlement?driver=d1&from=2026-11-01&to=2026-12-14'); ok(r.s === 403, 'settlement: no Invoices section, no statement');

  // shops
  r = await boss.call('GET', '/api/reports/shops?from=2026-01-01&to=2026-12-14'); ok(r.s === 200 && r.j.rows.length === 4 && r.j.rows[0].name === 'Fast Fix' && r.j.rows[0].stars === 5, 'shops: ratings (' + r.s + ')');
  r = await boss.call('GET', '/api/reports/shops?from=2026-01-01&to=2026-12-14&format=csv'); ok(r.s === 200 && /^﻿Shop,Visits,Total/.test(r.b) && /Fast Fix,3,330,110,3,0,0,,5/.test(r.b), 'shops: CSV');
  r = await mia1.call('GET', '/api/reports/shops?from=2026-01-01&to=2026-12-14'); ok(r.s === 200 && r.j.rows.every(x => x.name !== 'Alpha Diesel') && r.j.rows.some(x => x.name === 'Gamma Parts'), 'shops: a member sees the shops of her company’s invoices only');

  // safety: the hourly pull keeps the daily counts
  r = await boss.call('POST', '/api/telem', { p: 'samsara', n: 'Samsara A', key: GOOD }); ok(r.s === 200, 'a Samsara account is added (' + r.s + (r.j && r.j.error ? ' ' + r.j.error : '') + ')');
  r = await boss.call('GET', '/api/reports/safety?weeks=4'); ok(r.s === 200 && r.j.rows.length === 0, 'safety: nothing yet before the first pull');
  await TM.collectV('main');
  { const h = ((await H.q("SELECT value FROM kv WHERE ws='main' AND key='safeHist'")).rows[0] || {}).value || { days: {} }, n1 = Object.values(h.days).flat().reduce((s, x) => s + x[2], 0);
    const ali = Object.values(h.days).flat().filter(x => x[0] === 'Ali Valiyev');
    ok(n1 === 3 && ali.reduce((s, x) => s + x[2], 0) === 2 && ali.reduce((s, x) => s + (x[3]['Following Distance'] || 0), 0) === 1 && ali.reduce((s, x) => s + (x[3]['Mobile Usage'] || 0), 0) === 1 && ali.every(x => x[1] === 'c1'), 'safety: the hourly pull keeps the count per day, driver and company (3 events)');
    await TM.collectV('main'); const h2 = ((await H.q("SELECT value FROM kv WHERE ws='main' AND key='safeHist'")).rows[0] || {}).value; ok(Object.values(h2.days).flat().reduce((s, x) => s + x[2], 0) === 3, 'safety: pulling the same days again does not count them twice'); }
  r = await boss.call('GET', '/api/reports/safety?weeks=4'); ok(r.s === 200 && r.j.rows.length === 2 && r.j.rows.find(x => x.name === 'Ali Valiyev').total === 2 && r.j.total === 3 && r.j.weeks.length === 4, 'safety: the ranking from the kept counts');
  r = await boss.call('GET', '/api/reports/safety?weeks=4&format=csv'); ok(r.s === 200 && /^﻿Driver,Week of /.test(r.b) && /Ali Valiyev/.test(r.b), 'safety: CSV');
  r = await ned1.call('GET', '/api/reports/safety'); ok(r.s === 403, 'safety: the Violations section is closed to someone without it');
  r = await mia1.call('GET', '/api/reports/safety?weeks=4'); ok(r.s === 200 && r.j.rows.length === 0, 'safety: a member of Beta sees no Alpha driver');

  // live trailers
  r = await boss.call('GET', '/api/telem/live'); ok(r.s === 200 && r.j.trucks.length === 1 && r.j.trailers.length === 1 && r.j.trailers[0].id === 'l1' && Math.abs(r.j.trailers[0].lat - 33.1) < 1e-6 && r.j.trailers[0].at, 'live: the trailer that is on the site comes with its position (the one that is not on the site does not)');

  // Telegram budget alert
  { const X = TG.MAIN, DB = {}, S = {}; for (const c of ['trucks', 'trailers', 'drivers', 'issues', 'inv']) DB[c] = (await H.q("SELECT data FROM records WHERE ws='main' AND coll=$1", [c])).rows.map(x => x.data);
    for (const x of (await H.q("SELECT key,value FROM kv WHERE ws='main'")).rows) S[x.key] = x.value;
    const SB = { ...S, budget: { all: 2000, c1: 1000, c2: 600 }, comps: [{ id: 'c1', n: 'Alpha Freight', mgr: '-1001001' }, { id: 'c2', n: 'Beta Haul', mgr: '-1002002', lang: 'ru' }] };
    const DBm = { ...DB, inv: [{ id: 'z1', date: '2026-12-02', amt: 850, truck: 't1', reason: 'parts' }, { id: 'z2', date: '2026-12-03', amt: 400, truck: 't2', reason: 'parts' }, { id: 'z3', date: '2026-12-04', amt: 700, truck: 't3', reason: 'parts' }, { id: 'z4', date: '2026-12-05', amt: 100, trailer: 'l1', reason: 'parts', pend: true }] };
    const N = { date: '2026-12-14', h: 9, hm: '09:00' }, to = c => SENT.filter(x => x.m === 'sendMessage' && String(x.b.chat_id) === c), st = {};
    SENT.length = 0; X.budAt = 0; const d1 = await TG.tickBudget(X, DBm, SB, N, st); await sleep(50);
    ok(d1 === true && st.bud['2026-12|all'] === 'warn' && st.bud['2026-12|c1'] === 'over' && st.bud['2026-12|c2'] === 'over', 'budget alert: first check marks what was told');
    ok(to('-1001001').length === 1 && /Over budget/.test(to('-1001001')[0].b.text) && /Alpha Freight/.test(to('-1001001')[0].b.text) && /\$1,250/.test(to('-1001001')[0].b.text), 'budget alert: a company over its limit tells its managers group');
    ok(to('-1002002').length === 1 && /Бюджет превышен/.test(to('-1002002')[0].b.text), 'budget alert: in the company’s own language');
    ok(to('5001').length === 1 && /<b>Budget<\/b>/.test(to('5001')[0].b.text) && /The whole fleet: 98% of the 2026-12 budget is used/.test(to('5001')[0].b.text), 'budget alert: the whole-fleet limit reaches the owner at 80% (not yet over)');
    SENT.length = 0; X.budAt = 0; ok((await TG.tickBudget(X, DBm, SB, N, st)) === false && SENT.length === 0, 'budget alert: told once, not again');
    SENT.length = 0; X.budAt = Date.now(); ok((await TG.tickBudget(X, DBm, SB, N, {})) === false && SENT.length === 0, 'budget alert: looked at most every 15 minutes');
    const DB2 = { ...DBm, inv: [...DBm.inv, { id: 'z5', date: '2026-12-10', amt: 400, truck: 't3', reason: 'parts' }] };
    SENT.length = 0; X.budAt = 0; await TG.tickBudget(X, DB2, SB, N, st); await sleep(50); ok(to('5001').length === 1 && /Over budget/.test(to('5001')[0].b.text) && to('-1001001').length === 0, 'budget alert: from “80%” to “over” is told once more');
    const q1 = { ...SB, comps: SB.comps.map(c => c.id === 'c1' ? { ...c, quiet: { on: true, from: '08:00', to: '10:00' } } : c) }, st2 = {};
    SENT.length = 0; X.budAt = 0; await TG.tickBudget(X, DBm, q1, N, st2); await sleep(30); ok(to('-1001001').length === 0 && !st2.bud['2026-12|c1'], 'budget alert: quiet hours wait (nothing is marked as told)');
    SENT.length = 0; X.budAt = 0; await TG.tickBudget(X, DBm, q1, { ...N, h: 11, hm: '11:00' }, st2); await sleep(30); ok(to('-1001001').length === 1, 'budget alert: after the quiet hours it is told');
    const st3 = { bud: { '2026-11|all': 'over', '2026-12|all': 'warn' } }; X.budAt = 0; await TG.tickBudget(X, DBm, { ...SB, budget: {} }, N, st3); ok(st3.bud['2026-11|all'] === 'over', 'budget alert: no budgets, nothing to do');
    X.budAt = 0; const d3 = await TG.tickBudget(X, DBm, SB, { date: '2027-01-05', h: 9, hm: '09:00' }, st3); ok(d3 === true && !st3.bud['2026-11|all'] && !st3.bud['2026-12|all'], 'budget alert: last month’s marks are cleared in the new month'); }

  // fuel
  const d0 = addDays(now, -2), us = d => { const [y, m, dd] = d.split('-'); return m + '/' + dd + '/' + y; };
  const CARD = n1 => `Card Number,Transaction Date,Transaction Time,Merchant Name,City,State,Item,Unit Price,Qty,Amount,Odometer,Driver Name,Unit\n1,${us(d0)},12:00,PILOT 1,DALLAS,TX,Diesel,3.50,100.0,350.00,,,4381\n2,${us(d0)},13:00,SHELL 9,MIAMI,FL,Diesel,3.50,100.0,350.00,,,4381\n3,${us(d0)},14:00,FLYING J,TULSA,OK,Diesel,3.40,90.0,306.00,,,4383\n4,${us(d0)},15:00,LOVES,TULSA,OK,Diesel,3.40,10.0,34.00,,,${n1}\n`;
  r = await boss.call('POST', '/api/fuel/import?name=week1.csv', Buffer.from(CARD('9999')), { ct: 'text/csv' });
  ok(r.s === 200 && r.j.ok && r.j.added === 4 && r.j.dupes === 0 && r.j.unmatched === 1 && r.j.batch && r.j.batch.name === 'week1.csv' && r.j.batch.provider === 'efs' && r.j.batch.from === d0, 'fuel import: a statement is read and stored (' + r.s + ' ' + JSON.stringify(r.j).slice(0, 120) + ')');
  const batch1 = r.j.batch.id;
  r = await boss.call('POST', '/api/fuel/import?name=week1.csv', Buffer.from(CARD('9999')), { ct: 'text/csv' }); ok(r.s === 200 && r.j.added === 0 && r.j.dupes === 4 && r.j.batch === null, 'fuel import: the same statement again adds nothing and is not listed twice');
  r = await boss.call('POST', '/api/fuel/import', Buffer.from(''), { ct: 'text/csv' }); ok(r.s === 400 && r.j.error === 'empty', 'fuel import: empty');
  r = await boss.call('POST', '/api/fuel/import', Buffer.from('a,b\n1,2\n'), { ct: 'text/csv' }); ok(r.s === 422 && r.j.error === 'columns', 'fuel import: a file that is not a fuel statement is refused');
  r = await boss.call('POST', '/api/fuel/import', { csv: 'x' }); ok(r.s === 400, 'fuel import: it takes the file as it is (a CSV body), not wrapped');
  r = await ned1.call('POST', '/api/fuel/import', Buffer.from(CARD('9999')), { ct: 'text/csv' }); ok(r.s === 403 && r.j.error === 'section', 'fuel import: no Invoices section');
  r = await rae1.call('POST', '/api/fuel/import', Buffer.from(CARD('9999')), { ct: 'text/csv' }); ok(r.s === 403 && r.j.error === 'ro', 'fuel import: read-only on Invoices cannot import');
  const MIA = `Card Number,Transaction Date,Transaction Time,Merchant Name,City,State,Item,Unit Price,Qty,Amount,Odometer,Driver Name,Unit\n7,${us(d0)},10:00,SHELL 2,TULSA,OK,Diesel,3.40,50.0,170.00,,,4383\n8,${us(d0)},11:00,SHELL 3,TULSA,OK,Diesel,3.40,50.0,170.00,,,4381\n9,${us(d0)},12:30,SHELL 4,TULSA,OK,Diesel,3.40,50.0,170.00,,,7777\n`;
  r = await mia1.call('POST', '/api/fuel/import?name=beta.csv', Buffer.from(MIA), { ct: 'text/csv' });
  ok(r.s === 200 && r.j.added === 1 && r.j.skipped === 2, 'fuel import: a member keeps only the trucks of her company (' + JSON.stringify(r.j).slice(0, 120) + ')');
  r = await boss.call('GET', '/api/fuel?from=' + d0 + '&to=' + d0);
  ok(r.s === 200 && r.j.n === 5 && r.j.nNomatch === 1 && r.j.rows.length === 3 && r.j.batches.length === 2, 'fuel: the analysis of the period (' + r.j.n + ' lines, ' + r.j.rows.length + ' units)');
  r = await mia1.call('GET', '/api/fuel?from=' + d0 + '&to=' + d0); ok(r.s === 200 && r.j.rows.length === 1 && r.j.rows[0].num === '4383' && r.j.n === 2 && r.j.nNomatch === 0, 'fuel: a member sees her trucks’ purchases only (the lines that match no truck are for people who see every company)');
  r = await ned1.call('GET', '/api/fuel?from=' + d0 + '&to=' + d0); ok(r.s === 403, 'fuel: no Invoices section');
  r = await boss.call('GET', '/api/fuel?from=' + d0 + '&to=' + d0 + '&format=csv'); ok(r.s === 200 && /^﻿Unit,Company,Fill-ups,Gallons/.test(r.b) && /4381,Alpha Freight,2,200,700/.test(r.b), 'fuel: CSV per truck');
  // the location check: Dallas is where the truck was, Miami is not
  HIST_POINTS = [{ time: d0 + 'T18:00:00Z', latitude: 32.80, longitude: -96.79 }];
  r = await boss.call('POST', '/api/fuel/check', {}); ok(r.s === 200 && r.j.checked === 2 && r.j.far === 1, 'fuel check: the cards’ cities against the truck’s GPS around the time (' + JSON.stringify(r.j) + ')');
  r = await boss.call('GET', '/api/fuel?from=' + d0 + '&to=' + d0); { const fl = r.j.flagged.find(x => x.city === 'MIAMI'); ok(fl && fl.flags.includes('far') && fl.far > 1000 && !r.j.flagged.some(x => x.city === 'DALLAS'), 'fuel check: the purchase far from the truck is flagged, the one next to it is not'); }
  r = await boss.call('POST', '/api/fuel/check', {}); ok(r.s === 200 && r.j.checked === 0, 'fuel check: a checked purchase is not checked again');
  r = await mia1.call('POST', '/api/fuel/check', {}); ok(r.s === 409 && r.j.error === 'nosam', 'fuel check: a member can only use the Samsara accounts she may see (' + r.s + ' ' + JSON.stringify(r.j) + ')');
  r = await boss.call('GET', '/api/fuel?from=' + d0 + '&to=' + d0 + '&format=csv&what=flagged'); ok(r.s === 200 && /MIAMI/.test(r.b) && /far/.test(r.b), 'fuel: CSV of the flagged purchases');
  r = await mia1.call('DELETE', '/api/fuel/batch/' + batch1); ok(r.s === 403, 'fuel: only someone who sees every company removes a statement');
  r = await boss.call('DELETE', '/api/fuel/batch/nothing'); ok(r.s === 400, 'fuel: a strange batch id');
  r = await boss.call('DELETE', '/api/fuel/batch/' + batch1); ok(r.s === 200 && r.j.removed === 4, 'fuel: a statement is removed with all its lines');
  r = await boss.call('GET', '/api/fuel?from=' + d0 + '&to=' + d0); ok(r.j.n === 1 && r.j.batches.length === 1 && r.j.rows[0].num === '4383', 'fuel: only her statement is left');
  r = await boss.call('GET', '/api/state'); ok(r.j.S.budget && r.j.S.budget.all === 1000 && !('fuel_tx' in r.j.DB), 'the budget travels with the settings; the fuel lines stay on the server');

  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
