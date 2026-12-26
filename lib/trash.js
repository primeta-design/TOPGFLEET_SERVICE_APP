'use strict';
// Trash (deleted records kept 30 days, put back from Settings) and the History of one record (read from the audit log).
const canon = v => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v === undefined ? null : v);
const SECRET = /tok|pass|pin$|secret|key|hash|totp/i;   // these fields are named in the history, their values are not
const KEEP_DAYS = 30;
const CIO = require('./cio');   // the platform owner is shown as "CIO"

// which fields changed between two copies of a record: 'new' when there was no old copy, else [[field, old, new], ...] (values only when short and plain)
function diffOf(o, n) {
  if (!o) return 'new';
  const out = [], sc = (k, v) => !SECRET.test(k) && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') && String(v).length <= 40 ? v : undefined;
  for (const k of new Set([...Object.keys(o), ...Object.keys(n || {})])) {
    if (k === 'id' || k === 'log' || k === 'tgm' || k === 'tg' || k === 'ea' || k === 'eb') continue;   // ea / eb = "edited at / by" of a document: the history already says who and when
    if (canon(o[k]) === canon((n || {})[k])) continue;
    const a = sc(k, o[k]), b = sc(k, (n || {})[k]);
    out.push(a !== undefined || b !== undefined ? [k.slice(0, 30), a === undefined ? null : a, b === undefined ? null : b] : [k.slice(0, 30)]);
    if (out.length >= 14) break;
  }
  return out;
}

// a short name for a record in the Trash list
function label(coll, d) {
  d = d || {};
  const money = v => (+v || +v === 0) && v !== '' && v !== undefined ? '$' + (+v).toLocaleString('en-US', { maximumFractionDigits: 2 }) : '';
  const parts = {
    trucks: [d.num, [d.year, d.make, d.model].filter(Boolean).join(' ')], trailers: [d.num, d.type], drivers: [d.name, d.phone],
    issues: [d.title, d.desc], plans: [d.name], svc: [d.plan, d.date, money(d.cost)], docs: [d.title, d.exp ? 'exp ' + d.exp : ''],
    inv: [d.vendor, d.num ? '#' + d.num : '', money(d.amt), d.date], vend: [d.name, d.addr], links: [d.name || d.trailer], hist: [d.date, d.note],
    insp: [d.date, d.unit, d.kind], park: [d.loc, d.from ? d.from + ' → ' + (d.to || '') : ''],
  }[coll] || [];
  return parts.filter(x => x !== undefined && x !== null && String(x).trim() !== '').map(x => String(x).trim().replace(/\s+/g, ' ')).join(' · ').slice(0, 140) || coll;
}

function mount(app, D) {
  const { q, pool, auth, staff, wrap, limit, okId, COLLS, SECTION_COLLS, denyOf, allowedOf, loadAll, scopeState, wsAudit } = D;
  const mayTrash = u => !!(u.is_owner || u.super || u.role === 'admin');
  const blockedColls = async u => new Set([...await denyOf(u)].flatMap(k => SECTION_COLLS[k] || []));

  // GET /api/history?c=inv&id=xyz -> who changed this record, when and which fields
  app.get('/api/history', limit('hist', 120, 60e3), auth(), staff, wrap(async (req, res) => {
    const c = String(req.query.c || ''), id = String(req.query.id || '');
    if (!COLLS.has(c) || !okId(id)) return res.status(400).json({ error: 'bad' });
    if ((await blockedColls(req.u)).has(c)) return res.status(403).json({ error: 'section' });
    const A = allowedOf(req.u);
    if (A) { const { DB } = await loadAll(req.ws), V = scopeState(DB, A); if (!(V[c] || []).some(r => r.id === id)) return res.status(404).json({ error: 'none' }); }
    const key = c + '/' + id;
    const rows = (await q(`SELECT a.at, a.action, a.detail, CASE WHEN u.is_owner AND u.super THEN 'CIO' ELSE u.name END AS by FROM audit a LEFT JOIN users u ON u.id=a.user_id
      WHERE COALESCE(a.ws,'main')=$1 AND ((a.action='sync' AND (a.detail->'up' ? $2::text OR a.detail->'del' ? $2::text)) OR (a.target=$2::text AND a.action IN ('ai.save','ai.delete','trash.restore')))
      ORDER BY a.at DESC LIMIT 80`, [req.ws, key])).rows;
    const items = rows.map(r => {
      const d = r.detail || {};
      if (r.action === 'sync') { const gone = Array.isArray(d.del) && d.del.includes(key), ch = d.chg && d.chg[key]; return { at: r.at, by: r.by || '', act: gone ? 'delete' : ch === 'new' ? 'new' : 'edit', f: Array.isArray(ch) ? CIO.maskDiff(req.cio, ch) : [] }; }
      if (r.action === 'ai.save') return { at: r.at, by: (r.by || '') + ' (AI)', act: d.created ? 'new' : 'edit', f: (d.fields || []).map(x => [String(x)]) };
      if (r.action === 'ai.delete') return { at: r.at, by: (r.by || '') + ' (AI)', act: 'delete', f: [] };
      return { at: r.at, by: r.by || '', act: 'restore', f: [] };
    });
    res.json({ items });
  }));

  // the Trash: owner and admins only
  app.get('/api/trash', auth(), staff, wrap(async (req, res) => {
    if (!mayTrash(req.u)) return res.status(403).json({ error: 'role' });
    const blocked = await blockedColls(req.u);
    const rows = (await q(`SELECT t.id, t.coll, t.rid, t.data, t.deleted_at, t.via, CASE WHEN u.is_owner AND u.super THEN 'CIO' ELSE u.name END AS by FROM trash t LEFT JOIN users u ON u.id=t.deleted_by
      WHERE t.ws=$1 AND t.deleted_at > now() - make_interval(days => $2::int) ORDER BY t.deleted_at DESC LIMIT 400`, [req.ws, KEEP_DAYS])).rows;
    res.json({ days: KEEP_DAYS, items: rows.filter(r => !blocked.has(r.coll)).map(r => ({ id: String(r.id), c: r.coll, rid: r.rid, at: r.deleted_at, by: r.by || '', via: r.via || 'site', label: label(r.coll, r.data) })) });
  }));
  app.post('/api/trash/:id/restore', limit('trashr', 60, 60e3), auth(), staff, wrap(async (req, res) => {
    if (!mayTrash(req.u)) return res.status(403).json({ error: 'role' });
    const tid = /^\d{1,15}$/.test(req.params.id) ? req.params.id : null; if (!tid) return res.status(400).json({ error: 'bad' });
    const r = (await q('SELECT * FROM trash WHERE id=$1 AND ws=$2', [tid, req.ws])).rows[0]; if (!r) return res.status(404).json({ error: 'none' });
    if ((await blockedColls(req.u)).has(r.coll)) return res.status(403).json({ error: 'section' });
    const cl = await pool.connect(); let back = [];
    try {
      await cl.query('BEGIN');
      const put = async t => {
        const ex = await cl.query('SELECT 1 FROM records WHERE ws=$1 AND coll=$2 AND id=$3', [req.ws, t.coll, t.rid]);
        if (ex.rows.length) return false;
        await cl.query('INSERT INTO records(ws,coll,id,data,updated_by) VALUES($1,$2,$3,$4,$5)', [req.ws, t.coll, t.rid, JSON.stringify(t.data), req.u.id]);
        await cl.query('DELETE FROM trash WHERE id=$1', [t.id]); back.push({ c: t.coll, id: t.rid, d: t.data }); return true;
      };
      if (!(await put(r))) { await cl.query('ROLLBACK'); return res.status(409).json({ error: 'exists' }); }
      if (r.coll === 'trucks' || r.coll === 'trailers') {   // what was removed together with the unit (its documents, plans, issues...) comes back with it
        const rel = (await cl.query(`SELECT * FROM trash WHERE ws=$1 AND id<>$2 AND deleted_by IS NOT DISTINCT FROM $3 AND abs(extract(epoch FROM deleted_at - $4::timestamptz)) < 120
          AND (data->>'truck'=$5 OR data->>'uid'=$5 OR data->>'trailer'=$5) AND coll<>'trucks' AND coll<>'trailers'`, [req.ws, r.id, r.deleted_by, r.deleted_at, r.rid])).rows;
        for (const t of rel) await put(t);
      }
      await cl.query('COMMIT');
    } catch (e) { await cl.query('ROLLBACK').catch(() => {}); throw e; } finally { cl.release(); }
    wsAudit(req, 'trash.restore', r.coll + '/' + r.rid, { also: back.length - 1 });
    res.json({ ok: true, back });
  }));
  app.delete('/api/trash/:id', limit('trashd', 60, 60e3), auth(), staff, wrap(async (req, res) => {   // empty one item for good
    if (!mayTrash(req.u)) return res.status(403).json({ error: 'role' });
    if (!/^\d{1,15}$/.test(req.params.id)) return res.status(400).json({ error: 'bad' });
    const r = await q('DELETE FROM trash WHERE id=$1 AND ws=$2 RETURNING coll,rid', [req.params.id, req.ws]);
    if (r.rows[0]) wsAudit(req, 'trash.purge', r.rows[0].coll + '/' + r.rows[0].rid, {});
    res.json({ ok: true });
  }));
}

const purge = q => q("DELETE FROM trash WHERE deleted_at < now() - make_interval(days => $1::int)", [KEEP_DAYS]).then(r => r.rowCount);
module.exports = { diffOf, label, mount, purge, canon, KEEP_DAYS };
