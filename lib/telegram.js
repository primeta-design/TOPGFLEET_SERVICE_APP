'use strict';
// Telegram bot: webhook, account linking, /status /alerts, daily digest, High Priority list for the workers group.
const crypto = require('crypto');
const FLOW = require('./tgflow');
const CIO = require('./cio');   // the platform owner is "CIO" in every name the bot writes or posts
const RC = require('./receipt');
const WATCH = require('./watch');
const RP = require('./reports');
const MO = require('./monthly');
const AN = require('./analytics');
const DOCCUR = require('./doccur');   // an earlier registration / insurance / inspection that was renewed is history: nobody is told about it
const DIGEST_HOUR = Math.min(23, Math.max(0, +process.env.DIGEST_HOUR || 8));
const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
// Each workspace runs its own bot. A context X = { ws, token, secret, bot, ai, pti } carries the token/secret and caches getMe.
// The main workspace falls back to the TELEGRAM_BOT_TOKEN / TELEGRAM_WEBHOOK_SECRET env vars so existing deployments keep working unchanged.
let SITE = '';   // the public address of the site (set in init), for the links in the lists the bot posts by itself
let LEARNED = '';   // the address the OWNER's browser reaches the site by (learned from the owner's own requests, kept in the data folder): the links of the lists the bot posts by itself open there, where the team is signed in
const cleanSite = v => { const s = String(v == null ? '' : v).trim().replace(/\/$/, ''); return s.length <= 200 && /^https?:\/\/[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:\d{1,5})?$/.test(s) ? s : ''; };
const siteFile = () => D && D.dataDir ? require('path').join(D.dataDir, 'site-url.txt') : '';
function learnSite(v) {
  const s = cleanSite(v); if (!s || s === LEARNED) return false;
  LEARNED = s;
  try { const f = siteFile(); if (f) { require('fs').mkdirSync(D.dataDir, { recursive: true }); require('fs').writeFileSync(f, s, { mode: 0o600 }); } } catch (e) { console.error('site url', e.message); }
  return true;
}
function loadSite() { try { const f = siteFile(); if (f) LEARNED = cleanSite(require('fs').readFileSync(f, 'utf8')); } catch {} }
const siteBase = () => process.env.PUBLIC_URL || LEARNED || SITE;
const MAIN = { ws: 'main', token: process.env.TELEGRAM_BOT_TOKEN || '', secret: process.env.TELEGRAM_WEBHOOK_SECRET || '', bot: null, ai: null, pti: null, env: true };
const BOTS = new Map([['main', MAIN]]);
const enabled = (X = MAIN) => !!(X && X.token && X.secret);
// STAGING: a test copy of the site (set STAGING=1). It may read from Telegram but sends nothing: no message, no photo, no file, no webhook change.
const STAGING = /^(1|true|yes|staging)$/i.test(process.env.STAGING || process.env.APP_ENV || '');
const READ_ONLY = new Set(['getMe', 'getFile', 'getChat', 'getChatMember', 'getChatAdministrators', 'getWebhookInfo', 'getChatMemberCount']);
const MUTE = (method) => ({ ok: true, result: { message_id: 0, staging: true }, staging: true, _m: method });

// upload a file (multipart) — used for the PTI stickers the first time; after that Telegram's file id is reused
async function apiForm(X, method, fields, file) {
  if (!X || !X.token) return { ok: false, description: 'no token' };
  if (STAGING) return MUTE(method);
  try {
    const fd = new FormData(); for (const [k, v] of Object.entries(fields || {})) if (v !== undefined && v !== null) fd.append(k, String(v));
    for (const f of (Array.isArray(file) ? file : file ? [file] : [])) fd.append(f.field, new Blob([require('fs').readFileSync(f.path)], { type: f.mime || 'application/octet-stream' }), f.name || 'file');   // one file, or several (an album: attach://field)
    const r = await fetch(`https://api.telegram.org/bot${X.token}/${method}`, { method: 'POST', body: fd, signal: AbortSignal.timeout(180000) });
    return await r.json();
  } catch (e) { return { ok: false, description: 'upload: ' + e.message }; }
}
async function api(X, method, body) {
  if (!X || !X.token) return { ok: false, description: 'no token' };
  if (STAGING && !READ_ONLY.has(method)) return MUTE(method);
  try {
    const r = await fetch(`https://api.telegram.org/bot${X.token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(15000) });
    return await r.json();
  } catch (e) { return { ok: false, description: 'network: ' + e.message }; }
}
// a file that is in memory (a zip) sent to a chat as a document
async function sendBuf(X, chat, buf, name, caption, mime, thread) {
  if (!X || !X.token) return { ok: false, description: 'no token' };
  if (STAGING) return MUTE('sendDocument');
  try {
    const fd = new FormData(); fd.append('chat_id', String(chat)); if (thread) fd.append('message_thread_id', String(thread)); if (caption) { fd.append('caption', String(caption).slice(0, 1000)); fd.append('parse_mode', 'HTML'); }
    fd.append('document', new Blob([buf], { type: mime || 'application/zip' }), name);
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
  DOCCUR.current(DB.docs || []).forEach(x => {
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

const HELP = '<b>TOPGFLEET assistant</b>\nWrite to me in plain words (any language) — I can look things up and change data on the site for you.\n\n/status — trucks by status\n/alerts — what needs attention\n/digest on|off — daily morning summary\n/new — start a fresh conversation\n/stop — stop the answer I am working on (or just tell me to stop, in your own words)\n/chatid — show this chat’s id\n/unlink — unlink this chat';
async function linkedUser(X, chatId) {
  const r = await D.q('SELECT u.* FROM tg_chats c JOIN users u ON u.id=c.user_id WHERE c.chat_id=$1 AND u.ws=$2 AND NOT u.disabled AND u.role<>\'driver\'', [String(chatId), X.ws]);
  return r.rows[0] || null;
}
async function groupAllowed(X, chatId) { const { S } = await D.loadAll(X.ws); const g = S.tg || {}; return [g.work, ...((S.comps || []).flatMap(c => [c.inv, c.mgr]))].filter(Boolean).map(String).includes(String(chatId)); }

// the sender's private chat id equals their Telegram user id; they count as the owner only if that chat is linked to the owner account
async function ownerChat(X, senderId) { const u = await linkedUser(X, senderId); return u && u.is_owner ? u : null; }
const BUSY = new Map();   // chat id → { ac: AbortController, stopped, did, q (the question), done (a promise: the answer is over) } of the answer being worked on right now
async function AIchat(X, user, level, chatId, text, att) {
  if (!X.ai) return;
  const cur = BUSY.get(chatId);
  if (cur) return send(X, chatId, cur.stopped ? '⏳ Still stopping the previous answer — send your message again in a moment.' : '⏳ One moment, I am still working on your previous message. If you want me to drop it, just tell me to stop.');
  const run = { ac: new AbortController(), stopped: false, did: '', q: String(text || '').slice(0, 400), done: null }; run.done = new Promise(res => { run.end = res; }); BUSY.set(chatId, run);
  const typing = setInterval(() => api(X, 'sendChatAction', { chat_id: chatId, action: 'typing' }), 4500); api(X, 'sendChatAction', { chat_id: chatId, action: 'typing' });
  try {
    const r = await X.ai.chat(user, level, chatId, text, att, run);
    if (run.stopped) { if (run.did) await send(X, chatId, `ℹ️ Before I stopped I had already done: ${esc(run.did)}.`); }   // the person said stop: no answer; "Stopped" was already sent; only what had been changed is reported
    else await sendLong(X, chatId, r);
  }
  catch (e) { if (!run.stopped) { console.error('tg ai', e.message); await send(X, chatId, '⚠️ Something went wrong while I worked on that. Please try again.'); } }
  finally { clearInterval(typing); BUSY.delete(chatId); run.end(); }
}
/* "/stop" (or /cancel, or just the word) while the assistant works on a long answer: the answer is cancelled — the request to the model is aborted, nothing else is sent, the chat stays linked.
   With nothing running, /stop only says so (it used to unlink the chat: that is /unlink now). */
const STOP_RE = /^(?:stop(?: it| please)?|please stop|cancel(?: it| that)?|abort|enough|never ?mind|to[ʻʼ’‘'`]?xta(?:t|ng|ngiz|ting)?|bekor(?: qil(?:ing)?)?|bas(?: qil)?|yetar|стоп|стой|отмена|отмени(?:ть)?|прекрати|хватит|остановись)[\s.!?¡¿…]*$/i;
// any other short message while it works ("that's enough", "bo'ldi, yetar", "forget it", "хватит уже", an angry "what are you doing, stop!"): the model reads it and says whether it means stop (and whether it also asks for something new).
// When the model cannot be asked, a stop word inside a SHORT message counts, unless it is negated ("don't stop"). → { more } or null
const STOP_HINT = /(?<![\p{L}\p{N}])(?:stop|cancel|abort|enough|quit|halt|never ?mind|forget it|drop it|bas(?: qil)?|bekor|yetar|tashla|to[ʻʼ’‘'`]?xta(?:t|ng|ngiz|ting)?|стоп|стой|отмен\p{L}*|хватит|прекрат\p{L}*|останов\p{L}*|довольно|забудь|брось)(?![\p{L}\p{N}])/iu;
const NOT_STOP = /(?<![\p{L}\p{N}])(?:don[’'`]?t|do not|dont|not|не)(?![\p{L}\p{N}])/iu;
async function wantsStop(X, user, chatId, text) {
  const cur = BUSY.get(chatId), t = String(text || '').trim();
  if (!cur || cur.stopped || !t || t.length > 300) return null;   // nothing running, or already being stopped, or too long to be a stop
  let v = null; try { v = X.ai && X.ai.stopIntent ? await X.ai.stopIntent(user, chatId, t, cur.q) : null; } catch { v = null; }
  if (v) return v.stop ? { more: !!v.more } : null;
  return t.length <= 60 && t.split(/\s+/).length <= 6 && STOP_HINT.test(t) && !NOT_STOP.test(t) ? { more: false } : null;
}
// more = the message also asks for something new: it stops the old answer, waits (up to 15 s) until that is over, and the caller goes on with the message as a new question
async function stopRun(X, chatId, more) {
  const run = BUSY.get(chatId);
  if (!run) return more ? undefined : send(X, chatId, 'Nothing is running right now. (To unlink this chat from TOPGFLEET, send /unlink.)');
  if (!run.stopped) { run.stopped = true; try { run.ac.abort(); } catch { } }
  await send(X, chatId, more ? '⏹ Stopped — now on your new message.' : '⏹ Stopped. Ask me again whenever you are ready.');
  if (more) await new Promise(res => { const t = setTimeout(res, 15000); run.done.then(() => { clearTimeout(t); res(); }); });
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
/* ---------- a picture of a receipt / invoice → a draft invoice, one button saves it ---------- */
const RC_KEEP_DAYS = 3;
async function receiptFlow(X, lu, level, chat, att, caption) {
  const cap = RC.readCaption(caption); if (!cap.want || !att || !att.id || level === 'read') return false;
  const { DB: DBall, S } = await D.loadAll(X.ws), A = D.allowedOf(lu), DB = A ? D.scopeState(DBall, A) : DBall, lang = langOf(S, null), tz = (S.tg && S.tg.tz) || 'America/Chicago', today = nowIn(tz).date;
  const sc = await X.ai.scanInvoice(lu, att.id);
  if (sc.error) { await send(X, chat, RC.T(lang, { key: 'eKey', cap: 'eCap', rate: 'eRate' }[sc.error] || 'eBusy')); return true; }
  if (sc.none) return false;   // not an invoice: the assistant looks at the picture as it always did
  const draft = RC.buildDraft(sc, cap.rest, { DB, S, today, owner: !!lu.is_owner, limit: +((S.apprv || {}).over) || 0, allowed: A, file: { id: att.id, name: att.name, mime: att.mime, size: att.buf ? att.buf.length : 0 } });
  const token = crypto.randomBytes(9).toString('base64url');
  await D.q("DELETE FROM kv WHERE ws=$1 AND key LIKE 'rcpt:%' AND updated_at < now() - ($2 || ' days')::interval", [X.ws, String(RC_KEEP_DAYS)]);
  await D.q('INSERT INTO kv(ws,key,value,updated_by) VALUES($1,$2,$3,$4) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [X.ws, 'rcpt:' + token, JSON.stringify({ user: lu.id, chat: String(chat), data: draft.data }), lu.id]);
  D.audit(lu.id, 'telegram.receipt', token, { amt: draft.data.amt, vendor: draft.data.vendor }, null);
  await send(X, chat, RC.draftText(lang, draft, esc), { reply_markup: RC.keyboard(lang, token, { noCreate: draft.none, dup: false }), disable_web_page_preview: true });
  return true;
}
async function handleReceiptCb(X, cb, p) {
  const answer = (text, alert) => api(X, 'answerCallbackQuery', { callback_query_id: cb.id, ...(text ? { text, show_alert: !!alert } : {}) });
  const { S } = await D.loadAll(X.ws), lang = langOf(S, null), m = cb.message;
  const edit = (html, markup) => m && m.chat && m.message_id ? api(X, 'editMessageText', { chat_id: m.chat.id, message_id: m.message_id, text: html.slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: markup || { inline_keyboard: [] } }) : null;
  const lu = await linkedUser(X, String((cb.from && cb.from.id) || '')); if (!lu) return answer(FLOW.T(lang, 'aNoLink'), true);
  if (lu.role === 'viewer') return answer(FLOW.T(lang, 'aNoAccess'), true);   // a view-only (Management) person changes nothing, in Telegram neither
  const level = await X.ai.accessOf(lu);
  const key = 'rcpt:' + p.token, row = (await D.q('SELECT value FROM kv WHERE ws=$1 AND key=$2', [X.ws, key])).rows[0], d = row && row.value;
  if (!d) { await answer(RC.T(lang, 'gone'), true); await edit(RC.T(lang, 'gone')); return; }
  if (!level || level === 'read' || (d.user !== lu.id && !lu.is_owner)) return answer(FLOW.T(lang, 'aNoAccess'), true);
  if (p.action === 'no') { await D.q('DELETE FROM kv WHERE ws=$1 AND key=$2', [X.ws, key]); await answer(); await edit(RC.T(lang, 'cancelled')); return; }
  // claim the draft first, so two quick presses never save two invoices
  const got = (await D.q('DELETE FROM kv WHERE ws=$1 AND key=$2 RETURNING value', [X.ws, key])).rows[0]; if (!got) return answer();
  const data = { ...got.value.data, by: CIO.shown(lu) + ' (Telegram)', byAt: nowIn((S.tg || {}).tz).date }; if (p.action === 'dup') data.dupOk = true;
  const r = await X.ai.runTool(lu, level, 'save_record', { coll: 'inv', data });
  const label = (data.num ? '#' + data.num + ' ' : '') + (data.vendor || '–') + ' · ' + RC.money(data.amt);
  if (r && r.ok) { D.audit(lu.id, 'telegram.receipt.save', r.record && r.record.id, { amt: data.amt }, null); await answer(FLOW.T(lang, 'aOk')); await edit(RC.T(lang, data.pend ? 'savedWait' : 'saved', esc(label))); return; }
  const err = String((r && r.error) || 'failed');
  if (/duplicate/i.test(err)) {   // keep the draft: the person may say "save anyway"
    await D.q('INSERT INTO kv(ws,key,value,updated_by) VALUES($1,$2,$3,$4) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [X.ws, key, JSON.stringify(got.value), lu.id]);
    const mm = /\(id [^:]*: ([^)]*)\)/.exec(err); await answer(); await edit(RC.T(lang, 'dupAsk', esc(mm ? mm[1] : '')), RC.keyboard(lang, p.token, { dup: true })); return;
  }
  await answer(RC.T(lang, 'fail', err.slice(0, 120)), true);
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
    if (!hasFile && BUSY.has(id)) {   // it is still working on an earlier message of this person: is this one telling it to stop?
      const sv = STOP_RE.test(text) ? { more: false } : await wantsStop(X, lu, id, text);   // the plain words at once ("stop", "cancel", "to'xta", "стоп" …), anything else short is read by the model
      if (sv) { await stopRun(X, id, sv.more); if (!sv.more) return; }   // "stop, tell me X instead" stops it and then goes on with the message as a new question
    }
    let att = null;
    if (hasFile) {
      const c0 = await X.ai.cfg().catch(() => ({}));
      if (c0.pics === false) return send(X, id, '📷 Reading pictures and PDF files is switched off. The owner can switch it on in Settings → AI assistant.');   // before the file is even downloaded
      att = await fetchTgFile(X, m, lu.id);
      if (att && att.err) return send(X, id, att.err === 'img' ? '⚠️ That picture is over 5 MB. Send it as a photo (not as a file) or a smaller screenshot.' : att.err === 'big' ? '⚠️ That file is over 20 MB — Telegram does not let bots download bigger files. Send a smaller one or a photo of it.' : att.err === 'type' ? `⚠️ I can read photos, PDF, and text / CSV files. <b>${esc(att.name)}</b> is a type I cannot open (Word / Excel?). Save it as PDF or send a photo / screenshot of it.` : '⚠️ I could not download that file from Telegram. Please send it again.');
    }
    if (att && att.id) { try { if (await receiptFlow(X, lu, level, id, att, text)) return; } catch (e) { console.error('tg receipt', e.message); } }   // a receipt / invoice picture becomes a draft invoice
    return AIchat(X, lu, level, id, text, att);
  }
  const user = priv ? lu : null;
  if (!priv && !(await groupAllowed(X, id))) return send(X, id, 'This group is not configured. Add its id (<code>' + esc(id) + '</code>) on the site: Profile → Integrations / Companies.');
  if (cmd === '/new' && priv) { if (X.ai) await X.ai.reset(id); return send(X, id, '🆕 New conversation started.'); }
  if ((cmd === '/stop' || cmd === '/cancel') && priv) return stopRun(X, id);
  if (cmd === '/unlink' && priv) { await D.q('DELETE FROM tg_chats WHERE chat_id=$1', [id]); return send(X, id, 'Unlinked. You will not get messages from TOPGFLEET here.'); }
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
    if (u && u.callback_query) return await handleCallback(X, u.callback_query);
    if (u && u.message) {
      if (X.ai && u.message.chat && u.message.chat.type !== 'private') await X.ai.noteGroupMsg(u.message);   // what is written in the groups is saved for the AI "unit check" (only while the owner has that switched on)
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
  return api(X, 'setWebhook', { url: base.replace(/\/$/, '') + hookPath(X), secret_token: X.secret, allowed_updates: ['message', 'my_chat_member', 'callback_query'], drop_pending_updates: false });
}
async function me(X = MAIN) { if (X.bot) return X.bot; const r = await api(X, 'getMe'); if (r.ok) X.bot = { username: r.result.username, id: r.result.id }; return X.bot; }
// Can the bot write in this chat? It asks Telegram about the chat and about the bot's own seat in it. NOTHING is posted: saving a setting must never put a message into a company's or a driver's group.
async function chatCheck(X, chat) {
  const c = await api(X, 'getChat', { chat_id: chat });
  if (!c || !c.ok) return c && c.description ? c : { ok: false, description: 'no answer from Telegram' };
  const b = await me(X); if (!b || !b.id) return c;
  const m = await api(X, 'getChatMember', { chat_id: chat, user_id: b.id }), st = m && m.ok && m.result && m.result.status;
  if (st === 'left' || st === 'kicked') return { ok: false, description: 'the bot is not in this chat' };
  if (st === 'restricted' && m.result.can_send_messages === false) return { ok: false, description: 'the bot may not write in this chat' };
  return c;
}
async function info(X = MAIN) { const b = await me(X), w = enabled(X) ? await api(X, 'getWebhookInfo') : null; return { enabled: enabled(X), bot: b && b.username, webhook: w && w.ok ? { url: w.result.url, error: w.result.last_error_message && (Date.now() / 1000 - (w.result.last_error_date || 0)) < 30 * 60 ? `${w.result.last_error_message} (${Math.max(1, Math.round((Date.now() / 1000 - w.result.last_error_date) / 60))} min ago)` : null } : null };   /* an old error (e.g. from a redeploy) is not shown */ }

/* ---------- issues: who is told, in which language, with which buttons ---------- */
const langOf = (S, comp) => FLOW.norm((comp && comp.lang) || (S.tg && S.tg.lang) || 'en');
const unitIn = (T, L) => (L || []).find(u => u.num && new RegExp('(^|[^A-Za-z0-9])' + String(u.num).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^A-Za-z0-9]|$)', 'i').test(T));
// the company whose truck / trailer an issue names
const issueCompany = (DB, S, i) => { const T = String(i.title || ''), u = unitIn(T, DB.trucks) || unitIn(T, DB.trailers); return (u && (S.comps || []).find(c => c.id === u.company)) || null; };
const adminChats = async X => (await D.q("SELECT c.chat_id FROM tg_chats c JOIN users u ON u.id=c.user_id WHERE u.ws=$1 AND u.role='admin' AND NOT u.disabled AND c.digest", [X.ws])).rows.map(r => String(r.chat_id));
// where a list of issues goes: each company's managers group gets its own; the admins' private chats get all of them → [{ chat, comp, list }]
async function issueRoutes(X, DB, S, list) {
  const by = new Map();
  for (const i of list) { const c = issueCompany(DB, S, i); if (c && c.mgr) { const k = String(c.mgr); if (!by.has(k)) by.set(k, { chat: k, comp: c, list: [] }); by.get(k).list.push(i); } }
  const out = [...by.values()];
  for (const chat of await adminChats(X)) if (!by.has(chat)) out.push({ chat, comp: null, list });
  return out;
}
// one message per issue (with its buttons); a big batch (an import) is one plain list
async function sendIssues(X, S, n, chat, comp, list, headFn) {
  const lang = langOf(S, comp);
  if (list.length > 6) return send(X, chat, headFn(lang, null) + '\n' + list.slice(0, 25).map(i => FLOW.lineOf(i, esc)).join('\n') + (list.length > 25 ? '\n…' : ''));
  for (const i of list) await send(X, chat, FLOW.issueText(lang, headFn(lang, i), i, esc), { reply_markup: FLOW.keyboard(i, lang) });
}
async function notifyNewIssues(issues, X = MAIN) {
  if (!enabled(X) || !issues.length) return;
  try {
    const { DB, S } = await D.loadAll(X.ws), g = S.tg || {}, n = nowIn(g.tz), top = S.prio && S.prio[0] ? S.prio[0].id : 'p1';
    const hot = issues.filter(i => i.status !== 'closed' && effPrio(i, S, n.date).id === top); if (!hot.length) return;
    for (const r of await issueRoutes(X, DB, S, hot)) await sendIssues(X, S, n, r.chat, r.comp, r.list, lang => FLOW.T(lang, 'newIssue'));
  } catch (e) { console.error('tg notify', e.message); }
}
/* The "Send the list" button of the Issues page and the shift lists: the open issues of all companies, or of some, grouped by company:
   ———————————————
   JMJK
   1005 - electrical cord issue
   ———————————————
   DOCK 2 DOCK
   1444 - coolant leak from radiator
   008 - coolant tank issue
   ———————————————
   One short line per issue: the unit and what is wrong (the details stay on the site).
   · the fleet-team group ("work"): every line is a link to that issue's notes on the site; they open for signed-in team members only (Management never reads the notes)
   · the managers groups ("mgr"): each company's own issues only, the same lines without links
   o = { scope: 'all' | company id, to: 'work' | 'mgr', only: 'open' | 'hot', cos: [company ids] (optional: only these companies) }; A = the companies the sender may see (null = all) */
const ISS_SEND_MAX = 300, TG_TEXT_MAX = 3800, LIST_SEP = '———————————————';
// the short text of an issue: the unit, a dash, the first line of what is wrong (cut at 90 characters)
// a Samsara fault issue keeps its codes in the description ("Samsara: SPN 793 · FMI 11 — …; SPN 524 … · lamps: Amber"): its line shows the first code and how many more there are, as the list on the site does
const faultCodes = d => {
  const L = [];
  String(d || '').split(/\n+/).forEach(ln => {
    ln = ln.trim().replace(/^Samsara:\s*/i, ''); if (!ln) return;
    let m = ln.match(/\s*·\s*lamps:\s*(.+)$/i); if (m) ln = ln.slice(0, m.index).trim();
    m = ln.match(/\s*\(\+\d+\)\s*$/); if (m) ln = ln.slice(0, m.index).trim();
    ln.split(/;\s+/).forEach(c => { c = c.trim().replace(/\s+/g, ' '); if (c && !L.includes(c)) L.push(c); });
  });
  return L;
};
const issShort = i => {
  const one = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim(), cut = (s, n) => s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, '').replace(/[\s,;:.-]+$/, '') + '…' : s;
  const t = one(i.title), codes = i.src === 'fault' || /^\s*Samsara:/i.test(String(i.desc || '')) ? faultCodes(i.desc) : [];
  const tail = codes.length > 1 ? ' (+' + (codes.length - 1) + ')' : '';
  const d = codes.length ? codes[0] : one(String(i.desc || '').split(/\r?\n/).find(x => x.trim()) || ''), body = d ? cut(d, 90 - tail.length) + tail : '';
  if (!body) return t || '–';
  if (!t) return body;
  return body.toLowerCase().startsWith(t.toLowerCase()) ? body : t + ' - ' + body;
};
// groups = [{ name, lines: [html] }] → messages that fit Telegram: a separator, the company, its lines; the last line of a message is a separator; a long company goes on in the next message under its name again
function listMsgs(head, groups, max = TG_TEXT_MAX) {
  const msgs = []; let cur = [head], len = head.length;
  const put = l => { cur.push(l); len += l.length + 1; };
  const flush = () => { if (cur[cur.length - 1] !== LIST_SEP) put(LIST_SEP); msgs.push(cur.join('\n')); cur = []; len = 0; };
  for (const g of groups) {
    const gh = [LIST_SEP, '<b>' + esc(g.name) + '</b>'];
    if (cur.length && len + gh.join('\n').length + 1 + (g.lines[0] || '').length + LIST_SEP.length + 2 > max) flush();
    gh.forEach(put);
    for (const l of g.lines) { if (len + l.length + LIST_SEP.length + 2 > max) { flush(); gh.forEach(put); } put(l); }
  }
  if (cur.length) flush();
  return msgs;
}
async function sendIssueList(X, DB, S, o, base, A) {
  const g = S.tg || {}, n = nowIn(g.tz), P = S.prio && S.prio.length ? S.prio : [{ id: 'p1', n: 'High' }], top = P[0].id;
  const to = o.to === 'mgr' ? 'mgr' : 'work', only = o.only === 'hot' ? 'hot' : 'open', comps = S.comps || [];
  const sc = o.scope && o.scope !== 'all' ? comps.find(c => c.id === String(o.scope)) : null;
  if (o.scope && o.scope !== 'all' && !sc) return { ok: false, error: 'scope' };
  if (sc && A && !A.has(sc.id)) return { ok: false, error: 'role' };
  if (to === 'work' && !g.work) return { ok: false, error: 'no_work' };
  const cos = Array.isArray(o.cos) ? new Set(o.cos.map(String)) : null;
  const rk = i => Math.max(0, P.indexOf(effPrio(i, S, n.date)));
  const all = (DB.issues || []).filter(i => i.status !== 'closed' && (only === 'open' || effPrio(i, S, n.date).id === top)).map(i => ({ i, c: issueCompany(DB, S, i) }))
    .filter(x => (!sc || (x.c && x.c.id === sc.id)) && (!A || (x.c && A.has(x.c.id))) && (!cos || (x.c && cos.has(x.c.id))))
    .sort((a, b) => rk(a.i) - rk(b.i) || (a.i.created || 0) - (b.i.created || 0));
  if (!all.length) return { ok: true, none: true, n: 0, chats: 0, skipped: [] };
  const rows = all.slice(0, ISS_SEND_MAX), more = all.length - rows.length, root = String(base || '').replace(/\/$/, '');
  const attr = s => esc(s).replace(/"/g, '&quot;');
  const lineOf = (x, links) => { const tx = esc(issShort(x.i)); return links && root ? '<a href="' + attr(root + '/issue/' + encodeURIComponent(x.i.id)) + '">' + tx + '</a>' : tx; };
  // by company, in the order of the Companies list; the issues that name no company last
  const at = c => { const k = c ? comps.findIndex(z => z.id === c.id) : -1; return k < 0 ? 1e6 : k; };
  const by = new Map(); for (const x of rows) { const k = x.c ? x.c.id : ''; if (!by.has(k)) by.set(k, { c: x.c, list: [] }); by.get(k).list.push(x); }
  const groups = [...by.values()].sort((a, b) => at(a.c) - at(b.c));
  const build = (lang, title, gs, links, left) => {
    const msgs = listMsgs(FLOW.T(lang, only === 'hot' ? 'issListHot' : 'issList', title), gs.map(z => ({ name: z.c ? z.c.n : FLOW.T(lang, 'issNoCo'), lines: z.list.map(x => lineOf(x, links)) })));
    if (left) msgs[msgs.length - 1] += '\n' + FLOW.T(lang, 'issMore', left, root ? root + '/issues' : '');
    return msgs;
  };
  const out = { ok: true, n: 0, chats: 0, skipped: [], error: null };
  const post = async (chat, msgs, thread) => {
    for (const text of msgs) { const r = await send(X, chat, text, thread ? { message_thread_id: thread } : {}); if (!r.ok) { out.ok = false; out.error = out.error || r.description || 'telegram'; return false; } }
    out.chats++; return true;
  };
  if (to === 'work') {
    const lang = langOf(S, sc);
    if (await post(String(g.work), build(lang, esc(sc ? sc.n : FLOW.T(lang, 'issAll')) + ' · ' + all.length, groups, true, more), +g.topic || undefined)) out.n = rows.length;
    return out;
  }
  for (const gr of groups) {
    const c = gr.c;
    if (!c) { out.noCo = gr.list.length; continue; }
    if (!c.mgr) { out.skipped.push(c.n); continue; }
    const lang = langOf(S, c);
    if (await post(String(c.mgr), build(lang, String(gr.list.length), [gr], false, 0))) out.n += gr.list.length;
  }
  if (!out.chats && !out.error) { out.ok = false; out.error = 'no_mgr'; }
  return out;
}
// the shift lists: at each send time the full list of open issues goes to the fleet-team group (every line a link to the issue's notes); with nothing open nothing is sent
async function shiftList(X, DB, S) {
  try { const r = await sendIssueList(X, DB, S, { scope: 'all', to: 'work', only: 'open' }, siteBase(), null); if (!r.ok && !r.none && r.error !== 'no_work') console.error('tg shift list', r.error); return r; }
  catch (e) { console.error('tg shift list', e.message); return { ok: false, error: e.message }; }
}
/* a press on a button under an issue message: Take it / In progress / Done / Remind tomorrow */
async function handleCallback(X, cb) {
  const answer = (text, alert) => api(X, 'answerCallbackQuery', { callback_query_id: cb.id, ...(text ? { text, show_alert: !!alert } : {}) });
  const rp = RC.parseCb(cb.data); if (rp) return handleReceiptCb(X, cb, rp);
  const ip = FLOW.parseIv(cb.data); if (ip) return handleInvoiceCb(X, cb, ip);
  const p = FLOW.parseCb(cb.data); if (!p) return answer();
  const { DB, S } = await D.loadAll(X.ws), g = S.tg || {}, n = nowIn(g.tz);
  const lu = await linkedUser(X, String((cb.from && cb.from.id) || ''));
  if (!lu) return answer(FLOW.T(langOf(S, null), 'aNoLink'), true);
  if (lu.role === 'viewer') return answer(FLOW.T(langOf(S, null), 'aNoAccess'), true);   // view-only: the issue buttons are not for this person
  const row = (await D.q("SELECT data FROM records WHERE ws=$1 AND coll='issues' AND id=$2", [X.ws, p.id])).rows[0];
  if (!row) return answer(FLOW.T(langOf(S, null), 'aGone'), true);
  const rec = row.data, comp = issueCompany(DB, S, rec), lang = langOf(S, comp), A = D.allowedOf(lu);
  if (A && !(comp && A.has(comp.id))) return answer(FLOW.T(lang, 'aNoAccess'), true);
  const out = FLOW.applyAction(rec, p.action, { id: lu.id, name: CIO.shown(lu) }, Date.now(), n.hm);
  if (out.changed) {
    await D.q("UPDATE records SET data=$3::jsonb, updated_at=now(), updated_by=$4 WHERE ws=$1 AND coll='issues' AND id=$2", [X.ws, p.id, JSON.stringify(out.rec), lu.id]);
    D.audit(lu.id, 'telegram.issue', p.id, { action: p.action }, null);
  }
  await answer(FLOW.T(lang, 'aOk'));
  const m = cb.message;   // the message itself: the same text, the new state under it, the buttons that still make sense
  if (m && m.chat && m.message_id) {
    const txt = String(m.text || ''), first = txt.split('\n')[0], cut = txt.lastIndexOf('\n\n'), tail = cut >= 0 ? txt.slice(cut + 2).split('\n') : [];
    const old = tail.length && tail.every(l => /^(🙋|▶️|✅|⏰)/.test(l)) ? tail.map(esc) : [], foot = [...old, FLOW.T(lang, out.foot, esc(CIO.shown(lu)))].slice(-5).join('\n');
    const r = await api(X, 'editMessageText', { chat_id: m.chat.id, message_id: m.message_id, text: ('<b>' + esc(first) + '</b>\n' + FLOW.lineOf(out.rec, esc) + '\n\n' + foot).slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: FLOW.keyboard(out.rec, lang) });
    if (r && !r.ok && !/not modified/i.test(r.description || '')) console.error('tg edit issue', r.description);
  }
}


/* ---------- an invoice over the approval amount: the owner gets a private message with an “Approve” button ---------- */
// (the same rule as on the site: only the owner approves; the invoice reaches the company group once approved)
function pendText(lang, v, DB, S, tail, head) {
  const T = (k, ...a) => FLOW.T(lang, k, ...a), tr = (DB.trucks || []).find(x => x.id === v.truck), tl = (DB.trailers || []).find(x => x.id === v.trailer), over = +((S.apprv || {}).over) || 0;
  const unit = [(tr && tr.num) || v.truckT, (tl && tl.num) || v.trailerT].filter(Boolean).join(' + '), why = [v.rtxt || REASON[v.reason] || v.reason, v.desc].filter(Boolean).join(' — ');
  const L = [T(head || 'ivWait'), `${T('ivLAmt')}: <b>${esc(money(v.amt))}</b>`, ...(over && (+v.amt || 0) > over ? ['⚠️ ' + T('ivLimit', esc(money(over)))] : []), ...(unit ? [`${T('ivLUnit')}: ${esc(unit)}`] : []), ...(why ? [`${T('ivLFor')}: ${esc(why.slice(0, 300))}`] : []), ...(v.vendor ? [`${T('ivLVendor')}: ${esc(String(v.vendor).slice(0, 120))}`] : []), ...(v.by ? [`${T('ivLBy')}: ${esc(String(v.by).slice(0, 120))}`] : [])];
  return tail ? L.join('\n') + '\n\n' + tail : L.join('\n');
}
async function notifyPendingInvoices(invs, base, X = MAIN) {
  try {
    const list = (Array.isArray(invs) ? invs : []).filter(v => v && v.pend && v.id); if (!list.length || !enabled(X)) return 0;
    const chats = (await D.q("SELECT DISTINCT c.chat_id FROM tg_chats c JOIN users u ON u.id=c.user_id WHERE u.ws=$1 AND u.is_owner AND NOT u.disabled AND u.role<>'driver'", [X.ws])).rows; if (!chats.length) return 0;
    const { DB, S } = await D.loadAll(X.ws), lang = langOf(S, null), root = String(process.env.PUBLIC_URL || base || '').replace(/\/$/, ''); let n = 0;
    for (const v of list) {
      const url = /^https:\/\//.test(root) ? root + '/invoices?id=' + encodeURIComponent(v.id) : '';
      for (const c of chats) { const r = await send(X, c.chat_id, pendText(lang, v, DB, S), { reply_markup: FLOW.ivKeyboard(lang, v.id, url) }); if (r && r.ok) n++; }
    }
    return n;
  } catch (e) { console.error('tg pending invoice', e.message); return 0; }
}
async function handleInvoiceCb(X, cb, p) {
  const answer = (text, alert) => api(X, 'answerCallbackQuery', { callback_query_id: cb.id, ...(text ? { text: String(text).slice(0, 190), show_alert: !!alert } : {}) });
  const { DB, S } = await D.loadAll(X.ws), lang = langOf(S, null), m = cb.message, T = (k, ...a) => FLOW.T(lang, k, ...a);
  const edit = (html, markup) => m && m.chat && m.message_id ? api(X, 'editMessageText', { chat_id: m.chat.id, message_id: m.message_id, text: String(html).slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: markup || { inline_keyboard: [] } }) : null;
  const lu = await linkedUser(X, String((cb.from && cb.from.id) || '')); if (!lu) return answer(T('aNoLink'), true);
  if (!lu.is_owner) return answer(T('ivOnlyOwner'), true);
  const row = (await D.q("SELECT data FROM records WHERE ws=$1 AND coll='inv' AND id=$2", [X.ws, p.id])).rows[0];
  if (!row) { await answer(T('ivGone'), true); await edit(T('ivGone')); return; }
  const rec = row.data || {};
  if (!rec.pend) { await answer(T('ivAlready'), true); await edit(pendText(lang, rec, DB, S, T('ivDoneQuiet', esc(await CIO.fix(D.q, rec.apprBy || '–'))), 'ivHead')); return; }
  const day = nowIn((S.tg || {}).tz).date, next = { ...rec, apprBy: CIO.shown(lu), apprAt: day, log: [...(Array.isArray(rec.log) ? rec.log : []), { at: Date.now(), by: CIO.shown(lu), act: 'appr' }].slice(-30) }; delete next.pend;   // what the site's “Approve” does
  // only one press wins: the row changes only while it still waits
  const won = await D.q("UPDATE records SET data=$3::jsonb, updated_at=now(), updated_by=$4 WHERE ws=$1 AND coll='inv' AND id=$2 AND data->>'pend'='true' RETURNING id", [X.ws, p.id, JSON.stringify(next), lu.id]);
  if (!won.rowCount) { await answer(T('ivAlready'), true); return; }
  if (D.auditWs) D.auditWs(X.ws, lu.id, 'telegram.invoice.approve', p.id, { amt: rec.amt }, null); else D.audit(lu.id, 'telegram.invoice.approve', p.id, { amt: rec.amt }, null);   // in the company's own log
  await answer(T('ivAns'));
  let posted = false;
  if (!next.noTg) { try { await notifyNewInvoices([next], process.env.PUBLIC_URL || '', X); posted = true; } catch (e) { console.error('tg approve post', e.message); } }
  await edit(pendText(lang, next, DB, S, T(posted ? 'ivDone' : 'ivDoneQuiet', esc(CIO.shown(lu))), 'ivHead'));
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
  const post = async (method, fd) => { if (STAGING) return { ok: true, result: [{ message_id: 0 }], staging: true }; try { const r = await fetch(`https://api.telegram.org/bot${X.token}/${method}`, { method: 'POST', body: fd, signal: AbortSignal.timeout(90000) }); return await r.json(); } catch (e) { return { ok: false, description: e.message }; } };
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
/* ---------- reminders: a High priority issue that is still open after 24 hours; a document that ends in 30 / 14 / 7 days ---------- */
const REM_EVERY = 24 * 3600e3, REM_MAX = 7;
async function tickIssueReminders(X, DB, S, n, st) {
  const top = S.prio && S.prio[0] ? S.prio[0].id : 'p1', now = Date.now(); let dirty = false; st.irem = st.irem || {}; st.iseen = st.iseen || {};
  const open = (DB.issues || []).filter(i => i.status !== 'closed'), live = new Set(open.map(i => i.id));
  for (const k of Object.keys(st.irem)) if (!live.has(k.split('|')[1])) { delete st.irem[k]; dirty = true; }   // closed or deleted: forgotten
  const cand = open.filter(i => i.created && effPrio(i, S, n.date).id === top && !(+i.snz > now));
  const routes = cand.length ? await issueRoutes(X, DB, S, cand) : [];
  /* A place the reminders see for the first time (a managers group that was just connected, an admin who just linked Telegram) is never told about the past:
     the issues that are already old start counting from now, so connecting a group does not drop every old High issue into it. */
  const dests = new Set((S.comps || []).map(c => c.mgr).filter(Boolean).map(String)); for (const a of await adminChats(X)) dests.add(a);
  for (const chat of dests) if (!st.iseen[chat]) {
    st.iseen[chat] = now; dirty = true;
    const r = routes.find(x => x.chat === chat);
    if (r && !Object.keys(st.irem).some(k => k.startsWith(chat + '|'))) for (const i of r.list) if (now - i.created >= (i.stage === 'wait' ? 3 : 1) * REM_EVERY) st.irem[chat + '|' + i.id] = { at: now, n: 0 };
  }
  for (const k of Object.keys(st.iseen)) if (!dests.has(k)) { delete st.iseen[k]; dirty = true; }   // a place that was removed: a new start when it comes back
  for (const r of routes) {
    const key = i => r.chat + '|' + i.id, list = r.list.filter(i => now - ((st.irem[key(i)] || {}).at || i.created) >= (i.stage === 'wait' ? 3 : 1) * REM_EVERY && ((st.irem[key(i)] || {}).n || 0) < REM_MAX);   // an issue that waits for a part is asked about every three days
    if (!list.length) continue;   // nothing is due
    await sendIssues(X, S, n, r.chat, r.comp, list, (lang, i) => FLOW.T(lang, 'stillOpen', FLOW.ageWord(lang, i ? Math.max(1, Math.floor((now - i.created) / 864e5)) : 1)));
    for (const i of list) { st.irem[key(i)] = { at: now, n: ((st.irem[key(i)] || {}).n || 0) + 1 }; dirty = true; }
  }
  return dirty;
}
async function tickDocReminders(X, DB, S, n, st) {
  if (n.h < 9 || st.docDay === n.date) return false;
  st.drem = st.drem || {};
  const items = [], tr = id => (DB.trucks || []).find(x => x.id === id), tl = id => (DB.trailers || []).find(x => x.id === id);
  const add = (id, unit, company, title, exp) => { if (!exp) return; const left = dayDiff(exp, n.date), step = FLOW.docStep(left); if (step == null) return; items.push({ id, unit, company, title, exp, left, step }); };
  for (const x of DOCCUR.current(DB.docs || [])) { const u = x.kind === 'truck' ? tr(x.uid) : tl(x.uid); if (u && !u.archived) add('d:' + x.id, u.num, u.company, x.title || x.type, x.exp); }
  for (const u of DB.trucks || []) if (!u.archived) add('c:' + u.id, u.num, u.company, 'cab', u.cab);
  for (const d of DB.drivers || []) { add('l:' + d.id, d.name, d.company, 'lic', d.lic); add('m:' + d.id, d.name, d.company, 'med', d.med); }
  let dirty = false;
  const admins = await adminChats(X), dests = new Set((S.comps || []).map(c => c.mgr).filter(Boolean).map(String)); admins.forEach(a => dests.add(a));
  st.dseen = st.dseen || {};
  const fresh = new Set();   // a place the reminders see for the first time is not told about the documents that are already inside a step: they are marked as told
  for (const c of dests) if (!st.dseen[c]) { st.dseen[c] = n.date; dirty = true; if (!Object.keys(st.drem).some(k => k.startsWith(c + '|'))) fresh.add(c); }
  for (const k of Object.keys(st.dseen)) if (!dests.has(k)) { delete st.dseen[k]; dirty = true; }
  if (items.length) {
    const groups = new Map();
    const put = (chat, comp, it) => { if (fresh.has(chat)) { for (const k of FLOW.stepsDone(it.step)) st.drem[chat + '|' + it.id + '|' + it.exp + '|' + k] = n.date; return; } if (st.drem[chat + '|' + it.id + '|' + it.exp + '|' + it.step]) return; if (!groups.has(chat)) groups.set(chat, { chat, comp, list: [] }); groups.get(chat).list.push(it); };   // each chat is told once per step
    for (const it of items) { const c = (S.comps || []).find(z => z.id === it.company); if (c && c.mgr) put(String(c.mgr), c, it); for (const a of admins) if (!(c && String(c.mgr) === a)) put(a, null, it); }
    for (const gp of groups.values()) {
      const lang = langOf(S, gp.comp), name = it => ['lic', 'med', 'cab'].includes(it.title) ? FLOW.T(lang, it.title === 'lic' ? 'dLic' : it.title === 'med' ? 'dMed' : 'dCab') : (FLOW.W['dt_' + it.title] ? FLOW.T(lang, 'dt_' + it.title) : String(it.title || FLOW.T(lang, 'dt_other')));
      const lines = gp.list.sort((a, b) => a.left - b.left).slice(0, 40).map(it => '• <b>' + esc(it.unit) + '</b> ' + esc(name(it)) + ' — ' + FLOW.whenWord(lang, it.left) + ' (' + usDate(it.exp) + ')');
      await send(X, gp.chat, FLOW.T(lang, 'docHead') + '\n' + lines.join('\n') + (gp.list.length > 40 ? '\n…' : ''));
      for (const it of gp.list) for (const k of FLOW.stepsDone(it.step)) st.drem[gp.chat + '|' + it.id + '|' + it.exp + '|' + k] = n.date;
      dirty = true;
    }
  }
  for (const k of Object.keys(st.drem)) if (dayDiff(st.drem[k], n.date) < -90) { delete st.drem[k]; dirty = true; }
  st.docDay = n.date; dirty = true;
  return dirty;
}

/* ---------- the live watch: a serious fault code, low fuel / DEF (lib/watch.js decides what is news; the Samsara pull keeps kv "telemLive") ---------- */
const faultPrio = (S, sev) => { const p = S.prio || []; return !p.length ? undefined : sev >= 3 ? p[0].id : sev === 2 ? (p[1] || p[0]).id : p[p.length - 1].id; };
const putIssue = (X, rec) => D.q("INSERT INTO records(ws,coll,id,data,updated_by) VALUES($1,'issues',$2,$3::jsonb,NULL) ON CONFLICT (ws,coll,id) DO UPDATE SET data=EXCLUDED.data, updated_at=now()", [X.ws, rec.id, JSON.stringify(rec)]);
async function watchEvent(X, DB, S, n, tr, comp, ev) {
  const lang = langOf(S, comp), now = Date.now(), open = () => (DB.issues || []).find(i => i.status !== 'closed' && i.src === 'fault' && i.tid === tr.id);
  const swap = rec => { DB.issues = (DB.issues || []).filter(i => i.id !== rec.id).concat([rec]); };
  if (ev.type === 'fault' || ev.type === 'faultMore') {
    const text = WATCH.codeLines(ev.codes), lamps = WATCH.lampsOf(ev.lights), desc = 'Samsara: ' + (text || 'check-engine light is on') + (lamps ? ' · lamps: ' + lamps : '');
    let rec = open();
    if (rec) { rec = { ...rec, desc: (rec.desc ? rec.desc + '\n' : '') + desc, log: [...(rec.log || []), { at: now, by: 'Samsara', act: 'fault:more' }].slice(-30) }; delete rec.fcl; }
    else { const pr = faultPrio(S, ev.sev); rec = { id: 'is' + now.toString(36) + crypto.randomBytes(3).toString('hex'), created: now, status: 'open', title: tr.num, desc, ...(pr ? { pr } : {}), src: 'fault', tid: tr.id }; }
    await putIssue(X, rec); swap(rec);
    for (const r of await issueRoutes(X, DB, S, [rec])) await sendIssues(X, S, n, r.chat, r.comp, [{ ...rec, desc }], l => FLOW.T(l, ev.type === 'fault' ? 'fltNew' : 'fltMore', esc(tr.num)));
    return;
  }
  if (ev.type === 'faultClear') {
    const rec = open(); if (!rec) return;
    const r2 = { ...rec, fcl: now, log: [...(rec.log || []), { at: now, by: 'Samsara', act: 'fault:cleared' }].slice(-30) };
    await putIssue(X, r2); swap(r2);
    for (const r of await issueRoutes(X, DB, S, [r2])) await send(X, r.chat, FLOW.T(langOf(S, r.comp), 'fltClear', esc(tr.num)));
    return;
  }
  if (ev.type === 'lowFuel' || ev.type === 'lowDef') {
    // low FUEL is not posted into a driver group by the bot on its own: the office sees the truck in Issues → Fuel and sends it from there (or turns "the bot posts by itself" on). DEF and the managers group are as before.
    const driver = ev.type === 'lowDef' || (S.tg || {}).fuelAuto === true;
    const chats = new Set([driver ? tr.tg : null, comp && comp.mgr].filter(Boolean).map(String));
    for (const c of chats) await send(X, c, FLOW.T(lang, ev.type, esc(tr.num), ev.v));
  }
}
async function tickWatch(X, DB, S, n, st) {
  const g = S.tg || {}, lvl = WATCH.levelOf(g.faultLvl), low = WATCH.lowOf(g.lowPct);
  const r = (await D.q("SELECT value FROM kv WHERE ws=$1 AND key='telemLive'", [X.ws])).rows[0], live = r && r.value;
  if (!live || !live.trucks || st.watchAt === live.at) return false;
  const now = Date.now(); st.w = st.w || {}; let dirty = false;
  const ids = new Set((DB.trucks || []).map(t => t.id)); for (const k of Object.keys(st.w)) if (!ids.has(k)) { delete st.w[k]; dirty = true; }
  for (const tr of DB.trucks || []) {
    if (tr.archived) continue; const snap = live.trucks[tr.id]; if (!snap) continue;
    const comp = (S.comps || []).find(c => c.id === tr.company) || null, res = WATCH.decide(st.w[tr.id], snap, { lvl, low, now, seq: live.at });
    st.w[tr.id] = res.state; dirty = true;
    for (const ev of res.events) { try { await watchEvent(X, DB, S, n, tr, comp, ev); } catch (e) { console.error('tg watch', e.message); } }
  }
  st.watchAt = live.at; dirty = true;
  return dirty;
}

/* ---------- the weekly report for each company's managers group (Monday morning) and the owner's monthly PDF (the 1st) ---------- */
// everything the report numbers need that does not live in the data itself: the PM rule, the PTI state, "now"
async function reportCtx(X, S, DB) {
  let pti = null;
  if (X.pti && (S.tg || {}).ptiOn) { try { const st = await X.pti._state(); pti = { weeks: st.weeks || {}, weekOf: X.pti.weekOf, off: new Set(S.ptiOff || []) }; } catch { } }
  return { pti, planState, issueCompany: i => issueCompany(DB, S, i), now: Date.now() };
}
const weeklyText = (S, DB, today, comp, x) => RP.weeklyText(langOf(S, comp), RP.weekly(DB, S, today, comp.id, x), esc);
async function tickWeekly(X, DB, S, n, st) {
  const g = S.tg || {};
  if (!g.wkRep || n.h < DIGEST_HOUR || n.h >= 20 || new Date(n.date + 'T12:00:00Z').getUTCDay() !== 1) return false;
  st.wk = st.wk || {}; let dirty = false, x = null;
  for (const k of Object.keys(st.wk)) if (!(S.comps || []).some(c => c.id === k)) { delete st.wk[k]; dirty = true; }
  for (const c of S.comps || []) {
    if (!c.mgr || st.wk[c.id] === n.date) continue;   // no managers group, or already sent today
    x = x || await reportCtx(X, S, DB);
    st.wk[c.id] = n.date; dirty = true;
    try { await send(X, String(c.mgr), weeklyText(S, DB, n.date, c, x)); } catch (e) { console.error('tg weekly', e.message); }
  }
  return dirty;
}
// the owner(s) of this workspace: every private chat they linked
const ownerChats = async X => (await D.q('SELECT c.chat_id FROM tg_chats c JOIN users u ON u.id=c.user_id WHERE u.ws=$1 AND u.is_owner AND NOT u.disabled', [X.ws])).rows.map(r => r.chat_id);
/* ---------- the monthly budget (Settings → budget on the Reports page): told once at 80% and once when the limit is passed ---------- */
const BUD = {
  en: { all: 'The whole fleet', warn: o => `⚠️ <b>Budget</b>\n${o.n}: ${o.p}% of the ${o.m} budget is used — ${o.s} of ${o.l}.\nAt this pace the month ends at ${o.j}.`, over: o => `🚨 <b>Over budget</b>\n${o.n}: ${o.s} spent in ${o.m}, the limit is ${o.l}.` },
  ru: { all: 'Весь автопарк', warn: o => `⚠️ <b>Бюджет</b>\n${o.n}: использовано ${o.p}% бюджета за ${o.m} — ${o.s} из ${o.l}.\nПри таком темпе месяц закончится на ${o.j}.`, over: o => `🚨 <b>Бюджет превышен</b>\n${o.n}: за ${o.m} потрачено ${o.s}, лимит ${o.l}.` },
  uz: { all: 'Butun avtopark', warn: o => `⚠️ <b>Byudjet</b>\n${o.n}: ${o.m} byudjetining ${o.p}% ishlatildi — ${o.s} / ${o.l}.\nShu sur’atda oy ${o.j} bilan tugaydi.`, over: o => `🚨 <b>Byudjet oshib ketdi</b>\n${o.n}: ${o.m} oyida ${o.s} sarflandi, limit ${o.l}.` },
};
async function tickBudget(X, DB, S, n, st) {
  if (!S.budget || !Object.keys(S.budget).length || Date.now() - (X.budAt || 0) < 15 * 60e3) return false;
  X.budAt = Date.now();
  const ym = n.date.slice(0, 7), usd = v => '$' + Math.round(+v || 0).toLocaleString('en-US'); let dirty = false, owners = null;
  st.bud = st.bud || {};
  for (const k of Object.keys(st.bud)) if (!k.startsWith(ym + '|')) { delete st.bud[k]; dirty = true; }   // last month's marks
  for (const b of AN.budgets(DB, S, n.date)) {
    if (b.level !== 'warn' && b.level !== 'over') continue;
    const key = ym + '|' + b.key, done = st.bud[key] || ''; if (done === 'over' || (done === 'warn' && b.level === 'warn')) continue;
    const comp = b.co ? (S.comps || []).find(c => c.id === b.co) : null; if (b.co && !comp) continue;
    const L = BUD[langOf(S, comp)] || BUD.en, o = { n: esc(comp ? comp.n : L.all), p: b.pct, m: ym, s: usd(b.spent), l: usd(b.limit), j: usd(b.proj) };
    owners = owners || await ownerChats(X); const chats = comp && comp.mgr ? [String(comp.mgr)] : owners;
    st.bud[key] = b.level; dirty = true;
    for (const ch of chats) { try { await send(X, ch, L[b.level](o)); } catch (e) { console.error('tg budget', e.message); } }
  }
  return dirty;
}
// Issues → Fuel → "Send to the driver group": one low-fuel message into the truck's own driver group, sent because a person pressed the button (the bot never does it by itself unless Settings → Telegram lets it)
async function sendFuel(ws, truckId, v) {
  const X = await botFor(ws); if (!enabled(X) || !D) return { ok: false, error: 'bot_off' };
  const { DB, S } = await D.loadAll(ws), tr = (DB.trucks || []).find(t => t.id === truckId);
  if (!tr) return { ok: false, error: 'none' };
  if (!tr.tg) return { ok: false, error: 'no_group' };
  const comp = (S.comps || []).find(c => c.id === tr.company) || null, r = await send(X, String(tr.tg), FLOW.T(langOf(S, comp), 'lowFuel', esc(tr.num), Math.round(+v)));
  return r && r.ok ? { ok: true } : { ok: false, error: 'failed' };
}
// "Send me a preview": this person's own private chat gets the report of every company they can see
async function weeklyNow(ws, userId) {
  const X = await botFor(ws); if (!enabled(X) || !D) return { ok: false, error: 'bot_off' };
  const chats = (await D.q('SELECT chat_id FROM tg_chats WHERE user_id=$1', [userId])).rows.map(r => r.chat_id); if (!chats.length) return { ok: false, error: 'not_linked' };
  const { DB, S } = await D.loadAll(ws), u = (await D.q('SELECT * FROM users WHERE id=$1', [userId])).rows[0], A = u ? D.allowedOf(u) : null, today = nowIn((S.tg || {}).tz).date, x = await reportCtx(X, S, DB);
  const comps = (S.comps || []).filter(c => !A || A.has(c.id)); let sent = 0;
  for (const c of comps) for (const ch of chats) { const r = await send(X, ch, weeklyText(S, DB, today, c, x)); if (r && r.ok) sent++; }
  return { ok: sent > 0, error: sent > 0 ? null : comps.length ? 'failed' : 'no_company', sent };
}
// one company's monthly PDF: { buf, name }. co = a company id, or '' for all companies together (only for people who see every company)
async function statusChanges(ws, fromMs, only) {   // every truck status change saved through the site since fromMs (of one truck when `only` is given), read from the audit log: Map(truckId → [{ at, from, to }])
  const out = new Map();
  try {
    const r = only ? await D.q("SELECT at, detail->'chg' AS chg FROM audit WHERE ws=$1 AND action='sync' AND at >= $2 AND detail->'chg' ? $3", [ws, new Date(fromMs).toISOString(), 'trucks/' + only]) : await D.q("SELECT at, detail->'chg' AS chg FROM audit WHERE ws=$1 AND action='sync' AND at >= $2 AND detail ? 'chg'", [ws, new Date(fromMs).toISOString()]);
    for (const row of r.rows) for (const [k, v] of Object.entries(row.chg || {})) {
      if (!k.startsWith('trucks/') || !Array.isArray(v)) continue; const c = v.find(z => Array.isArray(z) && z[0] === 'status'); if (!c) continue;
      const id = k.slice(7), L = out.get(id) || []; L.push({ at: +new Date(row.at), from: c[1], to: c[2] }); out.set(id, L);
    }
  } catch (e) { console.error('tg status history', e.message); }
  return out;
}
async function monthlyPdf(ws, ym, co, A, lang) {
  const { DB, S } = await D.loadAll(ws), X = await botFor(ws), g = S.tg || {}, today = nowIn(g.tz).date, scoped = A ? D.scopeState(DB, A) : DB, x = await reportCtx(X, S, scoped);
  x.changes = await statusChanges(ws, RP.U(RP.monthRange(ym).from));
  const m = RP.monthly(scoped, S, ym, today, co || '', x), comp = (S.comps || []).find(c => c.id === co);
  return { buf: MO.build(m, { lang: lang || langOf(S, comp || null), today }), name: MO.fileName(m, co ? (comp && comp.n) || co : 'all'), ym };
}
const MON_CAP = (ym, name) => `📊 <b>${esc(name)}</b> — ${esc(RP.monthName(ym))}\nMonthly fleet report (PDF).`;
async function tickMonthly(X, DB, S, n, st) {
  const g = S.tg || {};
  if (!g.moRep || n.h < DIGEST_HOUR || n.h >= 20 || n.date.slice(8, 10) !== '01' || st.monthly === n.date) return false;
  const chats = await ownerChats(X); st.monthly = n.date;   // once per month, even when nobody is linked
  if (!chats.length) return true;
  const ym = RP.prevMonth(n.date).ym;
  for (const c of S.comps || []) {
    try { const r = await monthlyPdf(X.ws, ym, c.id, null, langOf(S, c)); for (const ch of chats) await sendBuf(X, ch, r.buf, r.name, MON_CAP(ym, c.n || ''), 'application/pdf'); } catch (e) { console.error('tg monthly', e.message); }
  }
  return true;
}
// "Send me this month's PDF": to this person's own private chat
async function monthlyNow(ws, userId, ym, co) {
  const X = await botFor(ws); if (!enabled(X) || !D) return { ok: false, error: 'bot_off' };
  const chats = (await D.q('SELECT chat_id FROM tg_chats WHERE user_id=$1', [userId])).rows.map(r => r.chat_id); if (!chats.length) return { ok: false, error: 'not_linked' };
  const u = (await D.q('SELECT * FROM users WHERE id=$1', [userId])).rows[0], A = u ? D.allowedOf(u) : null, r = await monthlyPdf(ws, ym, co, A), { S } = await D.loadAll(ws), comp = (S.comps || []).find(c => c.id === co);
  let sent = 0; for (const ch of chats) { const z = await sendBuf(X, ch, r.buf, r.name, MON_CAP(ym, comp ? comp.n : 'All companies'), 'application/pdf'); if (z && z.ok) sent++; }
  return { ok: sent > 0, error: sent > 0 ? null : 'failed', sent };
}

/* ---------- a dash-cam clip to one person's own Telegram (the private chat they linked with the code on the site) ---------- */
// A bot may send a file of up to 50 MB, so the caller cuts a bigger clip into parts first (no re-encode). Nothing here ever goes to a group.
async function videoReady(ws, userId) {   // is there a bot, and is this person's Telegram linked?
  const X = await botFor(ws); if (!enabled(X) || !D) return { ok: false, error: 'bot_off' };
  const rows = (await D.q('SELECT chat_id FROM tg_chats WHERE user_id=$1', [userId])).rows; if (!rows.length) return { ok: false, error: 'not_linked' };
  return { ok: true, chats: rows.map(r => String(r.chat_id)) };
}
const fileBlob = (p, type) => { const fs = require('fs'); return typeof fs.openAsBlob === 'function' ? fs.openAsBlob(p, { type }) : Promise.resolve(new Blob([fs.readFileSync(p)], { type })); };   // a file on disk as a Blob that is read while it is sent (not all in memory)
async function sendVideoFile(X, chat, f, caption) {   // one video from disk, sent as a video (it plays in the chat)
  if (!X || !X.token) return { ok: false, description: 'no token' };
  if (STAGING) return MUTE('sendVideo');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = new FormData(); fd.append('chat_id', String(chat)); if (caption) { fd.append('caption', String(caption).slice(0, 1000)); fd.append('parse_mode', 'HTML'); }
      fd.append('supports_streaming', 'true'); if (f.w && f.h) { fd.append('width', String(f.w)); fd.append('height', String(f.h)); } if (f.dur) fd.append('duration', String(Math.max(1, Math.round(f.dur))));
      fd.append('video', await fileBlob(f.path, 'video/mp4'), f.name || 'video.mp4');
      const r = await fetch(`https://api.telegram.org/bot${X.token}/sendVideo`, { method: 'POST', body: fd, signal: AbortSignal.timeout(300000) }), j = await r.json();
      if (!j.ok && j.error_code === 429 && attempt === 0) { await new Promise(z => setTimeout(z, Math.min(30, (j.parameters && +j.parameters.retry_after) || 5) * 1000)); continue; }   // Telegram says "wait": once more after that
      return j;
    } catch (e) { return { ok: false, description: 'upload: ' + e.message }; }
  }
  return { ok: false, description: 'too many requests' };
}
const videoErr = r => { const d = String((r && r.description) || ''); return /blocked|initiate|deactivated|chat not found|kicked/i.test(d) ? 'blocked' : (r && r.error_code === 413) || /too (big|large)/i.test(d) ? 'toobig' : 'failed'; };
// files: [{ path, name, w, h, dur }] in order; cap(k, n) → the caption (HTML) of file k of n. → { ok, error, sent (chats), to (who got it: @username or first name), bytes }
async function videoNow(ws, userId, files, cap) {
  const rd = await videoReady(ws, userId); if (!rd.ok) return { ok: false, error: rd.error };
  const X = await botFor(ws), fs = require('fs'); let to = null, bytes = 0, done = 0, err = null;
  for (const chat of rd.chats) {
    let all = true;
    for (let k = 0; k < files.length; k++) {
      const r = await sendVideoFile(X, chat, files[k], cap ? cap(k, files.length) : '');
      if (r && r.ok) { try { bytes += fs.statSync(files[k].path).size; } catch { } const c = r.result && r.result.chat; if (!to && c) to = c.username ? '@' + c.username : c.first_name || null; }
      else { all = false; err = videoErr(r); console.error('tg video', (r && r.description) || 'no answer'); break; }
    }
    if (all) done++;
  }
  return { ok: done > 0, error: done > 0 ? null : err || 'failed', sent: done, to, bytes };
}

/* ---------- the weekly PTI report (PTI stickers & schedule): Sunday at the set time, the week that just ended.
   Every row of "Weekly PTI report" is one report: all companies together, or one company on its own, to its own group (and topic). ---------- */
const prevWeek = X => new Date(Date.parse(X.pti.weekOf(nowIn(null).date) + 'T12:00:00Z') - 7 * 864e5).toISOString().slice(0, 10);
const PRBUSY = new Set();   // workspaces whose weekly reports are being posted right now: a long run (see the pauses below) is never started a second time
const nap = ms => new Promise(z => setTimeout(z, ms));
// Telegram lets a group take about 20 messages a minute: when it answers "too many requests", wait as long as it says (30 s at most) and try once more
const patient = async fn => { let r = await fn(); if (r && !r.ok && r.error_code === 429) { await nap(Math.min(30, (r.parameters && +r.parameters.retry_after) || 5) * 1000); r = await fn(); } return r; };
// posts the report of each row in L: the text, then the PDF, both into the row's group / topic. A company is worked out once however many rows use it; the same
// company to the same place twice is sent once; two reports to the same group are PTI_REP_GAP_MS apart (Telegram's limit). onRow(answer) is called as soon as a row is done.
// One answer per row: { id, ok, error } (textSent: the text went out but the PDF did not) or { id, ok: true, skipped: 'no_units' | 'dup' } (no unit in PTI / sent already by another row)
async function ptiRepRun(X, wk, L, onRow) {
  const PR = require('./ptirep'), cache = new Map(), seen = new Map(), lastAt = new Map(), gap = +(process.env.PTI_REP_GAP_MS ?? 4000), out = [];
  const done = async r => { out.push(r); if (onRow) await onRow(r); };
  for (const t of L) {
    const k = [t.co, t.grp, t.topic || ''].join('|');
    if (seen.has(k)) { const p = seen.get(k); await done(p.ok ? { id: t.id, ok: true, skipped: p.skipped || 'dup' } : { id: t.id, ok: false, error: p.error }); continue; }
    let r;
    try {
      let rep = cache.get(t.co); if (!rep) { rep = await X.pti.weekReport(wk, t.co === 'all' ? '' : t.co); cache.set(t.co, rep); }
      if (t.co !== 'all' && !rep.cos.length) r = { ok: true, skipped: 'no_units' };
      else {
        const th = t.topic && /^\d{1,12}$/.test(String(t.topic)) ? +t.topic : 0, chat = String(t.grp);
        if (lastAt.has(chat)) { const w = lastAt.get(chat) + gap - Date.now(); if (w > 0) await nap(w); }
        let text = !!t.skipText;   // skipText: the text of this report went out on an earlier try, only the PDF is missing
        if (!text) { const r1 = await patient(() => send(X, chat, PR.text(rep, esc), th ? { message_thread_id: th } : {})); if (r1 && r1.ok) text = true; else r = { ok: false, error: (r1 && r1.description) || 'failed' }; }
        if (text) { const buf = PR.build(rep), r2 = await patient(() => sendBuf(X, chat, buf, PR.fileName(rep), '', 'application/pdf', th || undefined)); r = r2 && r2.ok ? { ok: true } : { ok: false, error: (r2 && r2.description) || 'failed', textSent: true }; }
        lastAt.set(chat, Date.now());
      }
    } catch (e) { r = { ok: false, error: e.message }; }
    seen.set(k, r); await done({ id: t.id, ...r });
  }
  return out;
}
// only: the id of one row (sent whether it is switched on or not) / nothing = every row that is switched on
async function ptiRepPost(X, S, wk, only) {
  if (!X.pti) return { ok: false, error: 'pti_off' };
  const all = require('./ptirep').targets(S.tg || {}), L = only ? all.filter(t => t.id === only) : all.filter(t => t.on);
  if (!L.length) return { ok: false, error: 'no_group' };
  if (PRBUSY.has(X.ws)) return { ok: false, error: 'busy' };
  PRBUSY.add(X.ws);
  try {
    const results = await ptiRepRun(X, wk, L), bad = results.find(r => !r.ok), sent = results.filter(r => r.ok && !r.skipped).length;
    return bad ? { ok: false, error: bad.error, sent, results, wk } : sent ? { ok: true, sent, results, wk } : { ok: false, error: 'no_units', sent, results, wk };
  } finally { PRBUSY.delete(X.ws); }
}
// state per row in the kv "tg_state": st.ptiRepT[id] = { d: the Sunday it is settled, dd: the Sunday of the last try, n: tries, at: when, tx: the Sunday its text went out (only the PDF is missing) }
async function tickPtiRep(X, DB, S, n, st) {
  const g = S.tg || {}; if (!g.ptiRepOn || !X.pti) return false;
  const L = require('./ptirep').targets(g).filter(t => t.on); if (!L.length) return false;
  if (new Date(n.date + 'T12:00:00Z').getUTCDay() !== 0 || n.hm < (g.ptiRepTime || '09:00')) return false;   // Sundays only, at or after the set time
  if (PRBUSY.has(X.ws)) return false;   // the run of the last minute is still going
  const T = st.ptiRepT = st.ptiRepT || {}, now = Date.now();
  const due = L.filter(t => { const s = T[t.id] || {}; return s.d !== n.date && !(t.id === 'all' && st.ptiRep === n.date) && !(s.at && s.dd === n.date && now - s.at < 10 * 60e3); }).map(t => ({ ...t, skipText: (T[t.id] || {}).tx === n.date }));   // a failed try is repeated 10 minutes later, three times at most
  if (!due.length) return false;
  const wk = new Date(Date.parse(n.date + 'T12:00:00Z') - 7 * 864e5).toISOString().slice(0, 10);
  const note = async r => {   // each report is written down as soon as it is done, so a slow run or a restart never posts it twice
    const s = T[r.id] = T[r.id] || {};
    s.n = (s.dd === n.date ? s.n || 0 : 0) + 1; s.dd = n.date; s.at = Date.now(); if (r.textSent) s.tx = n.date;
    if (r.ok || s.n >= 3) { s.d = n.date; if (r.id === 'all') st.ptiRep = n.date; }
    if (!r.ok) console.error('tg pti report', r.error);
    try { await putState(X, st); } catch (e) { console.error('tg pti state', e.message); }
  };
  PRBUSY.add(X.ws);
  try { await ptiRepRun(X, wk, due, note); } finally { PRBUSY.delete(X.ws); }
  return true;
}
// "Send last week's report now" from the site: every row that is on, or the one row
async function ptiRepNow(ws, id) {
  const X = await botFor(ws); if (!enabled(X) || !D) return { ok: false, error: 'bot_off' };
  const { S } = await D.loadAll(ws); if (!X.pti) return { ok: false, error: 'pti_off' };
  return ptiRepPost(X, S, prevWeek(X), id || undefined);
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
    for (const t of (g.times || [])) { const key = 'w:' + t; if (n.hm === t && st[key] !== n.date) { st[key] = n.date; dirty = true; await shiftList(X, DB, S); } }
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
    try { if (await tickIssueReminders(X, DB, S, n, st)) dirty = true; } catch (er) { console.error('tg issue reminders', er.message); }
    try { if (await tickDocReminders(X, DB, S, n, st)) dirty = true; } catch (er) { console.error('tg doc reminders', er.message); }
    try { if (await tickWatch(X, DB, S, n, st)) dirty = true; } catch (er) { console.error('tg watch', er.message); }
    try { if (await tickWeekly(X, DB, S, n, st)) dirty = true; } catch (er) { console.error('tg weekly', er.message); }
    try { if (await tickMonthly(X, DB, S, n, st)) dirty = true; } catch (er) { console.error('tg monthly', er.message); }
    try { if (await tickPtiRep(X, DB, S, n, st)) dirty = true; } catch (er) { console.error('tg pti report', er.message); }
    try { if (await tickBudget(X, DB, S, n, st)) dirty = true; } catch (er) { console.error('tg budget', er.message); }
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
  const bound = { send: (c, h, e) => send(X, c, h, e), sendWorkersList: async (S, DB) => { const r = await sendIssueList(X, DB, S, { scope: 'all', to: 'work', only: 'open' }, siteBase(), null); return r.ok ? { ok: true, none: !!r.none } : { ok: false, description: r.error === 'no_work' ? 'no workers group set' : String(r.error || 'failed') }; }, /* the assistant's "post the list": the same list as the send times */ notifyNewIssues: iss => notifyNewIssues(iss, X), notifyNewInvoices: (inv, base) => notifyNewInvoices(inv, base, X), notifyPendingInvoices: (inv, base) => notifyPendingInvoices(inv, base, X), compute, nowIn };
  X.ai = require('./ai').make(D, X.ws, bound);
  X.pti = require('./pti').make({ D, ws: X.ws, api: (m, b) => api(X, m, b), apiForm: (m, f, fl) => apiForm(X, m, f, fl), send: (c, h, e) => send(X, c, h, e), linkedUser: c => linkedUser(X, c), nowIn, esc, dataDir: D.dataDir, notifyIssues: iss => notifyNewIssues(iss, X), statusChanges: from => statusChanges(X.ws, from),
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
  SITE = String(baseUrl || '').replace(/\/$/, '');
  D = deps; D.TG = module.exports; loadSite(); wire(MAIN); D.ai = MAIN.ai; D.pti = MAIN.pti;   // D.ai/D.pti kept pointing at the main bot for any legacy reference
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
  enabled, STAGING, truckCode, init, verify, handleUpdate, setWebhook, info, me, chatCheck,
  send: (chat, html, extra) => send(MAIN, chat, html, extra), api: (m, b) => api(MAIN, m, b), sendTo: send, apiTo: api,
  sendParkList, sendIssueList, issShort, learnSite, siteBase, tick, tickBot, handleCallback, notifyNewIssues, notifyNewInvoices, notifyPendingInvoices, updateInvoice, linkCode, compute, alertsText, nowIn,
  videoReady, videoNow, backupNow, weeklyBackup, backupDue, planState, issueCompany, statusChanges, weeklyNow, sendFuel, monthlyNow, monthlyPdf, tickWeekly, tickMonthly, tickBudget, reportCtx, weeklyText, ptiRepNow, tickPtiRep, ptiRepPost
};
