'use strict';
// AI reads pictures: the owner's on / off switches, who is approved, the "fill the invoice from its picture" endpoint and what it says when it cannot (fake Anthropic API, no network).
const ANTH = []; const realFetch = global.fetch; let FAIL = null;   // FAIL = { status, message } makes the fake provider answer with an error
let REPLY = { kind: 'invoice', vendor: '  Big Rig   Tire ', number: 'INV-77', date: '2024-03-05', amount: '1,234.50', unit: 'T214', reason: 'tires', method: 'bogus', description: 'Replaced 4 steer tires', confidence: { vendor: 0.95, amount: 0.4, number: 'x' } };
global.fetch = async (u, o) => {
  if (String(u).startsWith('https://api.anthropic.com/')) { const b = JSON.parse(o.body); ANTH.push(b); if (FAIL) return { ok: false, status: FAIL.status, json: async () => ({ error: { type: 'x', message: FAIL.message } }) }; return { ok: true, status: 200, json: async () => ({ content: [{ type: 'tool_use', id: 'tu1', name: 'invoice_fields', input: REPLY }], stop_reason: 'tool_use', usage: { input_tokens: 2000, output_tokens: 150 } }) }; }
  return realFetch(u, o);
};
(async () => {
  const H = await require('./_h').boot(54340), { ok } = H;
  const boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner login');
  const pdf = Buffer.from('%PDF-1.4 test invoice');
  r = await boss.call('POST', '/api/files', pdf, { ct: 'application/pdf', headers: { 'X-Filename': 'inv.pdf' } }); ok(r.s === 200 && r.j.id, 'a bill is uploaded'); const fid = r.j.id;

  r = await boss.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 503 && r.j.error === 'key', 'no API key: the scan says so (503)');
  r = await boss.call('GET', '/api/state'); ok(r.j.user.ai.pics === false && r.j.user.ai.scan === false, 'no API key: the form shows no scan button (user.ai.pics and scan are false)');
  r = await boss.call('GET', '/api/ai/admin'); ok(r.s === 200 && r.j.keyOn === false, 'no API key: the AI page knows it');
  process.env.ANTHROPIC_API_KEY = 'sk-test';
  r = await boss.call('GET', '/api/state'); ok(r.j.user.ai.pics === true && r.j.user.ai.scan === true, 'with a key and the default setting the scan button is on for the owner');
  r = await boss.call('GET', '/api/ai/admin'); ok(r.j.keyOn === true && Array.isArray(r.j.cfg.scanUsers) && r.j.cfg.scan === true && r.j.cfg.chk === true && Array.isArray(r.j.cfg.chkUsers) && r.j.msgs && r.j.msgs.n === 0, 'the AI page gets the new switches (on), the empty approval lists and the saved-messages count');
  r = await boss.call('GET', '/api/ai/admin'); ok(r.s === 200 && r.j.cfg.pics === true, 'the AI page gets the switch (default on)');

  r = await boss.call('POST', '/api/ai/scan', { id: 'nope' + 1 }); ok(r.s === 404 && r.j.error === 'file', 'an unknown file: 404');
  r = await boss.call('POST', '/api/ai/scan', { id: '../x' }); ok(r.s === 400, 'a bad id: 400');
  r = await boss.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 200 && r.j.ok, 'the scan answers');
  const f = r.j.fields || {}, cf = r.j.conf || {};
  ok(f.vendor === 'Big Rig Tire' && f.number === 'INV-77' && f.amount === 1234.5 && f.unit === 'T214' && f.reason === 'tires' && f.description === 'Replaced 4 steer tires', 'fields come back cleaned (spaces, "1,234.50" as a number)');
  ok(f.date === '2024-03-05' && f.method === undefined, 'a real date stays, an unknown payment method is dropped');
  ok(cf.vendor === 0.95 && cf.amount === 0.4 && cf.number === 0.5, 'confidence per field (a bad value becomes 0.5)');
  const b = ANTH[0]; ok(b && b.tool_choice && b.tool_choice.name === 'invoice_fields' && b.messages[0].content[0].type === 'document' && b.messages[0].content[0].source.media_type === 'application/pdf', 'the PDF goes to the model as a document and the answer is forced through the tool');
  { const lg = (await H.q("SELECT * FROM ai_log WHERE chat_id='scan' ORDER BY id DESC LIMIT 1")).rows[0]; ok(lg && +lg.cost > 0 && lg.ok && /inv\.pdf/.test(lg.question), 'every scan is logged with its cost'); }

  REPLY = { kind: 'invoice', date: '2999-01-01', amount: -5, vendor: '', confidence: {} };
  r = await boss.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 200 && r.j.none === true && !r.j.fields.date && r.j.fields.amount === undefined, 'a future date and a negative amount are dropped; nothing usable -> none');
  REPLY = { kind: 'not_an_invoice' };
  r = await boss.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 200 && r.j.none === true, 'a picture that is not an invoice -> none');

  // the owner switches picture reading off
  r = await boss.call('POST', '/api/ai/config', { pics: false }); ok(r.s === 200 && r.j.cfg.pics === false, 'the owner switches picture reading off');
  ANTH.length = 0; r = await boss.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 403 && r.j.error === 'off' && ANTH.length === 0, 'off: the scan is refused and the model is not called');
  r = await boss.call('GET', '/api/state'); ok(r.j.user.ai.pics === false && r.j.user.ai.scan === false, 'off: the form shows no scan button');
  { const TG = require('../lib/telegram'); const u = (await H.q('SELECT * FROM users WHERE is_owner')).rows[0];
    const t = await TG.ai().chat(u, 'owner', 'c1', 'what is this?', { name: 'a.jpg', mime: 'image/jpeg', buf: Buffer.from('xx') }); ok(/switched off/.test(t) && ANTH.length === 0, 'off: a photo sent to the Telegram bot is not read either'); }
  r = await boss.call('POST', '/api/ai/config', { pics: 'yes' }); ok(r.s === 200 && r.j.cfg.pics === false, 'a non-boolean value changes nothing');
  r = await boss.call('POST', '/api/ai/config', { pics: true }); ok(r.s === 200 && r.j.cfg.pics === true, 'and back on');
  r = await boss.call('POST', '/api/ai/scan', { id: fid }); REPLY = { kind: 'invoice', amount: 10, confidence: { amount: 1 } }; r = await boss.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 200 && r.j.fields.amount === 10, 'on again: it reads');

  // other people
  r = await boss.call('POST', '/api/users', { name: 'Mia', username: 'mia', email: 'mia@example.com', role: 'member', password: 'Blue-Tractor-77' }); ok(r.s === 200, 'a member is made'); const mia = r.j.id;
  r = await boss.call('POST', '/api/users', { name: 'Dan', username: 'dan', email: 'dan@example.com', role: 'driver', password: 'Blue-Tractor-77' }); ok(r.s === 200, 'a driver is made'); const dan = r.j.id;
  await H.q('UPDATE users SET must_change=FALSE');
  const m = H.client(); r = await m.login('mia@example.com', 'Blue-Tractor-77'); ok(r.s === 200, 'member login');
  r = await m.call('GET', '/api/state'); ok(r.j.user.ai.scan === false, 'a member who is not approved gets no scan button');
  ANTH.length = 0; r = await m.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 403 && r.j.error === 'noacc' && ANTH.length === 0, 'a member who is not approved is refused (403 noacc) and the model is not called');
  r = await m.call('POST', '/api/ai/config', { pics: false }); ok(r.s === 403, 'a member cannot switch it');
  r = await m.call('POST', '/api/ai/config', { scanUsers: [mia] }); ok(r.s === 403, 'a member cannot approve himself');
  r = await boss.call('POST', '/api/ai/config', { scanUsers: 'mia' }); ok(r.s === 200 && r.j.cfg.scanUsers.length === 0, 'a list that is not a list changes nothing');
  r = await boss.call('POST', '/api/ai/config', { scanUsers: [mia, dan, 'nobody', mia] }); ok(r.s === 200 && r.j.cfg.scanUsers.join() === mia, 'approvals: only known non-driver people are kept, once each (a driver and a stranger are dropped)');
  r = await boss.call('POST', '/api/ai/config', { scanUsers: [mia] }); ok(r.s === 200 && r.j.cfg.scanUsers.join() === mia, 'the owner approves Mia');
  r = await m.call('GET', '/api/state'); ok(r.j.user.ai.scan === true, 'the approved member gets the scan button');
  r = await m.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 200 && r.j.ok, 'an approved member may scan');
  r = await boss.call('POST', '/api/ai/config', { scan: false }); ok(r.s === 200 && r.j.cfg.scan === false && r.j.cfg.pics === true, 'the owner switches only "Fill from picture" off (pictures in the bot stay on)');
  ANTH.length = 0; r = await boss.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 403 && r.j.error === 'off' && ANTH.length === 0, 'scan off: even the owner is refused, the model is not called');
  r = await m.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 403 && r.j.error === 'off', 'scan off: an approved member is refused');
  r = await boss.call('GET', '/api/state'); ok(r.j.user.ai.scan === false && r.j.user.ai.pics === true, 'scan off: no button, but pictures are still on');
  r = await boss.call('POST', '/api/ai/config', { scan: true }); ok(r.s === 200 && r.j.cfg.scan === true, 'scan on again');
  r = await boss.call('POST', '/api/ai/config', { scanUsers: [] }); r = await m.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 403 && r.j.error === 'noacc', 'approval taken away: refused again');
  { const miaRow = (await H.q('SELECT * FROM users WHERE id=$1', [mia])).rows[0], x = await require('../lib/telegram').ai().scanInvoice(miaRow, fid); ok(x.ok, 'not approved for the site\'s button: the Telegram bot\'s receipt reading is another thing and still works (pictures are on)'); }
  r = await boss.call('POST', '/api/ai/config', { scan: false }); { const miaRow = (await H.q('SELECT * FROM users WHERE id=$1', [mia])).rows[0], x = await require('../lib/telegram').ai().scanInvoice(miaRow, fid); ok(x.ok, 'the button\'s own switch off: the bot\'s receipt reading is not stopped (only the picture switch stops it)'); }
  r = await boss.call('POST', '/api/ai/config', { scan: true });
  r = await boss.call('POST', '/api/ai/config', { scanUsers: [mia] });
  const d = H.client(); r = await d.login('dan@example.com', 'Blue-Tractor-77'); ok(r.s === 200, 'driver login');
  r = await d.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 403, 'a driver cannot scan');
  r = await boss.call('POST', '/api/access/section', { section: 'invoices', allow: [mia], read: [mia] }); ok(r.s === 200, 'invoices made read-only for the member');
  r = await m.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 403 && r.j.error === 'section', 'a read-only member cannot scan');
  r = await boss.call('POST', '/api/access/section', { section: 'invoices', allow: [mia], read: [] }); ok(r.s === 200, 'invoices open again');
  r = await boss.call('POST', '/api/ai/config', { cap: 0.01 }); ok(r.s === 200, 'a tiny monthly budget');
  r = await m.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 402 && r.j.error === 'cap', 'budget used up: a member is stopped (402)');
  r = await boss.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 200, 'the owner is never stopped by the budget');
  r = await boss.call('POST', '/api/ai/config', { cap: 0 });

  // when the AI provider says no: a short reason for everybody, the provider's own words only for the owner, and the log keeps them
  FAIL = { status: 400, message: 'Your credit balance is too low to access the API.' };
  r = await boss.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 502 && r.j.error === 'api' && r.j.code === 400 && /credit balance/.test(r.j.why), 'owner: provider error -> 502 api, the code and the provider\'s words');
  r = await m.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 502 && r.j.error === 'api' && r.j.code === 400 && r.j.why === undefined, 'member: the same error, without the provider\'s words');
  { const lg = (await H.q("SELECT answer, ok FROM ai_log WHERE chat_id='scan' ORDER BY id DESC LIMIT 1")).rows[0]; ok(lg && !lg.ok && /credit balance/.test(lg.answer), 'the AI log keeps what the provider said'); }
  FAIL = { status: 401, message: 'invalid x-api-key' }; r = await boss.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 502 && r.j.error === 'key' && r.j.code === 401, 'a rejected key is called "key" (not a generic failure)');
  FAIL = { status: 429, message: 'rate limited' }; r = await boss.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 503 && r.j.error === 'busy' && r.j.code === 429, 'the provider is busy -> "busy" (different from our own hourly limit)');
  FAIL = { status: 529, message: 'overloaded' }; r = await boss.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 503 && r.j.error === 'busy', 'overloaded -> busy');
  FAIL = null;
  { const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(8 * 1024 * 1024, 1)]), mid = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(6 * 1024 * 1024, 1)]);
    r = await boss.call('POST', '/api/files', big, { ct: 'image/jpeg', headers: { 'X-Filename': 'big.jpg' } }); ok(r.s === 200 && r.j.id, 'an 8 MB photo is uploaded'); const bigId = r.j.id;
    r = await boss.call('POST', '/api/ai/scan', { id: bigId }); ok(r.s === 413 && r.j.error === 'big' && r.j.lim === 7, 'an 8 MB photo is too big for the AI: 413 with the limit (7 MB)');
    r = await boss.call('POST', '/api/files', mid, { ct: 'image/jpeg', headers: { 'X-Filename': 'mid.jpg' } }); const midId = r.j.id; ANTH.length = 0;
    r = await boss.call('POST', '/api/ai/scan', { id: midId }); ok(r.s === 200 && ANTH.length === 1, 'a 6 MB photo goes through (the limit used to be 5 MB)'); }
  await H.finish();
})().catch(e => { console.error(e); process.exit(1); });
