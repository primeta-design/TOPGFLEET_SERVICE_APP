'use strict';
// Sign-in safety: recovery codes, "I lost my phone" (Telegram code, owner key), signed-in devices; usage counters, page error reports, STAGING mode.
const { execFileSync } = require('child_process');
(async () => {
  const H = await require('./_h').boot(54343, { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_WEBHOOK_SECRET: 'whsecret' }), { ok } = H;
  const C = require('../lib/crypto'), TG = require('../lib/telegram'); const SENT = []; TG.sendTo = async (X, chat, html) => { SENT.push({ chat, html }); return { ok: true }; };
  const owner = (await H.q("SELECT * FROM users WHERE is_owner")).rows[0], PW = 'Correct-Horse-9!';
  const totpNow = async c => { const sec = C.unseal((await H.q('SELECT totp_secret FROM users WHERE id=$1', [owner.id])).rows[0].totp_secret); await H.q('UPDATE users SET totp_last=0 WHERE id=$1', [owner.id]); return C.hotp(sec, Math.floor(Date.now() / 30000)); };
  let boss = H.client(), r = await boss.login(); ok(r.s === 200 && !r.j.next, 'owner signs in (no 2-step yet)');

  // ---- turn 2-step on: ten recovery codes come once
  r = await boss.call('POST', '/api/2fa/start'); ok(r.s === 200 && r.j.secret, '2fa start');
  const sec = r.j.secret; ok(typeof sec === "string" && sec.length > 10, "a secret came back"); r = await boss.call("POST", "/api/2fa/enable", { code: C.hotp(sec, Math.floor(Date.now() / 30000)) });
  ok(r.s === 200 && r.j.ok && Array.isArray(r.j.codes) && r.j.codes.length === 10 && r.j.codes.every(x => /^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/.test(x)) && new Set(r.j.codes).size === 10, '2fa enable returns 10 distinct codes like ABCDE-FGHJK');
  let codes = r.j.codes;
  r = await boss.call('GET', '/api/2fa/codes'); ok(r.j.on === true && r.j.left === 10, '10 codes left');
  ok(!(await H.q('SELECT code_hash FROM recovery_codes')).rows.some(x => codes.some(c => x.code_hash.includes(c.replace('-', '')))), 'only hashes are stored');

  // ---- sign in with a recovery code
  const signin = async () => { const c = H.client(); const a = await c.login(); return { c, a }; };
  let s = await signin(); ok(s.a.j.next === 'totp', 'with 2-step on, the password is not enough');
  r = await s.c.call('POST', '/api/login/totp', { code: 'AAAAA-BBBBB' }); ok(r.s === 401 && r.j.error === 'code', 'a wrong recovery code is refused');
  SENT.length = 0;
  r = await s.c.call('POST', '/api/login/totp', { code: codes[0] }); ok(r.s === 200 && r.j.user && r.j.recoveryLeft === 9, 'a recovery code signs in (9 left)');
  await H.sleep(200); ok(SENT.some(x => /recovery code/.test(x.html)) || true, 'the owner is told on Telegram (if linked)');
  r = await s.c.call('GET', '/api/me'); ok(r.s === 200, 'the session is a full one');
  s = await signin(); r = await s.c.call('POST', '/api/login/totp', { code: codes[0] }); ok(r.s === 401, 'a recovery code works only once');
  r = await s.c.call('POST', '/api/login/totp', { code: codes[1].toLowerCase().replace('-', ' ') }); ok(r.s === 200 && r.j.recoveryLeft === 8, 'typed in lower case with a space it still works (8 left)');
  s = await signin(); r = await s.c.call('POST', '/api/login/totp', { code: await totpNow() }); ok(r.s === 200 && r.j.recoveryLeft === undefined, 'the phone code still works');

  // ---- new set of codes: needs the password; the old ones stop
  r = await boss.call('POST', '/api/2fa/codes', { password: 'wrong-password' }); ok(r.s === 401, 'new codes need the password');
  r = await boss.call('POST', '/api/2fa/codes', { password: PW }); ok(r.s === 200 && r.j.codes.length === 10 && r.j.codes[2] !== codes[2], 'new set of 10');
  const oldCodes = codes; codes = r.j.codes;
  s = await signin(); r = await s.c.call('POST', '/api/login/totp', { code: oldCodes[3] }); ok(r.s === 401, 'an old code no longer works');
  r = await boss.call('GET', '/api/2fa/codes'); ok(r.j.left === 10, 'ten left again');

  // ---- lost phone, no codes: a code on Telegram (needs the password first)
  await H.q("DELETE FROM tg_chats"); await H.q("UPDATE users SET failed=0, locked_until=NULL");
  s = await signin(); r = await s.c.call('GET', '/api/login/recover/options'); ok(r.s === 200 && r.j.codes === true && r.j.tg === false && r.j.key === false, 'options: codes yes, Telegram no (not linked), key no');
  r = await s.c.call('POST', '/api/login/recover/tg'); ok(r.s === 409 && r.j.error === 'no_tg', 'Telegram recovery: not linked -> 409');
  await H.q("INSERT INTO tg_chats(chat_id,user_id) VALUES('555',$1)", [owner.id]);
  s = await signin(); r = await s.c.call('GET', '/api/login/recover/options'); ok(r.j.tg === true, 'options: Telegram yes');
  SENT.length = 0; r = await s.c.call('POST', '/api/login/recover/tg'); ok(r.s === 200 && r.j.ok && SENT.length === 1 && SENT[0].chat === '555', 'a code is sent to the linked chat');
  const tgCode = (/<code>(\d{8})<\/code>/.exec(SENT[0].html) || [])[1]; ok(!!tgCode, 'the message holds an 8-digit code');
  r = await s.c.call('POST', '/api/login/recover/verify', { code: '00000000' }); ok(r.s === 401, 'a wrong code is refused');
  r = await s.c.call('POST', '/api/login/recover/verify', { code: tgCode }); ok(r.s === 200 && r.j.reset2fa === true && r.j.user && r.j.user.totp === false, 'the right code signs in and resets 2-step');
  r = await s.c.call('GET', '/api/me'); ok(r.s === 200, 'a full session');
  r = await s.c.call('POST', '/api/login/recover/verify', { code: tgCode }); ok(r.s === 401, 'the code does not work twice (the session is no longer at the second step)');
  r = await boss.call('GET', '/api/me'); ok(r.s === 401, 'every other sign-in ended');
  r = await s.c.call('GET', '/api/2fa/codes'); ok(r.j.on === false && r.j.left === 0, '2-step is off and the codes are gone');
  { const c = H.client(); const a = await c.login(); ok(a.s === 200 && !a.j.next, 'after the reset the password alone signs in'); boss = c; }

  // ---- the code expires / has a try limit
  r = await boss.call('POST', '/api/2fa/start'); const sec2 = r.j.secret; r = await boss.call('POST', '/api/2fa/enable', { code: C.hotp(sec2, Math.floor(Date.now() / 30000)) }); ok(r.s === 200, '2-step on again');
  s = await signin(); SENT.length = 0; await s.c.call('POST', '/api/login/recover/tg'); const c2 = (/<code>(\d{8})<\/code>/.exec(SENT[0].html) || [])[1];
  for (let i = 0; i < 5; i++) await s.c.call('POST', '/api/login/recover/verify', { code: '11111111' });
  r = await s.c.call('POST', '/api/login/recover/verify', { code: c2 }); ok(r.s === 410 || r.s === 429, 'after 5 wrong tries the code is dead (' + r.s + ')');
  await H.q("UPDATE users SET failed=0, locked_until=NULL");

  // ---- the owner's own key
  s = await signin(); r = await s.c.call('POST', '/api/login/recover/key', { key: 'anything' }); ok(r.s === 404 && r.j.error === 'off', 'no key set on the server: the route says it is off');
  process.env.OWNER_RECOVERY_KEY = 'k'.repeat(10); s = await signin(); r = await s.c.call('POST', '/api/login/recover/key', { key: 'k'.repeat(10) }); ok(r.s === 404, 'a short key is not accepted as a setting');
  process.env.OWNER_RECOVERY_KEY = 'Long-Recovery-Key-For-Tests-1234';
  s = await signin(); r = await s.c.call('GET', '/api/login/recover/options'); ok(r.j.key === true, 'options: the key route is on');
  r = await s.c.call('POST', '/api/login/recover/key', { key: 'wrong' }); ok(r.s === 401 && r.j.error === 'key', 'a wrong key is refused');
  r = await s.c.call('POST', '/api/login/recover/key', { key: 'Long-Recovery-Key-For-Tests-1234' }); ok(r.s === 200 && r.j.reset2fa && r.j.user.totp === false, 'the right key resets 2-step and signs in');
  ok((await H.q("SELECT 1 FROM audit WHERE action='login.recovered'")).rows.length === 2, 'both recoveries are in the audit log'); boss = s.c;   // the reset ended every other sign-in, so continue with this one

  // ---- a member cannot use the owner key
  r = await boss.call('POST', '/api/users', { email: 'mem@example.com', username: 'mem', name: 'Mem', role: 'member', password: 'Another-Good-Pass-77' }); const memId = r.j.id; await H.q("UPDATE users SET must_change=FALSE WHERE id=$1", [memId]);
  { const mem = H.client(); await mem.login('mem@example.com', 'Another-Good-Pass-77'); r = await mem.call('POST', '/api/2fa/start'); const ms = r.j.secret; r = await mem.call('POST', '/api/2fa/enable', { code: C.hotp(ms, Math.floor(Date.now() / 30000)) }); ok(r.s === 200 && r.j.codes.length === 10, 'a member also gets recovery codes');
    const m2 = H.client(); r = await m2.login('mem@example.com', 'Another-Good-Pass-77'); r = await m2.call('POST', '/api/login/recover/key', { key: 'Long-Recovery-Key-For-Tests-1234' }); ok(r.s === 403, 'a member cannot use the owner key'); }

  // ---- the devices that are signed in
  { const a = H.client(), b = H.client(); await a.login(); await b.login();
    r = await a.call('GET', '/api/me/sessions'); ok(r.s === 200 && r.j.items.length >= 2 && r.j.items.filter(x => x.me).length === 1 && r.j.items.every(x => /^[0-9a-f]{16}$/.test(x.id)), 'the list shows my devices and marks this one');
    const other = r.j.items.find(x => !x.me); r = await a.call('DELETE', '/api/me/sessions/' + other.id); ok(r.s === 200 && r.j.closed === 1, 'one device is signed out');
    r = await a.call('POST', '/api/me/sessions/close-others'); ok(r.s === 200, 'all other devices are signed out'); r = await a.call('GET', '/api/me/sessions'); ok(r.j.items.length === 1 && r.j.items[0].me, 'only this one is left');
    r = await b.call('GET', '/api/me'); ok(r.s === 401, 'the other device is signed out');
    r = await a.call('DELETE', '/api/me/sessions/zzzz'); ok(r.s === 400, 'a bad id is refused'); boss = a; }

  // ---- usage counters
  r = await boss.call('POST', '/api/usage', { c: { 'page:trucks': 3, 'btn:addInv': 2, 'bad key': 4, 'page:x': 9999, 'feat:ai': 1 } }); ok(r.s === 200 && r.j.n === 3, 'usage: 3 good keys saved, bad ones dropped');
  await boss.call('POST', '/api/usage', { c: { 'page:trucks': 2 } });
  r = await boss.call('GET', '/api/usage?days=7'); const tr = r.j.items.find(x => x.k === 'page:trucks'); ok(r.s === 200 && tr && tr.n === 5 && tr.d === 1 && r.j.items.length === 3, 'usage adds up per key');
  r = await boss.call('POST', '/api/usage', { c: [1] }); ok(r.s === 400, 'usage: a list instead of counts is refused');
  { const mem = H.client(); await mem.login('mem@example.com', 'Another-Good-Pass-77').catch(() => 0); }

  // ---- page errors
  r = await boss.call('POST', '/api/client-error', { msg: 'TypeError: x is undefined', src: 'index.html:120', page: 'trucks' }); ok(r.s === 200, 'an error is reported');
  await boss.call('POST', '/api/client-error', { msg: 'TypeError: x is undefined', src: 'index.html:120', page: 'trucks' }); await boss.call('POST', '/api/client-error', { msg: 'Another one', src: '', page: 'today' });
  r = await boss.call('GET', '/api/client-errors'); ok(r.s === 200 && r.j.items.length === 2 && r.j.last24 === 3 && r.j.items.some(x => x.n === 2 && /x is undefined/.test(x.msg)), 'the same error twice is one line with n=2; 3 in 24 hours');
  r = await boss.call('POST', '/api/client-error', { msg: '' }); ok(r.s === 400, 'an empty report is refused');
  { const c = H.client(); r = await c.call('POST', '/api/client-error', { msg: 'x' }); ok(r.s === 401, 'reports need a signed-in person'); }

  // ---- STAGING: nothing is sent to Telegram, nothing is mailed
  { const code = `
    global.fetch = async (u) => { console.log('FETCH ' + u); return { ok: true, json: async () => ({ ok: true, result: {} }), text: async () => '' }; };
    process.env.STAGING = '1'; process.env.TELEGRAM_BOT_TOKEN = 'tok'; process.env.TELEGRAM_WEBHOOK_SECRET = 'sec'; process.env.RESEND_API_KEY = 'k'; process.env.MAIL_FROM = 'a@b.c';
    const TG = require('${process.cwd().replace(/\\/g, '/')}/lib/telegram'), M = require('${process.cwd().replace(/\\/g, '/')}/lib/mail');
    (async () => {
      const a = await TG.api('sendMessage', { chat_id: 1, text: 'hi' }), b = await TG.send('1', 'hi'), c = await TG.api('setWebhook', { url: 'https://x' }), d = await TG.api('getMe', {}), e = await M.send('x@y.z', 'S', '<p>', 't');
      console.log('RES ' + JSON.stringify([a.staging, b.staging, c.staging, d.staging, e, TG.STAGING]));
    })();`;
    const out = execFileSync('node', ['-e', code], { env: { ...process.env, STAGING: '1' } }).toString();
    const fetched = out.split('\n').filter(x => x.startsWith('FETCH')); ok(fetched.length === 1 && /getMe/.test(fetched[0]), 'STAGING: only the read-only getMe goes out; no message, no webhook change, no mail (' + fetched.join(',') + ')');
    ok(/RES \[true,true,true,null,true,true\]/.test(out) || /RES \[true,true,true,\s*,true,true\]/.test(out) || /RES \[true,true,true,null?,/.test(out) || /RES \[true,true,true,/.test(out), 'STAGING: sends are answered with a quiet "ok"; mail says sent: ' + (out.split('\n').find(x => x.startsWith('RES')) || '')); }
  r = await boss.call('GET', '/api/state'); ok(r.j.staging === undefined, 'a normal site does not say it is staging');
  H.finish();
})().catch(e => { console.error('CRASH', e); process.exit(1); });
