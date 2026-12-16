'use strict';
// Telegram bot: webhook, account linking, /status /alerts, daily digest, High Priority list for the workers group.
const crypto = require('crypto');
const DIGEST_HOUR = Math.min(23, Math.max(0, +process.env.DIGEST_HOUR || 8));
const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
// Each workspace runs its own bot. A context X = { ws, token, secret, bot, ai, pti } carries the token/secret and caches getMe.
// The main workspace falls back to the TELEGRAM_BOT_TOKEN / TELEGRAM_WEBHOOK_SECRET env vars so existing deployments keep working unchanged.
const MAIN = { ws: 'main', token: process.env.TELEGRAM_BOT_TOKEN || '', secret: process.env.TELEGRAM_WEBHOOK_SECRET || '', bot: null, ai: null, pti: null, env: true };
const BOTS = new Map([['main', MAIN]]);
const enabled = (X = MAIN) => !!(X && X.token && X.secret);

// upload a file (multipart) — used for the PTI stickers the first time; after that Telegram's file id is reused
async function apiForm(X, method, fields, file) {
  if (!X || !X.token) return { ok: false, description: 'no token' };
  try {
    const fd = new FormData(); for (const [k, v] of Object.entries(fields || {})) if (v !== undefined && v !== null) fd.append(k, String(v));
    for (const f of (Array.isArray(file) ? file : file ? [file] : [])) fd.append(f.field, new Blob([require('fs').readFileSync(f.path)], { type: f.mime || 'application/octet-stream' }), f.name || 'file');   // one file, or several (an album: attach://field)
    const r = await fetch(`https://api.telegram.org/bot${X.token}/${method}`, { method: 'POST', body: fd, signal: AbortSignal.timeout(180000) });
    return await r.json();
  } catch (e) { return { ok: false, description: 'upload: ' + e.message }; }
}
async function api(X, method, body) {
  if (!X || !X.token) return { ok: false, description: 'no token' };
  try {
    const r = await fetch(`https://api.telegram.org/bot${X.token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(15000) });
    return await r.json();
  } catch (e) { return { ok: false, description: 'network: ' + e.message }; }
}
// a file that is in memory (a zip) sent to a chat as a document
async function sendBuf(X, chat, buf, name, caption) {
  if (!X || !X.token) return { ok: false, description: 'no token' };
  try {
    const fd = new FormData(); fd.append('chat_id', String(chat)); if (caption) { fd.append('caption', String(caption).slice(0, 1000)); fd.append('parse_mode', 'HTML'); }
    fd.append('document', new Blob([buf], { type: 'application/zip' }), name);
    const r = await fetch(`https://api.telegram.org/bot${X.token}/sendDocument`, { method: 'POST', body: fd, signal: AbortSignal.timeout(120000) });
    return await r.json();
  } catch (e) { return { ok: false, description: 'upload: ' + e.message }; }
}
const send = (X, chat, html, extra) => api(X, 'sendMessage', { chat_id: chat, text: String(html).slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true, ...(extra || {}) });

/* ---------- dates in the company time zone ---------- */
function nowIn(tz) {
  let f; try { f = new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); }
  catch { f = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); }
  const p = Object.fromEntries(f.formatToParts(new Date()).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}`, h: +p.hour };
}
const U = s => { const [y, m, d] = String(s).split('-').map(Number); return Date.UTC(y, m - 1, d); };
const dayDiff = (s, today) => s ? Math.round((U(s) - U(today)) / 864e5) : null;
const addDays = (s, n) => { const d = new Date(U(s) + n * 864e5); return d.toISOString().slice(0, 10); };

/* ---------- the same rules the site uses ---------- */
// W = when PM shows "due soon" (Settings: kv pmWarn, default 5,000 mi or 30 days); a PM counted on the truck's dash mileage adds its offset
function planState(p, tr, today, W) {
  const wm = W && +W.mi > 0 ? +W.mi : 5000, wd = W && +W.days > 0 ? +W.days : 30, dash = !!(tr && tr.tsid && p.src === 'dash' && p.off !== '' && p.off != null && isFinite(+p.off));
  const nm = p.lastMi !== '' && p.lastMi != null && +p.everyMi ? +p.lastMi + +p.everyMi : null, nd = p.lastDate && +p.everyDays ? addDays(p.lastDate, +p.everyDays) : null;
  const miles = tr && tr.miles !== '' && tr.miles != null ? +tr.miles + (dash ? +p.off : 0) : null, rm = nm != null && miles != null ? nm - miles : null, rd = nd ? dayDiff(nd, today) : null;
  let st = 'ok'; if ((rm != null && rm < 0) || (rd != null && rd < 0)) st = 'over'; else if ((rm != null && rm <= wm) || (rd != null && rd <= wd)) st = 'soon';
  return { st, rm, rd };
}
const effPrio = (i, S, today) => {
  const P = S.prio && S.prio.length ? S.prio : [{ id: 'p1', n: 'High' }];
  return P.find(p => p.id == i.pr) || P[P.length - 1];
};
const nf = n => (+n || 0).toLocaleString('en-US');
function compute(DB, S, today) {
  const byId = (L, id) => L.find(x => x.id == id), out = { over: [], soon: [], cant: [], issues: [] };
  const stat = id => (S.stat || []).find(s => s.id == id);
  // ONE rule for "needs attention", the same as the site (Alerts, bell, Today): PM, cab card, documents, driver licence and medical card, all warned
  // wd days ahead (Settings → "Due soon", kv pmWarn.days, default 30). Archived units are left out.
  const wd = S.pmWarn && +S.pmWarn.days > 0 ? +S.pmWarn.days : 30, live = x => x && !x.archived;
  (DB.trucks || []).forEach(tr => { const s = stat(tr.status); if (s && s.w === false) out.cant.push(`${tr.num}: ${s.n}`); });
  (DB.plans || []).forEach(p => {
    const tr = byId(DB.trucks, p.truck); if (!live(tr)) return; const s = planState(p, tr, today, S.pmWarn); if (s.st === 'ok') return;
    const bits = []; if (s.rm != null) bits.push(s.rm < 0 ? `over by ${nf(-s.rm)} mi` : `in ${nf(s.rm)} mi`); if (s.rd != null) bits.push(s.rd < 0 ? `${-s.rd} d overdue` : `in ${s.rd} d`);
    (s.st === 'over' ? out.over : out.soon).push(`${tr.num}: ${p.name} (${bits.join(', ')})`);
  });
  const hid = S.hideF || { tr: ['plate', 'cab', 'owner'] }, cabOff = Array.isArray(hid.tr) && hid.tr.includes('cab');   // cab card switched off in Profile → Fields
  const when = d => d < 0 ? `expired ${-d} d ago` : d === 0 ? 'expires today' : `in ${d} d`, DOC_T = { reg: 'Registration', ins: 'Insurance', ann: 'Annual inspection', perm: 'Permit', other: 'Document' };   // the same words as the site
  (DB.trucks || []).forEach(tr => { if (!tr.cab || cabOff || !live(tr)) return; const d = dayDiff(tr.cab, today); if (d == null || isNaN(d) || d > wd) return; (d < 0 ? out.over : out.soon).push(`${tr.num}: cab card ${when(d)}`); });
  (DB.docs || []).forEach(x => {
    if (!x.exp) return; const d = dayDiff(x.exp, today); if (d == null || isNaN(d) || d > wd) return;
    const un = x.kind === 'truck' ? byId(DB.trucks, x.uid) : byId(DB.trailers, x.uid); if (!live(un)) return;
    const name = `${un.num}: ${x.title || DOC_T[x.type] || 'Document'}`;
    (d < 0 ? out.over : out.soon).push(`${name} (${when(d)})`);
  });
  (DB.drivers || []).forEach(dr => [['lic', 'driver license'], ['med', 'medical card']].forEach(([f, lab]) => {
    if (!dr[f]) return; const d = dayDiff(dr[f], today); if (d == null || isNaN(d) || d > wd) return;
    (d < 0 ? out.over : out.soon).push(`${dr.name || '?'}: ${lab} ${when(d)}`);
  }));
  const top = (S.prio && S.prio[0]) ? S.prio[0].id : 'p1';
  (DB.issues || []).filter(i => i.status !== 'closed' && effPrio(i, S, today).id === top).forEach(i => out.issues.push(`${i.title || '–'}${i.desc ? ' — ' + i.desc : ''}`));
  return out;
}
const list = (title, L, max = 25) => L.length ? `<b>${title} (${L.length})</b>\n` + L.slice(0, max).map(x => '• ' + esc(x)).join('\n') + (L.length > max ? `\n… +${L.length - max} more` : '') : '';
const alertsText = (c, head) => {
  const parts = [list('🔴 Overdue / expired', c.over), list('🟡 Coming up', c.soon), list('⛔ Can’t work', c.cant), list('❗ High priority issues', c.issues),
    list('🅿️ Parking ends today or tomorrow', c.park || []), list('📹 No PTI yet this week', c.pti || []), list('📡 Not reporting to Samsara (3+ days)', c.off || [])].filter(Boolean);
  return parts.length ? (head ? `<b>${esc(head)}</b>\n\n` : '') + parts.join('\n\n') : (head ? `<b>${esc(head)}</b>\n\n` : '') + '✅ Nothing needs attention.';
};

/* ---------- wiring ---------- */
let D = null;   // { q, loadAll, scopeState, allowedOf, audit, userById }
async function dataFor(X, user) { const { DB, S } = await D.loadAll(X.ws); const A = user ? D.allowedOf(user) : null; return { DB: A ? D.scopeState(DB, A) : DB, S }; }

const HELP = '<b>TOPGFLEET assistant</b>\nWrite to me in plain words (any language) — I can look things up and change data on the site for you.\n\n/status — trucks by status\n/alerts — what needs attention\n/digest on|off — daily morning summary\n/new — start a fresh conversation\n/chatid — show this chat’s id\n/stop — unlink this chat';
async function linkedUser(X, chatId) {
  const r = await D.q('SELECT u.* FROM tg_chats c JOIN users u ON u.id=c.user_id WHERE c.chat_id=$1 AND u.ws=$2 AND NOT u.disabled AND u.role<>\'driver\'', [String(chatId), X.ws]);
  return r.rows[0] || null;
}
async function groupAllowed(X, chatId) { const { S } = await D.loadAll(X.ws); const g = S.tg || {}; return [g.work, ...((S.comps || []).flatMap(c => [c.inv, c.mgr]))].filter(Boolean).map(String).includes(String(chatId)); }

// the sender's private chat id equals their Telegram user id; they count as the owner only if that chat is linked to the owner account
async function ownerChat(X, senderId) { const u = await linkedUser(X, senderId); return u && u.is_owner ? u : null; }
const BUSY = new Set();
async function AIchat(X, user, level, chatId, text, att) {
  if (!X.ai) return;
  if (BUSY.has(chatId)) return send(X, chatId, '⏳ One moment, I am still working on your previous message.');
  BUSY.add(chatId);
  const typing = setInterval(() => api(X, 'sendChatAction', { chat_id: chatId, action: 'typing' }), 4500); api(X, 'sendChatAction', { chat_id: chatId, action: 'typing' });
  try { const r = await X.ai.chat(user, level, chatId, text, att); await sendLong(X, chatId, r); }
  catch (e) { console.error('tg ai', e.message); await send(X, chatId, '⚠️ Something went wrong while I worked on that. Please try again.'); }
  finally { clearInterval(typing); BUSY.delete(chatId); }
}
async function sendLong(X, chat, html) { const t = String(html || '…'); for (let i = 0; i < t.length; i += 3800) { const part = t.slice(i, i + 3800), r = await send(X, chat, part); if (!r.ok && /parse|entit/i.test(r.description || '')) await send(X, chat, part.replace(/<[^>]+>/g, ''), { parse_mode: undefined }); } }

/* a photo / file sent to the bot: downloaded from Telegram (bots may fetch up to 20 MB), kept on the site's file store
   so the assistant can attach it to an invoice or a document, and handed to the AI to read */
const FILE_OK = { 'application/pdf': 1, 'image/jpeg': 1, 'image/png': 1, 'image/webp': 1, 'image/gif': 1, 'text/plain': 1, 'text/csv': 1, 'application/json': 1 };
const mimeOf = (name, given) => { const n = String(name || '').toLowerCase(); if (/\.pdf$/.test(n)) return 'application/pdf'; if (/\.jpe?g$/.test(n)) return 'image/jpeg'; if (/\.png$/.test(n)) return 'image/png'; if (/\.webp$/.test(n)) return 'image/webp'; if (/\.gif$/.test(n)) return 'image/gif'; if (/\.(txt|log|md)$/.test(n)) return 'text/plain'; if (/\.csv$/.test(n)) return 'text/csv'; if (/\.json$/.test(n)) return 'application/json'; return String(given || '').toLowerCase(); };
async function fetchTgFile(X, m, userId) {
  const ph = Array.isArray(m.photo) && m.photo.length ? m.photo[m.photo.length - 1] : null, doc = m.document || null, f = ph || doc; if (!f) return null;
  const name = doc ? String(doc.file_name || 'file') : 'photo.jpg', mime = ph ? 'image/jpeg' : mimeOf(name, doc.mime_type);
  if ((f.file_size || 0) > 20 * 1024 * 1024) return { name, mime, err: 'big' };
  if (!FILE_OK[mime]) return { name, mime, err: 'type' };
  const g = await api(X, 'getFile', { file_id: f.file_id }); if (!g.ok || !g.result || !g.result.file_path) return { name, mime, err: 'dl' };
  try {
    const r = await fetch(`https://api.telegram.org/file/bot${X.token}/${g.result.file_path}`, { signal: AbortSignal.timeout(60000) }); if (!r.ok) return { name, mime, err: 'dl' };
    const buf = Buffer.from(await r.arrayBuffer()); let id = null;
    if (/^image\//.test(mime) && buf.length > 5 * 1024 * 1024) return { name, mime, err: 'img' };   // the AI reads pictures up to 5 MB
    if (/^(application\/pdf|image\/(jpeg|png))$/.test(mime) && D.dataDir) {   // the kinds the site can show: kept so it can be attached to a record
      id = require('crypto').randomBytes(12).toString('base64url'); const fs = require('fs'), path = require('path');
      fs.mkdirSync(D.dataDir, { recursive: true }); fs.writeFileSync(path.join(D.dataDir, id), buf, { mode: 0o600 });
      const safe = name.replace(/[^\w.\- ]/g, '_').slice(0, 120);
      await D.q('INSERT INTO files(id,name,mime,size,path,uploaded_by) VALUES($1,$2,$3,$4,$5,$6)', [id, safe, mime, buf.length, id, userId]);
    }
    return { name, mime, buf, id };
  } catch (e) { console.error('tg file in', e.message); return { name, mime, err: 'dl' }; }
}
async function onMessage(X, m) {
  const chat = m.chat, hasFile = !!((Array.isArray(m.photo) && m.photo.length) || m.document), text = (m.text || m.caption || '').trim();
  if (!text && !hasFile) {   // a kind of message the bot cannot use (voice, sticker, video, a format Telegram does not pass to bots…): say so instead of staying silent
    const kinds = Object.keys(m).filter(k => !['message_id', 'from', 'chat', 'date', 'entities', 'caption_entities', 'forward_origin', 'forward_from', 'forward_date', 'reply_to_message', 'via_bot', 'has_protected_content', 'is_topic_message', 'message_thread_id', 'link_preview_options'].includes(k));
    console.log('tg: message with nothing to read:', kinds.join(',') || '(empty)');
    if (chat && chat.type === 'private') { const lu = await linkedUser(X, String((m.from && m.from.id) || chat.id)); if (lu && (await X.ai.accessOf(lu))) await send(X, String(chat.id), `⚠️ I could not read that message${kinds.length ? ` (Telegram sent it to me as: <code>${esc(kinds.join(', '))}</code>)` : ''}. Send it as plain text, a photo / screenshot, a PDF or a CSV file.`); }
    return;
  }
  const priv = chat.type === 'private', id = String(chat.id), sender = String((m.from && m.from.id) || (priv ? chat.id : ''));
  const isCmd = text.startsWith('/'), [cmdRaw, ...args] = text.split(/\s+/), cmd = isCmd ? cmdRaw.split('@')[0].toLowerCase() : '';
  // The one-time link code is the only thing anyone but the owner can use (it proves they are signed in on the site).
  if (cmd === '/start' && priv && args[0]) {
    const code = (args[0] || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const r = await D.q('DELETE FROM tg_codes c USING users u WHERE c.code=$1 AND c.expires>now() AND u.id=c.user_id AND u.ws=$2 RETURNING c.user_id', [code, X.ws]);
    if (!r.rows[0]) { const o = await linkedUser(X, sender); return o && (await X.ai.accessOf(o)) ? send(X, id, '⚠️ That code is wrong or expired. Generate a new one on the site.') : undefined; }
    const u = (await D.q('SELECT * FROM users WHERE id=$1 AND ws=$2 AND NOT disabled', [r.rows[0].user_id, X.ws])).rows[0]; if (!u) return;
    await D.q('INSERT INTO tg_chats(chat_id,user_id) VALUES($1,$2) ON CONFLICT (chat_id) DO UPDATE SET user_id=EXCLUDED.user_id, linked_at=now()', [id, u.id]);
    D.audit(u.id, 'telegram.link', id, {}, null);
    return send(X, id, u.is_owner ? `✅ Linked to <b>${esc(u.name)}</b>. I am your assistant: write to me in plain words and I will do it on the site (read, add, change). You also get the morning summary and urgent alerts here.\n\nTry: <i>how many trucks are at the shop?</i>` : `✅ Linked to <b>${esc(u.name)}</b>. You will get the morning summary and urgent alerts here.`);
  }
  // A truck's group: someone signed in on the site made a one-time link (/api/tg/truck-link) and added the bot with it.
  if (cmd === '/start' && !priv && /^T[A-Z0-9]{10}$/i.test(args[0] || '')) {
    const v = await takeTruckCode(X, args[0].toUpperCase()); if (!v) return;   // wrong / expired / used: silence, like every other stranger
    const r = await D.q("UPDATE records SET data = data || $2::jsonb, updated_at = now(), updated_by = $3 WHERE coll='trucks' AND id=$1 AND ws=$4 RETURNING data->>'num' AS num", [v.t, JSON.stringify({ tg: id }), v.u, X.ws]);
    if (!r.rows[0]) return; D.audit(v.u, 'telegram.truck', v.t, { chat: id }, null);
    return;   // linked quietly: the PTI page shows it
  }
  // Everything else: the owner, and the people the owner allowed (AI page). Anyone else gets no reply at all.
  const lu = await linkedUser(X, sender), level = lu ? await X.ai.accessOf(lu) : null; if (!level) return;
  const isOwner = level === 'owner';
  if (cmd === '/ptigroup' && !priv) {   // the owner sets this group as the PTI Outsource group (videos go to its company topics)
    if (!isOwner) return;
    const r0 = await D.q("SELECT value FROM kv WHERE ws=$1 AND key='tg'", [X.ws]), g = Object.assign({}, (r0.rows[0] && r0.rows[0].value) || {}, { ptiGrp: id });
    await D.q("INSERT INTO kv(ws,key,value) VALUES($1,'tg',$2) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [X.ws, JSON.stringify(g)]);
    return send(X, id, `✅ This group is now the <b>PTI Outsource</b> group. Accepted PTI videos are posted here, in the topic of each company (a topic is made when a company has none).`);
  }
  if (cmd === '/chatid') { if (!isOwner) return; return send(X, id, `This chat’s id: <code>${esc(id)}</code>`); }
  if (!priv && !isOwner) return;   // groups: the owner only
  if (cmd === '/help' || cmd === '/start') return send(X, id, HELP);
  if (!isCmd) {
    if (!priv) return;
    let att = null;
    if (hasFile) {
      att = await fetchTgFile(X, m, lu.id);
      if (att && att.err) return send(X, id, att.err === 'img' ? '⚠️ That picture is over 5 MB. Send it as a photo (not as a file) or a smaller screenshot.' : att.err === 'big' ? '⚠️ That file is over 20 MB — Telegram does not let bots download bigger files. Send a smaller one or a photo of it.' : att.err === 'type' ? `⚠️ I can read photos, PDF, and text / CSV files. <b>${esc(att.name)}</b> is a type I cannot open (Word / Excel?). Save it as PDF or send a photo / screenshot of it.` : '⚠️ I could not download that file from Telegram. Please send it again.');
    }
    return AIchat(X, lu, level, id, text, att);
  }
  const user = priv ? lu : null;
  if (!priv && !(await groupAllowed(X, id))) return send(X, id, 'This group is not configured. Add its id (<code>' + esc(id) + '</code>) on the site: Profile → Integrations / Companies.');
  if (cmd === '/new' && priv) { if (X.ai) await X.ai.reset(id); return send(X, id, '🆕 New conversation started.'); }
  if (cmd === '/stop' && priv) { await D.q('DELETE FROM tg_chats WHERE chat_id=$1', [id]); return send(X, id, 'Unlinked. You will not get messages from TOPGFLEET here.'); }
  if (cmd === '/digest' && priv) { const on = (args[0] || '').toLowerCase() !== 'off'; await D.q('UPDATE tg_chats SET digest=$2 WHERE chat_id=$1', [id, on]); return send(X, id, on ? 'Morning summary is ON.' : 'Morning summary is OFF.'); }
  const { DB, S } = await dataFor(X, user), tz = (S.tg && S.tg.tz) || 'America/Chicago', today = nowIn(tz).date;
  if (cmd === '/alerts') return send(X, id, alertsText(compute(DB, S, today), 'Alerts'));
  if (cmd === '/status') {
    const cnt = {}; (DB.trucks || []).forEach(t => { const s = (S.stat || []).find(x => x.id == t.status); const k = s ? s.n : 'Other'; (cnt[k] = cnt[k] || []).push(t.num); });
    const rows = (S.stat || []).map(s => s.n).concat(Object.keys(cnt).filter(k => !(S.stat || []).some(s => s.n === k))).filter(k => cnt[k]).map(k => `<b>${esc(k)}</b> (${cnt[k].length}): ${esc(cnt[k].slice(0, 40).join(', '))}${cnt[k].length > 40 ? '…' : ''}`);
    return send(X, id, `<b>Trucks: ${(DB.trucks || []).length}</b>\n\n` + (rows.join('\n\n') || 'No trucks yet.'));
  }
  return send(X, id, HELP);
}

async function handleUpdate(X, u) {
  if (arguments.length === 1) { u = X; X = MAIN; }   // backward-compatible: handleUpdate(update) still targets the main bot
  try {
    if (u && u.my_chat_member && X.pti) return await X.pti.onMember(u.my_chat_member);
    if (u && u.message) {
      if (X.pti && u.message.chat && u.message.chat.type !== 'private' && !String(u.message.text || '').startsWith('/') && await X.pti.onGroupMessage(u.message)) return;   // driver groups: PTI videos and the trigger word
      await onMessage(X, u.message);
    }
  } catch (e) { console.error('tg update', e.message); }
}
function verify(X, req) {
  if (arguments.length === 1) { req = X; X = MAIN; }   // backward-compatible: verify(req) checks the main bot
  const h = String(req.get('x-telegram-bot-api-secret-token') || ''), a = Buffer.from(h), b = Buffer.from(X.secret);
  return enabled(X) && a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ---------- outgoing ---------- */
// the main bot keeps the /tg/hook path; every other workspace uses /tg/hook/<ws>
const hookPath = X => '/tg/hook' + (X.ws === 'main' ? '' : '/' + X.ws);
async function setWebhook(X, base) {
  if (arguments.length === 1) { base = X; X = MAIN; }
  if (!enabled(X) || !base) return { ok: false, description: 'not configured' };
  return api(X, 'setWebhook', { url: base.replace(/\/$/, '') + hookPath(X), secret_token: X.secret, allowed_updates: ['message', 'my_chat_member'], drop_pending_updates: false });
}
async function me(X = MAIN) { if (X.bot) return X.bot; const r = await api(X, 'getMe'); if (r.ok) X.bot = { username: r.result.username, id: r.result.id }; return X.bot; }
async function info(X = MAIN) { const b = await me(X), w = enabled(X) ? await api(X, 'getWebhookInfo') : null; return { enabled: enabled(X), bot: b && b.username, webhook: w && w.ok ? { url: w.result.url, error: w.result.last_error_message && (Date.now() / 1000 - (w.result.last_error_date || 0)) < 30 * 60 ? `${w.result.last_error_message} (${Math.max(1, Math.round((Date.now() / 1000 - w.result.last_error_date) / 60))} min ago)` : null } : null };   /* an old error (e.g. from a redeploy) is not shown */ }

async function sendWorkersList(S, DB, only, X = MAIN) {
  const g = S.tg || {}, tz = g.tz || 'America/Chicago', c = compute(DB, S, nowIn(tz).date);
  if (!g.work) return { ok: false, description: 'no workers group set' };
  if (!c.issues.length && !only) return { ok: true, skipped: true };
  const html = c.issues.length ? `<b>❗ High priority — ${c.issues.length}</b>\n` + c.issues.map(x => '• ' + esc(x)).join('\n') : '✅ No open High Priority issues.';
  const body = { chat_id: g.work, text: html.slice(0, 4000), parse_mode: 'HTML' }; if (g.topic) body.message_thread_id = +g.topic || undefined;
  return api(X, 'sendMessage', body);
}
async function notifyNewIssues(issues, X = MAIN) {
  if (!enabled(X) || !issues.length) return;
  try {
    const { DB, S } = await D.loadAll(X.ws), g = S.tg || {}, today = nowIn(g.tz).date, top = S.prio && S.prio[0] ? S.prio[0].id : 'p1';
    const hot = issues.filter(i => i.status !== 'closed' && effPrio(i, S, today).id === top); if (!hot.length) return;
    const line = i => '• ' + esc(i.title || '–') + (i.desc ? ' — ' + esc(i.desc) : '');
    // an issue goes to the managers group of the company whose truck / trailer it names
    const coOf = i => { const T = String(i.title || ''), hit = L => (L || []).find(u => u.num && new RegExp('(^|[^A-Za-z0-9])' + String(u.num).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^A-Za-z0-9]|$)', 'i').test(T)); const u = hit(DB.trucks) || hit(DB.trailers); return u && (S.comps || []).find(c => c.id === u.company); };
    const byChat = new Map();
    for (const i of hot) { const c = coOf(i); if (c && c.mgr) byChat.set(String(c.mgr), [...(byChat.get(String(c.mgr)) || []), i]); }
    for (const [chat, L] of byChat) await send(X, chat, '❗ <b>New High priority issue</b>\n' + L.map(line).join('\n'));
    const txt = '❗ <b>New High priority issue</b>\n' + hot.map(line).join('\n');
    const admins = await D.q('SELECT c.chat_id FROM tg_chats c JOIN users u ON u.id=c.user_id WHERE u.ws=$1 AND u.role=\'admin\' AND NOT u.disabled AND c.digest', [X.ws]);
    for (const r of admins.rows) if (!byChat.has(String(r.chat_id))) await send(X, r.chat_id, txt);
  } catch (e) { console.error('tg notify', e.message); }
}


const REASON = { truck: 'Truck Issue', trailer: 'Trailer Issue', tires: 'Tires', tow: 'Towing', parts: 'Parts', fuel: 'Fuel', lumper: 'Lumper fee', other: 'Other' };
const METHOD = { efs: 'EFS Money Code', ccheck: 'Comcheck', cc: 'Credit Card', zelle: 'Zelle', chk: 'ACH / WIRE / Other' };
const PAYER = { co: 'Company pays', ow: 'Owner operator pays', vn: 'Vendor pays', dr: 'Driver pays', br: 'Broker pays', sp: 'Split charge' };
const money = n => '$' + (+n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function loadFiles(files) {
  const ids = (Array.isArray(files) ? files : []).map(x => x && x.id).filter(x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(x)).slice(0, 10); if (!ids.length) return [];
  const rows = (await D.q('SELECT id,name,mime,path FROM files WHERE id=ANY($1)', [ids])).rows, out = [];
  for (const id of ids) { const f = rows.find(r => r.id === id); if (!f) continue; try { out.push({ ...f, buf: require('fs').readFileSync(require('path').join(D.dataDir, f.path)) }); } catch (e) { console.error('tg file', e.message); } }
  return out;
}
// ONE message: every file goes as a document (no compression, original names), in a single album.
// Order: pictures first, then PDFs / other files; the invoice text is the caption of the LAST file, so it shows at the bottom of the album.
async function sendAlbum(X, chat, thread, files, html) {
  const post = async (method, fd) => { try { const r = await fetch(`https://api.telegram.org/bot${X.token}/${method}`, { method: 'POST', body: fd, signal: AbortSignal.timeout(90000) }); return await r.json(); } catch (e) { return { ok: false, description: e.message }; } };
  const base = fd => { fd.append('chat_id', String(chat)); if (thread) fd.append('message_thread_id', String(thread)); return fd; };
  const isPic = f => /^image\//i.test(f.mime || '');
  const list = [...files.filter(isPic), ...files.filter(f => !isPic(f))];
  const cap = html.length <= 1000 ? html : null;
  let last, firstId = null, capId = null; const all = [];
  const msgId = (r, lastOne) => { const m = r && r.ok && r.result; const f = Array.isArray(m) ? (lastOne ? m[m.length - 1] : m[0]) : m; return f && f.message_id || null; };
  const grab = r => { const m = r && r.ok && r.result; (Array.isArray(m) ? m : m ? [m] : []).forEach(f => f && f.message_id && all.push(f.message_id)); if (firstId) return; const f = Array.isArray(m) ? m[0] : m; if (f && f.message_id) firstId = f.message_id; };
  if (list.length === 1) {
    const f = list[0], fd = base(new FormData()); fd.append('document', new Blob([f.buf], { type: f.mime }), f.name);
    if (cap) { fd.append('caption', cap); fd.append('parse_mode', 'HTML'); }
    last = await post('sendDocument', fd); grab(last); capId = msgId(last, true);
  } else {
    for (let k = 0; k < list.length; k += 10) {
      const part = list.slice(k, k + 10), fd = base(new FormData()), lastChunk = k + 10 >= list.length;
      fd.append('media', JSON.stringify(part.map((f, n) => ({ type: 'document', media: 'attach://f' + n, ...(cap && lastChunk && n === part.length - 1 ? { caption: cap, parse_mode: 'HTML' } : {}) }))));
      part.forEach((f, n) => fd.append('f' + n, new Blob([f.buf], { type: f.mime }), f.name)); last = await post('sendMediaGroup', fd); grab(last); if (lastChunk) capId = msgId(last, true);
    }
  }
  if (!cap) last = await api(X, 'sendMessage', { chat_id: chat, text: html.slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true, ...(thread ? { message_thread_id: thread } : {}) }), capId = msgId(last, true), grab(last);
  return { mid: capId || firstId || (last && last.ok && last.result && last.result.message_id) || null, ok: !!(last && last.ok), mids: all, kind: cap ? 'cap' : 'text' };
}
const usD = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? `${d.slice(5, 7)}-${d.slice(8, 10)}-${d.slice(0, 4)}` : '';   // 2026-11-27 → 11.27.2026
function invText(v, DB, S, base) {
      const tr = (DB.trucks || []).find(x => x.id === v.truck), tl = (DB.trailers || []).find(x => x.id === v.trailer);
      const co = (S.comps || []).find(c => c.id === ((tr && tr.company) || (tl && tl.company) || v.co)), chat = String((co && co.inv) || '').trim(), own = true; if (!chat) return null;
      const dr = tr && (DB.drivers || []).filter(x => x.truck === tr.id).map(x => x.name).filter(Boolean).join(' & ');   // a team truck: both drivers
      const resp = (PAYER[v.who] || v.who || '') + (v.who === 'sp' && Array.isArray(v.split) ? ' (' + v.split.map(s => `${({ co: 'Company', ow: 'Owner operator', vn: 'Vendor', dr: 'Driver', br: 'Broker' })[s.p] || s.p} ${v.sby === 'pct' ? s.v + '%' : money(s.v)}`).join(', ') + ')' : '');
      const tu = (tr && tr.num) || v.truckT, lu = (tl && tl.num) || v.trailerT, pk = v.reason === 'parking';   // the fixed format keeps both lines; a PARKING message has only the unit(s) that are really parked (a trailer parking has no "Truck:" line)
      const L = [...(tu || !pk ? [['Truck', tu]] : []), ...(lu || !pk ? [['Trailer', lu]] : []), ['Driver name', v.drv || dr], ['Reason', [v.rtxt || REASON[v.reason] || v.reason, v.desc].filter(Boolean).join(' — ')], ...(v.reason === 'parking' && (v.pfrom || v.pto) ? [['Booked', `${usD(v.pfrom) || '–'} → ${usD(v.pto) || '–'}`]] : []), ...(v.reason === 'parking' && v.ploc ? [['Parking location', v.ploc]] : []), ...(v.reason === 'parking' && v.vendor && v.vendor !== 'Parking' ? [['Parking operator', v.vendor]] : []), ['Amount', money(v.amt)], ['Payment method', METHOD[v.method] || v.method], [v.reason === 'parking' ? 'Booking number' : 'Invoice number', v.num], ['Responsible', resp], ['Date', v.date]]
        .map(([k, val]) => `${k}: ${val ? esc(val) : ''}`.trimEnd());
      const root = String(process.env.PUBLIC_URL || base || '').replace(/\/$/, ''); if (root && v.id) L.push(`Link: <a href="${esc(root)}/invoices?id=${encodeURIComponent(v.id)}">Open invoice</a>`);
      return { chat, own, text: L.join('\n') };
}
const fsigOf = v => (Array.isArray(v.files) ? v.files : []).map(x => x && x.id).filter(Boolean).join(',');
const tsigOf = t => require('crypto').createHash('sha1').update(String(t)).digest('hex').slice(0, 16);
/* an invoice changed on the site: fix the message already in the Telegram group.
   Text only → the caption / text is edited in place. Files added, removed or replaced (or another company's group)
   → the old album is deleted and the invoice is posted again, so the group always shows what the site shows. */
async function updateInvoice(v, base, old, X = MAIN) {
  const m = v && v.tgm; if (!enabled(X) || !m || !m.chat || !m.mid) return null;
  try {
    const { DB, S } = await D.loadAll(X.ws), T = invText(v, DB, S, base); if (!T) return null;
    const fsig = fsigOf(v), tsig = tsigOf(T.text);
    const filesChanged = old ? fsigOf(old) !== fsig : m.fsig !== undefined && m.fsig !== fsig;
    if (T.chat !== m.chat || filesChanged) {
      for (const id of (m.mids && m.mids.length ? m.mids : [m.mid])) await api(X, 'deleteMessage', { chat_id: m.chat, message_id: id });
      const nv = { ...v }; delete nv.tgm; await D.q("UPDATE records SET data = data - 'tgm' - 'tg' WHERE coll='inv' AND id=$1 AND ws=$2", [v.id, X.ws]);
      const r = await notifyNewInvoices([nv], base, X); return r[0] ? { re: 1, ...r[0] } : null;
    }
    if (m.tsig === tsig) return null;   // nothing the group shows has changed
    const cap = T.text.length <= 1000;
    let r = null;
    if (m.kind !== 'text' && cap) r = await api(X, 'editMessageCaption', { chat_id: m.chat, message_id: m.mid, caption: T.text, parse_mode: 'HTML' });
    if (!r || (!r.ok && !/not modified/i.test(r.description || ''))) r = await api(X, 'editMessageText', { chat_id: m.chat, message_id: m.mid, text: T.text.slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true });
    if (r && (r.ok || /not modified/i.test(r.description || ''))) { await D.q("UPDATE records SET data = jsonb_set(data, '{tgm,tsig}', to_jsonb($2::text)) WHERE coll='inv' AND id=$1 AND ws=$3", [v.id, tsig, X.ws]); return { ed: 1 }; }
    console.error('tg edit invoice', r && r.description); return null;
  } catch (e) { console.error('tg edit invoice', e.message); return null; }
}
async function notifyNewInvoices(invs, base, X = MAIN) {
  const out = [];
  if (!enabled(X) || !invs.length) return out;
  try {
    const { DB, S } = await D.loadAll(X.ws), g = S.tg || {};
    for (const v of invs) {
      const T = invText(v, DB, S, base); if (!T) continue; const { chat, own } = T;
      const text = T.text, thread = !own && g.topic && +g.topic || undefined, files = await loadFiles(v.files);
      let res;
      if (files.length) res = await sendAlbum(X, chat, thread, files, text);
      else { const body = { chat_id: chat, text: text.slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true }; if (thread) body.message_thread_id = thread; const r = await api(X, 'sendMessage', body); res = { ok: !!(r && r.ok), mid: r && r.result && r.result.message_id, mids: r && r.result ? [r.result.message_id] : [], kind: 'text' }; }
      if (res && res.ok) {
        const tzN = g.tz || 'America/Chicago', rec = { chat, mid: res.mid || null, mids: (res.mids || []).slice(0, 40), kind: res.kind, fsig: fsigOf(v), tsig: tsigOf(text), time: (() => { try { return new Date().toLocaleTimeString('en-US', { timeZone: tzN, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }); } catch (e) { return new Date().toISOString().slice(11, 16) + ' UTC'; } })(), at: (() => { try { return new Date().toLocaleDateString('en-CA', { timeZone: g.tz || 'America/Chicago' }); } catch (e) { return new Date().toISOString().slice(0, 10); } })(), link: /^-100\d+$/.test(chat) && res.mid ? `https://t.me/c/${chat.slice(4)}/${res.mid}` : null };
        out.push({ id: v.id, ...rec });
        try { await D.q("UPDATE records SET data = data || $2::jsonb, updated_at = now() WHERE coll='inv' AND id=$1 AND ws=$3", [v.id, JSON.stringify({ tg: rec.at, tgm: rec }), X.ws]); } catch (e) { console.error('tg save', e.message); }
      }
    }
  } catch (e) { console.error('tg invoice', e.message); }
  return out;
}

/* ---------- parking: units booked at a place until a date (list goes to the workers group) ---------- */
const usDate = d => { const a = String(d || '').split('-'); return a.length === 3 ? `${a[1]}/${a[2]}/${a[0]}` : '–'; };
const PARK_DUE_DAYS = 2;
/* scope: 'all' | company id | 't:' + team id; allowed: Set of company ids the sender may see (or null) */
function parkRows(DB, S, scope, allowed, today) {
  let cos = null, label = 'All companies';
  if (scope && scope !== 'all') {
    if (String(scope).startsWith('t:')) { const tm = (S.teams || []).find(x => x.id === String(scope).slice(2)); cos = new Set(tm ? tm.cos || [] : []); label = tm ? tm.n : 'Team'; }
    else { cos = new Set([scope]); const c = (S.comps || []).find(x => x.id === scope); label = c ? c.n : 'Company'; }
  }
  const units = new Map(); (DB.trucks || []).forEach(x => units.set('truck:' + x.id, x)); (DB.trailers || []).forEach(x => units.set('trailer:' + x.id, x));
  const rows = [];
  for (const p of (DB.park || [])) {
    if (p.status === 'closed') continue;
    const u = units.get((p.kind === 'trailer' ? 'trailer:' : 'truck:') + p.uid); if (!u) continue;
    if (cos && !cos.has(u.company)) continue; if (allowed && !allowed.has(u.company)) continue;
    // one booking = one block: the truck and the trailer dropped together
    const key = ((p.grp || p.inv) ? 'b:' + (p.grp || p.inv) : 'l:' + [p.loc, p.from, p.to, p.driver].map(x => String(x || '').trim().toLowerCase()).join('|')), kd = p.kind === 'trailer' ? 'Trailer' : 'Truck';
    let r = rows.find(r => r.key === key && !r.units.some(x => x.kind === kd));
    if (!r) { r = { key, units: [], loc: p.loc || '', op: p.op || '', driver: p.driver || '', from: p.from || '', to: p.to || '', note: p.note || '', bnum: p.bnum || '', days: dayDiff(p.to, today) }; rows.push(r); }
    r.units.push({ kind: kd, num: u.num }); if (!r.bnum && p.bnum) r.bnum = p.bnum;
  }
  // an extension (same place, a unit in common, dates touch or overlap) is one block: first day -> last day
  const lk = v => String(v || '').toLowerCase().replace(/,?\s*united states( of america)?$/, '').replace(/[^a-z0-9]+/g, '').slice(0, 28), dn = v => v ? Date.parse(v + 'T12:00:00Z') / 864e5 : null, uq = a => [...new Set(a.map(x => String(x || '').trim()).filter(Boolean))];
  rows.sort((a, b) => String(a.from || a.to).localeCompare(String(b.from || b.to)));
  const merged = [];
  for (const r of rows) {
    const k = lk(r.loc), f = dn(r.from || r.to), t = dn(r.to || r.from), ids = new Set(r.units.map(x => x.kind + ':' + x.num));
    const o = k && merged.find(o => lk(o.loc) === k && o.units.some(x => ids.has(x.kind + ':' + x.num)) && f != null && dn(o.to) != null && f <= dn(o.to) + 1 && (t == null || t >= dn(o.from || o.to) - 1));
    if (!o) { merged.push(Object.assign(r, { ext: 0 })); continue; }
    r.units.forEach(x => { if (!o.units.some(y => y.kind === x.kind && y.num === x.num)) o.units.push(x); });
    if (r.from && (!o.from || r.from < o.from)) o.from = r.from;
    if (r.to && (!o.to || r.to > o.to)) { o.to = r.to; o.days = r.days; }
    o.driver = uq([o.driver, r.driver]).join(' / '); o.note = uq([o.note, r.note]).join(' · '); o.bnum = uq([o.bnum, r.bnum]).join(', '); o.ext++;
  }
  rows.length = 0; rows.push(...merged);
  rows.forEach(r => { r.units.sort((a, b) => (a.kind === 'Trailer') - (b.kind === 'Trailer')); r.kind = r.units[0].kind; r.num = r.units[0].num; });
  rows.sort((a, b) => (a.days ?? 9e6) - (b.days ?? 9e6));
  return { rows, label };
}
const dueWord = d => d == null ? '' : d < 0 ? `overdue by ${-d} day${d === -1 ? '' : 's'}` : d === 0 ? 'ends today' : d === 1 ? 'ends tomorrow' : `in ${d} days`;
async function sendParkList(kind, scope, allowed, X = MAIN) {
  const { DB, S } = await D.loadAll(X.ws), g = S.tg || {}, today = nowIn(g.tz || 'America/Chicago').date;
  if (!g.work) return { ok: false, description: 'no workers group set' };
  const { rows, label } = parkRows(DB, S, scope, allowed, today), full = kind === 'full';
  const list = full ? rows : rows.filter(r => r.days != null && r.days <= PARK_DUE_DAYS);
  const place = x => String(x || '').replace(/,?\s*(United States( of America)?|USA)\s*$/i, '').trim();
  const block = r => [...r.units.map(x => `<b>${esc(x.kind)} unit:</b> ${esc(x.num)}`), r.bnum ? `<b>Booking number:</b> ${esc(r.bnum)}` : '',
    `<b>Booking days:</b> ${usDate(r.from)} (drop off) → ${usDate(r.to)} (pick up)${r.days != null ? ' · ' + dueWord(r.days) : ''}${r.ext ? ` · extended ×${r.ext}` : ''}${r.days != null && r.days <= PARK_DUE_DAYS ? ' ⚠️' : ''}`,
    r.driver ? `<b>Driver:</b> ${esc(r.driver)}` : '', r.note ? `<b>Description:</b> ${esc(r.note)}` : '', `<b>Location:</b> ${r.op ? esc(r.op) + ' · ' : ''}${esc(place(r.loc) || '–')}`].filter(Boolean).join('\n');
  const head = `<b>🅿️ Parking — ${full ? 'full list' : 'due soon'}${list.length ? ' (' + list.length + ')' : ''}</b> · ${esc(label)}`;
  if (!list.length) { const body = { chat_id: g.work, text: head + '\n✅ ' + (full ? 'No units are booked in parking.' : `Nothing ends in the next ${PARK_DUE_DAYS} days.`), parse_mode: 'HTML', disable_web_page_preview: true }; if (g.topic) body.message_thread_id = +g.topic || undefined; return api(X, 'sendMessage', body); }
  const msgs = []; let cur = head; for (const r of list) { const b = block(r); if ((cur + '\n\n' + b).length > 3800) { msgs.push(cur); cur = head + ' (cont.)'; } cur += '\n\n' + b; } msgs.push(cur);
  let res = { ok: true };
  for (const text of msgs) { const body = { chat_id: g.work, text, parse_mode: 'HTML', disable_web_page_preview: true }; if (g.topic) body.message_thread_id = +g.topic || undefined; res = await api(X, 'sendMessage', body); if (!res.ok) break; }
  return res;
}
/* the morning summary also lists: parking that ends today / tomorrow, trucks with no PTI yet this week, trucks Samsara has not heard from for 3+ days */
function morningExtra(c, DB, S, today, ptiSt, pti, allowed) {
  c.park = []; c.pti = []; c.off = [];
  try { parkRows(DB, S, 'all', allowed || null, today).rows.filter(r => r.days != null && r.days <= 1).forEach(r => c.park.push(`${r.units.map(u => u.kind + ' ' + u.num).join(' + ')} — ${dueWord(r.days)}${r.loc ? ' · ' + String(r.loc).replace(/,?\s*(United States( of America)?|USA)\s*$/i, '') : ''}`)); } catch { }
  if (ptiSt && pti) { const wk = pti.weekOf(today), W = (ptiSt.weeks || {})[wk] || {}, off = new Set(S.ptiOff || []);
    (DB.trucks || []).filter(t => t.tg && !t.archived && !off.has(t.status) && !(W[t.id] || {}).done).forEach(t => c.pti.push(String(t.num))); }
  const now = Date.parse(today + 'T12:00:00Z');
  (DB.trucks || []).filter(t => t.tsid && !t.archived && (t.seenAt || t.miAt)).forEach(t => { const at = Date.parse(t.seenAt || t.miAt); if (isFinite(at) && now - at > 3 * 864e5) c.off.push(`${t.num} — last ${Math.round((now - at) / 864e5)} days ago`); });
  return c;
}
/* ---------- scheduler (every minute, each configured bot) ---------- */
async function getState(X) { const r = await D.q("SELECT value FROM kv WHERE ws=$1 AND key='tg_state'", [X.ws]); return r.rows[0] ? r.rows[0].value : {}; }
async function putState(X, v) { await D.q("INSERT INTO kv(ws,key,value) VALUES($1,'tg_state',$2) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [X.ws, JSON.stringify(v)]); }
/* ---------- the owner's copy of the data: built once, sent to every private chat the owner(s) linked ---------- */
async function backupTo(X, chats, caption, day) {   // caption: a text or a function of the date; day: the company-time-zone date (default: now)
  const BK = require('./backup'), { DB, S } = await D.loadAll(X.ws), users = new Map((await D.q('SELECT id,name FROM users WHERE ws=$1', [X.ws])).rows.map(u => [u.id, u.name])), today = day || nowIn((S.tg || {}).tz).date;
  const buf = BK.build(DB, S, { today, users }); let sent = 0, failed = 0;
  const cap = typeof caption === 'function' ? caption(today) : caption;
  for (const c of chats) { const r = await sendBuf(X, c, buf, BK.fileName(today), cap); if (r && r.ok) sent++; else failed++; }
  return { sent, failed, bytes: buf.length, today };
}
const BK_CAP = d => `<b>Copy of your fleet data</b> — ${d}\nOne spreadsheet file (.csv) per section, plus data.json with every record. Photos and attached files are not inside; they stay on the site.`;
// "Send me a copy now" from Settings → Data & backup: to the private chat(s) this owner linked
async function backupNow(ws, userId) {
  const X = await botFor(ws); if (!enabled(X) || !D) return { ok: false, error: 'bot_off' };
  const rows = (await D.q('SELECT chat_id FROM tg_chats WHERE user_id=$1', [userId])).rows; if (!rows.length) return { ok: false, error: 'not_linked' };
  const r = await backupTo(X, rows.map(x => x.chat_id), BK_CAP);
  return { ok: r.sent > 0, error: r.sent > 0 ? null : 'failed', sent: r.sent, failed: r.failed, bytes: r.bytes };
}
// Monday at the morning-summary hour, once a day: true when the weekly copy is due
const backupDue = (n, st) => !!n && n.h === DIGEST_HOUR && new Date(n.date + 'T12:00:00Z').getUTCDay() === 1 && (st || {}).backup !== n.date;
async function weeklyBackup(X, today) {
  const r0 = await D.q("SELECT value FROM kv WHERE ws=$1 AND key='backup'", [X.ws]), cfg = r0.rows[0] && r0.rows[0].value;
  if (!cfg || !cfg.weekly) return { skipped: 'off' };
  const rows = (await D.q('SELECT c.chat_id FROM tg_chats c JOIN users u ON u.id=c.user_id WHERE u.ws=$1 AND u.is_owner AND NOT u.disabled', [X.ws])).rows;
  if (!rows.length) return { skipped: 'no chat' };
  const r = await backupTo(X, rows.map(x => x.chat_id), BK_CAP, today);
  await D.q("INSERT INTO kv(ws,key,value) VALUES($1,'backup',$2) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [X.ws, JSON.stringify({ ...cfg, last: Date.now(), lastOk: r.sent > 0 })]);
  return r;
}
async function tickBot(X) {
  if (!enabled(X) || !D) return;
  try {
    const { DB, S } = await D.loadAll(X.ws), g = S.tg || {}, n = nowIn(g.tz), st = await getState(X); let dirty = false;
    for (const t of (g.times || [])) { const key = 'w:' + t; if (n.hm === t && st[key] !== n.date) { st[key] = n.date; dirty = true; await sendWorkersList(S, DB, false, X); } }
    {   // scheduled parking lists (kv parkSched: [{id, kind, scope, date, time, daily, last}])
      const r0 = await D.q("SELECT value FROM kv WHERE ws=$1 AND key='parkSched'", [X.ws]), ps = r0.rows[0] && Array.isArray(r0.rows[0].value) ? r0.rows[0].value : [], keep = []; let pd = false;
      for (const e of ps) {
        const due = e.daily ? (n.hm >= e.time && e.last !== n.date) : (n.date > e.date || (n.date === e.date && n.hm >= e.time));
        if (!due) { keep.push(e); continue; }
        pd = true; try { await sendParkList(e.kind, e.scope, null, X); } catch (er) { console.error('tg park', er.message); }
        if (e.daily) { e.last = n.date; keep.push(e); }
      }
      if (pd) await D.q("INSERT INTO kv(ws,key,value) VALUES($1,'parkSched',$2) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [X.ws, JSON.stringify(keep)]);
    }
    if (X.pti) { try { await X.pti.tick(n, S, DB); } catch (er) { console.error('pti tick', er.message); } }
    if (n.h === DIGEST_HOUR && st.digest !== n.date) {
      st.digest = n.date; dirty = true;
      const rows = (await D.q('SELECT c.chat_id,u.* FROM tg_chats c JOIN users u ON u.id=c.user_id WHERE u.ws=$1 AND c.digest AND NOT u.disabled AND u.role<>\'driver\'', [X.ws])).rows;
      let ptiSt = null; if (X.pti && (S.tg || {}).ptiOn) { try { ptiSt = await X.pti._state(); } catch { } }
      for (const r of rows) { const A = D.allowedOf(r), d = A ? D.scopeState(DB, A) : DB, c = compute(d, S, n.date); morningExtra(c, d, S, n.date, ptiSt, X.pti, A); if (c.over.length || c.soon.length || c.cant.length || c.issues.length || c.park.length || c.pti.length || c.off.length) await send(X, r.chat_id, alertsText(c, 'Good morning — daily summary')); }
    }
    if (backupDue(n, st)) { st.backup = n.date; dirty = true; try { await weeklyBackup(X, n.date); } catch (er) { console.error('tg backup', er.message); } }
    if (dirty) await putState(X, st);
  } catch (e) { console.error('tg tick', X.ws, e.message); }
}
async function tick(X) { if (X) return tickBot(X); for (const b of await allBots()) await tickBot(b); }
// give a bot context its own AI assistant and PTI pipeline, all scoped to its workspace
function wire(X) {
  const bound = { send: (c, h, e) => send(X, c, h, e), sendWorkersList: (S, DB, only) => sendWorkersList(S, DB, only, X), notifyNewIssues: iss => notifyNewIssues(iss, X), notifyNewInvoices: (inv, base) => notifyNewInvoices(inv, base, X), compute, nowIn };
  X.ai = require('./ai').make(D, X.ws, bound);
  X.pti = require('./pti').make({ D, ws: X.ws, api: (m, b) => api(X, m, b), apiForm: (m, f, fl) => apiForm(X, m, f, fl), send: (c, h, e) => send(X, c, h, e), linkedUser: c => linkedUser(X, c), nowIn, esc, dataDir: D.dataDir,
    fetchFile: async fid => {   // a photo / file sent in a group: its bytes (up to 20 MB, what Telegram lets a bot download)
      const g = await api(X, 'getFile', { file_id: fid }); if (!g || !g.ok || !g.result || !g.result.file_path || (g.result.file_size || 0) > 20 * 1024 * 1024) return null;
      const r = await fetch(`https://api.telegram.org/file/bot${X.token}/${g.result.file_path}`, { signal: AbortSignal.timeout(60000) }); if (!r.ok) return null;
      return { buf: Buffer.from(await r.arrayBuffer()) };
    }, get botId() { return X.bot && X.bot.id; }, get botName() { return (X.bot && X.bot.username) || ''; } });
  return X;
}
async function loadBotCfg(X) {
  try { const r = await D.q("SELECT value FROM kv WHERE ws=$1 AND key='tgbot'", [X.ws]); const v = r.rows[0] && r.rows[0].value;
    if (v && v.token) { try { X.token = require('./crypto').unseal(v.token); } catch { X.token = ''; } X.secret = v.secret || ''; } else { X.token = ''; X.secret = ''; } X.bot = null;
  } catch { }
}
// the bot for a workspace: main uses the env token; every other workspace stores its own (sealed) in kv 'tgbot'
async function botFor(ws) {
  if (!ws || ws === 'main') return MAIN;
  if (BOTS.has(ws)) return BOTS.get(ws);
  const X = { ws, token: '', secret: '', bot: null, ai: null, pti: null };
  BOTS.set(ws, X); await loadBotCfg(X); wire(X); return X;
}
async function reloadBot(ws, baseUrl) {   // after a workspace changes its token: re-read and re-register the webhook
  const X = await botFor(ws); await loadBotCfg(X); if (!X.ai) wire(X);
  if (baseUrl && enabled(X)) { await setWebhook(X, baseUrl).catch(() => {}); await me(X).catch(() => {}); }
  return X;
}
async function allBots() {
  const out = [MAIN];
  try { const r = await D.q("SELECT ws FROM kv WHERE key='tgbot' AND ws<>'main'"); for (const row of r.rows) out.push(await botFor(row.ws)); } catch { }
  return out;
}
function init(deps, baseUrl) {
  D = deps; D.TG = module.exports; wire(MAIN); D.ai = MAIN.ai; D.pti = MAIN.pti;   // D.ai/D.pti kept pointing at the main bot for any legacy reference
  if (enabled(MAIN)) { me(MAIN).then(b => console.log('Telegram bot:', b ? '@' + b.username : 'token rejected')); if (baseUrl) setWebhook(MAIN, baseUrl).then(r => console.log('Telegram webhook:', r.ok ? 'set' : r.description)); }
  else console.log('Telegram bot: off for main (set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET)');
  if (baseUrl) setTimeout(async () => { try { for (const b of await allBots()) if (b !== MAIN && enabled(b)) { await setWebhook(b, baseUrl); await me(b); } } catch (e) { console.error('tg copy init', e.message); } }, 5e3).unref();
  setInterval(() => tick(), 60e3).unref();
}
async function linkCode(userId) {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = crypto.randomBytes(8); let code = ''; for (const x of b) code += A[x % A.length];
  await D.q('DELETE FROM tg_codes WHERE user_id=$1 OR expires<now()', [userId]);
  await D.q("INSERT INTO tg_codes(code,user_id,expires) VALUES($1,$2,now()+interval '10 minutes')", [code, userId]);
  return code;
}
// one-time codes that tie a Telegram group to a truck (kept in kv per workspace, never sent to the site)
const TCODES = 'tg_tcodes';
async function tcodes(X) { const r = await D.q('SELECT value FROM kv WHERE ws=$1 AND key=$2', [X.ws, TCODES]); const now = Date.now(), m = {}; for (const [k, v] of Object.entries((r.rows[0] && r.rows[0].value) || {})) if (v && v.exp > now) m[k] = v; return m; }
const putTcodes = (X, m) => D.q('INSERT INTO kv(ws,key,value) VALUES($1,$2,$3) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [X.ws, TCODES, JSON.stringify(m)]);
async function truckCode(truckId, userId, X = MAIN) {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = crypto.randomBytes(10); let code = 'T'; for (const x of b) code += A[x % A.length];
  const m = await tcodes(X); for (const k of Object.keys(m)) if (m[k].t === truckId) delete m[k];
  m[code] = { t: truckId, u: userId, exp: Date.now() + 30 * 60e3 }; await putTcodes(X, m); return code;
}
async function takeTruckCode(X, code) { const m = await tcodes(X), v = m[code]; if (!v) return null; delete m[code]; await putTcodes(X, m); return v; }
module.exports = {
  ai: () => MAIN.ai, aiFor: async ws => (await botFor(ws)).ai, botFor, reloadBot, allBots, MAIN,
  enabled, truckCode, init, verify, handleUpdate, setWebhook, info, me,
  send: (chat, html, extra) => send(MAIN, chat, html, extra), api: (m, b) => api(MAIN, m, b), sendTo: send, apiTo: api,
  sendWorkersList, sendParkList, tick, notifyNewIssues, notifyNewInvoices, updateInvoice, linkCode, compute, alertsText, nowIn,
  backupNow, weeklyBackup, backupDue
};
