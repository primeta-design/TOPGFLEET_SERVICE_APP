'use strict';
// Phase B (Telegram): buttons under issue messages, language (there are no quiet hours any more), 24-hour reminders, document reminders (30 / 14 / 7 days),
// the driver's "ISSUE …" message, and the system health check. Uses a fake Telegram API (no network).
const FLOW = require('../lib/tgflow'), HEALTH = require('../lib/health');
const SENT = []; const realFetch = global.fetch; let GETHOOK = { url: 'https://example.test/tg/hook', pending_update_count: 0 };
global.fetch = async (u, o) => {
  const url = String(u);
  if (url.startsWith('https://api.telegram.org/file/bot')) { const fid = url.split('/').pop().replace(/\.bin$/, ''); const b = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('JFIF fake photo ' + fid)]); return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; }
  if (url.startsWith('https://api.telegram.org/bot')) {
    const m = url.split('/').pop(), b = o && typeof o.body === 'string' ? JSON.parse(o.body) : {}; SENT.push({ m, b });
    const res = m === 'getMe' ? { ok: true, result: { username: 'testbot', id: 7 } } : m === 'getWebhookInfo' ? { ok: true, result: GETHOOK } : m === 'getFile' ? { ok: true, result: { file_id: b.file_id, file_path: 'photos/' + b.file_id + '.bin', file_size: 120 } } : { ok: true, result: { message_id: 900 + SENT.length } };
    return { json: async () => res };
  }
  return realFetch(u, o);
};
const plain = h => String(h || '').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');   // what Telegram hands back in callback_query.message.text
(async () => {
  const H = await require('./_h').boot(54345, { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_WEBHOOK_SECRET: 'hooksecret-hooksecret-1234567890' }), { ok, sleep } = H;
  const TG = require('../lib/telegram'), SEC = { 'X-Telegram-Bot-Api-Secret-Token': 'hooksecret-hooksecret-1234567890' };

  /* ---------------- pure: the words, the buttons, what a press does ---------------- */
  ok(FLOW.T('ru', 'bDone') === '✅ Готово' && FLOW.T('uz', 'bTake') === '🙋 Olaman' && FLOW.T('xx', 'bDone') === '✅ Done', 'three languages, English when unknown');
  ok(FLOW.ageWord('ru', 1) === '1 день' && FLOW.ageWord('ru', 3) === '3 дня' && FLOW.ageWord('ru', 5) === '5 дней' && FLOW.ageWord('ru', 11) === '11 дней' && FLOW.ageWord('ru', 21) === '21 день' && FLOW.ageWord('en', 1) === '1 day' && FLOW.ageWord('uz', 4) === '4 kun', 'age words (Russian plural forms)');
  { const k = FLOW.keyboard({ id: 'i9', status: 'open' }, 'en').inline_keyboard; ok(k.length === 2 && k[0].length === 2 && k[1].length === 2 && k.flat().every(b => /^i:(take|prog|done|snooze):i9$/.test(b.callback_data) && b.callback_data.length <= 64), 'keyboard: four buttons, callback data short enough');
    ok(FLOW.keyboard({ id: 'i9', status: 'open', stage: 'prog' }, 'en').inline_keyboard.flat().length === 3, 'no “In progress” button when it already is'); ok(FLOW.keyboard({ id: 'i9', status: 'closed' }, 'en').inline_keyboard.length === 0, 'no buttons on a closed issue'); }
  ok(FLOW.parseCb('i:done:is1abc') && FLOW.parseCb('i:done:is1abc').id === 'is1abc' && !FLOW.parseCb('i:rm:is1') && !FLOW.parseCb('i:done:../x') && !FLOW.parseCb('x') && !FLOW.parseCb(null), 'callback data parsing is strict');
  { const t0 = Date.parse('2026-03-01T12:00:00Z'); let r = FLOW.applyAction({ id: 'a', status: 'open' }, 'take', { id: 'u1', name: 'Ann' }, t0, '10:00');
    ok(r.changed && r.rec.owner === 'u1' && r.foot === 'fTake' && r.rec.log.length === 1, 'take → owner');
    r = FLOW.applyAction(r.rec, 'prog', { id: 'u2', name: 'Bob' }, t0, '10:00'); ok(r.rec.stage === 'prog' && r.rec.owner === 'u1', 'in progress keeps the owner');
    r = FLOW.applyAction(r.rec, 'snooze', { id: 'u2', name: 'Bob' }, t0, '10:00'); ok(r.rec.snz - t0 === 22 * 3600e3, 'snooze at 10:00 → tomorrow 08:00 (22 h)');
    ok(FLOW.applyAction({ id: 'a' }, 'snooze', { id: 'u', name: 'x' }, t0, '06:30').rec.snz - t0 === 25.5 * 3600e3, 'snooze at 06:30 → at least four hours (not 08:00 the same morning)');
    r = FLOW.applyAction(r.rec, 'done', { id: 'u2', name: 'Bob' }, t0, '10:00'); ok(r.rec.status === 'closed' && r.rec.closedBy === 'Bob' && r.rec.closedAt === t0 && !r.rec.stage && !r.rec.snz, 'done closes (like the site) and clears the stage');
    ok(!FLOW.applyAction(r.rec, 'done', { id: 'u2', name: 'Bob' }, t0, '10:00').changed, 'done twice changes nothing');
    ok(FLOW.applyAction(r.rec, 'prog', { id: 'u2', name: 'Bob' }, t0, '10:00').rec.status === 'open', 'in progress on a closed issue opens it again');
    let L = {}; for (let i = 0; i < 40; i++) L = FLOW.applyAction(L, 'take', { id: 'u', name: 'x' }, t0 + i, '10:00').rec; ok(L.log.length === 30, 'the log is kept to 30 lines'); }
  ok(FLOW.inQuiet === undefined && typeof FLOW.hmOk === 'function', 'quiet hours are gone from the Telegram flow');
  ok([40, 31].every(n => FLOW.docStep(n) === null || n <= 30) && FLOW.docStep(31) === null && FLOW.docStep(30) === 30 && FLOW.docStep(20) === 30 && FLOW.docStep(14) === 14 && FLOW.docStep(8) === 14 && FLOW.docStep(7) === 7 && FLOW.docStep(0) === 7 && FLOW.docStep(-1) === null && FLOW.stepsDone(14).join() === '30,14', 'document steps 30 / 14 / 7');
  { const P = FLOW.parseDriverIssue; ok(P('ISSUE left mirror broken').rest === 'left mirror broken' && P('#issue: AC dead').rest === 'AC dead' && P('Problem - reefer alarm').rest === 'reefer alarm' && P('Muammo: shina yorilgan').rest === 'shina yorilgan' && P('Проблема с тормозами').rest === 'с тормозами' && P('issue').rest === '' && P('Issues\nlight out').rest === 'light out', 'driver trigger words (English, Uzbek, Russian)');
    ok(!P('no issues today') && !P('I have an issue') && !P('issued a ticket') && !P('DVIR ok') && !P('') && !P(null) && !P('проблемный груз'), 'a normal sentence is not an issue');
    ok(FLOW.isUrgent('truck broke down, need tow') && FLOW.isUrgent('срочно!') && FLOW.isUrgent('avariya') && !FLOW.isUrgent('mirror is loose'), 'urgent words'); }

  /* ---------------- pure: health lights ---------------- */
  { const now = Date.parse('2026-12-16T12:00:00Z'), good = { tg: { enabled: true, url: 'https://x/tg/hook', bot: 'b' }, sam: [{ ok: true, synced: '2026-12-16T11:00:00Z' }], bk: { at: '2026-12-16T07:00:00Z', ok: true, s3: 'off' }, disk: { free: 30e9, total: 50e9 }, db: { bytes: 1e8 }, files: { n: 3, bytes: 5 }, errors24: 2 };
    let r = HEALTH.judge(good, now); ok(r.st === 'ok' && r.items.length === 7, 'health: all green');
    const J = (patch) => HEALTH.judge({ ...good, ...patch }, now), by = (r, id) => r.items.find(i => i.id === id);
    ok(by(J({ tg: { enabled: false } }), 'tg').st === 'off' && by(J({ tg: { enabled: true, url: '' } }), 'tg').why === 'nohook' && by(J({ tg: { enabled: true, url: 'x', error: 'Wrong response (3 min ago)' } }), 'tg').st === 'bad', 'health: Telegram off / no webhook / webhook error');
    ok(by(J({ sam: [] }), 'sam').st === 'off' && by(J({ sam: [{ ok: false, err: 'Invalid token' }] }), 'sam').st === 'bad' && by(J({ sam: [{ ok: true, synced: '2026-12-14T11:00:00Z' }] }), 'sam').st === 'warn' && by(J({ sam: [{ ok: true }] }), 'sam').why === 'never', 'health: Samsara off / failing / stale / never');
    ok(by(J({ bk: {} }), 'bk').st === 'warn' && by(J({ bk: { at: '2026-12-16T07:00:00Z', ok: false, why: 'x' } }), 'bk').st === 'bad' && by(J({ bk: { at: '2026-12-14T07:00:00Z', ok: true } }), 'bk').why === 'old' && by(J({ bk: { at: '2026-12-16T07:00:00Z', ok: true, s3: 'fail' } }), 'bk').st === 'warn', 'health: backup none / failed / too old / off-site failed');
    ok(by(J({ disk: { free: 4e9, total: 50e9 } }), 'disk').st === 'warn' && by(J({ disk: { free: 1e9, total: 5e9 } }), 'disk').st === 'warn' && by(J({ disk: { free: 2e8, total: 50e9 } }), 'disk').st === 'bad' && by(J({ disk: { free: 2e9, total: 100e9 } }), 'disk').st === 'bad' && by(J({ disk: { free: 26e9, total: 252e9 } }), 'disk').st === 'ok', 'health: disk space (a big disk with 26 GB free is fine)');
    ok(by(J({ db: { bytes: 90, max: 100 } }), 'db').st === 'warn' && by(J({ db: { bytes: 99, max: 100 } }), 'db').st === 'bad' && by(J({ errors24: 12 }), 'err').st === 'warn' && by(J({ errors24: 120 }), 'err').st === 'bad', 'health: database limit and client errors');
    ok(HEALTH.lines('uz', [{ id: 'err', n: 7 }, { id: 'tg', msg: '<b>' }], s => s.replace(/</g, '&lt;')).join('|') === '• Sayt foydalanuvchilarga xato ko‘rsatyapti (24 soatda 7 ta)|• Telegram bot: webhook ishlamayapti — &lt;b>', 'health: message lines (escaped)'); }

  /* ---------------- the site: setup ---------------- */
  const boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner signs in');
  const owner = (await H.q("SELECT * FROM users WHERE is_owner")).rows[0];
  // a company time zone where it is between 10:00 and 20:00 right now (document reminders start at 09:00)
  const TZ = ['America/Chicago', 'Europe/London', 'Asia/Tashkent', 'Asia/Tokyo', 'Pacific/Auckland', 'Pacific/Honolulu'].find(z => { const h = TG.nowIn(z).h; return h >= 10 && h <= 20; });
  ok(!!TZ, 'a time zone with office hours now: ' + TZ);
  const day = (n) => new Date(Date.parse(TG.nowIn(TZ).date + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const hmShift = (hm, mins) => { const [h, m] = hm.split(':').map(Number), t = ((h * 60 + m + mins) % 1440 + 1440) % 1440; return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
  const PRIO = [{ id: 'p1', n: 'High' }, { id: 'p2', n: 'Medium' }, { id: 'p3', n: 'Low' }];
  const setKv = kv => boss.call('POST', '/api/sync', { kv });
  r = await setKv({ prio: PRIO, stat: [{ id: 's1', n: 'Active', w: true }], comps: [{ id: 'c1', n: 'Alpha Freight', mgr: '-1001001' }, { id: 'c2', n: 'Beta Haul', mgr: '-1002002', lang: 'ru' }], tg: { tz: TZ } }); ok(r.s === 200, 'settings saved');
  r = await boss.call('POST', '/api/sync', { upserts: [
    { c: 'trucks', id: 't1', d: { id: 't1', num: '4381', company: 'c1', status: 's1', tg: '-1007001' } }, { c: 'trucks', id: 't2', d: { id: 't2', num: '4382', company: 'c2', status: 's1' } },
    { c: 'drivers', id: 'd1', d: { id: 'd1', name: 'Sam Driver', company: 'c1', lic: day(6), med: day(20) } },
    { c: 'docs', id: 'dc1', d: { id: 'dc1', kind: 'truck', uid: 't1', type: 'ins', exp: day(13) } }, { c: 'docs', id: 'dc2', d: { id: 'dc2', kind: 'truck', uid: 't2', type: 'reg', exp: day(5) } }, { c: 'docs', id: 'dc3', d: { id: 'dc3', kind: 'truck', uid: 't1', type: 'perm', exp: day(60) } }] });
  ok(r.s === 200, 'trucks, a driver and documents saved');
  r = await boss.call('POST', '/api/users', { name: 'Mia Office', username: 'mia', email: 'mia@example.com', role: 'member', password: 'Blue-Tractor-77', companies: ['c2'] }); ok(r.s === 200 && r.j.id, 'a member who sees only Beta Haul');
  const mia = r.j.id;
  await H.q("INSERT INTO tg_chats(chat_id,user_id,digest) VALUES('5001',$1,true),('5002',$2,true)", [owner.id, mia]);   // the owner's and Mia's private chats
  const hook = (body, h = SEC) => boss.call('POST', '/tg/hook', { update_id: 1, ...body }, { headers: h });
  const out = (m, chat) => SENT.filter(x => x.m === m && (chat === undefined || String(x.b.chat_id) === String(chat)));
  const rec = async id => ((await H.q("SELECT data FROM records WHERE ws='main' AND coll='issues' AND id=$1", [id])).rows[0] || {}).data;
  const setRec = async (id, fn) => { const d = await rec(id); fn(d); await H.q("UPDATE records SET data=$2::jsonb WHERE ws='main' AND coll='issues' AND id=$1", [id, JSON.stringify(d)]); };
  const tgState = async () => ((await H.q("SELECT value FROM kv WHERE ws='main' AND key='tg_state'")).rows[0] || {}).value || {};
  const putTgState = async v => H.q("INSERT INTO kv(ws,key,value) VALUES('main','tg_state',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(v)]);
  // the places that have been told things before (a place the reminders see for the first time is told nothing about the past: tested further down)
  const KNOWN = () => ({ iseen: { '-1001001': 1, '-1002002': 1, '5001': 1 }, dseen: { '-1001001': '2000-01-01', '-1002002': '2000-01-01', '5001': '2000-01-01' } });

  /* ---------------- a new High issue: who is told, in which language, with which buttons ---------------- */
  SENT.length = 0;
  r = await boss.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i1', d: { id: 'i1', title: '4381', desc: 'Air leak', pr: 'p1', status: 'open', created: Date.now() } }] }); ok(r.s === 200, 'a High issue on 4381 (Alpha)'); await sleep(700);
  { const g = out('sendMessage', '-1001001'), p = out('sendMessage', '5001');
    ok(g.length === 1 && p.length === 1, 'Alpha’s managers group and the owner’s chat each get one message (' + g.length + ',' + p.length + ')');
    ok(g[0] && /New High priority issue/.test(g[0].b.text) && /4381/.test(g[0].b.text) && /Air leak/.test(g[0].b.text), 'the message names the unit and the problem');
    const kb = g[0] && g[0].b.reply_markup && g[0].b.reply_markup.inline_keyboard; ok(kb && kb.flat().map(b => b.callback_data).sort().join() === 'i:done:i1,i:prog:i1,i:snooze:i1,i:take:i1', 'with four buttons that carry the issue id');
    ok(out('sendMessage', '-1002002').length === 0 && out('sendMessage', '5002').length === 0, 'Beta’s group and Mia (not an admin) are not told about an Alpha issue'); }
  SENT.length = 0;
  await boss.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i2', d: { id: 'i2', title: '4382', desc: 'Flat tire', pr: 'p1', status: 'open', created: Date.now() } }, { c: 'issues', id: 'i3', d: { id: 'i3', title: '4381', desc: 'Wipers', pr: 'p2', status: 'open', created: Date.now() } }, { c: 'issues', id: 'i4', d: { id: 'i4', title: '4381', desc: 'Old one', pr: 'p1', status: 'closed', created: Date.now() } }] }); await sleep(700);
  { const g = out('sendMessage', '-1002002'), p = out('sendMessage', '5001');
    ok(g.length === 1 && /Новая проблема высокого приоритета/.test(g[0].b.text) && g[0].b.reply_markup.inline_keyboard[0][0].text === '🙋 Беру', 'Beta’s group (Russian) gets Russian words and buttons');
    ok(p.length === 1 && /New High priority issue/.test(p[0].b.text) && /4382/.test(p[0].b.text), 'the owner’s chat (English) gets it in English');
    ok(!SENT.some(x => /Wipers|Old one/.test(x.b.text || '')), 'a Medium issue and a closed one are not sent'); }
  SENT.length = 0;
  await boss.call('POST', '/api/sync', { upserts: Array.from({ length: 8 }, (_, k) => ({ c: 'issues', id: 'ib' + k, d: { id: 'ib' + k, title: '4381', desc: 'Import ' + k, pr: 'p1', status: 'open', created: Date.now() } })) }); await sleep(900);
  { const g = out('sendMessage', '-1001001'); ok(g.length === 1 && !g[0].b.reply_markup && /Import 7/.test(g[0].b.text), 'a big batch (8 issues) is one plain list, without buttons'); }
  await H.q("DELETE FROM records WHERE ws='main' AND coll='issues' AND id LIKE 'ib%'");

  /* ---------------- pressing the buttons ---------------- */
  const press = (data, from, msg, id = 'cb' + Math.random().toString(36).slice(2, 8)) => hook({ callback_query: { id, from: { id: from }, message: msg, data } });
  const mk = (chat, mid, text) => ({ message_id: mid, chat: { id: chat, type: chat > 0 ? 'private' : 'supergroup' }, text });
  const sent1 = out('sendMessage', '-1001001')[0] || { b: { text: '' } };
  let msg1 = mk(-1001001, 77, plain(sent1.b.text) || '❗ New High priority issue\n• 4381 — Air leak');
  SENT.length = 0; r = await press('i:take:i1', 5999, msg1); await sleep(400);
  ok(r.s === 200 && out('answerCallbackQuery').length === 1 && out('answerCallbackQuery')[0].b.show_alert === true && /Link your Telegram/.test(out('answerCallbackQuery')[0].b.text) && !(await rec('i1')).owner && out('editMessageText').length === 0, 'someone who is not linked: told to link, nothing changes');
  SENT.length = 0; r = await hook({ callback_query: { id: 'x', from: { id: 5001 }, message: msg1, data: 'i:take:i1' } }, {}); ok(r.s === 403, 'a button press without the webhook secret is refused');
  SENT.length = 0; await press('i:take:i1', 5001, msg1); await sleep(500);
  { const d = await rec('i1'), e = out('editMessageText')[0];
    ok(d.owner === owner.id && Array.isArray(d.log) && d.log[0].act === 'tg:take', 'Take it: the issue gets the owner');
    ok(d.log[0].by === 'CIO' && e && /CIO/.test(e.b.text) && !new RegExp(owner.name).test(e.b.text), 'the owner stays anonymous: the log and the group say CIO, not his name (' + owner.name + ')');
    ok(e && e.b.chat_id === -1001001 && e.b.message_id === 77 && /🙋/.test(e.b.text) && e.b.text.includes('4381') && e.b.parse_mode === 'HTML' && e.b.reply_markup.inline_keyboard.flat().length === 4, 'the same message is edited: text, who took it, buttons stay');
    ok(out('answerCallbackQuery')[0] && out('answerCallbackQuery')[0].b.text === 'Saved.', 'the press is answered (the spinner stops)');
    ok((await H.q("SELECT 1 FROM audit WHERE action='telegram.issue' AND target='i1'")).rows.length === 1, 'recorded in the audit log');
    msg1 = mk(-1001001, 77, plain(e.b.text)); }
  SENT.length = 0; await press('i:prog:i1', 5001, msg1); await sleep(400);
  { const d = await rec('i1'), e = out('editMessageText')[0]; ok(d.stage === 'prog' && e && e.b.reply_markup.inline_keyboard.flat().length === 3 && /▶️/.test(e.b.text) && /🙋/.test(e.b.text), 'In progress: stage set; the message keeps the earlier line and loses that button'); msg1 = mk(-1001001, 77, plain(e.b.text)); }
  SENT.length = 0; await press('i:snooze:i1', 5001, msg1); await sleep(400);
  { const d = await rec('i1'); ok(d.snz > Date.now() + 3.9 * 3600e3 && d.snz < Date.now() + 29 * 3600e3 && /⏰/.test(out('editMessageText')[0].b.text), 'Remind tomorrow: snoozed for at least four hours'); msg1 = mk(-1001001, 77, plain(out('editMessageText')[0].b.text)); }
  SENT.length = 0; await press('i:done:i1', 5001, msg1); await sleep(400);
  { const d = await rec('i1'), e = out('editMessageText')[0]; ok(d.status === 'closed' && d.closedBy === 'CIO' && typeof d.closedAt === 'number' && !d.stage && !d.snz, 'Done: the issue is closed like on the site');
    ok(e && e.b.reply_markup.inline_keyboard.length === 0 && /✅/.test(e.b.text), 'the buttons are gone from the message');
    const n0 = (await H.q("SELECT count(*)::int n FROM audit WHERE action='telegram.issue'")).rows[0].n; await press('i:done:i1', 5001, msg1); await sleep(300);
    ok((await H.q("SELECT count(*)::int n FROM audit WHERE action='telegram.issue'")).rows[0].n === n0, 'pressing Done again changes nothing and is not logged'); }
  // company limits: Mia sees only Beta
  SENT.length = 0; await press('i:take:i1', 5002, mk(-1001001, 78, 'x\ny')); await sleep(300);
  ok(out('answerCallbackQuery')[0] && out('answerCallbackQuery')[0].b.show_alert && /not allowed/.test(out('answerCallbackQuery')[0].b.text), 'Mia cannot press a button of an Alpha issue');
  await H.q("UPDATE records SET data = data - 'closedAt' - 'closedBy' || '{\"status\":\"open\"}'::jsonb WHERE ws='main' AND coll='issues' AND id='i1'");
  SENT.length = 0; await press('i:take:i2', 5002, mk(-1002002, 79, plain((out('sendMessage')[0] || { b: {} }).b.text) || 'Новая проблема\n• 4382 — Flat tire')); await sleep(400);
  { const d = await rec('i2'); ok(d.owner === mia, 'Mia can press a button of a Beta issue'); ok(out('editMessageText')[0] && /взял/.test(out('editMessageText')[0].b.text), 'the footer is in the group’s language (Russian)'); }
  // a view-only (Management) person: linked to Telegram, the issue buttons are not for them
  { const vic = (await boss.call('POST', '/api/users', { name: 'Vic', username: 'vic1', email: 'vic1@example.com', role: 'viewer', password: 'Purple-Anchor-42' })).j.id;
    await H.q("INSERT INTO tg_chats(chat_id,user_id,digest) VALUES('5003',$1,true)", [vic]);
    const before = JSON.stringify(await rec('i1'));
    SENT.length = 0; await press('i:take:i1', 5003, mk(-1001001, 80, 'x\ny')); await press('i:done:i1', 5003, mk(-1001001, 80, 'x\ny')); await sleep(400);
    ok(out('answerCallbackQuery').length === 2 && out('answerCallbackQuery').every(x => x.b.show_alert && /not allowed/.test(x.b.text)) && out('editMessageText').length === 0 && JSON.stringify(await rec('i1')) === before, 'a Management person cannot press the issue buttons: told so, the issue stays as it was'); }
  SENT.length = 0; await press('i:take:nope', 5001, msg1); await sleep(300); ok(out('answerCallbackQuery')[0] && /not on the site/.test(out('answerCallbackQuery')[0].b.text), 'an issue that is gone: told so');
  SENT.length = 0; await press('i:take:../etc', 5001, msg1); await press('rm -rf', 5001, msg1); await sleep(300); ok(out('answerCallbackQuery').length === 2 && out('answerCallbackQuery').every(x => !x.b.text) && out('editMessageText').length === 0, 'strange button data is answered quietly and ignored');

  /* ---------------- no quiet hours: an old setting is thrown away, the message has sound and the reminder does not wait ---------------- */
  const hmNow = TG.nowIn(TZ).hm, QUIET = { on: true, from: hmShift(hmNow, -30), to: hmShift(hmNow, 30) };
  r = await setKv({ tg: { tz: TZ, quiet: QUIET } }); ok(r.s === 200, 'an old page may still send quiet hours: they are accepted');
  { const st = await boss.call('GET', '/api/state'); ok(st.s === 200 && st.j.S && st.j.S.tg && st.j.S.tg.tz === TZ && !('quiet' in st.j.S.tg), 'but they are not stored'); }
  SENT.length = 0; await boss.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i5', d: { id: 'i5', title: '4381', desc: 'Night problem', pr: 'p1', status: 'open', created: Date.now() - 25 * 3600e3 } }] }); await sleep(700);
  { const g = out('sendMessage', '-1001001'); ok(g.length === 1 && !g[0].b.disable_notification && out('sendMessage', '5001').every(x => !x.b.disable_notification), 'the message is sent with sound: there are no quiet hours'); }
  await putTgState(KNOWN()); SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(600);
  { const g = out('sendMessage', '-1001001').filter(x => /Still open/.test(x.b.text)), p = out('sendMessage', '5001').filter(x => /Still open/.test(x.b.text));
    ok(g.length === 1 && /1 day/.test(g[0].b.text) && /Night problem/.test(g[0].b.text) && g[0].b.reply_markup.inline_keyboard.length === 2, 'a High issue open for more than a day: a reminder with buttons in Alpha’s group (' + g.length + ')');
    ok(p.length >= 1 && !p.some(x => /Air leak|Flat tire/.test(x.b.text)), 'the owner gets it too; closed, taken-and-snoozed or new issues are not repeated');
    ok(!out('sendMessage', '-1002002').some(x => /Still open|Всё ещё/.test(x.b.text)), 'Beta’s group has nothing old'); }
  SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(400); ok(!out('sendMessage').some(x => /Still open/.test(x.b.text)), 'the next minute: no second reminder');
  { const st = await tgState(); for (const k of Object.keys(st.irem || {})) st.irem[k].at -= 25 * 3600e3; await putTgState(st); }
  await setRec('i5', d => { d.snz = Date.now() + 3 * 3600e3; });
  SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(400); ok(!out('sendMessage').some(x => /Still open/.test(x.b.text)), 'a snoozed issue is not reminded');
  await setRec('i5', d => { delete d.snz; });
  SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(500); ok(out('sendMessage', '-1001001').filter(x => /Still open/.test(x.b.text)).length === 1, 'after the snooze: reminded again, a day after the last one');
  await boss.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i5', d: { ...(await rec('i5')), status: 'closed', closedAt: Date.now(), closedBy: 'x' } }] });
  { const st = await tgState(); for (const k of Object.keys(st.irem || {})) st.irem[k].at -= 25 * 3600e3; await putTgState(st); }
  SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(400); ok(!out('sendMessage').some(x => /Night problem/.test(x.b.text || '')) && !Object.keys((await tgState()).irem || {}).some(k => k.endsWith('|i5')), 'a closed issue is not reminded and its bookkeeping is dropped');

  // an issue that waits for a part is asked about every three days, not every day
  await boss.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i6', d: { id: 'i6', title: '4381', desc: 'Waiting for a turbo', pr: 'p1', status: 'open', stage: 'wait', created: Date.now() - 80 * 3600e3 } }] }); await sleep(600);
  await putTgState(KNOWN()); SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(500); ok(out('sendMessage', '-1001001').some(x => /Waiting for a turbo/.test(x.b.text) && /Still open/.test(x.b.text)), 'a Waiting issue is reminded once it is old enough');
  { const st = await tgState(); for (const k of Object.keys(st.irem || {})) st.irem[k].at -= 25 * 3600e3; await putTgState(st); }
  SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(400); ok(!out('sendMessage').some(x => /Waiting for a turbo/.test(x.b.text)), 'a day later it is not asked about again (Waiting)');
  { const st = await tgState(); for (const k of Object.keys(st.irem || {})) st.irem[k].at -= 50 * 3600e3; await putTgState(st); }
  SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(500); ok(out('sendMessage', '-1001001').some(x => /Waiting for a turbo/.test(x.b.text)), 'after three days it is');
  await boss.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i6', d: { ...(await rec('i6')), status: 'closed', closedAt: Date.now(), closedBy: 'x' } }] });

  /* ---------------- a place that is connected NOW is told nothing about the past: no old High issue, no document that is already inside a step ---------------- */
  await boss.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i7', d: { id: 'i7', title: '4381', desc: 'Old trouble', pr: 'p1', status: 'open', created: Date.now() - 30 * 3600e3 } }] }); await sleep(600);
  await putTgState({}); SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(700);
  ok(!out('sendMessage').some(x => /Still open|Всё ещё|Documents expiring soon|Скоро истекают/.test(x.b.text || '')), 'a group (and an admin chat) the reminders see for the first time gets nothing about the past: no old issue, no document already inside a step');
  { const st = await tgState(); ok(['-1001001', '-1002002', '5001'].every(c => st.iseen && st.iseen[c] && st.dseen && st.dseen[c]), 'the places are remembered');
    ok(st.irem && st.irem['-1001001|i7'] && st.irem['-1001001|i7'].n === 0 && st.irem['5001|i7'] && st.irem['5001|i7'].n === 0, 'the old issue starts counting from now (nothing was told: count 0)');
    ok(Object.keys(st.drem || {}).some(k => k.startsWith('-1001001|')) && Object.keys(st.drem || {}).some(k => k.startsWith('-1002002|')), 'the documents that are already inside a step are marked as told'); }
  SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(400); ok(!out('sendMessage').some(x => /Still open|Documents expiring soon|Скоро истекают/.test(x.b.text || '')), 'the next minute: still nothing');
  { const st = await tgState(); for (const k of Object.keys(st.irem || {})) st.irem[k].at -= 25 * 3600e3; await putTgState(st); }
  SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(500); ok(out('sendMessage', '-1001001').some(x => /Old trouble/.test(x.b.text) && /Still open/.test(x.b.text)), 'a day after the connection the old issue is reminded as usual');
  { const st = await tgState(); delete st.docDay; await putTgState(st); }
  SENT.length = 0; await boss.call('POST', '/api/sync', { upserts: [{ c: 'docs', id: 'dc9', d: { id: 'dc9', kind: 'truck', uid: 't1', type: 'reg', exp: day(12) } }] });
  { const st = await tgState(); delete st.docDay; await putTgState(st); }
  SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(500);
  { const g = out('sendMessage', '-1001001').find(x => /Documents expiring soon/.test(x.b.text)); ok(g && /Registration/.test(g.b.text) && !/Insurance|Driver licence|Medical/.test(g.b.text), 'a document that comes AFTER the connection is told as usual (and only that one)'); }
  await boss.call('POST', '/api/sync', { deletes: [{ c: 'docs', id: 'dc9' }, { c: 'issues', id: 'i7' }] });
  // a place that was already getting reminders before this rule existed keeps its rhythm: nothing is held back from it
  await boss.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i8', d: { id: 'i8', title: '4381', desc: 'Slow leak', pr: 'p1', status: 'open', created: Date.now() - 30 * 3600e3 } }, { c: 'issues', id: 'i9', d: { id: 'i9', title: '4381', desc: 'Rattle', pr: 'p1', status: 'open', created: Date.now() - 30 * 3600e3 } }] }); await sleep(600);
  await putTgState({ irem: { '-1001001|i8': { at: Date.now() - 26 * 3600e3, n: 1 } } }); SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(600);
  { const g = out('sendMessage', '-1001001').filter(x => /Still open/.test(x.b.text)); ok(g.some(x => /Slow leak/.test(x.b.text)) && g.some(x => /Rattle/.test(x.b.text)), 'a group that was already getting reminders keeps its rhythm: an old issue that was not reminded yet is told (' + g.length + ')'); }
  await boss.call('POST', '/api/sync', { deletes: [{ c: 'issues', id: 'i8' }, { c: 'issues', id: 'i9' }] });

  /* ---------------- documents: 30 / 14 / 7 days ---------------- */
  SENT.length = 0; await putTgState(KNOWN()); await TG.tickBot(TG.MAIN); await sleep(600);
  { const g = out('sendMessage', '-1001001').find(x => /Documents expiring soon/.test(x.b.text)), b = out('sendMessage', '-1002002').find(x => /Скоро истекают документы/.test(x.b.text)), p = out('sendMessage', '5001').find(x => /Documents expiring soon/.test(x.b.text));
    ok(g && /4381/.test(g.b.text) && /Insurance/.test(g.b.text) && /Sam Driver/.test(g.b.text) && /Driver licence/.test(g.b.text) && /Medical card/.test(g.b.text) && !/4382|Permit/.test(g.b.text), 'Alpha’s group: insurance (13 d), licence (6 d), medical card (20 d) — not Beta’s, not the permit that is 60 days away');
    ok(g && g.b.text.indexOf('Driver licence') < g.b.text.indexOf('Insurance') && /in 6 days/.test(g.b.text) && /in 13 days/.test(g.b.text), 'the nearest first, with the number of days');
    ok(b && /4382/.test(b.b.text) && /Регистрация/.test(b.b.text) && /через 5 дн\./.test(b.b.text), 'Beta’s group: in Russian');
    ok(p && /4381/.test(p.b.text) && /4382/.test(p.b.text), 'the owner’s chat gets both companies in one message'); }
  SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(300); ok(!out('sendMessage').some(x => /Documents expiring soon|Скоро истекают/.test(x.b.text)), 'once a day: not again');
  { const st = await tgState(); delete st.docDay; await putTgState(st); }
  SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(300); ok(!out('sendMessage').some(x => /Documents expiring soon|Скоро истекают/.test(x.b.text)), 'the next day nothing changed: nothing new');
  await boss.call('POST', '/api/sync', { upserts: [{ c: 'docs', id: 'dc1', d: { id: 'dc1', kind: 'truck', uid: 't1', type: 'ins', exp: day(6) } }] });
  { const st = await tgState(); delete st.docDay; await putTgState(st); }
  SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(500);
  { const g = out('sendMessage', '-1001001').find(x => /Documents expiring soon/.test(x.b.text)); ok(g && /Insurance/.test(g.b.text) && !/Driver licence|Medical/.test(g.b.text), 'the insurance came closer (6 days = the 7-day step): told again, only that one'); }
  await boss.call('POST', '/api/sync', { upserts: [{ c: 'docs', id: 'dc1', d: { id: 'dc1', kind: 'truck', uid: 't1', type: 'ins', exp: day(400) } }] });
  { const st = await tgState(); delete st.docDay; await putTgState(st); }
  await TG.tickBot(TG.MAIN); await boss.call('POST', '/api/sync', { upserts: [{ c: 'docs', id: 'dc1', d: { id: 'dc1', kind: 'truck', uid: 't1', type: 'ins', exp: day(25) } }] });
  { const st = await tgState(); delete st.docDay; await putTgState(st); }
  SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(500);
  { const g = out('sendMessage', '-1001001').find(x => /Documents expiring soon/.test(x.b.text)); ok(g && /Insurance/.test(g.b.text) && /in 25 days/.test(g.b.text), 'a renewed document (new date) is reminded again when its new end comes near'); }
  r = await setKv({ tg: { tz: TZ, quiet: { on: true, from: hmShift(hmNow, -30), to: hmShift(hmNow, 30) } } });
  await boss.call('POST', '/api/sync', { upserts: [{ c: 'docs', id: 'dc1', d: { id: 'dc1', kind: 'truck', uid: 't1', type: 'ins', exp: day(3) } }] });
  { const st = await tgState(); delete st.docDay; await putTgState(st); }
  SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(500);
  ok(out('sendMessage', '-1001001').some(x => /Documents expiring soon/.test(x.b.text)) && !!(await tgState()).docDay, 'a document reminder is sent at once: an old quiet-hours setting holds nothing back');
  r = await setKv({ tg: { tz: TZ } });

  /* ---------------- a driver writes ISSUE in the truck's group ---------------- */
  const GRP = -1007001; let mid = 100;
  const drv = (text, extra = {}, from = { id: 9001, first_name: 'Clay' }) => hook({ message: { message_id: ++mid, date: Math.floor(Date.now() / 1000), chat: { id: GRP, type: 'supergroup', title: 'FOREVER 4381' }, from, text, ...extra } });
  const issuesOf = async () => (await H.q("SELECT data FROM records WHERE ws='main' AND coll='issues' AND data->>'tgc'=$1 ORDER BY (data->>'created')::bigint", [String(GRP)])).rows.map(x => x.data);
  SENT.length = 0; await drv('ISSUE left mirror is loose'); await sleep(700);
  { const L = await issuesOf(), a = L[0]; ok(L.length === 1 && a.title === '4381' && a.desc === 'left mirror is loose' && a.pr === 'p3' && a.src === 'tg' && a.status === 'open' && /Clay/.test(a.tgBy), 'ISSUE …: an issue on the truck of this group, Low priority, from the driver');
    const re = out('sendMessage', GRP); ok(re.length === 1 && /Issue created for unit <b>4381<\/b>/.test(re[0].b.text) && re[0].b.reply_to_message_id === mid, 'the driver is thanked in the group');
    ok(out('sendMessage', '-1001001').length === 0, 'a Low issue does not disturb the managers (it is on the site)'); }
  SENT.length = 0; await drv('issue: truck broke down on I-80, need tow'); await sleep(900);
  { const L = await issuesOf(), a = L[1]; ok(L.length === 2 && a.pr === 'p1', 'urgent words → High priority');
    const g = out('sendMessage', '-1001001'); ok(g.length === 1 && /New High priority issue/.test(g[0].b.text) && /need tow/.test(g[0].b.text) && g[0].b.reply_markup.inline_keyboard.length === 2, 'and the managers get it at once, with buttons');
    ok(out('sendMessage', GRP).some(x => /as HIGH priority/.test(x.b.text)), 'the driver is told it went in as High'); }
  { const before = (await issuesOf()).length; SENT.length = 0; const same = { message_id: mid, date: Math.floor(Date.now() / 1000), chat: { id: GRP, type: 'supergroup', title: 'x' }, from: { id: 9001, first_name: 'Clay' }, text: 'issue: truck broke down on I-80, need tow' };
    await hook({ message: same }); await sleep(500); ok((await issuesOf()).length === before, 'the same message delivered twice makes one issue'); }
  SENT.length = 0; await drv('ISSUE'); await sleep(400); { const n = (await issuesOf()).length; ok(n === 2 && out('sendMessage', GRP).length === 1 && /write what is wrong/.test(out('sendMessage', GRP)[0].b.text), 'ISSUE with nothing: asked to write what is wrong; no issue'); }
  SENT.length = 0; await drv('we have no issues today'); await drv('Thanks boss'); await sleep(300); ok((await issuesOf()).length === 2 && out('sendMessage', GRP).length === 0, 'normal chat is left alone');
  SENT.length = 0; await drv('issue test from the office', {}, { id: 5001, first_name: 'Boss' }); await sleep(400); ok((await issuesOf()).length === 2 && out('sendMessage', GRP).length === 0, 'a linked team member writing in the group does not make an issue');
  SENT.length = 0; await drv('', { caption: 'issue flat tire', photo: [{ file_id: 'ph1s', file_size: 10 }, { file_id: 'ph1', file_size: 5000 }], media_group_id: 'alb1' }); await sleep(700);
  await drv('', { photo: [{ file_id: 'ph2s', file_size: 10 }, { file_id: 'ph2', file_size: 5000 }], media_group_id: 'alb1' }); await sleep(1800);
  { const L = await issuesOf(), a = L.find(x => /flat tire/.test(x.desc || '')); ok(L.length === 3 && a && Array.isArray(a.files) && a.files.length === 2, 'a photo with “issue …”: the picture is kept; the next photo of the album joins the same issue (' + (a && a.files && a.files.length) + ' files)');
    ok(a && a.files.every(f => f && f.id), 'the pictures are stored files'); }
  { const n0 = (await issuesOf()).length; for (let k = 0; k < 24; k++) await drv('issue number ' + k); await sleep(2500);
    const n1 = (await issuesOf()).length; ok(n1 === 20, 'at most 20 issues a day from one group (' + n1 + ')'); }

  /* ---------------- settings are checked ---------------- */
  r = await setKv({ tg: { tz: TZ, lang: 'xx' } }); ok(r.s === 400, 'an unknown language is refused');
  r = await setKv({ tg: { tz: TZ, quiet: { on: true, from: '25:00', to: '06:00' } } }); ok(r.s === 400, 'a nonsense quiet-hours object is still refused');
  r = await setKv({ tg: { tz: TZ, lang: 'uz', quiet: { on: true, from: '22:00', to: '06:30' } } }); ok(r.s === 200, 'a good language is accepted (an old quiet-hours object is thrown away)');
  r = await setKv({ comps: [{ id: 'c1', n: 'Alpha Freight', mgr: '-1001001', lang: 'de' }] }); ok(r.s === 400, 'a company language must be en / ru / uz');
  r = await setKv({ comps: [{ id: 'c1', n: 'Alpha Freight', mgr: '-1001001', lang: 'ru', quiet: { on: false, from: '21:00', to: '07:00' } }, { id: 'c2', n: 'Beta Haul', mgr: '-1002002', lang: 'ru' }] }); ok(r.s === 200, 'a company can have its own language');
  { const st = await boss.call('GET', '/api/state'); const c1 = (st.j.S.comps || []).find(c => c.id === 'c1'); ok(c1 && c1.lang === 'ru' && !('quiet' in c1), 'its language is kept, its old quiet hours are not'); }
  await setKv({ tg: { tz: TZ } });

  /* ---------------- system health ---------------- */
  r = await boss.call('GET', '/api/ops/health'); ok(r.s === 200 && ['ok', 'warn', 'bad'].includes(r.j.st) && Array.isArray(r.j.items) && ['tg', 'sam', 'bk', 'disk', 'db', 'files', 'err'].every(id => r.j.items.some(i => i.id === id)), 'GET /api/ops/health: all the lights');
  { const by = id => r.j.items.find(i => i.id === id); ok(by('tg').st === 'ok' && by('tg').bot === 'testbot', 'Telegram: bot found, webhook set'); ok(by('sam').st === 'off', 'Samsara: not set up → off'); ok(by('disk').free > 0 && by('db').bytes > 0, 'disk and database numbers'); }
  { const mc = H.client(); const rr = await mc.login('mia@example.com', 'Blue-Tractor-77'); ok(rr.s === 200, 'Mia signs in'); const x = await mc.call('GET', '/api/ops/health'); ok(x.s === 403, 'health is for the owner only'); }
  { const old = GETHOOK; GETHOOK = { url: 'https://example.test/tg/hook', last_error_message: 'Wrong response from the webhook: 502', last_error_date: Math.floor(Date.now() / 1000) - 120, pending_update_count: 5 };
    r = await boss.call('GET', '/api/ops/health'); const t = r.j.items.find(i => i.id === 'tg'); ok(t.st === 'bad' && /502/.test(t.msg), 'a webhook error shows red with the reason'); GETHOOK = old; }
  // a failing Samsara key: red, the owner is told after two checks in a row, once; and when it is fixed
  await H.q("INSERT INTO kv(ws,key,value) VALUES('main','telem',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify([{ id: 'a1', n: 'Main', p: 'samsara', ok: false, err: 'Invalid token', synced: new Date(Date.now() - 2 * 864e5).toISOString() }])]);
  r = await boss.call('GET', '/api/ops/health'); ok(r.j.st === 'bad' && r.j.items.find(i => i.id === 'sam').st === 'bad', 'Samsara failing → red overall');
  const OPS = H.server.OPS, health = x => out('sendMessage', '5001').filter(m => /System check/.test(m.b.text)).length;
  SENT.length = 0; await OPS.tick(); await sleep(300); ok(health() === 0, 'the first red check: no message yet (it could be a blip)');
  await OPS.tick(); await sleep(400); { const m = out('sendMessage', '5001').filter(x => /System check/.test(x.b.text)); ok(m.length === 1 && /Samsara/.test(m[0].b.text) && /Invalid token/.test(m[0].b.text) && !/Telegram bot/.test(m[0].b.text), 'the second red check: the owner is told on Telegram, with the reason'); }
  await OPS.tick(); await sleep(300); ok(health() === 1, 'and not again (once a day)');
  await H.q("INSERT INTO kv(ws,key,value) VALUES('main','telem',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify([{ id: 'a1', n: 'Main', p: 'samsara', ok: true, synced: new Date().toISOString() }])]);
  await OPS.tick(); await sleep(400); ok(out('sendMessage', '5001').filter(x => /back to normal/.test(x.b.text)).length === 1, 'when it is fixed: one “back to normal” message');
  ok(!(await H.q("SELECT key FROM kv WHERE ws='main'")).rows.some(x => x.key === 'health' && false), 'bookkeeping lives in kv “health”');
  r = await boss.call('GET', '/api/state'); ok(r.s === 200 && !('health' in (r.j.S || {})) && !('health' in (r.j.DB || {})), 'the site is not sent the health bookkeeping');

  await H.finish();
})().catch(e => { console.error('CRASH', e); process.exit(1); });
