'use strict';
// The last four items of the plan: (1) the owner approves an invoice over the limit with a button on Telegram, (2) a sign-in from a browser the account has not used before
// is told on Telegram, (3) how many days one truck could not work (Truck page), (4) the daily summary of what the site's own pages ran into.
// Uses a fake Telegram API (no network).
const FLOW = require('../lib/tgflow'), RP = require('../lib/reports');
const SENT = []; const realFetch = global.fetch;
global.fetch = async (u, o) => {
  const url = String(u);
  if (url.startsWith('https://api.telegram.org/bot')) {
    const m = url.split('/').pop(), b = o && typeof o.body === 'string' ? JSON.parse(o.body) : {}; SENT.push({ m, b });
    const res = m === 'getMe' ? { ok: true, result: { username: 'testbot', id: 7 } } : m === 'sendMessage' ? { ok: true, result: { message_id: 900 + SENT.length, chat: { id: b.chat_id } } } : { ok: true, result: true };
    return { json: async () => res };
  }
  return realFetch(u, o);
};
const plain = h => String(h || '').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
(async () => {
  const H = await require('./_h').boot(54351, { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_WEBHOOK_SECRET: 'hooksecret-hooksecret-1234567890' }), { ok, sleep } = H;
  const TG = require('../lib/telegram'), HOOK = { 'X-Telegram-Bot-Api-Secret-Token': 'hooksecret-hooksecret-1234567890' }, OPS = H.server.OPS;
  const out = (m, chat, re) => SENT.filter(x => x.m === m && (chat === undefined || String(x.b.chat_id) === String(chat)) && (!re || re.test(x.b.text || '')));
  const GROUP = '-1003003';

  /* ---------------- pure: the words and the button ---------------- */
  ok(FLOW.T('uz', 'ivBOk') === '✅ Tasdiqlash' && FLOW.T('ru', 'ivBOk') === '✅ Одобрить' && FLOW.T('en', 'ivBOk') === '✅ Approve' && FLOW.T('xx', 'ivBOk') === '✅ Approve', 'the approve button in three languages');
  ok(FLOW.parseIv('ia:iv1').id === 'iv1' && !FLOW.parseIv('ia:../x') && !FLOW.parseIv('i:take:iv1') && !FLOW.parseIv('ia:') && !FLOW.parseIv(null) && FLOW.ivCb('a_b-1') === 'ia:a_b-1', 'the button data is read strictly');
  { const k = FLOW.ivKeyboard('en', 'iv1', 'https://x.test/invoices?id=iv1').inline_keyboard; ok(k.length === 1 && k[0].length === 2 && k[0][0].callback_data === 'ia:iv1' && k[0][1].url === 'https://x.test/invoices?id=iv1' && FLOW.ivKeyboard('en', 'iv1', '').inline_keyboard[0].length === 1, 'approve + open on the site (the link only when there is one)'); }
  ok(/\{0\}/.test(FLOW.T('en', 'edHead').replace(/\{0\}/, '{0}')) && FLOW.T('en', 'edHead', 8).includes('8') && /Страниц|страниц/.test(FLOW.T('ru', 'edHead', 8)) && /Saytning/.test(FLOW.T('uz', 'edHead', 8)), 'the error summary heading in three languages');

  /* ---------------- pure: one truck's downtime ---------------- */
  { const MS = d => Date.parse(d + 'T00:00:00Z'), S0 = { stat: [{ id: 's1', n: 'Active', w: true }, { id: 's2', n: 'In Shop', w: false }, { id: 's3', n: 'Out of Service', w: false }] };
    const t2 = { id: 't2', num: '4382', status: 's1', stAt: MS('2026-11-27') };
    const ch = new Map([['t2', [{ at: MS('2026-11-05'), from: 's1', to: 's2' }, { at: MS('2026-11-09'), from: 's2', to: 's1' }, { at: MS('2026-11-25'), from: 's1', to: 's3' }, { at: MS('2026-11-27'), from: 's3', to: 's1' }]]]);
    let d = RP.downSpans(t2, S0, '2026-11-01', '2026-11-30', ch, MS('2026-12-14'), 'UTC');
    ok(d.days === 6 && d.spans.length === 2 && d.spans[0].n === 'Out of Service' && d.spans[0].days === 2 && d.spans[0].from === '2026-11-25' && d.spans[0].to === '2026-11-26' && d.spans[1].n === 'In Shop' && d.spans[1].days === 4 && d.spans[1].from === '2026-11-05' && d.spans[1].to === '2026-11-08' && !d.spans[0].open && d.now === null, 'two periods, newest first: 4 + 2 = 6 days; nothing going on now');
    ok(RP.downtime({ trucks: [t2] }, S0, '2026-11-01', '2026-11-30', '', ch, MS('2026-12-14')).days === d.days, 'the same total as the monthly report');
    const t3 = { id: 't3', num: '4383', status: 's2', stAt: MS('2026-12-10') }, nowMs = MS('2026-12-16') + 12 * 3600e3;
    d = RP.downSpans(t3, S0, '2026-11-17', '2026-12-16', new Map([['t3', [{ at: MS('2026-12-10'), from: 's1', to: 's2' }]]]), nowMs, 'UTC');
    ok(d.spans.length === 1 && d.spans[0].open === true && d.spans[0].to === null && d.spans[0].days === 6.5 && d.days === 6.5 && d.now && d.now.n === 'In Shop' && d.now.since === '2026-12-10' && d.now.days === 6.5, 'still in the shop: an open period (6.5 days so far) and “now”');
    d = RP.downSpans({ ...t3, stAt: MS('2026-10-01') }, S0, '2026-11-17', '2026-12-16', new Map(), nowMs, 'UTC');
    ok(d.spans.length === 1 && d.spans[0].from === '2026-11-17' && d.days === 29.5 && d.now.since === '2026-10-01', 'in the shop since before the window: counted from the first day of the window, “now” still says since when');
    d = RP.downSpans({ id: 't4', num: '1', status: 's1' }, S0, '2026-11-17', '2026-12-16', new Map(), nowMs, 'UTC'); ok(d.days === 0 && d.spans.length === 0 && d.now === null, 'a truck that always worked: nothing');
    d = RP.downSpans(t3, S0, '2026-11-17', '2026-12-16', new Map([['t3', [{ at: MS('2026-12-10'), from: 's1', to: 's2' }]]]), nowMs, 'America/Chicago'); ok(d.spans[0].from === '2026-12-09', 'dates are written for the company time zone (midnight UTC is still the evening before in Chicago)'); }

  /* ---------------- the site: setup ---------------- */
  const boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner signs in');
  const owner = (await H.q("SELECT * FROM users WHERE is_owner")).rows[0];
  const TZ = ['America/Chicago', 'Europe/London', 'Asia/Tashkent', 'Asia/Tokyo', 'Pacific/Auckland', 'Pacific/Honolulu'].find(z => { const h = TG.nowIn(z).h; return h >= 9 && h <= 20; }), TZ_EARLY = ['Pacific/Honolulu', 'America/Los_Angeles', 'America/Chicago', 'Europe/London', 'Asia/Tashkent', 'Asia/Tokyo', 'Pacific/Auckland'].find(z => TG.nowIn(z).h < 8);
  ok(!!TZ && !!TZ_EARLY, 'a time zone with office hours now (' + TZ + ') and one where it is still early (' + TZ_EARLY + ')');
  const day0 = TG.nowIn(TZ).date;
  const setTg = v => H.q("INSERT INTO kv(ws,key,value) VALUES('main','tg',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(v)]);
  r = await boss.call('POST', '/api/sync', { kv: { prio: [{ id: 'p1', n: 'High' }], stat: [{ id: 's1', n: 'Active', w: true }, { id: 's2', n: 'In Shop', w: false }], comps: [{ id: 'c1', n: 'Alpha Freight', mgr: '-1001001', inv: GROUP }, { id: 'c2', n: 'Beta Haul', mgr: '-1002002', inv: '-1004004' }], tg: { tz: TZ }, apprv: { over: 500 } } }); ok(r.s === 200, 'settings saved (approval needed over $500)');
  r = await boss.call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: 't1', d: { id: 't1', num: '4381', company: 'c1', status: 's1' } }, { c: 'trucks', id: 't2', d: { id: 't2', num: '4382', company: 'c2', status: 's1' } }] }); ok(r.s === 200, 'two trucks saved');
  r = await boss.call('POST', '/api/users', { name: 'Mia Office', username: 'mia', email: 'mia@example.com', role: 'member', password: 'Blue-Tractor-77', companies: ['c1'] }); ok(r.s === 200 && r.j.id, 'a member of Alpha Freight'); const mia = r.j.id;
  await H.q("INSERT INTO tg_chats(chat_id,user_id,digest) VALUES('5001',$1,true),('5002',$2,true)", [owner.id, mia]);
  const newDev = chat => out('sendMessage', chat, /New sign-in to your account|Новый вход|yangi qurilmadan/);
  SENT.length = 0; const mc = H.client(); r = await mc.login('mia@example.com', 'Blue-Tractor-77'); await sleep(300); ok(r.s === 200 && newDev('5002').length === 0, 'the member signs in (the first sign-in of an account is recorded without a message)');
  const inv = (id, amt, extra = {}) => ({ c: 'inv', id, d: { id, truck: 't1', amt, date: day0, reason: 'parts', desc: 'Brake pads ' + id, vendor: 'Joe Shop ' + id, who: 'co', method: 'cc', ...extra } });
  const rec = async id => ((await H.q("SELECT data FROM records WHERE ws='main' AND coll='inv' AND id=$1", [id])).rows[0] || {}).data;
  const press = (data, from, msg, id = 'cb' + Math.random().toString(36).slice(2, 8)) => boss.call('POST', '/tg/hook', { update_id: 1, callback_query: { id, from: { id: from }, message: msg, data } }, { headers: HOOK });
  const mk = (chat, mid, text) => ({ message_id: mid, chat: { id: chat, type: 'private' }, text });

  /* ---------------- (1) the owner approves from Telegram ---------------- */
  SENT.length = 0; r = await mc.call('POST', '/api/sync', { upserts: [inv('iv1', 600)] }); ok(r.s === 200, 'the member adds a $600 invoice'); await sleep(500);
  ok((await rec('iv1')).pend === true, 'it waits for approval (over $500)');
  const ask = out('sendMessage', '5001', /waits for your approval/)[0];
  ok(!!ask && /\$600\.00/.test(ask.b.text) && /4381/.test(ask.b.text) && /Joe Shop iv1/.test(ask.b.text) && /Mia Office/.test(ask.b.text) && /over the approval limit of \$500\.00/i.test(ask.b.text), 'the owner gets a private message with the amount, unit, vendor, who added it and the limit');
  { const k = ask && ask.b.reply_markup && ask.b.reply_markup.inline_keyboard; ok(k && k[0][0].callback_data === 'ia:iv1' && /Approve/.test(k[0][0].text) && k[0][1] && /^https:\/\/.+\/invoices\?id=iv1$/.test(k[0][1].url), 'with “Approve” and “Open on the site” buttons'); }
  ok(out('sendMessage', '5002', /waits for your approval/).length === 0 && out('sendMessage', GROUP).length === 0, 'not to the member, and not to the company group yet');
  const askMsg = mk(5001, 31, plain(ask && ask.b.text));
  SENT.length = 0; r = await press('ia:iv1', 5002, mk(5002, 32, 'x')); await sleep(300);
  ok(r.s === 200 && out('answerCallbackQuery').length === 1 && out('answerCallbackQuery')[0].b.show_alert === true && /Only the owner/.test(out('answerCallbackQuery')[0].b.text) && (await rec('iv1')).pend === true && out('sendMessage', GROUP).length === 0, 'the member presses it: “only the owner”, nothing changes');
  SENT.length = 0; await press('ia:iv1', 9999, askMsg); await sleep(300);
  ok(/Link your Telegram/.test((out('answerCallbackQuery')[0] || { b: {} }).b.text || '') && (await rec('iv1')).pend === true, 'someone who is not linked: told to link, nothing changes');
  SENT.length = 0; r = await boss.call('POST', '/tg/hook', { update_id: 1, callback_query: { id: 'x', from: { id: 5001 }, message: askMsg, data: 'ia:iv1' } }, { headers: {} }); ok(r.s === 403 && (await rec('iv1')).pend === true, 'without the webhook secret the press is refused');
  SENT.length = 0; await press('ia:iv1', 5001, askMsg); await sleep(600);
  { const x = await rec('iv1'); ok(x && !x.pend && x.apprBy === 'CIO' && /^\d{4}-\d\d-\d\d$/.test(x.apprAt) && Array.isArray(x.log) && x.log[x.log.length - 1].act === 'appr' && x.log[x.log.length - 1].by === 'CIO', 'the owner presses it: approved the way the site does it (who as CIO, when, history line)'); }
  { const g = out('sendMessage', GROUP); ok(g.length === 1 && /Amount: \$600\.00/.test(g[0].b.text) && /Brake pads iv1/.test(g[0].b.text), 'and the company group gets the invoice now: ' + (g[0] ? JSON.stringify(g[0].b.text).slice(0, 160) : 'nothing')); }
  { const e = out('editMessageText', 5001)[0]; ok(e && e.b.message_id === 31 && /Approved/.test(e.b.text) && e.b.text.includes('CIO') && !e.b.text.includes(owner.name) && /\$600\.00/.test(e.b.text) && e.b.reply_markup && e.b.reply_markup.inline_keyboard.length === 0, 'the message says who approved and the buttons are gone'); }
  ok(out('answerCallbackQuery').some(a => a.b.text === 'Approved.'), 'the press is answered');
  ok(+(await H.q("SELECT count(*)::int n FROM audit WHERE action='telegram.invoice.approve' AND target='iv1'")).rows[0].n === 1, 'written to the audit log');
  { const x = await rec('iv1'); ok(!!x.tg && !!x.tgm, 'the group message ids are kept (so a later edit can fix that message)'); }
  SENT.length = 0; await press('ia:iv1', 5001, askMsg); await sleep(400);
  ok(out('sendMessage', GROUP).length === 0 && /already approved/.test((out('answerCallbackQuery')[0] || { b: {} }).b.text || ''), 'pressed again: “already approved”, nothing posted twice');
  { await H.q("UPDATE records SET data = jsonb_set(data, '{apprBy}', to_jsonb($1::text)) WHERE ws='main' AND coll='inv' AND id='iv1'", [owner.name]);   // an approval written before he was anonymous
    SENT.length = 0; await press('ia:iv1', 5001, askMsg); await sleep(400);
    const e = out('editMessageText', 5001)[0]; ok(!!e && /CIO/.test(e.b.text) && !e.b.text.includes(owner.name), 'an old approval that names him: the message says CIO (' + (e ? JSON.stringify(e.b.text).slice(0, 120) : 'no edit') + ')'); }
  SENT.length = 0; await press('ia:nope1', 5001, mk(5001, 33, 'x')); await sleep(300); ok(/not on the site/.test((out('answerCallbackQuery')[0] || { b: {} }).b.text || ''), 'an invoice that is gone: told so');

  // two presses at the same moment: one wins
  SENT.length = 0; await mc.call('POST', '/api/sync', { upserts: [inv('iv2', 700)] }); await sleep(400);
  await Promise.all([press('ia:iv2', 5001, mk(5001, 41, 'x'), 'cbA'), press('ia:iv2', 5001, mk(5001, 42, 'x'), 'cbB')]); await sleep(700);
  ok(out('sendMessage', GROUP).length === 1 && out('answerCallbackQuery').filter(a => a.b.text === 'Approved.').length === 1 && out('answerCallbackQuery').filter(a => /already approved/.test(a.b.text || '')).length === 1, 'two quick presses: one approval, one group message');

  // under the limit: no question, straight to the group; the owner's own invoice never waits
  SENT.length = 0; await mc.call('POST', '/api/sync', { upserts: [inv('iv3', 100)] }); await sleep(400);
  ok(!(await rec('iv3')).pend && out('sendMessage', GROUP).length === 1 && out('sendMessage', '5001', /waits for your approval/).length === 0, 'under the limit: no approval, posted to the group, the owner is not asked');
  SENT.length = 0; await boss.call('POST', '/api/sync', { upserts: [inv('iv4', 900)] }); await sleep(400);
  ok(!(await rec('iv4')).pend && out('sendMessage', GROUP).length === 1 && out('sendMessage', '5001', /waits for your approval/).length === 0, 'the owner’s own $900 invoice does not wait');
  // saving the same waiting invoice again does not ask again
  SENT.length = 0; await mc.call('POST', '/api/sync', { upserts: [inv('iv5', 800)] }); await sleep(400); const first = out('sendMessage', '5001', /waits for your approval/).length;
  await mc.call('POST', '/api/sync', { upserts: [inv('iv5', 810)] }); await sleep(400);
  ok(first === 1 && out('sendMessage', '5001', /waits for your approval/).length === 1 && (await rec('iv5')).pend === true, 'an edited waiting invoice stays waiting and the owner is not asked a second time');
  // “don’t post to Telegram” invoices are approved without a group message
  SENT.length = 0; await mc.call('POST', '/api/sync', { upserts: [inv('iv6', 650, { noTg: true })] }); await sleep(400);
  ok(out('sendMessage', '5001', /waits for your approval/).length === 1, 'a “do not post” invoice still asks the owner');
  SENT.length = 0; await press('ia:iv6', 5001, mk(5001, 61, 'x')); await sleep(500);
  ok(!(await rec('iv6')).pend && out('sendMessage', GROUP).length === 0 && /Approved/.test((out('editMessageText', 5001)[0] || { b: { text: '' } }).b.text), 'approved: not posted to the group (as asked), the message says approved');

  // the assistant (site chat / receipt photos) follows the same rule
  { const miaRow = (await H.q('SELECT * FROM users WHERE id=$1', [mia])).rows[0], ai = TG.ai();
    SENT.length = 0; let x = await ai.runTool(miaRow, 'edit', 'save_record', { coll: 'inv', data: { amt: 750, truck: 't1', date: day0, reason: 'parts', desc: 'AI added', vendor: 'Ai Vendor', who: 'co', method: 'cc' } }); await sleep(500);
    ok(x.ok && x.record.pend === true && out('sendMessage', '5001', /waits for your approval/).length === 1 && out('sendMessage', GROUP).length === 0, 'the assistant saves a member’s $750 invoice as “waiting” and asks the owner; nothing goes to the group');
    const id = x.record.id; x = await ai.runTool(miaRow, 'edit', 'save_record', { coll: 'inv', id, data: { pend: null, apprBy: 'Mia Office', amt: 760 } });
    { const y = await rec(id); ok(x.ok && y.pend === true && !y.apprBy && y.amt === 760, 'a member cannot clear “waiting” through the assistant: ' + JSON.stringify({ x: x.ok ? 'ok' : x.error, pend: y && y.pend, by: y && y.apprBy, amt: y && y.amt })); }
    x = await ai.runTool(miaRow, 'edit', 'save_record', { coll: 'inv', data: { amt: 90, truck: 't1', date: day0, reason: 'parts', desc: 'small AI', vendor: 'Ai Vendor 2', who: 'co', method: 'cc' } }); await sleep(400);
    ok(x.ok && !x.record.pend && out('sendMessage', GROUP).length === 1, 'a small one by the assistant goes straight to the group');
    const ownerRow = (await H.q('SELECT * FROM users WHERE id=$1', [owner.id])).rows[0]; x = await ai.runTool(ownerRow, 'owner', 'save_record', { coll: 'inv', data: { amt: 5000, truck: 't1', date: day0, reason: 'parts', desc: 'owner AI', vendor: 'Ai Vendor 3', who: 'co', method: 'cc' } });
    ok(x.ok && !x.record.pend, 'the owner’s big one is never held'); }

  /* ---------------- (2) a sign-in from a new browser ---------------- */
  const UA_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36', UA_IPH = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
  const loginAs = (email, pw, cookie, ua) => H.client().call('POST', '/api/login', { email, password: pw }, { headers: { ...(cookie ? { Cookie: cookie } : {}), 'User-Agent': ua } });
  const devOf = r => { const c = [].concat(r.h['set-cookie'] || []).join(';'), m = /tf_dev=([A-Za-z0-9_-]+)/.exec(c); return m && m[1]; };
  ok((await H.q("SELECT count(*)::int n FROM login_devices WHERE user_id=$1", [owner.id])).rows[0].n === 1, 'the owner’s first sign-in (at the start of this test) was recorded, without a message');
  SENT.length = 0; r = await loginAs('boss@example.com', 'Correct-Horse-9!', '', UA_WIN); await sleep(500); const dWin = devOf(r);
  ok(r.s === 200 && !!dWin && /HttpOnly/.test([].concat(r.h['set-cookie']).join(';')) && /SameSite=Strict/.test([].concat(r.h['set-cookie']).find(c => /tf_dev=/.test(c))) && /tf_sid=/.test(r.h['set-cookie'][0]), 'a browser id cookie is set (HttpOnly, next to the session cookie)');
  { const m = newDev('5001'); ok(m.length === 1 && /Windows · Chrome/.test(m[0].b.text) && /IP:/.test(m[0].b.text) && /Time: \d{4}-\d\d-\d\d \d\d:\d\d/.test(m[0].b.text) && /Close all other devices/.test(m[0].b.text), 'a new browser: the owner is told on their own Telegram (device, IP, time, what to do)'); }
  ok(newDev('5002').length === 0, 'nobody else gets that message');
  SENT.length = 0; r = await loginAs('boss@example.com', 'Correct-Horse-9!', 'tf_dev=' + dWin, UA_WIN); await sleep(400); ok(r.s === 200 && newDev('5001').length === 0 && devOf(r) === dWin, 'the same browser again: no message, the same id');
  SENT.length = 0; r = await loginAs('boss@example.com', 'Correct-Horse-9!', '', UA_WIN); await sleep(400); ok(newDev('5001').length === 1 && devOf(r) && devOf(r) !== dWin, 'another computer with the same system and browser (no cookie) is a new browser too');
  SENT.length = 0; r = await loginAs('boss@example.com', 'Correct-Horse-9!', '', UA_IPH); await sleep(400); ok(newDev('5001').length === 1 && /iPhone · Safari/.test(newDev('5001')[0].b.text), 'an iPhone');
  SENT.length = 0; r = await loginAs('mia@example.com', 'Blue-Tractor-77', 'tf_dev=' + dWin, UA_WIN); await sleep(500);
  ok(newDev('5002').length === 1 && newDev('5001').length === 0 && out('sendMessage', '5001', /Mia Office/).length >= 1, 'a browser the owner uses is still new for the member’s account: told to the member’s own chat (not to the owner), and the owner still hears “signed in” about staff as before');
  SENT.length = 0; r = await loginAs('mia@example.com', 'Blue-Tractor-77', '', UA_IPH); await sleep(500);
  ok(newDev('5002').length === 1 && newDev('5001').length === 0, 'the member’s next new browser: told to the member’s own chat, not to the owner');
  await H.q("INSERT INTO kv(ws,key,value) VALUES('main','tg',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ tz: TZ, lang: 'uz' })]);
  SENT.length = 0; await loginAs('boss@example.com', 'Correct-Horse-9!', '', UA_WIN); await sleep(400); ok(/Hisobingizga yangi qurilmadan kirildi/.test((newDev('5001')[0] || { b: { text: '' } }).b.text), 'in the company language (Uzbek)');
  await setTg({ tz: TZ });
  // a user without a linked chat: nothing to send, nothing breaks; the list keeps the last 30
  r = await boss.call('POST', '/api/users', { name: 'Ben Staff', username: 'ben', email: 'ben@example.com', role: 'member', password: 'Green-Trailer-55', companies: ['c1'] }); const ben = r.j.id; let bad = 0;
  for (let i = 0; i < 33; i++) { const x = await loginAs('ben@example.com', 'Green-Trailer-55', '', UA_WIN); if (x.s !== 200) bad++; }
  ok(bad === 0 && +(await H.q('SELECT count(*)::int n FROM login_devices WHERE user_id=$1', [ben])).rows[0].n === 30, 'no linked chat: sign-in works, and only the last 30 browsers are remembered');
  ok((await H.q("SELECT count(*)::int n FROM audit WHERE action='login.newdevice'")).rows[0].n >= 4, 'each message is written to the audit log');

  /* ---------------- (3) one truck's downtime on the Truck page ---------------- */
  const aud = (daysAgo, from, to, tid = 't1') => H.q("INSERT INTO audit(ws,user_id,action,target,detail,ip,at) VALUES('main',$1,'sync',NULL,$2,'1.1.1.1', now() - ($3 || ' days')::interval)", [owner.id, JSON.stringify({ chg: { ['trucks/' + tid]: [['status', from, to]] } }), String(daysAgo)]);
  await aud(20, 's1', 's2'); await aud(14, 's2', 's1'); await aud(40, 's1', 's2', 't2'); await aud(35, 's2', 's1', 't2');
  r = await boss.call('GET', '/api/reports/downtime?truck=t1&days=90');
  ok(r.s === 200 && r.j.window === 90 && r.j.days === 6 && r.j.spans.length === 1 && r.j.spans[0].n === 'In Shop' && r.j.spans[0].days === 6 && r.j.spans[0].open === false && r.j.now === null, 'the API: 6 days in the shop, 20 to 14 days ago, not now: ' + JSON.stringify(r.j).slice(0, 160));
  r = await boss.call('GET', '/api/reports/downtime?truck=t1&days=10'); ok(r.s === 200 && r.j.days === 0 && r.j.spans.length === 0, 'a shorter window leaves it out');
  await aud(3, 's1', 's2'); await H.q("UPDATE records SET data = data || $1::jsonb WHERE ws='main' AND coll='trucks' AND id='t1'", [JSON.stringify({ status: 's2', stAt: Date.now() - 3 * 864e5 })]);
  r = await boss.call('GET', '/api/reports/downtime?truck=t1'); ok(r.s === 200 && r.j.days >= 8.9 && r.j.days <= 9.1 && r.j.spans.length === 2 && r.j.spans[0].open === true && r.j.spans[0].to === null && r.j.now && r.j.now.n === 'In Shop' && r.j.now.days >= 2.9 && r.j.now.days <= 3.1, 'now in the shop since 3 days: an open period, “now”, and the total 9 days');
  r = await mc.call('GET', '/api/reports/downtime?truck=t1'); ok(r.s === 200 && r.j.days >= 8.9, 'a member of that company sees it');
  r = await mc.call('GET', '/api/reports/downtime?truck=t2'); ok(r.s === 404, 'a truck of another company: not found for the member');
  r = await boss.call('GET', '/api/reports/downtime?truck=../x'); ok(r.s === 400, 'a bad id is refused');
  r = await H.client().call('GET', '/api/reports/downtime?truck=t1'); ok(r.s === 401, 'not signed in: refused');
  r = await boss.call('GET', '/api/reports/downtime?truck=t2&days=90'); ok(r.s === 200 && r.j.days === 5 && r.j.spans.length === 1, 'the other truck: its own 5 days (40 to 35 days ago)');
  await H.q("UPDATE records SET data = data || $1::jsonb WHERE ws='main' AND coll='trucks' AND id='t1'", [JSON.stringify({ status: 's1' })]);

  /* ---------------- (4) the daily summary of page errors ---------------- */
  const err = (msg, n, hoursAgo = 1) => H.q("INSERT INTO client_errors(ws,user_id,msg,src,page,ua,n,at) VALUES('main',$1,$2,'app.js','today','Windows · Chrome',$3, now() - ($4 || ' hours')::interval)", [owner.id, msg, n, String(hoursAgo)]);
  const markDone = () => H.q("DELETE FROM kv WHERE ws='main' AND key='errDigest'"), HE = OPS.health;
  await err('TypeError: x is undefined', 5); await err('Script error.', 2); await err('<b>bad</b> html & more', 1); await err('Old problem', 50, 49);
  await markDone(); SENT.length = 0; let d = await HE.digest('main', OPS.alertOwners); await sleep(300);
  { const m = out('sendMessage', '5001', /Errors|errors|pages had/);
    ok(d && d.total === 8 && d.sent >= 1 && m.length === 1 && /8 errors/.test(m[0].b.text) && /5× <code>TypeError: x is undefined<\/code>/.test(m[0].b.text) && /2× <code>Script error\.<\/code>/.test(m[0].b.text) && /&lt;b&gt;bad&lt;\/b&gt; html &amp; more/.test(m[0].b.text) && !/Old problem/.test(m[0].b.text) && /Page errors/.test(m[0].b.text) && out('sendMessage', '5002', /pages had/).length === 0, 'the owner gets the day’s errors: total, the same message counted once, the top ones, escaped, only the last 24 hours, where to look; not the member'); }
  { const m = out('sendMessage', '5001', /pages had/)[0]; ok(m && m.b.text.indexOf('5× ') < m.b.text.indexOf('2× ') && m.b.text.indexOf('2× ') < m.b.text.indexOf('1× '), 'the most frequent first'); }
  SENT.length = 0; d = await HE.digest('main', OPS.alertOwners); ok(d === null && SENT.length === 0, 'the same day: not again');
  await markDone(); await setTg({ tz: TZ_EARLY }); SENT.length = 0; d = await HE.digest('main', OPS.alertOwners); ok(d === null && SENT.length === 0 && !(await H.q("SELECT 1 FROM kv WHERE ws='main' AND key='errDigest'")).rows.length, 'before 08:00 company time: not yet (and the day is not used up)');
  await setTg({ tz: TZ, lang: 'ru' }); SENT.length = 0; d = await HE.digest('main', OPS.alertOwners); await sleep(300); ok(d && d.total === 8 && /На страницах сайта за 24 часа: 8/.test((out('sendMessage', '5001')[0] || { b: { text: '' } }).b.text), 'in the company language (Russian)');
  await setTg({ tz: TZ }); await markDone(); await H.q("DELETE FROM client_errors WHERE msg <> 'Script error.'"); SENT.length = 0; d = await HE.digest('main', OPS.alertOwners); ok(d && d.total === 2 && d.sent === 0 && SENT.length === 0, 'only 2 errors in a day: nothing sent (a handful is normal noise)');
  ok((await H.q("SELECT value FROM kv WHERE ws='main' AND key='errDigest'")).rows[0].value.day === TG.nowIn(TZ).date, 'the day is marked even when nothing was sent');
  await err('TypeError: again', 4); await markDone(); SENT.length = 0; await OPS.tick(); await sleep(500);
  ok(out('sendMessage', '5001', /pages had 6 errors/).length === 1, 'the nightly job (every ten minutes) sends it by itself, once');
  SENT.length = 0; await OPS.tick(); await sleep(300); ok(out('sendMessage', '5001', /pages had/).length === 0, 'and not again on the next run');
  { const kvs = await H.q("SELECT key FROM kv WHERE ws='main' AND key='errDigest'"); const KV = require('../lib/ops'); void KV; ok(kvs.rows.length === 1, 'the bookkeeping key is stored'); }
  r = await boss.call('GET', '/api/state'); ok(r.s === 200 && !JSON.stringify(r.j).includes('errDigest'), 'and it is not sent to the browser');

  await H.finish();
})().catch(e => { console.error(e); process.exit(1); });
