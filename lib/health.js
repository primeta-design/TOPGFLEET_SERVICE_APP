'use strict';
// System health: green / yellow / red lights for the owner (Settings → System), and a Telegram message to the owner when one stays red.
const fs = require('fs');
const FLOW = require('./tgflow');

const RANK = { ok: 0, off: 0, warn: 1, bad: 2 };
const worst = items => items.reduce((w, i) => RANK[i.st] > RANK[w] ? i.st : w, 'ok');
const HOUR = 3600e3, GB = 1024 ** 3, MB = 1024 ** 2;

// plain facts in → the list of lights out (no database, no clock of its own: easy to test)
function judge(f, now = Date.now()) {
  const items = [], add = (id, st, o) => items.push({ id, st, ...o });
  const tg = f.tg;
  if (!tg || !tg.enabled) add('tg', 'off');
  else if (!tg.url) add('tg', 'bad', { why: 'nohook' });
  else if (tg.error) add('tg', 'bad', { why: 'hookerr', msg: String(tg.error).slice(0, 200), bot: tg.bot });
  else add('tg', 'ok', { bot: tg.bot });
  const sam = Array.isArray(f.sam) ? f.sam : [];
  if (!sam.length) add('sam', 'off');
  else {
    const failing = sam.filter(a => a.ok === false), last = Math.max(0, ...sam.map(a => Date.parse(a.synced || '') || 0)), lastIso = last ? new Date(last).toISOString() : null;
    if (failing.length) add('sam', 'bad', { why: 'err', msg: String(failing[0].err || '').slice(0, 200), n: failing.length, last: lastIso });
    else if (!last) add('sam', 'warn', { why: 'never' });
    else if (now - last > 30 * HOUR) add('sam', 'warn', { why: 'old', last: lastIso });
    else add('sam', 'ok', { last: lastIso });
  }
  const bk = f.bk || {}, bat = Date.parse(bk.at || '');
  if (!isFinite(bat)) add('bk', 'warn', { why: 'none' });
  else if (bk.ok === false) add('bk', 'bad', { why: 'fail', msg: String(bk.why || '').slice(0, 200), at: bk.at });
  else if (now - bat > 36 * HOUR) add('bk', 'bad', { why: 'old', at: bk.at });
  else if (bk.s3 === 'fail') add('bk', 'warn', { why: 's3', at: bk.at });
  else add('bk', 'ok', { at: bk.at, s3: bk.s3 || 'off' });
  const dk = f.disk;
  if (dk && dk.total) { const pct = dk.free / dk.total; add('disk', dk.free < 300 * MB || (pct < 0.05 && dk.free < 2 * GB) ? 'bad' : dk.free < 1.5 * GB || (pct < 0.15 && dk.free < 8 * GB) ? 'warn' : 'ok', { free: dk.free, total: dk.total }); }   // a big disk with plenty of room is not a worry just because it is 90% full
  if (f.db && f.db.bytes != null) {
    const mx = +f.db.max || 0, pct = mx ? f.db.bytes / mx : 0;
    add('db', pct >= 0.95 ? 'bad' : pct >= 0.8 ? 'warn' : 'ok', { bytes: f.db.bytes, max: mx || undefined });
  }
  if (f.files) add('files', 'ok', { n: f.files.n, bytes: f.files.bytes });
  const e = +f.errors24 || 0; add('err', e >= 100 ? 'bad' : e >= 10 ? 'warn' : 'ok', { n: e });
  return { st: worst(items), items };
}

// the lines of the Telegram message for the red lights
function lines(lang, items, esc = s => s) {
  const tail = m => m ? ' — ' + esc(String(m).slice(0, 160)) : '';
  return items.map(i => {
    if (i.id === 'tg') return FLOW.T(lang, 'hTg', tail(i.msg));
    if (i.id === 'sam') return FLOW.T(lang, 'hSam', tail(i.msg));
    if (i.id === 'bk') return FLOW.T(lang, 'hBk', tail(i.msg));
    if (i.id === 'disk') return FLOW.T(lang, 'hDisk', ((i.free || 0) / MB).toFixed(0) + ' MB');
    if (i.id === 'db') return FLOW.T(lang, 'hDisk', '—');
    if (i.id === 'err') return FLOW.T(lang, 'hErr', i.n);
    return esc(i.id);
  }).map(x => '• ' + x);
}

function make(D) {
  const { q, TG } = D;
  async function facts(ws) {
    const f = {};
    try {
      const X = await TG.botFor(ws), on = TG.enabled(X), i = on ? await TG.info(X) : null;
      f.tg = { enabled: on, bot: i && i.bot, url: i && i.webhook && i.webhook.url, error: i && i.webhook && i.webhook.error };
    } catch (e) { f.tg = { enabled: true, url: '', error: String(e.message || e) }; }
    try { const v = await D.kvGet(ws, 'telem'); f.sam = (Array.isArray(v) ? v : []).filter(a => a && typeof a === 'object').map(a => ({ ok: a.ok, err: a.err, synced: a.synced })); } catch { f.sam = []; }
    try { f.bk = (await D.kvGet(ws, 'bkState')) || {}; } catch { f.bk = {}; }
    if (ws === 'main') {   // the server's own disk and database are shared by every workspace: only the first one sees them
      try { const s = fs.statfsSync(D.DATA_DIR); f.disk = { free: Number(s.bavail) * Number(s.bsize), total: Number(s.blocks) * Number(s.bsize) }; } catch { }
      try { f.db = { bytes: Number((await q('SELECT pg_database_size(current_database()) AS b')).rows[0].b), max: process.env.DB_LIMIT_MB ? +process.env.DB_LIMIT_MB * MB : 0 }; } catch { }
    }
    try { const r = (await q('SELECT count(*)::int n, coalesce(sum(size),0)::bigint b FROM files WHERE ws=$1', [ws])).rows[0]; f.files = { n: r.n, bytes: Number(r.b) }; } catch { }
    try { f.errors24 = +(await q("SELECT coalesce(sum(n),0)::int n FROM client_errors WHERE ws=$1 AND at > now() - interval '24 hours'", [ws])).rows[0].n; } catch { f.errors24 = 0; }
    return f;
  }
  const compute = async ws => ({ at: new Date().toISOString(), ...judge(await facts(ws)) });

  /* every ten minutes: a light that is red on two checks in a row is told to the owner (again after a day if it is still red); one message when it turns back */
  async function watch(ws, alertOwners) {
    const r = await compute(ws), kv = (await D.kvGet(ws, 'health')) || {}, seen = kv.seen || {}, now = Date.now(), next = {};
    const mine = r.items.filter(i => i.st === 'bad' && !(i.id === 'bk' && i.why === 'fail'));   // a failed backup is already reported by the backup job itself
    const fresh = [];
    for (const i of mine) {
      const p = seen[i.id] || {}, n = (p.n || 0) + 1; next[i.id] = { n, alerted: p.alerted || 0 };
      if (n >= 2 && now - next[i.id].alerted > 24 * HOUR) { fresh.push(i); next[i.id].alerted = now; }
    }
    const back = Object.keys(seen).filter(k => seen[k].alerted && !next[k]);
    if (fresh.length || back.length) {
      const g = (await D.kvGet(ws, 'tg')) || {}, lang = FLOW.norm(g.lang), esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      if (fresh.length) await alertOwners(ws, FLOW.T(lang, 'hHead') + '\n' + lines(lang, fresh, esc).join('\n'));
      if (back.length) await alertOwners(ws, FLOW.T(lang, 'hBack'));
    }
    await D.saveKv(ws, 'health', { seen: next, at: r.at }, null);
    return r;
  }
  /* once a day, from 08:00 company time: what the site's own pages ran into during the last 24 hours — told to the owners only when there were at least DIGEST_MIN of them.
     The same error is counted once with how often it came; the top five are listed. The day is marked first, so a failure is never repeated every ten minutes. */
  const DIGEST_MIN = 3;
  async function digest(ws, alertOwners) {
    const g = (await D.kvGet(ws, 'tg')) || {}, n = TG.nowIn(g.tz);
    if (n.h < 8) return null;
    const st = (await D.kvGet(ws, 'errDigest')) || {}; if (st.day === n.date) return null;
    await D.saveKv(ws, 'errDigest', { day: n.date }, null);
    const total = +(await q("SELECT coalesce(sum(n),0)::int n FROM client_errors WHERE ws=$1 AND at > now() - interval '24 hours'", [ws])).rows[0].n;
    if (total < DIGEST_MIN) return { total, sent: 0 };
    const rows = (await q("SELECT msg, sum(n)::int n FROM client_errors WHERE ws=$1 AND at > now() - interval '24 hours' GROUP BY msg ORDER BY sum(n) DESC, max(at) DESC LIMIT 5", [ws])).rows;
    const lang = FLOW.norm(g.lang), esc = x => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const html = FLOW.T(lang, 'edHead', total) + '\n' + rows.map(r => `• ${r.n}× <code>${esc(String(r.msg).replace(/\s+/g, ' ').slice(0, 140))}</code>`).join('\n') + '\n\n' + FLOW.T(lang, 'edFoot');
    return { total, sent: await alertOwners(ws, html) };
  }
  return { compute, watch, facts, digest };
}
module.exports = { make, judge, lines, worst };
