'use strict';
// "Needs attention" — ONE rule. The Telegram morning summary and /alerts (lib/telegram.js compute) must follow the same rule as the site's bell, Alerts page and Today:
// PM, cab card, documents, driver license and medical card; the same lead time (Settings → "Due soon"); archived units left out.
const { compute } = require('../lib/telegram.js');
let n = 0; const errs = []; const ok = (c, m) => { n++; if (!c) { errs.push(m); console.log('  FAIL', m); } };
const T = '2026-12-15', day = k => new Date(Date.parse(T + 'T00:00:00Z') + k * 864e5).toISOString().slice(0, 10);
const fleet = () => ({ trucks: [{ id: 't1', num: '101' }, { id: 't2', num: '202' }], trailers: [{ id: 'l1', num: 'L-1' }], docs: [], drivers: [], plans: [], issues: [] });

{ const c = compute(fleet(), {}, T); ok(c.over.length === 0 && c.soon.length === 0 && c.cant.length === 0 && c.issues.length === 0, 'an empty list of problems: nothing needs attention'); }
{ // documents: expired = overdue, within the lead time = coming up, far away or without a date = nothing
  const DB = fleet(); DB.docs.push({ id: 'a', kind: 'truck', uid: 't1', type: 'reg', exp: day(-3) }, { id: 'b', kind: 'trailer', uid: 'l1', type: 'ins', title: 'Cargo policy', exp: day(5) },
    { id: 'c', kind: 'truck', uid: 't2', type: 'ann', exp: day(200) }, { id: 'd', kind: 'truck', uid: 't2', type: 'perm' }, { id: 'e', kind: 'truck', uid: 't2', type: 'ins', exp: day(0) });
  const c = compute(DB, {}, T);
  ok(c.over.length === 1 && c.over[0] === '101: Registration (expired 3 d ago)', 'an expired document is overdue, with the same words as the site: ' + c.over);
  ok(c.soon.length === 2 && c.soon.includes('L-1: Cargo policy (in 5 d)') && c.soon.includes('202: Insurance (expires today)'), 'a document due soon (a trailer one too) is coming up; today says "expires today": ' + c.soon);
}
{ // the lead time is ONE setting (kv pmWarn.days, default 30) and the edge is "inside the lead time", not "outside"
  const DB = fleet(); DB.docs.push({ id: 'a', kind: 'truck', uid: 't1', type: 'reg', exp: day(30) }, { id: 'b', kind: 'truck', uid: 't1', type: 'ins', exp: day(31) });
  let c = compute(DB, {}, T); ok(c.soon.length === 1 && /Registration/.test(c.soon[0]), 'default lead time is 30 days: day 30 is in, day 31 is out');
  c = compute(DB, { pmWarn: { mi: 5000, days: 45 } }, T); ok(c.soon.length === 2, 'a longer lead time (45 days) brings the second one in');
  c = compute(DB, { pmWarn: { mi: 5000, days: 7 } }, T); ok(c.soon.length === 0, 'a shorter lead time (7 days) takes both out');
  c = compute(DB, { pmWarn: { mi: 5000, days: 'x' } }, T); ok(c.soon.length === 1, 'a broken setting falls back to 30 days');
}
{ // driver license and medical card
  const DB = fleet(); DB.drivers.push({ id: 'v1', name: 'Sam Lic', lic: day(-1), med: day(400) }, { id: 'v2', name: 'Mia Med', lic: day(300), med: day(10) }, { id: 'v3', name: 'No Dates' }, { id: 'v4', lic: day(0) });
  const c = compute(DB, {}, T);
  ok(c.over.length === 1 && c.over[0] === 'Sam Lic: driver license expired 1 d ago', 'driver license expired: ' + c.over);
  ok(c.soon.length === 2 && c.soon.includes('Mia Med: medical card in 10 d') && c.soon.includes('?: driver license expires today'), 'medical card due soon; a driver without a name is shown as "?": ' + c.soon);
}
{ // cab card: follows the "hide this field" switch of Settings → Fields (hidden by default)
  const DB = fleet(); DB.trucks[0].cab = day(-2); DB.trucks[1].cab = day(12);
  let c = compute(DB, {}, T); ok(c.over.length === 0 && c.soon.length === 0, 'the cab card field is hidden by default: no alert');
  c = compute(DB, { hideF: { tr: [] } }, T); ok(c.over.length === 1 && /^101: cab card expired 2 d ago$/.test(c.over[0]) && c.soon.length === 1 && /^202: cab card in 12 d$/.test(c.soon[0]), 'switched on: overdue and coming up: ' + c.over.concat(c.soon));
}
{ // PM plans: miles and days, the same lead time for days
  const DB = fleet(); DB.trucks[0].miles = 130000; DB.trucks[1].miles = 100000;
  DB.plans.push({ id: 'p1', truck: 't1', name: 'Oil', lastMi: 100000, everyMi: 25000 }, { id: 'p2', truck: 't2', name: 'Grease', lastDate: day(-170), everyDays: 180 }, { id: 'p3', truck: 't2', name: 'Fine', lastMi: 99000, everyMi: 25000 });
  const c = compute(DB, {}, T);
  ok(c.over.length === 1 && /^101: Oil \(over by 5,000 mi\)$/.test(c.over[0]), 'PM over by miles: ' + c.over);
  ok(c.soon.length === 1 && /^202: Grease \(in 10 d\)$/.test(c.soon[0]), 'PM due by days: ' + c.soon);
}
{ // archived units, and units that are not there any more, are left out of everything
  const DB = fleet(); DB.trucks[0].archived = true; DB.trailers[0].archived = true; DB.trucks[0].cab = day(-1);
  DB.docs.push({ id: 'a', kind: 'truck', uid: 't1', type: 'reg', exp: day(-3) }, { id: 'b', kind: 'trailer', uid: 'l1', type: 'ins', exp: day(5) }, { id: 'c', kind: 'truck', uid: 'gone', type: 'ins', exp: day(-9) });
  DB.plans.push({ id: 'p1', truck: 't1', name: 'Oil', lastMi: 1, everyMi: 10 });
  const c = compute(DB, { hideF: { tr: [] } }, T); ok(c.over.length === 0 && c.soon.length === 0, 'archived trucks and trailers, and documents of a deleted unit, are not alerts: ' + c.over.concat(c.soon));
}
{ // "can't work" statuses and top-priority open issues are still reported
  const DB = fleet(); DB.trucks[1].status = 's9'; DB.issues.push({ id: 'i1', title: 'Brakes', pr: 'p1', status: 'open' }, { id: 'i2', title: 'Done', pr: 'p1', status: 'closed' }, { id: 'i3', title: 'Low', pr: 'p3', status: 'open' });
  const c = compute(DB, { stat: [{ id: 's9', n: 'Down', w: false }], prio: [{ id: 'p1', n: 'High' }, { id: 'p3', n: 'Low' }] }, T);
  ok(c.cant.length === 1 && c.cant[0] === '202: Down', 'a truck that cannot work is listed');
  ok(c.issues.length === 1 && /^Brakes/.test(c.issues[0]), 'only open issues of the top priority are listed: ' + c.issues);
}
console.log(errs.length ? `\n${errs.length} FAILED of ${n}` : `\nALL ${n} ATTN CHECKS PASSED`);
process.exit(errs.length ? 1 : 0);
