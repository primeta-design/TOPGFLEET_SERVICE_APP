'use strict';
// C5: the "Management" role — sees what the owner allows, changes nothing. Only the owner adds it; the server refuses every write for it (all routes, checked one by one).
(async () => {
  const H = await require('./_h').boot(54349), { ok } = H;
  const SERVER = require('../server.js'), app = SERVER.app, db = require('../lib/db');
  const owner = H.client(), vw = H.client(), mb = H.client(), ad = H.client(), anon = H.client();
  await owner.login();
  const mk = async (u, role, c) => { const r = await owner.call('POST', '/api/users', { name: u, username: u, email: u + '@example.com', role, password: 'Purple-Anchor-42' }); const l = await c.login(u + '@example.com', 'Purple-Anchor-42'); return { r, l, id: r.j && r.j.id }; };
  const V = await mk('vw1', 'viewer', vw), M = await mk('mb1', 'member', mb), A = await mk('ad1', 'admin', ad);
  ok(V.r.s === 200 && V.id && M.r.s === 200 && A.r.s === 200, 'the owner adds a Management person (and a member, an admin)');
  ok(V.l.s === 200, 'the Management person signs in');

  /* ---- who may add one ---- */
  let r = await ad.call('POST', '/api/users', { name: 'x', username: 'x1x', email: 'x1x@example.com', role: 'viewer', password: 'Purple-Anchor-42' }); ok(r.s === 403, 'an admin cannot add a Management person: only the owner');
  r = await mb.call('POST', '/api/users', { name: 'x', username: 'x2x', email: 'x2x@example.com', role: 'viewer', password: 'Purple-Anchor-42' }); ok(r.s === 403, 'a member cannot');
  r = await vw.call('POST', '/api/users', { name: 'x', username: 'x3x', email: 'x3x@example.com', role: 'member', password: 'Purple-Anchor-42' }); ok(r.s === 403, 'a Management person cannot add anyone');
  r = await owner.call('POST', '/api/users', { name: 'Drv', username: 'drv1', email: 'drv1@example.com', role: 'driver', password: 'Purple-Anchor-42' });
  r = await ad.call('PATCH', '/api/users/' + r.j.id, { role: 'viewer' }); ok(r.s === 403, 'an admin cannot turn a driver into a Management person');
  r = await ad.call('PATCH', '/api/users/' + M.id, { role: 'viewer' }); ok(r.s === 403, 'nor a member');
  r = await owner.call('PATCH', '/api/users/' + M.id, { role: 'viewer' }); ok(r.s === 200, 'the owner can change a role to Management…');
  r = await owner.call('PATCH', '/api/users/' + M.id, { role: 'member' }); ok(r.s === 200, '…and back');
  r = await ad.call('GET', '/api/users'); ok(r.s === 200 && !r.j.users.some(u => u.role === 'viewer'), 'an admin does not see the Management person among the people they manage');
  r = await owner.call('GET', '/api/users'); ok(r.s === 200 && r.j.users.some(u => u.username === 'vw1' && u.role === 'viewer'), 'the owner sees it with its role');
  r = await owner.call('POST', '/api/invites', { email: 'inv-vw@example.com', role: 'viewer' }); ok(r.s === 200, 'the owner can invite a Management person'); { const row = (await H.q("SELECT role FROM invites WHERE email='inv-vw@example.com'")).rows[0]; ok(row && row.role === 'viewer', 'the invitation keeps the role'); }
  r = await ad.call('POST', '/api/invites', { email: 'inv-ad@example.com', role: 'viewer' }); { const row = (await H.q("SELECT role FROM invites WHERE email='inv-ad@example.com'")).rows[0]; ok(!row || row.role === 'member', 'an admin’s invitation can only make a member'); }

  /* ---- what it sees ---- */
  await owner.call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: 't1', d: { num: '4381', status: '', company: 'c1' } }, { c: 'issues', id: 'i1', d: { title: '4381 brakes', desc: 'squeal', pr: 'p1', status: 'open' } }, { c: 'inv', id: 'v1', d: { truck: 't1', amt: 10, reason: 'tow', method: 'cc', who: 'co' } }] });
  r = await vw.call('GET', '/api/state'); ok(r.s === 200 && (r.j.DB.trucks || []).some(t => t.num === '4381') && (r.j.DB.issues || []).some(i => i.id === 'i1'), 'it reads the fleet like a member does');
  const SEC = ['today', 'trucks', 'trailers', 'hookdrop', 'drivers', 'maintenance', 'pti', 'pm', 'vlib', 'inspections', 'documents', 'violations', 'invoices', 'vendors', 'parking'];
  ok(r.j.user.role === 'viewer' && SEC.every(k => r.j.user.ro.includes(k)), 'it is told every section is read-only (the pages follow it)');
  ok((r.j.DB.inv || []).length === 1, 'invoices are visible until the owner switches the section off');
  r = await owner.call('POST', '/api/access', { user: V.id, deny: ['invoices', 'parking'], read: [] }); ok(r.s === 200, 'the owner chooses the sections for it');
  r = await vw.call('GET', '/api/state'); ok(r.j.DB.inv.length === 0 && r.j.user.deny.join() === 'invoices,parking' && SEC.every(k => r.j.user.ro.includes(k)), 'a switched-off section is empty for it; the rest stays read-only');
  r = await vw.call('GET', '/api/me'); ok(r.s === 200 && r.j.user.role === 'viewer', '/api/me says who it is');

  /* ---- it can change nothing: every route that writes, one by one ---- */
  const routes = []; (function walk(stack, prefix) { for (const l of stack) { if (l.route) { for (const m of Object.keys(l.route.methods)) if (l.route.methods[m] && m !== '_all') routes.push([m.toUpperCase(), prefix + (typeof l.route.path === 'string' ? l.route.path : String(l.route.path))]); } else if (l.name === 'router' && l.handle && l.handle.stack) walk(l.handle.stack, prefix); } })(app._router.stack, '');
  const writes = routes.filter(([m]) => m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS'), uniq = [...new Set(writes.map(x => x.join(' ')))].map(s => s.split(' '));
  ok(uniq.length > 80, 'the route list was read: ' + uniq.length + ' routes that write');
  const ALLOWED = ['POST /api/logout', 'POST /api/password', 'POST /api/usage', 'POST /api/client-error', 'POST /api/2fa/start', 'POST /api/2fa/enable', 'POST /api/2fa/disable', 'POST /api/2fa/policy', 'POST /api/2fa/codes', 'POST /api/me/sessions/close-others', 'DELETE /api/me/sessions/:id', 'PATCH /api/me', 'PUT /api/me/views', 'POST /api/tg/code', 'POST /api/tg/unlink', 'POST /api/tg/digest', 'POST /api/sam/videos', 'POST /api/sam/videos/:id/telegram'];
  const PUBLIC = [];   // routes that answer without a sign-in: they never reach auth(), so they are not “writes of a signed-in person”
  const concrete = p => p.replace(/:[A-Za-z]+/g, 'x1x').replace(/\([^)]*\)/g, '');
  const bad = [], refused = [], notRefused = [], STAGE = [];
  for (const [m, p] of uniq) {
    const url = concrete(p), a = await anon.call(m, url, {}), key = m + ' ' + p;
    if (!(a.s === 401 && a.j && a.j.error === 'auth')) { PUBLIC.push(key + ' → ' + a.s); continue; }   // answers an anonymous caller: public (login, webhook, invite…)
    const v = await vw.call(m, url, {});
    if (v.s === 401 && v.j && v.j.error === 'auth' && key.startsWith('POST /api/login/')) { STAGE.push(key); continue; }   // the steps of the 2-step sign-in: they need the “password done” stage, a signed-in person cannot use them
    const readonly = v.s === 403 && v.j && v.j.error === 'readonly';
    if (ALLOWED.includes(key)) { if (readonly) bad.push('should be allowed: ' + key); else notRefused.push(key); }
    else if (!readonly) bad.push('NOT refused: ' + key + ' → ' + v.s + ' ' + JSON.stringify(v.j || v.b).slice(0, 80)); else refused.push(key);
  }
  ok(bad.length === 0, 'every write route refuses it with “readonly” (the few allowed ones stay open): ' + bad.join(' | '));
  ok(refused.length > 60 && notRefused.length >= 10, 'and the checks reached: ' + refused.length + ' refused, ' + notRefused.length + ' allowed');
  ok(STAGE.length >= 3, 'the 2-step sign-in steps are stage-gated, not blocked by the role: ' + STAGE.join(', '));
  console.log('   public routes (no sign-in):', PUBLIC.join('; ').slice(0, 900));
  ok(PUBLIC.every(x => /\/api\/login|\/api\/logout|\/api\/invite\/|\/tg\/hook|\/api\/login\/recover|\/api\/client-error|\/api\/usage|\/verify|\/api\/ws\/pending|\/api\/billing|\/api\/signup|\/api\/register/.test(x)), 'only the login / invite / webhook style routes answer without a sign-in');

  /* ---- a Management person who uses 2-step sign-in can still sign in ---- */
  { const v2 = H.client(); await owner.call('POST', '/api/users', { name: 'vw2', username: 'vw2', email: 'vw2@example.com', role: 'viewer', password: 'Purple-Anchor-42' });
    await H.q("UPDATE users SET totp_on=TRUE, totp_secret=$1 WHERE username='vw2'", [require('../lib/crypto').seal('JBSWY3DPEHPK3PXP')]);
    const l = await v2.login('vw2@example.com', 'Purple-Anchor-42'); ok(l.s === 200 && l.j && l.j.next === 'totp', 'the password step asks for the 2-step code');
    const t = await v2.call('POST', '/api/login/totp', { code: '000000' }); ok(!(t.s === 403 && t.j && t.j.error === 'readonly'), 'the code step is not blocked by the role (the wrong code is refused as usual): ' + t.s + ' ' + JSON.stringify(t.j));
    const g = await v2.call('GET', '/api/state'); ok(g.s === 401, 'and without the code there is no access'); }

  /* ---- sync is the door for all records and settings ---- */
  r = await vw.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i1', d: { title: 'hacked', pr: 'p1', status: 'closed' } }] }); ok(r.s === 403 && r.j.error === 'readonly', 'it cannot save a record');
  r = await vw.call('POST', '/api/sync', { kv: { prio: [{ id: 'p1', n: 'X' }] } }); ok(r.s === 403, 'nor a setting');
  r = await vw.call('POST', '/api/sync', {}); ok(r.s === 403, 'not even an empty save');
  r = await owner.call('GET', '/api/state'); ok(r.j.DB.issues.find(i => i.id === 'i1').title === '4381 brakes' && r.j.DB.issues.find(i => i.id === 'i1').status === 'open', 'the record is as it was');
  r = await vw.call('DELETE', '/api/mapshop/x1x'); ok(r.s === 403, 'a delete is refused');
  r = await vw.call('POST', '/api/files', Buffer.from('xx'), { ct: 'image/png' }); ok(r.s === 403, 'an upload is refused');
  r = await vw.call('POST', '/api/issues/send', { scope: 'all', to: 'work' }); ok(r.s === 403, 'sending the issue list to Telegram is refused');

  /* ---- what stays open: its own account and the video request ---- */
  r = await vw.call('PATCH', '/api/me', { prefs: { lang: 'ru' } }); ok(r.s === 200, 'it can set its own language');
  r = await vw.call('PUT', '/api/me/views', { views: [] }); ok(r.s === 200, 'it can keep its own saved views');
  r = await vw.call('POST', '/api/password', { current: 'wrong-wrong-1', next: 'Another-Pass-77x' }); ok(r.s !== 403, 'it can reach the change-password route (the old password is checked there): ' + r.s);
  r = await vw.call('POST', '/api/sam/videos', { kind: 'vehicle', sid: 'none', acc: 'none' }); ok(r.s !== 403 || (r.j && r.j.error !== 'readonly' && r.j.error !== 'section'), 'it can ask for a video (the request itself fails here: no Samsara): ' + r.s + ' ' + JSON.stringify(r.j));
  r = await vw.call('GET', '/api/sam/videos'); ok(r.s === 200 || r.s === 503 || r.s === 400, 'and read the library: ' + r.s);
  r = await owner.call('POST', '/api/access', { user: V.id, deny: ['vlib'], read: [] });
  r = await vw.call('POST', '/api/sam/videos', { kind: 'vehicle', sid: 'none', acc: 'none' }); ok(r.s === 403 && r.j.error === 'section', 'but not when the owner switched the Video Library off for it');
  r = await owner.call('POST', '/api/access', { user: V.id, deny: [], read: [] });

  /* ---- the assistant reads, never writes ---- */
  { const TG = require('../lib/telegram'), ai = await TG.aiFor('main'), me = (await H.q("SELECT * FROM users WHERE id=$1", [V.id])).rows[0], mem = (await H.q("SELECT * FROM users WHERE id=$1", [M.id])).rows[0];
    await H.q("INSERT INTO kv(ws,key,value) VALUES('main','aiCfg',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ on: true, open: true, level: 'edit', users: { [V.id]: 'edit', [M.id]: 'edit' } })]);
    ok((await ai.accessOf(mem)) === 'edit' && (await ai.accessOf(me)) === 'read', 'the AI assistant: a member may edit, a Management person only reads even when set to “edit”'); }

  /* ---- a database made before the role existed is upgraded ---- */
  await H.q("ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_v2"); await H.q("ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check"); await H.q("ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','member','driver')) NOT VALID");
  await H.q("ALTER TABLE invites DROP CONSTRAINT IF EXISTS invites_role_v2"); await H.q("ALTER TABLE invites DROP CONSTRAINT IF EXISTS invites_role_check"); await H.q("ALTER TABLE invites ADD CONSTRAINT invites_role_check CHECK (role IN ('admin','member')) NOT VALID");
  let old = null; try { await H.q("INSERT INTO users(id,email,username,name,role,pass_hash) VALUES('zz1','zz1@example.com','zz1','Z','viewer','x')"); } catch (e) { old = e.code; } ok(old === '23514', 'the old role check refuses it (as an old database would)');
  await db.migrate(); await db.migrate();
  { let e2 = null; try { await H.q("INSERT INTO users(id,email,username,name,role,pass_hash) VALUES('zz1','zz1@example.com','zz1','Z','viewer','x')"); } catch (e) { e2 = e.code; } ok(e2 === null, 'after the start-up migration (run twice) the role is accepted');
    let e3 = null; try { await H.q("INSERT INTO users(id,email,username,name,role,pass_hash) VALUES('zz2','zz2@example.com','zz2','Z','boss','x')"); } catch (e) { e3 = e.code; } ok(e3 === '23514', 'and a made-up role is still refused');
    const cs = (await H.q("SELECT conname FROM pg_constraint WHERE conrelid='users'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%role%'")).rows; ok(cs.length === 1, 'exactly one role check is left on users: ' + cs.map(x => x.conname)); }
  await H.finish();
})().catch(e => { console.error(e); process.exit(1); });
