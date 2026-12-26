'use strict';
const express = require('express');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const crypto = require('crypto');
const { pool, q, migrate } = require('./lib/db');
const C = require('./lib/crypto');
const TG = require('./lib/telegram');
const MAIL = require('./lib/mail');
const TELEM = require('./lib/telematics');
const TRASH = require('./lib/trash');
const CIO = require('./lib/cio');   // the platform owner stays anonymous: other people see "CIO" wherever his name would show
const DOCCUR = require('./lib/doccur');   // which document records are current and which are history
const { diffOf } = TRASH;

const PROD = process.env.NODE_ENV === 'production';
const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, 'data');   // Railway sets RAILWAY_VOLUME_MOUNT_PATH by itself when a volume is attached
if (!process.env.DATA_DIR && !process.env.RAILWAY_VOLUME_MOUNT_PATH && process.env.RAILWAY_ENVIRONMENT) console.warn('WARNING: no volume attached - uploaded files will be lost on redeploy. Add a Volume in Railway.');
const LOGIN_MAX = +process.env.RATE_LOGIN_MAX || 12;
const SESSION_HOURS = 12, PW_STAGE_MIN = 10, LOCK_AFTER = 5, LOCK_MIN = 15;
const COLLS = new Set(['trucks', 'trailers', 'drivers', 'issues', 'plans', 'svc', 'docs', 'inv', 'vend', 'links', 'hist', 'insp', 'park']);
const KV_FLEET = new Set(['pti', 'ck', 'ph']);          // fleet-wide documents (members may write)
const SETTING_KEYS = ['hideF', 'prio', 'prioEd', 'compEd', 'teams', 'comps', 'stat', 'tg', 'tpl', 'ptiOff', 'tmAcc', 'seed14', 'myMap', 'vnLay', 'intEd', 'tstat', 'stEd', 'pkDel', 'pkSend', 'pinMove', 'ptiTrig', 'ptiTrigEd', 'ptiCfg', 'pmTrig', 'dvirTrig', 'pmCfg', 'pmWarn', 'mods', 'apprv', 'docReq', 'docTerm', 'budget', 'fuel', 'cfgEd'];   // admin-only
// company-wide rules every person works under (modules on/off, required documents, the PM "due soon" limit, budgets, fuel rules): the owner, or people the owner put on the list `cfgEd`
const CFG_KEYS = new Set(['mods', 'docReq', 'docTerm', 'pmWarn', 'budget', 'fuel']);
// Telegram language (for the whole bot = the owner's language, and per company): 'en' | 'ru' | 'uz'. Quiet hours no longer exist: an old open page may still send the object, it is accepted and thrown away.
const langOk = v => v === undefined || v === '' || ['en', 'ru', 'uz'].includes(v);
const quietOk = q => q === undefined || (q && typeof q === 'object' && !Array.isArray(q) && (q.on === undefined || typeof q.on === 'boolean') && ['from', 'to'].every(f => q[f] === undefined || q[f] === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(q[f])));
// 'viewer' = "Management": sees the sections the owner allows, changes nothing (auth() refuses every write but the person's own account and video requests); only the owner adds it
const ROLES = new Set(['admin', 'member', 'driver', 'viewer']);

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

// ---------- security headers ----------
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
    "font-src 'self'; img-src 'self' data: blob: https://server.arcgisonline.com https://tile.openstreetmap.org https://*.tile.openstreetmap.org https://*.googleapis.com https://*.gstatic.com https://*.ggpht.com https://*.googleusercontent.com https://*.google.com; connect-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; frame-src 'none'; child-src blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(self), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (PROD) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});
if (PROD) app.use((req, res, next) => (req.secure || req.path === '/healthz') ? next() : res.redirect(308, 'https://' + req.headers.host + req.originalUrl));

// ---------- tiny rate limiter (per IP, in memory) ----------
const hits = new Map();
function limit(name, max, windowMs) {
  return (req, res, next) => {
    const k = name + ':' + req.ip, now = Date.now();
    const a = (hits.get(k) || []).filter(t => now - t < windowMs);
    if (a.length >= max) { res.setHeader('Retry-After', Math.ceil(windowMs / 1000)); return res.status(429).json({ error: 'rate' }); }
    a.push(now); hits.set(k, a); next();
  };
}
setInterval(() => { const now = Date.now(); for (const [k, a] of hits) if (!a.length || now - a[a.length - 1] > 3600e3) hits.delete(k); }, 600e3).unref();


// ---------- compression: JSON and text answers are sent brotli / gzip (the page itself is compressed once, see sendIndex) ----------
app.use((req, res, next) => {
  const ae = String(req.headers['accept-encoding'] || '');
  const enc = /\bbr\b/.test(ae) ? 'br' : /\bgzip\b/.test(ae) ? 'gzip' : '';
  if (!enc || req.method === 'HEAD') return next();
  const end = res.end, write = res.write; let wrote = false;
  res.write = function (...a) { wrote = true; return write.apply(this, a); };
  res.end = function (chunk, encoding, cb) {
    const type = String(res.getHeader('Content-Type') || ''), cc = String(res.getHeader('Cache-Control') || '');
    if (wrote || res.headersSent || chunk == null || typeof chunk === 'function' || res.statusCode < 200 || res.statusCode === 204 || res.statusCode === 206 || res.statusCode === 304 || res.getHeader('Content-Encoding') || res.getHeader('Content-Range') || /no-transform/i.test(cc) || !/^(text\/|application\/(json|javascript|xml)|image\/svg)/i.test(type)) return end.apply(this, arguments);
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8');
    if (buf.length < 1024) return end.apply(this, arguments);
    const self = this, back = () => end.call(self, chunk, typeof encoding === 'string' ? encoding : undefined, typeof encoding === 'function' ? encoding : cb);
    const done = (e, out) => {
      if (e || !out || out.length >= buf.length) return back();
      self.setHeader('Content-Encoding', enc); self.setHeader('Content-Length', out.length); self.vary('Accept-Encoding');
      end.call(self, out);
    };
    if (enc === 'br') zlib.brotliCompress(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } }, done);
    else zlib.gzip(buf, { level: 6 }, done);
    return this;
  };
  next();
});

app.use('/api', limit('api', 600, 60e3));
app.use(express.json({ limit: '2mb' }));

// ---------- CSRF: JSON API only accepts same-origin requests carrying our header ----------
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  if (req.headers['x-requested-with'] !== 'tf') return res.status(403).json({ error: 'csrf' });
  const o = req.headers.origin;
  if (o) { try { if (new URL(o).host !== req.headers.host) return res.status(403).json({ error: 'csrf' }); } catch { return res.status(403).json({ error: 'csrf' }); } }
  next();
});

// ---------- helpers ----------
const COOKIE = 'tf_sid';
function readCookie(req) {
  const m = /(?:^|;\s*)tf_sid=([A-Za-z0-9_-]{20,80})/.exec(req.headers.cookie || '');
  return m && m[1];
}
function setCookie(req, res, tok, maxAgeSec) {
  const secure = PROD || req.secure;
  res.setHeader('Set-Cookie', `${COOKIE}=${tok}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`);
}
const clearCookie = (req, res) => setCookie(req, res, '', 0);
const auditWs = (ws, userId, action, target, detail, ip) =>
  q('INSERT INTO audit(ws,user_id,action,target,detail,ip) VALUES($1,$2,$3,$4,$5,$6)', [ws || 'main', userId || null, action, target || null, detail ? JSON.stringify(detail) : null, ip || null]).catch(e => console.error('audit', e.message));
const audit = (userId, action, target, detail, ip) => auditWs('main', userId, action, target, detail, ip);
let REQ2FA = false;
const cleanAvatar = x => { if (x === null || x === '') return null; x = String(x); return /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(x) && x.length <= 450000 ? x : undefined; };
const avUrl = u => u.avatar ? '/api/avatar/' + u.id + '?v=' + C.sha(u.avatar).slice(0, 10) : null;
const THEMES = new Set(['charcoal', 'midnight', 'forest', 'daylight', 'paper', 'mist']), LANGS = new Set(['en', 'uz', 'ru']);   // policy: staff sign in only with a code from the OWNER's authenticator (owner approves every sign-in)
const viaOwner = u => REQ2FA && !u.is_owner && u.role !== 'driver';
const publicUser = u => ({ tg: u.tg_user || '', emailOk: u.email_ok !== false, pend: u.pend_email || null, permEdit: !!u.perm_edit, mailOn: MAIL.enabled(), prefs: u.prefs || {}, avatar: avUrl(u), avLock: !!u.av_lock, need2fa: REQ2FA && !!u.is_owner && !u.totp_on, viaOwner: viaOwner(u), id: u.id, email: u.email, username: u.username, name: u.name, role: u.role, owner: u.is_owner, cio: CIO.is(u), totp: u.totp_on, mustChange: u.must_change, color: u.color || null, noMail: /@no-email\.local$/i.test(u.email), companies: u.role === 'admin' ? null : (u.companies || null), test: !!u.is_test });
const okId = s => typeof s === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(s);
const cleanCompanies = v => v === null ? null : (Array.isArray(v) && v.length <= 200 && v.every(okId) ? [...new Set(v)] : undefined);
const allowedOf = u => (u.role !== 'admin' && Array.isArray(u.companies)) ? new Set(u.companies) : null;   // null = sees everything
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(e => { console.error(e); res.status(500).json({ error: 'server' }); });
// ---------- workspaces (multi-tenant) ----------
// Every tenant's data lives under a workspace id. 'main' is the platform super-owner's own fleet.
// A normal user is pinned to their home workspace; the super-owner can silently "enter" any workspace (req.ws),
// and inside it is invisible (no audit rows, not in the team / online lists, which are scoped to that workspace).
const kvGet = async (ws, key) => { const r = await q('SELECT value FROM kv WHERE ws=$1 AND key=$2', [ws, key]); return r.rows[0] ? r.rows[0].value : undefined; };
const wsOf = async id => (await q('SELECT * FROM workspaces WHERE id=$1', [id])).rows[0];
const isSuper = u => !!(u && u.super);
const actingElsewhere = req => isSuper(req.u) && req.ws && req.ws !== req.u.ws;   // super watching another workspace: stay invisible there
const wsAudit = (req, action, target, detail) => { if (actingElsewhere(req)) return; auditWs(req.ws, req.u.id, action, target, detail, req.ip); };

async function newSession(req, res, userId, stage) {
  const tok = C.token(), ttl = stage === 'pw' ? PW_STAGE_MIN * 60 : SESSION_HOURS * 3600;
  await q(`INSERT INTO sessions(token_hash,user_id,stage,expires_at,ip,ua) VALUES($1,$2,$3,now()+make_interval(secs => $4::int),$5,$6)`,
    [C.sha(tok), userId, stage, ttl, req.ip, String(req.headers['user-agent'] || '').slice(0, 200)]);
  setCookie(req, res, tok, ttl);
}
async function sessionOf(req) {
  const tok = readCookie(req); if (!tok) return null;
  const r = await q(`SELECT s.token_hash,s.stage,s.act_ws,u.* FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN workspaces w ON w.id=u.ws WHERE s.token_hash=$1 AND s.expires_at>now() AND NOT u.disabled AND (u.ws='main' OR (w.id IS NOT NULL AND NOT w.disabled))`, [C.sha(tok)]);
  return r.rows[0] || null;
}
// What a view-only ("Management") person may still send: sign out, their own password / 2-step sign-in / sessions / profile / saved views / Telegram link,
// the page's error report, and a video request from the Video Library (it only asks Samsara for a clip). Everything else that writes is refused here, for every route at once.
const VIEWER_WRITES = [['POST', /^\/api\/(logout|password|usage|client-error)$/], ['POST', /^\/api\/2fa\/[a-z]+$/], ['POST', /^\/api\/me\/sessions\/close-others$/], ['DELETE', /^\/api\/me\/sessions\/[\w-]+$/],
  ['PATCH', /^\/api\/me$/], ['PUT', /^\/api\/me\/views$/], ['POST', /^\/api\/tg\/(code|unlink|digest)$/], ['POST', /^\/api\/sam\/videos$/], ['POST', /^\/api\/sam\/videos\/[\w-]+\/telegram$/]];   // a Management person may ask for a video, and have the bot send it to their own Telegram
const viewerMay = req => req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS' || (() => { const p = String(req.originalUrl || req.url || '').split('?')[0].replace(/\/+$/, ''); return VIEWER_WRITES.some(([m, re]) => m === req.method && re.test(p)); })();
const auth = (stage = 'full') => wrap(async (req, res, next) => {
  const s = await sessionOf(req);
  if (!s || s.stage !== stage) return res.status(401).json({ error: 'auth' });
  if (s.role === 'viewer' && stage === 'full' && !viewerMay(req)) return res.status(403).json({ error: 'readonly' });   // (the 2-step sign-in steps run in the 'pw' stage: they only prove who is signing in)
  if (REQ2FA && s.is_owner && !s.totp_on && stage === 'full' && !(req.path === '/api/me' && req.method === 'GET') && !req.path.startsWith('/api/2fa/') && req.path !== '/api/password') return res.status(403).json({ error: '2fa_setup' });
  req.u = s; req.sh = s.token_hash;
  req.ws = (s.super && s.act_ws) ? s.act_ws : (s.ws || 'main');   // super-owner may be acting inside another workspace
  if (!s.super && stage === 'full') { req.cio = await CIO.names(q); CIO.guard(req.cio, res); }   // his name never leaves in an answer: it says "CIO" (old records written with his real name too)
  next();
});
const need = (...roles) => (req, res, next) => roles.includes(req.u.role) ? next() : res.status(403).json({ error: 'role' });
const staff = need('admin', 'member', 'viewer');
const admin = need('admin');
// Integrations (Telegram, Samsara/Motive accounts): the owner, plus people the owner allowed (kv intEd)
const canInt = async u => { if (u.is_owner || u.super) return true; const v = await kvGet(u.ws || 'main', 'intEd'); return Array.isArray(v) && v.includes(u.id); };
// Section access: the owner can switch any section off for any person (kv pageDeny: { userId: [section keys] })
const SECTIONS = ['today', 'trucks', 'trailers', 'hookdrop', 'drivers', 'maintenance', 'pti', 'pm', 'vlib', 'inspections', 'documents', 'violations', 'invoices', 'vendors', 'parking'];
const SECTION_COLLS = { today: ['issues'], hookdrop: ['links', 'hist'], trucks: ['trucks'], trailers: ['trailers'], drivers: ['drivers'], maintenance: ['plans', 'svc'], documents: ['docs'], inspections: ['insp'], invoices: ['inv'], vendors: ['vend'], parking: ['park'] };
// a Management (view-only) person reads every section, never edits one
const roOf = async u => { if (u.is_owner || u.super) return []; if (u.role === 'viewer') return [...SECTIONS]; const v = await kvGet(u.ws || 'main', 'pageRead'); const l = v && v[u.id]; return Array.isArray(l) ? l.filter(k => SECTIONS.includes(k)) : []; };
const denyOf = async u => { if (u.is_owner || u.super) return []; const v = await kvGet(u.ws || 'main', 'pageDeny'); const l = v && v[u.id]; return Array.isArray(l) ? l.filter(k => SECTIONS.includes(k)) : []; };
const intOk = wrap(async (req, res, next) => { if (!(await canInt(req.u))) return res.status(403).json({ error: 'role' }); next(); });
const ownerOnly = (req, res, next) => req.u.is_owner ? next() : res.status(403).json({ error: 'role' });
const mainOnly = (req, res, next) => req.ws === 'main' ? next() : res.status(403).json({ error: 'ws_int' });   // the Telegram bot / Samsara / AI integrations serve the main workspace only (for now)
const baseUrl = req => (process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : (PROD ? 'https' : req.protocol) + '://' + req.get('host'))).replace(/\/$/, '');
// the address this very request came to. The OWNER's own requests teach the bot where the site lives (kept in the data folder), so the links in the lists it posts by itself open on the domain the team is signed in on; a request from anybody else never changes it.
const hostBase = req => ((PROD ? 'https' : req.protocol) + '://' + req.get('host')).replace(/\/$/, '');
const siteOf = req => {
  if (process.env.PUBLIC_URL) return baseUrl(req);
  if (req.u && req.u.is_owner) { const b = hostBase(req); TG.learnSite(b); return b; }
  return TG.siteBase() || baseUrl(req);
};
const cleanTg = v => { const x = String(v == null ? '' : v).trim().replace(/^https?:\/\/t\.me\//i, '').replace(/^@/, ''); return !x ? '' : /^[A-Za-z0-9_]{5,32}$/.test(x) ? x : undefined; };
const okMail = e => /^[^@\s]{1,64}@[^@\s]{1,200}$/.test(e);
// the person may manage (sign out, reset, remove, role, block) this account / may edit its details
const canManage = (me, t) => me.is_owner ? true : (me.role === 'admin' && t.role === 'driver');
const canEditInfo = (me, t) => canManage(me, t) || (me.role === 'admin' && !!me.perm_edit && t.role === 'member' && !t.is_owner);
// start an e-mail change: with mail configured the new address must be confirmed first, otherwise it is saved and marked unconfirmed
async function changeEmail(u, e, req) {
  const dupe = await q('SELECT 1 FROM users WHERE lower(email)=$1 AND id<>$2', [e, u.id]); if (dupe.rows.length) return 'dupe';
  if (MAIL.enabled()) {
    const tok = C.token(), url = baseUrl(req) + '/verify/' + tok;
    await q("UPDATE users SET pend_email=$2, pend_tok=$3, pend_exp=now()+interval '1 day' WHERE id=$1", [u.id, e, C.sha(tok)]);
    const ok = await MAIL.send(e, 'Confirm your email · TOPGFLEET', MAIL.wrap('Confirm your email', 'Press the button to confirm this address for your TOPGFLEET account. The link works for 24 hours.', url, 'Confirm email'), 'Confirm your email: ' + url);
    return ok ? 'pending' : 'mailfail';
  }
  await q('UPDATE users SET email=$2, email_ok=FALSE, pend_email=NULL, pend_tok=NULL, pend_exp=NULL WHERE id=$1', [u.id, e]);
  return 'applied';
}

// tell the owner on Telegram who signs in / out (only if the owner linked a private chat)
async function notifyOwner(u, what, req) {
  try {
    if (!TG.enabled()) return;
    const rows = (await q("SELECT c.chat_id FROM tg_chats c JOIN users o ON o.id=c.user_id WHERE o.is_owner AND NOT o.disabled")).rows; if (!rows.length) return;
    const esc = x => String(x || '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]), ua = String(req.headers['user-agent'] || '');
    const dev = (/iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'device') + (/Edg\//.test(ua) ? ' · Edge' : /Chrome\//.test(ua) ? ' · Chrome' : /Firefox\//.test(ua) ? ' · Firefox' : /Safari\//.test(ua) ? ' · Safari' : '');
    for (const r of rows) await TG.send(r.chat_id, `${what === 'signed in' ? '🟢' : /recovery|reset/.test(what) ? '🔑' : '⚪️'} <b>${esc(u.name)}</b> ${what}\n${esc(dev)} · ${esc(req.ip)}`);
  } catch (e) { console.error('notifyOwner', e.message); }
}

const SEC = require('./lib/secure').make({ q, TG, audit, auth, wrap, limit, C, newSession, publicUser, viaOwner, notifyOwner, LOCK_AFTER, LOCK_MIN });   // recovery codes, "lost my phone", signed-in devices, usage counters, page error reports
// ---------- login ----------
app.post('/api/login', limit('login', LOGIN_MAX, 10 * 60e3), wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase().slice(0, 200), pw = String(req.body.password || '').slice(0, 300);
  const r = await q('SELECT * FROM users WHERE lower(email)=$1 OR lower(username)=$1', [email]);
  const u = r.rows[0];
  if (!u) { await C.dummyVerify(pw); audit(null, 'login.fail', email, { why: 'unknown' }, req.ip); return res.status(401).json({ error: 'creds' }); }
  if (u.disabled) { await C.dummyVerify(pw); return res.status(401).json({ error: 'creds' }); }
  if (u.ws && u.ws !== 'main') { const w = await wsOf(u.ws); if (!w || w.disabled) { await C.dummyVerify(pw); return res.status(401).json({ error: 'creds' }); } }
  if (u.locked_until && new Date(u.locked_until) > new Date()) { audit(u.id, 'login.locked', u.email, null, req.ip); return res.status(429).json({ error: 'locked' }); }
  const ok = await C.verifyPassword(pw, u.pass_hash);
  if (!ok) {
    const f = u.failed + 1;
    await q('UPDATE users SET failed=$2::int, locked_until=CASE WHEN $2::int>=$3::int THEN now()+make_interval(mins => $4::int) ELSE locked_until END WHERE id=$1', [u.id, f, LOCK_AFTER, LOCK_MIN]);
    audit(u.id, 'login.fail', u.email, { failed: f }, req.ip);
    return res.status(401).json({ error: 'creds' });
  }
  await q('UPDATE users SET failed=0, locked_until=NULL WHERE id=$1', [u.id]);
  if (u.totp_on || viaOwner(u)) { await newSession(req, res, u.id, 'pw'); return res.json({ next: 'totp', owner: viaOwner(u) }); }
  await newSession(req, res, u.id, 'full'); await SEC.newDevice(u, req, res);
  audit(u.id, 'login.ok', u.email, { totp: false }, req.ip); if (!u.is_owner) notifyOwner(u, 'signed in', req);
  res.json({ user: publicUser(u) });
}));

app.post('/api/login/totp', limit('totp', LOGIN_MAX, 10 * 60e3), auth('pw'), wrap(async (req, res) => {
  const u = req.u;
  if (u.locked_until && new Date(u.locked_until) > new Date()) return res.status(429).json({ error: 'locked' });
  let secret = u.totp_secret;
  if (viaOwner(u)) { const o = (await q('SELECT totp_secret FROM users WHERE is_owner AND totp_on AND NOT disabled LIMIT 1')).rows[0]; if (!o) return res.status(409).json({ error: 'noowner' }); secret = o.totp_secret; }
  const asRecovery = SEC.looksLikeCode((req.body || {}).code, u);   // a one-time recovery code (10 letters / digits) instead of the 6 digits from the phone
  const rec = asRecovery ? await SEC.use(u.id, req.body.code) : false, step = asRecovery ? 0 : C.totpCheck(C.unseal(secret), (req.body || {}).code, +u.totp_last);
  if (!step && !rec) {
    const f = u.failed + 1;
    await q('UPDATE users SET failed=$2::int, locked_until=CASE WHEN $2::int>=$3::int THEN now()+make_interval(mins => $4::int) ELSE locked_until END WHERE id=$1', [u.id, f, LOCK_AFTER, LOCK_MIN]);
    audit(u.id, 'login.totp_fail', u.email, null, req.ip);
    return res.status(401).json({ error: 'code' });
  }
  if (rec) await q('UPDATE users SET failed=0 WHERE id=$1', [u.id]); else await q('UPDATE users SET totp_last=$2, failed=0 WHERE id=$1', [u.id, step]);
  await q('DELETE FROM sessions WHERE token_hash=$1', [req.sh]);       // new token after the second step
  await newSession(req, res, u.id, 'full'); await SEC.newDevice(u, req, res);
  audit(u.id, 'login.ok', u.email, { totp: !rec, recovery: rec, viaOwner: viaOwner(u) }, req.ip);
  const rleft = rec ? await SEC.left(u.id) : undefined;
  if (rec) notifyOwner(u, `signed in with a recovery code (${rleft} left)`, req); else if (!u.is_owner) notifyOwner(u, 'signed in', req);
  res.json({ user: publicUser(u), recoveryLeft: rleft });
}));

app.post('/api/logout', wrap(async (req, res) => {
  const tok = readCookie(req); if (tok) { const so = await sessionOf(req); if (so && so.stage === 'full' && !so.is_owner) notifyOwner(so, 'signed out', req); await q('DELETE FROM sessions WHERE token_hash=$1', [C.sha(tok)]); }
  clearCookie(req, res); res.json({ ok: true });
}));
app.get('/api/avatar/:id', auth(), wrap(async (req, res) => {
  const r = (await q('SELECT avatar,is_owner,super FROM users WHERE id=$1', [req.params.id])).rows[0], m = r && r.avatar && /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(r.avatar);
  if (!m || (CIO.is(r) && !req.u.super)) return res.sendStatus(404);
  res.setHeader('Content-Type', m[1]); res.setHeader('Cache-Control', 'private, max-age=604800, immutable'); res.send(Buffer.from(m[2], 'base64'));
}));
app.get('/api/me', auth(), (req, res) => res.json({ user: publicUser(req.u) }));


// saved views (a page's filters under a name) belong to the person, so they follow them to any computer or phone
app.put('/api/me/views', limit('views', 120, 10 * 60e3), auth(), wrap(async (req, res) => {
  const L = (req.body || {}).views; if (!Array.isArray(L) || L.length > 40) return res.status(400).json({ error: 'bad' });
  const prim = v => v === null || ['string', 'number', 'boolean'].includes(typeof v), out = [];
  for (const x of L) {
    if (!x || typeof x !== 'object') return res.status(400).json({ error: 'bad' });
    const id = String(x.id || ''), n = String(x.n || '').trim(), v = String(x.v || ''), st = x.s && typeof x.s === 'object' && !Array.isArray(x.s) ? x.s : {};
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || !n || n.length > 40 || !/^[a-z]{2,20}$/.test(v)) return res.status(400).json({ error: 'bad' });
    const s = {};
    for (const [k, val] of Object.entries(st)) {
      if (!/^[A-Za-z0-9_]{1,30}$/.test(k)) continue;
      if (prim(val)) s[k] = typeof val === 'string' ? val.slice(0, 200) : val;
      else if (Array.isArray(val) && val.length <= 50 && val.every(prim)) s[k] = val.map(z => typeof z === 'string' ? z.slice(0, 100) : z);
    }
    out.push({ id, n, v, s });
  }
  if (JSON.stringify(out).length > 40000) return res.status(400).json({ error: 'big' });
  await q('UPDATE users SET prefs=$2 WHERE id=$1', [req.u.id, JSON.stringify({ ...(req.u.prefs || {}), views: out })]);
  res.json({ ok: true, views: out });
}));
app.patch('/api/me', limit('me', 60, 10 * 60e3), auth(), wrap(async (req, res) => {
  const b = req.body || {}, u = req.u, set = {}; let pendMsg = null;
  if (b.name !== undefined) { const n = String(b.name).trim(); if (!n || n.length > 100 || CIO.reserved(n, u)) return res.status(400).json({ error: 'bad' }); set.name = n; }
  if (b.username !== undefined) { const x = String(b.username).trim().toLowerCase(); if (!/^[a-z0-9._-]{3,30}$/.test(x)) return res.status(400).json({ error: 'bad' }); set.username = x; }
  if (b.email !== undefined) {
    const e = String(b.email).trim().toLowerCase(); if (!/^[^@\s]{1,64}@[^@\s]{1,200}$/.test(e)) return res.status(400).json({ error: 'bad' });
    if (e !== u.email) { const st = await changeEmail(u, e, req); if (st === 'dupe') return res.status(409).json({ error: 'dupe' }); if (st === 'mailfail') return res.status(502).json({ error: 'mail' }); pendMsg = st; audit(u.id, 'email.change', e, { how: st }, req.ip); }
  }
  if (b.tg !== undefined) { const g = cleanTg(b.tg); if (g === undefined) return res.status(400).json({ error: 'bad' }); set.tg_user = g || null; }
  if (b.color !== undefined) { if (!/^#[0-9a-fA-F]{6}$/.test(String(b.color))) return res.status(400).json({ error: 'bad' }); set.color = String(b.color).toLowerCase(); }
  if (b.avatar !== undefined) { if (u.av_lock && !u.is_owner) return res.status(403).json({ error: 'locked' }); const a = cleanAvatar(b.avatar); if (a === undefined) return res.status(400).json({ error: 'bad' }); set.avatar = a; }
  if (b.prefs && typeof b.prefs === 'object') { const pr = { ...(u.prefs || {}) }; if (THEMES.has(b.prefs.theme)) pr.theme = b.prefs.theme; if (LANGS.has(b.prefs.lang)) pr.lang = b.prefs.lang; if (b.prefs.sz && typeof b.prefs.sz === 'object') { const c = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(+v) || 100)); pr.sz = { fz: c(b.prefs.sz.fz, 50, 150), mz: c(b.prefs.sz.mz, 50, 150), pz: c(b.prefs.sz.pz, 50, 150) }; }
    // Settings -> Preferences: match-my-device theme (a dark and a light one), density, reduced motion, start page. Only these keys, only these values.
    if (b.prefs.pf && typeof b.prefs.pf === 'object') { const f = b.prefs.pf, o = { ...(pr.pf || {}) };
      if (typeof f.auto === 'boolean') o.auto = f.auto; if (typeof f.rm === 'boolean') o.rm = f.rm;
      if (['charcoal', 'midnight', 'forest'].includes(f.thD)) o.thD = f.thD; if (['daylight', 'paper', 'mist'].includes(f.thL)) o.thL = f.thL;
      if (f.dn === 'n' || f.dn === 'c') o.dn = f.dn; if (typeof f.home === 'string' && /^[a-z0-9_-]{1,20}$/.test(f.home)) o.home = f.home;
      pr.pf = o; }
    set.prefs = JSON.stringify(pr); }
  const keys = Object.keys(set); if (!keys.length) { const f = (await q('SELECT * FROM users WHERE id=$1', [u.id])).rows[0]; return res.json({ user: publicUser(f), email: pendMsg }); }
  try {
    const r = await q(`UPDATE users SET ${keys.map((k, i) => k + '=$' + (i + 2)).join(',')} WHERE id=$1 RETURNING *`, [u.id, ...keys.map(k => set[k])]);
    if (set.name !== undefined && CIO.is(u) && set.name !== u.name) await CIO.remember(q, u.name);
    audit(u.id, 'profile.update', u.email, { fields: keys }, req.ip); res.json({ user: publicUser(r.rows[0]), email: pendMsg });
  } catch (e) { if (e.code === '23505') return res.status(409).json({ error: 'dupe' }); throw e; }
}));

// ---------- 2FA + password ----------
app.post('/api/2fa/start', auth(), wrap(async (req, res) => {
  if (req.u.totp_on) return res.status(409).json({ error: 'already' });
  const secret = C.newTotpSecret();
  await q('UPDATE users SET totp_secret=$2 WHERE id=$1', [req.u.id, C.seal(secret)]);
  res.json({ secret, uri: C.totpUri(secret, req.u.email) });
}));
app.post('/api/2fa/enable', limit('totp', LOGIN_MAX, 10 * 60e3), auth(), wrap(async (req, res) => {
  if (!req.u.totp_secret) return res.status(400).json({ error: 'start' });
  const step = C.totpCheck(C.unseal(req.u.totp_secret), req.body.code, 0);
  if (!step) return res.status(401).json({ error: 'code' });
  await q('UPDATE users SET totp_on=TRUE, totp_last=$2 WHERE id=$1', [req.u.id, step]);
  audit(req.u.id, '2fa.enable', req.u.email, null, req.ip); res.json({ ok: true, codes: await SEC.make10(req.u.id) });   // the 10 one-time recovery codes are shown once
}));
app.get('/api/2fa/policy', auth(), (req, res) => res.json({ on: REQ2FA }));
app.post('/api/2fa/policy', limit('login', LOGIN_MAX, 10 * 60e3), auth(), wrap(async (req, res) => {
  if (!req.u.is_owner) return res.status(403).json({ error: 'role' });
  const on = !!(req.body && req.body.on); if (on && !req.u.totp_on) return res.status(409).json({ error: 'ownerfirst' });
  await q("INSERT INTO kv(ws,key,value,updated_by) VALUES('main','req2fa',$1,$2) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now(), updated_by=EXCLUDED.updated_by", [JSON.stringify(on), req.u.id]);
  REQ2FA = on; audit(req.u.id, on ? '2fa.require_on' : '2fa.require_off', null, null, req.ip); res.json({ on });
}));
app.post('/api/2fa/disable', limit('login', LOGIN_MAX, 10 * 60e3), auth(), wrap(async (req, res) => {
  if (REQ2FA) return res.status(403).json({ error: 'required' });
  if (!(await C.verifyPassword(String(req.body.password || ''), req.u.pass_hash))) return res.status(401).json({ error: 'creds' });
  const step = req.u.totp_on ? C.totpCheck(C.unseal(req.u.totp_secret), req.body.code, +req.u.totp_last) : 1;
  if (!step) return res.status(401).json({ error: 'code' });
  await q('UPDATE users SET totp_on=FALSE, totp_secret=NULL WHERE id=$1', [req.u.id]); await q('DELETE FROM recovery_codes WHERE user_id=$1', [req.u.id]);
  audit(req.u.id, '2fa.disable', req.u.email, null, req.ip); res.json({ ok: true });
}));
app.post('/api/password', limit('login', LOGIN_MAX, 10 * 60e3), auth(), wrap(async (req, res) => {
  const { current, next } = req.body;
  if (!(await C.verifyPassword(String(current || ''), req.u.pass_hash))) return res.status(401).json({ error: 'creds' });
  const bad = C.passwordProblem(next, req.u); if (bad) return res.status(400).json({ error: 'weak', why: bad });
  await q('UPDATE users SET pass_hash=$2, must_change=FALSE WHERE id=$1', [req.u.id, await C.hashPassword(next)]);
  if (req.body.signoutOthers !== false) await q('DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2', [req.u.id, req.sh]);
  audit(req.u.id, 'password.change', req.u.email, null, req.ip); res.json({ ok: true });
}));

// ---------- users: owner manages everyone; an admin sees members (and edits them only if the owner allows); members see nobody ----------
const getUser = async id => (await q('SELECT * FROM users WHERE id=$1', [id])).rows[0];
const sameWs = (req, t) => t && (t.ws || 'main') === req.ws;   // a user is only manageable from inside their own workspace
app.get('/api/users', auth(), admin, wrap(async (req, res) => {
  const own = req.u.is_owner;
  const r = await q(own ? 'SELECT * FROM users WHERE ws=$1 ORDER BY created_at' : "SELECT * FROM users WHERE ws=$2 AND (id=$1 OR role IN ('member','driver')) ORDER BY created_at", own ? [req.ws] : [req.u.id, req.ws]);
  const sx = (await q("SELECT user_id, count(*)::int n, max(created_at) last, (array_agg(ip ORDER BY created_at DESC))[1] ip, (array_agg(ua ORDER BY created_at DESC))[1] ua FROM sessions WHERE stage='full' AND expires_at>now() GROUP BY user_id")).rows, sm = Object.fromEntries(sx.map(x => [x.user_id, x]));
  res.json({ users: r.rows.map(u => ({ ...publicUser(u), disabled: u.disabled, online: (sm[u.id] || {}).n || 0, lastIn: (sm[u.id] || {}).last || null, lastIp: own ? (sm[u.id] || {}).ip || null : null, lastUa: own ? String((sm[u.id] || {}).ua || '').slice(0, 120) : '' })) });
}));
app.post('/api/users/:id/signout', auth(), admin, wrap(async (req, res) => {
  const t = await getUser(req.params.id); if (!t || !sameWs(req, t)) return res.status(404).json({ error: 'none' });
  if (t.is_owner) return res.status(400).json({ error: 'owner' });
  if (!canManage(req.u, t)) return res.status(403).json({ error: 'role' });
  await q('DELETE FROM sessions WHERE user_id=$1', [t.id]); wsAudit(req, 'user.signout', t.email); res.json({ ok: true });
}));
app.post('/api/users', auth(), admin, wrap(async (req, res) => {
  const b = req.body, username = String(b.username || '').trim().toLowerCase(), name = String(b.name || '').trim(), email = String(b.email || '').trim().toLowerCase() || (username + '@no-email.local');
  if (!okMail(email) || !/^[a-z0-9._-]{3,30}$/.test(username) || !name || name.length > 100 || CIO.reserved(name) || !ROLES.has(b.role)) return res.status(400).json({ error: 'bad' });
  if ((b.role === 'admin' || b.role === 'viewer') && !req.u.is_owner) return res.status(403).json({ error: 'role' });   // only the owner adds an admin or a Management person
  const bad = C.passwordProblem(b.password, { email, username, name }); if (bad) return res.status(400).json({ error: 'weak', why: bad });
  try {
    const id = C.uid();
    const cos = b.companies === undefined ? null : cleanCompanies(b.companies); if (cos === undefined) return res.status(400).json({ error: 'bad' });
    await q('INSERT INTO users(id,email,username,name,role,pass_hash,must_change,is_test,companies,color,ws) VALUES($1,$2,$3,$4,$5,$6,TRUE,$7,$8,$9,$10)', [id, email, username, name, b.role, await C.hashPassword(b.password), !!b.test, cos ? JSON.stringify(cos) : null, /^#[0-9a-fA-F]{6}$/.test(String(b.color || '')) ? b.color : null, req.ws]);
    wsAudit(req, 'user.create', email, { role: b.role }); res.json({ id });
  } catch (e) { if (e.code === '23505') return res.status(409).json({ error: 'dupe' }); throw e; }
}));
app.patch('/api/users/:id', auth(), admin, wrap(async (req, res) => {
  const t = await getUser(req.params.id); if (!t || !sameWs(req, t)) return res.status(404).json({ error: 'none' });
  const b = req.body || {}, own = req.u.is_owner, mng = canManage(req.u, t);
  if (!own && t.id === req.u.id) return res.status(403).json({ error: 'role' });
  const onlyDis = Object.keys(b).length > 0 && Object.keys(b).every(k => k === 'disabled' && typeof b[k] === 'boolean');   // any admin may block / unblock a member or driver
  const disOk = onlyDis && req.u.role === 'admin' && t.role !== 'admin' && !t.is_owner;
  if (!canEditInfo(req.u, t) && !disOk) return res.status(403).json({ error: 'role' });
  if (!mng && !onlyDis && ['role', 'disabled', 'color', 'avatar', 'avLock', 'permEdit'].some(k => b[k] !== undefined)) return res.status(403).json({ error: 'role' });
  if (t.is_owner && (b.disabled || (b.role && b.role !== 'admin'))) return res.status(400).json({ error: 'owner' });
  if (t.id === req.u.id && b.disabled) return res.status(400).json({ error: 'self' });
  const role = b.role && ROLES.has(b.role) ? b.role : t.role, disabled = typeof b.disabled === 'boolean' ? b.disabled : t.disabled;
  if ((role === 'admin' || role === 'viewer') && role !== t.role && !own) return res.status(403).json({ error: 'role' });
  if (t.role === 'viewer' && role !== 'viewer' && !own) return res.status(403).json({ error: 'role' });
  const name = b.name ? String(b.name).trim().slice(0, 100) : t.name;
  if (name !== t.name && CIO.reserved(name, t)) return res.status(400).json({ error: 'bad' });
  let cos = t.companies; if (b.companies !== undefined) { cos = cleanCompanies(b.companies); if (cos === undefined) return res.status(400).json({ error: 'bad' }); }
  const color = b.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(String(b.color)) ? String(b.color).toLowerCase() : t.color;
  let email = t.email, emailOk = t.email_ok !== false;
  if (b.email !== undefined) {
    const e = String(b.email || '').trim().toLowerCase().slice(0, 200), nxt = e || (t.username + '@no-email.local');
    if (!okMail(nxt)) return res.status(400).json({ error: 'bad' });
    if (nxt !== t.email) { const d = await q('SELECT 1 FROM users WHERE lower(email)=$1 AND id<>$2', [nxt, t.id]); if (d.rows.length) return res.status(409).json({ error: 'dupe' }); email = nxt; emailOk = true; }
  }
  let username = t.username; if (b.username !== undefined) { const x = String(b.username).trim().toLowerCase(); if (!/^[a-z0-9._-]{3,30}$/.test(x)) return res.status(400).json({ error: 'bad' }); if (x !== t.username) { const d = await q('SELECT 1 FROM users WHERE lower(username)=$1 AND id<>$2', [x, t.id]); if (d.rows.length) return res.status(409).json({ error: 'dupe' }); username = x; } }
  let tg = t.tg_user; if (b.tg !== undefined) { const g = cleanTg(b.tg); if (g === undefined) return res.status(400).json({ error: 'bad' }); tg = g || null; }
  let avatar = t.avatar; if (b.avatar !== undefined) { avatar = cleanAvatar(b.avatar); if (avatar === undefined) return res.status(400).json({ error: 'bad' }); }
  let avLock = !!t.av_lock; if (typeof b.avLock === 'boolean') { if (!own || t.is_owner) return res.status(403).json({ error: 'role' }); avLock = b.avLock; }
  let perm = !!t.perm_edit; if (typeof b.permEdit === 'boolean') { if (!own || t.role !== 'admin' || t.is_owner) return res.status(403).json({ error: 'role' }); perm = b.permEdit; }
  await q('UPDATE users SET role=$2, disabled=$3, name=$4, companies=$5, color=$6, email=$7, avatar=$8, av_lock=$9, username=$10, tg_user=$11, perm_edit=$12, email_ok=$13 WHERE id=$1', [t.id, role, disabled, name, cos ? JSON.stringify(cos) : null, color, email, avatar, avLock, username, tg, perm, emailOk]);
  if (CIO.is(t) && name !== t.name) await CIO.remember(q, t.name);
  if (disabled || role !== t.role) await q('DELETE FROM sessions WHERE user_id=$1', [t.id]);
  wsAudit(req, 'user.update', t.email, { role, disabled, perm }); res.json({ ok: true });
}));
app.post('/api/users/:id/reset', auth(), admin, wrap(async (req, res) => {
  const t = await getUser(req.params.id); if (!t || !sameWs(req, t)) return res.status(404).json({ error: 'none' });
  if (!canManage(req.u, t)) return res.status(403).json({ error: 'role' });
  const bad = C.passwordProblem(req.body.password, t); if (bad) return res.status(400).json({ error: 'weak', why: bad });
  await q('UPDATE users SET pass_hash=$2, must_change=TRUE, failed=0, locked_until=NULL, totp_on=FALSE, totp_secret=NULL WHERE id=$1', [t.id, await C.hashPassword(req.body.password)]);
  await q('DELETE FROM recovery_codes WHERE user_id=$1', [t.id]);
  await q('DELETE FROM sessions WHERE user_id=$1', [t.id]);
  wsAudit(req, 'user.reset', t.email); res.json({ ok: true });
}));
app.delete('/api/users/:id', auth(), admin, wrap(async (req, res) => {
  const t = await getUser(req.params.id); if (!t || !sameWs(req, t)) return res.status(404).json({ error: 'none' });
  if (t.is_owner || t.id === req.u.id) return res.status(400).json({ error: 'owner' });
  if (!req.u.is_owner) return res.status(403).json({ error: 'role' });
  await q('DELETE FROM users WHERE id=$1', [t.id]); wsAudit(req, 'user.delete', t.email); res.json({ ok: true });
}));

// ---------- invites: owner (any role) and admins (members only) send a one-time link ----------
const INVITE_DAYS = 7;
app.get('/api/invites', auth(), admin, wrap(async (req, res) => {
  const r = await q("SELECT id,email,role,expires_at FROM invites WHERE used_at IS NULL AND expires_at>now() " + (req.u.is_owner ? '' : "AND role='member' ") + 'ORDER BY created_at DESC');
  res.json({ invites: r.rows });
}));
app.post('/api/invites', limit('invite', 30, 3600e3), auth(), admin, wrap(async (req, res) => {
  const b = req.body || {}, email = String(b.email || '').trim().toLowerCase().slice(0, 200), role = req.u.is_owner && (b.role === 'admin' || b.role === 'viewer') ? b.role : 'member';
  if (!okMail(email)) return res.status(400).json({ error: 'bad' });
  const cos = b.companies === undefined ? null : cleanCompanies(b.companies); if (cos === undefined) return res.status(400).json({ error: 'bad' });
  if ((await q('SELECT 1 FROM users WHERE lower(email)=$1', [email])).rows.length) return res.status(409).json({ error: 'dupe' });
  await q('DELETE FROM invites WHERE lower(email)=$1 AND used_at IS NULL', [email]);
  const tok = C.token(), id = C.uid(), link = baseUrl(req) + '/invite/' + tok;
  const ex = (await q("INSERT INTO invites(id,token_hash,email,role,companies,created_by,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+make_interval(days => $7::int)) RETURNING expires_at", [id, C.sha(tok), email, role, cos ? JSON.stringify(cos) : null, req.u.id, INVITE_DAYS])).rows[0].expires_at;
  const mailed = await MAIL.send(email, "You're invited to TOPGFLEET", MAIL.wrap("You're invited to TOPGFLEET", `${CIO.shown(req.u)} invited you as ${role}. Choose your name and password, then sign in with this email. The link works once, for ${INVITE_DAYS} days.`, link, 'Accept invite'), 'Accept your TOPGFLEET invite: ' + link);
  audit(req.u.id, 'invite.create', email, { role }, req.ip);
  res.json({ id, link, email, role, expires: ex, mailed });
}));
app.delete('/api/invites/:id', auth(), admin, wrap(async (req, res) => {
  const r = await q("DELETE FROM invites WHERE id=$1 AND used_at IS NULL " + (req.u.is_owner ? '' : "AND role='member'") + ' RETURNING email', [req.params.id]);
  if (!r.rows.length) return res.status(404).json({ error: 'none' }); audit(req.u.id, 'invite.revoke', r.rows[0].email, null, req.ip); res.json({ ok: true });
}));
const inviteOf = async t => (await q('SELECT * FROM invites WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now()', [C.sha(String(t).slice(0, 100))])).rows[0];
app.get('/api/invite/:t', limit('invget', 60, 600e3), wrap(async (req, res) => {
  const i = await inviteOf(req.params.t); if (!i) return res.status(404).json({ error: 'none' }); res.json({ email: i.email, role: i.role });
}));
app.post('/api/invite/:t/accept', limit('invacc', 20, 600e3), wrap(async (req, res) => {
  const i = await inviteOf(req.params.t); if (!i) return res.status(404).json({ error: 'none' });
  const name = String((req.body || {}).name || '').trim(), pw = String((req.body || {}).password || '');
  if (!name || name.length > 100 || CIO.reserved(name)) return res.status(400).json({ error: 'bad' });
  let base = i.email.split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 24); if (base.length < 3) base = (base + 'user').slice(0, 24);
  const bad = C.passwordProblem(pw, { email: i.email, username: base, name }); if (bad) return res.status(400).json({ error: 'weak', why: bad });
  let username = base; for (let n = 1; (await q('SELECT 1 FROM users WHERE lower(username)=$1', [username])).rows.length; n++) username = base + n;
  try {
    await q('INSERT INTO users(id,email,username,name,role,pass_hash,must_change,companies) VALUES($1,$2,$3,$4,$5,$6,FALSE,$7)', [C.uid(), i.email, username, name, i.role, await C.hashPassword(pw), i.companies ? JSON.stringify(i.companies) : null]);
  } catch (e) { if (e.code === '23505') return res.status(409).json({ error: 'dupe' }); throw e; }
  await q('UPDATE invites SET used_at=now() WHERE id=$1', [i.id]); audit(null, 'invite.accept', i.email, { role: i.role }, req.ip);
  res.json({ ok: true, email: i.email });
}));
app.get('/verify/:t', limit('verify', 30, 600e3), wrap(async (req, res) => {
  const u = (await q('SELECT * FROM users WHERE pend_tok=$1 AND pend_exp>now()', [C.sha(String(req.params.t).slice(0, 100))])).rows[0];
  if (!u) return res.redirect('/profile?email=bad');
  try { await q('UPDATE users SET email=pend_email, email_ok=TRUE, pend_email=NULL, pend_tok=NULL, pend_exp=NULL WHERE id=$1', [u.id]); }
  catch (e) { if (e.code === '23505') return res.redirect('/profile?email=bad'); throw e; }
  audit(u.id, 'email.verified', u.pend_email, null, req.ip); res.redirect('/profile?email=ok');
}));

// ---------- fleet data ----------
// narrow the data a company-restricted member is allowed to see
function scopeState(DB, A) {
  const low = x => String(x || '').trim().toLowerCase();
  const allT = DB.trucks, allR = DB.trailers;
  const trucks = allT.filter(x => A.has(x.company)), trailers = allR.filter(x => A.has(x.company));
  const tids = new Set(trucks.map(x => x.id)), rids = new Set(trailers.map(x => x.id));
  const okNums = new Set([...trucks, ...trailers].map(x => low(x.num)));
  const knownNums = new Set([...allT, ...allR].map(x => low(x.num)));
  const unitOk = n => !knownNums.has(low(n)) || okNums.has(low(n));      // text that names no unit stays visible
  const out = { ...DB, trucks, trailers };
  out.drivers = DB.drivers.filter(x => !x.truck || tids.has(x.truck));
  out.issues = DB.issues.filter(x => unitOk(x.title));
  out.plans = DB.plans.filter(x => tids.has(x.truck));
  out.svc = DB.svc.filter(x => tids.has(x.truck));
  out.docs = DB.docs.filter(x => x.kind === 'truck' ? tids.has(x.uid) : rids.has(x.uid));
  out.inv = DB.inv.filter(x => (!x.truck || tids.has(x.truck)) && (!x.trailer || rids.has(x.trailer)) && (x.truck || x.trailer || !x.co || A.has(x.co)));   // a hand-typed unit only: the company it was written for
  out.links = DB.links.filter(x => rids.has(x.trailer));
  out.hist = DB.hist.filter(x => rids.has(x.trailer));
  out.insp = DB.insp.filter(x => unitOk(x.unit));
  out.park = (DB.park || []).filter(x => x.kind === 'trailer' ? rids.has(x.uid) : tids.has(x.uid));
  if (DB.pti) out.pti = Object.fromEntries(Object.entries(DB.pti).filter(([k]) => tids.has(k)));
  return out;
}
async function loadAll(ws = 'main') {
  const [rec, kv] = await Promise.all([q('SELECT coll,id,data FROM records WHERE ws=$1', [ws]), q('SELECT key,value FROM kv WHERE ws=$1', [ws])]);
  const DB = {}; COLLS.forEach(c => DB[c] = []);
  rec.rows.forEach(r => { if (!DB[r.coll] || !r.data || typeof r.data !== 'object') return; if (r.data.id !== r.id) r.data.id = r.id; DB[r.coll].push(r.data); });   // the row id is the record's id (a record written by the bot without one would otherwise block every later save)
  const S = {}; kv.rows.forEach(r => { if (KV_FLEET.has(r.key)) DB[r.key] = r.value; else if (SETTING_KEYS.includes(r.key)) S[r.key] = r.value; });
  return { DB, S };
}
async function loadColls(ws = 'main', colls = []) {   // { coll: [records] } for the named collections only
  const want = colls.filter(c => COLLS.has(c)), out = {}; want.forEach(c => out[c] = []);
  if (!want.length) return out;
  const rec = await q('SELECT coll,id,data FROM records WHERE ws=$1 AND coll = ANY($2)', [ws, want]);
  rec.rows.forEach(r => { if (!out[r.coll] || !r.data || typeof r.data !== 'object') return; if (r.data.id !== r.id) r.data.id = r.id; out[r.coll].push(r.data); });
  return out;
}
app.get('/api/state', auth(), staff, wrap(async (req, res) => {
  if (req.u.is_owner && !process.env.PUBLIC_URL) TG.learnSite(hostBase(req));
  let { DB, S } = await loadAll(req.ws);
  const A = allowedOf(req.u); if (A) DB = scopeState(DB, A);
  const deny = await denyOf(req.u); if (deny.includes('invoices')) DB.inv = []; if (deny.includes('vendors')) DB.vend = []; if (deny.includes('parking')) DB.park = [];
  if (req.u.role === 'viewer') DB.issues = (DB.issues || []).map(i => { if (!i || i.cmt === undefined) return i; const { cmt, ...r } = i; return r; });   // Management never reads the notes written on issues
  const tm = (await q("SELECT id,name,username,email,role,is_owner,super,color,companies,is_test,avatar,tg_user FROM users WHERE ws=$1 AND role<>'driver' AND NOT disabled ORDER BY created_at", [req.ws])).rows;
  // the whole team is shown to everybody (the owner too); Management ('viewer') people do not see each other
  const team = tm.filter(u => req.u.role !== 'viewer' || u.role !== 'viewer' || u.id === req.u.id).map(u => CIO.is(u) && !req.u.super ? CIO.stub(u) : ({ id: u.id, n: u.name, u: u.username, m: (req.u.is_owner || (req.u.role === 'admin' && (u.role === 'member' || u.id === req.u.id)) || u.id === req.u.id) ? u.email : '', r: u.role, owner: u.is_owner, c: u.color, av: avUrl(u), tg: u.tg_user || '', co: u.role === 'admin' ? null : (u.companies || null), test: u.is_test }));
  const telemV = await kvGet(req.ws, 'telem'); const samsara = Array.isArray(telemV) ? telemV.length : 0;
  res.json({ DB, S, team, ws: await wsContext(req), brand: await wsBrand(req), samsara, staging: TG.STAGING || undefined, user: { ...publicUser(req.u), ai: req.ws === 'main' ? await TG.ai().info(req.u) : { ...(await (await TG.aiFor(req.ws)).info(req.u)), scan: false }, deny, ro: await roOf(req.u), mainWs: req.ws === 'main' } });   // another workspace has its own AI settings; "Fill from picture" is served for the main workspace only (its route is mainOnly), so no button there
}));
// white-label: the owner (or the super-owner inside a workspace) sets the name and logo shown in the top-left
app.post('/api/brand', limit('brand', 30, 10 * 60e3), auth(), ownerOnly, wrap(async (req, res) => {
  const b = req.body || {}, name = String(b.name || '').trim().slice(0, 40);
  const logo = typeof b.logo === 'string' && /^data:image\/(png|jpeg|webp|svg\+xml);base64,/.test(b.logo) && b.logo.length <= 60000 ? b.logo : '';
  await saveKv(req.ws, 'brand', { name, logo }, req.u.id); wsAudit(req, 'brand.set', null, { name, logo: !!logo });
  res.json({ ok: true, brand: { name, logo } });
}));
// what the client shows about workspaces: for the super-owner, the list + where they are now + how many settings changes wait
async function wsContext(req) {
  if (!isSuper(req.u)) return null;
  const list = (await q("SELECT w.id,w.name,w.disabled,w.lock_set, (SELECT count(*)::int FROM pending_settings p WHERE p.ws=w.id) AS pend, (SELECT count(*)::int FROM users u WHERE u.ws=w.id AND NOT u.disabled) AS users, (SELECT count(*)::int FROM records r WHERE r.ws=w.id AND r.coll='trucks') AS trucks, (SELECT count(*)::int FROM records r WHERE r.ws=w.id AND r.coll='drivers') AS drivers, (SELECT max(r.updated_at) FROM records r WHERE r.ws=w.id) AS active, (SELECT coalesce(jsonb_array_length(k.value),0) FROM kv k WHERE k.ws=w.id AND k.key='telem' AND jsonb_typeof(k.value)='array') AS samsara FROM workspaces w ORDER BY (w.id='main') DESC, w.created_at")).rows;
  return { super: true, here: req.ws, home: req.u.ws || 'main', list, pending: list.reduce((n, w) => n + (w.id === 'main' ? 0 : w.pend), 0) };
}
// white-label: each workspace shows its own name and logo instead of TOPGFLEET (main shows the default)
async function wsBrand(req) {
  const b = await kvObj(req.ws, 'brand');
  let name = b && typeof b.name === 'string' ? b.name.trim().slice(0, 40) : '';
  if (!name && req.ws !== 'main') { const r = (await q('SELECT name FROM workspaces WHERE id=$1', [req.ws])).rows[0]; name = (r && r.name) || ''; }
  const logo = b && typeof b.logo === 'string' && /^data:image\/(png|jpeg|webp|svg\+xml);base64,/.test(b.logo) && b.logo.length <= 60000 ? b.logo : '';
  return { name, logo };
}

// ---------- saving one record: the page sends only the fields it changed (SV-2) ----------
// A record may come as {c,id,d,k,b}: d = the whole record as the page has it, k = the fields the page changed, b = what those fields were when the page last loaded them.
// Only the changed fields are put on the server's current copy, so two people editing different fields of one record both keep their work. If both changed the SAME field to different things, nothing is saved and the answer is 409 with the current copy.
const canon = v => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v === undefined ? null : v);   // key order does not matter (Postgres jsonb reorders keys)
const patchOk = x => Array.isArray(x.k) && x.k.length >= 1 && x.k.length <= 200 && x.k.every(f => typeof f === 'string' && /^[A-Za-z0-9_.$-]{1,60}$/.test(f) && f !== '__proto__' && f !== 'constructor' && f !== 'prototype') && x.b && typeof x.b === 'object' && !Array.isArray(x.b) && JSON.stringify(x.b).length <= 100000;
// the server's current copy + the page's changed fields; null when another person changed the same field to something else
function mergePatch(x, cur, set) {
  const v = set && set.size ? CIO.deep(set, cur) : cur;   // the page holds the copy with his name shown as CIO: it is compared with that view of the server's copy (the merge itself is made on the real one)
  if (x.k.some(f => canon(v[f]) !== canon(x.b[f]) && canon(v[f]) !== canon(x.d[f]))) return null;
  const m = { ...cur }; for (const f of x.k) { if (x.d[f] === undefined) delete m[f]; else m[f] = x.d[f]; }
  m.id = x.id; return m;
}
app.post('/api/sync', limit('sync', 240, 60e3), auth(), staff, wrap(async (req, res) => {
  const { upserts = [], deletes = [], kv = {} } = req.body || {};
  if (!Array.isArray(upserts) || !Array.isArray(deletes) || typeof kv !== 'object' || upserts.length + deletes.length > 2000) return res.status(400).json({ error: 'bad' });
  for (const x of upserts) if (!COLLS.has(x.c) || !okId(x.id) || typeof x.d !== 'object' || !x.d || JSON.stringify(x.d).length > 100000) return res.status(400).json({ error: 'bad' });
  for (const x of deletes) if (!COLLS.has(x.c) || !okId(x.id)) return res.status(400).json({ error: 'bad' });
  const mergedFrom = new Map();   // record -> the copy it was merged onto
  {   // field-level saves: put the changed fields on the current copy, before anything else looks at the record
    const pat = upserts.filter(x => x.k !== undefined || x.b !== undefined);
    if (pat.some(x => !patchOk(x))) return res.status(400).json({ error: 'bad' });
    if (pat.length) {
      const cur = new Map((await q('SELECT coll,id,data FROM records WHERE ws=$1 AND id=ANY($2)', [req.ws, pat.map(x => x.id)])).rows.map(r => [r.coll + ':' + r.id, r.data])), clash = [];
      for (const x of pat) {
        const c = cur.get(x.c + ':' + x.id); if (!c) continue;   // not on the server any more: the page's copy is saved whole
        const m = mergePatch(x, c, req.cio); if (!m) { clash.push({ c: x.c, id: x.id, cur: c }); continue; }
        if (JSON.stringify(m).length > 100000) return res.status(400).json({ error: 'bad' });
        x.d = m; mergedFrom.set(x, c);
      }
      if (clash.length) return res.status(409).json({ error: 'conflict', items: clash });
    }
  }
  if (!req.u.is_owner && deletes.some(x => x.c === 'park')) { const pe = await kvGet(req.ws, 'pkDel'); if (!(Array.isArray(pe) && pe.includes(req.u.id))) return res.status(403).json({ error: 'owner' }); }   // parking records (open or closed): only the owner, or people the owner approved, may delete
  if (!req.u.is_owner && deletes.some(x => x.c === 'vend')) return res.status(403).json({ error: 'owner' });   // only the owner may delete a vendor
  if (!req.u.is_owner && req.u.role !== 'admin' && deletes.some(x => x.c === 'docs')) {   // a document is deleted by the owner or an admin, not by a member (its unit going away takes its documents with it)
    const ids = deletes.filter(x => x.c === 'docs').map(x => x.id), gone = new Set(deletes.filter(x => x.c === 'trucks' || x.c === 'trailers').map(x => x.id));
    const rows = (await q("SELECT id,data FROM records WHERE ws=$1 AND coll='docs' AND id=ANY($2)", [req.ws, ids])).rows;
    if (rows.some(r => !gone.has(r.data && r.data.uid))) return res.status(403).json({ error: 'owner' });
  }
  { const lim = [...await denyOf(req.u), ...await roOf(req.u)]; if (lim.length) { const blocked = new Set(lim.flatMap(k => SECTION_COLLS[k] || [])), pmLim = lim.includes('pm'), isPm = x => x.c === 'plans' && x.d && x.d.pm;   /* a PM service plan (pm:1) belongs to the PM section, the other plans to Maintenance */
    if (upserts.some(x => isPm(x) ? pmLim : blocked.has(x.c)) || deletes.some(x => blocked.has(x.c)) || (pmLim && (kv.pmCfg !== undefined || kv.pmTrig !== undefined)) || (lim.includes('pti') && kv.pti !== undefined) || (lim.includes('inspections') && kv.dvirTrig !== undefined)) return res.status(403).json({ error: 'section' }); } }
  const kvKeys = Object.keys(kv);
  for (const k of kvKeys) {
    if (KV_FLEET.has(k)) { if (JSON.stringify(kv[k]).length > 400000) return res.status(400).json({ error: 'bad', key: k }); }
    else if (SETTING_KEYS.includes(k)) {
      let okk = req.u.role === 'admin' || !!req.u.is_owner;
      if (CFG_KEYS.has(k)) { const pe = await kvGet(req.ws, 'cfgEd'); okk = !!req.u.is_owner || (Array.isArray(pe) && pe.includes(req.u.id)); }   // company-wide rules: the owner, or people the owner allowed
      if (k === 'prioEd' || k === 'compEd' || k === 'intEd' || k === 'stEd' || k === 'pkDel' || k === 'pkSend' || k === 'pinMove' || k === 'ptiTrigEd' || k === 'cfgEd') { okk = !!req.u.is_owner; if (!(Array.isArray(kv[k]) && kv[k].length <= 200 && kv[k].every(okId))) return res.status(400).json({ error: 'bad', key: k }); }
      else if (k === 'stat') { const pe = await kvGet(req.ws, 'stEd'); okk = !!req.u.is_owner || (Array.isArray(pe) && pe.includes(req.u.id)); }   // truck statuses: owner, or people the owner approved
      else if (k === 'tstat') { const pe = await kvGet(req.ws, 'stEd'); okk = !!req.u.is_owner || (Array.isArray(pe) && pe.includes(req.u.id)); if (!(Array.isArray(kv[k]) && kv[k].length >= 1 && kv[k].length <= 40 && kv[k].every(x => x && okId(x.id) && typeof x.n === 'string' && x.n.length <= 60))) return res.status(400).json({ error: 'bad', key: k }); }   // trailer statuses: owner, or people the owner allowed
      else if (k === 'pmTrig' || k === 'dvirTrig') { const pe = await kvGet(req.ws, 'ptiTrigEd'); okk = !!req.u.is_owner || (Array.isArray(pe) && pe.includes(req.u.id)); if (!(typeof kv[k] === 'string' && kv[k].length <= 120)) return res.status(400).json({ error: 'bad', key: k }); }   // the PM mileage keyword: same people as the PTI trigger word
      else if (k === 'ptiTrig') { const pe = await kvGet(req.ws, 'ptiTrigEd'); okk = !!req.u.is_owner || (Array.isArray(pe) && pe.includes(req.u.id)); if (!(typeof kv[k] === 'string' && kv[k].length <= 120)) return res.status(400).json({ error: 'bad', key: k }); }   // the PTI trigger word: owner, or people the owner approved
      else if (k === 'ptiCfg' || k === 'pmCfg') {   // the PTI stickers + daily messages: like the Telegram settings (owner, or people allowed to change integrations)
        okk = await canInt(req.u); const c = kv[k], it = x => x && typeof x === 'object' && (x.file === undefined || x.file === '' || okId(x.file)) && (x.mime === undefined || (typeof x.mime === 'string' && x.mime.length <= 80)) && (x.name === undefined || (typeof x.name === 'string' && x.name.length <= 160)) && (x.id === undefined || okId(x.id)) && (x.stk === undefined || x.stk === '' || okId(x.stk)) && (x.poster === undefined || x.poster === '' || okId(x.poster));
        if (!(c && typeof c === 'object' && !Array.isArray(c) && (c.stickers === undefined || (Array.isArray(c.stickers) && c.stickers.length <= 30 && c.stickers.every(x => it(x) && (x.files === undefined || (Array.isArray(x.files) && x.files.length <= 10 && x.files.every(it))) && (x.cap === undefined || (typeof x.cap === 'string' && x.cap.length <= 1000))))) && (c.days === undefined || (c.days && typeof c.days === 'object' && Object.entries(c.days).every(([d, x]) => /^[1-7]$/.test(d) && it(x) && (x.text === undefined || (typeof x.text === 'string' && x.text.length <= 3500))))) && (c.tagPos === undefined || c.tagPos === 'start' || c.tagPos === 'end') && (c.per === undefined || (Number.isInteger(c.per) && c.per >= 1 && c.per <= 7)) && (c.co === undefined || (c.co && typeof c.co === 'object' && !Array.isArray(c.co) && Object.keys(c.co).length <= 100 && Object.entries(c.co).every(([k, v]) => okId(k) && v && typeof v === 'object' && (v.per === undefined || (Number.isInteger(v.per) && v.per >= 1 && v.per <= 7)) && (v.days === undefined || (v.days && typeof v.days === 'object' && Object.entries(v.days).every(([d, x]) => /^[1-7]$/.test(d) && it(x) && (x.text === undefined || (typeof x.text === 'string' && x.text.length <= 3500)))))))))) return res.status(400).json({ error: 'bad', key: k });
      }
      else if (k === 'prio') { const pe = await kvGet(req.ws, 'prioEd'); okk = !!req.u.is_owner || (Array.isArray(pe) && pe.includes(req.u.id)); }   // priorities: owner, or people the owner allowed
      else if (k === 'comps' || k === 'teams') { const pe = await kvGet(req.ws, 'compEd'); okk = !!req.u.is_owner || (Array.isArray(pe) && pe.includes(req.u.id)); }   // companies and teams: owner, or people the owner allowed
      if (k === 'tg' || k === 'tmAcc') {
        okk = await canInt(req.u);
        if (k === 'tg') { const g = kv[k], idOk = v => v === undefined || v === '' || (typeof v === 'string' && /^-?\d{5,20}$/.test(v)), tzOk = v => { try { new Intl.DateTimeFormat('en', { timeZone: v }); return typeof v === 'string' && v.length < 60; } catch { return false; } },
            ptiToOk = v => v === undefined || (Array.isArray(v) && v.length <= 40 && v.every(x => x && typeof x === 'object' && !Array.isArray(x) && typeof x.id === 'string' && /^[A-Za-z0-9_-]{1,24}$/.test(x.id) && typeof x.co === 'string' && (x.co === 'all' || /^[A-Za-z0-9_-]{1,64}$/.test(x.co)) && idOk(x.grp) && (x.topic === undefined || x.topic === '' || /^\d{1,12}$/.test(String(x.topic))) && (x.on === undefined || typeof x.on === 'boolean')) && new Set(v.map(x => x.id)).size === v.length);   // the weekly PTI report: a row per report { id, co: 'all' | company id, grp, topic, on }
          if (!(g && typeof g === 'object' && !Array.isArray(g) && idOk(g.work) && (g.topic === undefined || g.topic === '' || /^\d{1,12}$/.test(String(g.topic))) && (g.tz === undefined || g.tz === '' || tzOk(g.tz)) && (g.times === undefined || (Array.isArray(g.times) && g.times.length <= 24 && g.times.every(x => /^\d\d:\d\d$/.test(x)))) && idOk(g.ptiGrp) && (g.ptiTime === undefined || g.ptiTime === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(g.ptiTime)) && (g.ptiOn === undefined || typeof g.ptiOn === 'boolean') && langOk(g.lang) && quietOk(g.quiet) && (g.faultLvl === undefined || ['off', 'stop', 'warn', 'any'].includes(g.faultLvl)) && (g.lowPct === undefined || (Number.isInteger(g.lowPct) && g.lowPct >= 0 && g.lowPct <= 40)) && (g.fuelAuto === undefined || typeof g.fuelAuto === 'boolean') && (g.wkRep === undefined || typeof g.wkRep === 'boolean') && (g.moRep === undefined || typeof g.moRep === 'boolean') && idOk(g.ptiRepGrp) && (g.ptiRepOn === undefined || typeof g.ptiRepOn === 'boolean') && (g.ptiRepTopic === undefined || g.ptiRepTopic === '' || /^\d{1,12}$/.test(String(g.ptiRepTopic))) && (g.ptiRepTime === undefined || g.ptiRepTime === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(g.ptiRepTime)) && ptiToOk(g.ptiRepTo))) return res.status(400).json({ error: 'bad', key: k }); }
      }
      if (k === 'hideF') { const h = kv[k], okL = L => L === undefined || (Array.isArray(L) && L.length <= 20 && L.every(x => typeof x === 'string' && /^[a-z]{1,12}$/.test(x))); if (!(h && typeof h === 'object' && !Array.isArray(h) && okL(h.tr) && okL(h.tl))) return res.status(400).json({ error: 'bad', key: k }); okk = !!req.u.is_owner; }   // hidden truck / trailer fields: the owner only
      if (k === 'comps' && !(Array.isArray(kv[k]) && kv[k].length <= 200 && kv[k].every(c => c && okId(c.id) && typeof c.n === 'string' && c.n.length <= 120 && ['inv', 'mgr'].every(f => c[f] === undefined || c[f] === '' || (typeof c[f] === 'string' && /^-?\d{5,20}$/.test(c[f]))) && langOk(c.lang) && quietOk(c.quiet)))) return res.status(400).json({ error: 'bad', key: k });
      if (k === 'pmWarn') { const w = kv[k]; if (!(w && typeof w === 'object' && !Array.isArray(w) && Number.isInteger(w.mi) && w.mi >= 100 && w.mi <= 100000 && Number.isInteger(w.days) && w.days >= 1 && w.days <= 365)) return res.status(400).json({ error: 'bad', key: k }); }   // when PM shows "due soon"
      if (k === 'docReq') { const d = kv[k]; if (!(d && typeof d === 'object' && !Array.isArray(d) && Object.keys(d).every(x => x === 'truck' || x === 'trailer') && Object.values(d).every(L => Array.isArray(L) && L.length <= 4 && L.every(y => ['reg', 'ins', 'ann', 'perm'].includes(y))))) return res.status(400).json({ error: 'bad', key: k }); }   // the documents every truck / trailer must have
      if (k === 'docTerm') { const d = kv[k], lim = { d: 3650, m: 120, y: 10 }; if (!(d && typeof d === 'object' && !Array.isArray(d) && Object.keys(d).every(x => ['reg', 'ins', 'ann', 'perm'].includes(x) && d[x] && typeof d[x] === 'object' && !Array.isArray(d[x]) && Object.keys(d[x]).every(f => f === 'n' || f === 'u') && ['d', 'm', 'y'].includes(d[x].u) && Number.isInteger(d[x].n) && d[x].n >= 1 && d[x].n <= lim[d[x].u]))) return res.status(400).json({ error: 'bad', key: k }); }   // how long each kind of document is valid: { ann: { n: 1, u: 'y' } } = one year
      if (k === 'budget') { const b = kv[k]; if (!(b && typeof b === 'object' && !Array.isArray(b) && Object.keys(b).length <= 200 && Object.entries(b).every(([c, v]) => (c === 'all' || okId(c)) && typeof v === 'number' && isFinite(v) && v >= 0 && v <= 1e9))) return res.status(400).json({ error: 'bad', key: k }); }   // the monthly spending limit: the whole fleet ("all") and each company
      if (k === 'fuel') { const f = kv[k], hm = v => v === undefined || /^([01]\d|2[0-3]):[0-5]\d$/.test(v); if (!(f && typeof f === 'object' && !Array.isArray(f) && (f.tank === undefined || (typeof f.tank === 'number' && f.tank >= 20 && f.tank <= 1000)) && hm(f.nightFrom) && hm(f.nightTo))) return res.status(400).json({ error: 'bad', key: k }); }   // fuel cards: the tank size over which a purchase is flagged, the night hours
      if (k === 'apprv') { okk = !!req.u.is_owner; const a = kv[k]; if (!(a && typeof a === 'object' && !Array.isArray(a) && (a.over === undefined || (Number.isInteger(a.over) && a.over > 0 && a.over <= 10000000)))) return res.status(400).json({ error: 'bad', key: k }); }   // invoices over this wait for the owner
      if (k === 'mods') { const m = kv[k], MODS = ['park', 'inv', 'shops', 'pm', 'docs', 'insp', 'pti', 'sam']; if (!(m && typeof m === 'object' && !Array.isArray(m) && Object.keys(m).every(x => MODS.includes(x) && m[x] === false))) return res.status(400).json({ error: 'bad', key: k }); }   // modules switched off
      if (k === 'myMap') { okk = !!req.u.is_owner; if (!(kv[k] === '' || (typeof kv[k] === 'string' && /^[A-Za-z0-9_-]{10,80}$/.test(kv[k])))) return res.status(400).json({ error: 'bad', key: k }); }
      if (k === 'vnLay') { okk = !!req.u.is_owner; const L = kv[k], num = v => typeof v === 'number' && isFinite(v) && Math.abs(v) < 5000; if (!(L && typeof L === 'object' && !Array.isArray(L) && Object.keys(L).every(w => ['list', 'bar', 'exit', 'back'].includes(w) && L[w] && typeof L[w] === 'object' && Object.values(L[w]).every(num)))) return res.status(400).json({ error: 'bad', key: k }); }
      if (k === 'teams' && !(Array.isArray(kv[k]) && kv[k].length <= 100 && kv[k].every(x => x && okId(x.id) && typeof x.n === 'string' && x.n.length <= 80 && (!x.resp || okId(x.resp)) && (x.resps === undefined || (Array.isArray(x.resps) && x.resps.length <= 20 && x.resps.every(okId))) && Array.isArray(x.cos) && x.cos.every(okId)))) return res.status(400).json({ error: 'bad', key: k });
      if (k === 'tg' && kv.tg && typeof kv.tg === 'object') delete kv.tg.quiet; if (k === 'comps' && Array.isArray(kv.comps)) kv.comps.forEach(c => { delete c.quiet; });   // quiet hours were removed: never stored
      if (!okk) return res.status(403).json({ error: 'role', key: k }); if (JSON.stringify(kv[k]).length > 100000) return res.status(400).json({ error: 'bad', key: k }); }
    else return res.status(400).json({ error: 'bad', key: k });
  }
  const A = allowedOf(req.u);
  if (A) {
    for (const x of upserts) if ((x.c === 'trucks' || x.c === 'trailers') && !A.has(x.d.company)) return res.status(403).json({ error: 'scope' });
    const guard = [...upserts, ...deletes].filter(x => x.c === 'trucks' || x.c === 'trailers');
    for (const x of guard) {
      const ex = (await q('SELECT data FROM records WHERE ws=$3 AND coll=$1 AND id=$2', [x.c, x.id, req.ws])).rows[0];
      if (ex && !A.has(ex.data.company)) return res.status(403).json({ error: 'scope' });
    }
    if (kv.pti) {   // keep the PTI of trucks this member cannot see
      const oldV = (await kvGet(req.ws, 'pti')) || {};
      const trucks = (await q("SELECT id,data FROM records WHERE ws=$1 AND coll='trucks'", [req.ws])).rows, mine = new Set(trucks.filter(r => A.has(r.data.company)).map(r => r.id));
      const merged = {}; for (const k of Object.keys(oldV)) if (!mine.has(k)) merged[k] = oldV[k];
      for (const k of Object.keys(kv.pti)) if (mine.has(k)) merged[k] = kv.pti[k];
      kv.pti = merged;
    }
  }
  const issueUps = upserts.filter(x => x.c === 'issues'), invUps = upserts.filter(x => x.c === 'inv');
  const existing = async (coll, L) => L.length ? new Set((await q('SELECT id FROM records WHERE ws=$3 AND coll=$1 AND id=ANY($2)', [coll, L.map(x => x.id), req.ws])).rows.map(r => r.id)) : new Set();
  const had = await existing('issues', issueUps), hadInv = await existing('inv', invUps);
  for (const x of invUps) if (!hadInv.has(x.id) && !x.d.by) { x.d.by = CIO.shown(req.u); x.d.byAt = new Date().toISOString().slice(0, 10); }   // who added a new invoice
  // an edited invoice keeps its Telegram message ids (the page may not have them yet), so the group message can be fixed after the save
  const oldInv = new Map(); { const ids = invUps.filter(x => hadInv.has(x.id)).map(x => x.id); if (ids.length) (await q("SELECT id,data FROM records WHERE ws=$2 AND coll='inv' AND id=ANY($1)", [ids, req.ws])).rows.forEach(r => oldInv.set(r.id, r.data)); }
  for (const x of invUps) { const o = oldInv.get(x.id); if (!o) continue; if (o.tgm) x.d.tgm = o.tgm; else delete x.d.tgm; if (o.tg) x.d.tg = o.tg; else delete x.d.tg; }   // the server's copy is the truth
  {   // invoices over the approval amount (kv apprv) wait for the owner; only the owner approves
    const ap = await kvGet(req.ws, 'apprv'), over = ap && +ap.over > 0 ? +ap.over : 0;
    if (!req.u.is_owner) for (const x of invUps) { const o = oldInv.get(x.id); if (o && o.pend && !x.d.pend) { x.d.pend = true; delete x.d.apprBy; delete x.d.apprAt; } if (!o && over && (+x.d.amt || 0) > over) x.d.pend = true; }
  }
  // moving a map pin (lat / lng on an issue or a parking booking): the owner, plus people the owner approved (kv pinMove)
  const pinUps = upserts.filter(x => (x.c === 'issues' || x.c === 'park') && x.d);
  if (pinUps.length && !req.u.is_owner) {
    const pr = await kvGet(req.ws, 'pinMove'), okPin = Array.isArray(pr) && pr.includes(req.u.id);
    if (!okPin) {
      const old = new Map((await q('SELECT coll,id,data FROM records WHERE ws=$2 AND coll IN (\'issues\',\'park\') AND id=ANY($1)', [pinUps.map(x => x.id), req.ws])).rows.map(r => [r.coll + ':' + r.id, r.data]));
      for (const x of pinUps) { const o = old.get(x.c + ':' + x.id) || {}; ['lat', 'lng', 'llFor'].forEach(k => { if (o[k] === undefined) delete x.d[k]; else x.d[k] = o[k]; }); }
    }
  }
  // shop reviews: only the person who wrote a review can remove or change it
  const vendUps = upserts.filter(x => x.c === 'vend' && x.d);
  if (vendUps.length && !req.u.is_owner) {   // the owner may remove anything
    const old = new Map((await q("SELECT id,data FROM records WHERE ws=$2 AND coll='vend' AND id=ANY($1)", [vendUps.map(x => x.id), req.ws])).rows.map(r => [r.id, r.data]));
    for (const x of vendUps) {
      const was = (old.get(x.id) || {}).revs || [], now = Array.isArray(x.d.revs) ? x.d.revs.filter(r => r && typeof r === 'object') : [];
      const me = CIO.shown(req.u), keep = was.filter(r => r.by !== me);   // other people's reviews stay exactly as they were
      const mine = now.filter(r => !keep.some(k => k.id === r.id) && (r.by === me || !was.some(w => w.id === r.id)) ).map(r => ({ ...r, by: was.some(w => w.id === r.id) ? r.by : me }));
      x.d.revs = [...keep, ...mine].slice(0, 500);
    }
  }
  // in a workspace whose settings are locked, a settings change waits for the super-owner's approval (fleet data still applies at once)
  const wrow = await wsOf(req.ws), lockSet = !!(wrow && wrow.lock_set) && !isSuper(req.u);
  const setKv = lockSet ? kvKeys.filter(k => SETTING_KEYS.includes(k)) : [];
  const applyKv = kvKeys.filter(k => !setKv.includes(k));
  const oldAll = new Map();   // the records as they were, so the history can say which fields changed
  if (upserts.length && upserts.length <= 60) (await q('SELECT coll,id,data FROM records WHERE ws=$1 AND id=ANY($2)', [req.ws, upserts.map(x => x.id)])).rows.forEach(r => oldAll.set(r.coll + ':' + r.id, req.cio ? CIO.deep(req.cio, r.data) : r.data));
  const cl = await pool.connect();
  try {
    await cl.query('BEGIN');
    for (const x of upserts) {
      x.d.id = x.id;
      const was = mergedFrom.get(x);
      if (was) {   // a field-level save: look at the record again under a lock; if it changed since it was merged, merge again
        const row = (await cl.query('SELECT data FROM records WHERE ws=$1 AND coll=$2 AND id=$3 FOR UPDATE', [req.ws, x.c, x.id])).rows[0];
        if (row && canon(row.data) !== canon(was)) {
          const m = mergePatch(x, row.data, req.cio);
          if (!m) { await cl.query('ROLLBACK'); return res.status(409).json({ error: 'conflict', items: [{ c: x.c, id: x.id, cur: row.data }] }); }
          x.d = m;
        }
      }
      await cl.query(`INSERT INTO records(ws,coll,id,data,updated_by) VALUES($5,$1,$2,$3,$4) ON CONFLICT (ws,coll,id) DO UPDATE SET data=EXCLUDED.data, updated_at=now(), updated_by=EXCLUDED.updated_by`, [x.c, x.id, JSON.stringify(x.d), req.u.id, req.ws]);
    }
    for (const x of deletes) {   // a deleted record is kept in the Trash for 30 days, so it can be put back
      await cl.query("INSERT INTO trash(ws,coll,rid,data,deleted_by,via) SELECT ws,coll,id,data,$4,'site' FROM records WHERE ws=$3 AND coll=$1 AND id=$2", [x.c, x.id, req.ws, req.u.id]);
      await cl.query('DELETE FROM records WHERE ws=$3 AND coll=$1 AND id=$2', [x.c, x.id, req.ws]);
    }
    for (const k of applyKv) await cl.query(`INSERT INTO kv(ws,key,value,updated_by) VALUES($4,$1,$2,$3) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now(), updated_by=EXCLUDED.updated_by`, [k, JSON.stringify(kv[k]), req.u.id, req.ws]);
    for (const k of setKv) await cl.query(`INSERT INTO pending_settings(ws,key,value,by_user) VALUES($1,$2,$3,$4) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, by_user=EXCLUDED.by_user, at=now()`, [req.ws, k, JSON.stringify(kv[k]), req.u.id]);
    await cl.query('COMMIT');
  } catch (e) { await cl.query('ROLLBACK').catch(() => {}); throw e; } finally { cl.release(); }
  if (upserts.length || deletes.length || kvKeys.length) {
    const chg = {}; if (upserts.length <= 60) for (const x of upserts.slice(0, 50)) { const d = diffOf(oldAll.get(x.c + ':' + x.id), x.d); if (d === 'new' || d.length) chg[x.c + '/' + x.id] = d; }
    wsAudit(req, 'sync', null, { up: upserts.slice(0, 50).map(x => x.c + '/' + x.id), upN: upserts.length, del: deletes.slice(0, 50).map(x => x.c + '/' + x.id), delN: deletes.length, kv: applyKv, pend: setKv, chg });
  }
  {   // the Telegram bot of this workspace posts new issues / invoices to its groups
    const fresh = issueUps.filter(x => !had.has(x.id)).map(x => x.d), freshInv = [...invUps.filter(x => !hadInv.has(x.id) && !x.d.pend && !x.d.noTg), ...invUps.filter(x => hadInv.has(x.id) && (oldInv.get(x.id) || {}).pend && !x.d.pend && !x.d.noTg)].map(x => x.d);   // a waiting invoice goes to Telegram once approved
    const edited = invUps.filter(x => { const o = oldInv.get(x.id); return o && x.d.tgm; }), waiting = invUps.filter(x => !hadInv.has(x.id) && x.d.pend).map(x => x.d);   // a new invoice over the approval amount: the owner is asked on Telegram
    if (fresh.length || freshInv.length || edited.length || waiting.length) TG.botFor(req.ws).then(X => {
      if (fresh.length) TG.notifyNewIssues(fresh, X);
      if (freshInv.length) TG.notifyNewInvoices(freshInv, 'https://' + req.get('host'), X);
      if (waiting.length) TG.notifyPendingInvoices(waiting, 'https://' + req.get('host'), X);
      for (const x of edited) { const o = oldInv.get(x.id); TG.updateInvoice(x.d, 'https://' + req.get('host'), o, X).catch(() => {}); }
    }).catch(() => {});
  }
  res.json({ ok: true, pendingSettings: setKv.length ? setKv : undefined });
}));
TRASH.mount(app, { q, pool, auth, staff, wrap, limit, okId, COLLS, SECTION_COLLS, denyOf, allowedOf, loadAll, scopeState, wsAudit });   // /api/history, /api/trash
SEC.mount(app);   // /api/2fa/codes, /api/login/recover/*, /api/me/sessions, /api/usage, /api/client-error(s)

// ---------- workspaces: the super-owner creates company copies, enters them silently, and approves their settings ----------
const superOnly = (req, res, next) => isSuper(req.u) ? next() : res.status(403).json({ error: 'role' });
const okWs = s => typeof s === 'string' && /^[a-z0-9][a-z0-9-]{1,30}$/.test(s);
app.get('/api/ws', auth(), superOnly, wrap(async (req, res) => res.json(await wsContext(req) || { super: false })));
app.post('/api/ws', limit('wscreate', 20, 3600e3), auth(), superOnly, wrap(async (req, res) => {
  const b = req.body || {}, name = String(b.name || '').trim().slice(0, 80);
  const email = String(b.email || '').trim().toLowerCase().slice(0, 200), username = String(b.username || '').trim().toLowerCase(), oname = String(b.ownerName || '').trim().slice(0, 100) || name + ' owner';
  if (!name || !okMail(email) || !/^[a-z0-9._-]{3,30}$/.test(username)) return res.status(400).json({ error: 'bad' });
  const bad = C.passwordProblem(b.password, { email, username, name: oname }); if (bad) return res.status(400).json({ error: 'weak', why: bad });
  let id = (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24)) || 'ws'; if (!okWs(id)) id = 'ws';
  { const base = id; for (let n = 1; await wsOf(id); n++) { id = base + '-' + n; if (n > 999) return res.status(400).json({ error: 'id' }); } }   // a free workspace id from the name
  try {
    await q('INSERT INTO workspaces(id,name,lock_set,created_by) VALUES($1,$2,$3,$4)', [id, name, b.lockSet !== false, req.u.id]);
    await q('INSERT INTO users(id,email,username,name,role,is_owner,ws,pass_hash,must_change) VALUES($1,$2,$3,$4,\'admin\',TRUE,$5,$6,TRUE)', [C.uid(), email, username, oname, id, await C.hashPassword(b.password)]);
  } catch (e) { if (e.code === '23505') return res.status(409).json({ error: 'dupe' }); throw e; }
  audit(req.u.id, 'ws.create', id, { name, email }, req.ip);
  res.json({ ok: true, ws: id });
}));
app.patch('/api/ws/:id', auth(), superOnly, wrap(async (req, res) => {
  const w = await wsOf(req.params.id); if (!w || w.id === 'main') return res.status(404).json({ error: 'none' });
  const b = req.body || {}, name = b.name !== undefined ? String(b.name).trim().slice(0, 80) : w.name;
  const disabled = typeof b.disabled === 'boolean' ? b.disabled : w.disabled, lock = typeof b.lockSet === 'boolean' ? b.lockSet : w.lock_set;
  if (!name) return res.status(400).json({ error: 'bad' });
  await q('UPDATE workspaces SET name=$2, disabled=$3, lock_set=$4 WHERE id=$1', [w.id, name, disabled, lock]);
  if (disabled) await q('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE ws=$1)', [w.id]);
  audit(req.u.id, 'ws.update', w.id, { name, disabled, lock }, req.ip); res.json({ ok: true });
}));
app.delete('/api/ws/:id', limit('wsdel', 10, 3600e3), auth(), superOnly, wrap(async (req, res) => {
  const w = await wsOf(req.params.id); if (!w || w.id === 'main') return res.status(400).json({ error: 'main' });
  if (String((req.body || {}).confirm || '') !== w.name) return res.status(400).json({ error: 'confirm' });   // the super-owner retypes the name
  const files = (await q('SELECT id FROM files WHERE ws=$1', [w.id])).rows;
  const cl = await pool.connect();
  try { await cl.query('BEGIN');
    for (const t of ['records', 'kv', 'files', 'invites', 'audit', 'pending_settings', 'tg_msgs']) await cl.query(`DELETE FROM ${t} WHERE ws=$1`, [w.id]);
    await cl.query('DELETE FROM users WHERE ws=$1', [w.id]);   // sessions cascade
    await cl.query('DELETE FROM workspaces WHERE id=$1', [w.id]);
    await cl.query('COMMIT');
  } catch (e) { await cl.query('ROLLBACK').catch(() => {}); cl.release(); throw e; } cl.release();
  for (const f of files) { try { fs.unlinkSync(path.join(DATA_DIR, f.id)); } catch {} }
  await q('UPDATE sessions SET act_ws=NULL WHERE act_ws=$1', [w.id]);
  audit(req.u.id, 'ws.delete', w.id, { name: w.name }, req.ip); res.json({ ok: true });
}));
// enter a workspace silently (or go back to main). The super-owner is invisible inside it.
app.post('/api/ws/enter', auth(), superOnly, wrap(async (req, res) => {
  const id = String((req.body || {}).ws || 'main');
  if (id !== 'main') { const w = await wsOf(id); if (!w || w.disabled) return res.status(404).json({ error: 'none' }); }
  await q('UPDATE sessions SET act_ws=$2 WHERE token_hash=$1', [req.sh, id === 'main' ? null : id]);
  audit(req.u.id, 'ws.enter', id, null, req.ip); res.json({ ok: true, ws: id });
}));
app.post('/api/ws/leave', auth(), superOnly, wrap(async (req, res) => { await q('UPDATE sessions SET act_ws=NULL WHERE token_hash=$1', [req.sh]); res.json({ ok: true }); }));
// settings changes from the workspaces waiting for approval
app.get('/api/ws/pending', auth(), superOnly, wrap(async (req, res) => {
  const r = await q("SELECT p.ws,p.key,p.value,p.at,w.name AS ws_name,u.name AS by_name FROM pending_settings p JOIN workspaces w ON w.id=p.ws LEFT JOIN users u ON u.id=p.by_user WHERE p.ws<>'main' ORDER BY p.at DESC");
  res.json({ rows: r.rows });
}));
app.post('/api/ws/pending/:act', limit('wspend', 120, 60e3), auth(), superOnly, wrap(async (req, res) => {
  const b = req.body || {}, ws = String(b.ws || ''), key = String(b.key || ''), act = req.params.act;
  const p = (await q('SELECT * FROM pending_settings WHERE ws=$1 AND key=$2', [ws, key])).rows[0]; if (!p) return res.status(404).json({ error: 'none' });
  if (act === 'approve') { await saveKv(ws, key, p.value, req.u.id); audit(req.u.id, 'ws.setting.approve', ws, { key }, req.ip); }
  else if (act === 'reject') audit(req.u.id, 'ws.setting.reject', ws, { key }, req.ip);
  else return res.status(400).json({ error: 'bad' });
  await q('DELETE FROM pending_settings WHERE ws=$1 AND key=$2', [ws, key]); res.json({ ok: true });
}));

app.get('/api/audit', auth(), ownerOnly, wrap(async (req, res) => {
  const r = await q('SELECT a.id,a.at,a.action,a.target,a.detail,a.ip,u.email AS who, u.name AS wname FROM audit a LEFT JOIN users u ON u.id=a.user_id WHERE a.ws=$1 ORDER BY a.id DESC LIMIT 3000', [req.ws]); res.json({ rows: r.rows });
}));

// ---------- files (stored on the Railway volume) ----------
const MAGIC = { 'application/pdf': b => b.slice(0, 5).toString() === '%PDF-', 'image/jpeg': b => b[0] === 0xff && b[1] === 0xd8, 'image/png': b => b.slice(1, 4).toString() === 'PNG' };
app.post('/api/files', auth(), staff, express.raw({ type: Object.keys(MAGIC), limit: '20mb' }), wrap(async (req, res) => {
  const mime = (req.headers['content-type'] || '').split(';')[0];
  if (!MAGIC[mime] || !Buffer.isBuffer(req.body) || !req.body.length || !MAGIC[mime](req.body)) return res.status(400).json({ error: 'type' });
  const id = C.uid(); fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, id), req.body, { mode: 0o600 });
  const name = decodeURIComponent(String(req.headers['x-filename'] || 'file')).replace(/[^\w.\- ]/g, '_').slice(0, 120);
  await q('INSERT INTO files(id,name,mime,size,path,uploaded_by,ws) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, name, mime, req.body.length, id, req.u.id, req.ws]);
  wsAudit(req, 'file.upload', id, { name, size: req.body.length }); res.json({ id, name });
}));
app.get('/api/files/:id', auth(), wrap(async (req, res) => {
  if (!okId(req.params.id)) return res.status(404).end();
  const f = (await q('SELECT * FROM files WHERE id=$1 AND ws=$2', [req.params.id, req.ws])).rows[0]; if (!f) return res.status(404).end();
  res.setHeader('Content-Type', f.mime); res.setHeader('Content-Disposition', `inline; filename="${f.name.replace(/"/g, '')}"`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  // a file never changes (a new upload gets a new id): the browser may keep it, and a video can be played in parts (Range) instead of downloading it all again
  res.setHeader('Cache-Control', 'private, max-age=2592000, immutable');
  res.sendFile(path.resolve(DATA_DIR, f.path), { cacheControl: false, acceptRanges: true, lastModified: true, dotfiles: 'allow' }, e => { if (e && !res.headersSent) res.status(404).end(); });
}));


// ---------- Telegram ----------
app.post('/tg/hook', express.json({ limit: '1mb' }), (req, res) => { if (!TG.verify(req)) return res.sendStatus(403); res.sendStatus(200); TG.handleUpdate(req.body); });
// each workspace's own bot posts to /tg/hook/<ws>
app.post('/tg/hook/:ws', express.json({ limit: '1mb' }), async (req, res) => {
  if (!/^[a-z0-9][a-z0-9_-]{0,40}$/.test(req.params.ws) || req.params.ws === 'main') return res.sendStatus(404);
  let X; try { X = await TG.botFor(req.params.ws); } catch { return res.sendStatus(404); }
  if (!X || !TG.verify(X, req)) return res.sendStatus(403);
  res.sendStatus(200); TG.handleUpdate(X, req.body);
});
const KML_CACHE = new Map();
const unxml = x => String(x || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
function parseKml(x) {
  x = String(x); const out = [], sty = {};
  const abgr = c => { const m = String(c || '').trim().match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i); return m ? '#' + m[4] + m[3] + m[2] : ''; };
  (x.match(/<Style\b[\s\S]*?<\/Style>/g) || []).forEach(b => { const id = (b.match(/<Style[^>]*\bid="([^"]+)"/) || [])[1], col = (b.match(/<IconStyle>[\s\S]*?<color>([^<]+)<\/color>/) || [])[1]; if (id && abgr(col)) sty[id] = abgr(col); });
  (x.match(/<StyleMap\b[\s\S]*?<\/StyleMap>/g) || []).forEach(b => { const id = (b.match(/<StyleMap[^>]*\bid="([^"]+)"/) || [])[1], n = (b.match(/<key>normal<\/key>\s*<styleUrl>#?([^<]+)<\/styleUrl>/) || [])[1]; if (id && n && sty[n]) sty[id] = sty[n]; });
  (x.match(/<Placemark[\s\S]*?<\/Placemark>/g) || []).forEach(b => {
    const g = b.match(/<Point>[\s\S]*?<coordinates>\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)/); if (!g) return;
    const nm = unxml((b.match(/<name>([\s\S]*?)<\/name>/) || [])[1]).trim();
    const ds = unxml((b.match(/<description>([\s\S]*?)<\/description>/) || [])[1]).replace(/<br\s*\/?>/gi, ' · ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    const note = ds.split(' · ').map(x => x.trim()).filter(x => x && !/^(shop name|info|longitude|latitude|name)\s*:?\s*$/i.test(x)).join(' · ');
    const su = (b.match(/<styleUrl>#?([^<]+)<\/styleUrl>/) || [])[1] || '', hx = su.match(/-([0-9A-Fa-f]{6})(?:-[a-z]+)?$/);
    const c = hx ? '#' + hx[1].toLowerCase() : (sty[su] || '');
    const raw = unxml((b.match(/<description>([\s\S]*?)<\/description>/) || [])[1]), im = (raw.match(/<img[^>]+src=["']([^"']+)["']/i) || b.match(/<gx:Carousel[\s\S]*?<gx:imageUrl>([^<]+)<\/gx:imageUrl>/) || b.match(/gx_media_links[\s\S]*?<value>([^<\s]+)/) || [])[1] || '';
    if (nm) out.push({ name: nm.slice(0, 120), lat: +g[2], lng: +g[1], note: note.slice(0, 160), c, img: /^https:\/\//.test(im) ? im.slice(0, 300) : '' });
  });
  return out;
}
/* Shops added by hand (not in the Google My Map). Merged into /api/mymap so they count as map shops. */
const MX_KEY = 'mapExtra';
const mxGet = async ws => { const r = (await q("SELECT value FROM kv WHERE ws=$2 AND key=$1", [MX_KEY, ws])).rows[0]; return Array.isArray(r && r.value) ? r.value : []; };
const mxPlace = e => ({ id: e.id, name: e.name, lat: e.lat, lng: e.lng, note: e.note || '', c: '#2563eb', img: '', own: 1, a: e.a || '', p: e.p || '', w: e.w || '', n: e.n || '' });
const mxClean = b => {
  const s = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
  const name = s(b.name, 120), lat = +b.lat, lng = +b.lng;
  if (!name || !isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const a = s(b.addr, 160), p = s(b.phone, 40), w = s(b.web, 120), n = s(b.notes, 200);
  return { name, lat, lng, a, p, w, n, note: [a, w, p, n].filter(Boolean).join(' · ') };
};
const mxGuard = wrap(async (req, res, next) => { if ((await denyOf(req.u)).includes('vendors')) return res.status(403).json({ error: 'role' }); next(); });
app.get('/api/mymap', auth(), staff, wrap(async (req, res, next) => {
  const oj = res.json.bind(res);
  res.json = async o => { try { const ex = await mxGet(req.ws); o = { ...(o || {}), places: [...((o && o.places) || []), ...ex.map(mxPlace)] }; } catch (e) {} return oj(o); };
  next();
}));
app.post('/api/mapshop', auth(), staff, mxGuard, wrap(async (req, res) => {
  const o = mxClean(req.body || {}); if (!o) return res.status(400).json({ error: 'bad' });
  const l = await mxGet(req.ws); if (l.length >= 1000) return res.status(400).json({ error: 'full' });
  o.id = 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); l.push(o); await saveKv(req.ws, MX_KEY, l, req.u.id); res.json({ place: mxPlace(o) });
}));
app.put('/api/mapshop/:id', auth(), staff, mxGuard, wrap(async (req, res) => {
  const o = mxClean(req.body || {}); if (!o) return res.status(400).json({ error: 'bad' });
  const l = await mxGet(req.ws), i = l.findIndex(x => x.id === req.params.id); if (i < 0) return res.status(404).json({ error: 'nf' });
  o.id = l[i].id; l[i] = o; await saveKv(req.ws, MX_KEY, l, req.u.id); res.json({ place: mxPlace(o) });
}));
app.delete('/api/mapshop/:id', auth(), staff, need('admin','member'), (req, res, next) => req.u.is_owner ? next() : res.status(403).json({ error: 'owner' }), mxGuard, wrap(async (req, res) => {
  const l = await mxGet(req.ws), n = l.filter(x => x.id !== req.params.id); if (n.length === l.length) return res.status(404).json({ error: 'nf' });
  await saveKv(req.ws, MX_KEY, n, req.u.id); res.json({ ok: 1 });
}));
app.get('/api/mymap', auth(), staff, wrap(async (req, res) => {
  const r = (await q("SELECT value FROM kv WHERE ws=$1 AND key='myMap'", [req.ws])).rows[0], mid = r && typeof r.value === 'string' ? r.value : '';
  if (!/^[A-Za-z0-9_-]{10,}$/.test(mid)) return res.json({ places: [] });
  const c = KML_CACHE.get(mid); if (c && Date.now() - c.t < 600000) return res.json({ places: c.p });
  try {
    const f = await fetch('https://www.google.com/maps/d/kml?mid=' + encodeURIComponent(mid) + '&forcekml=1', { redirect: 'follow' });
    if (!f.ok) return res.json({ places: c ? c.p : [], error: 'google' });
    const p = parseKml(await f.text()).slice(0, 3000); KML_CACHE.set(mid, { t: Date.now(), p }); res.json({ places: p });
  } catch (e) { res.json({ places: c ? c.p : [], error: 'net' }); }
}));

/* free geocoding (OpenStreetMap Nominatim) and driving ETA (OSRM public router) — no keys */
const GEO_CACHE = new Map();
/* Address search: OpenStreetMap often misses suite/unit numbers or an exact house number,
   so try the full text first and then progressively simpler versions of the same address. */
const geoOne = async q => {
  const f = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&q=' + encodeURIComponent(q), { headers: { 'User-Agent': 'TOPGFLEET/1.0 (fleet control)', 'Accept-Language': 'en' } });
  const j = f.ok ? await f.json() : [];
  return j && j[0] ? { lat: +j[0].lat, lng: +j[0].lon, label: String(j[0].display_name || q).slice(0, 140) } : null;
};
/* Esri World Geocoder: puts a street address on the building itself (rooftop), where OpenStreetMap
   often only guesses a point along the street from the house-number range. Used first for full addresses. */
const geoEsri = async q => {
  const u = 'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?f=json&maxLocations=1&locationType=rooftop&outFields=Addr_type&SingleLine=' + encodeURIComponent(q);
  const ac = new AbortController(), tm = setTimeout(() => ac.abort(), 6000);
  try {
    const f = await fetch(u, { signal: ac.signal, headers: { 'User-Agent': 'TOPGFLEET/1.0 (fleet control)' } }); if (!f.ok) return null;
    const c = ((await f.json()).candidates || [])[0], ty = c && c.attributes && c.attributes.Addr_type;
    return c && c.location && c.score >= 90 && /^(PointAddress|Subaddress|StreetAddress|StreetAddressExt)$/.test(ty || '') ? { lat: +c.location.y, lng: +c.location.x, label: String(c.address || q).slice(0, 140), exact: ty !== 'StreetAddress' && ty !== 'StreetAddressExt' } : null;
  } catch (e) { return null; } finally { clearTimeout(tm); }
};
const geoVariants = qs => {
  const out = [qs];
  const noCountry = qs.replace(/,?\s*(united states( of america)?|usa|us)\s*$/i, '').trim();
  const noUnit = noCountry.replace(/,?\s*\b(?:ste|suite|unit|apt|apartment|bldg|building|fl|floor|rm|room|lot|space|spc|dock|door)\b\.?\s*#?\s*[\w-]+/ig, '').replace(/,?\s*#\s*[\w-]+/g, '').replace(/\s{2,}/g, ' ').replace(/\s+,/g, ',').trim();
  const noNum = noUnit.replace(/^\s*\d+[\w-]*\s+/, '').trim();
  [noCountry, noUnit].forEach(v => { if (v && !out.includes(v)) out.push(v); });
  const m = noUnit.match(/,\s*([^,]+,\s*[A-Za-z]{2}\s*\d{5})(?:-\d{4})?\s*$/) || noUnit.match(/,\s*([^,]+,\s*[A-Za-z]{2})\s*$/);
  if (noNum && noNum !== noUnit && !out.includes(noNum)) out.push({ q: noNum, approx: 1 });
  if (m) out.push({ q: m[1].trim(), approx: 1 });
  return out;
};
// a short Google Maps link -> its long address (name + position), followed on the server
app.get('/api/geo/resolve', limit('geoR', 30, 60e3), auth(), staff, wrap(async (req, res) => {
  const url = await require('./lib/shortlink').resolve(String(req.query.u || '').slice(0, 300), (u, o) => fetch(u, o));
  url ? res.json({ url }) : res.status(422).json({ error: 'link' });
}));
app.get('/api/geo', limit('geo', 60, 60e3), auth(), staff, wrap(async (req, res) => {
  const qs = String(req.query.q || '').trim().slice(0, 200); if (!qs) return res.json({});
  const ck = qs.toLowerCase(), c = GEO_CACHE.get(ck); if (c) return res.json(c);
  try {
    let o = {}, tried = 0;
    if (/\d/.test(qs)) { const e = await geoEsri(qs); if (e) o = e; }   // a house number: try the rooftop point first
    if (o.lat == null) for (const v of geoVariants(qs)) {
      const q = typeof v == 'string' ? v : v.q; if (tried++) await new Promise(r => setTimeout(r, 1100));
      const r = await geoOne(q);
      if (r) { o = typeof v == 'string' ? r : { ...r, label: (qs.length < 100 ? qs : r.label) + ' (≈ ' + q + ')', approx: 1 }; break; }
    }
    if (o.lat != null) { if (GEO_CACHE.size > 2000) GEO_CACHE.clear(); GEO_CACHE.set(ck, o); }
    res.json(o);
  } catch (e) { res.json({ error: 'net' }); }
}));
/* ZIP code area (US Census ZCTA boundary, free, no key). Falls back to OpenStreetMap, then to a rough circle. */
const ZIP_CACHE = new Map();
const ZCTA_URLS = [
  'https://tigerweb.geo.census.gov/arcgis/rest/services/Generalized_TAB2020/PUMA_TAD_TAZ_UGA_ZCTA/MapServer/1/query',
  'https://tigerweb.geo.census.gov/arcgis/rest/services/Census2020/PUMA_TAD_TAZ_UGA_ZCTA/MapServer/2/query',
  'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/PUMA_TAD_TAZ_UGA_ZCTA/MapServer/2/query'
];
const ringsFromGeo = g => {
  if (!g) return [];
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  const out = polys.map(p => p[0]).filter(r => r && r.length > 3).sort((a, b) => b.length - a.length).slice(0, 6);
  return out.map(r => { const step = Math.max(1, Math.ceil(r.length / 500)); const o = []; for (let i = 0; i < r.length; i += step) o.push([+(+r[i][1]).toFixed(5), +(+r[i][0]).toFixed(5)]); return o; });
};
const ringCenter = rings => { let a = 0, b = 0, n = 0; (rings[0] || []).forEach(p => { a += p[0]; b += p[1]; n++; }); return n ? { lat: a / n, lng: b / n } : null; };
app.get('/api/zip', limit('zip', 40, 60e3), auth(), staff, wrap(async (req, res) => {
  const z = String(req.query.z || '').trim(); if (!/^\d{5}$/.test(z)) return res.status(400).json({ error: 'bad' });
  const c = ZIP_CACHE.get(z); if (c) return res.json(c);
  let rings = [], src = '';
  for (const u of ZCTA_URLS) {
    try {
      const f = await fetch(u + '?where=' + encodeURIComponent("ZCTA5='" + z + "'") + '&outFields=ZCTA5&outSR=4326&returnGeometry=true&geometryPrecision=5&maxAllowableOffset=0.0004&f=geojson', { headers: { 'User-Agent': 'TOPGFLEET/1.0' } });
      if (!f.ok) continue; const j = await f.json();
      const g = j && j.features && j.features[0] && j.features[0].geometry; rings = ringsFromGeo(g);
      if (rings.length) { src = 'census'; break; }
    } catch (e) {}
  }
  let ctr = rings.length ? ringCenter(rings) : null;
  if (!rings.length) {
    try {
      const f = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us&polygon_geojson=1&postalcode=' + z, { headers: { 'User-Agent': 'TOPGFLEET/1.0 (fleet control)', 'Accept-Language': 'en' } });
      const j = f.ok ? await f.json() : [];
      if (j && j[0]) {
        ctr = { lat: +j[0].lat, lng: +j[0].lon }; rings = ringsFromGeo(j[0].geojson); src = rings.length ? 'osm' : '';
        if (!rings.length) { const R = 0.03, pts = []; for (let i = 0; i < 36; i++) { const a = i * Math.PI / 18; pts.push([+(ctr.lat + R * Math.sin(a)).toFixed(5), +(ctr.lng + R * Math.cos(a) / Math.cos(ctr.lat * Math.PI / 180)).toFixed(5)]); } rings = [pts]; src = 'approx'; }
      }
    } catch (e) { return res.json({ error: 'net' }); }
  }
  if (!rings.length || !ctr) return res.json({});
  const o = { zip: z, lat: ctr.lat, lng: ctr.lng, rings, src };
  if (ZIP_CACHE.size > 500) ZIP_CACHE.clear(); ZIP_CACHE.set(z, o); res.json(o);
}));
const ETA_CACHE = new Map();
const stepText = st => {
  const m = st.maneuver || {}, nm = st.name ? ' onto ' + st.name : '', ty = m.type, md = m.modifier ? m.modifier.replace('slight ', 'slight ') : '';
  if (ty === 'depart') return 'Head ' + (m.bearing_after != null ? ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round(m.bearing_after / 45) % 8] : '') + (st.name ? ' on ' + st.name : '');
  if (ty === 'arrive') return 'Arrive at destination' + (md ? ' on the ' + md : '');
  if (ty === 'roundabout' || ty === 'rotary') return 'At the roundabout take exit ' + (m.exit || '') + nm;
  if (ty === 'merge') return 'Merge ' + md + nm;
  if (ty === 'on ramp') return 'Take the ramp ' + md + nm;
  if (ty === 'off ramp') return 'Take the exit ' + md + nm;
  if (ty === 'fork') return 'Keep ' + md + nm;
  if (ty === 'continue' || ty === 'new name' || md === 'straight') return 'Continue' + (st.name ? ' on ' + st.name : '');
  return 'Turn ' + md + nm;
};
app.get('/api/eta', limit('eta', 60, 60e3), auth(), staff, wrap(async (req, res) => {
  const p = s => { const m = String(s || '').match(/^(-?\d{1,3}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/); return m ? [+m[1], +m[2]] : null; };
  const a = p(req.query.a), b = p(req.query.b); if (!a || !b) return res.status(400).json({ error: 'bad' });
  const full = req.query.full === '1', ck = a + '|' + b + '|' + full, c = ETA_CACHE.get(ck); if (c && Date.now() - c.t < 600000) return res.json(c.v);
  try {
    const qs = full ? '?overview=full&geometries=geojson&steps=true&alternatives=true' : '?overview=false';
    const f = await fetch(`https://router.project-osrm.org/route/v1/driving/${a[1]},${a[0]};${b[1]},${b[0]}` + qs, { headers: { 'User-Agent': 'TOPGFLEET/1.0 (fleet control)' } });
    const j = f.ok ? await f.json() : null, rs = j && j.routes;
    if (!rs || !rs[0]) return res.json({ error: 'noroute' });
    const one = r => {
      const o = { mi: Math.round(r.distance / 1609.344 * 10) / 10, min: Math.round(r.duration / 60) };
      if (full) {
        const co = (r.geometry && r.geometry.coordinates) || [], k = Math.max(1, Math.ceil(co.length / 700));
        o.line = co.filter((_, i) => i % k === 0 || i === co.length - 1).map(x => [Math.round(x[1] * 1e5) / 1e5, Math.round(x[0] * 1e5) / 1e5]);
        o.steps = [].concat(...(r.legs || []).map(l => (l.steps || []).map(st => ({ t: stepText(st), mi: Math.round(st.distance / 1609.344 * 10) / 10 })))).slice(0, 150);
      }
      return o;
    };
    const v = full ? { routes: rs.slice(0, 3).map(one) } : one(rs[0]);
    if (ETA_CACHE.size > 500) ETA_CACHE.clear(); ETA_CACHE.set(ck, { t: Date.now(), v }); res.json(v);
  } catch (e) { res.json({ error: 'net' }); }
}));

/* free place labels + "search along the route" (OpenStreetMap Overpass) — no keys */
const OP_CACHE = new Map(), OP_HOSTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
async function overpass(ql) {
  const ck = ql, c = OP_CACHE.get(ck); if (c && Date.now() - c.t < 900000) return c.v;
  const ac = new AbortController(), tm = setTimeout(() => ac.abort(), 40000);
  try {
    for (const host of OP_HOSTS) {
      try {
        const f = await fetch(host, { method: 'POST', signal: ac.signal, headers: { 'User-Agent': 'TOPGFLEET/1.0 (fleet control)', 'Accept': 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(ql) });
        if (!f.ok) continue; const j = await f.json(); if (!j || !Array.isArray(j.elements)) continue; const v = j.elements;
        if (OP_CACHE.size > 300) OP_CACHE.clear(); OP_CACHE.set(ck, { t: Date.now(), v }); return v;
      } catch (e) { if (ac.signal.aborted) break; }
    }
    return null;
  } finally { clearTimeout(tm); }
}
const bboxOf = req => { const b = ['s', 'w', 'n', 'e'].map(k => +req.query[k]); return b.every(x => isFinite(x)) && b[0] < b[2] && b[1] < b[3] && b[0] >= -85 && b[2] <= 85 ? b : null; };
app.get('/api/places', limit('places', 90, 60e3), auth(), staff, wrap(async (req, res) => {
  const b = bboxOf(req); if (!b) return res.status(400).json({ error: 'bad' });
  const z = Math.max(0, Math.min(19, +req.query.z || 5)), r = x => Math.round(x * 20) / 20, bb = [b[0] - .05, b[1] - .05, b[2] + .05, b[3] + .05].map(r).join(',');
  const pop = z <= 6 ? '["population"~"^[0-9]{6,}$"]' : z <= 9 ? '["population"~"^[0-9]{5,}$"]' : '';
  const ty = z <= 9 ? 'city|town' : 'city|town|village';
  const el = await overpass(`[out:json][timeout:25];node["place"~"^(${ty})$"]["name"]${pop}(${bb});out 500;`);
  if (!el) return res.json({ error: 'net', items: [] });
  const items = el.filter(e => e.tags && e.tags.name && e.lat != null).map(e => ({ n: String(e.tags.name).slice(0, 60), lat: e.lat, lng: e.lon, p: parseInt(e.tags.population, 10) || 0, k: e.tags.place }))
    .sort((a, c) => c.p - a.p).slice(0, 250);
  res.json({ items });
}));
const reEsc = x => x.replace(/[.*+?^${}()|[\]\\"]/g, '\\$&');
const BRANDS = { ta: "Travel ?Centers? of America|^TA( |$)|^TA Travel", love: "Love'?s", loves: "Love'?s", "love's": "Love'?s", pilot: 'Pilot', flying: 'Flying J', petro: 'Petro', speedway: 'Speedway', sapp: 'Sapp Bros', buckees: "Buc-?ee'?s", cat: 'CAT Scale', scale: 'Scale' };
function alongQL(q, bb) {
  const w = q.toLowerCase().replace(/[^a-z0-9' -]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 5), st = [], B = `(${bb})`;
  const has = re => w.some(x => re.test(x)), rest = [];
  for (const x of w) { if (BRANDS[x]) st.push(`nwr["name"~"${BRANDS[x]}",i]${B};`); else rest.push(x); }
  if (has(/^(repair|repairs|mechanic|shop|service|garage)$/) || (has(/^truck$/) && has(/^(repair|service|shop)$/))) { st.push(`nwr["shop"="truck_repair"]${B};`, `nwr["shop"="car_repair"]["name"~"truck|diesel|trailer|fleet|heavy|semi",i]${B};`, `nwr["name"~"truck (repair|service)|diesel (repair|service)|mobile (truck|diesel)|trailer repair",i]${B};`); }
  else if (has(/^(tire|tires|tyre)$/)) st.push(`nwr["shop"="tyres"]${B};`, `nwr["name"~"tire",i]${B};`);
  else if (has(/^(stop|stops|fuel|gas|diesel|petrol)$/) || (has(/^truck$/) && has(/^stops?$/))) st.push(`nwr["amenity"="fuel"]["hgv"="yes"]${B};`, `nwr["amenity"="fuel"]["name"~"Travel ?Cent|Love|Pilot|Flying J|Petro|truck",i]${B};`, ...(has(/^(gas|fuel|diesel|petrol)$/) ? [`nwr["amenity"="fuel"]${B};`] : []));
  else if (has(/^(wash)$/)) st.push(`nwr["name"~"truck wash|blue beacon",i]${B};`);
  else if (has(/^(parking|rest)$/)) st.push(`nwr["amenity"="parking"]["hgv"~"yes|designated"]${B};`, `nwr["highway"="rest_area"]${B};`);
  else if (rest.length && !st.length) st.push(`nwr["name"~"${reEsc(rest.join(' '))}",i]${B};`);
  return st.length ? `[out:json][timeout:25];(${st.join('')});out center 400;` : null;
}
app.get('/api/along', limit('along', 30, 60e3), auth(), staff, wrap(async (req, res) => {
  const b = bboxOf(req), q = String(req.query.q || '').trim().slice(0, 60); if (!b || !q) return res.status(400).json({ error: 'bad' });
  const ql = alongQL(q, b.map(x => Math.round(x * 100) / 100).join(',')); if (!ql) return res.json({ items: [] });
  const el = await overpass(ql); if (!el) return res.json({ error: 'net', items: [] });
  const items = el.map(e => { const t = e.tags || {}, la = e.lat != null ? e.lat : e.center && e.center.lat, ln = e.lon != null ? e.lon : e.center && e.center.lon; if (la == null || !t.name) return null;
    const a = [[t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' '), t['addr:city'], t['addr:state']].filter(Boolean).join(', ');
    return { name: String(t.name).slice(0, 80), lat: la, lng: ln, addr: a.slice(0, 120), phone: String(t.phone || t['contact:phone'] || '').slice(0, 30), web: String(t.website || t['contact:website'] || '').slice(0, 120) }; }).filter(Boolean).slice(0, 400);
  res.json({ items });
}));

const CATS = { truck_repair: 'Truck repair shop', car_repair: 'Auto repair shop', tyres: 'Tire shop', fuel: 'Gas station', parking: 'Parking', car_wash: 'Car wash', restaurant: 'Restaurant', fast_food: 'Fast food', motel: 'Motel', hotel: 'Hotel', rest_area: 'Rest area', towing: 'Towing service' };
/* Names of shops, offices and buildings plus house numbers for close-up zoom (OpenStreetMap), so the map reads like a street map */
app.get('/api/poi', limit('poi', 40, 60e3), auth(), staff, wrap(async (req, res) => {
  const b = bboxOf(req); if (!b || b[2] - b[0] > .04 || b[3] - b[1] > .06) return res.status(400).json({ error: 'bad' });
  const r = x => Math.round(x * 1000) / 1000, bb = [b[0], b[1], b[2], b[3]].map(r).join(',');
  const el = await overpass(`[out:json][timeout:25];(nwr["name"]["shop"](${bb});nwr["name"]["amenity"](${bb});nwr["name"]["office"](${bb});nwr["name"]["craft"](${bb});nwr["name"]["industrial"](${bb});nwr["name"]["tourism"](${bb});nwr["name"]["leisure"](${bb});nwr["name"]["building"](${bb});nwr["addr:housenumber"]["building"](${bb}););out center tags 900;`);
  if (!el) return res.json({ error: 'net', items: [] });
  const items = [];
  for (const e of el) {
    const t = e.tags || {}, la = e.lat != null ? e.lat : e.center && e.center.lat, lo = e.lon != null ? e.lon : e.center && e.center.lon; if (la == null) continue;
    const k = t.shop ? 'shop' : t.amenity ? 'amenity' : t.office ? 'office' : t.craft ? 'craft' : t.industrial ? 'industrial' : t.tourism ? 'tourism' : t.leisure ? 'leisure' : 'building';
    const n = String(t.name || '').slice(0, 50), h = String(t['addr:housenumber'] || '').slice(0, 10);
    if (!n && !h) continue; if (n && /^(yes|no)$/i.test(n)) continue;
    items.push({ n, h, la: +la.toFixed(6), lo: +lo.toFixed(6), k, v: String(t.amenity || t.shop || '').slice(0, 20) });
  }
  res.json({ items });
}));
app.get('/api/placeinfo', limit('pinfo', 60, 60e3), auth(), staff, wrap(async (req, res) => {
  const la = +req.query.lat, ln = +req.query.lng, nm = String(req.query.name || '').slice(0, 100).toLowerCase();
  if (!isFinite(la) || !isFinite(ln) || Math.abs(la) > 85 || Math.abs(ln) > 180) return res.status(400).json({ error: 'bad' });
  const el = await overpass(`[out:json][timeout:20];nwr(around:150,${la.toFixed(5)},${ln.toFixed(5)})["name"];out center tags 40;`);
  if (!el) return res.json({ error: 'net' });
  const tok = nm.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length > 2), score = e => { const n = String(e.tags.name || '').toLowerCase(); let k = 0; for (const w of tok) if (n.includes(w)) k++; if (n && nm && (n === nm || nm.includes(n) || n.includes(nm))) k += 5; return k; };
  let best = null, bs = 0; for (const e of el) { if (!e.tags) continue; const k = score(e); if (k > bs) { bs = k; best = e; } }
  if (!best || bs < 1) return res.json({ found: false });
  const t = best.tags, cat = CATS[t.shop] || CATS[t.amenity] || CATS[t.craft] || CATS[t.tourism] || CATS[t.highway] || (t.shop || t.amenity || '').replace(/_/g, ' ');
  const a = [[t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' '), t['addr:city'], t['addr:state'], t['addr:postcode']].filter(Boolean).join(', ');
  res.json({ found: true, cat: cat.charAt(0).toUpperCase() + cat.slice(1), phone: String(t.phone || t['contact:phone'] || '').slice(0, 40), web: String(t.website || t['contact:website'] || '').slice(0, 160), hours: String(t.opening_hours || '').slice(0, 200), addr: a.slice(0, 160) });
}));
app.get('/api/tg/info', auth(), staff, wrap(async (req, res) => {
  const X = await TG.botFor(req.ws), i = await TG.info(X), mine = (await q('SELECT chat_id,digest FROM tg_chats WHERE user_id=$1', [req.u.id])).rows;
  res.json({ enabled: i.enabled, bot: i.bot || null, webhook: (await canInt(req.u)) ? i.webhook : undefined, linked: mine.length > 0, digest: mine.length ? mine[0].digest : null, ai: req.u.is_owner ? !!process.env.ANTHROPIC_API_KEY : undefined, canToken: req.ws !== 'main' });
}));
// a workspace (other than main) sets its own bot token; the token is sealed and never leaves the server
app.post('/api/tg/bot', limit('tgbot', 20, 10 * 60e3), auth(), ownerOnly, intOk, wrap(async (req, res) => {
  if (req.ws === 'main') return res.status(400).json({ error: 'main' });   // the main bot uses the deployment's env token
  const token = String((req.body || {}).token || '').trim();
  if (!token) { await q("DELETE FROM kv WHERE ws=$1 AND key='tgbot'", [req.ws]); await TG.reloadBot(req.ws, 'https://' + req.get('host')); wsAudit(req, 'tg.bot.clear', null, {}); return res.json({ ok: true, cleared: true }); }
  if (!/^\d{6,}:[A-Za-z0-9_-]{30,}$/.test(token)) return res.status(400).json({ error: 'bad' });
  const secret = C.token();
  await saveKv(req.ws, 'tgbot', { token: C.seal(token), secret, by: req.u.id, at: new Date().toISOString() }, req.u.id);
  const X = await TG.reloadBot(req.ws, 'https://' + req.get('host')); const b = await TG.me(X);
  if (!b) { await q("DELETE FROM kv WHERE ws=$1 AND key='tgbot'", [req.ws]); await TG.reloadBot(req.ws, 'https://' + req.get('host')); return res.status(400).json({ error: 'token' }); }
  wsAudit(req, 'tg.bot.set', null, { bot: b.username }); res.json({ ok: true, bot: b.username });
}));
app.post('/api/tg/code', limit('tgcode', 20, 10 * 60e3), auth(), staff, wrap(async (req, res) => {
  const X = await TG.botFor(req.ws); if (!TG.enabled(X)) return res.status(503).json({ error: 'off' }); const b = await TG.me(X); if (!b) return res.status(503).json({ error: 'off' });
  const code = await TG.linkCode(req.u.id); res.json({ code, bot: b.username, link: `https://t.me/${b.username}?start=${code}`, minutes: 10 });
}));
app.post('/api/tg/unlink', auth(), staff, wrap(async (req, res) => { await q('DELETE FROM tg_chats WHERE user_id=$1', [req.u.id]); res.json({ ok: true }); }));
app.post('/api/tg/digest', auth(), staff, wrap(async (req, res) => { await q('UPDATE tg_chats SET digest=$2 WHERE user_id=$1', [req.u.id, !!(req.body || {}).on]); res.json({ ok: true }); }));
app.post('/api/tg/reconnect', limit('tgre', 10, 10 * 60e3), auth(), staff, intOk, wrap(async (req, res) => {
  const X = await TG.botFor(req.ws), r = await TG.setWebhook(X, 'https://' + req.get('host')); audit(req.u.id, 'telegram.webhook', req.get('host'), { ok: !!r.ok }, req.ip); res.json({ ok: !!r.ok, error: r.ok ? null : r.description });
}));
// "Save and check" of the Telegram settings. It NEVER posts into a group (not the workers group, not a company's invoices or managers group, not a driver's group): the groups are only checked — is the bot in there? — and the one test message goes to the private chat of the person who pressed the button.
app.post('/api/tg/test', limit('tgtest', 20, 10 * 60e3), auth(), staff, intOk, wrap(async (req, res) => {
  const X = await TG.botFor(req.ws); if (!TG.enabled(X)) return res.status(503).json({ error: 'off' });
  const { S } = await loadAll(req.ws), g = S.tg || {}, out = [];
  const tgts = [['workers', g.work]]; (S.comps || []).forEach(c => { if (c.inv) tgts.push([c.n + ' invoices', c.inv]); if (c.mgr) tgts.push([c.n + ' managers', c.mgr]); });
  for (const [k, id] of tgts) if (id) { const r = await TG.chatCheck(X, id); out.push({ group: k, ok: !!r.ok, error: r.ok ? null : r.description }); }
  const mine = (await q('SELECT chat_id FROM tg_chats WHERE user_id=$1', [req.u.id])).rows; for (const m of mine) { const r = await TG.sendTo(X, m.chat_id, '✅ TOPGFLEET test message'); out.push({ group: 'you', ok: !!r.ok, error: r.ok ? null : r.description }); }
  res.json({ results: out });
}));
// The "Send the list" button of the Issues page: the open issues → the fleet-team group, or each company's managers group. Only what each issue is, as a link to its entry on the site.
app.post('/api/issues/send', limit('issend', 20, 10 * 60e3), auth(), staff, intOk, wrap(async (req, res) => {
  if ([...await denyOf(req.u), ...await roOf(req.u)].includes('today')) return res.status(403).json({ error: 'section' });
  const X = await TG.botFor(req.ws); if (!TG.enabled(X)) return res.status(503).json({ error: 'off' });
  const b = req.body || {}, { DB, S } = await loadAll(req.ws);
  const cos = Array.isArray(b.cos) ? b.cos.filter(okId).slice(0, 200) : undefined;   // the managers groups to send to (the ones the person ticked)
  res.json(await TG.sendIssueList(X, DB, S, { scope: String(b.scope || 'all'), to: b.to, only: b.only, cos }, siteOf(req), allowedOf(req.u)));
}));
// "Conclusion with AI" under the notes of an issue: the AI reads the issue and every note on it and says where things stand. Management never reads the notes (the server refuses their writes anyway); the owner's AI switches and the person's AI access decide the rest.
app.post('/api/issues/conclude', limit('isscon', 40, 10 * 60e3), auth(), staff, wrap(async (req, res) => {
  const b = req.body || {}, id = String(b.id || ''); if (!okId(id)) return res.status(400).json({ error: 'bad' });
  if ((await denyOf(req.u)).includes('today')) return res.status(403).json({ error: 'section' });
  const r = await (await TG.aiFor(req.ws)).concludeIssue(req.u, id, String(b.lang || 'en'));
  if (r.error) return res.status(r.status || 400).json({ error: r.error, ...(req.u.is_owner && r.why ? { why: r.why } : {}) });   // only the owner is told what the AI provider answered
  res.json(r);
}));
app.post('/api/tg/pti-report-now', limit('tgprn', 30, 10 * 60e3), auth(), staff, intOk, wrap(async (req, res) => {
  const id = req.body && req.body.id; if (id !== undefined && !(typeof id === 'string' && /^[A-Za-z0-9_-]{1,24}$/.test(id))) return res.status(400).json({ error: 'bad' });   // id: one row of the weekly PTI report; none = every row that is on
  // many reports to one group go out with pauses (Telegram's limit), which can take minutes: after PTI_REP_WAIT_MS the page is told they are on their way, and the rest goes on in the background
  const job = TG.ptiRepNow(req.ws, id), r = await Promise.race([job, new Promise(z => setTimeout(() => z(null), +(process.env.PTI_REP_WAIT_MS ?? 25000)).unref())]);
  if (!r) { job.then(x => wsAudit(req, 'report.pti.now', null, { ok: !!x.ok, sent: x.sent || 0, row: id || '', late: true })).catch(e => console.error('pti report now', e.message)); return res.json({ ok: true, queued: true, error: null, sent: 0 }); }
  wsAudit(req, 'report.pti.now', null, { ok: !!r.ok, sent: r.sent || 0, row: id || '' }); res.status(r.ok ? 200 : r.error === 'busy' ? 409 : ['no_group', 'bot_off', 'no_units'].includes(r.error) ? 400 : 502).json({ ok: !!r.ok, error: r.ok ? null : r.error, sent: r.sent || 0 });
}));
app.post('/api/tg/send-now', limit('tgnow', 20, 10 * 60e3), auth(), staff, intOk, wrap(async (req, res) => {
  const X = await TG.botFor(req.ws); if (!TG.enabled(X)) return res.status(503).json({ error: 'off' }); const { DB, S } = await loadAll(req.ws);
  const r = await TG.sendIssueList(X, DB, S, { scope: 'all', to: 'work', only: 'open' }, siteOf(req), allowedOf(req.u));   // the same list the send times post: all open issues, by company, every line a link
  res.json({ ok: !!r.ok, none: !!r.none || undefined, error: r.ok ? null : r.error === 'no_work' ? 'no workers group set' : String(r.error || 'failed') });
}));

// ---------- "Download all data" + the weekly copy in Telegram (owner only; lib/backup.js) ----------
const BK = require('./lib/backup');
const usersMap = async ws => new Map((await q('SELECT id,name FROM users WHERE ws=$1', [ws])).rows.map(u => [u.id, u.name]));
app.get('/api/backup/download', limit('bkdl', 10, 10 * 60e3), auth(), ownerOnly, wrap(async (req, res) => {
  const { DB, S } = await loadAll(req.ws), day = TG.nowIn((S.tg && S.tg.tz) || 'America/Chicago').date, buf = BK.build(DB, S, { today: day, users: await usersMap(req.ws) });
  wsAudit(req, 'backup.download', null, { bytes: buf.length });
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${BK.fileName(day)}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end(buf);
}));
app.get('/api/backup/status', auth(), ownerOnly, wrap(async (req, res) => {
  const cfg = (await kvGet(req.ws, 'backup')) || {}, X = await TG.botFor(req.ws), mine = (await q('SELECT 1 FROM tg_chats WHERE user_id=$1', [req.u.id])).rows;
  res.json({ weekly: !!cfg.weekly, last: cfg.last || null, lastOk: cfg.lastOk !== false, enabled: TG.enabled(X), linked: mine.length > 0 });
}));
app.post('/api/backup/weekly', limit('bkw', 30, 10 * 60e3), auth(), ownerOnly, wrap(async (req, res) => {
  const on = !!(req.body || {}).on, cfg = (await kvGet(req.ws, 'backup')) || {};
  if (on) {
    const X = await TG.botFor(req.ws); if (!TG.enabled(X)) return res.status(409).json({ error: 'bot_off' });
    if (!(await q('SELECT 1 FROM tg_chats WHERE user_id=$1', [req.u.id])).rows.length) return res.status(409).json({ error: 'not_linked' });
  }
  await saveKv(req.ws, 'backup', { ...cfg, weekly: on }, req.u.id); wsAudit(req, 'backup.weekly', on ? 'on' : 'off');
  res.json({ ok: true, weekly: on });
}));
app.post('/api/backup/send-now', limit('bksend', 10, 10 * 60e3), auth(), ownerOnly, wrap(async (req, res) => {
  const r = await TG.backupNow(req.ws, req.u.id); wsAudit(req, 'backup.send', null, { ok: !!r.ok });
  res.status(r.ok ? 200 : r.error === 'failed' ? 502 : 409).json({ ok: !!r.ok, error: r.error || null });
}));

// ---------- reports: the weekly summary preview and the monthly PDF (lib/reports.js, lib/monthly.js) ----------
const okMonth = v => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const repGuard = wrap(async (req, res, next) => { if ((await denyOf(req.u)).includes('invoices')) return res.status(403).json({ error: 'section' }); next(); });
const repArgs = async (req, src) => {   // the month and the company from the request; null when something is wrong
  const ym = String(src.month || ''), co = String(src.co || ''), A = allowedOf(req.u), now = TG.nowIn(((await kvGet(req.ws, 'tg')) || {}).tz).date.slice(0, 7);
  if (!okMonth(ym) || ym > now || (co && (!okId(co) || (A && !A.has(co))))) return null;
  const lang = ['en', 'ru', 'uz'].includes(src.lang) ? src.lang : undefined;
  return { ym, co, A, lang };
};
app.get('/api/reports/monthly.pdf', limit('rptpdf', 40, 10 * 60e3), auth(), staff, repGuard, wrap(async (req, res) => {
  const a = await repArgs(req, req.query || {}); if (!a) return res.status(400).json({ error: 'bad' });
  const r = await TG.monthlyPdf(req.ws, a.ym, a.co, a.A, a.lang); wsAudit(req, 'report.monthly', a.ym, { co: a.co || 'all', bytes: r.buf.length });
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${r.name}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end(r.buf);
}));
app.post('/api/reports/monthly/send', limit('rptsend', 20, 10 * 60e3), auth(), staff, repGuard, wrap(async (req, res) => {
  const a = await repArgs(req, req.body || {}); if (!a) return res.status(400).json({ error: 'bad' });
  const r = await TG.monthlyNow(req.ws, req.u.id, a.ym, a.co); wsAudit(req, 'report.monthly.send', a.ym, { ok: !!r.ok });
  res.status(r.ok ? 200 : r.error === 'failed' ? 502 : 409).json({ ok: !!r.ok, error: r.error || null });
}));
app.post('/api/reports/weekly/preview', limit('rptwk', 20, 10 * 60e3), auth(), staff, wrap(async (req, res) => {
  const r = await TG.weeklyNow(req.ws, req.u.id); wsAudit(req, 'report.weekly.preview', null, { ok: !!r.ok });
  res.status(r.ok ? 200 : r.error === 'failed' ? 502 : 409).json({ ok: !!r.ok, error: r.error || null, sent: r.sent || 0 });
}));

// ---------- PTI: weekly pre-trip videos through the drivers' Telegram groups (lib/pti.js) ----------
const TGD = { q, loadAll, scopeState, allowedOf, audit, auditWs, dataDir: DATA_DIR };
// resolve this request's bot (its workspace) and expose its PTI pipeline as req.pti
const tgX = wrap(async (req, res, next) => { req.X = await TG.botFor(req.ws); req.pti = req.X.pti; next(); });
const ptiGuard = ro => wrap(async (req, res, next) => { const lim = [...await denyOf(req.u), ...(ro ? await roOf(req.u) : [])]; if (lim.includes('pti')) return res.status(403).json({ error: 'section' }); req.X = await TG.botFor(req.ws); req.pti = req.X.pti; if (!req.pti) return res.status(503).json({ error: 'off' }); next(); });
const ptiTrucks = async (u, ws) => { const A = allowedOf(u), { DB } = await loadAll(ws || 'main'); return new Set((DB.trucks || []).filter(t => !A || A.has(t.company)).map(t => t.id)); };
const okWeek = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v);
app.get('/api/pti', auth(), staff, ptiGuard(false), wrap(async (req, res) => { const A = allowedOf(req.u); res.json(await req.pti.view(A ? await ptiTrucks(req.u, req.ws) : null, await canInt(req.u))); }));
app.post('/api/pti/mark', auth(), staff, ptiGuard(true), wrap(async (req, res) => {
  const b = req.body || {}; if (!okWeek(b.week) || !okId(b.truck) || !(await ptiTrucks(req.u, req.ws)).has(b.truck)) return res.status(400).json({ error: 'bad' });
  const r = await req.pti.mark(b.week, b.truck, !!b.done, CIO.shown(req.u)); audit(req.u.id, 'pti.mark', b.truck, { week: b.week, done: !!b.done }, req.ip); res.json({ ok: true, r });
}));
app.post('/api/pti/note', auth(), staff, ptiGuard(true), wrap(async (req, res) => {
  const b = req.body || {}; if (!okWeek(b.week) || !okId(b.truck) || typeof (b.note ?? '') !== 'string' || String(b.note || '').length > 200 || !(await ptiTrucks(req.u, req.ws)).has(b.truck)) return res.status(400).json({ error: 'bad' });
  res.json({ ok: true, r: await req.pti.note(b.week, b.truck, String(b.note || '').trim()) });
}));
app.post('/api/pti/link', auth(), staff, intOk, tgX, wrap(async (req, res) => {
  const b = req.body || {}; if (!(typeof b.chat === 'string' && /^-?\d{5,20}$/.test(b.chat)) || !(b.truck === '' || okId(b.truck))) return res.status(400).json({ error: 'bad' });
  if (!req.pti) return res.status(503).json({ error: 'off' });
  const r = await req.pti.link(b.chat, b.truck, req.u.id); audit(req.u.id, 'pti.link', b.chat, { truck: b.truck }, req.ip); res.json({ ok: true, num: r && r.num });
}));
app.post('/api/pti/group', auth(), staff, intOk, tgX, wrap(async (req, res) => {   // a group's own name on the site (and its truck), or a group added by its id
  const b = req.body || {}; if (!(typeof b.chat === 'string' && /^-?\d{5,20}$/.test(b.chat)) || typeof (b.name ?? '') !== 'string' || String(b.name || '').length > 120 || !(b.truck === undefined || b.truck === '' || okId(b.truck))) return res.status(400).json({ error: 'bad' });
  if (!req.pti) return res.status(503).json({ error: 'off' });
  if (b.leave) { const r = await req.pti.leaveGroup(b.chat); audit(req.u.id, 'pti.group.leave', b.chat, {}, req.ip); return res.json({ ok: true, left: !!(r && r.ok), error: r && !r.ok ? r.description : undefined }); }
  if (b.drop) { await req.pti.dropGroup(b.chat); audit(req.u.id, 'pti.group.drop', b.chat, {}, req.ip); return res.json({ ok: true }); }
  if (b.drv !== undefined && !(typeof b.drv === 'string' && b.drv.length <= 200)) return res.status(400).json({ error: 'bad' });
  const r = await req.pti.nameGroup(b.chat, b.name === undefined ? undefined : String(b.name || '').trim(), b.truck || '', req.u.id, b.drv); audit(req.u.id, 'pti.group', b.chat, { name: b.name, truck: r.truck, drv: b.drv }, req.ip); res.json({ ok: true, ...r });
}));
const VMAGIC = { 'video/mp4': b => b.slice(4, 8).toString() === 'ftyp', 'video/quicktime': b => b.slice(4, 8).toString() === 'ftyp' || b.slice(4, 8).toString() === 'moov' || b.slice(4, 8).toString() === 'wide' || b.slice(4, 8).toString() === 'mdat', 'image/jpeg': MAGIC['image/jpeg'], 'image/png': MAGIC['image/png'] };
app.post('/api/pti/media', auth(), staff, intOk, express.raw({ type: Object.keys(VMAGIC), limit: '50mb' }), wrap(async (req, res) => {
  const mime = (req.headers['content-type'] || '').split(';')[0];
  if (!VMAGIC[mime] || !Buffer.isBuffer(req.body) || !req.body.length || !VMAGIC[mime](req.body)) return res.status(400).json({ error: 'type' });
  const id = C.uid(); fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(path.join(DATA_DIR, id), req.body, { mode: 0o600 });
  const name = decodeURIComponent(String(req.headers['x-filename'] || 'file')).replace(/[^\w.\- ]/g, '_').slice(0, 120);
  await q('INSERT INTO files(id,name,mime,size,path,uploaded_by,ws) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, name, mime, req.body.length, id, req.u.id, req.ws]);
  audit(req.u.id, 'pti.media', id, { name, size: req.body.length }, req.ip); res.json({ id, name, mime });
}));
app.get('/api/pti/preview', auth(), staff, intOk, tgX, wrap(async (req, res) => {
  const chat = String(req.query.chat || ''), day = +req.query.day || 0; if (!/^-?\d{5,20}$/.test(chat) || day < 0 || day > 7) return res.status(400).json({ error: 'bad' });
  if (!req.pti) return res.status(503).json({ error: 'off' }); res.json({ ok: true, p: await req.pti.preview(chat, day || undefined) });
}));
app.get('/api/pti/why', auth(), staff, ptiGuard(false), wrap(async (req, res) => {   // what is known about the units that got no reminder in a week (status on the days the bot ran, recorded Telegram errors)
  const wk = String(req.query.wk || ''); if (!okWeek(wk)) return res.status(400).json({ error: 'bad' });
  const F = await req.pti.noRemFacts(wk), A = allowedOf(req.u), ok = A ? await ptiTrucks(req.u, req.ws) : null;
  res.json({ wk, ran: F.ran, u: Object.fromEntries(Object.entries(F.u).filter(([id]) => !ok || ok.has(id))) });
}));
app.post('/api/pti/check-group', limit('ptichk', 60, 10 * 60e3), auth(), staff, intOk, tgX, wrap(async (req, res) => {   // a read-only look at a unit's Telegram group (nothing is sent to it): can the bot see it, is it a supergroup, did it move
  const b = req.body || {}; if (!okId(b.truck) || !(await ptiTrucks(req.u, req.ws)).has(b.truck)) return res.status(400).json({ error: 'bad' });
  if (!req.pti) return res.status(503).json({ error: 'off' });
  res.json({ ok: true, ...(await req.pti.checkGroup(b.truck)) });
}));
app.post('/api/pti/repost', auth(), staff, ptiGuard(true), wrap(async (req, res) => {
  const b = req.body || {}; if (!okWeek(b.week) || !okId(b.truck) || !(await ptiTrucks(req.u, req.ws)).has(b.truck)) return res.status(400).json({ error: 'bad' });
  const r = await req.pti.repost(b.week, b.truck); res.json({ ok: !!r.ok, error: r.ok ? undefined : r.description });
}));
app.post('/api/pti/broadcast', limit('ptibc', 30, 10 * 60e3), auth(), staff, intOk, tgX, wrap(async (req, res) => {   // a one-off send: a sticker and/or a text to the groups chosen
  const b = req.body || {}; if (!['pti', 'pm'].includes(b.kind) || !(b.stk === undefined || b.stk === '' || okId(b.stk)) || String(b.text || '').length > 3500 || !['all', 'not', 'done', 'manual', 'due'].includes(b.aud) || !(b.co === undefined || b.co === '' || (okId(b.co) && (!allowedOf(req.u) || allowedOf(req.u).has(b.co))))) return res.status(400).json({ error: 'bad' });
  if (!b.stk && !String(b.text || '').trim()) return res.status(400).json({ error: 'empty' });
  if ([...await denyOf(req.u), ...await roOf(req.u)].includes(b.kind)) return res.status(403).json({ error: 'section' });   // PTI / PM section blocked for this person
  if (!TG.enabled(req.X) || !req.pti) return res.status(503).json({ error: 'off' });
  const job = req.pti.broadcast(b.kind, { stk: b.stk || '', text: b.text || '', aud: b.aud }, b.co || '').catch(e => ({ ok: false, description: e.message }));
  const r = await Promise.race([job, new Promise(z => setTimeout(() => z({ pending: true }), 25000))]); audit(req.u.id, 'pti.broadcast', b.kind, { aud: b.aud, stk: b.stk, co: b.co }, req.ip); res.json(r);
}));
app.post('/api/pti/topic', auth(), staff, intOk, tgX, wrap(async (req, res) => {   // which topic of the PTI Outsource group a company's PTIs go to ('' = found by the company name)
  const b = req.body || {}; let th = String(b.thread || '').trim(); const m = th.match(/t\.me\/c\/\d+\/(\d+)/) || th.match(/^(\d{1,12})$/);
  if (!okId(b.co) || (th && !m) || String(b.name || '').length > 128) return res.status(400).json({ error: 'bad' }); if (!req.pti) return res.status(503).json({ error: 'off' });
  res.json({ ok: true, coTopic: await req.pti.setTopic(b.co, th ? m[1] : '', b.name || '') });
}));
app.post('/api/pti/remind-now', limit('ptinow', 30, 10 * 60e3), auth(), staff, intOk, tgX, wrap(async (req, res) => {
  if (!TG.enabled(req.X) || !req.pti) return res.status(503).json({ error: 'off' });
  const { DB, S } = await loadAll(), n = TG.nowIn((S.tg && S.tg.tz) || 'America/Chicago'), co = (req.body || {}).co; if (co !== undefined && co !== '' && !(okId(co) && (!allowedOf(req.u) || allowedOf(req.u).has(co)))) return res.status(400).json({ error: 'bad' }); // many groups (and a first-time video upload) can take long: after 25 s the answer comes back and the sending goes on
  const job = req.pti.tick(n, S, DB, true, co || '').catch(e => { console.error('pti now', e.message); return { error: e.message }; });
  const r = await Promise.race([job, new Promise(z => setTimeout(() => z({ pending: true }), 25000))]);
  if (r && r.error) return res.status(500).json({ error: r.error }); res.json({ ok: true, ...(typeof r === 'object' ? r : { sent: r }) });
}));

// ---------- parking: send the due / full list to the workers group now, or schedule it ----------
const parkGuard = wrap(async (req, res, next) => { if ([...await denyOf(req.u), ...await roOf(req.u)].includes('parking')) return res.status(403).json({ error: 'section' }); next(); });
const parkScope = v => { v = String(v || 'all'); return v === 'all' || /^(t:)?[A-Za-z0-9_-]{1,40}$/.test(v) ? v : 'all'; };
// sending the parking lists to Telegram (now or on a schedule): the owner, plus people the owner approved (kv pkSend)
const pkSendOk = wrap(async (req, res, next) => { if (req.u.is_owner) return next(); const r = (await q("SELECT value FROM kv WHERE ws=$1 AND key='pkSend'", [req.ws])).rows[0]; if (!(r && Array.isArray(r.value) && r.value.includes(req.u.id))) return res.status(403).json({ error: 'role' }); next(); });
const parkSchedGet = async ws => { const r = (await q("SELECT value FROM kv WHERE ws=$1 AND key='parkSched'", [ws])).rows[0]; return Array.isArray(r && r.value) ? r.value : []; };
app.post('/api/park/send', limit('parksend', 20, 10 * 60e3), auth(), staff, parkGuard, pkSendOk, wrap(async (req, res) => {
  const X = await TG.botFor(req.ws); if (!TG.enabled(X)) return res.status(503).json({ error: 'off' });
  const b = req.body || {}, kind = b.kind === 'full' ? 'full' : 'due', r = await TG.sendParkList(kind, parkScope(b.scope), allowedOf(req.u), X);
  res.json({ ok: !!r.ok, error: r.ok ? null : r.description });
}));
app.get('/api/park/sched', auth(), staff, parkGuard, wrap(async (req, res) => res.json({ items: await parkSchedGet(req.ws) })));
app.post('/api/park/sched', limit('parksch', 30, 10 * 60e3), auth(), staff, parkGuard, pkSendOk, wrap(async (req, res) => {
  const b = req.body || {}, kind = b.kind === 'full' ? 'full' : 'due', time = String(b.time || ''), daily = !!b.daily, date = String(b.date || '');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || (!daily && !/^\d{4}-\d{2}-\d{2}$/.test(date))) return res.status(400).json({ error: 'bad' });
  const list = await parkSchedGet(req.ws); if (list.length >= 30) return res.status(400).json({ error: 'many' });
  list.push({ id: require('crypto').randomBytes(6).toString('hex'), kind, scope: parkScope(b.scope), date: daily ? '' : date, time, daily, by: CIO.shown(req.u) });
  await saveKv(req.ws, 'parkSched', list, req.u.id); audit(req.u.id, 'park.sched', kind, null, req.ip); res.json({ items: list });
}));
app.delete('/api/park/sched/:id', auth(), staff, parkGuard, pkSendOk, wrap(async (req, res) => {
  const list = (await parkSchedGet(req.ws)).filter(x => x.id !== req.params.id); await saveKv(req.ws, 'parkSched', list, req.u.id); res.json({ items: list });
}));

app.post('/api/invoices/:id/telegram', limit('tginv', 30, 10 * 60e3), auth(), staff, wrap(async (req, res) => {
  if ([...await denyOf(req.u), ...await roOf(req.u)].includes('invoices')) return res.status(403).json({ error: 'section' });
  const X = await TG.botFor(req.ws); if (!TG.enabled(X)) return res.json({ ok: false, error: 'off' });
  let { DB, S } = await loadAll(req.ws); const A = allowedOf(req.u); if (A) DB = scopeState(DB, A);
  const inv = (DB.inv || []).find(x => x.id === req.params.id); if (!inv) return res.status(404).json({ error: 'none' });
  const tU = (DB.trucks || []).find(x => x.id === inv.truck), lU = (DB.trailers || []).find(x => x.id === inv.trailer), cU = (S.comps || []).find(c => c.id === ((tU && tU.company) || (lU && lU.company) || inv.co));
  if (!(cU && cU.inv)) return res.json({ ok: false, error: 'nogroup' });
  const sent = await TG.notifyNewInvoices([inv], 'https://' + req.get('host'), X); audit(req.u.id, 'invoice.telegram', inv.id, null, req.ip);
  if (!sent.length) return res.json({ ok: false, error: 'fail' });
  res.json({ ok: true, tg: sent[0].at, tgm: sent[0] });
}));
// ---------- AI page: who may use the bot, who sees the costs, what it costs ----------
app.get('/api/access', auth(), ownerOnly, wrap(async (req, res) => { const r = (await q("SELECT value FROM kv WHERE ws=$1 AND key='pageDeny'", [req.ws])).rows[0]; const rr = (await q("SELECT value FROM kv WHERE ws=$1 AND key='pageRead'", [req.ws])).rows[0]; res.json({ deny: (r && r.value) || {}, read: (rr && rr.value) || {}, sections: SECTIONS }); }));
const saveKv = (ws, key, v, uid) => q("INSERT INTO kv(ws,key,value,updated_by) VALUES($1,$2,$3,$4) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now(), updated_by=EXCLUDED.updated_by", [ws, key, JSON.stringify(v), uid]);
const OPS = require('./lib/ops').make({ q, pool, DATA_DIR, TG, loadAll, usersMap, kvGet, saveKv, auditWs, wsAudit, auth, ownerOnly, wrap, limit, okId, COLLS, SETTING_KEYS, KV_FLEET });   // daily copy, restore, nightly housekeeping
OPS.mount(app);
const kvObj = async (ws, key) => { const r = (await q('SELECT value FROM kv WHERE ws=$1 AND key=$2', [ws, key])).rows[0]; return Object.assign({}, r && r.value); };
app.post('/api/access', limit('access', 120, 60e3), auth(), ownerOnly, wrap(async (req, res) => {
  const { user, deny, read } = req.body || {}; if (!okId(user) || !Array.isArray(deny) || deny.length > 40 || !deny.every(k => SECTIONS.includes(k)) || (read !== undefined && !(Array.isArray(read) && read.every(k => SECTIONS.includes(k))))) return res.status(400).json({ error: 'bad' });
  const t = (await q("SELECT id,is_owner,role,ws FROM users WHERE id=$1", [user])).rows[0]; if (!t || t.is_owner || t.role === 'driver' || t.ws !== req.ws) return res.status(400).json({ error: 'bad' });
  const all = await kvObj(req.ws, 'pageDeny'), rd = await kvObj(req.ws, 'pageRead'), list = [...new Set(deny)];
  if (list.length) all[user] = list; else delete all[user];
  if (read !== undefined) { const r2 = [...new Set(read)].filter(k => !list.includes(k)); if (r2.length) rd[user] = r2; else delete rd[user]; } else if (rd[user]) { rd[user] = rd[user].filter(k => !list.includes(k)); if (!rd[user].length) delete rd[user]; }
  await saveKv(req.ws, 'pageDeny', all, req.u.id); await saveKv(req.ws, 'pageRead', rd, req.u.id);
  wsAudit(req, 'access.sections', user, { deny: list, read: rd[user] || [] }); res.json({ ok: true, deny: all, read: rd });
}));
app.post('/api/access/section', limit('access', 120, 60e3), auth(), ownerOnly, wrap(async (req, res) => {
  const { section, allow, read } = req.body || {}; if (!SECTIONS.includes(section) || !Array.isArray(allow) || allow.length > 500 || !allow.every(okId) || (read !== undefined && !(Array.isArray(read) && read.length <= 500 && read.every(okId)))) return res.status(400).json({ error: 'bad' });
  const staffIds = (await q("SELECT id FROM users WHERE ws=$1 AND NOT is_owner AND role<>'driver' AND NOT disabled", [req.ws])).rows.map(r => r.id);
  const all = await kvObj(req.ws, 'pageDeny'), rd = await kvObj(req.ws, 'pageRead'), ok = new Set(allow), ro = new Set(read || []);
  for (const id of staffIds) {
    const d = new Set(Array.isArray(all[id]) ? all[id] : []), r = new Set(Array.isArray(rd[id]) ? rd[id] : []);
    if (ok.has(id)) d.delete(section); else d.add(section);
    if (ok.has(id) && ro.has(id)) r.add(section); else r.delete(section);
    if (d.size) all[id] = [...d]; else delete all[id]; if (r.size) rd[id] = [...r]; else delete rd[id];
  }
  await saveKv(req.ws, 'pageDeny', all, req.u.id); await saveKv(req.ws, 'pageRead', rd, req.u.id);
  wsAudit(req, 'access.section', section, { allow: [...ok], read: [...ro] }); res.json({ ok: true, deny: all, read: rd });
}));
app.get('/api/ai/admin', auth(), ownerOnly, wrap(async (req, res) => res.json(await (await TG.aiFor(req.ws)).adminData())));
app.post('/api/ai/config', limit('aicfg', 60, 60e3), auth(), ownerOnly, wrap(async (req, res) => {
  let c; try { c = await (await TG.aiFor(req.ws)).saveCfg(req.body || {}, req.u.id); } catch (e) { return res.status(400).json({ error: 'bad' }); }
  audit(req.u.id, 'ai.config', null, { keys: Object.keys(req.body || {}) }, req.ip); res.json({ ok: true, cfg: c });
}));
// "Fill from picture" on the Add invoice form: one uploaded picture / PDF (by file id) -> the fields printed on it. Off when the owner switched picture reading off.
app.post('/api/ai/scan', limit('aiscan', 60, 60e3), auth(), staff, mainOnly, wrap(async (req, res) => {
  const id = String((req.body || {}).id || ''); if (!okId(id)) return res.status(400).json({ error: 'bad' });
  if ((await roOf(req.u)).includes('invoices') || (await denyOf(req.u)).includes('invoices')) return res.status(403).json({ error: 'section' });
  const r = await TG.ai().scanInvoice(req.u, id, { site: true });
  if (r.error) return res.status(r.status || 400).json({ error: r.error, ...(r.code !== undefined ? { code: r.code } : {}), ...(r.lim ? { lim: r.lim } : {}), ...(req.u.is_owner && r.why ? { why: r.why } : {}) });   // only the owner is told what the AI provider answered
  res.json(r);
}));
app.get('/api/ai/costs', auth(), staff, mainOnly, wrap(async (req, res) => { const ai = TG.ai(); if (!(await ai.costOk(req.u))) return res.status(403).json({ error: 'role' }); res.json(await ai.costData(!!req.u.is_owner)); }));
app.get('/api/ai/log', limit('ailog', 30, 60e3), auth(), ownerOnly, mainOnly, wrap(async (req, res) => {
  const u = String(req.query.user || 'all'); if (u !== 'all' && !okId(u)) return res.status(400).json({ error: 'bad' });
  const days = Math.min(3650, Math.max(0, parseInt(req.query.days, 10) || 0)); audit(req.u.id, 'ai.log.read', u, { days }, req.ip); res.json(await TG.ai().logRows(u, days));
}));
app.get('/healthz', (req, res, next) => {
  if (req.query.deep === undefined) return res.type('text').send('ok');   // the plain address stays as it was (Railway restarts the app on it)
  limit('hz', 60, 60e3)(req, res, async () => {   // ?deep=1 also asks the database
    try { await Promise.race([q('SELECT 1'), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 3000))]); res.type('text').send('ok'); }
    catch (e) { res.status(503).type('text').send('db'); }
  });
});
// ---------- one truck -> its Telegram group in one click (bot deep link ?startgroup=CODE) ----------
app.post('/api/tg/truck-link', limit('tgtruck', 30, 10 * 60e3), auth(), staff, wrap(async (req, res) => {
  const id = (req.body || {}).truck; if (!okId(id)) return res.status(400).json({ error: 'bad' });
  if ([...await denyOf(req.u), ...await roOf(req.u)].includes('trucks')) return res.status(403).json({ error: 'section' });
  const tr = (await q("SELECT data FROM records WHERE ws=$2 AND coll='trucks' AND id=$1", [id, req.ws])).rows[0]; if (!tr) return res.status(404).json({ error: 'none' });
  const A = allowedOf(req.u); if (A && !A.has(tr.data.company)) return res.status(403).json({ error: 'scope' });
  const X = await TG.botFor(req.ws); if (!TG.enabled(X)) return res.status(503).json({ error: 'off' }); const b = await TG.me(X); if (!b) return res.status(503).json({ error: 'off' });
  const code = await TG.truckCode(id, req.u.id, X); audit(req.u.id, 'telegram.truck.link', id, null, req.ip);
  res.json({ code, bot: b.username, link: `https://t.me/${b.username}?startgroup=${code}`, minutes: 30 });
}));
// ---------- Roadside QR: a public, read-only page for ONE truck, opened by a secret link printed as a QR in the cab ----------
const okTok = t => /^[A-Za-z0-9_-]{24,64}$/.test(String(t || ''));
async function roadsideOf(tok) {
  if (!okTok(tok)) return null;
  const tr = (await q("SELECT ws,data FROM records WHERE coll='trucks' AND data->>'rsTok'=$1 LIMIT 1", [tok])).rows[0]; if (!tr) return null;
  const docs = (await q("SELECT data FROM records WHERE ws=$2 AND coll='docs' AND data->>'kind'='truck' AND data->>'uid'=$1", [tr.data.id, tr.ws])).rows.map(r => r.data);
  return { tr: tr.data, docs: DOCCUR.current(docs).filter(d => d.vis !== false), ws: tr.ws };   // an earlier registration / insurance / inspection that was renewed is not shown
}
const HIDEF_DEF = { tr: ['plate', 'cab', 'owner'], tl: ['ins', 'notes'] };   // same default as the site
const hideOf = async (ws = 'main') => { const r = (await q("SELECT value FROM kv WHERE ws=$1 AND key='hideF'", [ws])).rows[0], h = (r && r.value) || HIDEF_DEF; return { tr: Array.isArray(h.tr) ? h.tr.filter(x => typeof x === 'string').slice(0, 20) : [], tl: Array.isArray(h.tl) ? h.tl.filter(x => typeof x === 'string').slice(0, 20) : [] }; };
const rsFiles = d => (Array.isArray(d.files) ? d.files : []).filter(f => f && okId(f.id));
app.get('/api/roadside/:tok', limit('rs', 120, 600e3), wrap(async (req, res) => {
  const r = await roadsideOf(req.params.tok); if (!r) return res.status(404).json({ error: 'none' });
  const cr = (await q("SELECT value FROM kv WHERE ws=$1 AND key='comps'", [r.ws])).rows[0], co = cr && Array.isArray(cr.value) ? cr.value.find(c => c && c.id === r.tr.company) : null, s = v => String(v == null ? '' : v).slice(0, 120);
  res.setHeader('Cache-Control', 'no-store'); const H = await hideOf(r.ws), hv = (f, v) => H.tr.includes(f) ? '' : s(v);   // hidden fields are not sent at all
  res.json({ hide: H, unit: { num: s(r.tr.num), year: hv('year', r.tr.year), make: hv('make', r.tr.make), model: hv('model', r.tr.model), vin: hv('vin', r.tr.vin), plate: hv('plate', r.tr.plate), cab: hv('cab', r.tr.cab), ins: hv('ins', r.tr.ins) }, company: co ? s(co.n) : '',
    docs: r.docs.map(d => ({ type: s(d.type), title: s(d.title), exp: s(d.exp), files: rsFiles(d).map(f => ({ id: f.id, name: s(f.name || 'file'), type: s(f.type) })) })) });
}));
app.get('/api/roadside/:tok/f/:fid', limit('rsf', 240, 600e3), wrap(async (req, res) => {
  const r = await roadsideOf(req.params.tok); if (!r || !okId(req.params.fid) || !r.docs.some(d => rsFiles(d).some(f => f.id === req.params.fid))) return res.status(404).end();
  const f = (await q('SELECT * FROM files WHERE id=$1', [req.params.fid])).rows[0]; if (!f) return res.status(404).end();
  res.setHeader('Content-Type', f.mime); res.setHeader('Content-Disposition', `inline; filename="${f.name.replace(/"/g, '')}"`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox"); res.setHeader('Cache-Control', 'no-store');
  fs.createReadStream(path.join(DATA_DIR, f.path)).on('error', () => res.status(404).end()).pipe(res);
}));
// ---------- Samsara / Motive (read-only; keys sealed on the server) ----------
const TM = TELEM.make({ q, C, audit, loadAll, loadColls, allowedOf });
TM.routes(app, { auth, staff, intOk, wrap, limit, okId, denyOf, roOf, mainOnly, tg: TG });
const SL = require('./lib/samlive').make(TM.h, { q, audit, loadAll, loadColls, allowedOf, dataDir: DATA_DIR, tg: TG }); SL.routes(app, { auth, staff, wrap, limit, denyOf, roOf, mainOnly });
// Reports page: costs, budget, driver settlement, shop ratings, safety ranking, fuel-card statements (lib/rpapi.js)
require('./lib/rpapi').mount(app, { q, auth, staff, wrap, limit, okId, loadAll, scopeState, allowedOf, denyOf, roOf, kvGet, saveKv, wsAudit, TG, geo: geoOne, TM, express, geoGap: process.env.FUEL_GEO_GAP === undefined ? undefined : +process.env.FUEL_GEO_GAP });
app.get('/api/build', (req, res) => { res.setHeader('Cache-Control', 'no-store'); try { res.json({ build: fileCached(INDEX_FILE).build || '' }); } catch { res.json({ build: '' }); } });   // the id of the version that is live now (see the bar "A new version is ready")
app.use('/api', (req, res) => res.status(404).json({ error: 'none' }));
// text files that are sent often (the page, Leaflet, fonts.css) are read and compressed ONCE (gzip now, brotli as soon as it is ready) and answered from memory with a strong ETag
const FCACHE = new Map();
function fileCached(file) {
  const st = fs.statSync(file), sig = st.mtimeMs + ':' + st.size; let e = FCACHE.get(file);
  if (e && e.sig === sig) return e;
  let raw = fs.readFileSync(file), build = '';
  if (file === INDEX_FILE) { build = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 12); raw = Buffer.from(raw.toString('utf8').replace('__TF_BUILD__', build)); }   // the page knows which version of itself it is (<meta name="tf-build">): an open tab can tell when a newer one is ready
  e = { sig, raw, build, etag: '"' + crypto.createHash('sha1').update(raw).digest('base64').replace(/=+$/, '') + '"', gz: null, br: null };
  if (raw.length > 1024) { e.gz = zlib.gzipSync(raw, { level: 9 }); zlib.brotliCompress(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }, (er, b) => { if (!er && FCACHE.get(file) === e) e.br = b; }); }
  FCACHE.set(file, e); return e;
}
function sendCached(req, res, file, type, cache) {
  let e; try { e = fileCached(file); } catch (er) { return false; }
  res.setHeader('Content-Type', type); res.setHeader('Cache-Control', cache); res.setHeader('ETag', e.etag); res.vary('Accept-Encoding');
  if (req.fresh) { res.status(304).end(); return true; }
  const ae = String(req.headers['accept-encoding'] || ''); let body = e.raw;
  if (e.br && /\bbr\b/.test(ae)) { body = e.br; res.setHeader('Content-Encoding', 'br'); }
  else if (e.gz && /\bgzip\b/.test(ae)) { body = e.gz; res.setHeader('Content-Encoding', 'gzip'); }
  res.setHeader('Content-Length', body.length); res.end(req.method === 'HEAD' ? undefined : body); return true;
}
const INDEX_FILE = path.join(__dirname, 'public', 'index.html');   // about 1 MB: 3x smaller on the wire
const sendIndex = (req, res) => sendCached(req, res, INDEX_FILE, 'text/html; charset=utf-8', 'no-cache') || res.status(404).type('text').send('Not found');
app.get(['/', '/index.html'], sendIndex);
// Leaflet and the fonts live here instead of unpkg / Google Fonts
const VENDOR = path.join(__dirname, 'public', 'vendor'), VTYPE = { '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };
app.get('/vendor/*', (req, res, next) => {
  const f = path.join(VENDOR, String(req.params[0] || '')), t = VTYPE[path.extname(f).toLowerCase()];
  if (!f.startsWith(VENDOR + path.sep)) return next();
  if (t && sendCached(req, res, f, t, 'public, max-age=604800')) return;
  next();
});
app.use('/vendor', express.static(VENDOR, { maxAge: '7d' }));   // pictures and font files (already compressed)
app.use(express.static(path.join(__dirname, 'public'), { index: false, maxAge: 0, setHeaders: r => r.setHeader('Cache-Control', 'no-cache') }));
const PAGES = new Set(['dashboard', 'alerts', 'fleet', 'trailers', 'hook-drop', 'drivers', 'maintenance', 'pti', 'inspections', 'documents', 'violation-report', 'invoices', 'vendors', 'parking', 'ai', 'ai-expenses', 'profile', 'companies', 'pti-groups', 'pti-report', 'pm-service', 'pm-resources', 'video-library', 'workspaces', 'issues', 'reports']);
app.get('/invite/:t', sendIndex);
app.get('/fleet/:id', (req, res, next) => okId(req.params.id) ? sendIndex(req, res) : next());
app.get('/trailer/:id', (req, res, next) => okId(req.params.id) ? sendIndex(req, res) : next());
app.get('/driver/:id', (req, res, next) => okId(req.params.id) ? sendIndex(req, res) : next());
app.get('/issue/:id', (req, res, next) => okId(req.params.id) ? sendIndex(req, res) : next());   // a link to one issue (Telegram lists): the page asks for a sign-in, then opens it
app.get('/r/:tok', (req, res, next) => okTok(req.params.tok) ? (res.setHeader('Referrer-Policy', 'no-referrer'), sendIndex(req, res)) : next());
app.get('/:page', (req, res, next) => PAGES.has(req.params.page) ? sendIndex(req, res) : next());
app.use((req, res) => res.status(404).type('text').send('Not found'));

// ---------- start ----------
async function bootstrap() {
  await migrate();
  try { const r = await q("SELECT value FROM kv WHERE ws='main' AND key='req2fa'"); REQ2FA = !!(r.rows[0] && r.rows[0].value === true); } catch (e) {}
  TM.start(); SL.start(); OPS.start();
  TG.init(TGD, process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : ''));
  const n = +(await q('SELECT count(*) FROM users')).rows[0].count;
  if (!n) {
    const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase(), pw = process.env.ADMIN_PASSWORD || '';
    if (!email || !pw) { console.warn('No users yet. Set ADMIN_EMAIL and ADMIN_PASSWORD in the environment and restart.'); return; }
    const username = (process.env.ADMIN_USERNAME || email.split('@')[0]).toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 30) || 'admin';
    const bad = C.passwordProblem(pw, { email, username }); if (bad) throw new Error('ADMIN_PASSWORD is too weak (' + bad + ')');
    await q('INSERT INTO users(id,email,username,name,role,is_owner,super,ws,pass_hash) VALUES($1,$2,$3,$4,\'admin\',TRUE,TRUE,\'main\',$5)', [C.uid(), email, username, process.env.ADMIN_NAME || 'Owner', await C.hashPassword(pw)]);
    console.log('Owner account created for', email);
  }
}
setInterval(() => q('DELETE FROM sessions WHERE expires_at<now()').catch(() => {}), 3600e3).unref();

if (require.main === module) {
  C.seal('x'); // fail fast when APP_SECRET is missing
  bootstrap().then(() => app.listen(PORT, () => console.log('TOPGFLEET listening on', PORT))).catch(e => { console.error(e); process.exit(1); });
}
module.exports = { app, bootstrap, parseKml, OPS, TM };
