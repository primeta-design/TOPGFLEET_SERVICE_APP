'use strict';
// The owner stays anonymous, second part: the e-mail that invites somebody, the assistant (unit check, "Conclusion with AI"), the weekly PTI report,
// and the rule that nobody else may be called CIO (that word stands for him on every record).
// Fake mail, Telegram and Anthropic APIs: nothing leaves this machine.
const MAILS = [], ANTH = [], SENT = []; const realFetch = global.fetch;
global.fetch = async (u, o) => {
  const url = String(u);
  if (url.startsWith('https://api.resend.com/')) { MAILS.push(JSON.parse(o.body)); return { ok: true, status: 200, text: async () => '' }; }
  if (url.startsWith('https://api.anthropic.com/')) { ANTH.push(JSON.parse(o.body)); return { ok: true, status: 200, json: async () => ({ usage: { input_tokens: 40, output_tokens: 8 }, content: [{ type: 'text', text: 'It is being handled.' }], stop_reason: 'end_turn' }) }; }
  if (url.startsWith('https://api.telegram.org/bot')) { const m = url.split('/').pop(); SENT.push({ m, b: o && typeof o.body === 'string' ? JSON.parse(o.body) : {} }); return { json: async () => (m === 'getMe' ? { ok: true, result: { username: 'testbot', id: 7 } } : { ok: true, result: { message_id: SENT.length } }) }; }
  return realFetch(u, o);
};
(async () => {
  const H = await require('./_h').boot(54384, { ADMIN_NAME: 'Nate Quill', OPS_OFF: '1', RESEND_API_KEY: 'rk-test', MAIL_FROM: 'fleet@example.com', ANTHROPIC_API_KEY: 'sk-test', TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_WEBHOOK_SECRET: 'hooksecret-hooksecret-1234567890' }), { ok } = H;
  const TG = require('../lib/telegram'), CIO = require('../lib/cio'), NAME = 'Nate Quill', PW = 'Purple-Anchor-42', now = Date.now();
  const boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'the owner signs in');
  const ownerId = (await boss.call('GET', '/api/me')).j.user.id;
  const mk = async (name, email, role) => { const x = await boss.call('POST', '/api/users', { name, username: name.toLowerCase(), email, role, password: PW }); ok(x.s === 200, name + ' (' + role + ') is added'); return x.j.id; };
  const aid = await mk('Andrew', 'andrew@example.com', 'admin'), bid = await mk('Bea', 'bea@example.com', 'member');
  const andrew = H.client(); r = await andrew.login('andrew@example.com', PW); ok(r.s === 200, 'Andrew signs in');
  r = await boss.call('POST', '/api/ai/config', { open: true, level: 'read', chkUsers: [aid] }); ok(r.s === 200, 'the owner gives the assistant to everybody (read) and the unit check to Andrew');

  /* ---------------- 1) the e-mail that invites somebody ---------------- */
  MAILS.length = 0; r = await boss.call('POST', '/api/invites', { email: 'zed@example.com' }); const zedTok = String((r.j && r.j.link) || '').split('/').pop();
  ok(r.s === 200 && MAILS.length === 1 && !!zedTok, 'the owner invites somebody (' + r.s + ', ' + MAILS.length + ' mail)');
  { const t = JSON.stringify(MAILS[0] || {}); ok(/CIO invited you as member/.test(t) && !/Nate|Quill/.test(t), 'the e-mail says that CIO invited, not his name'); }
  MAILS.length = 0; r = await andrew.call('POST', '/api/invites', { email: 'yan@example.com' }); ok(r.s === 200 && /Andrew invited you as member/.test(JSON.stringify(MAILS[0] || {})), 'an admin’s invite still names the admin');

  /* ---------------- 2) nobody else may be called CIO ---------------- */
  r = await boss.call('POST', '/api/users', { name: ' cio ', username: 'cio2', email: 'cio2@example.com', role: 'member', password: PW }); ok(r.s === 400, 'a new person cannot be called CIO (' + r.s + ')');
  r = await andrew.call('PATCH', '/api/me', { name: 'Cio' }); ok(r.s === 400, 'nor can somebody rename himself to CIO (' + r.s + ')');
  r = await boss.call('PATCH', '/api/users/' + bid, { name: 'CIO' }); ok(r.s === 400, 'nor can the owner give that name to somebody (' + r.s + ')');
  r = await H.client().call('POST', '/api/invite/' + zedTok + '/accept', { name: 'cio', password: 'Silver-Pencil-3380' }); ok(r.s === 400, 'nor can an invited person choose it (' + r.s + ')');
  r = await andrew.call('PATCH', '/api/me', { name: 'Andrew H' }); ok(r.s === 200, 'other names are fine');
  ok(CIO.reserved('CIO') && CIO.reserved(' cio ', { is_owner: false }) && !CIO.reserved('CIO', { is_owner: true, super: true }) && !CIO.reserved('Ciora'), 'only he may carry the word himself');

  /* ---------------- 3) the assistant ---------------- */
  r = await boss.call('POST', '/api/sync', { kv: { prio: [{ id: 'p1', n: 'High' }] }, upserts: [
    { c: 'trucks', id: 't1', d: { id: 't1', num: '4381', tg: '-1007001' } },
    { c: 'issues', id: 'i1', d: { id: 'i1', title: '4381 brake light', desc: 'Light out', pr: 'p1', status: 'open', created: now - 36e5, cby: NAME, owner: ownerId, tid: 't1',
      cmt: [{ id: 'n1', by: NAME, at: now - 3e4, txt: 'I looked at it' }, { id: 'n2', by: 'Andrew H', at: now - 2e4, txt: 'Ordered a bulb' }] } }] }); ok(r.s === 200, 'an issue given to him, with notes');
  const AI = TG.ai(), andrewRow = (await H.q('SELECT * FROM users WHERE id=$1', [aid])).rows[0];
  { const a = await AI.runTool(andrewRow, 'read', 'unit_check', { unit: '4381' }), o = ((a.issues || {}).open || [])[0];
    ok(!!o && o.assignedTo === 'CIO', 'the unit check says who is on the issue: CIO (' + (o && o.assignedTo) + ')'); }
  ANTH.length = 0; r = await andrew.call('POST', '/api/issues/conclude', { id: 'i1', lang: 'en' }); ok(r.s === 200 && ANTH.length === 1, 'an admin asks for the conclusion (' + r.s + ')');
  { const c = String(((ANTH[0] || {}).messages || [{}])[0].content || '');
    ok(/Assigned to: CIO\n/.test(c) && /\] CIO: I looked at it/.test(c) && /\] Andrew H: Ordered a bulb/.test(c) && !/Nate|Quill/.test(c), 'the AI is told “CIO”, never his name (' + c.split('\n').filter(x => /Assigned|\]/.test(x)).join(' | ') + ')'); }
  ANTH.length = 0; r = await boss.call('POST', '/api/issues/conclude', { id: 'i1', lang: 'en' }); ok(r.s === 200 && ANTH.length === 1, 'the owner asks too');
  { const c = String(((ANTH[0] || {}).messages || [{}])[0].content || ''); ok(/Assigned to: Nate Quill\n/.test(c) && /\] Nate Quill: I looked at it/.test(c), 'his own assistant reads what is stored (he knows his name)'); }

  /* ---------------- 4) the weekly PTI report: an acceptance written before he was anonymous ---------------- */
  const wk = '2026-12-14';
  await H.q("INSERT INTO kv(ws,key,value) VALUES('main','ptiBot',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ weeks: { [wk]: { t1: { done: '2026-12-16', by: NAME, n: 2, sentAt: 1765900000 }, } } })]);
  { const X = TG.MAIN, rep = X && X.pti ? await X.pti.weekReport(wk, '') : null, rows = rep ? JSON.stringify(rep) : '';
    ok(!!rep && /"num":"4381"/.test(rows) && /"by":"CIO"/.test(rows) && !/Nate|Quill/.test(rows), 'the report says who accepted it: CIO (' + rows.slice(0, 100) + ')'); }

  await H.finish();
})().catch(e => { console.error(e); process.exit(1); });
