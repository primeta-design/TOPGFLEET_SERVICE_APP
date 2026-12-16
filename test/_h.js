'use strict';
// Shared helper for the newer tests: a throw-away Postgres, the real server in this process, an HTTP caller with its own cookie jar, a tiny checker.
// Usage:  const H = await require('./_h').boot(54340, { ANTHROPIC_API_KEY: 'sk-test' });  const c = H.client(); await c.login(); ... H.finish();
const path = require('path'), fs = require('fs'), os = require('os'), http = require('http');
exports.boot = async function boot(port, env = {}) {
  const EP = require('embedded-postgres').default;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfh-')); try { fs.chmodSync(dir, 0o777); if (process.getuid() === 0) require('child_process').execSync('chown -R postgres ' + dir); } catch {}
  const pg = new EP({ databaseDir: dir, user: 'tf', password: 'tf', port, persistent: false });
  await pg.initialise(); await pg.start(); await pg.createDatabase('tf');
  Object.assign(process.env, { DATABASE_URL: `postgres://tf:tf@localhost:${port}/tf`, APP_SECRET: 'z'.repeat(40), RATE_LOGIN_MAX: '1000', ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'Correct-Horse-9!', DATA_DIR: path.join(os.tmpdir(), 'tfh-files-' + process.pid + '-' + port) }, env);
  const { app, bootstrap } = require('../server.js'); await bootstrap();
  const srv = app.listen(0), p = srv.address().port, errs = []; let n = 0;
  const ok = (c, m) => { n++; if (!c) { errs.push(m); console.log('  FAIL', m); } };
  const client = () => {
    let jar = '';
    const call = (method, url, body, o = {}) => new Promise(r => {
      const raw = Buffer.isBuffer(body), data = body === undefined ? null : raw ? body : JSON.stringify(body);
      const h = { Host: 'localhost:' + p, 'X-Requested-With': 'tf', ...(data ? { 'Content-Type': o.ct || 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(o.headers || {}) };
      if (jar) h.Cookie = 'tf_sid=' + jar;
      const rq = http.request({ port: p, method, path: url, headers: h }, res => {
        const chunks = []; res.on('data', d => chunks.push(d)); res.on('end', () => {
          const sc = res.headers['set-cookie']; if (sc) { const m = /tf_sid=([^;]*)/.exec(sc[0]); if (m) jar = m[1]; }
          const b = Buffer.concat(chunks), t = b.toString('utf8'); let j; try { j = JSON.parse(t); } catch {} r({ s: res.statusCode, j, h: res.headers, b: t, buf: b });
        });
      }); if (data) rq.write(data); rq.end();
    });
    const login = (email = 'boss@example.com', password = 'Correct-Horse-9!') => call('POST', '/api/login', { email, password });
    return { call, login, get jar() { return jar; } };
  };
  const finish = async () => {
    console.log(errs.length ? `\n${errs.length} FAILED of ${n}` : `\nALL ${n} CHECKS PASSED`);
    srv.close(); try { await pg.stop(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); process.exit(errs.length ? 1 : 0);
  };
  const sleep = ms => new Promise(z => setTimeout(z, ms));
  return { ok, client, finish, sleep, port: p, q: require('../lib/db').q, server: require('../server.js'), env: process.env };
};
