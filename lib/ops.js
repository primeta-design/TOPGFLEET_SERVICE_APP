'use strict';
// Operations: the daily copy of the data (kept 30 days on the server, and in S3-compatible storage when it is set up),
// the self-check after each copy, the full download with pictures, "Restore from a copy", and the nightly housekeeping.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { pipeline } = require('stream/promises');
const BK = require('./backup'), Z = require('./zipx'), S3 = require('./s3'), TRASH = require('./trash'), HEALTH = require('./health');

const KEEP_DAYS = 30, MAX_UPLOAD = 1.5 * 1024 ** 3, FULL_CAP = 1.2 * 1024 ** 3, MIRROR_PER_RUN = 1.5 * 1024 ** 3, MIRROR_FILES_PER_RUN = 600;
const KV_NEVER = new Set(['tgbot', 'telem', 'tg_state', 'bkState', 'backup', 'health', 'errDigest']);   // secrets and bookkeeping never go into a copy
const PERMISSION_KV = new Set(['prioEd', 'compEd', 'intEd', 'stEd', 'pkDel', 'pkSend', 'pinMove', 'ptiTrigEd', 'cfgEd', 'tmAcc', 'apprv', 'pageRead', 'pageDeny', 'seed14']);   // who may do what: never brought back from a copy
const rid = () => crypto.randomBytes(8).toString('hex');
const SNAP_RE = /^(topgfleet|pre-restore)-[0-9A-Za-z_-]{1,40}\.zip$/;
const dayOfName = n => { const m = /(\d{4}-\d\d-\d\d)/.exec(n); return m ? m[1] : null; };

function make(D) {
  const { q, pool, DATA_DIR, TG } = D;
  const bdir = ws => path.join(DATA_DIR, 'backups', ws.replace(/[^A-Za-z0-9_-]/g, '_')), tdir = () => path.join(DATA_DIR, 'tmp');
  const mk = d => fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  const kvAllowed = k => !KV_NEVER.has(k);
  const restorable = k => (D.SETTING_KEYS.includes(k) || D.KV_FLEET.has(k) || k === 'brand' || k === 'parkSched') && !PERMISSION_KV.has(k);
  const tzOf = async ws => { const v = await D.kvGet(ws, 'tg'); return (v && v.tz) || 'America/Chicago'; };
  const state = async ws => (await D.kvGet(ws, 'bkState')) || {};
  const H = HEALTH.make(D);
  const putState = (ws, v) => D.saveKv(ws, 'bkState', v, null);

  /* ---------- the files that make up one copy ---------- */
  async function gather(ws, day) {
    const { DB, S } = await D.loadAll(ws), users = await D.usersMap(ws);
    const kv = Object.fromEntries((await q('SELECT key,value FROM kv WHERE ws=$1', [ws])).rows.filter(r => kvAllowed(r.key)).map(r => [r.key, r.value]));
    const files = (await q('SELECT id,name,mime,size,uploaded_by,created_at FROM files WHERE ws=$1 ORDER BY created_at', [ws])).rows;
    const counts = {}; for (const c of D.COLLS) counts[c] = (DB[c] || []).length;
    const entries = BK.entries(DB, S, { today: day, users });
    entries.push({ name: 'kv.json', data: JSON.stringify({ kv }) }, { name: 'files.json', data: JSON.stringify(files) });
    return { entries, counts, kvN: Object.keys(kv).length, files };
  }
  const manifestOf = (ws, day, g, extra) => JSON.stringify({ app: 'TOPGFLEET', format: 2, ws, day, at: new Date().toISOString(), counts: g.counts, kv: g.kvN, files: g.files.length, ...extra }, null, 1);

  /* ---------- a copy of the data (no pictures) on the server ---------- */
  async function snapshot(ws, o = {}) {
    const tz = await tzOf(ws), day = o.day || TG.nowIn(tz).date, dir = bdir(ws); mk(dir);
    const name = o.name || `topgfleet-${day}.zip`, final = path.join(dir, name), tmp = final + '.tmp';
    const g = await gather(ws, day), w = await new Z.ZipWriter(tmp).open();
    try { for (const e of g.entries) await w.addBuffer(e.name, e.data); await w.addBuffer('manifest.json', manifestOf(ws, day, g, { kind: o.kind || 'daily', pictures: false })); const r = await w.finish(); fs.renameSync(tmp, final); return { file: final, name, bytes: r.bytes, counts: g.counts, day, nFiles: g.files.length }; }
    catch (e) { await w.abort(); throw e; }
  }
  // read the copy back: every entry's checksum, and the numbers in it against what was meant to go in
  async function selfCheck(file, counts) {
    const bad = await Z.verifyZip(file); if (bad.length) return { ok: false, why: 'checksum', bad };
    const z = await Z.openZip(file);
    try {
      const d = JSON.parse((await z.read(z.by.get('data.json'))).toString()), col = d.collections || {};
      for (const c of Object.keys(counts)) if ((col[c] || []).length !== counts[c]) return { ok: false, why: 'count ' + c };
      if (!z.by.get('manifest.json') || !z.by.get('kv.json') || !z.by.get('files.json')) return { ok: false, why: 'missing part' };
      return { ok: true };
    } catch (e) { return { ok: false, why: String(e.message).slice(0, 120) }; } finally { await z.close(); }
  }
  function retention(ws) {
    const dir = bdir(ws), cut = Date.now() - KEEP_DAYS * 864e5; let n = 0;
    try { for (const f of fs.readdirSync(dir)) { if (!SNAP_RE.test(f)) { if (/\.tmp$/.test(f)) { try { fs.unlinkSync(path.join(dir, f)); } catch { } } continue; } const p = path.join(dir, f), d = dayOfName(f), at = d ? Date.parse(d + 'T12:00:00Z') : fs.statSync(p).mtimeMs; if (at < cut) { fs.unlinkSync(p); n++; } } } catch { }
    return n;
  }
  const listSnaps = ws => { try { return fs.readdirSync(bdir(ws)).filter(f => SNAP_RE.test(f)).map(f => { const st = fs.statSync(path.join(bdir(ws), f)); return { name: f, bytes: st.size, at: st.mtime.toISOString(), day: dayOfName(f) }; }).sort((a, b) => b.at.localeCompare(a.at)); } catch { return []; } };

  /* ---------- the off-site copy ---------- */
  async function s3sync(ws, file, name) {
    const c = TG.STAGING ? null : S3.cfg(); if (!c) return { s3: 'off' };   // a test copy of the site never writes to the real bucket
    try {
      await S3.put(c, `${ws}/snapshots/${name}`, file, 'application/zip');
      let up = 0;
      if (process.env.BACKUP_FILES !== 'none') {   // pictures and PDFs: each file goes up once (files never change), a bounded amount per night
        const pre = `${ws}/files/`, have = new Set((await S3.list(c, pre)).map(o => o.key.slice(pre.length)));
        let left = MIRROR_PER_RUN;
        for (const r of (await q('SELECT id,mime,size FROM files WHERE ws=$1 ORDER BY created_at DESC', [ws])).rows) {
          if (have.has(r.id) || r.size > left || up >= MIRROR_FILES_PER_RUN) continue;
          const fp = path.join(DATA_DIR, r.id); if (!fs.existsSync(fp)) continue;
          await S3.put(c, pre + r.id, fp, r.mime); up++; left -= r.size;
        }
      }
      const cut = new Date(Date.now() - KEEP_DAYS * 864e5).toISOString().slice(0, 10); let gone = 0;
      for (const o of await S3.list(c, `${ws}/snapshots/`)) { const d = dayOfName(o.key); if (d && d < cut) { await S3.del(c, o.key); gone++; } }
      return { s3: 'ok', up, gone, bucket: c.bucket };
    } catch (e) { return { s3: 'fail', s3err: String(e.message).slice(0, 200) }; }
  }

  async function alertOwners(ws, html) {
    try {
      const X = await TG.botFor(ws); if (!TG.enabled(X)) return 0;
      const rows = (await q('SELECT c.chat_id FROM tg_chats c JOIN users u ON u.id=c.user_id WHERE u.ws=$1 AND u.is_owner AND NOT u.disabled', [ws])).rows; let n = 0;
      for (const r of rows) { const x = await TG.sendTo(X, r.chat_id, html); if (x && x.ok) n++; } return n;
    } catch { return 0; }
  }

  /* ---------- one full run for a workspace: copy, check, off-site, tidy, remember ---------- */
  const running = new Set();
  async function runBackup(ws, o = {}) {
    if (running.has(ws)) return { busy: true, ...(await state(ws)) }; running.add(ws);
    const t0 = Date.now(), prev = await state(ws); let st;
    try {
      const sn = await snapshot(ws, { kind: o.kind || 'daily' }), chk = await selfCheck(sn.file, sn.counts), off = chk.ok ? await s3sync(ws, sn.file, sn.name) : { s3: S3.cfg() ? 'skipped' : 'off' };
      const removed = retention(ws);
      st = { day: sn.day, at: new Date().toISOString(), ok: chk.ok, why: chk.ok ? undefined : chk.why, bytes: sn.bytes, counts: sn.counts, nFiles: sn.nFiles, name: sn.name, ms: Date.now() - t0, removed, ...off, alertDay: prev.alertDay };
    } catch (e) { st = { day: prev.day, at: new Date().toISOString(), ok: false, why: String(e.message).slice(0, 200), ms: Date.now() - t0, s3: prev.s3, alertDay: prev.alertDay }; }
    finally { running.delete(ws); }
    const bad = !st.ok || st.s3 === 'fail', today = st.day || new Date().toISOString().slice(0, 10);
    if (bad && st.alertDay !== today) { st.alertDay = today; await alertOwners(ws, `⚠️ <b>The daily backup has a problem</b>\n${!st.ok ? 'The copy could not be made or did not pass the check: ' + (st.why || '') : 'The copy is on the server, but the off-site upload failed: ' + (st.s3err || '')}\nOpen Settings → Data &amp; backup.`); }
    await putState(ws, st); D.auditWs(ws, null, 'backup.run', st.name || null, { ok: st.ok, s3: st.s3, bytes: st.bytes }, null);
    return st;
  }

  /* ---------- the full download: data + pictures and PDFs in one zip ---------- */
  let fullBusy = 0;
  async function fullZip(ws) {
    const tz = await tzOf(ws), day = TG.nowIn(tz).date; mk(tdir()); const file = path.join(tdir(), `full-${ws}-${rid()}.zip`);
    const g = await gather(ws, day), w = await new Z.ZipWriter(file).open(), skipped = []; let inc = 0, used = 0;
    try {
      for (const e of g.entries) await w.addBuffer(e.name, e.data);
      for (const f of g.files) {
        const fp = path.join(DATA_DIR, f.id); if (!fs.existsSync(fp)) { skipped.push({ id: f.id, name: f.name, why: 'missing' }); continue; }
        if (/^video\//.test(f.mime)) { skipped.push({ id: f.id, name: f.name, why: 'video' }); continue; }
        if (used + f.size > FULL_CAP) { skipped.push({ id: f.id, name: f.name, why: 'size' }); continue; }
        if (await w.addFile('files/' + f.id, fp)) { inc++; used += f.size; } else skipped.push({ id: f.id, name: f.name, why: 'size' });
      }
      await w.addBuffer('manifest.json', manifestOf(ws, day, g, { kind: 'full', pictures: true, filesIncluded: inc, skipped: skipped.slice(0, 500) }));
      const r = await w.finish(); return { file, bytes: r.bytes, day, inc, skipped: skipped.length };
    } catch (e) { await w.abort(); throw e; }
  }

  /* ---------- restore ---------- */
  const pend = new Map();   // token -> { ws, file, at, uid }
  const dropPend = t => { const p = pend.get(t); if (p) { try { fs.unlinkSync(p.file); } catch { } pend.delete(t); } };
  setInterval(() => { for (const [t, p] of pend) if (Date.now() - p.at > 30 * 60e3) dropPend(t); }, 5 * 60e3).unref();
  const readJson = async (z, name, max) => { const en = z.by.get(name); if (!en) return null; return JSON.parse((await z.read(en, max)).toString('utf8')); };
  const recOk = r => r && typeof r === 'object' && !Array.isArray(r) && D.okId(r.id) && JSON.stringify(r).length <= 100000;

  async function preview(ws, file) {
    let bad; try { bad = await Z.verifyZip(file); } catch (e) { return { error: 'format' }; }
    if (bad.length) return { error: 'corrupt', bad: bad.slice(0, 5) };
    const z = await Z.openZip(file);
    try {
      const data = await readJson(z, 'data.json', 200e6), man = (await readJson(z, 'manifest.json', 5e6)) || {};
      if (!data || data.app !== 'TOPGFLEET' || !data.collections || typeof data.collections !== 'object') return { error: 'format' };
      if (man.ws && man.ws !== ws) return { error: 'other_ws', ws: man.ws };
      const cur = await D.loadAll(ws), rows = [], canon = TRASH.canon;
      for (const c of D.COLLS) {
        const inFile = (Array.isArray(data.collections[c]) ? data.collections[c] : []).filter(recOk), now = new Map((cur.DB[c] || []).map(r => [r.id, r])), ids = new Set(inFile.map(r => r.id));
        let add = 0, change = 0; for (const r of inFile) { const o = now.get(r.id); if (!o) add++; else if (canon(o) !== canon(r)) change++; }
        rows.push({ c, file: inFile.length, now: now.size, add, change, remove: [...now.keys()].filter(i => !ids.has(i)).length });
      }
      const pics = z.entries.filter(e => /^files\/[A-Za-z0-9_-]{1,40}$/.test(e.name)).length;
      const token = rid() + rid(); return { ok: true, token, rows, day: man.day || data.exported || '', kind: man.kind || 'old', pics, hasKv: !!z.by.get('kv.json'), bytes: fs.statSync(file).size };
    } catch (e) { return { error: 'format' }; } finally { await z.close(); }
  }

  async function apply(ws, file, mode, uid) {
    const z = await Z.openZip(file);
    try {
      const data = await readJson(z, 'data.json', 200e6); if (!data || !data.collections) return { error: 'format' };
      const man = (await readJson(z, 'manifest.json', 5e6)) || {}; if (man.ws && man.ws !== ws) return { error: 'other_ws' };
      const kvj = await readJson(z, 'kv.json', 100e6), filesj = (await readJson(z, 'files.json', 100e6)) || [];
      const safety = await snapshot(ws, { name: `pre-restore-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.zip`, kind: 'pre-restore' });   // the way back
      const replace = mode === 'replace', done = {}, cl = await pool.connect();
      try {
        await cl.query('BEGIN');
        for (const c of D.COLLS) {
          const list = (Array.isArray(data.collections[c]) ? data.collections[c] : []).filter(recOk); if (!(c in data.collections)) continue;
          if (replace) {
            const ids = list.map(r => r.id);
            await cl.query("INSERT INTO trash(ws,coll,rid,data,deleted_by,via) SELECT ws,coll,id,data,$3,'restore' FROM records WHERE ws=$1 AND coll=$2 AND NOT (id = ANY($4))", [ws, c, uid, ids]);
            await cl.query('DELETE FROM records WHERE ws=$1 AND coll=$2 AND NOT (id = ANY($3))', [ws, c, ids]);
          }
          let n = 0;
          for (let i = 0; i < list.length; i += 400) {
            const part = list.slice(i, i + 400).map(r => ({ id: r.id, data: r }));
            const r = await cl.query(`INSERT INTO records(ws,coll,id,data,updated_by) SELECT $1,$2,x.id,x.data,$3 FROM jsonb_to_recordset($4::jsonb) AS x(id text, data jsonb) ON CONFLICT (ws,coll,id) DO ${replace ? 'UPDATE SET data=EXCLUDED.data, updated_at=now(), updated_by=EXCLUDED.updated_by' : 'NOTHING'}`, [ws, c, uid, JSON.stringify(part)]);
            n += r.rowCount;
          }
          done[c] = n;
        }
        const kv = kvj && kvj.kv && typeof kvj.kv === 'object' ? kvj.kv : (data.settings || {}); let kvn = 0;
        for (const [k, v] of Object.entries(kv)) {
          if (!restorable(k) || v === undefined || JSON.stringify(v).length > 400000) continue;
          const r = await cl.query(`INSERT INTO kv(ws,key,value,updated_by) VALUES($1,$2,$3,$4) ON CONFLICT (ws,key) DO ${replace ? 'UPDATE SET value=EXCLUDED.value, updated_at=now(), updated_by=EXCLUDED.updated_by' : 'NOTHING'}`, [ws, k, JSON.stringify(v), uid]); kvn += r.rowCount;
        }
        await cl.query('COMMIT'); done._kv = kvn;
      } catch (e) { await cl.query('ROLLBACK').catch(() => { }); throw e; } finally { cl.release(); }
      // pictures and PDFs: the ones in the zip, then (when off-site storage is set up) the rest from there
      let pics = 0, pulled = 0; const have = new Set((await q('SELECT id FROM files WHERE ws=$1', [ws])).rows.map(r => r.id)), meta = new Map(filesj.filter(f => f && D.okId(f.id)).map(f => [f.id, f]));
      const s3c = S3.cfg(); mk(DATA_DIR);
      const addRow = async (id, m) => { const sz = fs.existsSync(path.join(DATA_DIR, id)) ? fs.statSync(path.join(DATA_DIR, id)).size : 0; const r = await q('INSERT INTO files(id,name,mime,size,path,uploaded_by,ws) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING', [id, String((m && m.name) || 'file').slice(0, 120), String((m && m.mime) || 'application/octet-stream').slice(0, 80), sz, id, null, ws]); return r.rowCount; };
      for (const en of z.entries) {
        const m = /^files\/([A-Za-z0-9_-]{1,40})$/.exec(en.name); if (!m || have.has(m[1])) continue;
        const dest = path.join(DATA_DIR, m[1]); if (!fs.existsSync(dest)) { try { await z.extract(en, dest, 25 * 1024 * 1024); } catch { continue; } }
        if (await addRow(m[1], meta.get(m[1]))) { pics++; have.add(m[1]); }
      }
      for (const [id, m] of meta) {
        if (have.has(id)) continue; const dest = path.join(DATA_DIR, id);
        if (!fs.existsSync(dest) && s3c && pulled < 2000) { try { await S3.get(s3c, `${ws}/files/${id}`, dest); pulled++; } catch { try { fs.unlinkSync(dest); } catch { } } }
        if (fs.existsSync(dest) && await addRow(id, m)) have.add(id);
      }
      return { ok: true, done, pics, pulled, safety: safety.name };
    } finally { await z.close(); }
  }

  /* ---------- the nightly job ---------- */
  let busy = false, lastHouse = '';
  async function housekeeping() {
    const day = new Date().toISOString().slice(0, 10); if (lastHouse === day) return; lastHouse = day;
    try { await TRASH.purge(q); } catch (e) { console.error('ops trash', e.message); }
    try { await q("DELETE FROM usage_stats WHERE day < now() - interval '400 days'"); await q("DELETE FROM client_errors WHERE at < now() - interval '30 days'"); } catch (e) { console.error('ops stats', e.message); }
    try { await q("DELETE FROM tg_msgs WHERE at < now() - interval '90 days'"); } catch (e) { console.error('ops tg msgs', e.message); }   // what the bot read in its groups is kept 90 days (AI unit check)
    try { const t = tdir(); if (fs.existsSync(t)) for (const f of fs.readdirSync(t)) { const p = path.join(t, f); if (Date.now() - fs.statSync(p).mtimeMs > 3600e3) fs.unlinkSync(p); } } catch { }
  }
  async function tick() {
    if (busy || process.env.OPS_OFF === '1') return; busy = true;
    try {
      await housekeeping();
      for (const w of (await q('SELECT id FROM workspaces WHERE NOT disabled')).rows) {
        try { await H.watch(w.id, alertOwners); } catch (e) { console.error('ops health', e.message); }
        try { await H.digest(w.id, alertOwners); } catch (e) { console.error('ops error digest', e.message); }
        const st = await state(w.id), n = TG.nowIn(await tzOf(w.id));
        if (st.day === n.date || n.h < 2) continue;   // once a day, after 2 AM company time
        await runBackup(w.id, { kind: 'daily' });
      }
    } catch (e) { console.error('ops tick', e.message); } finally { busy = false; }
  }
  const start = () => { const ms = +process.env.OPS_TICK_MS || 10 * 60e3; setTimeout(tick, +process.env.OPS_FIRST_MS || 90e3).unref(); setInterval(tick, ms).unref(); };

  /* ---------- routes (the owner only) ---------- */
  function mount(app) {
    const { auth, ownerOnly, wrap, limit, wsAudit } = D, S3pub = () => { const c = S3.cfg(); return c ? { on: true, bucket: c.bucket, host: new URL(c.endpoint).host, prefix: c.prefix } : { on: false }; };
    app.get('/api/ops/backup', auth(), ownerOnly, wrap(async (req, res) => {
      const st = await state(req.ws), tz = await tzOf(req.ws);
      res.json({ state: st, snaps: listSnaps(req.ws).slice(0, 40), s3: S3pub(), keepDays: KEEP_DAYS, today: TG.nowIn(tz).date, picsOnServer: (await q('SELECT count(*)::int n, coalesce(sum(size),0)::bigint b FROM files WHERE ws=$1', [req.ws])).rows[0] });
    }));
    app.get('/api/ops/health', limit('health', 60, 10 * 60e3), auth(), ownerOnly, wrap(async (req, res) => { res.set('Cache-Control', 'no-store'); res.json(await H.compute(req.ws)); }));
    app.post('/api/ops/backup/run', limit('bkrun', 8, 10 * 60e3), auth(), ownerOnly, wrap(async (req, res) => { const st = await runBackup(req.ws, { kind: 'manual' }); wsAudit(req, 'backup.now', null, { ok: !!st.ok }); res.json({ state: st }); }));
    app.get('/api/ops/backup/snapshot/:name', limit('bkdl2', 20, 10 * 60e3), auth(), ownerOnly, wrap(async (req, res) => {
      const n = String(req.params.name); if (!SNAP_RE.test(n)) return res.status(400).json({ error: 'bad' });
      const p = path.join(bdir(req.ws), n); if (!fs.existsSync(p)) return res.status(404).json({ error: 'none' });
      wsAudit(req, 'backup.download', n, {}); res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${n}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); fs.createReadStream(p).pipe(res);
    }));
    app.get('/api/ops/backup/full', limit('bkfull', 4, 10 * 60e3), auth(), ownerOnly, wrap(async (req, res) => {
      if (fullBusy >= 1) return res.status(429).json({ error: 'busy' }); fullBusy++; let r;
      try { r = await fullZip(req.ws); } catch (e) { fullBusy--; throw e; }
      wsAudit(req, 'backup.full', null, { bytes: r.bytes, pics: r.inc });
      res.set({ 'Content-Type': 'application/zip', 'Content-Length': r.bytes, 'Content-Disposition': `attachment; filename="topgfleet-full-${r.day}.zip"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      const rs = fs.createReadStream(r.file), fin = () => { if (fullBusy) fullBusy--; try { fs.unlinkSync(r.file); } catch { } fullBusy = Math.max(0, fullBusy); };
      let ended = false; const once = () => { if (!ended) { ended = true; fin(); } }; res.on('close', once); res.on('finish', once); rs.on('error', once); rs.pipe(res);
    }));
    app.post('/api/ops/backup/s3test', limit('s3t', 10, 10 * 60e3), auth(), ownerOnly, wrap(async (req, res) => {
      const c = S3.cfg(); if (!c) return res.json({ ok: false, error: 'off' });
      try { const k = `${req.ws}/_check-${rid()}.txt`; await S3.put(c, k, Buffer.from('topgfleet check ' + new Date().toISOString()), 'text/plain'); const back = await S3.get(c, k); await S3.del(c, k); res.json({ ok: /topgfleet check/.test(back), bucket: c.bucket }); }
      catch (e) { res.json({ ok: false, error: String(e.message).slice(0, 200) }); }
    }));
    // restore: 1) the zip goes up and is read, 2) the owner sees what would change, 3) it is applied (a safety copy is made first)
    app.post('/api/ops/restore/upload', limit('rsup', 6, 10 * 60e3), auth(), ownerOnly, wrap(async (req, res) => {
      const len = +req.headers['content-length'] || 0; if (len > MAX_UPLOAD) return res.status(413).json({ error: 'big' });
      mk(tdir()); const file = path.join(tdir(), `restore-${req.ws}-${rid()}.zip`); let n = 0, over = false;
      req.on('data', c => { n += c.length; if (n > MAX_UPLOAD) { over = true; req.unpipe(); req.resume(); } });
      try { await pipeline(req, fs.createWriteStream(file, { mode: 0o600 })); } catch (e) { try { fs.unlinkSync(file); } catch { } return res.status(400).json({ error: 'upload' }); }
      if (over || !n) { try { fs.unlinkSync(file); } catch { } return res.status(over ? 413 : 400).json({ error: over ? 'big' : 'empty' }); }
      const p = await preview(req.ws, file); if (!p.ok) { try { fs.unlinkSync(file); } catch { } return res.status(422).json(p); }
      for (const [t, v] of pend) if (v.ws === req.ws) dropPend(t);
      pend.set(p.token, { ws: req.ws, file, at: Date.now(), uid: req.u.id }); res.json(p);
    }));
    app.post('/api/ops/restore/apply', limit('rsap', 6, 10 * 60e3), auth(), ownerOnly, wrap(async (req, res) => {
      const b = req.body || {}, p = pend.get(String(b.token || '')); if (!p || p.ws !== req.ws) return res.status(404).json({ error: 'expired' });
      if (b.mode !== 'replace' && b.mode !== 'missing') return res.status(400).json({ error: 'bad' });
      if (String(b.confirm || '').trim().toUpperCase() !== 'RESTORE') return res.status(400).json({ error: 'confirm' });
      let r; try { r = await apply(req.ws, p.file, b.mode, req.u.id); } catch (e) { console.error('restore', e); return res.status(500).json({ error: 'server' }); }
      dropPend(String(b.token)); if (r.error) return res.status(422).json(r);
      wsAudit(req, 'backup.restore', null, { mode: b.mode, done: r.done, pics: r.pics, pulled: r.pulled, safety: r.safety }); res.json(r);
    }));
    app.post('/api/ops/restore/cancel', auth(), ownerOnly, wrap(async (req, res) => { const t = String((req.body || {}).token || ''); const p = pend.get(t); if (p && p.ws === req.ws) dropPend(t); res.json({ ok: true }); }));
  }
  return { start, tick, mount, snapshot, selfCheck, runBackup, retention, listSnaps, fullZip, preview, apply, housekeeping, alertOwners, state, health: H };
}
module.exports = { make, KEEP_DAYS, SNAP_RE };
