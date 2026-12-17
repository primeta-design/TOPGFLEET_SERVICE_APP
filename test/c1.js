'use strict';
// C1: a picture of a receipt sent to the Telegram bot becomes a draft invoice; one button saves it (fake Telegram + fake Anthropic API, no network).
const RC = require('../lib/receipt');
const SENT = [], ANTH = []; const realFetch = global.fetch;
let SCAN = { kind: 'invoice', vendor: 'Big Rig Tire', number: 'INV-77', date: '2026-12-10', amount: 1234.5, unit: 'T-4381', reason: 'tires', method: 'cc', description: 'Replaced 4 steer tires', confidence: { vendor: 0.95, amount: 0.9, unit: 0.4 } };
global.fetch = async (u, o) => {
  const url = String(u);
  if (url.startsWith('https://api.anthropic.com/')) {
    const b = JSON.parse(o.body); ANTH.push(b);
    if (b.tool_choice) return { ok: true, status: 200, json: async () => ({ content: [{ type: 'tool_use', id: 'tu1', name: 'invoice_fields', input: SCAN }], stop_reason: 'tool_use', usage: { input_tokens: 1500, output_tokens: 120 } }) };
    return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: 'It is a picture of a dog.' }], stop_reason: 'end_turn', usage: { input_tokens: 800, output_tokens: 20 } }) };
  }
  if (url.startsWith('https://api.telegram.org/file/bot')) { const fid = url.split('/').pop().replace(/\.bin$/, ''); const b = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('JFIF fake receipt ' + fid)]); return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; }
  if (url.startsWith('https://api.telegram.org/bot')) {
    const m = url.split('/').pop(), b = o && typeof o.body === 'string' ? JSON.parse(o.body) : {}; SENT.push({ m, b });
    const res = m === 'getMe' ? { ok: true, result: { username: 'testbot', id: 7 } } : m === 'getFile' ? { ok: true, result: { file_id: b.file_id, file_path: 'photos/' + b.file_id + '.bin', file_size: 120 } } : { ok: true, result: { message_id: SENT.length } };
    return { json: async () => res };
  }
  return realFetch(u, o);
};
(async () => {
  const H = await require('./_h').boot(54346, { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_WEBHOOK_SECRET: 'hooksecret-hooksecret-1234567890' }), { ok, sleep } = H;
  /* ---------------- pure ---------------- */
  ok(RC.readCaption('').want && RC.readCaption('  ').want && RC.readCaption('invoice 4381').want && RC.readCaption('invoice 4381').rest === '4381' && RC.readCaption('Чек: шины').rest === 'шины' && RC.readCaption('#chek').want && !RC.readCaption('how many trucks are at the shop?').want, 'caption: empty or "invoice / чек / hisob …" wants a draft; a question does not');
  ok(!RC.readCaption('invoicing is hard').want, 'caption: a word that only starts like invoice is not enough');
  { const L = [{ id: 'a', num: '4381', company: 'c1' }, { id: 'b', num: 'T-77', company: 'c1' }, { id: 'c', num: '4381', company: 'c2' }, { id: 'd', num: '9', archived: true }];
    ok(RC.findUnit(L, 'T-77').id === 'b' && RC.findUnit(L, 'unit #t77').id === 'b' && RC.findUnit(L, '4381') === null && RC.findUnit(L, '4381', 'c2').id === 'c' && RC.findUnit(L, '9') === null && RC.findUnit(L, '') === null && RC.findUnit(L, 'zzz') === null, 'unit: found by number (spaces, # and “unit” ignored); two companies with the same number are not guessed; archived left out'); }
  { const V = [{ name: 'Big Rig Tire' }, { name: 'Pilot' }]; ok(RC.knownShop(V, 'BIG RIG TIRE, LLC').name === 'Big Rig Tire' && RC.knownShop(V, 'pilot').name === 'Pilot' && RC.knownShop(V, 'Love’s') === null && RC.knownShop(V, '') === null, 'shop: matched to the Shops list ignoring case and “LLC”'); }
  { const DB = { trucks: [{ id: 't1', num: '4381', company: 'c1' }], trailers: [{ id: 'tl1', num: '5018', company: 'c1' }], vend: [{ name: 'Big Rig Tire' }], inv: [] }, S = { comps: [{ id: 'c1', n: 'Alpha' }, { id: 'c2', n: 'Beta' }] };
    const sc = { fields: { vendor: 'big rig tire llc', number: 'A-1', amount: 100.5, unit: '4381', reason: 'tires', date: '2026-12-01' }, conf: { amount: 0.3 } };
    const d = RC.buildDraft(sc, '', { DB, S, today: '2026-12-16', owner: true, limit: 50, file: { id: 'f1', name: 'x.jpg', mime: 'image/jpeg', size: 9 } });
    ok(d.data.vendor === 'Big Rig Tire' && d.data.truck === 't1' && d.data.co === 'c1' && d.data.amt === 100.5 && d.data.date === '2026-12-01' && d.data.files[0].id === 'f1' && d.data.who === 'co' && !d.data.pend && d.low.join() === 'amount' && !d.none, 'draft: shop, unit and company found; the owner is never held back by the approval limit; low-confidence fields listed');
    const m = RC.buildDraft(sc, '', { DB, S, today: '2026-12-16', owner: false, limit: 50 }); ok(m.data.pend === true, 'draft: a member over the approval limit waits for the owner');
    const t = RC.buildDraft({ fields: { amount: 20, unit: '5018', reason: 'trailer' }, conf: {} }, '', { DB, S, today: '2026-12-16', owner: true }); ok(t.data.trailer === 'tl1' && t.data.truck === '' && t.data.date === '2026-12-16' && !t.shown.dateGiven, 'draft: a trailer reason looks at trailers first; a missing date is today');
    const u = RC.buildDraft({ fields: { amount: 20, unit: 'T-999', vendor: 'New Shop' }, conf: {} }, '', { DB, S, today: '2026-12-16', owner: true }); ok(u.data.truck === '' && u.data.truckT === 'T-999' && u.data.co === '' && u.shown.unitRaw === 'T-999', 'draft: a unit that is not on the site stays as typed text');
    const h = RC.buildDraft({ fields: { amount: 20 }, conf: {} }, 'unit 4381', { DB, S, today: '2026-12-16', owner: true }); ok(h.data.truck === 't1', 'draft: the caption can name the unit');
    const n = RC.buildDraft({ fields: { vendor: 'X' }, conf: {} }, '', { DB, S, today: '2026-12-16', owner: true }); ok(n.none === true && /could not find the total/.test(RC.draftText('en', n, s => s)), 'draft: no total → nothing to save');
    DB.inv = [{ id: 'i0', vendor: 'Big Rig Tire', num: 'A-1', amt: 100.5, date: '2026-12-01', truck: 't1' }]; const dd = RC.buildDraft(sc, '', { DB, S, today: '2026-12-16', owner: true }); ok(dd.dup && dd.dup.id === 'i0' && /already on the site/.test(RC.draftText('en', dd, s => s)), 'draft: an invoice that is already saved is warned about');
    const tx = RC.draftText('ru', d, s => s); ok(/Черновик инвойса/.test(tx) && /Big Rig Tire/.test(tx) && /\$100\.50/.test(tx) && /⚠️/.test(tx), 'draft text in Russian, low-confidence mark');
    const k = RC.keyboard('en', 'abcdefgh12345678', {}).inline_keyboard[0]; ok(k.length === 2 && k.every(b => b.callback_data.length <= 64) && RC.parseCb(k[0].callback_data).action === 'ok' && RC.parseCb(k[1].callback_data).action === 'no' && RC.keyboard('en', 'abcdefgh12345678', { noCreate: true }).inline_keyboard[0].length === 1 && RC.keyboard('en', 'abcdefgh12345678', { dup: true }).inline_keyboard[0][0].callback_data.startsWith('r:dup:'), 'buttons: short callback data, Create / Cancel, Save anyway'); }
  ok(RC.parseCb('r:ok:../x') === null && RC.parseCb('i:done:abc') === null && RC.parseCb('r:ok:abc') === null && RC.parseCb(null) === null, 'button data is parsed strictly');

  /* ---------------- the site and the bot ---------------- */
  process.env.ANTHROPIC_API_KEY = 'sk-test';
  const SEC = { 'X-Telegram-Bot-Api-Secret-Token': 'hooksecret-hooksecret-1234567890' };
  const boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner signs in');
  const owner = (await H.q('SELECT * FROM users WHERE is_owner')).rows[0];
  r = await boss.call('POST', '/api/sync', { kv: { comps: [{ id: 'c1', n: 'Alpha Freight', inv: '-100111' }, { id: 'c2', n: 'Beta Haul' }], tg: { tz: 'America/Chicago' }, apprv: { over: 500 } }, upserts: [
    { c: 'trucks', id: 't1', d: { id: 't1', num: '4381', company: 'c1' } }, { c: 'trucks', id: 't2', d: { id: 't2', num: '7000', company: 'c2' } }, { c: 'vend', id: 'v1', d: { id: 'v1', name: 'Big Rig Tire' } }] }); ok(r.s === 200, 'trucks, companies and a shop saved');
  r = await boss.call('POST', '/api/users', { name: 'Mia Office', username: 'mia', email: 'mia@example.com', role: 'member', password: 'Blue-Tractor-77', companies: ['c2'] }); ok(r.s === 200 && r.j.id, 'a member (Beta only)'); const mia = r.j.id;
  r = await boss.call('POST', '/api/users', { name: 'Ned Reader', username: 'ned', email: 'ned@example.com', role: 'member', password: 'Blue-Tractor-77' }); ok(r.s === 200 && r.j.id, 'a second member'); const ned = r.j.id;
  await H.q("INSERT INTO tg_chats(chat_id,user_id,digest) VALUES('5001',$1,false),('5002',$2,false),('5003',$3,false)", [owner.id, mia, ned]);
  r = await boss.call('POST', '/api/ai/config', { open: false, users: { [mia]: 'edit', [ned]: 'read' } }); ok(r.s === 200, 'AI access: Mia may edit, Ned may only read');
  const hook = (body) => boss.call('POST', '/tg/hook', { update_id: 1, ...body }, { headers: SEC });
  const photo = (from, text, fid) => hook({ message: { message_id: 10, from: { id: +from }, chat: { id: +from, type: 'private' }, photo: [{ file_id: fid || 'ph1', file_size: 100 }], ...(text ? { caption: text } : {}) } });
  const press = (from, data, mid) => hook({ callback_query: { id: 'cq' + Math.random().toString(36).slice(2, 6), from: { id: +from }, data, message: { message_id: mid || 55, chat: { id: +from, type: 'private' }, text: 'draft' } } });
  const sent = (chat, m = 'sendMessage') => SENT.filter(x => x.m === m && String(x.b.chat_id) === String(chat));
  const invs = async () => (await H.q("SELECT data FROM records WHERE ws='main' AND coll='inv' ORDER BY updated_at")).rows.map(x => x.data);
  const tokenOf = msg => { const b = msg && msg.b.reply_markup ? msg.b.reply_markup.inline_keyboard[0][0].callback_data : ''; return b.split(':')[2]; };
  // The bot works after the update is accepted (the hook answers 200 at once). Wait for what we expect to see, up to 15 s,
  // instead of a fixed pause that a slow machine (a CI runner) can overrun.
  const until = async (fn, ms = 15000) => { const t0 = Date.now(); for (;;) { let v = false; try { v = await fn(); } catch (e) { v = false; } if (v) return v; if (Date.now() - t0 > ms) return false; await sleep(25); } };
  const answered = () => SENT.some(x => x.m === 'answerCallbackQuery');

  // 1) the owner sends a picture without a caption → a draft with two buttons
  SENT.length = 0; r = await photo(5001); ok(r.s === 200, 'the update is accepted'); await until(() => sent(5001).length);
  { const m = sent(5001).pop(); ok(m && /Invoice draft/.test(m.b.text) && /Big Rig Tire/.test(m.b.text) && /\$1,234\.50/.test(m.b.text) && /4381/.test(m.b.text) && /Alpha Freight/.test(m.b.text) && /Tires/.test(m.b.text) && /Credit Card/.test(m.b.text), 'the bot answers with a draft: shop, total, unit (with its company), reason, payment');
    ok(m && /Unit: <b>4381<\/b> \(truck, Alpha Freight\)/.test(m.b.text) && /⚠️/.test(m.b.text), 'the unit found from “T-4381”; the field that was hard to read is marked ⚠️');
    const kb = m && m.b.reply_markup.inline_keyboard[0]; ok(kb && kb.length === 2 && /^r:ok:/.test(kb[0].callback_data) && /^r:no:/.test(kb[1].callback_data), 'two buttons: Create invoice / Cancel');
    ok((await invs()).length === 0, 'nothing is saved before the button is pressed');
    ok(ANTH.length === 1 && ANTH[0].tool_choice && ANTH[0].tool_choice.name === 'invoice_fields' && ANTH[0].messages[0].content[0].type === 'image', 'the picture goes to the model once, as an image, through the invoice_fields tool');
    const tok = tokenOf(m);
    // a stranger cannot use the buttons
    r = await press(9999, 'r:ok:' + tok); await until(answered); ok((await invs()).length === 0, 'a person who is not linked cannot press it');
    r = await press(5003, 'r:ok:' + tok); await until(() => SENT.filter(x => x.m === 'answerCallbackQuery' && x.b.show_alert).length >= 2); ok((await invs()).length === 0 && SENT.some(x => x.m === 'answerCallbackQuery' && x.b.show_alert), 'a read-only member cannot press it either');
    SENT.length = 0; r = await press(5001, 'r:ok:' + tok); await until(async () => (await invs()).length === 1 && SENT.some(x => x.m === 'editMessageText' && /Invoice saved/.test(x.b.text)) && SENT.some(x => x.m === 'sendDocument' || x.m === 'sendMediaGroup'));
    const L = await invs(); ok(L.length === 1, 'the owner presses Create invoice → one invoice');
    const v = L[0] || {}; ok(v.vendor === 'Big Rig Tire' && v.amt === 1234.5 && v.num === 'INV-77' && v.date === '2026-12-10' && v.truck === 't1' && v.co === 'c1' && v.reason === 'tires' && v.method === 'cc' && v.who === 'co' && v.notes === 'Replaced 4 steer tires', 'the invoice has what was on the picture, linked to the truck and its company');
    ok(Array.isArray(v.files) && v.files.length === 1 && /^[A-Za-z0-9_-]+$/.test(v.files[0].id) && v.files[0].mime === 'image/jpeg', 'the picture is attached to the invoice');
    ok(/Telegram/.test(v.by || '') && !v.pend, 'it says it came from Telegram (and was not held for approval: the owner)');
    ok(SENT.some(x => x.m === 'editMessageText' && /Invoice saved/.test(x.b.text) && !(x.b.reply_markup && x.b.reply_markup.inline_keyboard.length)), 'the message turns into “Invoice saved” without buttons');
    ok(SENT.some(x => x.m === 'sendDocument' || x.m === 'sendMediaGroup'), 'the company’s invoices group is told about the new invoice (with the picture), like any invoice');
    SENT.length = 0; await press(5001, 'r:ok:' + tok); await until(answered); ok((await invs()).length === 1 && SENT.some(x => x.m === 'answerCallbackQuery' && /not available/.test(x.b.text || '')), 'pressing again does not save a second one'); }

  // 2) the same picture again → the same invoice is caught
  SENT.length = 0; await photo(5001); await until(() => sent(5001).length);
  { const m = sent(5001).pop(); ok(m && /already on the site/.test(m.b.text), 'the second draft warns that this invoice is already on the site');
    SENT.length = 0; await press(5001, 'r:ok:' + tokenOf(m)); await until(() => SENT.some(x => x.m === 'editMessageText' && /Not saved/.test(x.b.text)));
    const e = SENT.find(x => x.m === 'editMessageText'); ok((await invs()).length === 1 && e && /Not saved/.test(e.b.text) && e.b.reply_markup.inline_keyboard[0][0].callback_data.startsWith('r:dup:'), 'Create invoice stops at the duplicate and offers “Save anyway”');
    SENT.length = 0; await press(5001, 'r:dup:' + tokenOf(m)); await until(async () => (await invs()).length === 2); ok((await invs()).length === 2, '“Save anyway” saves it'); }

  // 3) cancel
  SENT.length = 0; await photo(5001, 'invoice', 'ph2'); await until(() => sent(5001).length);
  { const m = sent(5001).pop(); ok(m && /Invoice draft/.test(m.b.text), 'a caption “invoice” also asks for a draft'); const tok = tokenOf(m);
    SENT.length = 0; await press(5001, 'r:no:' + tok); await until(() => SENT.some(x => x.m === 'editMessageText' && /Cancelled/.test(x.b.text))); ok(SENT.some(x => x.m === 'editMessageText' && /Cancelled/.test(x.b.text)) && (await invs()).length === 2, 'Cancel saves nothing');
    SENT.length = 0; await press(5001, 'r:ok:' + tok); await until(answered); ok((await invs()).length === 2, 'a cancelled draft cannot be saved later'); }

  // 4) a member: only her companies; over the approval limit it waits for the owner
  SCAN = { ...SCAN, number: 'M-1', amount: 900, unit: '7000', vendor: 'Shop Two' };
  SENT.length = 0; await photo(5002, '', 'ph3'); await until(() => sent(5002).length);
  { const m = sent(5002).pop(); ok(m && /Invoice draft/.test(m.b.text) && /Beta Haul/.test(m.b.text), 'a member gets a draft for a unit of her company');
    SENT.length = 0; await press(5002, 'r:ok:' + tokenOf(m)); await until(async () => (await invs()).some(x => x.num === 'M-1') && SENT.some(x => x.m === 'editMessageText' && /approval/.test(x.b.text))); const v = (await invs()).find(x => x.num === 'M-1');
    ok(v && v.truck === 't2' && v.co === 'c2' && v.pend === true, 'saved with her name, waiting for approval (900 is over the 500 limit)');
    ok(SENT.some(x => x.m === 'editMessageText' && /approval/.test(x.b.text)), 'the message says it waits for the owner');
    ok(!SENT.some(x => x.m === 'sendDocument' || x.m === 'sendMediaGroup'), 'an invoice that waits for approval is not announced yet'); }
  SCAN = { ...SCAN, number: 'M-2', amount: 50, unit: '4381' };   // Alpha's truck: not hers
  SENT.length = 0; await photo(5002, '', 'ph4'); await until(() => sent(5002).length);
  { const m = sent(5002).pop(); ok(m && !/Alpha Freight/.test(m.b.text) && /not on the site/.test(m.b.text), 'a unit outside her companies is not shown to her (it stays as typed text)'); }

  // 5) a picture that is not an invoice goes to the assistant as before; a read-only member gets no draft
  SCAN = { kind: 'not_an_invoice' }; ANTH.length = 0; SENT.length = 0; await photo(5001, '', 'ph5'); await until(() => sent(5001).some(x => /picture of a dog/.test(x.b.text)));
  ok(ANTH.length === 2 && !ANTH[1].tool_choice && sent(5001).some(x => /picture of a dog/.test(x.b.text)), 'not an invoice: the assistant answers about the picture (one scan call, then the chat)');
  SCAN = { kind: 'invoice', vendor: 'Pilot', amount: 20, confidence: {} }; ANTH.length = 0; SENT.length = 0; await photo(5003, '', 'ph6'); await sleep(500);
  ok(!sent(5003).some(x => /Invoice draft/.test(x.b.text)) && !ANTH.some(b => b.tool_choice), 'a read-only member gets no draft (no scan)');
  ANTH.length = 0; SENT.length = 0; await photo(5001, 'how many trucks do I have?', 'ph7'); await until(() => sent(5001).length >= 1);
  ok(!ANTH.some(b => b.tool_choice) && sent(5001).length >= 1, 'a picture with a question goes straight to the assistant');
  // no total on the picture
  SCAN = { kind: 'invoice', vendor: 'Pilot', confidence: {} }; SENT.length = 0; await photo(5001, '', 'ph8'); await until(() => sent(5001).length);
  { const m = sent(5001).pop(); ok(m && /could not find the total/.test(m.b.text) && m.b.reply_markup.inline_keyboard[0].length === 1, 'no total → no Create button, just Cancel'); }
  // the owner switches picture reading off
  await boss.call('POST', '/api/ai/config', { pics: false }); ANTH.length = 0; SENT.length = 0; await photo(5001, '', 'ph9'); await until(() => sent(5001).some(x => /switched off/.test(x.b.text)));
  ok(ANTH.length === 0 && sent(5001).some(x => /switched off/.test(x.b.text)), 'picture reading off: no scan, the bot says so'); await boss.call('POST', '/api/ai/config', { pics: true });
  // the model is down
  { const f0 = global.fetch; global.fetch = async (u, o) => String(u).startsWith('https://api.anthropic.com/') ? { ok: false, status: 500, json: async () => ({ error: { message: 'down' } }) } : f0(u, o);
    SENT.length = 0; await photo(5001, '', 'ph10'); await until(() => sent(5001).some(x => /could not read the picture/.test(x.b.text))); global.fetch = f0; ok(sent(5001).some(x => /could not read the picture/.test(x.b.text)), 'the model is down: a clear message, nothing saved'); }
  // old drafts are swept when a new one is made
  await H.q("INSERT INTO kv(ws,key,value,updated_at) VALUES('main','rcpt:oldoldold1','{}', now() - interval '5 days')");
  SCAN = { kind: 'invoice', vendor: 'Pilot', amount: 20, confidence: {} }; await photo(5001, '', 'ph11'); await until(async () => (await H.q("SELECT count(*) n FROM kv WHERE key='rcpt:oldoldold1'")).rows[0].n === '0');
  ok(((await H.q("SELECT count(*) n FROM kv WHERE key='rcpt:oldoldold1'")).rows[0].n) === '0', 'drafts older than three days are removed');
  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
