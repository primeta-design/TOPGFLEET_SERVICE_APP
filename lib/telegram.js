'use strict';
// Telegram bot: webhook, account linking, /status /alerts, daily digest, High Priority list for the workers group.
const crypto = require('crypto');
const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const SECRET = process.env.TELEGRAM_WEBHOOK_SECRET || '';
const enabled = () => !!(TOKEN && SECRET);
const DIGEST_HOUR = Math.min(23, Math.max(0, +process.env.DIGEST_HOUR || 8));
const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
let BOT = null;   // { username, id } from getMe

// upload a file (multipart) — used for the PTI stickers the first time; after that Telegram's file id is reused
async function apiForm(method, fields, file) {
  if (!TOKEN) return { ok: false, description: 'no token' };
  try {
    const fd = new FormData(); for (const [k, v] of Object.entries(fields || {})) if (v !== undefined && v !== null) fd.append(k, String(v));
    for (const f of (Array.isArray(file) ? file : file ? [file] : [])) fd.append(f.field, new Blob([require('fs').readFileSync(f.path)], { type: f.mime || 'application/octet-stream' }), f.name || 'file');   // one file, or several (an album: attach://field)
    const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: 'POST', body: fd, signal: AbortSignal.timeout(180000) });
    return await r.json();
  } catch (e) { return { ok: false, description: 'upload: ' + e.message }; }
}
async function api(method, body) {
  if (!TOKEN) return { ok: false, description: 'no token' };
  try {
    const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(15000) });
    return await r.json();
  } catch (e) { return { ok: false, description: 'network: ' + e.message }; }
}
const send = (chat, html, extra) => api('sendMessage', { chat_id: chat, text: String(html).slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true, ...(extra || {}) });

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
function planState(p, tr, today) {
  const nm = p.lastMi !== '' && p.lastMi != null && +p.everyMi ? +p.lastMi + +p.everyMi : null, nd = p.lastDate && +p.everyDays ? addDays(p.lastDate, +p.everyDays) : null;
  const miles = tr && tr.miles !== '' && tr.miles != null ? +tr.miles : null, rm = nm != null && miles != null ? nm - miles : null, rd = nd ? dayDiff(nd, today) : null;
  let st = 'ok'; if ((rm != null && rm < 0) || (rd != null && rd < 0)) st = 'over'; else if ((rm != null && rm <= 5000) || (rd != null && rd <= 30)) st = 'soon';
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
  (DB.trucks || []).forEach(tr => { const s = stat(tr.status); if (s && s.w === false) out.cant.push(`${tr.num}: ${s.n}`); });
  (DB.plans || []).forEach(p => {
    const tr = byId(DB.trucks, p.truck); if (!tr) return; const s = planState(p, tr, today); if (s.st === 'ok') return;
    const bits = []; if (s.rm != null) bits.push(s.rm < 0 ? `over by ${nf(-s.rm)} mi` : `in ${nf(s.rm)} mi`); if (s.rd != null) bits.push(s.rd < 0 ? `${-s.rd} d overdue` : `in ${s.rd} d`);
    (s.st === 'over' ? out.over : out.soon).push(`${tr.num}: ${p.name} (${bits.join(', ')})`);
  });
  const hid = S.hideF || { tr: ['plate', 'cab', 'owner'] }, cabOff = Array.isArray(hid.tr) && hid.tr.includes('cab');   // cab card switched off in Profile → Fields
  (DB.trucks || []).forEach(tr => { if (!tr.cab || cabOff) return; const d = dayDiff(tr.cab, today); if (d < 0) out.over.push(`${tr.num}: cab card expired`); else if (d <= 15) out.soon.push(`${tr.num}: cab card in ${d} d`); });
  (DB.docs || []).forEach(x => {
    if (!x.exp) return; const d = dayDiff(x.exp, today); if (d > 30) return;
    const u = x.kind === 'truck' ? (byId(DB.trucks, x.uid) || {}).num : (byId(DB.trailers, x.uid) || {}).num, name = `${u || '?'}: ${x.title || x.type || 'document'}`;
    (d < 0 ? out.over : out.soon).push(d < 0 ? `${name} (expired ${-d} d ago)` : `${name} (in ${d} d)`);
  });
  const top = (S.prio && S.prio[0]) ? S.prio[0].id : 'p1';
  (DB.issues || []).filter(i => i.status !== 'closed' && effPrio(i, S, today).id === top).forEach(i => out.issues.push(`${i.title || '–'}${i.desc ? ' — ' + i.desc : ''}`));
  return out;
}
const list = (title, L, max = 25) => L.length ? `<b>${title} (${L.length})</b>\n` + L.slice(0, max).map(x => '• ' + esc(x)).join('\n') + (L.length > max ? `\n… +${L.length - max} more` : '') : '';
const alertsText = (c, head) => {
  const parts = [list('🔴 Overdue / expired', c.over), list('🟡 Coming up', c.soon), list('⛔ Can’t work', c.cant), list('❗ High priority issues', c.issues)].filter(Boolean);
  return parts.length ? (head ? `<b>${esc(head)}</b>\n\n` : '') + parts.join('\n\n') : (head ? `<b>${esc(head)}</b>\n\n` : '') + '✅ Nothing needs attention.';
};

/* ---------- wiring ---------- */
let D = null;   // { q, loadAll, scopeState, allowedOf, audit, userById }
async function dataFor(user) { const { DB, S } = await D.loadAll(); const A = user ? D.allowedOf(user) : null; return { DB: A ? D.scopeState(DB, A) : DB, S }; }

const HELP = '<b>TOPGFLEET assistant</b>\nWrite to me in plain words (any language) — I can look things up and change data on the site for you.\n\n/status — trucks by status\n/alerts — what needs attention\n/digest on|off — daily morning summary\n/new — start a fresh conversation\n/chatid — show this chat’s id\n/stop — unlink this chat';
async function linkedUser(chatId) {
  const r = await D.q('SELECT u.* FROM tg_chats c JOIN users u ON u.id=c.user_id WHERE c.chat_id=$1 AND NOT u.disabled AND u.role<>\'driver\'', [String(chatId)]);
  return r.rows[0] || null;
}
async function groupAllowed(chatId) { const { S } = await D.loadAll(); const g = S.tg || {}; return [g.work, ...((S.comps || []).flatMap(c => [c.inv, c.mgr]))].filter(Boolean).map(String).includes(String(chatId)); }

// the sender's private chat id equals their Telegram user id; they count as the owner only if that chat is linked to the owner account
async function ownerChat(senderId) { const u = await linkedUser(senderId); return u && u.is_owner ? u : null; }
const BUSY = new Set();
async function AIchat(user, level, chatId, text, att) {
  if (!D.ai) return;
  if (BUSY.has(chatId)) return send(chatId, '⏳ One moment, I am still working on your previous message.');
  BUSY.add(chatId);
  const typing = setInterval(() => api('sendChatAction', { chat_id: chatId, action: 'typing' }), 4500); api('sendChatAction', { chat_id: chatId, action: 'typing' });
  try { const r = await D.ai.chat(user, level, chatId, text, att); await sendLong(chatId, r); }
  catch (e) { console.error('tg ai', e.message); await send(chatId, '⚠️ Something went wrong while I worked on that. Please try again.'); }
  finally { clearInterval(typing); BUSY.delete(chatId); }
}
async function sendLong(chat, html) { const t = String(html || '…'); for (let i = 0; i < t.length; i += 3800) { const part = t.slice(i, i + 3800), r = await send(chat, part); if (!r.ok && /parse|entit/i.test(r.description || '')) await send(chat, part.replace(/<[^>]+>/g, ''), { parse_mode: undefined }); } }

/* a photo / file sent to the bot: downloaded from Telegram (bots may fetch up to 20 MB), kept on the site's file store
   so the assistant can attach it to an invoice or a document, and handed to the AI to read */
const FILE_OK = { 'application/pdf': 1, 'image/jpeg': 1, 'image/png': 1, 'image/webp': 1, 'image/gif': 1, 'text/plain': 1, 'text/csv': 1, 'application/json': 1 };
const mimeOf = (name, given) => { const n = String(name || '').toLowerCase(); if (/\.pdf$/.test(n)) return 'application/pdf'; if (/\.jpe?g$/.test(n)) return 'image/jpeg'; if (/\.png$/.test(n)) return 'image/png'; if (/\.webp$/.test(n)) return 'image/webp'; if (/\.gif$/.test(n)) return 'image/gif'; if (/\.(txt|log|md)$/.test(n)) return 'text/plain'; if (/\.csv$/.test(n)) return 'text/csv'; if (/\.json$/.test(n)) return 'application/json'; return String(given || '').toLowerCase(); };
async function fetchTgFile(m, userId) {
  const ph = Array.isArray(m.photo) && m.photo.length ? m.photo[m.photo.length - 1] : null, doc = m.document || null, f = ph || doc; if (!f) return null;
  const name = doc ? String(doc.file_name || 'file') : 'photo.jpg', mime = ph ? 'image/jpeg' : mimeOf(name, doc.mime_type);
  if ((f.file_size || 0) > 20 * 1024 * 1024) return { name, mime, err: 'big' };
  if (!FILE_OK[mime]) return { name, mime, err: 'type' };
  const g = await api('getFile', { file_id: f.file_id }); if (!g.ok || !g.result || !g.result.file_path) return { name, mime, err: 'dl' };
  try {
    const r = await fetch(`https://api.telegram.org/file/bot${TOKEN}/${g.result.file_path}`, { signal: AbortSignal.timeout(60000) }); if (!r.ok) return { name, mime, err: 'dl' };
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
async function onMessage(m) {
  const chat = m.chat, hasFile = !!((Array.isArray(m.photo) && m.photo.length) || m.document), text = (m.text || m.caption || '').trim();
  if (!text && !hasFile) {   // a kind of message the bot cannot use (voice, sticker, video, a format Telegram does not pass to bots…): say so instead of staying silent
    const kinds = Object.keys(m).filter(k => !['message_id', 'from', 'chat', 'date', 'entities', 'caption_entities', 'forward_origin', 'forward_from', 'forward_date', 'reply_to_message', 'via_bot', 'has_protected_content', 'is_topic_message', 'message_thread_id', 'link_preview_options'].includes(k));
    console.log('tg: message with nothing to read:', kinds.join(',') || '(empty)');
    if (chat && chat.type === 'private') { const lu = await linkedUser(String((m.from && m.from.id) || chat.id)); if (lu && (await D.ai.accessOf(lu))) await send(String(chat.id), `⚠️ I could not read that message${kinds.length ? ` (Telegram sent it to me as: <code>${esc(kinds.join(', '))}</code>)` : ''}. Send it as plain text, a photo / screenshot, a PDF or a CSV file.`); }
    return;
  }
  const priv = chat.type === 'private', id = String(chat.id), sender = String((m.from && m.from.id) || (priv ? chat.id : ''));
  const isCmd = text.startsWith('/'), [cmdRaw, ...args] = text.split(/\s+/), cmd = isCmd ? cmdRaw.split('@')[0].toLowerCase() : '';
  // The one-time link code is the only thing anyone but the owner can use (it proves they are signed in on the site).
  if (cmd === '/start' && priv && args[0]) {
    const code = (args[0] || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const r = await D.q('DELETE FROM tg_codes WHERE code=$1 AND expires>now() RETURNING user_id', [code]);
    if (!r.rows[0]) { const o = await linkedUser(sender); return o && (await D.ai.accessOf(o)) ? send(id, '⚠️ That code is wrong or expired. Generate a new one on the site.') : undefined; }
    const u = (await D.q('SELECT * FROM users WHERE id=$1 AND NOT disabled', [r.rows[0].user_id])).rows[0]; if (!u) return;
    await D.q('INSERT INTO tg_chats(chat_id,user_id) VALUES($1,$2) ON CONFLICT (chat_id) DO UPDATE SET user_id=EXCLUDED.user_id, linked_at=now()', [id, u.id]);
    D.audit(u.id, 'telegram.link', id, {}, null);
    return send(id, u.is_owner ? `✅ Linked to <b>${esc(u.name)}</b>. I am your assistant: write to me in plain words and I will do it on the site (read, add, change). You also get the morning summary and urgent alerts here.\n\nTry: <i>how many trucks are at the shop?</i>` : `✅ Linked to <b>${esc(u.name)}</b>. You will get the morning summary and urgent alerts here.`);
  }
  // A truck's group: someone signed in on the site made a one-time link (/api/tg/truck-link) and added the bot with it.
  if (cmd === '/start' && !priv && /^T[A-Z0-9]{10}$/i.test(args[0] || '')) {
    const v = await takeTruckCode(args[0].toUpperCase()); if (!v) return;   // wrong / expired / used: silence, like every other stranger
    const r = await D.q("UPDATE records SET data = data || $2::jsonb, updated_at = now(), updated_by = $3 WHERE coll='trucks' AND id=$1 RETURNING data->>'num' AS num", [v.t, JSON.stringify({ tg: id }), v.u]);
    if (!r.rows[0]) return; D.audit(v.u, 'telegram.truck', v.t, { chat: id }, null);
    return;   // linked quietly: the PTI page shows it
  }
  // Everything else: the owner, and the people the owner allowed (AI page). Anyone else gets no reply at all.
  const lu = await linkedUser(sender), level = lu ? await D.ai.accessOf(lu) : null; if (!level) return;
  const isOwner = level === 'owner';
  if (cmd === '/ptigroup' && !priv) {   // the owner sets this group as the PTI Outsource group (videos go to its company topics)
    if (!isOwner) return;
    const r0 = await D.q("SELECT value FROM kv WHERE ws=$$main$$ AND key='tg'"), g = Object.assign({}, (r0.rows[0] && r0.rows[0].value) || {}, { ptiGrp: id });
    await D.q("INSERT INTO kv(key,value) VALUES('tg',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [JSON.stringify(g)]);
    return send(id, `✅ This group is now the <b>PTI Outsource</b> group. Accepted PTI videos are posted here, in the topic of each company (a topic is made when a company has none).`);
  }
  if (cmd === '/chatid') { if (!isOwner) return; return send(id, `This chat’s id: <code>${esc(id)}</code>`); }
  if (!priv && !isOwner) return;   // groups: the owner only
  if (cmd === '/help' || cmd === '/start') return send(id, HELP);
  if (!isCmd) {
    if (!priv) return;
    let att = null;
    if (hasFile) {
      att = await fetchTgFile(m, lu.id);
      if (att && att.err) return send(id, att.err === 'img' ? '⚠️ That picture is over 5 MB. Send it as a photo (not as a file) or a smaller screenshot.' : att.err === 'big' ? '⚠️ That file is over 20 MB — Telegram does not let bots download bigger files. Send a smaller one or a photo of it.' : att.err === 'type' ? `⚠️ I can read photos, PDF, and text / CSV files. <b>${esc(att.name)}</b> is a type I cannot open (Word / Excel?). Save it as PDF or send a photo / screenshot of it.` : '⚠️ I could not download that file from Telegram. Please send it again.');
    }
    return AIchat(lu, level, id, text, att);
  }
  const user = priv ? lu : null;
  if (!priv && !(await groupAllowed(id))) return send(id, 'This group is not configured. Add its id (<code>' + esc(id) + '</code>) on the site: Profile → Integrations / Companies.');
  if (cmd === '/new' && priv) { if (D.ai) await D.ai.reset(id); return send(id, '🆕 New conversation started.'); }
  if (cmd === '/stop' && priv) { await D.q('DELETE FROM tg_chats WHERE chat_id=$1', [id]); return send(id, 'Unlinked. You will not get messages from TOPGFLEET here.'); }
  if (cmd === '/digest' && priv) { const on = (args[0] || '').toLowerCase() !== 'off'; await D.q('UPDATE tg_chats SET digest=$2 WHERE chat_id=$1', [id, on]); return send(id, on ? 'Morning summary is ON.' : 'Morning summary is OFF.'); }
  const { DB, S } = await dataFor(user), tz = (S.tg && S.tg.tz) || 'America/Chicago', today = nowIn(tz).date;
  if (cmd === '/alerts') return send(id, alertsText(compute(DB, S, today), 'Alerts'));
  if (cmd === '/status') {
    const cnt = {}; (DB.trucks || []).forEach(t => { const s = (S.stat || []).find(x => x.id == t.status); const k = s ? s.n : 'Other'; (cnt[k] = cnt[k] || []).push(t.num); });
    const rows = (S.stat || []).map(s => s.n).concat(Object.keys(cnt).filter(k => !(S.stat || []).some(s => s.n === k))).filter(k => cnt[k]).map(k => `<b>${esc(k)}</b> (${cnt[k].length}): ${esc(cnt[k].slice(0, 40).join(', '))}${cnt[k].length > 40 ? '…' : ''}`);
    return send(id, `<b>Trucks: ${(DB.trucks || []).length}</b>\n\n` + (rows.join('\n\n') || 'No trucks yet.'));
  }
  return send(id, HELP);
}

async function handleUpdate(u) {
  try {
    if (u && u.my_chat_member && D.pti) return await D.pti.onMember(u.my_chat_member);
    if (u && u.message) {
      if (D.pti && u.message.chat && u.message.chat.type !== 'private' && !String(u.message.text || '').startsWith('/') && await D.pti.onGroupMessage(u.message)) return;   // driver groups: PTI videos and the trigger word
      await onMessage(u.message);
    }
  } catch (e) { console.error('tg update', e.message); }
}
function verify(req) {
  const h = String(req.get('x-telegram-bot-api-secret-token') || ''), a = Buffer.from(h), b = Buffer.from(SECRET);
  return enabled() && a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ---------- outgoing ---------- */
async function setWebhook(base) {
  if (!enabled() || !base) return { ok: false, description: 'not configured' };
  return api('setWebhook', { url: base.replace(/\/$/, '') + '/tg/hook', secret_token: SECRET, allowed_updates: ['message', 'my_chat_member'], drop_pending_updates: false });
}
async function me() { if (BOT) return BOT; const r = await api('getMe'); if (r.ok) BOT = { username: r.result.username, id: r.result.id }; return BOT; }
async function info() { const b = await me(), w = enabled() ? await api('getWebhookInfo') : null; return { enabled: enabled(), bot: b && b.username, webhook: w && w.ok ? { url: w.result.url, error: w.result.last_error_message && (Date.now() / 1000 - (w.result.last_error_date || 0)) < 30 * 60 ? `${w.result.last_error_message} (${Math.max(1, Math.round((Date.now() / 1000 - w.result.last_error_date) / 60))} min ago)` : null } : null };   /* an old error (e.g. from a redeploy) is not shown */ }

async function sendWorkersList(S, DB, only) {
  const g = S.tg || {}, tz = g.tz || 'America/Chicago', c = compute(DB, S, nowIn(tz).date);
  if (!g.work) return { ok: false, description: 'no workers group set' };
  if (!c.issues.length && !only) return { ok: true, skipped: true };
  const html = c.issues.length ? `<b>❗ High priority — ${c.issues.length}</b>\n` + c.issues.map(x => '• ' + esc(x)).join('\n') : '✅ No open High Priority issues.';
  const body = { chat_id: g.work, text: html.slice(0, 4000), parse_mode: 'HTML' }; if (g.topic) body.message_thread_id = +g.topic || undefined;
  return api('sendMessage', body);
}
async function notifyNewIssues(issues) {
  if (!enabled() || !issues.length) return;
  try {
    const { DB, S } = await D.loadAll(), g = S.tg || {}, today = nowIn(g.tz).date, top = S.prio && S.prio[0] ? S.prio[0].id : 'p1';
    const hot = issues.filter(i => i.status !== 'closed' && effPrio(i, S, today).id === top); if (!hot.length) return;
    const line = i => '• ' + esc(i.title || '–') + (i.desc ? ' — ' + esc(i.desc) : '');
    // an issue goes to the managers group of the company whose truck / trailer it names
    const coOf = i => { const T = String(i.title || ''), hit = L => (L || []).find(u => u.num && new RegExp('(^|[^A-Za-z0-9])' + String(u.num).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^A-Za-z0-9]|$)', 'i').test(T)); const u = hit(DB.trucks) || hit(DB.trailers); return u && (S.comps || []).find(c => c.id === u.company); };
    const byChat = new Map();
    for (const i of hot) { const c = coOf(i); if (c && c.mgr) byChat.set(String(c.mgr), [...(byChat.get(String(c.mgr)) || []), i]); }
    for (const [chat, L] of byChat) await send(chat, '❗ <b>New High priority issue</b>\n' + L.map(line).join('\n'));
    const txt = '❗ <b>New High priority issue</b>\n' + hot.map(line).join('\n');
    const admins = await D.q('SELECT c.chat_id FROM tg_chats c JOIN users u ON u.id=c.user_id WHERE u.role=\'admin\' AND NOT u.disabled AND c.digest');
    for (const r of admins.rows) if (!byChat.has(String(r.chat_id))) await send(r.chat_id, txt);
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
async function sendAlbum(chat, thread, files, html) {
  const post = async (method, fd) => { try { const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: 'POST', body: fd, signal: AbortSignal.timeout(90000) }); return await r.json(); } catch (e) { return { ok: false, description: e.message }; } };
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
  if (!cap) last = await api('sendMessage', { chat_id: chat, text: html.slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true, ...(thread ? { message_thread_id: thread } : {}) }), capId = msgId(last, true), grab(last);
  return { mid: capId || firstId || (last && last.ok && last.result && last.result.message_id) || null, ok: !!(last && last.ok), mids: all, kind: cap ? 'cap' : 'text' };
}
const usD = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? `${d.slice(5, 7)}-${d.slice(8, 10)}-${d.slice(0, 4)}` : '';   // 2026-11-27 → 11.27.2026
function invText(v, DB, S, base) {
      const tr = (DB.trucks || []).find(x => x.id === v.truck), tl = (DB.trailers || []).find(x => x.id === v.trailer);
      const co = (S.comps || []).find(c => c.id === ((tr && tr.company) || (tl && tl.company) || v.co)), chat = String((co && co.inv) || '').trim(), own = true; if (!chat) return null;
      const dr = tr && (DB.drivers || []).find(x => x.truck === tr.id);
      const resp = (PAYER[v.who] || v.who || '') + (v.who === 'sp' && Array.isArray(v.split) ? ' (' + v.split.map(s => `${({ co: 'Company', ow: 'Owner operator', vn: 'Vendor', dr: 'Driver', br: 'Broker' })[s.p] || s.p} ${v.sby === 'pct' ? s.v + '%' : money(s.v)}`).join(', ') + ')' : '');
      const L = [['Truck', (tr && tr.num) || v.truckT], ['Trailer', (tl && tl.num) || v.trailerT], ['Driver name', v.drv || (dr && dr.name)], ['Reason', [v.rtxt || REASON[v.reason] || v.reason, v.desc].filter(Boolean).join(' — ')], ...(v.reason === 'parking' && (v.pfrom || v.pto) ? [['Booked', `${usD(v.pfrom) || '–'} → ${usD(v.pto) || '–'}`]] : []), ['Amount', money(v.amt)], ['Payment method', METHOD[v.method] || v.method], [v.reason === 'parking' ? 'Booking number' : 'Invoice number', v.num], ['Responsible', resp], ['Date', v.date]]
        .map(([k, val]) => `${k}: ${val ? esc(val) : ''}`.trimEnd());
      const root = String(process.env.PUBLIC_URL || base || '').replace(/\/$/, ''); if (root && v.id) L.push(`Link: <a href="${esc(root)}/invoices?id=${encodeURIComponent(v.id)}">Open invoice</a>`);
      return { chat, own, text: L.join('\n') };
}
const fsigOf = v => (Array.isArray(v.files) ? v.files : []).map(x => x && x.id).filter(Boolean).join(',');
const tsigOf = t => require('crypto').createHash('sha1').update(String(t)).digest('hex').slice(0, 16);
/* an invoice changed on the site: fix the message already in the Telegram group.
   Text only → the caption / text is edited in place. Files added, removed or replaced (or another company's group)
   → the old album is deleted and the invoice is posted again, so the group always shows what the site shows. */
async function updateInvoice(v, base, old) {
  const m = v && v.tgm; if (!enabled() || !m || !m.chat || !m.mid) return null;
  try {
    const { DB, S } = await D.loadAll(), T = invText(v, DB, S, base); if (!T) return null;
    const fsig = fsigOf(v), tsig = tsigOf(T.text);
    const filesChanged = old ? fsigOf(old) !== fsig : m.fsig !== undefined && m.fsig !== fsig;
    if (T.chat !== m.chat || filesChanged) {
      for (const id of (m.mids && m.mids.length ? m.mids : [m.mid])) await api('deleteMessage', { chat_id: m.chat, message_id: id });
      const nv = { ...v }; delete nv.tgm; await D.q("UPDATE records SET data = data - 'tgm' - 'tg' WHERE coll='inv' AND id=$1", [v.id]);
      const r = await notifyNewInvoices([nv], base); return r[0] ? { re: 1, ...r[0] } : null;
    }
    if (m.tsig === tsig) return null;   // nothing the group shows has changed
    const cap = T.text.length <= 1000;
    let r = null;
    if (m.kind !== 'text' && cap) r = await api('editMessageCaption', { chat_id: m.chat, message_id: m.mid, caption: T.text, parse_mode: 'HTML' });
    if (!r || (!r.ok && !/not modified/i.test(r.description || ''))) r = await api('editMessageText', { chat_id: m.chat, message_id: m.mid, text: T.text.slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true });
    if (r && (r.ok || /not modified/i.test(r.description || ''))) { await D.q("UPDATE records SET data = jsonb_set(data, '{tgm,tsig}', to_jsonb($2::text)) WHERE coll='inv' AND id=$1", [v.id, tsig]); return { ed: 1 }; }
    console.error('tg edit invoice', r && r.description); return null;
  } catch (e) { console.error('tg edit invoice', e.message); return null; }
}
async function notifyNewInvoices(invs, base) {
  const out = [];
  if (!enabled() || !invs.length) return out;
  try {
    const { DB, S } = await D.loadAll(), g = S.tg || {};
    for (const v of invs) {
      const T = invText(v, DB, S, base); if (!T) continue; const { chat, own } = T;
      const text = T.text, thread = !own && g.topic && +g.topic || undefined, files = await loadFiles(v.files);
      let res;
      if (files.length) res = await sendAlbum(chat, thread, files, text);
      else { const body = { chat_id: chat, text: text.slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true }; if (thread) body.message_thread_id = thread; const r = await api('sendMessage', body); res = { ok: !!(r && r.ok), mid: r && r.result && r.result.message_id, mids: r && r.result ? [r.result.message_id] : [], kind: 'text' }; }
      if (res && res.ok) {
        const tzN = g.tz || 'America/Chicago', rec = { chat, mid: res.mid || null, mids: (res.mids || []).slice(0, 40), kind: res.kind, fsig: fsigOf(v), tsig: tsigOf(text), time: (() => { try { return new Date().toLocaleTimeString('en-US', { timeZone: tzN, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }); } catch (e) { return new Date().toISOString().slice(11, 16) + ' UTC'; } })(), at: (() => { try { return new Date().toLocaleDateString('en-CA', { timeZone: g.tz || 'America/Chicago' }); } catch (e) { return new Date().toISOString().slice(0, 10); } })(), link: /^-100\d+$/.test(chat) && res.mid ? `https://t.me/c/${chat.slice(4)}/${res.mid}` : null };
        out.push({ id: v.id, ...rec });
        try { await D.q("UPDATE records SET data = data || $2::jsonb, updated_at = now() WHERE coll='inv' AND id=$1", [v.id, JSON.stringify({ tg: rec.at, tgm: rec })]); } catch (e) { console.error('tg save', e.message); }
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
    if (!r) { r = { key, units: [], loc: p.loc || '', driver: p.driver || '', from: p.from || '', to: p.to || '', note: p.note || '', bnum: p.bnum || '', days: dayDiff(p.to, today) }; rows.push(r); }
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
async function sendParkList(kind, scope, allowed) {
  const { DB, S } = await D.loadAll(), g = S.tg || {}, today = nowIn(g.tz || 'America/Chicago').date;
  if (!g.work) return { ok: false, description: 'no workers group set' };
  const { rows, label } = parkRows(DB, S, scope, allowed, today), full = kind === 'full';
  const list = full ? rows : rows.filter(r => r.days != null && r.days <= PARK_DUE_DAYS);
  const place = x => String(x || '').replace(/,?\s*(United States( of America)?|USA)\s*$/i, '').trim();
  const block = r => [...r.units.map(x => `<b>${esc(x.kind)} unit:</b> ${esc(x.num)}`), r.bnum ? `<b>Booking number:</b> ${esc(r.bnum)}` : '',
    `<b>Booking days:</b> ${usDate(r.from)} (drop off) → ${usDate(r.to)} (pick up)${r.days != null ? ' · ' + dueWord(r.days) : ''}${r.ext ? ` · extended ×${r.ext}` : ''}${r.days != null && r.days <= PARK_DUE_DAYS ? ' ⚠️' : ''}`,
    r.driver ? `<b>Driver:</b> ${esc(r.driver)}` : '', r.note ? `<b>Description:</b> ${esc(r.note)}` : '', `<b>Location:</b> ${esc(place(r.loc) || '–')}`].filter(Boolean).join('\n');
  const head = `<b>🅿️ Parking — ${full ? 'full list' : 'due soon'}${list.length ? ' (' + list.length + ')' : ''}</b> · ${esc(label)}`;
  if (!list.length) { const body = { chat_id: g.work, text: head + '\n✅ ' + (full ? 'No units are booked in parking.' : `Nothing ends in the next ${PARK_DUE_DAYS} days.`), parse_mode: 'HTML', disable_web_page_preview: true }; if (g.topic) body.message_thread_id = +g.topic || undefined; return api('sendMessage', body); }
  const msgs = []; let cur = head; for (const r of list) { const b = block(r); if ((cur + '\n\n' + b).length > 3800) { msgs.push(cur); cur = head + ' (cont.)'; } cur += '\n\n' + b; } msgs.push(cur);
  let res = { ok: true };
  for (const text of msgs) { const body = { chat_id: g.work, text, parse_mode: 'HTML', disable_web_page_preview: true }; if (g.topic) body.message_thread_id = +g.topic || undefined; res = await api('sendMessage', body); if (!res.ok) break; }
  return res;
}
/* ---------- scheduler (every minute) ---------- */
async function getState() { const r = await D.q("SELECT value FROM kv WHERE ws=$$main$$ AND key='tg_state'"); return r.rows[0] ? r.rows[0].value : {}; }
async function putState(v) { await D.q("INSERT INTO kv(key,value) VALUES('tg_state',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [JSON.stringify(v)]); }
async function tick() {
  if (!enabled() || !D) return;
  try {
    const { DB, S } = await D.loadAll(), g = S.tg || {}, n = nowIn(g.tz), st = await getState(); let dirty = false;
    for (const t of (g.times || [])) { const key = 'w:' + t; if (n.hm === t && st[key] !== n.date) { st[key] = n.date; dirty = true; await sendWorkersList(S, DB, false); } }
    {   // scheduled parking lists (kv parkSched: [{id, kind, scope, date, time, daily, last}])
      const r0 = await D.q("SELECT value FROM kv WHERE ws=$$main$$ AND key='parkSched'"), ps = r0.rows[0] && Array.isArray(r0.rows[0].value) ? r0.rows[0].value : [], keep = []; let pd = false;
      for (const e of ps) {
        const due = e.daily ? (n.hm >= e.time && e.last !== n.date) : (n.date > e.date || (n.date === e.date && n.hm >= e.time));
        if (!due) { keep.push(e); continue; }
        pd = true; try { await sendParkList(e.kind, e.scope, null); } catch (er) { console.error('tg park', er.message); }
        if (e.daily) { e.last = n.date; keep.push(e); }
      }
      if (pd) await D.q("INSERT INTO kv(key,value) VALUES('parkSched',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [JSON.stringify(keep)]);
    }
    if (D.pti) { try { await D.pti.tick(n, S, DB); } catch (er) { console.error('pti tick', er.message); } }
    if (n.h === DIGEST_HOUR && st.digest !== n.date) {
      st.digest = n.date; dirty = true;
      const rows = (await D.q('SELECT c.chat_id,u.* FROM tg_chats c JOIN users u ON u.id=c.user_id WHERE c.digest AND NOT u.disabled AND u.role<>\'driver\'')).rows;
      for (const r of rows) { const A = D.allowedOf(r), d = A ? D.scopeState(DB, A) : DB, c = compute(d, S, n.date); if (c.over.length || c.soon.length || c.cant.length || c.issues.length) await send(r.chat_id, alertsText(c, 'Good morning — daily summary')); }
    }
    if (dirty) { for (const k of Object.keys(st)) if (k.startsWith('w:') && st[k] !== n.date && false) delete st[k]; await putState(st); }
  } catch (e) { console.error('tg tick', e.message); }
}
function init(deps, baseUrl) {
  D = deps; D.TG = module.exports; D.ai = require('./ai').make(D); D.pti = require('./pti').make({ D, api, apiForm, send, linkedUser, nowIn, esc, dataDir: D.dataDir, get botId() { return BOT && BOT.id; }, get botName() { return (BOT && BOT.username) || ''; } }); if (!enabled()) { console.log('Telegram bot: off (set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET)'); return; }
  me().then(b => console.log('Telegram bot:', b ? '@' + b.username : 'token rejected'));
  if (baseUrl) setWebhook(baseUrl).then(r => console.log('Telegram webhook:', r.ok ? 'set' : r.description));
  setInterval(tick, 60e3).unref();
}
async function linkCode(userId) {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = crypto.randomBytes(8); let code = ''; for (const x of b) code += A[x % A.length];
  await D.q('DELETE FROM tg_codes WHERE user_id=$1 OR expires<now()', [userId]);
  await D.q("INSERT INTO tg_codes(code,user_id,expires) VALUES($1,$2,now()+interval '10 minutes')", [code, userId]);
  return code;
}
// one-time codes that tie a Telegram group to a truck (kept in kv, never sent to the site)
const TCODES = 'tg_tcodes';
async function tcodes() { const r = await D.q('SELECT value FROM kv WHERE ws=$$main$$ AND key=$1', [TCODES]); const now = Date.now(), m = {}; for (const [k, v] of Object.entries((r.rows[0] && r.rows[0].value) || {})) if (v && v.exp > now) m[k] = v; return m; }
const putTcodes = m => D.q('INSERT INTO kv(key,value) VALUES($1,$2) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [TCODES, JSON.stringify(m)]);
async function truckCode(truckId, userId) {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = crypto.randomBytes(10); let code = 'T'; for (const x of b) code += A[x % A.length];
  const m = await tcodes(); for (const k of Object.keys(m)) if (m[k].t === truckId) delete m[k];
  m[code] = { t: truckId, u: userId, exp: Date.now() + 30 * 60e3 }; await putTcodes(m); return code;
}
async function takeTruckCode(code) { const m = await tcodes(), v = m[code]; if (!v) return null; delete m[code]; await putTcodes(m); return v; }
module.exports = { ai: () => D.ai, enabled, truckCode, init, verify, handleUpdate, setWebhook, info, me, send, api, sendWorkersList, sendParkList, tick, notifyNewIssues, notifyNewInvoices, updateInvoice, linkCode, compute, alertsText, nowIn };
