'use strict';
// The weekly PTI report for all companies: its PDF, the Telegram message (with a topic id), the on/off switch, the Sunday schedule. Fake Telegram API (no network).
const SENT = []; const realFetch = global.fetch;
global.fetch = async (u, o) => {
  const url = String(u);
  if (url.startsWith('https://api.telegram.org/bot')) {
    const m = url.split('/').pop(); let b = {};
    if (o && typeof o.body === 'string') b = JSON.parse(o.body); else if (o && o.body && typeof o.body.entries === 'function') { for (const [k, v] of o.body.entries()) b[k] = typeof v === 'string' ? v : { name: v.name, size: v.size }; }
    SENT.push({ m, b });
    const res = m === 'getMe' ? { ok: true, result: { username: 'testbot', id: 7 } } : m === 'sendMessage' ? { ok: true, result: { message_id: 900 + SENT.length, chat: { id: b.chat_id } } } : { ok: true, result: true };
    return { json: async () => res };
  }
  return realFetch(u, o);
};
(async () => {
  const H = await require('./_h').boot(54361, { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_WEBHOOK_SECRET: 'hooksecret-hooksecret-1234567890' }), { ok, sleep } = H;
  const TG = require('../lib/telegram'), PR = require('../lib/ptirep');
  const boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner signs in');

  /* the PDF itself */
  const mk = (n, dn) => Array.from({ length: n }, (_, i) => ({ num: String(4000 + i), driver: 'Driver ' + i, done: i < dn, rem: i % 3, remTxt: '12/14 9:00 AM', sentTxt: '12/15 10:20 AM', by: 'Mia', n: 2, files: i % 2 ? ['12/12  3 videos, 2 photos/files · 9:41 AM - 10:15 AM', '12/13  1 video · 8:02 AM'] : [] }));
  const rep = { wk: '2026-12-06', period: 'Dec 6 - Dec 12, 2026', made: '12/13/2026 9:00 AM CST', byDay: [0, 3, 5, 2, 1, 0, 0], why: [['No reminder yet', 4], ['1 reminder', 3], ['3 or more reminders', 2]], cos: [{ id: 'c1', name: 'Alpha Freight', color: '#3b82f6', rows: mk(40, 30) }, { id: 'c2', name: 'Beta Haul & Sons', color: '#16a34a', rows: mk(6, 6) }] };
  const pdf = PR.build(rep); ok(Buffer.from(pdf).slice(0, 5).toString() === '%PDF-' && pdf.length > 3000, 'a real PDF is made');
  const tx = PR.text(rep, s => String(s).replace(/&/g, '&amp;')); ok(/Alpha Freight/.test(tx) && /Beta Haul &amp; Sons/.test(tx) && /36 \/ 46/.test(tx) && tx.indexOf('Alpha Freight') < tx.indexOf('Beta Haul'), 'the message: totals and every company, worst first');
  ok(PR.tot([]).p === 0 && PR.build({ ...rep, cos: [] }).length > 500, 'no units: still a valid file');

  /* units the bot skipped because their status counts as OFF (In Shop, Out of Service): named in the chart, in a list, in the company table and in the message */
  const row = (num, o) => ({ num, driver: 'D' + num, done: false, rem: 0, remTxt: '', sentTxt: '', by: '', n: 0, files: [], off: '', ...o });
  const rep2 = { wk: '2026-12-13', period: 'Dec 13 - Dec 19, 2026', made: '12/19/2026 9:00 AM CST', byDay: [0, 0, 0, 0, 0, 0, 0], why: [['Not reminded - In Shop', 1], ['Not reminded - Out of Service', 1], ['2 reminders', 1]],
    off: [{ num: '4010', driver: 'D4010', company: 'Alpha Freight', status: 'In Shop' }, { num: '4015', driver: 'D4015', company: 'Beta Haul', status: 'Out of Service' }],
    cos: [{ id: 'c1', name: 'Alpha Freight', color: '#3b82f6', rows: [row('4010', { off: 'In Shop' }), row('4011', { rem: 2, remTxt: '12/14 9:00 AM, 12/15 9:00 AM', off: 'In Shop' })] }, { id: 'c2', name: 'Beta Haul', color: '#16a34a', rows: [row('4015', { off: 'Out of Service' })] }] };
  const raw = PR.build(rep2).toString('latin1'), cnt = (t, w) => t.split(w).length - 1;
  ok(cnt(raw, '(Units that were not reminded) Tj') === 1 && /these 2 units got no reminder/.test(raw), 'the PDF has the list "Units that were not reminded" and says how many');
  ok(cnt(raw, '(Not reminded - In Shop) Tj') === 2 && cnt(raw, '(Not reminded - Out of Service) Tj') === 2, 'the status is the reason: in the chart and in the company table (In Shop, Out of Service)');
  ok(cnt(raw, '(4010) Tj') >= 2 && cnt(raw, '(4015) Tj') >= 2 && cnt(raw, '(In Shop) Tj') === 1 && cnt(raw, '(Out of Service) Tj') === 1 && cnt(raw, '(COMPANY) Tj') === 1, 'the list names each unit with its status and its company');
  ok(cnt(raw, 'Its status is counted as OFF') === 2, 'only a unit with no reminder gets the OFF line (not 4011, which was reminded)');
  const raw1 = PR.build({ ...rep2, off: [], why: [['2 reminders', 1]] }).toString('latin1'); ok(!/Units that were not reminded/.test(raw1), 'no such unit: no such list');
  const tx2 = PR.text(rep2, s => String(s).replace(/&/g, '&amp;')); ok(/Not reminded<\/b> \(status counted as OFF\): 4010 \(In Shop\), 4015 \(Out of Service\)/.test(tx2), 'the message lists them too');
  ok(!/Not reminded/.test(PR.text({ ...rep2, off: [] }, String)), 'no such unit: no such line in the message');

  /* settings: only valid values are saved */
  const save = v => boss.call('POST', '/api/sync', { kv: { tg: v } });
  r = await save({ work: '-1001001', ptiRepOn: true, ptiRepGrp: 'abc' }); ok(r.s === 400, 'a bad group id is refused');
  r = await save({ work: '-1001001', ptiRepOn: 'yes', ptiRepGrp: '-100555555' }); ok(r.s === 400, 'the switch must be on or off');
  r = await save({ work: '-1001001', ptiRepOn: true, ptiRepGrp: '-100555555', ptiRepTopic: 'x' }); ok(r.s === 400, 'a topic id is digits only');
  r = await save({ work: '-1001001', ptiRepOn: true, ptiRepGrp: '-100555555', ptiRepTopic: '77', ptiRepTime: '25:00' }); ok(r.s === 400, 'a bad time is refused');
  r = await boss.call('POST', '/api/tg/pti-report-now', {}); ok(r.s === 400 && r.j.error === 'no_group', 'send-now without a group says so');

  /* data: two companies, units that signed up for PTI */
  r = await boss.call('POST', '/api/sync', { kv: { stat: [{ id: 's1', n: 'Active', w: true }], comps: [{ id: 'c1', n: 'Alpha Freight', c: '#3b82f6' }, { id: 'c2', n: 'Beta Haul', c: '#16a34a' }] } }); ok(r.s === 200, 'companies saved');
  r = await boss.call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: 't1', d: { id: 't1', num: '4381', company: 'c1', status: 's1', tg: '-1002001' } }, { c: 'trucks', id: 't2', d: { id: 't2', num: '4382', company: 'c2', status: 's1', tg: '-1002002' } }] }); ok(r.s === 200, 'units saved');
  r = await save({ work: '-1001001', ptiRepOn: true, ptiRepGrp: '-100555555', ptiRepTopic: '77', ptiRepTime: '09:00' }); ok(r.s === 200, 'valid settings are saved');

  /* the data: In Shop / Out of Service units are skipped by the bot, so the week report says why they got no reminder */
  r = await boss.call('POST', '/api/sync', { kv: { stat: [{ id: 's1', n: 'Active', w: true }, { id: 's2', n: 'In Shop', w: false }, { id: 's3', n: 'Out of Service', w: false }], ptiOff: ['s2', 's3'] }, upserts: [{ c: 'trucks', id: 't3', d: { id: 't3', num: '4383', company: 'c1', status: 's2', tg: '-1002003' } }, { c: 'trucks', id: 't4', d: { id: 't4', num: '4384', company: 'c2', status: 's3', tg: '-1002004' } }] }); ok(r.s === 200, 'two more units: one In Shop, one Out of Service');
  { const X0 = await TG.botFor('main'), wkR = new Date(Date.parse(X0.pti.weekOf(new Date().toISOString().slice(0, 10)) + 'T12:00:00Z') - 7 * 864e5).toISOString().slice(0, 10), rp = await X0.pti.weekReport(wkR);
    ok(JSON.stringify(rp.off.map(o => [o.num, o.status, o.company])) === JSON.stringify([['4383', 'In Shop', 'Alpha Freight'], ['4384', 'Out of Service', 'Beta Haul']]), 'week report: the units that were not reminded, with status and company');
    ok(JSON.stringify(rp.why) === JSON.stringify([['No reminder yet', 2], ['Not reminded - In Shop', 1], ['Not reminded - Out of Service', 1]]), 'week report: the reminder chart splits "no reminder yet" from the status reasons');
    ok(rp.cos.flatMap(c => c.rows).filter(x => x.off).length === 2 && PR.build(rp).length > 3000, 'week report: the rows carry the status and a PDF is made'); }

  /* send now: text + PDF, both into the topic */
  SENT.length = 0; r = await boss.call('POST', '/api/tg/pti-report-now', {}); await sleep(200);
  const msg = SENT.find(x => x.m === 'sendMessage' && String(x.b.chat_id) === '-100555555'), doc = SENT.find(x => x.m === 'sendDocument' && String(x.b.chat_id) === '-100555555');
  ok(r.s === 200 && r.j.ok, 'send-now works'); ok(msg && +msg.b.message_thread_id === 77 && /PTI weekly report/.test(msg.b.text) && /Alpha Freight/.test(msg.b.text) && /Beta Haul/.test(msg.b.text), 'the text goes to the topic and lists both companies');
  ok(msg && /Not reminded<\/b> \(status counted as OFF\): 4383 \(In Shop\), 4384 \(Out of Service\)/.test(msg.b.text), 'the text names the units that were not reminded (In Shop, Out of Service)');
  ok(doc && String(doc.b.message_thread_id) === '77' && /\.pdf$/.test(doc.b.document.name) && doc.b.document.size > 2000, 'the PDF goes to the same topic');
  r = await save({ work: '-1001001', ptiRepOn: true, ptiRepGrp: '-100555555', ptiRepTime: '09:00' }); SENT.length = 0; await boss.call('POST', '/api/tg/pti-report-now', {}); await sleep(200);
  ok(SENT.find(x => x.m === 'sendMessage' && x.b.chat_id === '-100555555') && !SENT.find(x => x.m === 'sendMessage' && x.b.message_thread_id), 'no topic id: a plain group message');

  /* the schedule: Sundays at the set time, once, only when on */
  const X = await TG.botFor('main'), DB = {}, S = {}; S.tg = { ptiRepOn: true, ptiRepGrp: '-100555555', ptiRepTime: '09:00' };
  const SUN = '2026-12-20', MON = '2026-12-21'; let st = {};
  SENT.length = 0;
  ok(!(await TG.tickPtiRep(X, DB, S, { date: MON, hm: '10:00' }, st)) && !SENT.length, 'not on Monday');
  ok(!(await TG.tickPtiRep(X, DB, S, { date: SUN, hm: '08:59' }, st)) && !SENT.length, 'not before the set time');
  ok(await TG.tickPtiRep(X, DB, S, { date: SUN, hm: '09:00' }, st) && SENT.some(x => x.m === 'sendDocument') && st.ptiRep === SUN, 'Sunday at the set time: sent and remembered');
  SENT.length = 0; ok(!(await TG.tickPtiRep(X, DB, S, { date: SUN, hm: '09:05' }, st)) && !SENT.length, 'only once that day');
  S.tg.ptiRepOn = false; ok(!(await TG.tickPtiRep(X, DB, S, { date: '2026-12-27', hm: '10:00' }, {})) && !SENT.length, 'switched off: nothing is sent');
  await H.finish();
})().catch(e => { console.error(e); process.exit(1); });
