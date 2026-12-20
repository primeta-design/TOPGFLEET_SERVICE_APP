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
  await H.finish();
})().catch(e => { console.error(e); process.exit(1); });
