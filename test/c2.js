'use strict';
// C2: serious fault codes and low fuel / DEF → a message to the managers (and the truck's group) + an issue; the Samsara pull that feeds it (fake Telegram + fake Samsara, no network).
const W = require('../lib/watch');
const SENT = []; const realFetch = global.fetch; const SAM = []; let SAMDATA = null;
global.fetch = async (u, o) => {
  const url = String(u);
  if (url.startsWith('https://api.telegram.org/bot')) {
    const m = url.split('/').pop(), b = o && typeof o.body === 'string' ? JSON.parse(o.body) : {}; SENT.push({ m, b });
    const res = m === 'getMe' ? { ok: true, result: { username: 'testbot', id: 7 } } : { ok: true, result: { message_id: SENT.length } };
    return { json: async () => res };
  }
  if (url.startsWith('https://api.samsara.com/')) {
    const U = new URL(url), p = U.pathname, J = (j, st = 200) => ({ ok: st < 300, status: st, json: async () => j }); SAM.push({ p, q: Object.fromEntries(U.searchParams) });
    if (p === '/fleet/vehicles') return J({ data: [{ id: '501', name: '4381', vin: '3AKJHHDR9NSMR9807' }, { id: '502', name: '4382' }, { id: '503', name: '9999' }], pagination: { hasNextPage: false } });
    if (p === '/fleet/vehicles/stats') return J({ data: SAMDATA, pagination: { hasNextPage: false } });
    return J({ message: 'unknown ' + p }, 404);
  }
  return realFetch(u, o);
};
(async () => {
  const H = await require('./_h').boot(54347, { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_WEBHOOK_SECRET: 'hooksecret-hooksecret-1234567890' }), { ok, sleep } = H;
  const TG = require('../lib/telegram'), SERVER = require('../server.js');

  /* ---------------- pure ---------------- */
  const L = (lights, codes, cel) => ({ lights, cel: cel === undefined ? lights.length > 0 : cel, codes: codes || [] });   // `at` is filled in by run(): ten minutes before the simulated “now”
  const C1 = { src: 'J1939', code: 'SPN 3226 · FMI 2', desc: 'Aftertreatment NOx — Data erratic' }, C2 = { src: 'J1939', code: 'SPN 100 · FMI 1', desc: 'Engine oil pressure — Low' };
  ok(W.severity(null) === 0 && W.severity(L([], [])) === 0 && W.severity(L(['stop'], [C1])) === 3 && W.severity(L(['protect'])) === 3 && W.severity(L(['warning'], [C1])) === 2 && W.severity(L([], [], true)) === 2 && W.severity(L(['emissions'])) === 1 && W.severity(L([], [C1], false)) === 1, 'severity: red lamp 3 · amber lamp or check-engine light 2 · emissions lamp or a code alone 1 · nothing 0');
  ok(W.levelOf('stop') === 'stop' && W.levelOf('x') === 'warn' && W.levelOf(undefined) === 'warn' && W.lowOf(undefined) === 15 && W.lowOf(0) === 0 && W.lowOf(99) === 40 && W.lowOf('20') === 20 && W.lowOf('abc') === 15, 'settings: the default level is “warning and red”, the default low mark is 15 %, 0 turns it off');
  { const now = Date.now(), H1 = 3600e3; let st; const run = (snap, o = {}) => { const t = o.now ?? now, at = new Date(t - 600e3).toISOString(), sn = {}; for (const [k, v] of Object.entries(snap)) sn[k] = v && v.at === undefined ? { ...v, at } : v; const r = W.decide(st, sn, { lvl: 'warn', low: 15, now, seq: o.seq ?? Math.random(), ...o }); st = r.state; return r.events; };
    let e = run({ f: L(['warning'], [C1]) }); ok(e.length === 1 && e[0].type === 'fault' && e[0].sev === 2 && e[0].codes.length === 1, 'decide: an amber lamp → one “fault” event');
    e = run({ f: L(['warning'], [C1]) }); ok(e.length === 0, 'the same trouble in the next snapshot → silence');
    e = run({ f: L(['warning'], [C1, C2]) }, { now: now + 2 * H1 }); ok(e.length === 0, 'a new code a little later on a truck already in trouble → silence (not more than every 6 hours)');
    e = run({ f: L(['warning'], [C1, C2]) }, { now: now + 7 * H1 }); ok(e.length === 0, 'the new code was already counted → silence');
    e = run({ f: L(['stop'], [C1, C2]) }, { now: now + 8 * H1 }); ok(e.length === 1 && e[0].type === 'faultMore' && e[0].sev === 3, 'the red lamp comes on → “more” event');
    e = run({ f: L([], []) }, { now: now + 9 * H1 }); ok(e.length === 0 && st.clear === 1, 'gone in one snapshot: not yet (a lamp can blink off)');
    e = run({ f: L(['warning'], [C1]) }, { now: now + 10 * H1 }); ok(e.length === 0 && st.clear === 0, 'it comes back: the count starts again, no new alert');
    run({ f: L([], []) }, { now: now + 11 * H1 }); e = run({ f: L([], []) }, { now: now + 12 * H1 }); ok(e.length === 1 && e[0].type === 'faultClear' && st.sev === 0, 'gone in two snapshots in a row → “clear” event');
    e = run({ f: L(['warning'], [C2]) }, { now: now + 13 * H1 }); ok(e.length === 1 && e[0].type === 'fault', 'a new trouble after it was cleared is news again');
    st = undefined; e = run({ f: L(['warning'], [C1]) }, { lvl: 'stop' }); ok(e.length === 0, 'level “only red”: an amber lamp is not told');
    e = run({ f: L(['stop'], [C1]) }, { lvl: 'stop' }); ok(e.length === 1, '… a red lamp is');
    st = undefined; e = run({ f: L([], [C1], false) }, { lvl: 'warn' }); ok(e.length === 0, 'level “warning and red”: a code with no lamp is not told');
    st = undefined; e = run({ f: L([], [C1], false) }, { lvl: 'any' }); ok(e.length === 1, 'level “any code”: it is');
    st = undefined; e = run({ f: L(['stop'], [C1]) }, { lvl: 'off' }); ok(e.length === 0, 'level “off”: nothing');
    st = undefined; e = run({ f: { ...L(['stop'], [C1]), at: new Date(now - 5 * H1).toISOString() } }); ok(e.length === 0, 'a reading older than 3 hours says nothing about now');
    st = undefined; const f0 = { ...L(['stop'], [C1]), at: new Date(now - 600e3).toISOString() }; e = W.decide(st, { f: f0 }, { lvl: 'warn', low: 15, now, seq: 'a' }); const again = W.decide(e.state, { f: f0 }, { lvl: 'warn', low: 15, now, seq: 'a' }); ok(e.events.length === 1 && again.events.length === 0 && again.state === e.state, 'the same snapshot looked at twice changes nothing');
    st = undefined; const fu = v => ({ fuel: { v } });
    e = run(fu(40)); ok(e.length === 0, 'fuel 40 % → nothing'); e = run(fu(14)); ok(e.length === 1 && e[0].type === 'lowFuel' && e[0].v === 14, 'fuel below 15 % → one alert');
    e = run(fu(10)); ok(e.length === 0, 'still low → no second alert'); e = run(fu(18)); ok(e.length === 0, 'a little up, still not “full” → quiet'); e = run(fu(12)); ok(e.length === 0, '… and low again right away → still quiet');
    e = run(fu(60)); e = run(fu(14)); ok(e.length === 1, 'after a fill-up the next drop is news again');
    st = undefined; e = run({ def: { v: 9 } }); ok(e.length === 1 && e[0].type === 'lowDef' && e[0].v === 9, 'DEF below 15 % → alert');
    st = undefined; e = run(fu(5), { low: 0 }); ok(e.length === 0, 'low mark 0 → fuel alerts are off');
    st = undefined; e = run(fu(18), { low: 20 }); ok(e.length === 1, 'the low mark is a setting (20 %)');
    st = undefined; e = run({ fuel: { v: 5, at: new Date(now - 6 * H1).toISOString() } }); ok(e.length === 0, 'an old fuel reading is ignored'); }
  ok(W.codeLines([C1, C2, C1, C2]) === 'SPN 3226 · FMI 2 — Aftertreatment NOx — Data erratic; SPN 100 · FMI 1 — Engine oil pressure — Low; SPN 3226 · FMI 2 — Aftertreatment NOx — Data erratic (+1)', 'code lines: three codes and “+n”');

  /* ---------------- the site and the bot ---------------- */
  const TZ = ['America/Chicago', 'Europe/London', 'Asia/Tashkent', 'Asia/Tokyo', 'Pacific/Auckland', 'Pacific/Honolulu'].find(z => { const h = TG.nowIn(z).h; return h >= 9 && h <= 20; });
  const hmShift = (hm, mins) => { const [h, m] = hm.split(':').map(Number), t = ((h * 60 + m + mins) % 1440 + 1440) % 1440; return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
  const boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner signs in');
  const PRIO = [{ id: 'p1', n: 'High' }, { id: 'p2', n: 'Medium' }, { id: 'p3', n: 'Low' }];
  const setKv = kv => boss.call('POST', '/api/sync', { kv });
  r = await setKv({ prio: PRIO, stat: [{ id: 's1', n: 'Active', w: true }], comps: [{ id: 'c1', n: 'Alpha Freight', mgr: '-1001001' }, { id: 'c2', n: 'Beta Haul', mgr: '-1002002', lang: 'ru' }], tg: { tz: TZ } }); ok(r.s === 200, 'settings saved');
  r = await boss.call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: 't1', d: { id: 't1', num: '4381', company: 'c1', status: 's1', vin: '3AKJHHDR9NSMR9807' } }, { c: 'trucks', id: 't2', d: { id: 't2', num: '4382', company: 'c2', status: 's1', tg: '-1007002' } }, { c: 'trucks', id: 't3', d: { id: 't3', num: '9999', company: 'c1', status: 's1', archived: true } }] }); ok(r.s === 200, 'trucks saved');
  r = await setKv({ tg: { tz: TZ, faultLvl: 'bogus' } }); ok(r.s === 400, 'a wrong fault level is refused');
  r = await setKv({ tg: { tz: TZ, lowPct: 55 } }); ok(r.s === 400, 'a low mark of 55 % is refused');
  r = await setKv({ tg: { tz: TZ, lowPct: 'x' } }); ok(r.s === 400, 'a low mark that is not a number is refused');
  r = await setKv({ tg: { tz: TZ, faultLvl: 'warn', lowPct: 15 } }); ok(r.s === 200, 'level and low mark are saved');
  const owner = (await H.q('SELECT * FROM users WHERE is_owner')).rows[0];
  await H.q("INSERT INTO tg_chats(chat_id,user_id,digest) VALUES('5001',$1,true)", [owner.id]);
  const hrs = n => new Date(Date.now() - n * 60e3).toISOString();
  const live = (trucks, at) => H.q("INSERT INTO kv(ws,key,value) VALUES('main','telemLive',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ at: at || new Date().toISOString(), trucks, errors: [] })]);
  const tick = async () => { SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(250); };
  const msgs = chat => SENT.filter(x => x.m === 'sendMessage' && String(x.b.chat_id) === String(chat));
  const issues = async () => (await H.q("SELECT data FROM records WHERE ws='main' AND coll='issues' ORDER BY updated_at")).rows.map(x => x.data);
  const putSt = v => H.q("INSERT INTO kv(ws,key,value) VALUES('main','tg_state',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(v)]);
  const FC = (lights, codes) => ({ at: hrs(5), lights, cel: lights.length > 0, codes });

  // 1) an amber lamp + a code + low fuel on truck 4381
  await putSt({}); await live({ t1: { f: FC(['warning'], [C1]), fuel: { v: 12, at: hrs(5) } }, t3: { f: FC(['stop'], [C1]) } }, new Date().toISOString());
  await tick();
  { const L1 = await issues(); ok(L1.length === 1, 'one issue is made (an archived truck is left alone)');
    const i = L1[0] || {}; ok(i.src === 'fault' && i.tid === 't1' && i.title === '4381' && i.status === 'open' && /SPN 3226/.test(i.desc) && /lamps: warning/.test(i.desc) && i.pr === 'p2', 'the issue: unit as title, the code and the lamp in the text, Medium priority for an amber lamp');
    const m = msgs('-1001001'); const fm = m.find(x => /Fault code — truck 4381/.test(x.b.text));
    ok(fm && /SPN 3226/.test(fm.b.text) && fm.b.reply_markup && fm.b.reply_markup.inline_keyboard.flat().some(b => /^i:take:/.test(b.callback_data)), 'the managers group gets the fault with the issue buttons');
    ok(m.some(x => /Low fuel — truck 4381.*12%/.test(x.b.text)), 'and a low fuel message');
    ok(msgs('5001').some(x => /Fault code — truck 4381/.test(x.b.text)), 'the owner’s private chat gets it too (like any issue)'); }
  await tick(); ok(SENT.filter(x => x.m === 'sendMessage').length === 0, 'the next minute: nothing new');
  // 2) the same lamp in the next snapshot, with a second code a minute later → no new issue
  await live({ t1: { f: FC(['warning'], [C1, C2]), fuel: { v: 11, at: hrs(5) } } }, new Date(Date.now() + 1000).toISOString()); await tick();
  ok((await issues()).length === 1 && SENT.filter(x => x.m === 'sendMessage').length === 0, 'a new code soon after: no second issue, no new message (6-hour rule); still low fuel: no second alert');
  // 3) the lamp goes off, twice → “gone”
  await live({ t1: { f: FC([], []), fuel: { v: 11, at: hrs(5) } } }, new Date(Date.now() + 2000).toISOString()); await tick(); ok(SENT.filter(x => x.m === 'sendMessage' && /gone/.test(x.b.text)).length === 0, 'gone once: not told yet');
  await live({ t1: { f: FC([], []), fuel: { v: 11, at: hrs(5) } } }, new Date(Date.now() + 3000).toISOString()); await tick();
  { ok(msgs('-1001001').some(x => /fault code is gone/.test(x.b.text)), 'gone twice: the managers are told');
    const i = (await issues())[0]; ok(i.status === 'open' && i.fcl > 0 && i.log.some(l => l.act === 'fault:cleared'), 'the issue stays open, marked “code gone” with a log line'); }
  // 4) it comes back while the issue is still open → the same issue gets the new text
  await live({ t1: { f: FC(['stop'], [C2]) } }, new Date(Date.now() + 4000).toISOString()); await tick();
  { const L2 = await issues(); ok(L2.length === 1 && /SPN 100/.test(L2[0].desc) && !L2[0].fcl, 'it comes back: the open issue gets the new code (no second issue), the “gone” mark is removed');
    ok(msgs('-1001001').some(x => /Fault code|More fault codes/.test(x.b.text) && /SPN 100/.test(x.b.text)), 'and the managers are told again'); }
  // 5) the issue is closed, a new trouble → a new issue
  { const i = (await issues())[0]; await H.q("UPDATE records SET data = data || '{\"status\":\"closed\"}'::jsonb WHERE ws='main' AND coll='issues' AND id=$1", [i.id]); }
  await live({ t1: { f: FC([], []) } }, new Date(Date.now() + 5000).toISOString()); await tick(); await live({ t1: { f: FC([], []) } }, new Date(Date.now() + 6000).toISOString()); await tick();
  await live({ t1: { f: FC(['warning'], [C1]) } }, new Date(Date.now() + 7000).toISOString()); await tick();
  ok((await issues()).filter(x => x.status === 'open').length === 1 && (await issues()).length === 2, 'after the issue was closed, a new trouble makes a new issue');
  // 6) another company: Russian text, the truck's own group for fuel
  await live({ t2: { f: FC(['stop'], [C2]), fuel: { v: 8, at: hrs(5) }, def: { v: 7, at: hrs(5) } } }, new Date(Date.now() + 8000).toISOString()); await tick();
  { ok(msgs('-1002002').some(x => /Код неисправности — грузовик 4382/.test(x.b.text)), 'Beta Haul’s managers get it in Russian');
    ok(msgs('-1007002').some(x => /Мало топлива — грузовик 4382.*8%/.test(x.b.text)) && msgs('-1007002').some(x => /Мало DEF/.test(x.b.text)) && !msgs('-1007002').some(x => /Код неисправности/.test(x.b.text)), 'the truck’s own group gets the fuel and DEF messages (not the fault)');
    ok((await issues()).find(x => x.tid === 't2').pr === 'p1', 'a red lamp → High priority'); }
  // 7) quiet hours: held back, told when they end
  { const n = TG.nowIn(TZ).hm; await setKv({ tg: { tz: TZ, faultLvl: 'warn', lowPct: 15, quiet: { on: true, from: hmShift(n, -30), to: hmShift(n, 30) } } });
    await putSt({}); await H.q("DELETE FROM records WHERE ws='main' AND coll='issues'");
    await live({ t1: { f: FC(['warning'], [C1]), fuel: { v: 9, at: hrs(5) } } }, new Date(Date.now() + 9000).toISOString()); await tick();
    ok(SENT.filter(x => x.m === 'sendMessage').length === 0 && (await issues()).length === 0, 'quiet hours: no message and no issue yet');
    await tick(); ok(SENT.filter(x => x.m === 'sendMessage').length === 0, 'still quiet a minute later');
    await setKv({ tg: { tz: TZ, faultLvl: 'warn', lowPct: 15, quiet: { on: false, from: hmShift(n, -30), to: hmShift(n, 30) } } }); await tick();
    ok(msgs('-1001001').some(x => /Fault code — truck 4381/.test(x.b.text)) && msgs('-1001001').some(x => /Low fuel/.test(x.b.text)) && (await issues()).length === 1, 'when the quiet hours end, everything that waited is sent once'); }
  // 8) levels and the low mark from Settings
  await setKv({ tg: { tz: TZ, faultLvl: 'stop', lowPct: 0 } }); await putSt({}); await H.q("DELETE FROM records WHERE ws='main' AND coll='issues'");
  await live({ t1: { f: FC(['warning'], [C1]), fuel: { v: 3, at: hrs(5) } } }, new Date(Date.now() + 10000).toISOString()); await tick();
  ok(SENT.filter(x => x.m === 'sendMessage').length === 0 && (await issues()).length === 0, 'level “only red” and low mark 0: an amber lamp and 3 % fuel say nothing');
  await setKv({ tg: { tz: TZ, faultLvl: 'off', lowPct: 15 } }); await putSt({}); await live({ t1: { f: FC(['stop'], [C1]) } }, new Date(Date.now() + 11000).toISOString()); await tick();
  ok(SENT.filter(x => x.m === 'sendMessage').length === 0, 'level “off”: even a red lamp says nothing');

  /* ---------------- the Samsara pull ---------------- */
  r = await boss.call('POST', '/api/telem', { p: 'samsara', n: 'Main', key: 'samsara_api_' + 'x'.repeat(30) }); ok(r.s === 200, 'a Samsara account is added');
  const now = new Date().toISOString();
  SAMDATA = [
    { id: '501', name: '4381', faultCodes: { time: now, canBusType: 'J1939', j1939: { checkEngineLights: { warningIsOn: true, stopIsOn: false }, diagnosticTroubleCodes: [{ spnId: 3226, fmiId: 2, spnDescription: 'Aftertreatment NOx', fmiDescription: 'Data erratic', occurrenceCount: 3 }] } }, fuelPercents: { time: now, value: 13 }, defLevelMilliPercent: { time: now, value: 42000 } },
    { id: '502', name: '4382', fuelPercent: { time: now, value: 80 } },   // the snapshot's real name for the reading (the call is asked for "fuelPercents")
    { id: '503', name: '9999', fuelPercents: { time: now, value: 1 } },   // an archived truck on the site (the other spelling is read too)
    { id: '777', name: 'Not ours', fuelPercent: { time: now, value: 5 } }];
  SAM.length = 0; const wr = await SERVER.TM.watch('main');
  ok(wr && Object.keys(wr.trucks).sort().join() === 't1,t2', 'the pull keeps the trucks that are on the site (not the archived one, not strangers): ' + (wr && Object.keys(wr.trucks)));
  { const k = (await H.q("SELECT value FROM kv WHERE ws='main' AND key='telemLive'")).rows[0].value, t = k.trucks.t1;
    ok(t && t.f && t.f.lights.join() === 'warning' && t.f.cel === true && t.f.codes[0].code === 'SPN 3226 · FMI 2' && /Aftertreatment NOx/.test(t.f.codes[0].desc) && t.fuel.v === 13 && t.def.v === 42, 'faults (lamp, code, text), fuel and DEF (milli-percent → percent) are stored');
    ok(k.trucks.t2 && !k.trucks.t2.f && k.trucks.t2.fuel.v === 80, 'a truck with no fault code has only its fuel');
    ok(SAM.filter(x => x.p === '/fleet/vehicles/stats').every(x => x.q.types.split(',').length <= 3), 'Samsara gets at most 3 types a request'); }

  /* ---------------- Issues → "Samsara codes": the list for the team, and the marks ---------------- */
  {
    const n0 = SAM.length;
    r = await boss.call('GET', '/api/telem/faults'); ok(r.s === 200 && r.j.connected === true && Array.isArray(r.j.rows), 'the codes list answers');
    const t1 = (r.j.rows || []).find(x => x.id === 't1');
    ok(t1 && t1.sev === 2 && t1.num === '4381' && t1.company === 'c1' && t1.codes[0].code === 'SPN 3226 · FMI 2' && t1.codes[0].ck === null && !r.j.rows.some(x => x.id === 't2' || x.id === 't3'), 'it lists a truck that reports a code (amber lamp = 2); a truck with only fuel, an archived truck and strangers are not in it');
    ok(SAM.length === n0, 'reading the list does not ask Samsara');
    r = await boss.call('GET', '/api/telem/faults?refresh=1'); ok(r.s === 200 && r.j.wait === 0 && SAM.length > n0, 'a refresh on request asks Samsara');
    const n1 = SAM.length; r = await boss.call('GET', '/api/telem/faults?refresh=1'); ok(r.s === 200 && r.j.wait > 0 && SAM.length === n1, 'a second refresh within 90 seconds waits and asks Samsara nothing');
    const key = t1.codes[0].k;
    ok(key === 'J1939|SPN 3226 · FMI 2', 'the key of a code is its source and code: ' + key);
    r = await boss.call('POST', '/api/telem/faults/check', { truck: 't1', keys: [key], issue: 'isX1' }); ok(r.s === 200 && r.j.marks[key] && r.j.marks[key].issue === 'isX1' && r.j.marks[key].by, 'a code is marked checked, with who and the issue made from it');
    r = await boss.call('GET', '/api/telem/faults'); { const c = r.j.rows.find(x => x.id === 't1').codes[0].ck; ok(c && c.by && c.at && c.issue === 'isX1', 'the mark comes back with the list'); }
    r = await boss.call('POST', '/api/telem/faults/check', { truck: 't1', keys: [key], on: false }); r = await boss.call('GET', '/api/telem/faults'); ok(r.j.rows.find(x => x.id === 't1').codes[0].ck === null, 'a mark can be taken back');
    r = await boss.call('POST', '/api/telem/faults/check', { truck: 'bad id', keys: ['x'] }); ok(r.s === 400, 'a bad truck id is refused');
    r = await boss.call('POST', '/api/telem/faults/check', { truck: 't1', keys: [] }); ok(r.s === 400, 'no code is refused');
    r = await boss.call('POST', '/api/telem/faults/check', { truck: 't1', keys: ['x'], issue: 'bad id' }); ok(r.s === 400, 'a bad issue id is refused');
    r = await boss.call('POST', '/api/telem/faults/check', { truck: 'nope', keys: ['x'] }); ok(r.s === 404, 'a truck that is not on the site is 404');
    ok(!(await H.q("SELECT 1 FROM kv WHERE ws='main' AND key='faultCk' AND value::text LIKE '%\"t1\"%'")).rows.length, 'taking the last mark back leaves nothing stored for the truck');
    // one person sees only Beta (c2): not Alpha's truck, cannot mark it
    r = await boss.call('POST', '/api/users', { name: 'Mia Office', username: 'mia', email: 'mia@example.com', role: 'member', password: 'Blue-Tractor-77', companies: ['c2'] }); ok(r.s === 200 && r.j.id, 'a member who sees only Beta'); const miaId = r.j.id;
    const mia = H.client(); await mia.login('mia@example.com', 'Blue-Tractor-77');
    r = await mia.call('GET', '/api/telem/faults'); ok(r.s === 200 && !r.j.rows.some(x => x.id === 't1'), 'a person who does not see Alpha does not see its truck’s codes');
    r = await mia.call('POST', '/api/telem/faults/check', { truck: 't1', keys: [key] }); ok(r.s === 404, 'and cannot mark them');
    // a person who may only read the Trucks section sees the list, cannot mark
    r = await boss.call('POST', '/api/access', { user: miaId, deny: [], read: ['trucks'] }); ok(r.s === 200, 'the Trucks section is set to “only read” for her');
    r = await mia.call('GET', '/api/telem/faults'); ok(r.s === 200, 'a read-only person can see the list');
    r = await mia.call('POST', '/api/telem/faults/check', { truck: 't2', keys: [key] }); ok(r.s === 403, 'and cannot change a mark');
    r = await boss.call('POST', '/api/access', { user: miaId, deny: ['trucks'], read: [] });
    r = await mia.call('GET', '/api/telem/faults'); ok(r.s === 403, 'a person without the Trucks section cannot see it');
    r = await (H.client()).call('GET', '/api/telem/faults'); ok(r.s === 401, 'nor can a stranger');
  }
  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
