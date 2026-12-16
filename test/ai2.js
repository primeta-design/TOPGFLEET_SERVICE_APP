'use strict';
// AI reads pictures: the owner's on / off switch, the "fill the invoice from its picture" endpoint (fake Anthropic API, no network).
const ANTH = []; const realFetch = global.fetch;
let REPLY = { kind: 'invoice', vendor: '  Big Rig   Tire ', number: 'INV-77', date: '2024-03-05', amount: '1,234.50', unit: 'T214', reason: 'tires', method: 'bogus', description: 'Replaced 4 steer tires', confidence: { vendor: 0.95, amount: 0.4, number: 'x' } };
global.fetch = async (u, o) => {
  if (String(u).startsWith('https://api.anthropic.com/')) { const b = JSON.parse(o.body); ANTH.push(b); return { ok: true, status: 200, json: async () => ({ content: [{ type: 'tool_use', id: 'tu1', name: 'invoice_fields', input: REPLY }], stop_reason: 'tool_use', usage: { input_tokens: 2000, output_tokens: 150 } }) }; }
  return realFetch(u, o);
};
(async () => {
  const H = await require('./_h').boot(54340), { ok } = H;
  const boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner login');
  const pdf = Buffer.from('%PDF-1.4 test invoice');
  r = await boss.call('POST', '/api/files', pdf, { ct: 'application/pdf', headers: { 'X-Filename': 'inv.pdf' } }); ok(r.s === 200 && r.j.id, 'a bill is uploaded'); const fid = r.j.id;

  r = await boss.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 503 && r.j.error === 'key', 'no API key: the scan says so (503)');
  r = await boss.call('GET', '/api/state'); ok(r.j.user.ai.pics === false, 'no API key: the form shows no scan button (user.ai.pics is false)');
  process.env.ANTHROPIC_API_KEY = 'sk-test';
  r = await boss.call('GET', '/api/state'); ok(r.j.user.ai.pics === true, 'with a key and the default setting the scan button is on');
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
  r = await boss.call('GET', '/api/state'); ok(r.j.user.ai.pics === false, 'off: the form shows no scan button');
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
  r = await m.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 200 && r.j.ok, 'a member may scan');
  r = await m.call('POST', '/api/ai/config', { pics: false }); ok(r.s === 403, 'a member cannot switch it');
  const d = H.client(); r = await d.login('dan@example.com', 'Blue-Tractor-77'); ok(r.s === 200, 'driver login');
  r = await d.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 403, 'a driver cannot scan');
  r = await boss.call('POST', '/api/access/section', { section: 'invoices', allow: [mia], read: [mia] }); ok(r.s === 200, 'invoices made read-only for the member');
  r = await m.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 403 && r.j.error === 'section', 'a read-only member cannot scan');
  r = await boss.call('POST', '/api/access/section', { section: 'invoices', allow: [mia], read: [] }); ok(r.s === 200, 'invoices open again');
  r = await boss.call('POST', '/api/ai/config', { cap: 0.01 }); ok(r.s === 200, 'a tiny monthly budget');
  r = await m.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 402 && r.j.error === 'cap', 'budget used up: a member is stopped (402)');
  r = await boss.call('POST', '/api/ai/scan', { id: fid }); ok(r.s === 200, 'the owner is never stopped by the budget');
  await H.finish();
})().catch(e => { console.error(e); process.exit(1); });
