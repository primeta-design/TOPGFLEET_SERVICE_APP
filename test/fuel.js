'use strict';
// Issues → Fuel.
//  · the bot does NOT post low FUEL into a driver group by itself (it used to: "⛽ Low fuel — truck 5569: 14% left" appeared in the driver's group at any hour);
//    the managers group still hears it, DEF is as before, and Settings → Telegram has a switch that gives the bot the approval to post to driver groups again
//  · GET /api/telem/fuel: the trucks that are below the alert level now (fresh reading, not archived, only the companies the person may see), the lowest tank first
//  · POST /api/telem/fuel/send: the office sends one (or all) of them to the truck's own driver group — a person pressing the button is the approval;
//    only trucks that are still low, have a driver group, were not sent yet (unless "again"); who sent it and when is kept; a refused Telegram message leaves no mark
//  · a truck that has been filled up (alert level + 10 points) leaves the list by itself and the "sent" mark goes with it; a mark never lives longer than 3 days
//  · the tab itself (next to "Samsara codes"): rows, bar, who/when, Send / Send again / Send all, the switch, company bands, search, three languages, read-only people
// Fake Telegram and fake Samsara (no network): nothing is ever posted to a real chat and Samsara is never called for real.
const { JSDOM, VirtualConsole } = require('jsdom');
const SENT = []; const realFetch = global.fetch; const SAM = []; let SAMDATA = []; const REFUSE = new Set();
global.fetch = async (u, o) => {
  const url = String(u);
  if (url.startsWith('https://api.telegram.org/bot')) {
    const m = url.split('/').pop(), b = o && typeof o.body === 'string' ? JSON.parse(o.body) : {}; SENT.push({ m, b });
    if (m === 'sendMessage' && REFUSE.has(String(b.chat_id))) return { json: async () => ({ ok: false, error_code: 403, description: 'Forbidden: bot was kicked from the group chat' }) };
    const res = m === 'getMe' ? { ok: true, result: { username: 'testbot', id: 7 } } : { ok: true, result: { message_id: SENT.length } };
    return { json: async () => res };
  }
  if (url.startsWith('https://api.samsara.com/')) {
    const U = new URL(url), p = U.pathname, J = (j, st = 200) => ({ ok: st < 300, status: st, json: async () => j }); SAM.push({ p, q: Object.fromEntries(U.searchParams) });
    if (p === '/fleet/vehicles') return J({ data: [[501, '4381'], [502, '4382'], [503, '4383'], [504, '4384'], [505, '4385'], [506, '4386'], [507, '4379']].map(([n, nm]) => ({ id: String(n), name: nm })), pagination: { hasNextPage: false } });
    if (p === '/fleet/vehicles/stats') return J({ data: SAMDATA, pagination: { hasNextPage: false } });
    return J({ message: 'unknown ' + p }, 404);
  }
  return realFetch(u, o);
};
let H;
(async () => {
  delete process.env.PUBLIC_URL; delete process.env.RAILWAY_PUBLIC_DOMAIN;
  H = await require('./_h').boot(54376, { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_WEBHOOK_SECRET: 'hooksecret-hooksecret-1234567890', OPS_OFF: '1' }); const { ok, sleep } = H;
  const TG = require('../lib/telegram'), SERVER = require('../server.js'), base = 'http://localhost:' + H.port, errs = [];
  const now = () => new Date().toISOString(), ago = ms => new Date(Date.now() - ms).toISOString(), HR = 3600e3, DAY = 24 * HR;
  const msgs = chat => SENT.filter(x => x.m === 'sendMessage' && String(x.b.chat_id) === String(chat));
  const putSt = v => H.q("INSERT INTO kv(ws,key,value) VALUES('main','tg_state',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(v)]);
  const tick = async () => { SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(250); };
  const sam = (id, name, fuel, o = {}) => ({ id, name, ...(fuel == null ? {} : { fuelPercent: { time: o.at || now(), value: fuel } }), ...(o.def == null ? {} : { defLevelMilliPercent: { time: now(), value: o.def * 1000 } }) });
  const pull = async rows => { SAMDATA = rows; return SERVER.TM.watch('main'); };
  const txt = el => (el ? el.textContent : '').replace(/\s+/g, ' ').trim();

  /* ================= set-up: two companies, six trucks, a Samsara account ================= */
  const boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner signs in');
  const PRIO = [{ id: 'p1', n: 'High' }, { id: 'p2', n: 'Medium' }, { id: 'p3', n: 'Low' }];
  const setKv = kv => boss.call('POST', '/api/sync', { kv });
  const TKR = (id, num, co, tg, x) => ({ c: 'trucks', id, d: { id, num, company: co, status: 's1', ...(tg ? { tg } : {}), ...(x || {}) } });
  r = await boss.call('POST', '/api/sync', { kv: { prio: PRIO, stat: [{ id: 's1', n: 'Active', w: true }], comps: [{ id: 'c1', n: 'Alpha Freight', c: '#3b82f6', mgr: '-1001001' }, { id: 'c2', n: 'Beta Haul', c: '#22c55e', mgr: '-1002002', lang: 'ru' }], tg: { tz: 'UTC' } },
    upserts: [TKR('t1', '4381', 'c1', '-1007001'), TKR('t2', '4382', 'c2', '-1007002'), TKR('t3', '4383', 'c1'), TKR('t4', '4384', 'c1', '-1007004'), TKR('t5', '4385', 'c2', '-1007005'), TKR('t6', '4386', 'c1', '-1007006', { archived: true }),
      { c: 'drivers', id: 'd1', d: { id: 'd1', name: 'Ivan Petrov', truck: 't1' } }] }); ok(r.s === 200, 'two companies and six trucks are saved (one archived, one with no driver group)');
  r = await boss.call('POST', '/api/telem', { p: 'samsara', n: 'Main', key: 'samsara_api_' + 'x'.repeat(30) }); ok(r.s === 200, 'a Samsara account is added (fake Samsara)');
  const W = await pull([sam('501', '4381', 12), sam('502', '4382', 8, { def: 7 }), sam('503', '4383', 9), sam('504', '4384', 30), sam('505', '4385'), sam('506', '4386', 3)]);
  ok(W && Object.keys(W.trucks).sort().join() === 't1,t2,t3,t4', 'the snapshot holds the trucks that report, not the archived one: ' + (W && Object.keys(W.trucks)));

  /* ================= the bot: low fuel stays out of the driver groups unless the switch is on ================= */
  await putSt({}); await tick();
  ok(msgs('-1001001').some(x => /Low fuel — truck 4381.*12%/.test(x.b.text)) && msgs('-1001001').some(x => /Low fuel — truck 4383.*9%/.test(x.b.text)), 'Alpha’s managers group hears about low fuel (4381 12%, 4383 9%)');
  ok(msgs('-1002002').some(x => /Мало топлива — грузовик 4382.*8%/.test(x.b.text)), 'Beta’s managers group hears it in Russian');
  ok(msgs('-1007001').length === 0 && msgs('-1007004').length === 0, 'the driver group of 4381 (and of every truck) gets NO low-fuel message from the bot');
  ok(!msgs('-1007002').some(x => /Мало топлива|Low fuel/.test(x.b.text)) && msgs('-1007002').some(x => /Мало DEF/.test(x.b.text)), '4382’s driver group gets no fuel message, but the DEF message (low DEF is as before)');
  r = await setKv({ tg: { tz: 'UTC', fuelAuto: 'yes' } }); ok(r.s === 400, 'the switch must be true or false');
  r = await setKv({ tg: { tz: 'UTC', fuelAuto: true } }); ok(r.s === 200, 'the switch is saved (the owner gives the bot the approval)');
  await putSt({}); await tick();
  ok(msgs('-1007001').some(x => /Low fuel — truck 4381.*12%/.test(x.b.text)) && msgs('-1007002').some(x => /Мало топлива — грузовик 4382/.test(x.b.text)) && msgs('-1007004').length === 0, 'with the switch on the bot posts to the driver groups of the low trucks (not to a truck with 30 %)');
  ok(msgs('-1001001').some(x => /Low fuel — truck 4381/.test(x.b.text)), 'and the managers group still hears it');
  r = await setKv({ tg: { tz: 'UTC', fuelAuto: false } }); ok(r.s === 200, 'the switch is set back to off');
  await putSt({}); await tick(); ok(msgs('-1007001').length === 0, 'off again: nothing goes to the driver group');

  /* ================= GET /api/telem/fuel ================= */
  const n0 = SAM.length;
  r = await boss.call('GET', '/api/telem/fuel'); ok(r.s === 200 && r.j.connected === true && r.j.low === 15 && r.j.auto === false && r.j.bot === true && Array.isArray(r.j.rows), 'the list answers: Samsara connected, alert level 15, switch off, bot on');
  ok(r.j.rows.map(x => x.id).join() === 't2,t3,t1', 'the lowest tank first: 8 %, 9 %, 12 % (30 % is not low, 4385 has no reading, the archived truck is left out): ' + r.j.rows.map(x => x.id + ':' + x.v));
  { const t2 = r.j.rows[0], t3 = r.j.rows[1]; ok(t2.num === '4382' && t2.company === 'c2' && t2.v === 8 && t2.tg === true && t2.sent === null && !!t2.at, 'a row: unit, company, percent, reading time, has a driver group, nothing sent yet');
    ok(t3.tg === false, 'a truck with no driver group says so'); }
  ok(SAM.length === n0, 'reading the list does not ask Samsara');
  r = await boss.call('GET', '/api/telem/fuel?refresh=1'); ok(r.s === 200 && r.j.wait === 0 && SAM.length > n0, 'a refresh on request asks Samsara');
  { const n1 = SAM.length; r = await boss.call('GET', '/api/telem/fuel?refresh=1'); ok(r.s === 200 && r.j.wait > 0 && SAM.length === n1, 'a second refresh within 90 seconds waits and asks Samsara nothing'); }
  r = await setKv({ tg: { tz: 'UTC', lowPct: 40 } }); r = await boss.call('GET', '/api/telem/fuel'); ok(r.j.low === 40 && r.j.rows.map(x => x.id).join() === 't2,t3,t1,t4', 'the alert level is the one from Settings (40 %: 4384 with 30 % is in the list now)');
  r = await setKv({ tg: { tz: 'UTC', lowPct: 0 } }); r = await boss.call('GET', '/api/telem/fuel'); ok(r.s === 200 && r.j.low === 0 && r.j.rows.length === 0, 'alert level 0 = off: the list is empty');
  r = await setKv({ tg: { tz: 'UTC', lowPct: 15 } });
  await pull([sam('501', '4381', 15), sam('502', '4382', 14), sam('503', '4383', 9, { at: ago(47 * HR) }), sam('504', '4384', 5, { at: ago(49 * HR) }), sam('505', '4385', 6), sam('506', '4386', 3)]);
  r = await boss.call('GET', '/api/telem/fuel'); ok(r.j.rows.map(x => x.id).join() === 't5,t3,t2', '15 % is not low, 14 % is; a reading 47 hours old still counts, one that is 49 hours old does not: ' + r.j.rows.map(x => x.id + ':' + x.v));
  await pull([sam('501', '4381', 12), sam('502', '4382', 8, { def: 7 }), sam('503', '4383', 9), sam('504', '4384', 30), sam('505', '4385'), sam('506', '4386', 3)]);
  // the same percent: the lower truck number first (4379 is added after 4381, so this is not just the order the trucks were created in)
  r = await boss.call('POST', '/api/sync', { upserts: [TKR('tz', '4379', 'c1', '-1007009')] }); ok(r.s === 200, 'one more truck (4379), added after the others');
  await pull([sam('501', '4381', 12), sam('507', '4379', 12), sam('502', '4382', 8)]);
  r = await boss.call('GET', '/api/telem/fuel'); ok(r.j.rows.map(x => x.id).join() === 't2,tz,t1', 'two trucks with the same percent: the lower truck number first: ' + r.j.rows.map(x => x.num + ':' + x.v));
  r = await boss.call('POST', '/api/sync', { upserts: [TKR('tz', '4379', 'c1', '-1007009', { archived: true })] });
  await pull([sam('501', '4381', 12), sam('502', '4382', 8, { def: 7 }), sam('503', '4383', 9), sam('504', '4384', 30), sam('505', '4385'), sam('506', '4386', 3)]);

  /* ================= who sees what ================= */
  r = await boss.call('POST', '/api/users', { name: 'Ola Office', username: 'ola', email: 'ola@example.com', role: 'member', password: 'Blue-Tractor-77', companies: ['c2'] }); ok(r.s === 200 && r.j.id, 'a member who sees only Beta Haul'); const olaId = r.j.id;
  const ola = H.client(); await ola.login('ola@example.com', 'Blue-Tractor-77');
  r = await ola.call('GET', '/api/telem/fuel'); ok(r.s === 200 && r.j.rows.map(x => x.id).join() === 't2', 'she sees only Beta’s low truck, not Alpha’s');
  r = await boss.call('POST', '/api/users', { name: 'Mia Reader', username: 'mia', email: 'mia@example.com', role: 'member', password: 'Purple-Anchor-42' }); const miaId = r.j && r.j.id; const mia = H.client(); await mia.login('mia@example.com', 'Purple-Anchor-42');
  r = await boss.call('POST', '/api/access', { user: miaId, deny: [], read: ['trucks'] }); ok(r.s === 200, 'the Trucks section is set to “only read” for Mia');
  r = await mia.call('GET', '/api/telem/fuel'); ok(r.s === 200 && r.j.rows.length === 3, 'a read-only person can see the list');
  SENT.length = 0; r = await mia.call('POST', '/api/telem/fuel/send', { trucks: ['t1'] }); ok(r.s === 403 && msgs('-1007001').length === 0, 'but cannot send (403, nothing posted)');
  r = await boss.call('POST', '/api/access', { user: miaId, deny: ['trucks'], read: [] }); r = await mia.call('GET', '/api/telem/fuel'); ok(r.s === 403, 'a person without the Trucks section cannot see it');
  r = await H.client().call('GET', '/api/telem/fuel'); ok(r.s === 401, 'nor can a stranger');
  r = await H.client().call('POST', '/api/telem/fuel/send', { trucks: ['t1'] }); ok(r.s === 401, 'nor send');
  r = await boss.call('POST', '/api/users', { name: 'Dan Driver', username: 'dan', email: 'dan@example.com', role: 'driver', password: 'Green-Engine-55' }); ok(r.s === 200, 'a driver’s own login is made');
  { const dan = H.client(); r = await dan.login('dan@example.com', 'Green-Engine-55'); ok(r.s === 200, 'the driver signs in');
    r = await dan.call('GET', '/api/telem/fuel'); ok(r.s === 403, 'a driver’s own login cannot read the fleet’s fuel levels (403)');
    SENT.length = 0; r = await dan.call('POST', '/api/telem/fuel/send', { trucks: ['t1'] }); ok(r.s === 403 && msgs('-1007001').length === 0, 'nor send anything (403, nothing posted)'); }

  /* ================= POST /api/telem/fuel/send ================= */
  for (const [b, w] of [[{}, 'nothing'], [{ trucks: 'x' }, 'not a list'], [{ trucks: [] }, 'an empty list'], [{ trucks: ['bad id'] }, 'a bad id'], [{ trucks: Array.from({ length: 101 }, (_, i) => 't' + i) }, 'more than 100 trucks'], [{ trucks: ['t1'], again: 'yes' }, '“again” that is not true/false']]) {
    SENT.length = 0; r = await boss.call('POST', '/api/telem/fuel/send', b); ok(r.s === 400 && SENT.length === 0, 'refused (400, nothing posted): ' + w); }
  SENT.length = 0; r = await boss.call('POST', '/api/telem/fuel/send', { trucks: ['t1'] });
  { const x = (r.j.results || [])[0] || {}; ok(r.s === 200 && x.id === 't1' && x.ok === true && x.sent && x.sent.v === 12 && /\S/.test(x.sent.by), 'one truck is sent: ok, with who sent it and the percent it had');
    const m = msgs('-1007001'); ok(m.length === 1 && /Low fuel — truck 4381.*12% left/.test(m[0].b.text) && msgs('-1001001').length === 0, 'exactly one message, into 4381’s own driver group (the managers group is not told twice): ' + (m[0] && m[0].b.text)); }
  r = await boss.call('GET', '/api/telem/fuel'); { const t1 = r.j.rows.find(x => x.id === 't1'); ok(t1 && t1.sent && t1.sent.by && t1.sent.v === 12 && t1.sent.at > 0, 'the list now says who sent it, when, and at what percent'); }
  SENT.length = 0; r = await boss.call('POST', '/api/telem/fuel/send', { trucks: ['t1'] }); ok(r.s === 200 && r.j.results[0].ok === false && r.j.results[0].error === 'sent' && msgs('-1007001').length === 0, 'the same truck again, without “again”: refused as already sent, nothing posted (a double click does not post twice)');
  SENT.length = 0; r = await boss.call('POST', '/api/telem/fuel/send', { trucks: ['t1'], again: true }); ok(r.j.results[0].ok === true && msgs('-1007001').length === 1, '“Send again” posts once more');
  SENT.length = 0; r = await boss.call('POST', '/api/telem/fuel/send', { trucks: ['t3', 't4', 'nope', 't6', 't5'] });
  ok(r.j.results.map(x => x.error).join() === 'no_group,not_low,none,none,not_low' && SENT.filter(x => x.m === 'sendMessage').length === 0, 'no driver group · not low (30 %) · unknown · archived · no reading: each refused with its own reason, nothing posted: ' + r.j.results.map(x => x.error));
  SENT.length = 0; r = await boss.call('POST', '/api/telem/fuel/send', { trucks: ['t1', 't2', 't3', 't1'] }); ok(r.j.results.length === 3 && r.j.results.map(x => x.id).join() === 't1,t2,t3', 'a truck named twice is one result');
  ok(r.j.results[0].error === 'sent' && r.j.results[1].ok === true && r.j.results[2].error === 'no_group' && msgs('-1007002').length === 1 && /Мало топлива — грузовик 4382.*8%/.test(msgs('-1007002')[0].b.text), 'a mixed batch: the sent one is skipped, 4382 goes out in Beta’s language (Russian), the one with no group is told so');
  // Ola sees only Beta: Alpha’s truck looks unknown to her, and nothing is posted for it
  { await H.q("DELETE FROM kv WHERE ws='main' AND key='fuelSent'"); SENT.length = 0;
    r = await ola.call('POST', '/api/telem/fuel/send', { trucks: ['t1', 't2'] }); ok(r.s === 200 && r.j.results[0].error === 'none' && r.j.results[1].ok === true && msgs('-1007001').length === 0 && msgs('-1007002').length === 1, 'a person of Beta Haul cannot send Alpha’s truck (looks unknown to her); her own truck goes out'); }
  // Telegram refuses (the bot was removed from the group): an honest answer and no “sent” mark
  { await H.q("DELETE FROM kv WHERE ws='main' AND key='fuelSent'"); REFUSE.add('-1007001'); SENT.length = 0;
    r = await boss.call('POST', '/api/telem/fuel/send', { trucks: ['t1'] }); ok(r.s === 200 && r.j.results[0].ok === false && r.j.results[0].error === 'failed', 'Telegram refuses the message: the answer says it failed');
    r = await boss.call('GET', '/api/telem/fuel'); ok(r.j.rows.find(x => x.id === 't1').sent === null, 'and no “sent” mark is left behind'); REFUSE.delete('-1007001'); }
  ok((await TG.sendFuel('nows', 't1', 10)).error === 'bot_off', 'a workspace whose bot is not connected: nothing is sent (bot_off)');
  { const tk = TG.MAIN.token; TG.MAIN.token = ''; r = await boss.call('GET', '/api/telem/fuel'); ok(r.s === 200 && r.j.bot === false, 'the list says when the Telegram bot is not connected');
    SENT.length = 0; r = await boss.call('POST', '/api/telem/fuel/send', { trucks: ['t1'], again: true }); ok(r.s === 200 && r.j.results[0].ok === false && r.j.results[0].error === 'bot_off' && SENT.length === 0, 'and then nothing can be sent: the answer says why');
    r = await boss.call('POST', '/api/telem/fuel/send', { trucks: ['t3'] }); ok(r.j.results[0].error === 'no_group' && SENT.length === 0, 'a truck with no driver group is told so first, even while the bot is off'); TG.MAIN.token = tk; }
  ok((await TG.sendFuel('main', 'nope', 10)).error === 'none' && (await TG.sendFuel('main', 't3', 10)).error === 'no_group', 'sendFuel: an unknown truck, or one with no group, sends nothing');
  { const a = (await H.q("SELECT detail FROM audit WHERE action='telem.fuel.send' ORDER BY at DESC LIMIT 1")).rows[0]; ok(a && a.detail && a.detail.n >= 1 && Array.isArray(a.detail.trucks), 'sending is written to the audit log'); }

  /* ================= the mark follows the truck: stays while it hovers, goes when it is filled up, never older than 3 days ================= */
  await H.q("DELETE FROM kv WHERE ws='main' AND key='fuelSent'");
  r = await boss.call('POST', '/api/telem/fuel/send', { trucks: ['t1'] }); ok(r.j.results[0].ok === true, 'sent at 12 %');
  const fuelSent = async () => { const k = (await H.q("SELECT value FROM kv WHERE ws='main' AND key='fuelSent'")).rows[0]; return (k && k.value) || {}; };
  await pull([sam('501', '4381', 18), sam('502', '4382', 8), sam('503', '4383', 9)]); r = await boss.call('GET', '/api/telem/fuel');
  ok(!r.j.rows.some(x => x.id === 't1') && (await fuelSent()).t1, 'it takes on a little (18 %, above the level): it leaves the list, the mark is kept (a tank reading can wobble)');
  await pull([sam('501', '4381', 13), sam('502', '4382', 8), sam('503', '4383', 9)]); r = await boss.call('GET', '/api/telem/fuel');
  ok(r.j.rows.find(x => x.id === 't1') && r.j.rows.find(x => x.id === 't1').sent && r.j.rows.find(x => x.id === 't1').sent.v === 12, 'and when it wobbles back down it is the same case: still marked as sent');
  await pull([sam('501', '4381', 60), sam('502', '4382', 8), sam('503', '4383', 9)]); r = await boss.call('GET', '/api/telem/fuel');
  ok(!r.j.rows.some(x => x.id === 't1') && !(await fuelSent()).t1, 'it is filled up (60 %): it leaves the list and the mark is gone');
  await pull([sam('501', '4381', 11), sam('502', '4382', 8), sam('503', '4383', 9)]); r = await boss.call('GET', '/api/telem/fuel');
  ok(r.j.rows.find(x => x.id === 't1') && r.j.rows.find(x => x.id === 't1').sent === null, 'next time it runs low it is a new case: nothing marked');
  SENT.length = 0; r = await boss.call('POST', '/api/telem/fuel/send', { trucks: ['t1'] }); ok(r.j.results[0].ok === true && msgs('-1007001').length === 1, 'and it can be sent again without “again”');
  await H.q("INSERT INTO kv(ws,key,value) VALUES('main','fuelSent',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ t1: { at: Date.now() - 4 * DAY, by: 'Old', v: 12 }, t2: { at: Date.now() - 1000, by: 'New', v: 8 }, gone: { at: Date.now(), by: 'x', v: 1 } })]);
  r = await boss.call('GET', '/api/telem/fuel'); ok(r.j.rows.find(x => x.id === 't1').sent === null && r.j.rows.find(x => x.id === 't2').sent && r.j.rows.find(x => x.id === 't2').sent.by === 'New', 'a mark older than 3 days is not shown; a young one is');
  await pull([sam('501', '4381', 11), sam('502', '4382', 8), sam('503', '4383', 9)]); { const m = await fuelSent(); ok(!m.t1 && m.t2 && m.gone, 'the next snapshot clears the old mark (and keeps a young one: its truck is still low)'); }
  await H.q("INSERT INTO kv(ws,key,value) VALUES('main','fuelSent',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ t1: { at: Date.now() - 4 * DAY, by: 'Old', v: 12 } })]);
  SENT.length = 0; r = await boss.call('POST', '/api/telem/fuel/send', { trucks: ['t1'] }); ok(r.j.results[0].ok === true && msgs('-1007001').length === 1, 'a mark older than 3 days does not stop a new send, even before the next snapshot has cleaned it away');
  await pull([sam('501', '4381', 11), sam('502', '4382', 8, { at: ago(1000) }), sam('503', '4383', 9)]);

  /* ================= the tab ================= */
  r = await setKv({ tg: { tz: 'UTC', lowPct: 40, fuelAuto: false } }); ok(r.s === 200, 'alert level 40 % for the screen checks (four trucks are low)');
  await H.q("DELETE FROM kv WHERE ws='main' AND key='fuelSent'"); await pull([sam('501', '4381', 12), sam('502', '4382', 8, { def: 7 }), sam('503', '4383', 9), sam('504', '4384', 30), sam('505', '4385'), sam('506', '4386', 3)]);
  const openPage = async (email, pw) => {
    const jar = {}; const vc = new VirtualConsole(); vc.on('jsdomError', e => errs.push('JSDOM ' + e.message.slice(0, 200)));
    const html = await (await fetch(base + '/')).text();
    const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v;
      const rr = await fetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc = rr.headers.get('set-cookie'); if (sc) { const m = /(tf_sid=[^;]*)/.exec(sc); jar.v = m && m[1].endsWith('=') ? '' : m && m[1]; } return rr; };
    const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + '/', pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; } });
    const w = dom.window; w.print = () => {}; w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = function () {}; await sleep(700);
    const P = { w, d: w.document, ev: c => w.eval(c), click: s => { const e = typeof s === 'string' ? w.document.querySelector(s) : s; if (!e) throw new Error('no el ' + s); e.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); } };
    P.set = (sel, v) => { const e = w.document.querySelector(sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };
    P.set('#lem', email); P.set('#lpw', pw); P.click('[data-a=login]'); await sleep(1300); P.ev('window.pullRemote=async()=>{}'); return P;
  };
  const rowsOf = D0 => [...D0.querySelectorAll('#c .fur')].map(e => ({ id: e.dataset.furow, num: txt(e.querySelector('.smt b')), pct: txt(e.querySelector('.fup')), btn: e.querySelector('[data-a=fuSend]'), text: txt(e) }));
  {
    const P = await openPage('boss@example.com', 'Correct-Horse-9!'), D0 = P.d;
    ok(P.ev('SAMN') > 0 && P.ev('smOn()') === true, 'the page knows Samsara is connected');
    P.ev('go("issues")'); await sleep(900);
    const tabs = [...D0.querySelectorAll('#c .tabs .tb')].map(e => txt(e));
    ok(/Samsara codes/.test(tabs[tabs.length - 2] || '') && /^Fuel/.test(tabs[tabs.length - 1] || ''), 'the Issues tabs end with “Samsara codes” and “Fuel”: ' + tabs.join(' | '));
    ok(/Fuel 4$/.test(tabs[tabs.length - 1]), 'the Fuel tab shows how many trucks are low (4)');
    P.click('[data-a=issueTab][data-v=fuel]'); await sleep(500);
    const R = rowsOf(D0); ok(R.map(x => x.num).join() === '4383,4381,4384,4382', 'under the company bands (Alpha Freight, then Beta Haul), the lowest tank first inside each: ' + R.map(x => x.num + ' ' + x.pct));
    ok(R.map(x => x.pct).join() === '9%,12%,30%,8%', 'each with its percent');
    ok(D0.querySelectorAll('#c .smcg').length === 2, 'two company bands (Alpha Freight, Beta Haul)');
    ok(/Ivan Petrov/.test(R.find(x => x.id === 't1').text), 'the driver’s name is on the row');
    ok(!R.find(x => x.id === 't3').btn && /No driver group/.test(R.find(x => x.id === 't3').text), 'the truck with no driver group has no Send button, it says “No driver group”');
    ok(R.filter(x => x.btn).length === 3 && R.filter(x => x.btn).every(x => /Send to driver group/.test(txt(x.btn))), 'the others have “Send to driver group”');
    ok(/Below 40% fuel/.test(txt(D0.querySelector('.fulv'))), 'the alert level is on the screen: ' + txt(D0.querySelector('.fulv')));
    ok(/does not post this into a driver group by itself/.test(txt(D0.querySelector('#c'))), 'the page says the bot does not post it by itself');
    ok(!!D0.querySelector('#c .fuinfo') && !D0.querySelector('#c .fuinfo').getAttribute('style') && /@media\(max-width:700px\)[^`]*\.fuhn\{display:none\}/.test(P.ev('[...document.head.querySelectorAll("style")].map(x=>x.textContent).join(" ")')), 'the explanation line is its own block, and on a phone the controls are made smaller so the trucks start higher up');
    { const cb = D0.querySelector('input[data-c=cFuelAuto]'); ok(cb && !cb.checked && !cb.disabled, 'the switch “The bot posts by itself” is off, and the owner may change it'); }
    ok(/Send all \(3\)/.test(txt(D0.querySelector('[data-a=fuSendAll]'))), '“Send all (3)”: only trucks that have a group and were not sent');
    // one truck
    SENT.length = 0; P.click('[data-furow=t2] [data-a=fuSend]'); await sleep(900);
    ok(msgs('-1007002').length === 1 && /Мало топлива/.test(msgs('-1007002')[0].b.text), 'Send posts one message into 4382’s own driver group');
    { const x = rowsOf(D0).find(z => z.id === 't2'); ok(/Sent to the driver group · .+ · \S+/.test(x.text) && x.btn && /Send again/.test(txt(x.btn)) && !x.btn.classList.contains('bp'), 'the row says it was sent, when and by whom; the button becomes the quiet “Send again”: ' + x.text); }
    ok(/Send all \(2\)/.test(txt(D0.querySelector('[data-a=fuSendAll]'))), '“Send all” counts only what is still to send (2)');
    // all
    SENT.length = 0; P.click('[data-a=fuSendAll]'); await sleep(400);
    ok(/Send to 2 driver group\(s\)\?/.test(txt(D0.querySelector('#md'))) && /4381 · 12%/.test(txt(D0.querySelector('#md'))) && /4384 · 30%/.test(txt(D0.querySelector('#md'))), 'Send all asks first, and names the trucks: ' + txt(D0.querySelector('#md')).slice(0, 160));
    ok(SENT.filter(x => x.m === 'sendMessage').length === 0, 'nothing is posted before the answer');
    P.click('[data-a=mdClose]'); await sleep(200); ok(SENT.filter(x => x.m === 'sendMessage').length === 0 && !D0.querySelector('#md').innerHTML.trim(), 'Cancel posts nothing');
    P.click('[data-a=fuSendAll]'); await sleep(300); P.click('[data-a=fuSendGo]'); await sleep(1100);
    ok(msgs('-1007001').length === 1 && msgs('-1007004').length === 1 && msgs('-1007002').length === 0, 'Send now posts to 4381 and 4384 (4382 was already sent)');
    ok(!D0.querySelector('[data-a=fuSendAll]') && rowsOf(D0).filter(x => /Sent to the driver group/.test(x.text)).length === 3, 'everything that can be sent is sent: “Send all” is gone, three rows show who/when');
    // the switch
    P.click('input[data-c=cFuelAuto]'); await sleep(300);
    ok(P.ev('S.tg.fuelAuto') === true, 'ticking the switch gives the bot the approval (saved in the settings)');
    await sleep(900);
    { const row = (await H.q("SELECT value FROM kv WHERE ws='main' AND key='tg'")).rows[0]; ok(row && row.value && row.value.fuelAuto === true, 'the server has fuelAuto = true'); }
    P.click('input[data-c=cFuelAuto]'); await sleep(500); ok(P.ev('S.tg.fuelAuto') === false && (await H.q("SELECT value FROM kv WHERE ws='main' AND key='tg'")).rows[0].value.fuelAuto === false, 'unticking it takes the approval back');
    // a truck that fills up leaves by itself
    await pull([sam('501', '4381', 80), sam('502', '4382', 8), sam('503', '4383', 9), sam('504', '4384', 30)]); await H.q("DELETE FROM kv WHERE ws='main' AND key='faultCk'");
    P.ev('FUF.at=0'); P.click('[data-a=fuRefresh]'); await sleep(1100);
    ok(rowsOf(D0).map(x => x.num).join() === '4383,4384,4382', 'Refresh: 4381 was filled up, so it left the tab by itself: ' + rowsOf(D0).map(x => x.num));
    ok(/Fuel 3$/.test([...D0.querySelectorAll('#c .tabs .tb')].map(e => txt(e)).pop()), 'and the number on the tab is 3 now');
    // a truck that filled up since this page was opened: Send is refused, nothing is posted, and the list lets it go
    await pull([sam('501', '4381', 80), sam('502', '4382', 8), sam('503', '4383', 9), sam('504', '4384', 90)]);
    SENT.length = 0; P.click('[data-furow=t4] [data-a=fuSend]'); await sleep(1100);
    ok(msgs('-1007004').length === 0 && /Not sent: 1 — this truck is not low on fuel any more/.test(txt(D0.querySelector('#ts'))), 'a truck that filled up since the page was opened is refused, nothing is posted, and the toast says why: ' + txt(D0.querySelector('#ts')));
    ok(!rowsOf(D0).some(x => x.id === 't4') && /Fuel 2$/.test([...D0.querySelectorAll('#c .tabs .tb')].map(e => txt(e)).pop()), 'and the list is read again: 4384 has left the tab (the number is 2 now)');
    await pull([sam('501', '4381', 80), sam('502', '4382', 8), sam('503', '4383', 9), sam('504', '4384', 30)]); P.ev('fuLoad()'); await sleep(700);
    ok(rowsOf(D0).map(x => x.num).join() === '4383,4384,4382', 'back to three trucks for the next checks: ' + rowsOf(D0).map(x => x.num));
    // two people at the same moment: a colleague has just sent 4382 while this page still shows it as not sent yet
    await H.q("DELETE FROM kv WHERE ws='main' AND key='fuelSent'"); P.ev('fuLoad()'); await sleep(700);
    ok(rowsOf(D0).filter(x => /Sent to the driver group/.test(x.text)).length === 0 && rowsOf(D0).filter(x => x.btn).length === 2, 'the page shows nothing as sent');
    SENT.length = 0; r = await boss.call('POST', '/api/telem/fuel/send', { trucks: ['t2'] }); ok(r.j.results[0].ok === true && msgs('-1007002').length === 1, 'a colleague sends 4382 (this page does not know yet)');
    P.click('[data-furow=t2] [data-a=fuSend]'); await sleep(1100);
    ok(msgs('-1007002').length === 1 && /already sent/.test(txt(D0.querySelector('#ts'))), 'pressing Send for it on this page posts nothing more (one message in the group, not two), and the toast says already sent: ' + txt(D0.querySelector('#ts')));
    ok(/Sent to the driver group/.test((rowsOf(D0).find(x => x.id === 't2') || {}).text || ''), 'and the list is read again: the row now shows who sent it');
    // the same with “Send all”
    await H.q("DELETE FROM kv WHERE ws='main' AND key='fuelSent'"); P.ev('fuLoad()'); await sleep(700);
    SENT.length = 0; await boss.call('POST', '/api/telem/fuel/send', { trucks: ['t2'] });
    P.click('[data-a=fuSendAll]'); await sleep(300); P.click('[data-a=fuSendGo]'); await sleep(1200);
    ok(msgs('-1007002').length === 1 && msgs('-1007004').length === 1, 'Send all with a colleague’s send in between: 4382 is not posted twice, 4384 goes out');
    // search
    P.set('#iq', '4384'); await sleep(300); ok(rowsOf(D0).map(x => x.num).join() === '4384', 'the search box filters the trucks'); P.set('#iq', 'zzzz'); await sleep(300); ok(/Nothing matches your search/.test(txt(D0.querySelector('#c'))), 'a search with no match says so'); P.set('#iq', ''); await sleep(200);
    // folding the company bands
    { const b = D0.querySelector('.smcg[data-p="sm_fuel"]'); ok(!!b, 'the company band folds under its own memory key'); P.click(b); await sleep(250);
      ok(rowsOf(D0).length < 3, 'folded: the trucks of that company are hidden'); P.click('[data-a=fuFoldAll][data-v="0"]'); await sleep(250); ok(rowsOf(D0).length === 3, '“Expand all” opens every band'); P.click('[data-a=fuFoldAll][data-v="1"]'); await sleep(250); ok(rowsOf(D0).length === 0, '“Collapse all” folds every band'); P.click('[data-a=fuFoldAll][data-v="0"]'); await sleep(250); }
    // Settings → Telegram has the same switch
    P.ev('go("profile");PG.pft="int";page()'); await sleep(500);
    { const cb = D0.querySelector('#ctgx input[data-c=cFuelAuto]'); ok(!!cb && !cb.checked, 'Settings → Integrations → Telegram has the same switch'); ok(/low fuel waits in Issues → Fuel/.test(txt(D0.querySelector('#ctgx'))), 'and the low-fuel field says low fuel waits in Issues → Fuel'); }
    { const onServer = async () => { const k = (await H.q("SELECT value FROM kv WHERE ws='main' AND key='tg'")).rows[0]; return k && k.value && k.value.fuelAuto; };
      const until = async (v) => { for (let i = 0; i < 50; i++) { if ((await onServer()) === v) return true; await sleep(100); } return false; };   // wait for the save to reach the server, not a fixed time
      P.click('#ctgx input[data-c=cFuelAuto]'); await until(true); await sleep(150);
      ok(P.ev('S.tg.fuelAuto') === true && !!D0.querySelector('#ctgx input[data-c=cFuelAuto]') && D0.querySelector('#ctgx input[data-c=cFuelAuto]').checked, 'ticking it there gives the approval, and the switch shows ticked when the page is drawn again');
      P.click('#ctgx input[data-c=cFuelAuto]'); await until(false); await sleep(150); ok(P.ev('S.tg.fuelAuto') === false && !D0.querySelector('#ctgx input[data-c=cFuelAuto]').checked, 'and unticking takes it back'); }
    // three languages: no raw key is ever on the screen
    for (const lg of ['uz', 'ru', 'en']) { P.ev(`S.lang="${lg}";theme();go("issues");PG.fl="fuel";page()`); await sleep(400); const c = txt(D0.querySelector('#c')); ok(!/\b(fu_[a-z_]+|i_fuel|sm_[a-z_]+)\b/.test(c) && /\d+%/.test(c), 'language ' + lg + ': the Fuel tab reads in words, no raw key: ' + c.slice(0, 90)); }
    ok(/Yoqilg‘i/.test((() => { P.ev('S.lang="uz";page()'); return txt(D0.querySelector('#c .tabs')); })()) && /Топливо/.test((() => { P.ev('S.lang="ru";page()'); return txt(D0.querySelector('#c .tabs')); })()), 'the tab is called Yoqilg‘i in Uzbek and Топливо in Russian'); P.ev('S.lang="en";page()');
    // a bot that is not connected: no Send buttons, and it says why
    P.ev('FUF.d.bot=false;page()'); await sleep(250); ok(!D0.querySelector('[data-a=fuSend]') && !D0.querySelector('[data-a=fuSendAll]') && /Telegram bot is not connected/.test(txt(D0.querySelector('#c'))), 'when the Telegram bot is not connected there is nothing to press, and the page says why'); P.ev('FUF.d.bot=true;page()');
    // alert level 0
    P.ev('FUF.d.low=0;page()'); await sleep(250); ok(/alert is off/.test(txt(D0.querySelector('#c'))) && rowsOf(D0).length === 0, 'with the alert level 0 the tab says the alert is off'); P.ev('FUF.d.low=40;page()');
    // nothing low at all
    P.ev('FUF.d.rows=[];page()'); await sleep(250); ok(/No truck is low on fuel right now/.test(txt(D0.querySelector('#c'))), 'an empty list says no truck is low');
    // no Samsara account: no Samsara tabs at all
    P.ev('window.__samn=SAMN;SAMN=0;go("issues");PG.fl="open";page()'); await sleep(300);
    ok(![...D0.querySelectorAll('#c .tabs .tb')].some(e => /Fuel|Samsara codes/.test(txt(e))) && [...D0.querySelectorAll('#c .tabs .tb')].length >= 5, 'without a Samsara account the Issues page has no Fuel tab (and no Samsara codes tab)'); P.ev('SAMN=window.__samn;page()'); await sleep(200);
    ok(errs.length === 0, 'no page error: ' + errs.join(' | '));
  }
  // a person who may only read: the list, the bars, the marks — and no buttons, no switch to change
  {
    r = await boss.call('POST', '/api/access', { user: miaId, deny: [], read: ['trucks'] });
    await pull([sam('501', '4381', 12), sam('502', '4382', 8), sam('503', '4383', 9), sam('504', '4384', 30)]);
    const P = await openPage('mia@example.com', 'Purple-Anchor-42'), D0 = P.d; P.ev('go("issues")'); await sleep(900); P.click('[data-a=issueTab][data-v=fuel]'); await sleep(600);
    ok(rowsOf(D0).length === 4 && !D0.querySelector('[data-a=fuSend]') && !D0.querySelector('[data-a=fuSendAll]'), 'a read-only person sees the trucks but has no Send buttons');
    { const cb = D0.querySelector('input[data-c=cFuelAuto]'); ok(!cb || cb.disabled, 'and cannot change the switch'); }
    P.ev('C.cFuelAuto({checked:true})'); await sleep(400); ok(P.ev('S.tg.fuelAuto') !== true, 'and even a direct call of the switch does nothing for her');
    ok(errs.length === 0, 'no page error for her: ' + errs.join(' | '));
  }
  // a viewer (the read-only role): sees the list and may refresh it (that only reads)
  {
    r = await boss.call('POST', '/api/users', { name: 'Vic Viewer', username: 'vic', email: 'vic@example.com', role: 'viewer', password: 'Silver-Mountain-31' }); ok(r.s === 200, 'a viewer is made');
    const P = await openPage('vic@example.com', 'Silver-Mountain-31'), D0 = P.d; P.ev('go("issues")'); await sleep(900); P.click('[data-a=issueTab][data-v=fuel]'); await sleep(600);
    ok(rowsOf(D0).length === 4 && !D0.querySelector('[data-a=fuSend]') && !D0.querySelector('[data-a=fuSendAll]'), 'a viewer sees the trucks and has no Send buttons');
    P.ev('FUF.at=0'); P.click('[data-a=fuRefresh]'); await sleep(900);
    ok(P.ev('FUF.at') > 0, 'and Refresh works for a viewer (it only reads)');
    ok(errs.length === 0, 'no page error for the viewer: ' + errs.join(' | '));
  }
  H.finish();
})().catch(e => { console.error(e && e.stack || e); if (H) { H.ok(false, 'the test stopped with an error: ' + (e && e.message)); H.finish(); } else process.exit(1); });
