'use strict';
/* PTI (pre-trip inspection) through the drivers' Telegram groups.
   - The bot is added to a driver group. It reads the group name, finds the truck number in it ("RAWDEAL 8136 Clay") and
     links the group to that truck (so it knows the truck and its company).
   - Every day at the set time (default 9:30) it asks each linked truck for this week's PTI, until one is accepted.
   - A team member (someone linked to the site, not a driver) replies to the driver's video with the trigger word:
     the PTI counts for the week, and the driver's videos go to the PTI Outsource group as one post (album),
     in the company's topic, with the unit and the company written under it. No more reminders until next week.
   - The week runs Sunday → Saturday. Everything is kept in kv 'ptiBot' (server-only, the site reads it through /api/pti). */

const KEY = 'ptiBot', KEEP_WEEKS = 26, VID_KEEP_H = 8 * 24, WIN_S = 5 * 60;   // photos / videos are kept 8 days; a PTI = the files sent 5 min before / after the one replied to
const fs = require('fs'), path = require('path');
const FLOW = require('./tgflow');
const CIO = require('./cio');   // the platform owner is "CIO" in every name that is shown or posted
const DEF_TIME = '09:30';

function make(ctx) {
  const { D, api, send, linkedUser, nowIn, esc } = ctx;
  const ws = ctx.ws || 'main';
  const loadAll = () => D.loadAll(ws);   // this bot's workspace
  const apiForm = ctx.apiForm || (async () => ({ ok: false, description: 'no upload' }));

  /* ---------- state (one JSON per workspace, changes are serialised) ---------- */
  let chain = Promise.resolve();
  const load = async () => { const r = await D.q('SELECT value FROM kv WHERE ws=$1 AND key=$2', [ws, KEY]); const v = r.rows[0] && r.rows[0].value; return v && typeof v === 'object' ? v : {}; };
  const store = st => D.q('INSERT INTO kv(ws,key,value) VALUES($1,$2,$3) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [ws, KEY, JSON.stringify(st)]);
  const norm = st => { st.groups = st.groups || {}; st.topics = st.topics || {}; st.vids = st.vids || {}; st.weeks = st.weeks || {}; st.members = st.members || {}; st.fids = st.fids || {}; st.coTopic = st.coTopic || {}; st.dv = st.dv || {}; st.iss = st.iss || {}; return st; };
  function withState(fn) { const p = chain.then(async () => { const st = norm(await load()); const r = await fn(st); await store(st); return r; }); chain = p.catch(() => {}); return p; }
  const readState = async () => norm(await load());

  /* ---------- dates ---------- */
  const U = s => { const [y, m, d] = String(s).split('-').map(Number); return Date.UTC(y, m - 1, d); };
  const iso = ms => new Date(ms).toISOString().slice(0, 10);
  const weekOf = date => iso(U(date) - new Date(U(date)).getUTCDay() * 864e5);   // the Sunday the week starts on
  const tzOf = S => (S.tg && S.tg.tz) || 'America/Chicago';
  const usD = s => { const a = String(s || '').split('-'); return a.length === 3 ? `${a[1]}/${a[2]}/${a[0]}` : '–'; };

  /* ---------- group name → truck ---------- */
  const low = s => String(s || '').trim().toLowerCase();
  const unitKey = num => { const m = String(num || '').match(/^\s*#?\s*([A-Za-z0-9][A-Za-z0-9-]*)/); return m ? m[1].toLowerCase() : ''; };   // "#3522 - PATRICK PETIT" → "3522"
  const coWords = n => low(n).replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(llc|inc|corp|co|ltd|logistics|trucking|transport|transportation|freight|express|cargo|group|lines?|carriers?|services?)\b/g, ' ').replace(/\s+/g, ' ').trim();
  function matchTitle(title, DB, S) {
    const toks = String(title || '').split(/[^A-Za-z0-9-]+/).map(low).filter(Boolean); if (!toks.length) return null;
    const trucks = (DB.trucks || []).filter(t => unitKey(t.num) && !t.archived);
    let c = trucks.filter(t => toks.includes(unitKey(t.num)));
    if (!c.length) { const nz = s => s.replace(/^0+(?=\d)/, ''); const tz = toks.map(nz); c = trucks.filter(t => /^\d+$/.test(unitKey(t.num)) && tz.includes(nz(unitKey(t.num)))); }
    if (c.length > 1) {   // the same number in two companies: the company name in the group name decides
      const tl = ' ' + coWords(title) + ' ';
      const byCo = c.filter(t => { const co = (S.comps || []).find(x => x.id === t.company); const w = co && coWords(co.n).split(' ')[0]; return w && w.length >= 2 && tl.includes(' ' + w + ' '); });
      if (byCo.length === 1) c = byCo;
    }
    return c.length === 1 ? c[0] : null;
  }
  async function linkTruck(chat, truckId, by) {
    await D.q("UPDATE records SET data = data - 'tg', updated_at = now() WHERE coll='trucks' AND data->>'tg' = $1 AND id <> $2 AND ws=$3", [String(chat), truckId, ws]);
    const r = await D.q("UPDATE records SET data = data || $2::jsonb, updated_at = now(), updated_by = $3 WHERE coll='trucks' AND id=$1 AND ws=$4 RETURNING data->>'num' AS num", [truckId, JSON.stringify({ tg: String(chat) }), by || null, ws]);
    return r.rows[0] || null;
  }
  const truckOfChat = (DB, chat) => (DB.trucks || []).find(t => String(t.tg || '') === String(chat));
  const coName = (S, id) => { const c = (S.comps || []).find(x => x.id === id); return c ? c.n : ''; };
  const driverName = (DB, t) => { const d = (DB.drivers || []).filter(x => x.truck === t.id).map(x => x.name).filter(Boolean); return d.join(' & '); };

  // record a group; when it is new or renamed, try to link it from its name
  async function seeGroup(chat, title, { renamed } = {}) {
    const { DB, S } = await loadAll(), id = String(chat.id);
    const linked = truckOfChat(DB, id);
    let res = null;
    await withState(async st => {
      const g = st.groups[id] || {}, isNew = !st.groups[id];
      st.groups[id] = { ...g, title: title || g.title || '', at: Date.now() };
      if (linked && !renamed) { st.groups[id].truck = linked.id; return; }
      if (g.ign || (!isNew && !renamed && g.tried)) return;
      st.groups[id].tried = true;
      const t = matchTitle(title, DB, S);
      if (t && (!linked || linked.id !== t.id)) { const r = await linkTruck(id, t.id, null); if (r) { st.groups[id].truck = t.id; res = { truck: t, S, DB }; } }
      else if (t) st.groups[id].truck = t.id;
      else if (!linked) delete st.groups[id].truck;
    });
    return res;
  }

  /* ---------- who the driver is in each group (to tag him) ---------- */
  // the bot cannot list a group's members; it remembers the people who write in it (not the team, not bots)
  const TEAM = new Map();   // telegram id -> { team, at }
  async function isTeam(uid) { const c = TEAM.get(uid); if (c && Date.now() - c.at < 5 * 60e3) return c.team; const u = await linkedUser(String(uid)).catch(() => null); const team = !!(u && !u.disabled && u.role !== 'driver' && u.role !== 'viewer'); TEAM.set(uid, { team, at: Date.now() }); return team; }
  async function seeMembers(id, users, media) {
    const L = []; for (const f of users) if (f && !f.is_bot && !(await isTeam(f.id))) L.push(f);
    if (!L.length) return;
    await withState(async st => { const M = st.members[id] = st.members[id] || {};
      for (const f of L) { const k = String(f.id), o = M[k] || {}; M[k] = { n: who(f), u: f.username || '', c: (o.c || 0) + 1, med: (o.med || 0) + (media ? 1 : 0), last: Date.now() }; }
      const keys = Object.keys(M); if (keys.length > 30) keys.sort((a, b) => M[a].last - M[b].last).slice(0, keys.length - 30).forEach(k => delete M[k]); });
  }
  const nameToks = s => low(s).split(/[^\p{L}\p{N}]+/u).filter(x => x.length >= 3);
  // suggestion only (never tagged): the people whose name is in the group name (or the truck's drivers' names); else the one who sends photos / videos
  // ONLY the people typed in by hand (g.drv) are ever tagged; what the bot finds by itself is just a suggestion on the site (autoTags)
  function driverTags(st, chat) { const g = st.groups[chat] || {}; return Array.isArray(g.drv) ? g.drv : []; }
  function autoTags(st, chat, truck, DB, title) {
    const g = st.groups[chat] || {};
    const M = st.members[chat] || {}, ids = Object.keys(M); if (!ids.length) return [];
    const ref = new Set([...nameToks(g.alias || ''), ...nameToks(title || g.title || ''), ...(truck ? (DB.drivers || []).filter(d => d.truck === truck.id).flatMap(d => nameToks(d.name)) : [])]);
    const sc = ids.map(k => ({ k, s: nameToks(M[k].n).filter(x => ref.has(x)).length + (M[k].u && ref.has(low(M[k].u)) ? 1 : 0) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s);
    let pick = sc.slice(0, 2).map(x => x.k);
    if (!pick.length) { const md = ids.filter(k => M[k].med > 0); if (md.length === 1) pick = md; else if (ids.length === 1) pick = ids; }
    return pick.map(k => ({ id: k, u: M[k].u || '', n: M[k].n || '' }));
  }
  const mention = x => x.u ? '@' + esc(x.u) : x.id ? `<a href="tg://user?id=${esc(String(x.id))}">${esc(x.n || 'driver')}</a>` : '';

  /* ---------- the Outsource group's topics (one per company) ---------- */
  function learnTopic(m, st) {
    const th = m.message_thread_id; if (!th) return;
    const name = (m.forum_topic_created && m.forum_topic_created.name) || (m.forum_topic_edited && m.forum_topic_edited.name) || (m.reply_to_message && m.reply_to_message.forum_topic_created && m.reply_to_message.forum_topic_created.name);
    if (name) st.topics[String(th)] = String(name).slice(0, 128);
  }
  async function topicFor(S, coId, st, grp) {
    const fix = (st.coTopic || {})[coId]; if (fix) return +fix;   // chosen on the site
    const n = coName(S, coId); if (!n) return null;
    const want = coWords(n).replace(/\s/g, ''); if (!want) return null;
    let best = null, bl = 0;
    for (const [th, name] of Object.entries(st.topics || {})) {
      const have = coWords(name).replace(/\s/g, ''); if (!have) continue;
      const ok = have === want || (Math.min(have.length, want.length) >= 3 && (have.startsWith(want) || want.startsWith(have)));
      if (ok && have.length > bl) { best = th; bl = have.length; }
    }
    if (best) return +best;
    const r = await api('createForumTopic', { chat_id: grp, name: n.replace(/\b(LLC|INC|CORP)\.?$/i, '').trim().slice(0, 128) || n.slice(0, 128) });   // no topic yet: make one (the bot must be an admin that can manage topics)
    if (r && r.ok && r.result) { st.topics[String(r.result.message_thread_id)] = r.result.name; return r.result.message_thread_id; }
    return null;
  }

  /* ---------- videos posted in a truck group ---------- */
  // a PTI is videos and/or photos
  const vidOf = m => {
    if (m.photo && m.photo.length) return { fid: m.photo[m.photo.length - 1].file_id, t: 'photo', dur: 0 };
    if (m.document && /^image\//.test(m.document.mime_type || '')) return { fid: m.document.file_id, t: 'document', dur: 0 };
    if (m.video) return { fid: m.video.file_id, t: 'video', dur: m.video.duration || 0 };
    if (m.video_note) return { fid: m.video_note.file_id, t: 'video', dur: m.video_note.duration || 0, note: 1 };
    if (m.document && /^video\//.test(m.document.mime_type || '')) return { fid: m.document.file_id, t: 'document', dur: 0 };
    return null;
  };
  const who = f => f ? [f.first_name, f.last_name].filter(Boolean).join(' ') || f.username || String(f.id) : '';
  const trigRe = S => { const w = String(S.ptiTrig || '').split(/[,\n]/).map(x => x.trim()).filter(Boolean); if (!w.length) return null; return new RegExp('(^|[^\\p{L}\\p{N}])(' + w.map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?=$|[^\\p{L}\\p{N}])', 'iu'); };

  // when topics are turned on, Telegram makes the group a supergroup with a NEW id: the old id answers "upgraded to a supergroup" with the new one
  async function setPtiGrp(newId) {
    const r0 = await D.q("SELECT value FROM kv WHERE ws=$1 AND key='tg'", [ws]), g = Object.assign({}, (r0.rows[0] && r0.rows[0].value) || {}, { ptiGrp: String(newId) });
    await D.q("INSERT INTO kv(ws,key,value) VALUES($1,'tg',$2) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [ws, JSON.stringify(g)]);
  }
  async function postAlbum(S, DB, truck, vids, approver, date, st) {
    let r = await postAlbum1(S, DB, truck, vids, approver, date, st);
    const mig = r && !r.ok && r.parameters && r.parameters.migrate_to_chat_id;
    if (mig) { await setPtiGrp(mig); S = { ...S, tg: { ...(S.tg || {}), ptiGrp: String(mig) } }; st.topics = {}; r = await postAlbum1(S, DB, truck, vids, approver, date, st); }
    return r;
  }
  async function postAlbum1(S, DB, truck, vids, approver, date, st) {
    approver = CIO.maskStr(await CIO.names(D.q), approver);
    const g = S.tg || {}, grp = g.ptiGrp; if (!grp) return { ok: false, description: 'no PTI group set' };
    const th = await topicFor(S, truck.company, st, grp);
    // when the driver sent the video (the first one), in the company time zone
    const t0 = vids.length ? Math.min(...vids.map(v => v.date || Infinity)) : 0;
    let tm = ''; if (t0 && isFinite(t0)) try { tm = new Intl.DateTimeFormat('en-US', { timeZone: tzOf(S), hour: 'numeric', minute: '2-digit' }).format(new Date(t0 * 1000)); } catch (e) {}
    const cap = [`🚛 <b>Unit ${esc(truck.num)}</b> · ${esc(coName(S, truck.company) || '—')}`, driverName(DB, truck) ? `👤 ${esc(driverName(DB, truck))}` : '', `📅 PTI ${usD(date)}${tm ? ` · 🕑 ${tm}` : ''}${approver ? ` · ✅ ${esc(approver)}` : ''}`].filter(Boolean).join('\n');
    const base = { chat_id: grp, ...(th ? { message_thread_id: th } : {}) };
    // photos and videos go together in albums of 10 (Telegram allows mixing them); files sent as documents go in their own albums
    const V = vids.filter(v => v.t === 'video' || v.t === 'photo'), Dc = vids.filter(v => v.t === 'document');
    const SEND = { video: 'sendVideo', photo: 'sendPhoto', document: 'sendDocument' };
    let res = { ok: true }, first = true;
    const one = async L => {
      if (!L.length) return;
      for (let i = 0; i < L.length; i += 10) {
        const part = L.slice(i, i + 10), c = first ? cap : '';
        if (part.length === 1) res = await api(SEND[part[0].t], { ...base, [part[0].t]: part[0].fid, ...(c ? { caption: c, parse_mode: 'HTML' } : {}) });
        else res = await api('sendMediaGroup', { ...base, media: part.map((v, n) => ({ type: v.t, media: v.fid, ...(c && n === 0 ? { caption: c, parse_mode: 'HTML' } : {}) })) });
        if (res && res.ok) first = false; else break;
      }
    };
    await one(V); if (res.ok) await one(Dc);
    if (!res.ok && th && /thread|topic/i.test(res.description || '')) { delete st.topics[String(th)]; }   // the topic was deleted: forget it, next time a new one is made
    return res;
  }

  /* ---------- DVIR: a driver's inspection report, written in the truck's group ---------- */
  // "DVIR <what is wrong>" at the start of a message (the word is set on the site; empty = off; people linked to the site, the team, can say the word without making a report),
  // with the photos in the same message, or as a reply to them: it becomes an inspection on the site (Inspections → Pending review), the photos are kept with it,
  // and the bot says thank you in the group. A photo album is one report (the words are usually under the first photo).
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const dvWords = S => { const raw = S.dvirTrig === undefined || S.dvirTrig === null ? 'DVIR' : String(S.dvirTrig); return raw.split(/[,\n]/).map(x => x.trim()).filter(Boolean).sort((a, b) => b.length - a.length); };
  const dvRe = S => { const w = dvWords(S); return w.length ? new RegExp('^[^\\p{L}\\p{N}\\n]*(?:' + w.map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?![\\p{L}\\p{N}])', 'imu') : null; };
  // text that only says "all is fine" is OK; anything else the driver wrote is a defect (the office looks at every report anyway)
  const OK_PH = ['all good', 'all ok', 'all okay', 'all clear', 'all fine', 'everything ok', 'everything okay', 'everything is ok', 'everything good', 'everything is good', 'everything is fine', 'no defects', 'no defect', 'no issues', 'no issue', 'no problems', 'no problem', 'no damage', 'without defects', 'nothing to report', 'nothing wrong', 'nothing', 'none', 'okay', 'ok', 'good', 'fine', 'clean', 'great', 'normal', 'passed', 'pass', 'done', 'checked', 'clear', 'perfect', 'safe',
    'hammasi joyida', 'hammasi yaxshi', 'hammasi', 'joyida', 'yaxshi', 'muammo yoq', "muammo yo'q", 'nuqson yoq', "nuqson yo'q", 'yoq', "yo'q",
    'всё хорошо', 'все хорошо', 'все в порядке', 'всё в порядке', 'в порядке', 'нет замечаний', 'замечаний нет', 'без замечаний', 'проблем нет', 'нет проблем', 'нет', 'норм', 'нормально', 'хорошо', 'порядок', 'чисто', 'ок', 'окей', 'готово'].sort((a, b) => b.length - a.length);
  function dvResult(rest, truck) {
    let x = ' ' + String(rest || '').toLowerCase().replace(/[‘’ʻʼ`´]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim() + ' ';
    const uk = unitKey(truck.num); if (uk) x = x.split(' ' + uk + ' ').join(' ');
    x = x.replace(/ (truck|unit|trk|трак|юнит|машина)(?= )/g, ' ');
    for (const p of OK_PH) x = x.split(' ' + p + ' ').join(' ');
    return x.trim() === '' ? 'ok' : 'def';
  }
  // the site's driver of this truck whose name is the sender's; a truck with one driver: that driver; else the sender's own name
  function dvDriver(DB, truck, from) {
    const on = (DB.drivers || []).filter(d => d.truck === truck.id && d.name), sw = new Set([...nameToks(who(from)), ...(from.username ? [low(from.username)] : [])]);
    const hit = on.find(d => nameToks(d.name).some(x => sw.has(x)));
    return hit ? hit.name : on.length === 1 ? on[0].name : who(from);
  }
  const DV_MAGIC = { 'image/jpeg': b => b[0] === 0xff && b[1] === 0xd8, 'image/png': b => b[0] === 0x89 && b.slice(1, 4).toString() === 'PNG', 'application/pdf': b => b.slice(0, 5).toString() === '%PDF-' };
  // what the site can keep: a photo, or a picture / PDF sent as a file; videos are only counted
  function dvFile(m) {
    if (!m) return null;
    if (m.photo && m.photo.length) return { fid: m.photo[m.photo.length - 1].file_id, mime: 'image/jpeg', name: 'photo.jpg' };
    const d = m.document;
    if (d && /^(image\/(jpeg|png)|application\/pdf)$/.test(d.mime_type || '')) return { fid: d.file_id, mime: d.mime_type, name: String(d.file_name || 'file').replace(/[^\w.\- ]/g, '_').slice(0, 120) || 'file', size: d.file_size || 0 };
    if (m.video || m.video_note || (d && /^video\//.test(d.mime_type || ''))) return { video: true, fid: (m.video || m.video_note || d).file_id };
    return null;
  }
  async function dvKeep(it, label) {
    if (!ctx.fetchFile || !it || !it.fid || it.video || (it.size || 0) > 20 * 1024 * 1024) return null;
    const dir = ctx.dataDir || D.dataDir; if (!dir) return null;
    const r = await ctx.fetchFile(it.fid).catch(() => null), buf = r && r.buf;
    if (!buf || !buf.length || buf.length > 20 * 1024 * 1024 || !DV_MAGIC[it.mime] || !DV_MAGIC[it.mime](buf)) return null;
    const id = require('crypto').randomBytes(12).toString('base64url');
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, id), buf, { mode: 0o600 });
    const name = it.name === 'photo.jpg' ? label + '.jpg' : it.name;
    await D.q('INSERT INTO files(id,name,mime,size,path,uploaded_by,ws) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, name, it.mime, buf.length, id, null, ws]);
    return { fid: it.fid, file: { id, name, type: it.mime, size: buf.length } };
  }
  async function dvirMsg(m, S, DB, truck, text) {
    const from = m.from; if (!from || from.is_bot || !m.chat) return false;
    if (S.mods && S.mods.insp === false) return false;
    const re = dvRe(S), chat = String(m.chat.id), mg = m.media_group_id ? String(m.media_group_id) : '', hit = !!(re && re.test(text));
    if (!hit && !(mg && re)) return false;
    if (await isTeam(from.id)) return false;
    let st0 = await readState();
    if (!hit && !st0.dv[mg]) { await sleep(700); st0 = await readState(); }   // an album: the message with the word may still be being read
    const link = mg ? st0.dv[mg] : null;
    if (!hit && !link) return false;
    const create = hit && !link, n = nowIn(tzOf(S)), unitLabel = String(truck.num).replace(/\s*[-–].*$/, '');
    const rep = create ? m.reply_to_message : null;
    // 1. the report (one per message with the word)
    let rid = link ? link.rid : '', result = 'ok', stop = false, joined = false;
    if (create) {
      const rest = String(text).replace(re, '').replace(/^[\s:;,.\-–—]+/, '').replace(/[ \t]*\n[ \t]*/g, '\n').replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1000);
      result = dvResult(rest, truck);
      const rec = { id: 'dv' + Date.now().toString(36) + require('crypto').randomBytes(3).toString('hex'), unit: truck.num, kind: 'dvir', date: n.date, result, driver: dvDriver(DB, truck, from), ...(rest ? { note: rest } : {}), reviewed: false, src: 'tg', at: new Date().toISOString(), tgBy: who(from), tgc: chat, tgm: [m.message_id] };
      await withState(async st => {
        const dup = await D.q("SELECT 1 FROM records WHERE coll='insp' AND ws=$1 AND data->>'tgc'=$2 AND data->'tgm' @> $3::jsonb LIMIT 1", [ws, chat, JSON.stringify([m.message_id])]);
        if (dup.rows.length) { stop = true; return; }
        for (const [k, v] of Object.entries(st.dv)) if (Date.now() - (v.at || 0) > 36 * 3600e3) delete st.dv[k];
        const dn = st.dvn = st.dvn || {}, c = dn[chat] = dn[chat] && dn[chat].d === n.date ? dn[chat] : { d: n.date, n: 0 };
        if (c.n >= 30) { stop = true; return; }   // a runaway sender cannot fill the site with reports
        c.n++;
        if (mg && st.dv[mg] && st.dv[mg].rid) { rid = st.dv[mg].rid; joined = true; return; }   // another message of the same album got here first
        await D.q("INSERT INTO records (ws, coll, id, data, updated_at, updated_by) VALUES ($1, 'insp', $2, $3::jsonb, now(), NULL)", [ws, rec.id, JSON.stringify(rec)]);
        rid = rec.id; if (mg) st.dv[mg] = { rid, at: Date.now() };
      });
      if (stop === true) return true;
    }
    if (!rid) return false;
    // 2. the photos: this message, the one it replies to, the rest of their albums that were seen before the words came
    const want = [], seen = new Set(), used = [];
    const add = (f, mid) => { if (!f || !f.fid || seen.has(f.fid)) return; seen.add(f.fid); want.push({ ...f, mid }); };
    add(dvFile(m), m.message_id);
    if (rep) { add(dvFile(rep), rep.message_id); }
    if (create) {
      const mine = String((m.from && m.from.id) || ''), albums = [[m.media_group_id, mine], rep && rep.media_group_id ? [rep.media_group_id, String((rep.from && rep.from.id) || '')] : null].filter(Boolean);
      for (const x of st0.vids[chat] || []) if (x.mg && albums.some(([g, f]) => String(g) === String(x.mg) && f === x.from)) add(x.t === 'photo' ? { fid: x.fid, mime: 'image/jpeg', name: 'photo.jpg' } : x.t === 'video' ? { fid: x.fid, video: true } : x.mime ? { fid: x.fid, mime: x.mime, name: String(x.nm || 'file').replace(/[^\w.\- ]/g, '_').slice(0, 120) || 'file' } : null, x.mid);
      if (rep) for (const x of st0.vids[chat] || []) if (x.mid === rep.message_id) used.push(x.mid);
    }
    const kept = []; let videos = 0, k = 0;
    for (const w of want.slice(0, 12)) {
      if (w.video) { videos++; continue; }
      const r = await dvKeep(w, ('dvir-' + unitLabel + '-' + n.date + '-' + (++k)).replace(/[^\w.\-]/g, '_')); if (r) kept.push({ ...r, mid: w.mid });
    }
    // 3. the photos join the report; they were not PTI photos, so they leave the PTI list
    await withState(async st => {
      const q = await D.q("SELECT data FROM records WHERE coll='insp' AND id=$1 AND ws=$2", [rid, ws]), d = q.rows[0] && q.rows[0].data; if (!d) return;
      const have = new Set(d.tgf || []), mids = new Set([...(d.tgm || []), m.message_id]);
      for (const x of kept) if (!have.has(x.fid)) { have.add(x.fid); d.files = [...(d.files || []), x.file].slice(0, 10); mids.add(x.mid); }
      if (videos) d.tgv = (d.tgv || 0) + videos;
      d.tgf = [...have].slice(-30); d.tgm = [...mids].slice(-30);
      await D.q("UPDATE records SET data=$2::jsonb, updated_at=now() WHERE coll='insp' AND id=$1 AND ws=$3", [rid, JSON.stringify(d), ws]);
      const take = new Set([...kept.map(x => x.mid), ...want.filter(x => x.video).map(x => x.mid), ...used]);
      if (take.size && st.vids[chat]) {
        const wk = weekOf(n.date), r = (st.weeks[wk] || {})[truck.id], gone = st.vids[chat].filter(x => take.has(x.mid) && !(r && (r.mids || []).includes(x.mid)));
        st.vids[chat] = st.vids[chat].filter(x => !gone.includes(x));
        // the week of a file is the one in the company's time zone, like wk (UTC is already a day ahead on Saturday evening in the US)
        if (r && !r.done) for (const x of gone) if (weekOf(localStr(x.date, tzOf(S)).slice(0, 10)) === wk) { r.clips = Math.max(0, (r.clips || 0) - 1); if (x.t !== 'video') r.pics = Math.max(0, (r.pics || 0) - 1); { const k = x.t === 'video' ? 'v' : x.t === 'photo' ? 'p' : 'd', ix = (r.media || []).findIndex(a => a[0] === x.date && a[1] === k); if (ix >= 0) r.media.splice(ix, 1); } }
      }
    });
    // 4. thank the driver (once: for the message with the words)
    if (create && !joined) {
      const rd = (await D.q("SELECT data FROM records WHERE coll='insp' AND id=$1 AND ws=$2", [rid, ws])).rows[0], vd = (rd && rd.data && rd.data.tgv) || 0;
      await send(chat, (result === 'def' ? `✅ DVIR received for unit <b>${esc(unitLabel)}</b> — defect noted. The office will review it.` : `✅ DVIR received for unit <b>${esc(unitLabel)}</b> — OK. Thank you!`) + (vd ? '\nVideos are not kept on the site — please send photos.' : ''), { reply_to_message_id: m.message_id });
    }
    return true;
  }

  /* ---------- "ISSUE …" in a truck's group: an issue on that truck, with the photos (B3) ---------- */
  const issLang = (S, DB, truck) => { const co = (S.comps || []).find(c => c.id === truck.company); return FLOW.norm((co && co.lang) || (S.tg && S.tg.lang) || 'en'); };
  async function issueMsg(m, S, DB, truck, text) {
    const from = m.from; if (!from || from.is_bot || !m.chat) return false;
    const chat = String(m.chat.id), mg = m.media_group_id ? String(m.media_group_id) : '', lang = issLang(S, DB, truck);
    const p = FLOW.parseDriverIssue(text), unit = String(truck.num).replace(/\s*[-–].*$/, ''), mine = dvFile(m);
    if (!p) {   // another photo of an album whose first message made the issue: it joins that issue (and is not a PTI clip)
      if (!mg || !mine) return false;
      const link = (await readState()).iss[mg]; if (!link || Date.now() - link.at > 6 * 3600e3) return false;
      if (mine.video) return true;
      const kept = await dvKeep(mine, ('issue-' + unit + '-' + Date.now().toString(36)).replace(/[^\w.\-]/g, '_'));
      if (kept) await withState(async () => {
        const q = await D.q("SELECT data FROM records WHERE coll='issues' AND id=$1 AND ws=$2", [link.rid, ws]), d = q.rows[0] && q.rows[0].data; if (!d) return;
        d.files = [...(d.files || []), kept.file].slice(0, 10); d.tgm = [...new Set([...(d.tgm || []), m.message_id])].slice(-30);
        await D.q("UPDATE records SET data=$2::jsonb, updated_at=now() WHERE coll='issues' AND id=$1 AND ws=$3", [link.rid, JSON.stringify(d), ws]);
      });
      return true;
    }
    if (await isTeam(from.id)) return false;   // the office writes on the site, not in the driver's group
    const rep = m.reply_to_message, repF = rep ? dvFile(rep) : null;
    if (!p.rest && !mine && !repF) { await send(chat, FLOW.T(lang, 'drvEmpty'), { reply_to_message_id: m.message_id }); return true; }
    const n = nowIn(tzOf(S)), urgent = FLOW.isUrgent(p.rest), prio = S.prio || [];
    const pr = urgent ? (prio[0] && prio[0].id) : (prio.length ? prio[prio.length - 1].id : undefined);
    const files = []; let k = 0;
    for (const w of [mine, repF]) { if (!w || w.video || files.length >= 6) continue; const r = await dvKeep(w, ('issue-' + unit + '-' + n.date + '-' + (++k)).replace(/[^\w.\-]/g, '_')); if (r) files.push(r.file); }
    const rec = { id: 'is' + Date.now().toString(36) + require('crypto').randomBytes(3).toString('hex'), created: Date.now(), status: 'open', title: truck.num, desc: p.rest || (files.length ? 'Photo from the driver' : ''), ...(pr ? { pr } : {}), src: 'tg', tgBy: who(from), tgc: chat, tgm: [m.message_id], ...(files.length ? { files } : {}) };
    let stop = false;
    await withState(async st => {
      const dup = await D.q("SELECT 1 FROM records WHERE coll='issues' AND ws=$1 AND data->>'tgc'=$2 AND data->'tgm' @> $3::jsonb LIMIT 1", [ws, chat, JSON.stringify([m.message_id])]);
      if (dup.rows.length) { stop = true; return; }
      const dn = st.isn = st.isn || {}, c = dn[chat] = dn[chat] && dn[chat].d === n.date ? dn[chat] : { d: n.date, n: 0 };
      if (c.n >= 20) { stop = true; return; }   // a runaway sender cannot fill the site with issues
      c.n++;
      for (const [x, v] of Object.entries(st.iss)) if (Date.now() - (v.at || 0) > 36 * 3600e3) delete st.iss[x];
      await D.q("INSERT INTO records (ws, coll, id, data, updated_at, updated_by) VALUES ($1, 'issues', $2, $3::jsonb, now(), NULL)", [ws, rec.id, JSON.stringify(rec)]);
      if (mg) st.iss[mg] = { rid: rec.id, at: Date.now() };
    });
    if (stop) return true;
    if (urgent && pr && ctx.notifyIssues) { try { await ctx.notifyIssues([rec]); } catch (e) { console.error('tg issue notify', e.message); } }
    await send(chat, FLOW.T(lang, urgent && pr ? 'drvHigh' : 'drvOk', esc(unit)), { reply_to_message_id: m.message_id });
    return true;
  }

  /* ---------- a message in a group ---------- */
  async function onGroupMessage(m) {
    const chat = m.chat, id = String(chat.id); if (!chat || chat.type === 'private') return false;
    const { S } = await loadAll(), g = S.tg || {};
    if (g.ptiGrp && ((m.migrate_to_chat_id && String(g.ptiGrp) === id) || (m.migrate_from_chat_id && String(g.ptiGrp) === String(m.migrate_from_chat_id)))) { await setPtiGrp(m.migrate_to_chat_id || id); return true; }   // the PTI group became a supergroup
    if (g.ptiGrp && String(g.ptiGrp) === id) { if (m.message_thread_id && (m.forum_topic_created || m.forum_topic_edited || (m.reply_to_message && m.reply_to_message.forum_topic_created))) await withState(async st => learnTopic(m, st)); return false; }
    if (otherGroup(S, id)) return false;   // the workers / invoice / managers groups are not driver groups
    if (m.left_chat_member && ctx.botId && String(m.left_chat_member.id) === String(ctx.botId)) return true;
    const st0 = await readState();
    if (!st0.groups[id] || m.new_chat_title) await seeGroup(chat, m.new_chat_title || chat.title, { renamed: !!m.new_chat_title });   // linked quietly: the PTI page shows it
    { const us = [m.from, ...(m.new_chat_members || [])].filter(Boolean); if (us.length) await seeMembers(id, us, !!vidOf(m)); }
    const { DB } = await loadAll(), truck = truckOfChat(DB, id); if (!truck) return false;
    if (await dvirMsg(m, S, DB, truck, String(m.text || m.caption || ''))) return true;   // a driver's DVIR (before the PTI videos: its photos are not PTI)
    if (await issueMsg(m, S, DB, truck, String(m.text || m.caption || ''))) return true;   // a driver's "ISSUE …" (its photos are not PTI either)
    const v = vidOf(m);
    if (v) {   // keep the driver's videos for a few days, so a "PTI ok" can send them all together
      await withState(async st => {
        const L = (st.vids[id] || []).filter(x => x.date > Date.now() / 1000 - VID_KEEP_H * 3600);
        L.push({ mid: m.message_id, fid: v.fid, t: v.t, dur: v.dur, from: String((m.from && m.from.id) || ''), fn: who(m.from), date: m.date, mg: m.media_group_id || '', ...(m.document ? { mime: m.document.mime_type || '', nm: m.document.file_name || '' } : {}) });
        st.vids[id] = L.slice(-120);
        const n = nowIn(tzOf(S)), wk = weekOf(n.date), W = st.weeks[wk] = st.weeks[wk] || {}, r = W[truck.id] = W[truck.id] || {};
        if (!r.done) { r.clips = (r.clips || 0) + 1; if (v.t === 'video') r.clipDur = Math.max(r.clipDur || 0, v.dur || 0); else r.pics = (r.pics || 0) + 1; r.lastClip = n.date; (r.media = r.media || []).push([m.date, mkind(v.t, m.document && m.document.mime_type), m.message_id]); if (r.media.length > 200) r.media = r.media.slice(-200); }
      });
      return true;
    }
    const text = String(m.text || m.caption || ''), re = trigRe(S), rep = m.reply_to_message;
    if (await pmMileage(m, S, truck, text)) return true;
    if (!re || !rep || !re.test(text)) return false;
    const rv = vidOf(rep); if (!rv) return false;
    const lu = await linkedUser(String((m.from && m.from.id) || '')); if (!lu || lu.disabled || lu.role === 'driver' || lu.role === 'viewer') return false;   // only the team (people linked to the site)
    let out = null;
    await withState(async st => {
      const n = nowIn(tzOf(S)), wk = weekOf(n.date), W = st.weeks[wk] = st.weeks[wk] || {}, r = W[truck.id] = W[truck.id] || {};
      // not everything a driver sends is a PTI: only what the same person sent within 10 minutes before / after the photo or video that was replied to
      const from = String((rep.from && rep.from.id) || ''), old = new Set(r.mids || []), a0 = rep.date - WIN_S, a1 = rep.date + WIN_S;
      let L = (st.vids[id] || []).filter(x => x.from === from && x.date >= a0 && x.date <= a1 && !old.has(x.mid));
      if (!L.some(x => x.mid === rep.message_id) && !old.has(rep.message_id)) L.push({ mid: rep.message_id, fid: rv.fid, t: rv.t, dur: rv.dur, from, fn: who(rep.from), date: rep.date });
      L = L.filter((x, i, a) => a.findIndex(y => y.mid === x.mid || y.fid === x.fid) === i).sort((a, b) => a.date - b.date || a.mid - b.mid).slice(-50);
      if (!L.length) { out = { again: true }; return; }   // all of it was already accepted
      const res = await postAlbum(S, DB, truck, L, CIO.shown(lu), n.date, st);
      const need = perOf(S, truck), cnt0 = r.cnt || (r.done ? 1 : 0), more = cnt0 > 0;
      r.sentAt = more && r.sentAt ? r.sentAt : Math.min(...L.map(x => x.date)); r.n = (more ? (r.n || 0) : 0) + L.length;
      r.cnt = cnt0 + 1; r.need = need; r.lastAcc = n.date;
      if (r.cnt >= need) r.done = n.date; else { r.clips = 0; r.clipDur = 0; r.pics = 0; r.media = []; }   // not all of this week's PTIs yet: it stays open for the next one
      r.by = CIO.shown(lu); r.at = Date.now(); r.mids = [...(r.mids || []), ...L.map(x => x.mid)].slice(-200); r.src = 'tg'; r.posted = !!res.ok; r.err = res.ok ? '' : String(res.description || '').slice(0, 200);
      out = { res, n: L.length, cnt: r.cnt, need, done: !!r.done };
    });
    if (out && !out.again) {
      if (!out.res.ok) console.error('pti album', out.res.description);
      await send(id, acceptedText(truck.num, out.n, out.cnt, out.need, out.done), { reply_to_message_id: m.message_id });
    }
    return true;
  }

  const fmt12 = hm => { const [h, mi] = String(hm).split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(mi).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

  // the bot was added to / removed from a group
  async function onMember(u) {
    const chat = u.chat, st0 = u.new_chat_member && u.new_chat_member.status; if (!chat || chat.type === 'private') return;
    const id = String(chat.id);
    if (st0 === 'left' || st0 === 'kicked') {
      await D.q("UPDATE records SET data = data - 'tg', updated_at = now() WHERE coll='trucks' AND data->>'tg' = $1 AND ws=$2", [id, ws]);
      await withState(async st => { delete st.groups[id]; delete st.vids[id]; });
      return;
    }
    if (st0 === 'member' || st0 === 'administrator') {
      const { S } = await loadAll(); if (otherGroup(S, id)) return;
      await seeGroup(chat, chat.title, { renamed: true });   // nothing is written in the group; the PTI page shows connected / not connected
    }
  }

  const otherGroup = (S, id) => { const g = S.tg || {}; return [g.work, g.ptiGrp, ...((S.comps || []).flatMap(c => [c.inv, c.mgr]))].filter(Boolean).map(String).includes(String(id)); };

  /* ---------- the weekly plan: a library of PTI stickers (video/photo + caption); each day of the week (Sunday…Saturday) picks one sticker and/or a text ---------- */
  // S.ptiCfg = { stickers:[{id,file,mime,name,cap}], days:{ "1":{stk,text}, … "7":{…} }, tagPos:'start'|'end' }
  const DEF_DAY = 'Good day! Please do not forget to send the PTI video today for unit {unit}. Thank you!';
  const offOf = (S, t) => (S.ptiOff || []).includes(t.status);
  // how many PTIs a week this truck's company wants (1 … 7): the company's own number, else the general one, else 1
  const perOf = (S, t) => { const c = S.ptiCfg || {}, o = (c.co || {})[t.company] || {}, n = Math.floor(+o.per || +c.per || 1); return Math.min(7, Math.max(1, n)); };
  // a week with 2 or 3 PTIs: after one is accepted the next one is asked for from this weekday on (1 = Sunday): 2 a week → from Wednesday; 3 a week → Tuesday, then Thursday
  const nextFrom = (cnt, need) => Math.floor(cnt * 7 / need) + 1;
  const waits = (S, t, r, day, date) => { const cnt = (r && r.cnt) || 0; if (!cnt || (r && r.done)) return false; return r.lastAcc === date || day < nextFrom(cnt, perOf(S, t)); };
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  // the answer under an accepted PTI, written so that it does not nag the driver. 1 a week: short. 2 or more a week: how many are done, then one polite line: what is left and by when (the PTI week ends on Saturday: a PTI sent on Sunday already counts for the next week)
  const acceptedText = (num, n, cnt, need, done) => {
    const head = `✅ PTI accepted for unit <b>${esc(num)}</b>${n > 1 ? ` (${n} photos / videos)` : ''}${need > 1 ? ` (${Math.min(cnt, need)} of ${need} for this week)` : ''}. Thank you!`;
    if (need <= 1) return `${head} The next PTI is due next week.`;
    if (done) return `${head}\n\n${need === 2 ? 'Both' : `All ${need}`} PTIs are done for this week. The next PTI is due next week.`;
    const left = need - cnt;
    return `${head}\n\nPlease send ${need === 2 ? 'the second PTI' : left === 1 ? 'the last PTI' : `${left} more PTIs`} when you have time, by ${DAYS[6]}.`;
  };
  // the text (plain, as typed on the site) with {unit} {company} {driver}; the driver is tagged at the start or the end unless {driver} is in it
  function render(raw, S, DB, truck, tags) {
    const cfg = S.ptiCfg || {}, men = tags.map(mention).filter(Boolean).join(' ');
    let x = esc(String(raw || '')).replace(/\{unit\}/g, esc(String(truck.num).replace(/\s*[-–].*$/, ''))).replace(/\{company\}/g, esc(coName(S, truck.company)));
    if (/\{driver\}/.test(x)) return x.replace(/\{driver\}/g, men || esc(driverName(DB, truck) || 'driver')).trim();
    if (!men) return x.trim();
    return (cfg.tagPos === 'end' ? `${x.trim()}\n${men}` : `${men} ${x.trim()}`).trim();
  }
  const kindOf = mime => /^video\//.test(mime || '') ? 'video' : /^image\//.test(mime || '') ? 'photo' : 'document';
  async function sendMedia(chat, item, caption, fids, extra) {
    const k = kindOf(item.mime), M = { video: 'sendVideo', photo: 'sendPhoto', document: 'sendDocument' }[k], cap = caption ? { caption: caption.slice(0, 1024), parse_mode: 'HTML' } : {};
    if (fids[item.file]) { const r = await api(M, { chat_id: chat, [k]: fids[item.file], ...cap, ...(extra || {}) }); if (r && r.ok) return r; }
    const f = (await D.q('SELECT name, mime, path FROM files WHERE id=$1', [item.file])).rows[0]; if (!f) return { ok: false, description: 'file missing' };
    const r = await apiForm(M, { chat_id: String(chat), ...(cap.caption ? { caption: cap.caption, parse_mode: 'HTML' } : {}), ...(extra || {}) }, { field: k, path: path.join(ctx.dataDir || D.dataDir || '.', f.path), mime: f.mime, name: f.name });
    const res = r && r.result, fid = res && (res.video ? res.video.file_id : res.photo ? res.photo[res.photo.length - 1].file_id : res.document ? res.document.file_id : res.animation ? res.animation.file_id : '');
    if (fid) fids[item.file] = fid;   // uploaded once; after that Telegram's id is reused
    return r;
  }
  // a sticker can hold several videos / photos (up to 10): they go as one album, the caption under the first
  const mediaOf = x => !x ? [] : (Array.isArray(x.files) && x.files.length ? x.files.filter(f => f && f.file) : x.file ? [x] : []).slice(0, 10);
  // Telegram takes at most 50 MB in one request: several videos uploaded together (e.g. 8 + 25 + 33 MB) are refused ("Request Entity Too Large").
  // So each new file is first uploaded on its own — quietly, to the PTI Outsource group, and the message is deleted at once — to get its Telegram id;
  // the album is then sent with ids only (no upload).
  async function cacheFiles(items, fids, S, chat) {
    const store = (S.tg && S.tg.ptiGrp) || chat;
    for (const it of items) {
      if (fids[it.file]) continue;
      const r = await sendMedia(store, { ...it }, '', fids, { disable_notification: true });
      if (r && r.ok && r.result && store !== chat) await api('deleteMessage', { chat_id: store, message_id: r.result.message_id }).catch(() => {});
      if (!r || !r.ok) return r;
    }
    return { ok: true };
  }
  async function sendAlbum(chat, items, caption, fids, S) {
    if (items.length === 1) return sendMedia(chat, items[0], caption, fids);
    if (items.some(it => !fids[it.file])) { const c = await cacheFiles(items, fids, S || {}, chat); if (!c || !c.ok) return c; }
    const media = [], files = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i], k = kindOf(it.mime) === 'video' ? 'video' : 'photo', m = { type: k, ...(i === 0 && caption ? { caption: caption.slice(0, 1024), parse_mode: 'HTML' } : {}) };
      if (fids[it.file]) m.media = fids[it.file];
      else { const f = (await D.q('SELECT name, mime, path FROM files WHERE id=$1', [it.file])).rows[0]; if (!f) continue; m.media = 'attach://f' + i; files.push({ field: 'f' + i, path: path.join(ctx.dataDir || D.dataDir || '.', f.path), mime: f.mime, name: f.name }); }
      media.push(m);
    }
    if (!media.length) return { ok: false, description: 'files missing' };
    const r = files.length ? await apiForm('sendMediaGroup', { chat_id: String(chat), media: JSON.stringify(media) }, files) : await api('sendMediaGroup', { chat_id: chat, media });
    if (r && r.ok && Array.isArray(r.result)) r.result.forEach((msg, i) => { const it = items[i], fid = msg && (msg.video ? msg.video.file_id : msg.photo ? msg.photo[msg.photo.length - 1].file_id : ''); if (it && fid) fids[it.file] = fid; });
    return r;
  }
  const dayNo = date => new Date(U(date)).getUTCDay() + 1;   // 1 = Sunday … 7 = Saturday
  // what one group gets on a day: the sticker chosen for that day (video/photo + its caption, the driver tagged in it),
  // then the day's extra text if any; nothing chosen → the day's text, or the standard reminder
  function planFor(S, DB, t, day, tags) {
    // a company can have its own plan for a day; a day it has not changed follows All companies
    const cfg = S.ptiCfg || {}, own = ((cfg.co || {})[t.company] || {}).days || {}, d = (Object.prototype.hasOwnProperty.call(own, String(day)) ? own[String(day)] : (cfg.days || {})[String(day)]) || {}, stk = (cfg.stickers || []).filter(x => x && (mediaOf(x).length || String(x.cap || '').trim()));   // a sticker = video/photo + caption, or just a text
    const sk = d.stk ? stk.find(x => x.id === d.stk) || (/^\d+$/.test(String(d.stk)) ? stk[+d.stk - 1] : null) : null, out = [], txt = String(d.text || '').trim();
    // the driver is tagged once: in the extra text when there is one, otherwise in the sticker
    if (sk) out.push({ media: mediaOf(sk).length ? mediaOf(sk) : null, text: render(sk.cap || '', S, DB, t, txt ? [] : tags) });
    if (txt) out.push({ media: d.file ? d : null, text: render(txt, S, DB, t, tags) });
    else if (d.file && !sk) out.push({ media: d, text: render(DEF_DAY, S, DB, t, tags) });
    if (!out.length) out.push({ media: null, text: render(DEF_DAY, S, DB, t, tags) });
    return out.filter(x => x.media || x.text);
  }
  /* ---------- PM: the truck's current mileage, written by the team in the driver group ---------- */
  // "<keyword> 742,000" (or the keyword and the number on the next line): the truck's current mileage is updated and the bot says thank you
  const pmRe = S => { const w = String(S.pmTrig || '').split(/[,\n]/).map(x => x.trim()).filter(Boolean); return w.length ? new RegExp('(^|[^\\p{L}\\p{N}])(' + w.map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?=$|[^\\p{L}\\p{N}])', 'iu') : null; };
  async function pmMileage(m, S, truck, text) {
    const re = pmRe(S); if (!re || !re.test(text)) return false;
    const num = (text.replace(re, ' ').match(/\d[\d,.\s]{2,}\d|\d{3,}/) || [''])[0].replace(/[,.\s]/g, ''); const mi = +num;
    if (!num || !isFinite(mi) || mi < 1000 || mi > 5e6) return false;
    const lu = await linkedUser(String((m.from && m.from.id) || '')); if (!lu || lu.disabled || lu.role === 'driver' || lu.role === 'viewer') return false;   // only the team
    const r = await D.q("SELECT data FROM records WHERE coll='trucks' AND id=$1 AND ws=$2", [truck.id, ws]); const d = r.rows[0] && r.rows[0].data; if (!d) return false;
    if (d.tsid && d.miles !== '' && d.miles != null && isFinite(+d.miles)) {   // a Samsara truck: Samsara keeps its own odometer — the number written is the truck dash; keep the difference on its PM plan
      const pr = await D.q("SELECT id, data FROM records WHERE coll='plans' AND data->>'truck'=$1 AND (data->>'pm') IS NOT NULL AND ws=$2 ORDER BY updated_at DESC LIMIT 1", [truck.id, ws]);
      const now = new Date().toISOString(); let pid, pd;
      if (pr.rows[0]) { pid = pr.rows[0].id; pd = pr.rows[0].data; } else { pid = 'pm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); pd = { truck: truck.id, name: 'PM service', pm: 1, everyMi: 25000, everyDays: '', lastMi: '', lastDate: '' }; }
      pd.id = pid; pd.src = 'dash'; pd.off = mi - +d.miles; pd.offAt = now; pd.offBy = CIO.shown(lu);
      await D.q("INSERT INTO records (ws, coll, id, data, updated_at, updated_by) VALUES ($4, 'plans', $1, $2::jsonb, now(), $3) ON CONFLICT (ws,coll, id) DO UPDATE SET data=$2::jsonb, updated_at=now(), updated_by=$3", [pid, JSON.stringify(pd), lu.id, ws]);
      await send(String(m.chat.id), `✅ Thank you! Unit <b>${esc(String(truck.num).replace(/\s*[-–].*$/, ''))}</b> dash mileage updated: <b>${mi.toLocaleString('en-US')} mi</b>.`, { reply_to_message_id: m.message_id });
      return true;
    }
    const prev = d.miles, now = new Date().toISOString(), mh = Array.isArray(d.mh) ? d.mh : [];
    if (!mh.length && prev !== '' && prev != null && +prev !== mi) mh.push({ mi: +prev, at: null, src: 'unknown' });
    mh.push({ mi, at: now, src: 'telegram', by: CIO.shown(lu) }); d.mh = mh.sort((p, q) => String(q.at || '').localeCompare(String(p.at || ''))).slice(0, 300);
    d.miles = String(mi); d.miAt = now;
    await D.q("UPDATE records SET data=$2::jsonb, updated_at=now(), updated_by=$3 WHERE coll='trucks' AND id=$1 AND ws=$4", [truck.id, JSON.stringify(d), lu.id, ws]);
    await send(String(m.chat.id), `✅ Thank you! Unit <b>${esc(String(truck.num).replace(/\s*[-–].*$/, ''))}</b> mileage updated: <b>${mi.toLocaleString('en-US')} mi</b>.`, { reply_to_message_id: m.message_id });
    return true;
  }
  /* ---------- a one-off send from the site: a sticker (or a text) to every group, or only those that have / have not sent this week's PTI, or (PM) the manual / due trucks ---------- */
  const pmState = (DB, t) => { const p = (DB.plans || []).find(x => x.truck === t.id && x.pm); if (!p || p.lastMi === '' || p.lastMi == null || !+p.everyMi || t.miles === '' || t.miles == null) return 'none'; const off = t.tsid && p.src === 'dash' && p.off !== '' && p.off != null && isFinite(+p.off) ? +p.off : 0, left = +p.lastMi + +p.everyMi - (+t.miles + off); /* Samsara trucks: counted on the dash mileage when set */ return left < 0 ? 'over' : left <= 3000 ? 'urgent' : 'ok'; };
  // Telegram moved a unit's group to a new id (the group became a supergroup, e.g. Topics were turned on): the old id answers with the new one. The unit follows it, so the reminders keep reaching the group.
  async function healTg(t, mg) {
    const to = String(mg || ''); if (!/^-100\d{5,}$/.test(to) || to === String(t.tg)) return null;
    const r = await linkTruck(to, t.id, null); if (!r) return null;
    await withState(async st => { const old = st.groups[String(t.tg)]; st.groups[to] = { ...(old || {}), ...(st.groups[to] || {}), truck: t.id, at: Date.now() }; delete st.groups[String(t.tg)]; if (st.members && st.members[String(t.tg)] && !st.members[to]) { st.members[to] = st.members[String(t.tg)]; delete st.members[String(t.tg)]; } });
    return { ...t, tg: to };
  }
  // a reminder Telegram refused: keep its answer on the unit's week (the report shows it instead of a guess). A group that became a supergroup answers with the new id.
  async function noteErr(wk, truckId, r, n) {
    const mig = r && r.parameters && r.parameters.migrate_to_chat_id, msg = (String((r && r.description) || 'error').slice(0, 140) + (mig ? ' (new group id ' + mig + ')' : '')).trim();
    await withState(async st => { const W = st.weeks[wk] = st.weeks[wk] || {}, x = W[truckId] = W[truckId] || {}; x.err = msg; x.errAt = n.date + ' ' + n.hm; });
  }
  // a read-only look at a unit's Telegram group (NOTHING is sent): can the bot see it, is it a supergroup, did Telegram move it to a new id, is the bot still a member
  async function checkGroup(truckId) {
    const { DB } = await loadAll(), t = (DB.trucks || []).find(x => x.id === truckId);
    if (!t) return { state: 'nounit' };
    const chat = String(t.tg || ''); if (!chat) return { state: 'nogroup' };
    const r = await api('getChat', { chat_id: chat }), d = String((r && r.description) || '');
    if (!r || !r.ok) {
      const mig = r && r.parameters && r.parameters.migrate_to_chat_id;
      if (mig) return { state: 'moved', chat, to: String(mig), description: d };
      return { state: /chat not found|kicked|not a member|deleted|blocked/i.test(d) ? 'gone' : 'error', chat, description: d };
    }
    const c = r.result || {}, out = { state: 'ok', chat, type: c.type || '', title: c.title || '', super: c.type === 'supergroup' };
    try {
      const me = await api('getMe', {}), id = me && me.ok && me.result && me.result.id;
      if (id) { const m = await api('getChatMember', { chat_id: chat, user_id: id }); if (m && m.ok && m.result) { out.member = m.result.status || ''; if (['left', 'kicked'].includes(out.member)) out.state = 'gone'; else if (out.member === 'restricted' && m.result.can_send_messages === false) out.cantSend = true; } }
    } catch (e) { /* the first answer is enough */ }
    return out;
  }
  async function broadcast(kind, o, onlyCo) {
    const { DB, S } = await loadAll(), st0 = await readState(), n = nowIn(tzOf(S)), wk = weekOf(n.date), cfg = (kind === 'pm' ? S.pmCfg : S.ptiCfg) || {};
    const stk = o.stk ? [cfg, S.ptiCfg, S.pmCfg].flatMap(c => (c && c.stickers) || []).find(x => x.id === o.stk) || null : null, txt = String(o.text || '').trim();   // one sticker library: PTI and PM both use S.ptiCfg (S.pmCfg is only what was saved before they were joined)
    if (!stk && !txt) return { ok: false, description: 'nothing to send' };
    const L = (DB.trucks || []).filter(t => t.tg && !t.archived && (!onlyCo || t.company === onlyCo)).filter(t => {
      const done = !!((st0.weeks[wk] || {})[t.id] || {}).done;
      if (kind === 'pm') return o.aud === 'manual' ? !t.tsid : o.aud === 'due' ? ['urgent', 'over'].includes(pmState(DB, t)) : true;
      return o.aud === 'not' ? !done && !offOf(S, t) : o.aud === 'done' ? done : true; });
    let sent = 0; const errors = [], fids = { ...(st0.fids || {}) };
    for (const t of L) {
      const tags = driverTags(st0, String(t.tg), t, DB, (st0.groups[String(t.tg)] || {}).title), items = [];
      if (stk) items.push({ media: mediaOf(stk).length ? mediaOf(stk) : null, text: render(stk.cap || '', S, DB, t, txt ? [] : tags) });
      if (txt) items.push({ media: null, text: render(txt, S, DB, t, tags) });
      const go = async tt => { let l = { ok: true }; for (const it of items.filter(x => x.media || x.text)) { l = it.media ? await (it.media.length > 1 ? sendAlbum(tt.tg, it.media, it.text, fids, S) : sendMedia(tt.tg, it.media[0], it.text, fids)) : await send(tt.tg, it.text); if (!l || !l.ok) break; await new Promise(r => setTimeout(r, 100)); } return l; };
      let last = await go(t);
      { const mg = last && !last.ok && last.parameters && last.parameters.migrate_to_chat_id; if (mg) { const t2 = await healTg(t, mg); if (t2) last = await go(t2); } }
      if (last && last.ok) { sent++; if (kind === 'pti' && o.aud === 'not') await withState(async st => { const W = st.weeks[wk] = st.weeks[wk] || {}, x = W[t.id] = W[t.id] || {}; x.rem = [...new Set([...(x.rem || []), n.date])]; x.remAt = { ...(x.remAt || {}), [n.date]: n.hm }; delete x.err; delete x.errAt; }); }
      else { if (kind === 'pti' && o.aud === 'not') await noteErr(wk, t.id, last, n); if (errors.length < 5) errors.push(`${t.num}: ${String((last && last.description) || 'error').slice(0, 120)}`); }
      await new Promise(r => setTimeout(r, 60));
    }
    await withState(async st => { st.fids = { ...st.fids, ...fids }; });
    return { ok: true, sent, total: L.length, errors };
  }
  async function remindOne(S, DB, t, day, st0, fids) {
    const tags = driverTags(st0, String(t.tg), t, DB, (st0.groups[String(t.tg)] || {}).title);
    let last = { ok: true };
    for (const it of planFor(S, DB, t, day, tags)) { last = it.media ? await (Array.isArray(it.media) ? sendAlbum(t.tg, it.media, it.text, fids, S) : sendMedia(t.tg, it.media, it.text, fids)) : await send(t.tg, it.text); if (!last || !last.ok) break; await new Promise(r => setTimeout(r, 120)); }
    return last;
  }
  async function tick(n, S, DB, force, onlyCo) {
    const g = S.tg || {}; if (!g.ptiOn && !force) return 0;
    const hm = g.ptiTime || DEF_TIME, [h, mi] = hm.split(':').map(Number), end = `${String(Math.min(23, h + 2)).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
    if (!force && !(n.hm >= hm && n.hm <= end)) return 0;
    const st0 = await readState(); if (!force && st0.lastRem === n.date) return 0;
    const wk = weekOf(n.date), day = dayNo(n.date), linked = (DB.trucks || []).filter(t => t.tg && !t.archived && (!onlyCo || t.company === onlyCo)), list = linked.filter(t => !offOf(S, t) && !((st0.weeks[wk] || {})[t.id] || {}).done && (force || !waits(S, t, (st0.weeks[wk] || {})[t.id], day, n.date)));
    const why = { linked: linked.length, off: linked.filter(t => offOf(S, t)).length, done: linked.filter(t => !offOf(S, t) && ((st0.weeks[wk] || {})[t.id] || {}).done).length, errors: [] };   // for "send now": why nothing went
    let sent = 0; const gone = [], fids = { ...(st0.fids || {}) };
    if (!force && !onlyCo) await withState(async st => { st.lastRem = n.date; });   // "send now" from the site does not cancel the scheduled one
    for (const t of list) {
      let skip = false;
      { const cur = await readState(), rr = (cur.weeks[wk] || {})[t.id] || {}; if (rr.done || (!force && waits(S, t, rr, day, n.date))) skip = true; }
      if (skip) continue;
      let r = await remindOne(S, DB, t, day, st0, fids);
      { const mg = r && !r.ok && r.parameters && r.parameters.migrate_to_chat_id; if (mg) { const t2 = await healTg(t, mg); if (t2) r = await remindOne(S, DB, t2, day, st0, fids); } }
      // a reminder counts (report: "reminded on") only when it really reached the group
      if (r && r.ok) await withState(async st => { const W = st.weeks[wk] = st.weeks[wk] || {}, x = W[t.id] = W[t.id] || {}; x.rem = [...new Set([...(x.rem || []), n.date])]; x.remAt = { ...(x.remAt || {}), [n.date]: n.hm }; delete x.err; delete x.errAt; });
      else await noteErr(wk, t.id, r, n);
      if (r && r.ok) sent++; else { console.error('pti remind', t.num, r && r.description); if (why.errors.length < 5) why.errors.push(`${t.num}: ${String((r && r.description) || 'error').slice(0, 120)}`); if (/chat not found|kicked|not a member|deleted/i.test((r && r.description) || '')) gone.push(t); }
      await new Promise(res => setTimeout(res, 80));
    }
    for (const t of gone) await D.q("UPDATE records SET data = data - 'tg', updated_at = now() WHERE coll='trucks' AND id=$1 AND ws=$2", [t.id, ws]);
    await withState(async st => { st.fids = { ...st.fids, ...fids }; const keys = Object.keys(st.weeks).sort(); keys.slice(0, Math.max(0, keys.length - KEEP_WEEKS)).forEach(k => delete st.weeks[k]); });
    return force ? { sent, ...why } : sent;
  }
  // a preview: the message one group would get today (for the site)
  async function preview(chat, dayOverride) {
    const { DB, S } = await loadAll(), st = await readState(), t = truckOfChat(DB, chat); if (!t) return null;
    const n = nowIn(tzOf(S)), day = dayOverride || dayNo(n.date), tags = driverTags(st, String(chat), t, DB, (st.groups[chat] || {}).title);
    return { day, items: planFor(S, DB, t, day, tags).map(x => { const fl = Array.isArray(x.media) ? x.media : x.media ? [x.media] : []; return { file: fl[0] ? fl[0].file : '', files: fl.map(f => f.file), text: x.text }; }) };
  }

  /* ---------- for the site ---------- */
  // the photos / videos a driver sent in a week that are still waiting to be checked, after the first reminder of that week: [[unix seconds, 'v' video | 'p' photo, Telegram message id], ...]
  const mkind = (t, mime) => t === 'video' || /^video\//.test(mime || '') ? 'v' : 'p';   // a video sent as a file is still a video
  const localStr = (sec, tz) => { const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(sec * 1000), g = k => p.find(x => x.type === k).value; return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}`; };
  function driverMedia(st, tz, wk, r, truck) {
    const M = new Map(), put = (d, k, mid) => { const o = M.get(d + k); if (!o || (!o[2] && mid)) M.set(d + k, [d, k, mid || 0]); };   // [seconds, kind, Telegram message id] - the id is the link to the message in the group
    for (const a of r.media || []) put(a[0], a[1], a[2]);
    for (const x of (truck && truck.tg && st.vids[String(truck.tg)]) || []) { const k = mkind(x.t, x.mime); if (weekOf(localStr(x.date, tz).slice(0, 10)) === wk) put(x.date, k, x.mid); }
    let L = [...M.values()]; const rem = (r.rem || []).slice().sort();
    if (rem.length) { const first = rem[0] + ' ' + ((r.remAt || {})[rem[0]] || '00:00'); L = L.filter(a => localStr(a[0], tz) >= first); }
    return L.sort((a, b) => a[0] - b[0]).slice(-200);
  }
  async function view(allowedTruckIds, canSeeGroups) {
    const st = await readState(), W = {}, { DB, S } = await loadAll();
    for (const [wk, v] of Object.entries(st.weeks)) { W[wk] = {}; for (const [tid, r] of Object.entries(v)) if (!allowedTruckIds || allowedTruckIds.has(tid)) { const { mids, media, ...x } = r; if (!r.done) { const md = driverMedia(st, tzOf(S), wk, r, (DB.trucks || []).find(t => t.id === tid)); if (md.length) x.md = md; } W[wk][tid] = x; } }
    const groups = canSeeGroups ? Object.entries(st.groups).filter(([chat]) => !otherGroup(S, chat)).map(([chat, g]) => { const t = truckOfChat(DB, chat), M = st.members[chat] || {};
      return { chat, title: g.title || '', alias: g.alias || '', truck: g.truck || '', at: g.at || 0, manual: !!g.manual, ign: !!g.ign, drvSet: Array.isArray(g.drv) && g.drv.length > 0,
        tags: driverTags(st, chat), sug: Array.isArray(g.drv) && g.drv.length ? [] : autoTags(st, chat, t, DB, g.title), members: Object.entries(M).map(([id, x]) => ({ id, n: x.n, u: x.u, c: x.c, med: x.med, last: x.last })).sort((a, b) => b.c - a.c) }; }) : [];
    return { weeks: W, groups, topics: canSeeGroups ? Object.entries(st.topics || {}).map(([id, name]) => ({ id, name })) : [], coTopic: canSeeGroups ? st.coTopic : {}, bot: ctx.botName || '' };
  }
  // The units that got no reminder in a week, and what is KNOWN about each one - never a guess. The bot skips a unit whose status is counted as OFF (In Shop, Out of Service ...),
  // so for every day the bot really reminded someone the unit's status at that hour is read back from the log of status changes (+ the unit's own status). A day whose status
  // cannot be known is left out. { ran: [dates the bot reminded anyone], u: { truckId: { days: { date: status name }, skip: [dates the unit was skipped], err, errAt } } }
  const factsCache = new Map();
  async function noRemFacts(wk) {
    const hit = factsCache.get(wk); if (hit && Date.now() - hit.at < 60e3) return hit.v;
    const { DB, S } = await loadAll(), st = await readState(), W = st.weeks[wk] || {}, tz = tzOf(S), out = { ran: [], u: {} }, at = {};
    for (const x of Object.values(W)) for (const d of x.rem || []) { const h = (x.remAt || {})[d] || ''; if (!(d in at) || (h && (!at[d] || h < at[d]))) at[d] = h; }
    out.ran = Object.keys(at).sort();
    const cand = (DB.trucks || []).filter(t => { const r = W[t.id] || {}; return ((t.tg && !t.archived) || r.done || (r.rem || []).length) && !r.done && !(r.rem || []).length; });
    const ch = out.ran.length && ctx.statusChanges ? await ctx.statusChanges(U(wk) - 864e5) : new Map(), hm0 = (S.tg || {}).ptiTime || DEF_TIME, nm = id => ((S.stat || []).find(x => x.id === id) || {}).n || '';
    // the moment "date hh:mm" happens in the company time zone
    const toMs = (date, hm) => { const [h, m] = String(hm || hm0).split(':').map(Number), g = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), h, m), l = localStr(g / 1000, tz); return g - (Date.UTC(+l.slice(0, 4), +l.slice(5, 7) - 1, +l.slice(8, 10), +l.slice(11, 13), +l.slice(14, 16)) - g); };
    const statusAt = (t, ms) => { const L = (ch.get(t.id) || []).slice().sort((a, b) => a.at - b.at); if (!L.length) return +t.stAt > ms ? null : t.status; let cur = L[0].from; for (const c of L) { if (c.at <= ms) cur = c.to; else break; } return cur == null ? null : cur; };
    for (const t of cand) {
      const r = W[t.id] || {}, days = {}, skip = [];
      for (const d of out.ran) { const id = statusAt(t, toMs(d, at[d])); if (id == null) continue; days[d] = nm(id) || '-'; if ((S.ptiOff || []).includes(id)) skip.push(d); }
      out.u[t.id] = { days, skip, err: r.err || '', errAt: r.errAt || '' };
    }
    factsCache.set(wk, { at: Date.now(), v: out }); return out;
  }
  // one finished week as plain numbers for the weekly report (lib/ptirep.js): per company, per unit: sent or not, why not, reminders.
  // only: a company id = the report of that company alone (its own chart, list of units not in service ...); empty / 'all' = every company together
  async function weekReport(wk, only) {
    const { DB, S } = await loadAll(), st = await readState(), W = st.weeks[wk] || {}, prev = st.weeks[iso(U(wk) - 7 * 864e5)] || {}, tz = tzOf(S), F = await noRemFacts(wk), NMS = await CIO.names(D.q);
    const fmt = (ms, o) => new Intl.DateTimeFormat('en-US', { timeZone: tz, ...o }).format(ms), hm12 = hm => { const [h, m] = String(hm).split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
    const scope = only && only !== 'all' ? String(only) : '', coName = scope ? ((S.comps || []).find(c => c.id === scope) || {}).n || '' : '';
    const trucks = (DB.trucks || []).filter(t => ((t.tg && !t.archived) || (W[t.id] && ((W[t.id].rem || []).length || W[t.id].done))) && (!scope || (t.company || '') === scope));
    const byCo = new Map(), byDay = [0, 0, 0, 0, 0, 0, 0], whyC = {}, nisL = [];
    const grpOf = t => !t.tg ? '' : /^-100\d{5,}$/.test(String(t.tg)) ? 'super' : 'basic';   // Telegram gives links to messages (and keeps the group id) only for supergroups
    for (const t of trucks) {
      const r = W[t.id] || {}, p = prev[t.id], done = !!r.done, rem = (r.rem || []).slice().sort(), sx = (S.stat || []).find(x => x.id === t.status) || null, stat = sx ? sx.n : '';
      // not in service: its status is counted as OFF (the bot skips it: In Shop, Out of Service, Inactive …) or is marked "Not working"
      const nis = offOf(S, t) ? 'off' : (sx && sx.w === false) ? 'nw' : '', grp = grpOf(t), err = r.err || '', fx = !done && !rem.length ? F.u[t.id] || null : null, skip = fx ? fx.skip : [];
      const skSt = skip.length ? fx.days[skip[skip.length - 1]] : '';   // the status it had when the bot skipped it
      let md = [], kOf = '';
      const filesLines = L => { const D = new Map(); for (const a of L) { const k = fmt(a[0] * 1000, { month: '2-digit', day: '2-digit' }); (D.get(k) || D.set(k, []).get(k)).push(a); }
        const out = [...D.entries()].map(([d, A]) => { const v = A.filter(a => a[1] === 'v').length, o = A.length - v, tt = a => fmt(a[0] * 1000, { hour: 'numeric', minute: '2-digit' }), what = [v ? v + (v === 1 ? ' video' : ' videos') : '', o ? o + (o === 1 ? ' photo/file' : ' photos/files') : ''].filter(Boolean).join(', ');
          return `${d}  ${what} · ${A.length > 1 ? tt(A[0]) + ' - ' + tt(A[A.length - 1]) : tt(A[0])}`; });
        return out.length > 4 ? [...out.slice(0, 4), `+ ${out.length - 4} more days`] : out; };
      if (!done) { md = driverMedia(st, tz, wk, r, t); const k = rem.length >= 3 ? '3 or more reminders' : rem.length ? rem.length + (rem.length === 1 ? ' reminder' : ' reminders') : err ? 'Reminder not delivered' : skip.length ? 'Not reminded - ' + skSt : nis === 'off' && !(fx && Object.keys(fx.days).length) ? 'Not reminded - ' + (stat || 'OFF') : 'No reminder yet'; whyC[k] = (whyC[k] || 0) + 1; kOf = k; }
      else { const g = new Date((r.sentAt ? new Date(r.sentAt * 1000).toISOString().slice(0, 10) : r.done) + 'T12:00:00Z').getUTCDay(); byDay[g]++; }
      const key = t.company || '', row = { num: String(t.num || '').replace(/\s*[-–]\s*$/, ''), driver: driverName(DB, t), done, rem: rem.length,
        remTxt: rem.map(d => d.slice(5, 7) + '/' + d.slice(8, 10) + ((r.remAt || {})[d] ? ' ' + hm12(r.remAt[d]) : '')).join(', '),
        sentTxt: done ? (r.sentAt ? fmt(r.sentAt * 1000, { month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit' }) : usD(r.done)) : '', by: CIO.maskStr(NMS, r.by || ''), n: r.n || 0, files: filesLines(md), stat, nis, grp, err, errAt: r.errAt || '', k: kOf,
        cnt: !done && r.cnt ? r.cnt : 0, need: !done && r.cnt ? (r.need || perOf(S, t)) : 0, nxt: !done && r.cnt ? DAYS[nextFrom(r.cnt, r.need || perOf(S, t)) - 1] : '', nf: done ? 0 : md.length, /* some PTIs accepted (the next one is asked from a later weekday) / files the driver sent */ skip: skip.map(d => d.slice(5, 7) + '/' + d.slice(8, 10)), skSt, days: fx ? Object.entries(fx.days).map(([d, n]) => [d.slice(5, 7) + '/' + d.slice(8, 10), n]) : [] };
      if (!byCo.has(key)) { const c = (S.comps || []).find(x => x.id === key); byCo.set(key, { id: key, name: c ? c.n : 'No company', color: (c && c.c) || '#888888', rows: [] }); }
      byCo.get(key).rows.push(row);
      const co = byCo.get(key).name;
      if (!done && nis) nisL.push({ num: row.num, driver: row.driver, company: co, stat: stat || 'OFF', kind: nis, rem: rem.length });
    }
    const nat = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true }), cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
    const rk = k => k === 'No reminder yet' ? 0 : k === 'Reminder not delivered' ? 1 : /^Not reminded/.test(k) ? 2 : k === '1 reminder' ? 3 : k === '2 reminders' ? 4 : 5;   // the order of the bars in the chart
    const cos = [...byCo.values()].sort((a, b) => (a.id ? 0 : 1) - (b.id ? 0 : 1) || nat(a.name, b.name)); cos.forEach(c => c.rows.sort((a, b) => nat(a.num, b.num)));
    const end = U(wk) + 6 * 864e5;
    return { wk, only: scope, coName, period: `${new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(U(wk))} - ${new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }).format(end)}`, made: fmt(Date.now(), { month: '2-digit', day: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).replace(',', ''), cos, byDay, why: Object.keys(whyC).sort((a, b) => rk(a) - rk(b) || cmp(a, b)).map(k => [k, whyC[k]]),
      ran: F.ran.map(d => d.slice(5, 7) + '/' + d.slice(8, 10)), nis: nisL.sort((a, b) => cmp(a.stat, b.stat) || nat(a.num, b.num)) };
  }
  async function mark(wk, truckId, done, by) {
    return withState(async st => { const W = st.weeks[wk] = st.weeks[wk] || {}, r = W[truckId] = W[truckId] || {};
      if (done) { r.done = r.done || new Date().toISOString().slice(0, 10); r.by = by; r.src = 'site'; r.at = Date.now(); } else { delete r.done; delete r.by; delete r.src; delete r.mids; delete r.posted; delete r.cnt; delete r.need; delete r.lastAcc; } return r; });
  }
  async function note(wk, truckId, txt) { return withState(async st => { const W = st.weeks[wk] = st.weeks[wk] || {}, r = W[truckId] = W[truckId] || {}; if (txt) r.note = txt; else delete r.note; return r; }); }
  async function link(chat, truckId, by) {
    const r = truckId ? await linkTruck(chat, truckId, by) : (await D.q("UPDATE records SET data = data - 'tg', updated_at = now() WHERE coll='trucks' AND data->>'tg' = $1 AND ws=$2", [String(chat), ws]), null);
    await withState(async st => { if (st.groups[chat]) { if (truckId) st.groups[chat].truck = truckId; else delete st.groups[chat].truck; } });
    return r;
  }

  // the site gives a group its own name (only for the site) and/or its truck; the name is matched like a group name
  // drv: the driver(s) to tag, set by hand — "@William, 123456789" (username or Telegram id); '' = back to automatic
  const parseDrv = (txt, M) => String(txt || '').split(/[,\s]+/).map(x => x.trim()).filter(Boolean).slice(0, 4).map(x => { if (/^-?\d{4,20}$/.test(x)) return { id: x, u: (M[x] || {}).u || '', n: (M[x] || {}).n || '' }; const u = x.replace(/^@/, ''); if (!/^[A-Za-z0-9_]{3,40}$/.test(u)) return null; const k = Object.keys(M).find(k => low(M[k].u) === low(u)); return { id: k || '', u, n: k ? M[k].n : '' }; }).filter(Boolean);
  async function nameGroup(chat, name, truckId, by, drv) {
    const { DB, S } = await loadAll(); let t = truckId ? (DB.trucks || []).find(x => x.id === truckId) : null;
    if (!t && name) t = matchTitle(name, DB, S);
    await withState(async st => { const g = st.groups[chat] = st.groups[chat] || { title: '', at: Date.now(), manual: true }; if (name !== undefined) { if (name) g.alias = name; else delete g.alias; } delete g.ign; if (t) g.truck = t.id;
      if (drv !== undefined) { const L = parseDrv(drv, st.members[chat] || {}); if (L.length) g.drv = L; else delete g.drv; } });
    if (t) await linkTruck(chat, t.id, by);
    return t ? { truck: t.id, num: t.num } : { truck: '' };
  }
  // send an accepted PTI to the PTI group again (e.g. it failed: wrong group id)
  async function repost(wk, truckId) {
    const { DB, S } = await loadAll(), t = (DB.trucks || []).find(x => x.id === truckId); if (!t || !t.tg) return { ok: false, description: 'no group' };
    let out = { ok: false, description: 'nothing to send' };
    await withState(async st => { const r = ((st.weeks[wk] || {})[truckId]) || {}; if (!r.done) { out = { ok: false, description: 'not sent' }; return; }
      const ids = new Set(r.mids || []), L = (st.vids[String(t.tg)] || []).filter(x => ids.has(x.mid)).sort((a, b) => a.date - b.date); if (!L.length) { out = { ok: false, description: 'the photos / videos are older than 8 days' }; return; }
      const res = await postAlbum(S, DB, t, L, r.by, r.done, st); r.posted = !!res.ok; r.err = res.ok ? '' : String(res.description || '').slice(0, 200); out = res; });
    return out;
  }
  async function setTopic(coId, thread, name) { return withState(async st => { if (thread) { st.coTopic[coId] = String(thread); if (name) st.topics[String(thread)] = String(name).slice(0, 128); } else delete st.coTopic[coId]; return st.coTopic; }); }
  // the bot leaves a group (from the site): out of the list, the truck unlinked
  async function leaveGroup(chat) {
    const r = await api('leaveChat', { chat_id: chat });
    await withState(async st => { delete st.groups[chat]; delete st.vids[chat]; delete st.members[chat]; });
    await D.q("UPDATE records SET data = data - 'tg', updated_at = now() WHERE coll='trucks' AND data->>'tg' = $1 AND ws=$2", [String(chat), ws]);
    return r || { ok: false };
  }
  async function dropGroup(chat) { await withState(async st => { const g = st.groups[chat] = st.groups[chat] || { title: '', at: Date.now() }; g.ign = true; delete g.truck; delete st.vids[chat]; });   /* not a driver group: hidden from the list, never linked by itself */ await D.q("UPDATE records SET data = data - 'tg', updated_at = now() WHERE coll='trucks' AND data->>'tg' = $1 AND ws=$2", [String(chat), ws]); }
  return { onGroupMessage, onMember, tick, view, weekReport, noRemFacts, checkGroup, mark, note, link, nameGroup, dropGroup, preview, setTopic, leaveGroup, repost, broadcast, weekOf, matchTitle, unitKey, coWords, _state: readState, _withState: withState };
}
module.exports = { make };
