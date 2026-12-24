'use strict';
// The weekly PTI report: its PDF, the Telegram message (with a topic id), the on/off switch, the Sunday schedule, and the list of reports (all companies together, or one company on its own, each to its own group). Fake Telegram API (no network).
const { JSDOM, VirtualConsole } = require('jsdom');
process.env.PTI_REP_GAP_MS = '0';   // no pause between two reports to one group here (a test sets it where it checks the pause)
const SENT = [], FAIL = new Set(), FAILDOC = new Set(), RATE = new Map(); const realFetch = global.fetch;   // FAIL: chats for which the fake Telegram answers with an error; FAILDOC: chats where only the PDF is refused; RATE: chat -> how many times it says "too many requests"
global.fetch = async (u, o) => {
  const url = String(u);
  if (url.startsWith('https://api.telegram.org/bot')) {
    const m = url.split('/').pop(); let b = {};
    if (o && typeof o.body === 'string') b = JSON.parse(o.body); else if (o && o.body && typeof o.body.entries === 'function') { for (const [k, v] of o.body.entries()) b[k] = typeof v === 'string' ? v : { name: v.name, size: v.size }; }
    SENT.push({ m, b, at: Date.now() });
    let res = m === 'getMe' ? { ok: true, result: { username: 'testbot', id: 7 } } : m === 'sendMessage' ? { ok: true, result: { message_id: 900 + SENT.length, chat: { id: b.chat_id } } } : { ok: true, result: true };
    if (m === 'sendMessage' || m === 'sendDocument') { const c = String(b.chat_id);
      if (FAIL.has(c)) res = { ok: false, error_code: 400, description: 'Bad Request: chat not found' };
      else if ((RATE.get(c) || 0) > 0) { RATE.set(c, RATE.get(c) - 1); res = { ok: false, error_code: 429, description: 'Too Many Requests: retry after 1', parameters: { retry_after: 1 } }; }
      else if (m === 'sendDocument' && FAILDOC.has(c)) res = { ok: false, error_code: 400, description: 'Bad Request: file upload failed' }; }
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

  /* what the report says about a unit that got no reminder: only what is known (the status on the days the bot ran, Telegram's answer, the group type) */
  const row = (num, o) => ({ num, driver: 'D' + num, done: false, rem: 0, remTxt: '', sentTxt: '', by: '', n: 0, files: [], stat: 'Active', nis: '', grp: 'super', err: '', errAt: '', k: '', skip: [], skSt: '', days: [], ...o });
  const SK = { skip: ['12/13', '12/14'], skSt: 'In Shop', days: [['12/13', 'In Shop'], ['12/14', 'In Shop']] };
  const rep2 = { wk: '2026-12-13', period: 'Dec 13 - Dec 19, 2026', made: '12/19/2026 9:00 AM CST', byDay: [0, 0, 0, 0, 0, 0, 0], ran: ['12/13', '12/14'],
    why: [['No reminder yet', 1], ['Reminder not delivered', 1], ['Not reminded - In Shop', 2], ['Not reminded - Out of Service', 1], ['2 reminders', 1]],
    nis: [{ num: '4010', driver: 'D4010', company: 'Alpha Freight', stat: 'In Shop', kind: 'off', rem: 0 }, { num: '4011', driver: 'D4011', company: 'Alpha Freight', stat: 'In Shop', kind: 'off', rem: 2 }, { num: '4015', driver: 'D4015', company: 'Beta Haul', stat: 'Out of Service', kind: 'off', rem: 0 }],
    cos: [{ id: 'c1', name: 'Alpha Freight', color: '#3b82f6', rows: [row('4010', { nis: 'off', stat: 'In Shop', k: 'Not reminded - In Shop' }), row('4011', { nis: 'off', stat: 'In Shop', rem: 2, remTxt: '12/14 9:00 AM, 12/15 9:00 AM' }),
      row('4012', { ...SK, k: 'Not reminded - In Shop' }), row('4013', { err: 'Bad Request: group chat was upgraded to a supergroup chat (new group id -1001234567890)', errAt: '2026-12-15 09:00', grp: 'basic', k: 'Reminder not delivered' }),
      row('4014', { days: [['12/13', 'Active'], ['12/14', 'Active']], grp: 'basic', k: 'No reminder yet' })] }, { id: 'c2', name: 'Beta Haul', color: '#16a34a', rows: [row('4015', { nis: 'off', stat: 'Out of Service', k: 'Not reminded - Out of Service' })] }] };
  { const w = (n, c = 0) => PR.why(rep2.cos[c].rows.find(x => x.num === n), rep2);
    const a = w('4012'); ok(a.head === 'Not reminded - In Shop' && a.tone === 'amb' && /^Skipped on 12\/13, 12\/14: its status was In Shop, which is counted as OFF/.test(a.lines[0]) && /Status today: Active/.test(a.lines[1]), 'a unit skipped on the days the bot ran: the status it had then, and the status today');
    const b = w('4013'); ok(b.head === 'Reminder not delivered' && b.tone === 'red' && /^Telegram answered: Bad Request: group chat was upgraded to a supergroup chat.*\(12\/15 9:00 AM\)$/.test(b.lines[0]) && /ordinary group, not a supergroup/.test(b.lines[1]), "Telegram's own answer is shown with the time, and the group type");
    const c = w('4014'); ok(c.head === 'No reminder recorded' && c.lines[0] === 'No reminder was saved for this unit this week.' && /^The bot reminded other units on 12\/13, 12\/14\.$/.test(c.lines[1]) && c.lines[2] === 'Status on those days - 12/13, 12/14: Active' && /ordinary group/.test(c.lines[3]), 'no reminder and nothing else known: says exactly that, with the status on the days the bot ran');
    const d = w('4010'); ok(d.head === 'Not reminded - In Shop' && /^Its status today is In Shop \(counted as OFF\), the bot skips it\.$/.test(d.lines[0]), 'in service today: no history known, the status today is the reason');
    const e = w('4011'); ok(e.head === '' && JSON.stringify(e.lines) === JSON.stringify(['Status today: In Shop (not in service)']), 'a unit that was reminded but is not in service now only gets the status line');
    { const p = PR.why(row('4017', { cnt: 1, need: 2, nxt: 'Wednesday', nf: 3, days: [['12/13', 'Active'], ['12/14', 'Active']] }), rep2);
      ok(p.head === 'No reminder recorded' && p.lines[0] === 'No reminder was saved for this unit this week.' && p.lines[1] === 'Accepted 1 of 2 PTIs this week; the next one is asked from Wednesday, so the bot waits.' && p.lines[2] === 'The driver sent 3 files this week; none was accepted as a PTI yet.', 'a unit that sent some PTIs and is waiting for the next one says so (it is not "nothing"): ' + JSON.stringify(p.lines));
      ok(PR.why(row('4018', { nf: 1 }), rep2).lines[1] === 'The driver sent 1 file this week; it was not accepted as a PTI yet.', 'one file: singular'); }
    ok(PR.why(row('4016'), { ran: [] }).lines.slice(0, 2).join('|') === 'No reminder was saved for this unit this week.|The bot has not reminded any unit yet this week.', 'before the bot has reminded anyone this week it says so'); }
  const raw = PR.build(rep2).toString('latin1'), cnt = (t, w) => t.split(w).length - 1;
  ok(cnt(raw, '(Units not in service) Tj') === 1 && /These 3 units have a status that is counted as OFF/.test(raw), 'the PDF has the list "Units not in service" and says how many');
  ok(cnt(raw, '(skipped) Tj') === 2, 'the list says which of them the bot skipped (no reminder)');
  ok(cnt(raw, '(Not reminded - In Shop) Tj') === 3 && cnt(raw, '(Not reminded - Out of Service) Tj') === 2, 'the chart and the company table name the status of a unit that was not reminded');
  ok(cnt(raw, '(Reminder not delivered) Tj') === 2 && cnt(raw, '(No reminder recorded) Tj') === 1, 'a refused reminder and "nothing recorded" are told apart');
  ok(/Skipped on 12\/13, 12\/14: its status was In Shop/.test(raw) && /Telegram answered: Bad Request: group chat was upgraded/.test(raw), 'the facts are printed in the table');
  ok(/Status today: In Shop \\\(not in service\\\)/.test(raw) && cnt(raw, '(Status today: Active) Tj') === 1, 'a reminded unit that is not in service now is marked; a unit that is Active today says so');
  const raw1 = PR.build({ ...rep2, nis: [] }).toString('latin1'); ok(!/Units not in service/.test(raw1), 'no such unit: no such list');
  const tx2 = PR.text(rep2, s => String(s).replace(/&/g, '&amp;')); ok(/Not in service<\/b>: 4010 \(In Shop\), 4011 \(In Shop\), 4015 \(Out of Service\)/.test(tx2) && /No reminder reached<\/b>: 4013, 4014 \(/.test(tx2) && !/4012/.test(tx2.split('No reminder reached')[1] || ''), 'the message lists the units not in service and the ones no reminder reached (not the ones skipped for their status)');
  ok(!/Not in service/.test(PR.text({ ...rep2, nis: [] }, String)), 'no such unit: no such line in the message');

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

  /* the data: the bot skips In Shop / Out of Service units; the log of status changes tells what status a unit had on the days the bot ran */
  r = await boss.call('POST', '/api/sync', { kv: { stat: [{ id: 's1', n: 'Active', w: true }, { id: 's2', n: 'In Shop', w: false }, { id: 's3', n: 'Out of Service', w: false }], ptiOff: ['s2', 's3'] }, upserts: [
    { c: 'trucks', id: 't3', d: { id: 't3', num: '4383', company: 'c1', status: 's2', tg: '-1002003' } }, { c: 'trucks', id: 't4', d: { id: 't4', num: '4384', company: 'c2', status: 's3', tg: '-1002004' } },
    { c: 'trucks', id: 't5', d: { id: 't5', num: '4385', company: 'c1', status: 's1', tg: '-1002005' } }, { c: 'trucks', id: 't6', d: { id: 't6', num: '4386', company: 'c2', status: 's1', tg: '-4001234' } }, { c: 'trucks', id: 't7', d: { id: 't7', num: '4387', company: 'c1', status: 's1', tg: '-1002007' } }] }); ok(r.s === 200, 'more units: In Shop, Out of Service, one that was In Shop earlier, one in an ordinary group, one Telegram refused');
  const X0 = await TG.botFor('main'), todayCT = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()), wkR = new Date(Date.parse(X0.pti.weekOf(todayCT) + 'T12:00:00Z') - 7 * 864e5).toISOString().slice(0, 10), d1 = wkR, d2 = new Date(Date.parse(wkR + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10);
  const owner = (await H.q("SELECT id FROM users LIMIT 1")).rows[0];
  const aud = (at, tid, from, to) => H.q("INSERT INTO audit(ws,user_id,action,target,detail,ip,at) VALUES('main',$1,'sync',NULL,$2,'1.1.1.1',$3)", [owner.id, JSON.stringify({ chg: { ['trucks/' + tid]: [['status', from, to]] } }), at]);
  await aud(new Date(Date.parse(wkR + 'T00:00:00Z') - 3 * 864e5).toISOString(), 't5', 's1', 's2');   // 4385 went In Shop before the week ...
  await aud(new Date(Date.parse(d2 + 'T18:00:00Z')).toISOString(), 't5', 's2', 's1');               // ... and came back at noon on the second day the bot ran (after its 9:00 reminders)
  await aud(new Date(Date.parse(d2 + 'T20:00:00Z')).toISOString(), 't4', 's1', 's3');               // 4384 was Active when the bot ran and went Out of Service in the afternoon of the second day
  await X0.pti._withState(async st => { st.weeks[wkR] = { t1: { rem: [d1, d2], remAt: { [d1]: '09:00', [d2]: '09:00' } }, t2: { rem: [d1, d2], remAt: { [d1]: '09:00', [d2]: '09:01' } }, t7: { err: 'Bad Request: have no rights to send a message', errAt: d2 + ' 09:00' }, t6: { cnt: 1, need: 2, lastAcc: d2, media: [[Math.floor(Date.parse(d2 + 'T15:00:00Z') / 1000), 'v', 101], [Math.floor(Date.parse(d2 + 'T15:05:00Z') / 1000), 'p', 102]] } }; });
  { const rp = await X0.pti.weekReport(wkR), rows = rp.cos.flatMap(c => c.rows), by = n => rows.find(x => x.num === n);
    ok(JSON.stringify(rp.ran) === JSON.stringify([d1.slice(5).replace('-', '/'), d2.slice(5).replace('-', '/')]), 'week report: the days the bot really reminded someone');
    ok(JSON.stringify(rp.nis.map(o => [o.num, o.stat, o.company, o.kind, o.rem])) === JSON.stringify([['4383', 'In Shop', 'Alpha Freight', 'off', 0], ['4384', 'Out of Service', 'Beta Haul', 'off', 0]]), 'week report: the units not in service today, with status, company and reminders');
    ok(JSON.stringify(rp.why) === JSON.stringify([['No reminder yet', 2], ['Reminder not delivered', 1], ['Not reminded - In Shop', 2], ['2 reminders', 2]]), 'week report: the chart splits what is known (status, Telegram refused) from "no reminder yet": ' + JSON.stringify(rp.why));
    const t5 = by('4385'); ok(t5.k === 'Not reminded - In Shop' && JSON.stringify(t5.skip) === JSON.stringify(rp.ran) && t5.skSt === 'In Shop' && t5.stat === 'Active' && t5.nis === '' && t5.days.length === 2, 'a unit that is Active today but was In Shop on the days the bot ran: skipped, the status then is read from the log: ' + JSON.stringify(t5));
    const t6 = by('4386'); ok(t6.k === 'No reminder yet' && t6.grp === 'basic' && t6.skip.length === 0 && t6.days.every(x => x[1] === 'Active'), 'an Active unit in an ordinary group that nobody reminded: nothing skipped, status Active on those days, group not a supergroup');
    ok(t6.cnt === 1 && t6.need === 2 && t6.nxt === 'Wednesday' && t6.nf === 2 && by('4385').cnt === 0 && by('4385').nf === 0, 'the row carries what the unit did: 1 of 2 PTIs accepted (the next is asked from Wednesday) and the 2 files it sent: ' + JSON.stringify([t6.cnt, t6.need, t6.nxt, t6.nf]));
    const t7 = by('4387'); ok(t7.k === 'Reminder not delivered' && /no rights to send/.test(t7.err) && t7.errAt === d2 + ' 09:00', "Telegram's refusal is carried to the row");
    const t4 = by('4384'); ok(t4.nis === 'off' && t4.stat === 'Out of Service' && t4.k === 'No reminder yet' && t4.skip.length === 0 && t4.days.length === 2 && t4.days.every(x => x[1] === 'Active'), 'a unit that is Out of Service today but was Active when the bot ran was NOT skipped for its status: no "Not reminded - Out of Service" for it: ' + JSON.stringify([t4.k, t4.skip, t4.days]));
    { const w4 = PR.why(t4, rp); ok(w4.head === 'No reminder recorded' && w4.lines.includes('Status today: Out of Service (not in service)') && w4.lines.some(l => /^Status on those days - .*: Active$/.test(l)), 'its words: nothing recorded, Active on those days, Out of Service today: ' + JSON.stringify(w4.lines)); }
    const t3 = by('4383'); ok(t3.k === 'Not reminded - In Shop' && t3.skip.length === 2 && t3.nis === 'off', 'a unit that is In Shop now and has no history is In Shop on those days too (its own status holds)');
    const pdf = PR.build(rp).toString('latin1'); ok(pdf.length > 3000 && /Skipped on /.test(pdf) && /Telegram answered: Bad Request: have no rights/.test(pdf) && /Units not in service/.test(pdf), 'a PDF is made from the real report');
    const wf = await X0.pti.noRemFacts(wkR); ok(wf.u.t5 && wf.u.t5.skip.length === 2 && !wf.u.t1 && !wf.u.t2, 'the facts: only units without a reminder'); }
  r = await boss.call('GET', '/api/pti/why?wk=' + wkR); ok(r.s === 200 && r.j.u.t5 && r.j.u.t5.skip.length === 2 && r.j.ran.length === 2, 'the site can ask for the facts of a week');
  r = await boss.call('GET', '/api/pti/why?wk=nope'); ok(r.s === 400, 'a bad week is refused');

  /* send now: text + PDF, both into the topic */
  SENT.length = 0; r = await boss.call('POST', '/api/tg/pti-report-now', {}); await sleep(200);
  const msg = SENT.find(x => x.m === 'sendMessage' && String(x.b.chat_id) === '-100555555'), doc = SENT.find(x => x.m === 'sendDocument' && String(x.b.chat_id) === '-100555555');
  ok(r.s === 200 && r.j.ok, 'send-now works'); ok(msg && +msg.b.message_thread_id === 77 && /PTI weekly report/.test(msg.b.text) && /Alpha Freight/.test(msg.b.text) && /Beta Haul/.test(msg.b.text), 'the text goes to the topic and lists both companies');
  ok(msg && /Not in service<\/b>: 4383 \(In Shop\), 4384 \(Out of Service\)/.test(msg.b.text) && /No reminder reached<\/b>: 4387, 4386/.test(msg.b.text), 'the text names the units not in service and the ones no reminder reached: ' + JSON.stringify(msg && msg.b.text));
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

  /* ================= "Weekly PTI report": every row is one report - all companies together, or one company on its own ================= */
  const escH = s => String(s).replace(/&/g, '&amp;');
  { const T = PR.targets;
    ok(JSON.stringify(T({})) === '[]' && JSON.stringify(T(undefined)) === '[]', 'no setting: no report goes anywhere');
    ok(JSON.stringify(T({ ptiRepGrp: '-100555555', ptiRepTopic: '77' })) === JSON.stringify([{ id: 'all', co: 'all', grp: '-100555555', topic: '77', on: true }]), 'the old setting (one group, all companies) counts as one report: All companies');
    ok(JSON.stringify(T({ ptiRepGrp: '-100555555', ptiRepTo: [] })) === '[]', 'a list of reports, even an empty one, replaces the old setting');
    const L = T({ ptiRepTo: [{ id: 'a', co: 'c1', grp: '-1001', topic: '5', on: false }, { id: 'b', co: 'c2', grp: '' }, { id: 'c', grp: '-1002' }, null, { id: 'd', co: 'all', grp: '-1003', on: true }] });
    ok(L.length === 3 && L[0].on === false && L[0].topic === '5' && L[1].id === 'c' && L[1].co === 'all' && L[1].on === true && L[1].topic === '' && !L.some(x => x.id === 'b'), 'rows without a group are left out; a row without a company means all; a row is on unless it says off'); }
  ok(PR.fileName({ wk: '2026-12-06', only: '', cos: [] }) === 'PTI-report-all-2026-12-06.pdf' && PR.fileName({ wk: '2026-12-06', only: 'c1', coName: 'Alpha Freight', cos: [] }) === 'PTI-report-Alpha-Freight-2026-12-06.pdf' && PR.fileName({ wk: '2026-12-06', only: 'c2', coName: 'Beta Haul & Sons / "B1"', cos: [] }) === 'PTI-report-Beta-Haul-Sons-B1-2026-12-06.pdf' && PR.fileName({ wk: '2026-12-06', only: 'c9', coName: '', cos: [] }) === 'PTI-report-company-2026-12-06.pdf', 'file names: all / the company, only letters and digits');
  const rep1 = { ...rep, only: 'c1', coName: 'Alpha Freight', cos: [rep.cos[0]] }, tx1 = PR.text(rep1, escH);
  ok(/PTI weekly report: Alpha Freight<\/b>/.test(tx1) && /<b>30 \/ 40<\/b> PTIs sent \(75%\) · 10 missing/.test(tx1) && /❌ 4030, 4031/.test(tx1) && !/All companies/.test(tx1) && !/Beta Haul/.test(tx1) && /The full report is attached as a PDF/.test(tx1), 'the message of one company: its name in the title, its own numbers and its missing units, no other company: ' + JSON.stringify(tx1));
  ok(/PTI weekly report<\/b>/.test(PR.text(rep, escH)) && !/PTI weekly report: /.test(PR.text(rep, escH)), 'the message of all companies keeps its title');
  { const raw1c = PR.build(rep1).toString('latin1'); ok(Buffer.from(raw1c, 'latin1').slice(0, 5).toString() === '%PDF-' && /\(Alpha Freight\) Tj/.test(raw1c) && !/\(All companies\) Tj/.test(raw1c) && !/Beta Haul/.test(raw1c), 'the PDF of one company: its name on top, no other company'); }

  /* settings: the list of reports */
  { const bad = async (m, rows) => { const x = await save({ work: '-1001001', ptiRepOn: true, ptiRepTo: rows }); ok(x.s === 400 && x.j && x.j.key === 'tg', m); };
    await bad('reports must be a list', 'x');
    await bad('a report needs a valid group id', [{ id: 'a', co: 'all', grp: 'abc' }]);
    await bad('... and an id of letters and digits', [{ id: 'a b', co: 'all', grp: '-100555555' }]);
    await bad('... and a company of letters and digits', [{ id: 'a', co: 'x y!', grp: '-100555555' }]);
    await bad('... given as text', [{ id: 'a', co: 5, grp: '-100555555' }]);
    await bad('a topic is digits only', [{ id: 'a', co: 'all', grp: '-100555555', topic: 'x' }]);
    await bad('the switch of a report is on or off', [{ id: 'a', co: 'all', grp: '-100555555', on: 'yes' }]);
    await bad('two reports can not have the same id', [{ id: 'a', co: 'c1', grp: '-100555555' }, { id: 'a', co: 'c2', grp: '-100555555' }]);
    await bad('at most 40 reports', Array.from({ length: 41 }, (_, i) => ({ id: 'r' + i, co: 'all', grp: '-100555555' })));
    await bad('a report is an object', [null]);
    let x = await save({ work: '-1001001', ptiRepOn: true, ptiRepTo: Array.from({ length: 40 }, (_, i) => ({ id: 'r' + i, co: 'all', grp: '-100555555' })) }); ok(x.s === 200, '40 reports are fine');
    x = await save({ work: '-1001001', ptiRepOn: true, ptiRepTo: [{ id: 'new1', co: 'c1', grp: '' }, { id: 'new2', co: 'all', grp: '-100555555', topic: '', on: false }] }); ok(x.s === 200, 'a line that was just added (no group yet) is saved'); }

  /* data: a third company that has no unit in PTI */
  r = await boss.call('POST', '/api/sync', { kv: { comps: [{ id: 'c1', n: 'Alpha Freight', c: '#3b82f6' }, { id: 'c2', n: 'Beta Haul', c: '#16a34a' }, { id: 'c3', n: 'Gamma Lines', c: '#f59e0b' }] } }); ok(r.s === 200, 'a third company, without any unit');
  { const kv = w => w.map(x => x.join(':')).sort().join('|');
    const ra = await X0.pti.weekReport(wkR), rall = await X0.pti.weekReport(wkR, 'all'), rno = await X0.pti.weekReport(wkR, ''), w1 = await X0.pti.weekReport(wkR, 'c1'), w2 = await X0.pti.weekReport(wkR, 'c2'), w3 = await X0.pti.weekReport(wkR, 'c3'), w9 = await X0.pti.weekReport(wkR, 'zzz');
    ok(ra.only === '' && rall.only === '' && rno.only === '' && rall.cos.length === 2 && JSON.stringify(rall.cos) === JSON.stringify(ra.cos) && JSON.stringify(rno.why) === JSON.stringify(ra.why), 'week report: no company, "" or "all" = every company together (as before)');
    ok(w1.only === 'c1' && w1.coName === 'Alpha Freight' && w1.cos.length === 1 && w1.cos[0].id === 'c1' && w1.cos[0].rows.map(x => x.num).sort().join() === '4381,4383,4385,4387', 'week report of one company: only its units: ' + JSON.stringify(w1.cos.map(c => c.rows.map(x => x.num))));
    ok(w2.only === 'c2' && w2.coName === 'Beta Haul' && w2.cos.length === 1 && w2.cos[0].rows.map(x => x.num).sort().join() === '4382,4384,4386', 'the other company: its units');
    ok(kv(w1.why) === '2 reminders:1|Not reminded - In Shop:2|Reminder not delivered:1' && kv(w2.why) === '2 reminders:1|No reminder yet:2', 'the chart of a company counts only its own units: ' + kv(w1.why) + ' / ' + kv(w2.why));
    ok(JSON.stringify(w1.nis.map(o => [o.num, o.company])) === JSON.stringify([['4383', 'Alpha Freight']]) && JSON.stringify(w2.nis.map(o => [o.num, o.company])) === JSON.stringify([['4384', 'Beta Haul']]), 'the units not in service: each company has only its own');
    ok(JSON.stringify(w1.byDay.map((v, i) => v + w2.byDay[i])) === JSON.stringify(ra.byDay) && JSON.stringify(w1.ran) === JSON.stringify(ra.ran), 'the days of the two companies add up to all; the days the bot ran are the same for everyone');
    ok(w3.cos.length === 0 && w3.coName === 'Gamma Lines' && w9.cos.length === 0 && w9.coName === '', 'a company without a unit in PTI, or one that does not exist: nothing in its report'); }

  /* send now: each row to its own group and topic */
  const sentTo = (m, chat) => SENT.filter(x => x.m === m && String(x.b.chat_id) === chat);
  const TO = [{ id: 'all', co: 'all', grp: '-100555555', topic: '77', on: true }, { id: 'a1', co: 'c1', grp: '-100777001', topic: '', on: true }, { id: 'b1', co: 'c2', grp: '-100777002', topic: '12', on: false }, { id: 'g3', co: 'c3', grp: '-100777003', on: true }];
  r = await save({ work: '-1001001', ptiRepOn: true, ptiRepTime: '09:00', ptiRepTo: TO }); ok(r.s === 200, 'four reports are saved: all companies, Alpha on its own, Beta (switched off), a company without units');
  SENT.length = 0; r = await boss.call('POST', '/api/tg/pti-report-now', {}); await sleep(300);
  ok(r.s === 200 && r.j.ok && r.j.sent === 2, 'send-now without an id: every report that is on (two are sent: all companies, Alpha; the company without units has nothing; Beta is off): ' + JSON.stringify(r.j));
  { const m1 = sentTo('sendMessage', '-100555555')[0], d1 = sentTo('sendDocument', '-100555555')[0], m2 = sentTo('sendMessage', '-100777001')[0], d2 = sentTo('sendDocument', '-100777001')[0];
    ok(m1 && +m1.b.message_thread_id === 77 && /Alpha Freight/.test(m1.b.text) && /Beta Haul/.test(m1.b.text) && !/PTI weekly report: /.test(m1.b.text) && d1 && String(d1.b.message_thread_id) === '77' && d1.b.document.name === `PTI-report-all-${wkR}.pdf`, 'all companies: both in one message, into its topic, the PDF is named "all"');
    ok(m2 && !m2.b.message_thread_id && /PTI weekly report: Alpha Freight/.test(m2.b.text) && !/Beta Haul/.test(m2.b.text) && !/4382|4384|4386/.test(m2.b.text) && d2 && !d2.b.message_thread_id && d2.b.document.name === `PTI-report-Alpha-Freight-${wkR}.pdf` && d2.b.document.size > 2000, 'Alpha on its own: its own group (no topic), only its units, its own PDF');
    ok(!SENT.some(x => ['-100777002', '-100777003'].includes(String(x.b.chat_id))), 'a report that is switched off, and a company without a unit in PTI: nothing is posted'); }
  SENT.length = 0; r = await boss.call('POST', '/api/tg/pti-report-now', { id: 'b1' }); await sleep(300);
  { const m = sentTo('sendMessage', '-100777002')[0], d = sentTo('sendDocument', '-100777002')[0];
    ok(r.s === 200 && r.j.ok && r.j.sent === 1 && m && +m.b.message_thread_id === 12 && /PTI weekly report: Beta Haul/.test(m.b.text) && !/Alpha Freight/.test(m.b.text) && d && String(d.b.message_thread_id) === '12' && d.b.document.name === `PTI-report-Beta-Haul-${wkR}.pdf` && SENT.filter(x => x.m === 'sendMessage').length === 1, '"Send now" on one report sends only that one, even if it is switched off: Beta, its group, its topic'); }
  SENT.length = 0; r = await boss.call('POST', '/api/tg/pti-report-now', { id: 'g3' }); await sleep(200);
  ok(r.s === 400 && r.j.error === 'no_units' && !SENT.some(x => x.m === 'sendMessage' || x.m === 'sendDocument'), 'a company with no unit in PTI: "nothing to send", and nothing is posted');
  r = await boss.call('POST', '/api/tg/pti-report-now', { id: 'nope' }); ok(r.s === 400 && r.j.error === 'no_group', 'a report that is not in the list: no group');
  r = await boss.call('POST', '/api/tg/pti-report-now', { id: 'bad id!' }); ok(r.s === 400 && r.j.error === 'bad', 'a bad id is refused');
  r = await boss.call('POST', '/api/tg/pti-report-now', { id: 5 }); ok(r.s === 400, 'an id is text');
  r = await save({ work: '-1001001', ptiRepOn: true, ptiRepTo: [{ id: 'a1', co: 'c1', grp: '-100777001' }, { id: 'a2', co: 'c1', grp: '-100777001' }, { id: 'a3', co: 'c1', grp: '-100777001', topic: '9' }] }); ok(r.s === 200, 'three reports, two of them the same');
  SENT.length = 0; r = await boss.call('POST', '/api/tg/pti-report-now', {}); await sleep(300);
  ok(r.j.sent === 2 && sentTo('sendMessage', '-100777001').length === 2 && sentTo('sendMessage', '-100777001').filter(x => +x.b.message_thread_id === 9).length === 1 && sentTo('sendDocument', '-100777001').length === 2, 'the same report to the same place is posted once (two lines the same: once; the other topic: its own)');
  r = await save({ work: '-1001001', ptiRepOn: true, ptiRepGrp: '-100555555', ptiRepTopic: '77', ptiRepTime: '09:00' });
  SENT.length = 0; r = await boss.call('POST', '/api/tg/pti-report-now', {}); await sleep(300);
  ok(r.s === 200 && r.j.sent === 1 && sentTo('sendMessage', '-100555555').length === 1 && /Beta Haul/.test(sentTo('sendMessage', '-100555555')[0].b.text), 'the old setting (one group, all companies) still sends');
  SENT.length = 0; r = await boss.call('POST', '/api/tg/pti-report-now', { id: 'all' }); await sleep(300); ok(r.s === 200 && r.j.sent === 1, '... and it is the report "all"');
  r = await save({ work: '-1001001', ptiRepOn: true, ptiRepGrp: '-100555555', ptiRepTo: [], ptiRepTime: '09:00' });
  r = await boss.call('POST', '/api/tg/pti-report-now', {}); ok(r.s === 400 && r.j.error === 'no_group', 'an empty list of reports wins over the old group: nothing to send');

  /* the Sunday schedule, report by report */
  { const S2 = { tg: { ptiRepOn: true, ptiRepTime: '09:00', ptiRepTo: [{ id: 'all', co: 'all', grp: '-100555555', topic: '77', on: true }, { id: 'a1', co: 'c1', grp: '-100777001', on: true }, { id: 'b1', co: 'c2', grp: '-100777002', on: false }, { id: 'g3', co: 'c3', grp: '-100777003', on: true }] } }, st2 = {};
    SENT.length = 0;
    ok(!(await TG.tickPtiRep(X, DB, S2, { date: MON, hm: '10:00' }, st2)) && !SENT.length, 'reports: not on Monday');
    ok(!(await TG.tickPtiRep(X, DB, S2, { date: SUN, hm: '08:59' }, st2)) && !SENT.length, 'reports: not before the set time');
    ok(await TG.tickPtiRep(X, DB, S2, { date: SUN, hm: '09:00' }, st2), 'reports: Sunday at the set time');
    const docs = SENT.filter(x => x.m === 'sendDocument').map(x => String(x.b.chat_id)).sort();
    ok(JSON.stringify(docs) === JSON.stringify(['-100555555', '-100777001']), 'every report that is on goes to its own group (Beta is off; the company without units has nothing to send): ' + JSON.stringify(docs));
    ok(st2.ptiRepT.all.d === SUN && st2.ptiRepT.a1.d === SUN && st2.ptiRepT.g3.d === SUN && !st2.ptiRepT.b1 && st2.ptiRep === SUN, 'each report is remembered as done that Sunday (all companies also where the old setting kept it)');
    SENT.length = 0; ok(!(await TG.tickPtiRep(X, DB, S2, { date: SUN, hm: '09:05' }, st2)) && !SENT.length, 'reports: once that day');
    S2.tg.ptiRepTo[2].on = true; SENT.length = 0;
    ok(await TG.tickPtiRep(X, DB, S2, { date: SUN, hm: '09:30' }, st2) && SENT.filter(x => x.m === 'sendDocument').length === 1 && String(SENT.find(x => x.m === 'sendDocument').b.chat_id) === '-100777002', 'a report switched on later that day goes out then, and only that one');
    SENT.length = 0; ok(await TG.tickPtiRep(X, DB, S2, { date: '2026-12-27', hm: '09:00' }, st2) && sentTo('sendDocument', '-100555555').length === 1 && sentTo('sendDocument', '-100777001').length === 1 && sentTo('sendDocument', '-100777002').length === 1, 'the next Sunday every report goes out again');
    S2.tg.ptiRepOn = false; SENT.length = 0; ok(!(await TG.tickPtiRep(X, DB, S2, { date: '2027-01-03', hm: '10:00' }, {})) && !SENT.length, 'the main switch off: no report at all');
    S2.tg.ptiRepOn = true; S2.tg.ptiRepTo.forEach(x => { x.on = false; }); ok(!(await TG.tickPtiRep(X, DB, S2, { date: '2027-01-03', hm: '10:00' }, {})) && !SENT.length, 'every report switched off: nothing is sent');
    const S5 = { tg: { ptiRepOn: true, ptiRepTime: '09:00', ptiRepTo: [{ id: 'all', co: 'all', grp: '-100555555', on: true }, { id: 'a1', co: 'c1', grp: '-100777001', on: true }] } };
    SENT.length = 0; ok(await TG.tickPtiRep(X, DB, S5, { date: SUN, hm: '09:00' }, { ptiRep: SUN }) && !sentTo('sendDocument', '-100555555').length && sentTo('sendDocument', '-100777001').length === 1, 'after an update on that Sunday: the report all companies already sent is not sent twice, the new one is'); }
  { const S3 = { tg: { ptiRepOn: true, ptiRepTime: '09:00', ptiRepTo: [{ id: 'all', co: 'all', grp: '-100555555', on: true }, { id: 'a1', co: 'c1', grp: '-100777001', on: true }] } }, st3 = {};
    FAIL.add('-100777001'); SENT.length = 0;
    ok(await TG.tickPtiRep(X, DB, S3, { date: SUN, hm: '09:00' }, st3), 'one group refuses the message');
    ok(st3.ptiRepT.all.d === SUN && !st3.ptiRepT.a1.d && st3.ptiRepT.a1.n === 1 && st3.ptiRepT.a1.dd === SUN, 'the report that went out is done; the refused one is not, one try is counted: ' + JSON.stringify(st3.ptiRepT));
    SENT.length = 0; ok(!(await TG.tickPtiRep(X, DB, S3, { date: SUN, hm: '09:05' }, st3)) && !SENT.length, 'a refused report waits 10 minutes before the next try');
    st3.ptiRepT.a1.at -= 11 * 60e3; SENT.length = 0; ok(await TG.tickPtiRep(X, DB, S3, { date: SUN, hm: '09:11' }, st3) && SENT.every(x => String(x.b.chat_id) === '-100777001') && st3.ptiRepT.a1.n === 2 && !st3.ptiRepT.a1.d, 'then only that report is tried again');
    FAIL.clear(); st3.ptiRepT.a1.at -= 11 * 60e3; SENT.length = 0; ok(await TG.tickPtiRep(X, DB, S3, { date: SUN, hm: '09:22' }, st3) && st3.ptiRepT.a1.d === SUN && sentTo('sendDocument', '-100777001').length === 1, 'when the group works again the report goes out and is done');
    const st4 = {}; FAIL.add('-100777001'); await TG.tickPtiRep(X, DB, S3, { date: SUN, hm: '09:00' }, st4); st4.ptiRepT.a1.at -= 11 * 60e3; await TG.tickPtiRep(X, DB, S3, { date: SUN, hm: '09:11' }, st4); st4.ptiRepT.a1.at -= 11 * 60e3; await TG.tickPtiRep(X, DB, S3, { date: SUN, hm: '09:22' }, st4);
    ok(st4.ptiRepT.a1.n === 3 && st4.ptiRepT.a1.d === SUN, 'three refusals: the bot gives up for that Sunday'); SENT.length = 0; st4.ptiRepT.a1.at -= 11 * 60e3; ok(!(await TG.tickPtiRep(X, DB, S3, { date: SUN, hm: '09:33' }, st4)) && !SENT.length, '... and does not try again'); FAIL.clear(); }

  /* patience: a pause between two reports to the same group, a wait when Telegram says "too many requests", a text that went out is not posted twice, one run at a time */
  { const wait = async (f, ms = 15000) => { const t = Date.now(); while (!f() && Date.now() - t < ms) await sleep(100); return f(); };
    process.env.PTI_REP_GAP_MS = '800'; SENT.length = 0; const t0 = Date.now();
    const rr = await TG.ptiRepPost(X, { tg: { ptiRepTo: [{ id: 'p1', co: 'c1', grp: '-100777101', on: true }, { id: 'p2', co: 'c2', grp: '-100777101', on: true }, { id: 'p3', co: 'c1', grp: '-100777102', on: true }] } }, wkR);
    { const a = SENT.filter(x => String(x.b.chat_id) === '-100777101'); const firstEnd = a.find(x => x.m === 'sendDocument').at, secondStart = a.filter(x => x.m === 'sendMessage')[1].at;
      ok(rr.ok && rr.sent === 3 && a.length === 4 && secondStart - firstEnd >= 700, 'two reports to the same group are paused (0.8 s here; 4 s in real life): ' + (secondStart - firstEnd) + ' ms; the text and the PDF of one report are not'); }
    process.env.PTI_REP_GAP_MS = '0'; RATE.set('-100777103', 1); SENT.length = 0; const t1 = Date.now();
    const r429 = await TG.ptiRepPost(X, { tg: { ptiRepTo: [{ id: 'q1', co: 'c1', grp: '-100777103', on: true }] } }, wkR);
    ok(r429.ok && sentTo('sendMessage', '-100777103').length === 2 && sentTo('sendDocument', '-100777103').length === 1 && Date.now() - t1 >= 900, 'Telegram says "too many requests, wait 1 s": the bot waits, sends again, and it works: ' + (Date.now() - t1) + ' ms');
    RATE.set('-100777103', 5); SENT.length = 0; { const x = await TG.ptiRepPost(X, { tg: { ptiRepTo: [{ id: 'q1', co: 'c1', grp: '-100777103', on: true }] } }, wkR); ok(!x.ok && /Too Many/.test(x.error) && sentTo('sendMessage', '-100777103').length === 2 && !sentTo('sendDocument', '-100777103').length, 'it waits once, not for ever: then the error is reported'); } RATE.clear();
    /* the text went out, the PDF was refused: the next try sends the PDF only */
    FAILDOC.add('-100777104'); const S7 = { tg: { ptiRepOn: true, ptiRepTime: '09:00', ptiRepTo: [{ id: 'd1', co: 'c1', grp: '-100777104', on: true }] } }, st7 = {}; SENT.length = 0;
    ok(await TG.tickPtiRep(X, DB, S7, { date: SUN, hm: '09:00' }, st7) && st7.ptiRepT.d1.tx === SUN && !st7.ptiRepT.d1.d && sentTo('sendMessage', '-100777104').length === 1, 'the text went out but Telegram refused the PDF: not done, and the text is remembered');
    st7.ptiRepT.d1.at -= 11 * 60e3; FAILDOC.clear(); SENT.length = 0;
    ok(await TG.tickPtiRep(X, DB, S7, { date: SUN, hm: '09:11' }, st7) && !sentTo('sendMessage', '-100777104').length && sentTo('sendDocument', '-100777104').length === 1 && st7.ptiRepT.d1.d === SUN, 'the next try sends only the PDF; the text is not posted twice');
    { const v = (await H.q("SELECT value FROM kv WHERE ws='main' AND key='tg_state'")).rows[0].value; ok(v.ptiRepT && v.ptiRepT.d1 && v.ptiRepT.d1.d === SUN, 'each report is written down on the server as soon as it is done'); }
    /* one run at a time */
    process.env.PTI_REP_GAP_MS = '700'; SENT.length = 0;
    const long = TG.ptiRepPost(X, { tg: { ptiRepTo: [{ id: 'b1', co: 'c1', grp: '-100777105', on: true }, { id: 'b2', co: 'c2', grp: '-100777105', on: true }] } }, wkR); await sleep(100);
    const again = await TG.ptiRepPost(X, { tg: { ptiRepTo: [{ id: 'b1', co: 'c1', grp: '-100777105', on: true }] } }, wkR);
    ok(again.ok === false && again.error === 'busy', 'a second run while one is going: busy');
    ok(!(await TG.tickPtiRep(X, DB, { tg: { ptiRepOn: true, ptiRepTime: '09:00', ptiRepTo: [{ id: 'x1', co: 'all', grp: '-100777106', on: true }] } }, { date: SUN, hm: '09:00' }, {})) && !sentTo('sendMessage', '-100777106').length, 'the Sunday run does not start while one is going');
    ok((await long).ok && sentTo('sendMessage', '-100777105').length === 2, 'the first run finishes');
    process.env.PTI_REP_GAP_MS = '0';
    /* from the site: a long batch is "on its way" (the page is not kept waiting), a second click meanwhile is refused */
    r = await save({ work: '-1001001', ptiRepOn: true, ptiRepTo: [{ id: 'n1', co: 'c1', grp: '-100777110', on: true }, { id: 'n2', co: 'c2', grp: '-100777110', on: true }, { id: 'n3', co: 'all', grp: '-100777110', on: true }] }); ok(r.s === 200, 'three reports to one group are saved');
    process.env.PTI_REP_GAP_MS = '700'; process.env.PTI_REP_WAIT_MS = '300'; SENT.length = 0;
    r = await boss.call('POST', '/api/tg/pti-report-now', {}); ok(r.s === 200 && r.j.ok && r.j.queued === true && r.j.sent === 0, 'three reports to one group take a while: the page is told they are on their way: ' + JSON.stringify(r.j));
    r = await boss.call('POST', '/api/tg/pti-report-now', {}); ok(r.s === 409 && r.j.error === 'busy', 'a second click meanwhile is refused');
    ok(await wait(() => sentTo('sendDocument', '-100777110').length === 3), 'the reports all go out in the background: ' + sentTo('sendDocument', '-100777110').length + ' of 3');
    await sleep(600); process.env.PTI_REP_GAP_MS = '0'; process.env.PTI_REP_WAIT_MS = '25000'; }

  /* ---- the card on the page "PTI stickers & schedule" ---- */
  const base = 'http://localhost:' + H.port, jerrs = [], sleepN = ms => new Promise(z => setTimeout(z, ms));
  const openPage = async (email, pw) => {
    const jar = {}; const vc = new VirtualConsole(); vc.on('jsdomError', e => jerrs.push('JSDOM ' + e.message.slice(0, 200)));
    const html = await (await fetch(base + '/')).text();
    const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v;
      const rr = await fetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc = rr.headers.get('set-cookie'); if (sc) { const m = /(tf_sid=[^;]*)/.exec(sc); jar.v = m && m[1].endsWith('=') ? '' : m && m[1]; } return rr; };
    const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + '/', pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; } });
    const w = dom.window; w.print = () => {}; w.scrollTo = () => {}; await sleepN(700);
    const P = { w, d: w.document, ev: c => w.eval(c), click: s => { const e = typeof s === 'string' ? w.document.querySelector(s) : s; if (!e) throw new Error('no el ' + s); e.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); } };
    P.set = (sel, v) => { const e = w.document.querySelector(sel); if (!e) throw new Error('no el ' + sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };
    P.set('#lem', email); P.set('#lpw', pw); P.click('[data-a=login]'); await sleepN(1300);
    P.ev('window.pullRemote=async()=>{}'); return P;
  };
  const tgDb = async () => (await H.q("SELECT value FROM kv WHERE ws='main' AND key='tg'")).rows[0].value;
  r = await save({ work: '-1001001', ptiRepOn: true, ptiRepTime: '09:00', ptiRepTo: [...TO.map(x => ({ ...x })), { id: 'z1', co: 'gone', grp: '-100777009', on: true }] }); ok(r.s === 200, 'five reports are saved for the page (the last one is for a company that no longer exists)');
  const U = await openPage('boss@example.com', 'Correct-Horse-9!'); ok(U.ev('S.in') === true, 'the owner is signed in');
  U.ev('go("pti")'); await sleepN(700);
  const uq = s => U.d.querySelector(s), uqa = s => [...U.d.querySelectorAll(s)], utx = el => (el ? el.textContent : '').replace(/\s+/g, ' ').trim(), rowsUI = () => uqa('#prl .prr'), tgNow = () => JSON.parse(U.ev('JSON.stringify(S.tg)'));
  ok(rowsUI().length === 5, 'the card lists the five reports: ' + rowsUI().length);
  { const R = rowsUI(), sels = R.map(e => e.querySelector('select')), val = (e, c) => e.querySelector(`[data-c=${c}]`).value;
    const nco = U.ev('S.comps.length'); ok(JSON.stringify([...sels[0].options].slice(0, 4).map(o => o.textContent)) === JSON.stringify(['All companies', 'Alpha Freight', 'Beta Haul', 'Gamma Lines']) && sels[0].options.length === 1 + nco && JSON.stringify(sels.slice(0, 4).map(s => s.value)) === JSON.stringify(['all', 'c1', 'c2', 'c3']), 'each line has a list of companies (All companies first), the right one chosen: ' + JSON.stringify([[...sels[0].options].map(o => o.textContent), sels.map(s => s.value)]));
    ok(sels[4].value === 'gone' && /company removed/.test(utx(sels[4].options[sels[4].options.length - 1])) && sels[4].options.length === 2 + nco, 'a company that was removed still shows as its own choice, so the line is not changed by looking at it: ' + JSON.stringify([sels[4].value, [...sels[4].options].map(o => o.textContent + '=' + o.value)]));
    ok(JSON.stringify(R.map(e => val(e, 'prGrp'))) === JSON.stringify(['-100555555', '-100777001', '-100777002', '-100777003', '-100777009']) && JSON.stringify(R.map(e => val(e, 'prTop'))) === JSON.stringify(['77', '', '12', '', '']), 'each line has its own group and topic');
    ok(JSON.stringify(R.map(e => e.querySelector('[data-a=prRowOn]').classList.contains('on'))) === JSON.stringify([true, true, false, true, true]), 'each line has its own switch (Beta is off)');
    ok(uq('[data-a=prOn]').classList.contains('on') && uq('[data-c=prTime]').value === '09:00' && uqa('[data-a=prNow]').length === 6 && !uqa('[data-a=prNow]').some(b => b.disabled) && !!uq('[data-a=prwAdd]') && /Weekly PTI report/.test(utx(uq('#prl').parentNode)), 'the main switch and the time are shared; every line has "Send now", and there is one for all the lines'); }
  /* edits */
  U.click('[data-a=prRowOn][data-id=b1]'); await sleepN(200); ok(tgNow().ptiRepTo.find(x => x.id === 'b1').on === true && uq('[data-a=prRowOn][data-id=b1]').classList.contains('on'), 'a line is switched on');
  U.set('select[data-c=prCo][data-id=b1]', 'c3'); await sleepN(200); ok(tgNow().ptiRepTo.find(x => x.id === 'b1').co === 'c3' && uq('select[data-c=prCo][data-id=b1]').value === 'c3', 'the company of a line is changed');
  U.set('input[data-c=prGrp][data-id=a1]', 'abc'); await sleepN(150); ok(uq('#ts').className === 'er' && tgNow().ptiRepTo.find(x => x.id === 'a1').grp === '-100777001' && uq('input[data-c=prGrp][data-id=a1]').value === '-100777001', 'a group id that is not a number is refused and the old one is kept');
  U.set('input[data-c=prGrp][data-id=a1]', '-100888000'); await sleepN(200); ok(tgNow().ptiRepTo.find(x => x.id === 'a1').grp === '-100888000', 'a good group id is kept');
  U.set('input[data-c=prTop][data-id=a1]', 'x'); await sleepN(150); ok(uq('#ts').className === 'er' && tgNow().ptiRepTo.find(x => x.id === 'a1').topic === '' && uq('input[data-c=prTop][data-id=a1]').value === '', 'a topic that is not a number is refused');
  U.set('input[data-c=prTop][data-id=a1]', '5'); await sleepN(200); ok(tgNow().ptiRepTo.find(x => x.id === 'a1').topic === '5', 'a good topic is kept');
  U.set('input[data-c=prTop][data-id=a1]', ''); await sleepN(200); ok(tgNow().ptiRepTo.find(x => x.id === 'a1').topic === '', 'an empty topic is a normal group');
  U.set('input[data-c=prGrp][data-id=b1]', '-100777003'); U.set('input[data-c=prTop][data-id=b1]', ''); await sleepN(250);
  ok(uq('#prdup').style.display === '' && /sent once/.test(utx(uq('#prdup'))), 'two lines that send the same report to the same place: the page says it goes out once');
  U.set('input[data-c=prGrp][data-id=b1]', '-100777002'); await sleepN(250); ok(uq('#prdup').style.display === 'none', '... and the note goes away');
  U.set('input[data-c=prGrp][data-id=b1]', ''); await sleepN(250); ok(uq('[data-a=prNow][data-id=b1]').disabled === true && !uq('[data-a=prNow][data-id=a1]').disabled, 'a line without a group can not be sent');
  U.set('input[data-c=prGrp][data-id=b1]', '-100777002'); await sleepN(250); ok(uq('[data-a=prNow][data-id=b1]').disabled === false, '... and can again');
  U.set('[data-c=prTime]', '10:30'); await sleepN(150); ok(tgNow().ptiRepTime === '10:30', 'the time is shared by all');
  U.click('[data-a=prwAdd]'); await sleepN(200);
  { const L = tgNow().ptiRepTo, n = L[L.length - 1]; ok(L.length === 6 && rowsUI().length === 6 && n.co === 'c2' && n.grp === '-100777009' && n.on === true && /^r[a-z0-9]+$/.test(n.id), 'a new line: the first company that has no line yet (Beta), the group of the line above, on'); U.NEW = n.id; }
  U.click(`[data-a=prwDel][data-id=${U.NEW}]`); await sleepN(150); ok(!!uq('#askY'), 'removing a line asks first'); U.click('#askY'); await sleepN(200);
  ok(tgNow().ptiRepTo.length === 5 && rowsUI().length === 5 && !tgNow().ptiRepTo.some(x => x.id === U.NEW), 'and it is removed');
  await sleepN(1500); { const v = await tgDb(); ok(Array.isArray(v.ptiRepTo) && v.ptiRepTo.length === 5 && v.ptiRepTo.find(x => x.id === 'a1').grp === '-100888000' && v.ptiRepTo.find(x => x.id === 'b1').co === 'c3' && v.ptiRepTime === '10:30', 'the server has what the page shows'); }
  /* send now from the page */
  SENT.length = 0; U.click('[data-a=prNow][data-id=a1]'); await sleepN(1500);
  ok(sentTo('sendMessage', '-100888000').length === 1 && /PTI weekly report: Alpha Freight/.test(sentTo('sendMessage', '-100888000')[0].b.text) && sentTo('sendDocument', '-100888000').length === 1 && SENT.filter(x => x.m === 'sendMessage').length === 1 && /Report sent/.test(utx(uq('#ts'))), '"Send now" on a line posts that report to that group, and says so');
  SENT.length = 0; U.click('[data-a=prNow]:not([data-id])'); await sleepN(1800);
  ok(sentTo('sendMessage', '-100555555').length === 1 && sentTo('sendMessage', '-100888000').length === 1 && SENT.filter(x => x.m === 'sendDocument').length === 2, 'the button for all lines posts every line that is on (the two that have units)');
  process.env.PTI_REP_WAIT_MS = '1'; SENT.length = 0; U.click('[data-a=prNow]:not([data-id])'); await sleepN(700);
  ok(/Sending/.test(utx(uq('#ts'))) && uq('#ts').className !== 'er', 'a long batch: the page says the reports are on their way'); await sleepN(2500); process.env.PTI_REP_WAIT_MS = '25000';
  ok(sentTo('sendMessage', '-100555555').length === 1 && sentTo('sendMessage', '-100888000').length === 1, '... and they do go out');
  SENT.length = 0; U.click('[data-a=prNow][data-id=g3]'); await sleepN(1200); ok(!SENT.some(x => x.m === 'sendMessage') && uq('#ts').className === 'er' && /no unit/.test(utx(uq('#ts'))), 'a company without a unit in PTI: the page says there is nothing to send');
  /* one line for every company that has none yet */
  U.set('input[data-c=prTop][data-id=z1]', '31'); await sleepN(200);
  { const before = tgNow().ptiRepTo.length, comps = JSON.parse(U.ev('JSON.stringify(S.comps.map(c => c.id))')), missing = comps.filter(c => !tgNow().ptiRepTo.some(x => x.co === c));
    ok(!uq('[data-a=prwAll]').disabled && missing.length >= 2, 'the button "Add every company" is on while some company has no line (' + missing.length + ' have none)');
    U.click('[data-a=prwAll]'); await sleepN(300);
    const L = tgNow().ptiRepTo, added = L.slice(before);
    ok(added.length === missing.length && JSON.stringify(added.map(x => x.co)) === JSON.stringify(missing) && added.every(x => x.grp === '-100777009' && x.topic === '31' && x.on === true) && new Set(L.map(x => x.id)).size === L.length && L.length <= 40 && rowsUI().length === L.length, 'one line for each company that had none: its group and topic are those of the last line, switched on, each with its own id');
    ok(uq('[data-a=prwAll]').disabled === true, '... and the button is off when every company has a line');
    await sleepN(1500); const v = await tgDb(); ok(v.ptiRepTo.length === L.length, 'the server has them all');
    r = await boss.call('POST', '/api/tg/pti-report-now', { id: added[added.length - 1].id }); ok(r.s === 400 && r.j.error === 'no_units', 'a line made this way for a company without a unit in PTI says "nothing to send"'); }
  /* the old single group turns into the first line */
  r = await save({ work: '-1001001', ptiRepOn: true, ptiRepGrp: '-100555555', ptiRepTopic: '77', ptiRepTime: '09:00' }); ok(r.s === 200, 'the old setting is saved');
  const V = await openPage('boss@example.com', 'Correct-Horse-9!'); V.ev('go("pti")'); await sleepN(700);
  const vq = s => V.d.querySelector(s), vqa = s => [...V.d.querySelectorAll(s)], vNow = () => JSON.parse(V.ev('JSON.stringify(S.tg)'));
  ok(vqa('#prl .prr').length === 1 && vq('#prl .prr select').value === 'all' && vq('#prl .prr [data-c=prGrp]').value === '-100555555' && vq('#prl .prr [data-c=prTop]').value === '77' && vq('#prl .prr [data-a=prRowOn]').classList.contains('on') && vNow().ptiRepTo === undefined, 'the old group shows as one line, All companies, and nothing is changed by looking');
  V.click('#prl [data-a=prRowOn]'); await sleepN(1600);
  { const v = await tgDb(); ok(vNow().ptiRepTo.length === 1 && vNow().ptiRepTo[0].on === false && vNow().ptiRepGrp === '-100555555' && Array.isArray(v.ptiRepTo) && v.ptiRepTo[0].id === 'all' && v.ptiRepTo[0].co === 'all' && v.ptiRepTo[0].grp === '-100555555' && v.ptiRepTo[0].topic === '77' && v.ptiRepTo[0].on === false, 'the first change turns it into a list of one line (saved on the server), the old fields stay'); }
  ok(!(await TG.tickPtiRep(X, DB, { tg: await tgDb() }, { date: SUN, hm: '09:00' }, {})), 'that line is off: nothing goes out on Sunday');
  V.click('#prl [data-a=prwDel]'); await sleepN(150); V.click('#askY'); await sleepN(1600);
  ok(vqa('#prl .prr').length === 0 && /No report is set up/.test(utx(vq('#prl'))) && vq('.card [data-a=prNow]:not([data-id])').disabled, 'removing the last line: "no report", and the button for all is off');
  r = await boss.call('POST', '/api/tg/pti-report-now', {}); ok(r.s === 400 && r.j.error === 'no_group', 'with no line there is nothing to send, the old group does not come back');
  ok(!jerrs.length, 'the page had no script errors: ' + jerrs.join(' | '));
  await H.finish();
})().catch(e => { console.error(e); process.exit(1); });
