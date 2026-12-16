'use strict';
// Sign-in safety nets (one-time recovery codes, "I lost my phone" recovery, the list of signed-in devices),
// plus two small reports from the web page: which pages / buttons are used, and which errors it ran into.
const crypto = require('crypto');
const FLOW = require('./tgflow');

const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no 0 O 1 I
const norm = s => String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, '');
const pepper = () => process.env.APP_SECRET || 'topgfleet';
const hashOf = (uid, code) => crypto.createHmac('sha256', pepper()).update('rc:' + uid + ':' + norm(code)).digest('hex');   // a server-side secret is mixed in: a stolen database alone cannot be searched for codes
const newCode = () => { let s = ''; for (const x of crypto.randomBytes(10)) s += ALPHA[x % 32]; return s.slice(0, 5) + '-' + s.slice(5); };
const same = (a, b) => { const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };
const deviceOf = ua => { ua = String(ua || ''); return (/iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Device') + (/Edg\//.test(ua) ? ' · Edge' : /Chrome\//.test(ua) ? ' · Chrome' : /Firefox\//.test(ua) ? ' · Firefox' : /Safari\//.test(ua) ? ' · Safari' : ''); };

function make(D) {
  const { q, TG, audit, auth, wrap, limit, C } = D;
  const make10 = async uid => { const codes = Array.from({ length: 10 }, newCode); await q('DELETE FROM recovery_codes WHERE user_id=$1', [uid]); for (const c of codes) await q('INSERT INTO recovery_codes(user_id,code_hash) VALUES($1,$2)', [uid, hashOf(uid, c)]); return codes; };
  const left = async uid => +(await q('SELECT count(*) FROM recovery_codes WHERE user_id=$1 AND used_at IS NULL', [uid])).rows[0].count;
  const use = async (uid, code) => norm(code).length === 10 && (await q('UPDATE recovery_codes SET used_at=now() WHERE user_id=$1 AND code_hash=$2 AND used_at IS NULL', [uid, hashOf(uid, code)])).rowCount === 1;
  const looksLikeCode = (raw, u) => !D.viaOwner(u) && !!u.totp_on && norm(raw).length === 10 && !/^\d{6}$/.test(String(raw).replace(/\s/g, ''));
  const fail = u => q('UPDATE users SET failed=failed+1, locked_until=CASE WHEN failed+1>=$2::int THEN now()+make_interval(mins => $3::int) ELSE locked_until END WHERE id=$1', [u.id, D.LOCK_AFTER, D.LOCK_MIN]);

  const TGCODES = new Map();   // user id -> { h, exp, tries }
  const isLocked = u => u.locked_until && new Date(u.locked_until) > new Date();

  /* A sign-in from a browser this account has not used before is told to the person on their own Telegram (their linked private chats).
     A browser is told apart by a random id in a cookie (tf_dev, a year); the database keeps only its hash. The first browser ever seen for an account
     (and, right after this was added, the first sign-in of every account) is recorded without a message. The message is sent in the background. */
  const DEV_RE = /(?:^|;\s*)tf_dev=([A-Za-z0-9_-]{20,60})/;
  async function newDevice(u, req, res) {
    try {
      const m = DEV_RE.exec(req.headers.cookie || ''), id = (m && m[1]) || crypto.randomBytes(24).toString('base64url');
      res.append('Set-Cookie', `tf_dev=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${400 * 86400}${process.env.NODE_ENV === 'production' || req.secure ? '; Secure' : ''}`);
      const hash = crypto.createHash('sha256').update(id).digest('hex').slice(0, 32), dev = deviceOf(req.headers['user-agent']), ip = String(req.ip || '').slice(0, 64);
      const known = +(await q('SELECT count(*)::int n FROM login_devices WHERE user_id=$1', [u.id])).rows[0].n;
      const ins = await q('INSERT INTO login_devices(user_id,dev_hash,dev,ip) VALUES($1,$2,$3,$4) ON CONFLICT (user_id,dev_hash) DO NOTHING RETURNING dev_hash', [u.id, hash, dev, ip]);
      if (!ins.rowCount) { await q('UPDATE login_devices SET last_at=now(), ip=$3, dev=$4 WHERE user_id=$1 AND dev_hash=$2', [u.id, hash, ip, dev]); return false; }
      await q('DELETE FROM login_devices WHERE user_id=$1 AND dev_hash NOT IN (SELECT dev_hash FROM login_devices WHERE user_id=$1 ORDER BY last_at DESC LIMIT 30)', [u.id]);
      if (!known) return false;
      tellDevice(u, dev, ip, req.ip).catch(e => console.error('new device message', e.message));
      return true;
    } catch (e) { console.error('new device', e.message); return false; }
  }
  async function tellDevice(u, dev, ip, rawIp) {
    const ws = u.ws || 'main', X = await TG.botFor(ws); if (!TG.enabled(X)) return 0;
    const chats = (await q('SELECT chat_id FROM tg_chats WHERE user_id=$1', [u.id])).rows; if (!chats.length) return 0;
    const kv = (await q("SELECT value FROM kv WHERE ws=$1 AND key='tg'", [ws])).rows[0], cfg = (kv && kv.value) || {}, lang = FLOW.norm(cfg.lang), n = TG.nowIn(cfg.tz);
    const esc = x => String(x || '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const html = FLOW.T(lang, 'ndHead') + '\n' + FLOW.T(lang, 'ndBody', esc(dev), esc(ip), n.date + ' ' + n.hm); let sent = 0;
    for (const c of chats) { const r = await TG.sendTo(X, c.chat_id, html); if (r && r.ok) sent++; }
    audit(u.id, 'login.newdevice', u.email, { sent }, rawIp); return sent;
  }

  async function finish(req, res, u, via) {   // the person proved who they are another way: the 2-step sign-in is reset, every other sign-in ends, this one is opened
    await q('UPDATE users SET totp_on=FALSE, totp_secret=NULL, failed=0, locked_until=NULL WHERE id=$1', [u.id]);
    await q('DELETE FROM recovery_codes WHERE user_id=$1', [u.id]);
    await q('DELETE FROM sessions WHERE user_id=$1', [u.id]);
    await D.newSession(req, res, u.id, 'full'); TGCODES.delete(u.id); await newDevice(u, req, res);
    audit(u.id, 'login.recovered', u.email, { via }, req.ip); D.notifyOwner(u, 'signed in — 2-step sign-in was reset (' + via + ')', req);
    const f = (await q('SELECT * FROM users WHERE id=$1', [u.id])).rows[0]; res.json({ user: D.publicUser(f), reset2fa: true });
  }

  function mount(app) {
    /* ----- recovery codes ----- */
    app.get('/api/2fa/codes', auth(), wrap(async (req, res) => res.json({ on: !!req.u.totp_on, left: req.u.totp_on ? await left(req.u.id) : 0 })));
    app.post('/api/2fa/codes', limit('rcmake', 8, 10 * 60e3), auth(), wrap(async (req, res) => {   // new set of 10 (the old ones stop working): needs the password
      if (!req.u.totp_on) return res.status(409).json({ error: 'no2fa' });
      if (!(await C.verifyPassword(String((req.body || {}).password || ''), req.u.pass_hash))) return res.status(401).json({ error: 'creds' });
      const codes = await make10(req.u.id); audit(req.u.id, '2fa.codes', req.u.email, null, req.ip); res.json({ codes });
    }));

    /* ----- "I lost my phone": at the second step of sign-in (the password was already right) ----- */
    app.post('/api/login/recover/tg', limit('recov', 6, 10 * 60e3), auth('pw'), wrap(async (req, res) => {
      const u = req.u; if (!u.totp_on || D.viaOwner(u)) return res.status(400).json({ error: 'bad' });
      if (isLocked(u)) return res.status(429).json({ error: 'locked' });
      const X = await TG.botFor(u.ws || 'main'); if (!TG.enabled(X)) return res.status(409).json({ error: 'no_tg' });
      const chats = (await q('SELECT chat_id FROM tg_chats WHERE user_id=$1', [u.id])).rows; if (!chats.length) return res.status(409).json({ error: 'no_tg' });
      const code = String(crypto.randomInt(0, 1e8)).padStart(8, '0'); TGCODES.set(u.id, { h: hashOf(u.id, code), exp: Date.now() + 10 * 60e3, tries: 0 });
      let sent = 0; for (const c of chats) { const r = await TG.sendTo(X, c.chat_id, `🔐 <b>Sign-in recovery code</b>\n<code>${code}</code>\nIt works for 10 minutes. If you did not ask for it, ignore this message and change your password.`); if (r && r.ok) sent++; }
      audit(u.id, 'login.recover_ask', u.email, { via: 'telegram', sent }, req.ip); res.json({ ok: sent > 0, sent });
    }));
    app.post('/api/login/recover/verify', limit('recov', 12, 10 * 60e3), auth('pw'), wrap(async (req, res) => {
      const u = req.u, v = TGCODES.get(u.id), code = String((req.body || {}).code || '').replace(/\D/g, '');
      if (isLocked(u)) return res.status(429).json({ error: 'locked' });
      if (!v || v.exp < Date.now()) return res.status(410).json({ error: 'expired' });
      if (code.length !== 8 || !same(v.h, hashOf(u.id, code))) { v.tries++; if (v.tries >= 5) TGCODES.delete(u.id); await fail(u); audit(u.id, 'login.recover_fail', u.email, null, req.ip); return res.status(401).json({ error: 'code' }); }
      await finish(req, res, u, 'telegram');
    }));
    app.post('/api/login/recover/key', limit('recovkey', 5, 60 * 60e3), auth('pw'), wrap(async (req, res) => {   // the owner's own emergency key (a long secret kept in the server's settings, OWNER_RECOVERY_KEY)
      const u = req.u, K = String(process.env.OWNER_RECOVERY_KEY || '');
      if (K.length < 20) return res.status(404).json({ error: 'off' });
      if (!u.is_owner || !u.totp_on) return res.status(403).json({ error: 'role' });
      if (isLocked(u)) return res.status(429).json({ error: 'locked' });
      if (!same(String((req.body || {}).key || ''), K)) { await fail(u); audit(u.id, 'login.recover_fail', u.email, { via: 'key' }, req.ip); return res.status(401).json({ error: 'key' }); }
      await finish(req, res, u, 'recovery key');
    }));
    app.get('/api/login/recover/options', auth('pw'), wrap(async (req, res) => {
      const u = req.u, chats = (await q('SELECT 1 FROM tg_chats WHERE user_id=$1 LIMIT 1', [u.id])).rows.length;
      res.json({ codes: !D.viaOwner(u) && !!u.totp_on, tg: !!chats && TG.enabled(await TG.botFor(u.ws || 'main')), key: !!u.is_owner && String(process.env.OWNER_RECOVERY_KEY || '').length >= 20 });
    }));

    /* ----- the devices that are signed in ----- */
    app.get('/api/me/sessions', auth(), wrap(async (req, res) => {
      const rows = (await q("SELECT token_hash, created_at, ip, ua FROM sessions WHERE user_id=$1 AND stage='full' AND expires_at>now() ORDER BY created_at DESC LIMIT 50", [req.u.id])).rows;
      res.json({ items: rows.map(r => ({ id: r.token_hash.slice(0, 16), at: r.created_at, ip: r.ip || '', dev: deviceOf(r.ua), me: r.token_hash === req.sh })) });
    }));
    app.post('/api/me/sessions/close-others', limit('sesclose', 20, 10 * 60e3), auth(), wrap(async (req, res) => {
      const r = await q('DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2', [req.u.id, req.sh]); audit(req.u.id, 'sessions.close_others', req.u.email, { n: r.rowCount }, req.ip); res.json({ ok: true, closed: r.rowCount });
    }));
    app.delete('/api/me/sessions/:id', limit('sesclose', 20, 10 * 60e3), auth(), wrap(async (req, res) => {
      if (!/^[0-9a-f]{16}$/.test(req.params.id)) return res.status(400).json({ error: 'bad' });
      const r = await q('DELETE FROM sessions WHERE user_id=$1 AND LEFT(token_hash,16)=$2 AND token_hash<>$3', [req.u.id, req.params.id, req.sh]); res.json({ ok: true, closed: r.rowCount });
    }));

    /* ----- which pages / buttons are used (counts only: no name, no content) ----- */
    app.post('/api/usage', limit('usage', 60, 60e3), auth(), wrap(async (req, res) => {
      const c = (req.body && typeof req.body.c === 'object' && !Array.isArray(req.body.c)) ? req.body.c : null; if (!c) return res.status(400).json({ error: 'bad' });
      const ks = [], ns = []; for (const [k, v] of Object.entries(c).slice(0, 80)) { const n = Math.round(+v); if (/^(page|btn|feat):[A-Za-z0-9_.:-]{1,64}$/.test(k) && n >= 1 && n <= 500) { ks.push(k); ns.push(n); } }
      if (ks.length) await q("INSERT INTO usage_stats(ws,day,key,n) SELECT $1, (now() AT TIME ZONE 'UTC')::date, k, n FROM unnest($2::text[], $3::int[]) AS t(k,n) ON CONFLICT (ws,day,key) DO UPDATE SET n = usage_stats.n + EXCLUDED.n", [req.ws, ks, ns]);
      res.json({ ok: true, n: ks.length });
    }));
    app.get('/api/usage', auth(), wrap(async (req, res) => {
      if (!(req.u.is_owner || req.u.role === 'admin')) return res.status(403).json({ error: 'role' });
      const days = Math.max(1, Math.min(365, +req.query.days || 30));
      const rows = (await q("SELECT key, sum(n)::int n, count(DISTINCT day)::int days FROM usage_stats WHERE ws=$1 AND day >= (now() AT TIME ZONE 'UTC')::date - $2::int GROUP BY key ORDER BY n DESC LIMIT 400", [req.ws, days])).rows;
      res.json({ days, items: rows.map(r => ({ k: r.key, n: r.n, d: r.days })) });
    }));

    /* ----- errors the page reports ----- */
    app.post('/api/client-error', limit('cerr', 20, 60e3), auth(), wrap(async (req, res) => {
      const b = req.body || {}, msg = String(b.msg || '').replace(/\s+/g, ' ').trim().slice(0, 300), src = String(b.src || '').slice(0, 200), page = String(b.page || '').slice(0, 60);
      if (!msg) return res.status(400).json({ error: 'bad' });
      const r = await q("UPDATE client_errors SET n=n+1, at=now() WHERE id=(SELECT id FROM client_errors WHERE ws=$1 AND msg=$2 AND COALESCE(src,'')=$3 AND at > now() - interval '10 minutes' ORDER BY id DESC LIMIT 1) RETURNING id", [req.ws, msg, src]);
      if (!r.rowCount) await q('INSERT INTO client_errors(ws,user_id,msg,src,page,ua) VALUES($1,$2,$3,$4,$5,$6)', [req.ws, req.u.id, msg, src, page, deviceOf(req.headers['user-agent'])]);
      res.json({ ok: true });
    }));
    app.get('/api/client-errors', auth(), wrap(async (req, res) => {
      if (!(req.u.is_owner || req.u.role === 'admin')) return res.status(403).json({ error: 'role' });
      const items = (await q('SELECT e.at, e.msg, e.src, e.page, e.ua, e.n, u.name FROM client_errors e LEFT JOIN users u ON u.id=e.user_id WHERE e.ws=$1 ORDER BY e.at DESC LIMIT 60', [req.ws])).rows;
      const h24 = +(await q("SELECT coalesce(sum(n),0)::int n FROM client_errors WHERE ws=$1 AND at > now() - interval '24 hours'", [req.ws])).rows[0].n;
      res.json({ last24: h24, items: items.map(r => ({ at: r.at, msg: r.msg, src: r.src, page: r.page, dev: r.ua, n: r.n, by: r.name || '' })) });
    }));
  }
  return { mount, make10, left, use, looksLikeCode, norm, deviceOf, newDevice };
}
module.exports = { make, norm, deviceOf };
