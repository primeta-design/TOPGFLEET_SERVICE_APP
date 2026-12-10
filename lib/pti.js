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
  const norm = st => { st.groups = st.groups || {}; st.topics = st.topics || {}; st.vids = st.vids || {}; st.weeks = st.weeks || {}; st.members = st.members || {}; st.fids = st.fids || {}; st.coTopic = st.coTopic || {}; return st; };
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
  async function isTeam(uid) { const c = TEAM.get(uid); if (c && Date.now() - c.at < 5 * 60e3) return c.team; const u = await linkedUser(String(uid)).catch(() => null); const team = !!(u && !u.disabled && u.role !== 'driver'); TEAM.set(uid, { team, at: Date.now() }); return team; }
  async function seeMembers(id, users, media) {
    const L = []; for (const f of users) if (f && !f.is_bot && !(await isTeam(f.id))) L.push(f);
    if (!L.length) return;
    await withState(async st => { const M = st.members[id] = st.members[id] || {};
      for (const f of L) { const k = String(f.id), o = M[k] || {}; M[k] = { n: who(f), u: f.username || '', c: (o.c || 0) + 1, med: (o.med || 0) + (media ? 1 : 0), last: Date.now() }; }
      const keys = Object.keys(M); if (keys.length > 30) keys.sort((a, b) => M[a].last - M[b].last).slice(0, keys.length - 30).forEach(k => delete M[k]); });
  }
  const nameToks = s => low(s).split(/[^\p{L}\p{N}]+/u).filter(x => x.length >= 3);
  // manual tag from the site first; else the people whose name is in the group name (or the truck's drivers' names); else the one who sends photos / videos
  function driverTags(st, chat, truck, DB, title) {
    const g = st.groups[chat] || {}; if (Array.isArray(g.drv) && g.drv.length) return g.drv;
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
    const v = vidOf(m);
    if (v) {   // keep the driver's videos for a few days, so a "PTI ok" can send them all together
      await withState(async st => {
        const L = (st.vids[id] || []).filter(x => x.date > Date.now() / 1000 - VID_KEEP_H * 3600);
        L.push({ mid: m.message_id, fid: v.fid, t: v.t, dur: v.dur, from: String((m.from && m.from.id) || ''), fn: who(m.from), date: m.date, mg: m.media_group_id || '' });
        st.vids[id] = L.slice(-120);
        const n = nowIn(tzOf(S)), wk = weekOf(n.date), W = st.weeks[wk] = st.weeks[wk] || {}, r = W[truck.id] = W[truck.id] || {};
        if (!r.done) { r.clips = (r.clips || 0) + 1; if (v.t === 'video') r.clipDur = Math.max(r.clipDur || 0, v.dur || 0); else r.pics = (r.pics || 0) + 1; r.lastClip = n.date; }
      });
      return true;
    }
    const text = String(m.text || m.caption || ''), re = trigRe(S), rep = m.reply_to_message;
    if (await pmMileage(m, S, truck, text)) return true;
    if (!re || !rep || !re.test(text)) return false;
    const rv = vidOf(rep); if (!rv) return false;
    const lu = await linkedUser(String((m.from && m.from.id) || '')); if (!lu || lu.disabled || lu.role === 'driver') return false;   // only the team (people linked to the site)
    let out = null;
    await withState(async st => {
      const n = nowIn(tzOf(S)), wk = weekOf(n.date), W = st.weeks[wk] = st.weeks[wk] || {}, r = W[truck.id] = W[truck.id] || {};
      // not everything a driver sends is a PTI: only what the same person sent within 10 minutes before / after the photo or video that was replied to
      const from = String((rep.from && rep.from.id) || ''), old = new Set(r.mids || []), a0 = rep.date - WIN_S, a1 = rep.date + WIN_S;
      let L = (st.vids[id] || []).filter(x => x.from === from && x.date >= a0 && x.date <= a1 && !old.has(x.mid));
      if (!L.some(x => x.mid === rep.message_id) && !old.has(rep.message_id)) L.push({ mid: rep.message_id, fid: rv.fid, t: rv.t, dur: rv.dur, from, fn: who(rep.from), date: rep.date });
      L = L.filter((x, i, a) => a.findIndex(y => y.mid === x.mid || y.fid === x.fid) === i).sort((a, b) => a.date - b.date || a.mid - b.mid).slice(-50);
      if (!L.length) { out = { again: true }; return; }   // all of it was already accepted
      const res = await postAlbum(S, DB, truck, L, lu.name, n.date, st);
      r.sentAt = r.done && r.sentAt ? r.sentAt : Math.min(...L.map(x => x.date)); r.n = (r.done ? (r.n || 0) : 0) + L.length; r.done = n.date; r.by = lu.name; r.at = Date.now(); r.mids = [...(r.mids || []), ...L.map(x => x.mid)].slice(-200); r.src = 'tg'; r.posted = !!res.ok; r.err = res.ok ? '' : String(res.description || '').slice(0, 200);
      out = { res, n: L.length };
    });
    if (out && !out.again) {
      if (!out.res.ok) console.error('pti album', out.res.description);
      await send(id, `✅ PTI accepted for unit <b>${esc(truck.num)}</b>${out.n > 1 ? ` (${out.n} photos / videos)` : ''}. Thank you! The next PTI is due next week.`, { reply_to_message_id: m.message_id });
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
    const lu = await linkedUser(String((m.from && m.from.id) || '')); if (!lu || lu.disabled || lu.role === 'driver') return false;   // only the team
    const r = await D.q("SELECT data FROM records WHERE coll='trucks' AND id=$1 AND ws=$2", [truck.id, ws]); const d = r.rows[0] && r.rows[0].data; if (!d) return false;
    if (d.tsid && d.miles !== '' && d.miles != null && isFinite(+d.miles)) {   // a Samsara truck: Samsara keeps its own odometer — the number written is the truck dash; keep the difference on its PM plan
      const pr = await D.q("SELECT id, data FROM records WHERE coll='plans' AND data->>'truck'=$1 AND (data->>'pm') IS NOT NULL AND ws=$2 ORDER BY updated_at DESC LIMIT 1", [truck.id, ws]);
      const now = new Date().toISOString(); let pid, pd;
      if (pr.rows[0]) { pid = pr.rows[0].id; pd = pr.rows[0].data; } else { pid = 'pm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); pd = { truck: truck.id, name: 'PM service', pm: 1, everyMi: 25000, everyDays: '', lastMi: '', lastDate: '' }; }
      pd.id = pid; pd.src = 'dash'; pd.off = mi - +d.miles; pd.offAt = now; pd.offBy = lu.name;
      await D.q("INSERT INTO records (ws, coll, id, data, updated_at, updated_by) VALUES ($4, 'plans', $1, $2::jsonb, now(), $3) ON CONFLICT (ws,coll, id) DO UPDATE SET data=$2::jsonb, updated_at=now(), updated_by=$3", [pid, JSON.stringify(pd), lu.id, ws]);
      await send(String(m.chat.id), `✅ Thank you! Unit <b>${esc(String(truck.num).replace(/\s*[-–].*$/, ''))}</b> dash mileage updated: <b>${mi.toLocaleString('en-US')} mi</b>.`, { reply_to_message_id: m.message_id });
      return true;
    }
    const prev = d.miles, now = new Date().toISOString(), mh = Array.isArray(d.mh) ? d.mh : [];
    if (!mh.length && prev !== '' && prev != null && +prev !== mi) mh.push({ mi: +prev, at: null, src: 'unknown' });
    mh.push({ mi, at: now, src: 'telegram', by: lu.name }); d.mh = mh.sort((p, q) => String(q.at || '').localeCompare(String(p.at || ''))).slice(0, 300);
    d.miles = String(mi); d.miAt = now;
    await D.q("UPDATE records SET data=$2::jsonb, updated_at=now(), updated_by=$3 WHERE coll='trucks' AND id=$1 AND ws=$4", [truck.id, JSON.stringify(d), lu.id, ws]);
    await send(String(m.chat.id), `✅ Thank you! Unit <b>${esc(String(truck.num).replace(/\s*[-–].*$/, ''))}</b> mileage updated: <b>${mi.toLocaleString('en-US')} mi</b>.`, { reply_to_message_id: m.message_id });
    return true;
  }
  /* ---------- a one-off send from the site: a sticker (or a text) to every group, or only those that have / have not sent this week's PTI, or (PM) the manual / due trucks ---------- */
  const pmState = (DB, t) => { const p = (DB.plans || []).find(x => x.truck === t.id && x.pm); if (!p || p.lastMi === '' || p.lastMi == null || !+p.everyMi || t.miles === '' || t.miles == null) return 'none'; const off = t.tsid && p.src === 'dash' && p.off !== '' && p.off != null && isFinite(+p.off) ? +p.off : 0, left = +p.lastMi + +p.everyMi - (+t.miles + off); /* Samsara trucks: counted on the dash mileage when set */ return left < 0 ? 'over' : left <= 3000 ? 'urgent' : 'ok'; };
  async function broadcast(kind, o, onlyCo) {
    const { DB, S } = await loadAll(), st0 = await readState(), n = nowIn(tzOf(S)), wk = weekOf(n.date), cfg = (kind === 'pm' ? S.pmCfg : S.ptiCfg) || {};
    const stk = o.stk ? (cfg.stickers || []).find(x => x.id === o.stk) : null, txt = String(o.text || '').trim();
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
      let last = { ok: true };
      for (const it of items.filter(x => x.media || x.text)) { last = it.media ? await (it.media.length > 1 ? sendAlbum(t.tg, it.media, it.text, fids, S) : sendMedia(t.tg, it.media[0], it.text, fids)) : await send(t.tg, it.text); if (!last || !last.ok) break; await new Promise(r => setTimeout(r, 100)); }
      if (last && last.ok) { sent++; if (kind === 'pti' && o.aud === 'not') await withState(async st => { const W = st.weeks[wk] = st.weeks[wk] || {}, x = W[t.id] = W[t.id] || {}; x.rem = [...new Set([...(x.rem || []), n.date])]; x.remAt = { ...(x.remAt || {}), [n.date]: n.hm }; }); }
      else if (errors.length < 5) errors.push(`${t.num}: ${String((last && last.description) || 'error').slice(0, 120)}`);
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
    const wk = weekOf(n.date), day = dayNo(n.date), linked = (DB.trucks || []).filter(t => t.tg && !t.archived && (!onlyCo || t.company === onlyCo)), list = linked.filter(t => !offOf(S, t) && !((st0.weeks[wk] || {})[t.id] || {}).done);
    const why = { linked: linked.length, off: linked.filter(t => offOf(S, t)).length, done: linked.filter(t => !offOf(S, t) && ((st0.weeks[wk] || {})[t.id] || {}).done).length, errors: [] };   // for "send now": why nothing went
    let sent = 0; const gone = [], fids = { ...(st0.fids || {}) };
    if (!force && !onlyCo) await withState(async st => { st.lastRem = n.date; });   // "send now" from the site does not cancel the scheduled one
    for (const t of list) {
      let skip = false;
      { const cur = await readState(); if (((cur.weeks[wk] || {})[t.id] || {}).done) skip = true; }
      if (skip) continue;
      const r = await remindOne(S, DB, t, day, st0, fids);
      // a reminder counts (report: "reminded on") only when it really reached the group
      if (r && r.ok) await withState(async st => { const W = st.weeks[wk] = st.weeks[wk] || {}, x = W[t.id] = W[t.id] || {}; x.rem = [...new Set([...(x.rem || []), n.date])]; x.remAt = { ...(x.remAt || {}), [n.date]: n.hm }; });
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
  async function view(allowedTruckIds, canSeeGroups) {
    const st = await readState(), W = {}, { DB, S } = await loadAll();
    for (const [wk, v] of Object.entries(st.weeks)) { W[wk] = {}; for (const [tid, r] of Object.entries(v)) if (!allowedTruckIds || allowedTruckIds.has(tid)) { const { mids, ...x } = r; W[wk][tid] = x; } }
    const groups = canSeeGroups ? Object.entries(st.groups).filter(([chat]) => !otherGroup(S, chat)).map(([chat, g]) => { const t = truckOfChat(DB, chat), M = st.members[chat] || {};
      return { chat, title: g.title || '', alias: g.alias || '', truck: g.truck || '', at: g.at || 0, manual: !!g.manual, ign: !!g.ign, drvSet: Array.isArray(g.drv) && g.drv.length > 0,
        tags: driverTags(st, chat, t, DB, g.title), members: Object.entries(M).map(([id, x]) => ({ id, n: x.n, u: x.u, c: x.c, med: x.med, last: x.last })).sort((a, b) => b.c - a.c) }; }) : [];
    return { weeks: W, groups, topics: canSeeGroups ? Object.entries(st.topics || {}).map(([id, name]) => ({ id, name })) : [], coTopic: canSeeGroups ? st.coTopic : {}, bot: ctx.botName || '' };
  }
  async function mark(wk, truckId, done, by) {
    return withState(async st => { const W = st.weeks[wk] = st.weeks[wk] || {}, r = W[truckId] = W[truckId] || {};
      if (done) { r.done = r.done || new Date().toISOString().slice(0, 10); r.by = by; r.src = 'site'; r.at = Date.now(); } else { delete r.done; delete r.by; delete r.src; delete r.mids; delete r.posted; } return r; });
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
  return { onGroupMessage, onMember, tick, view, mark, note, link, nameGroup, dropGroup, preview, setTopic, leaveGroup, repost, broadcast, weekOf, matchTitle, unitKey, coWords, _state: readState, _withState: withState };
}
module.exports = { make };
