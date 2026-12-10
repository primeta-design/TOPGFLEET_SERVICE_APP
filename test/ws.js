'use strict';
// Multi-tenant workspaces: data isolation, the super-owner's silent entry, and settings approval.
const path = require('path'), fs = require('fs'), os = require('os'), http = require('http');
const EP = require('embedded-postgres').default;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfpgw-')); try { fs.chmodSync(dir, 0o777); if (process.getuid() === 0) require('child_process').execSync('chown -R postgres ' + dir); } catch {}
(async () => {
  const pg = new EP({ databaseDir: dir, user: 'tf', password: 'tf', port: 54341, persistent: false });
  await pg.initialise(); await pg.start(); await pg.createDatabase('tf');
  Object.assign(process.env, { DATABASE_URL: 'postgres://tf:tf@localhost:54341/tf', APP_SECRET: 'z'.repeat(40), RATE_LOGIN_MAX: '1000', ADMIN_EMAIL: 'super@example.com', ADMIN_PASSWORD: 'Correct-Horse-9!', DATA_DIR: path.join(os.tmpdir(), 'tfwsd-' + process.pid) });
  const { app, bootstrap } = require('../server.js'); await bootstrap();
  const srv = app.listen(0), port = srv.address().port; const errs = []; let n = 0;
  const jars = {}; let who = 'super';
  const call = (method, url, body) => new Promise(r => { const data = body === undefined ? null : JSON.stringify(body);
    const rq = http.request({ port, method, path: url, headers: { Host: 'localhost:' + port, 'X-Requested-With': 'tf', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(jars[who] ? { Cookie: 'tf_sid=' + jars[who] } : {}) } }, res => { const ch = []; res.on('data', c => ch.push(c)); res.on('end', () => { const sc = res.headers['set-cookie']; if (sc) { const m = /tf_sid=([^;]*)/.exec(sc.join(';')); if (m) jars[who] = m[1]; } let j = null; try { j = JSON.parse(Buffer.concat(ch).toString()); } catch {} r({ s: res.statusCode, j }); }); });
    if (data) rq.write(data); rq.end(); });
  const ok = (c, m) => { n++; if (!c) { errs.push(m); console.log('  FAIL', m); } };
  const login = async (as, email, pw) => { who = as; jars[as] = ''; const r = await call('POST', '/api/login', { email, password: pw }); return r; };

  // super-owner signs in
  let r = await login('super', 'super@example.com', 'Correct-Horse-9!'); ok(r.s === 200 && r.j.user.owner, 'super-owner login');
  r = await call('GET', '/api/state'); ok(r.s === 200 && r.j.ws && r.j.ws.super && r.j.ws.here === 'main', 'super sees the workspaces context, starts in main');
  // super adds a truck in main
  await call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: 'mainT', d: { id: 'mainT', num: 'M-100', company: '' } }], kv: { comps: [{ id: 'c1', n: 'Main Co' }] } });

  // create a workspace with its own owner
  r = await call('POST', '/api/ws', { name: 'Acme Fleet', ownerName: 'Ann', email: 'ann@acme.com', username: 'annacme', password: 'Purple-Anchor-42' });
  ok(r.s === 200 && r.j.ws, 'super creates a workspace + owner (' + JSON.stringify(r.j) + ')'); const WB = r.j.ws;
  r = await call('POST', '/api/ws', { name: 'Acme Fleet', ownerName: 'Bo', email: 'ann@acme.com', username: 'annacme', password: 'Purple-Anchor-42' });
  ok(r.s === 409, 'a duplicate owner email / username is refused');

  // the workspace owner signs in and sees an EMPTY fleet (no main trucks)
  r = await login('ann', 'ann@acme.com', 'Purple-Anchor-42'); ok(r.s === 200 && r.j.user.owner, 'workspace owner login');
  r = await call('GET', '/api/state'); ok(r.s === 200 && !r.j.ws && (r.j.DB.trucks || []).length === 0, 'workspace owner: no super context, fleet is empty (main truck not visible)');
  // the workspace owner adds a truck with the SAME id as main's — must not touch main's
  r = await call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: 'mainT', d: { id: 'mainT', num: 'B-1', company: '' } }, { c: 'trucks', id: 'bTruck', d: { id: 'bTruck', num: 'B-2', company: '' } }] });
  ok(r.s === 200, 'workspace owner saves trucks');
  r = await call('GET', '/api/state'); ok(r.j.DB.trucks.length === 2 && r.j.DB.trucks.find(t => t.id === 'mainT').num === 'B-1', 'workspace sees only its own two trucks');
  who = 'super'; r = await call('GET', '/api/state'); ok(r.j.DB.trucks.length === 1 && r.j.DB.trucks[0].num === 'M-100', 'main still sees only its own truck (same id was not overwritten)');

  // per-workspace integrations: PTI works in a workspace now (its own bot), but the super-owner API stays closed
  who = 'ann'; r = await call('GET', '/api/pti'); ok(r.s === 200, 'PTI (per-workspace bot) works in a workspace'); r = await call('GET', '/api/ws'); ok(r.s === 403, 'a workspace owner cannot use the super-owner API');
  // per-workspace Telegram bot: a copy may set its own token; main uses the env token
  r = await call('GET', '/api/tg/info'); ok(r.s === 200 && r.j.canToken === true, 'a workspace can set its own Telegram bot token');
  r = await call('POST', '/api/tg/bot', { token: 'not-a-valid-token' }); ok(r.s === 400, 'a malformed bot token is refused');
  who = 'super'; r = await call('GET', '/api/tg/info'); ok(r.s === 200 && !r.j.canToken, 'the main fleet uses the deployment bot token, not a per-workspace one');
  who = 'ann';

  // Samsara is per-workspace: open in a workspace (not blocked), starts empty, isolated from main
  r = await call('GET', '/api/telem'); ok(r.s === 200 && Array.isArray(r.j.accounts) && r.j.accounts.length === 0, 'Samsara is open in a workspace and starts empty');
  r = await call('GET', '/api/sam/videos'); ok(r.s === 200 && Array.isArray(r.j.jobs) && r.j.jobs.length === 0, 'Video Library works in a workspace and starts empty');
  // white-label: the workspace owner sets its own name, isolated from main
  r = await call('POST', '/api/brand', { name: 'Acme Fleet' }); ok(r.s === 200 && r.j.brand.name === 'Acme Fleet', 'workspace owner sets its own brand name');
  r = await call('GET', '/api/state'); ok(r.j.brand && r.j.brand.name === 'Acme Fleet' && r.j.samsara === 0, 'state carries the workspace brand and a Samsara count');
  who = 'super'; r = await call('GET', '/api/state'); ok(!(r.j.brand && r.j.brand.name === 'Acme Fleet'), 'the main fleet does not get the workspace brand');
  who = 'ann';

  // settings change in the locked workspace waits for approval
  r = await call('POST', '/api/sync', { kv: { comps: [{ id: 'cb', n: 'Acme Co' }] } });
  ok(r.s === 200 && Array.isArray(r.j.pendingSettings) && r.j.pendingSettings.includes('comps'), 'a settings change is held for approval');
  r = await call('GET', '/api/state'); ok(!(r.j.S.comps || []).length, 'the change is NOT applied yet');
  who = 'super'; r = await call('GET', '/api/ws/pending'); ok(r.s === 200 && r.j.rows.some(x => x.ws === WB && x.key === 'comps'), 'super sees the pending settings change');
  r = await call('POST', '/api/ws/pending/approve', { ws: WB, key: 'comps' }); ok(r.s === 200, 'super approves it');
  who = 'ann'; r = await call('GET', '/api/state'); ok((r.j.S.comps || []).some(c => c.id === 'cb'), 'after approval the change is applied in the workspace');
  r = await call('GET', '/api/ws/pending'); // ann cannot; ensure 403 earlier already covered

  // super enters the workspace silently
  who = 'super'; r = await call('POST', '/api/ws/enter', { ws: WB }); ok(r.s === 200, 'super enters the workspace');
  r = await call('GET', '/api/state'); ok(r.j.DB.trucks.length === 2 && r.j.ws.here === WB, 'inside: super sees the workspace data');
  ok(!r.j.team.some(m => m.u === 'super') && r.j.team.some(m => m.u === 'annacme'), 'super is invisible in the team list; the workspace owner is there');
  // super acts inside, invisibly: a settings change by super applies at once (no approval) and leaves no audit for the workspace
  r = await call('POST', '/api/sync', { kv: { prio: [{ id: 'p1', n: 'Hot' }] } }); ok(r.s === 200 && !r.j.pendingSettings, "super's own change inside applies at once");
  who = 'ann'; r = await call('GET', '/api/audit'); ok(r.s === 200 && !r.j.rows.some(x => x.action === 'ws.enter') && !r.j.rows.some(x => (x.who || '') === 'super@example.com'), 'the workspace audit shows nothing from the super-owner');
  who = 'super'; r = await call('POST', '/api/ws/leave'); ok(r.s === 200, 'super leaves'); r = await call('GET', '/api/state'); ok(r.j.ws.here === 'main' && r.j.DB.trucks.length === 1, 'super is back in main');

  // disabling a workspace blocks its users
  r = await call('PATCH', '/api/ws/' + WB, { disabled: true }); ok(r.s === 200, 'super disables the workspace');
  r = await login('ann', 'ann@acme.com', 'Purple-Anchor-42'); ok(r.s === 401, "a disabled workspace's owner cannot sign in");
  who = 'super'; await call('PATCH', '/api/ws/' + WB, { disabled: false });

  // deleting a workspace needs the name typed back, and wipes its data
  r = await call('DELETE', '/api/ws/' + WB, { confirm: 'wrong' }); ok(r.s === 400, 'delete refused without the exact name');
  r = await call('DELETE', '/api/ws/main', { confirm: 'Main' }); ok(r.s === 400, 'the main workspace cannot be deleted');
  r = await call('DELETE', '/api/ws/' + WB, { confirm: 'Acme Fleet' }); ok(r.s === 200, 'super deletes the workspace');
  r = await login('ann', 'ann@acme.com', 'Purple-Anchor-42'); ok(r.s === 401, 'its owner is gone');

  console.log(errs.length ? `\n${errs.length} FAILED of ${n}` : `\nALL ${n} WORKSPACE CHECKS PASSED`);
  srv.close(); await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(errs.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
