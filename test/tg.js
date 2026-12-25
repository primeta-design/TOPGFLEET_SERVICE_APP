'use strict';
// Telegram bot test with a fake Telegram API (no network).
const path = require('path'), fs = require('fs'), os = require('os'), http = require('http');
const EP = require('embedded-postgres').default;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfpg2-')); try { fs.chmodSync(dir, 0o777); if (process.getuid() === 0) require('child_process').execSync('chown -R postgres ' + dir); } catch {}
const SENT = []; const AIREQ = []; const realFetch = global.fetch;
global.fetch = async (u, o) => { if (String(u).startsWith('https://api.telegram.org/file/bot')) return { ok: true, arrayBuffer: async () => Buffer.from(/\.pdf$/.test(u) ? '%PDF-1.4 test invoice' : 'xx') }; if (String(u).startsWith('https://api.telegram.org/bot')) { const m = String(u).split('/').pop(); let b = {}; if (o && typeof o.body === 'string') b = JSON.parse(o.body); else if (o && o.body instanceof FormData) { const fd = o.body; b = { form: true, chat_id: fd.get('chat_id'), caption: fd.get('caption'), media: fd.get('media') ? JSON.parse(fd.get('media')) : null, files: [...fd.entries()].filter(([k, v]) => typeof v === 'object').map(([k, v]) => v.name) }; } SENT.push({ m, b }); return { json: async () => m === 'getMe' ? { ok: true, result: { username: 'testbot', id: 7 } } : m === 'getWebhookInfo' ? { ok: true, result: { url: 'https://x/tg/hook' } } : m === 'getFile' ? { ok: true, result: { file_path: 'documents/file_1.pdf' } } : m === 'getChat' ? (b.chat_id === '-100404' ? { ok: false, error_code: 400, description: 'Bad Request: chat not found' } : { ok: true, result: { id: +b.chat_id, type: 'supergroup' } }) : m === 'getChatMember' ? { ok: true, result: { status: b.chat_id === '-100405' ? 'left' : 'member', user: { id: b.user_id } } } : { ok: true, result: m === 'sendMediaGroup' ? [{ message_id: 555 }, { message_id: 556 }] : { message_id: 555 } } }; } if (String(u).startsWith('https://nominatim.openstreetmap.org/')) return { ok: true, json: async () => [{ lat: '32.78', lon: '-96.8', display_name: 'Dallas, TX' }] }; if (String(u).startsWith('https://router.project-osrm.org/')) return { ok: true, json: async () => ({ routes: [{ distance: 160934, duration: 5400 }] }) }; if (String(u).startsWith('https://api.anthropic.com/')) { const b = JSON.parse(o.body); AIREQ.push({ key: o.headers['x-api-key'], b }); const last = b.messages[b.messages.length - 1]; let content, stop = 'end_turn';
    if (Array.isArray(last.content) && last.content[0].type === 'tool_result') content = [{ type: 'text', text: 'Done: ' + String(last.content[0].content).slice(0, 60) }];
    else if (/cutoff list/.test(JSON.stringify(last.content)) && !/was cut off/.test(JSON.stringify(last.content))) { content = [{ type: 'tool_use', id: 'tuX', name: 'save_records', input: { items: [] } }]; stop = 'max_tokens'; }
    else if (/cutoff list/.test(JSON.stringify(last.content))) { content = [{ type: 'tool_use', id: 'tuY', name: 'save_records', input: { items: [{ coll: 'trailers', data: { num: 'CUT-1', company: 'c1', type: 'dry' } }] } }]; stop = 'tool_use'; }
    else if (/bulk trailers/.test(JSON.stringify(last.content))) { content = [{ type: 'tool_use', id: 'tu9', name: 'save_records', input: { items: ['27V442', '26V519', '27V123'].map(n => ({ coll: 'trailers', data: { num: n, company: 'c1', type: 'dry' } })) } }]; stop = 'tool_use'; }
    else if (/rename/.test(last.content)) { content = [{ type: 'tool_use', id: 'tu2', name: 'save_record', input: { coll: 'trucks', id: 't1', data: { notes: 'by ai' } } }]; stop = 'tool_use'; }
    else if (/trucks/.test(last.content)) { content = [{ type: 'tool_use', id: 'tu1', name: 'list_records', input: { coll: 'trucks' } }]; stop = 'tool_use'; }
    else content = [{ type: 'text', text: 'Hello owner' }];
    return { ok: true, status: 200, json: async () => ({ content, stop_reason: stop, usage: { input_tokens: 1000, output_tokens: 100 } }) }; }
  return realFetch(u, o); };
(async () => {
  const pg = new EP({ databaseDir: dir, user: 'tf', password: 'tf', port: 54331, persistent: false });
  await pg.initialise(); await pg.start(); await pg.createDatabase('tf');
  Object.assign(process.env, { DATABASE_URL: 'postgres://tf:tf@localhost:54331/tf', APP_SECRET: 'y'.repeat(40), RATE_LOGIN_MAX: '1000', ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'Correct-Horse-9!', DATA_DIR: path.join(os.tmpdir(), 'tff2-' + process.pid), TELEGRAM_BOT_TOKEN: '123:TESTTOKEN', TELEGRAM_WEBHOOK_SECRET: 'hooksecret-hooksecret-1234567890' });
  const { app, bootstrap } = require('../server.js'); await bootstrap();
  const srv = app.listen(0), port = srv.address().port; let jar = '', n = 0; const errs = [];
  const call = (method, url, body, h = {}) => new Promise(r => { const data = body === undefined ? null : JSON.stringify(body);
    const rq = http.request({ port, method, path: url, headers: { Host: 'localhost:' + port, 'X-Requested-With': 'tf', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(jar ? { Cookie: 'tf_sid=' + jar } : {}), ...h } }, res => { let b = ''; res.on('data', d => b += d); res.on('end', () => { const sc = res.headers['set-cookie']; if (sc) { const m = /tf_sid=([^;]*)/.exec(sc[0]); if (m) jar = m[1]; } let j; try { j = JSON.parse(b); } catch {} r({ s: res.statusCode, j }); }); }); if (data) rq.write(data); rq.end(); });
  const ok = (c, m) => { n++; if (!c) { errs.push(m); console.log('  FAIL', m); } };
  const sleep = ms => new Promise(z => setTimeout(z, ms));
  const hook = (text, chat = 555, type = 'private', secret = 'hooksecret-hooksecret-1234567890', from) => call('POST', '/tg/hook', { update_id: 1, message: { text, chat: { id: chat, type }, from: { id: from === undefined ? 555 : from } } }, secret === null ? {} : { 'X-Telegram-Bot-Api-Secret-Token': secret });
  const last = () => SENT.filter(x => x.m === 'sendMessage').pop();
  let r = await call('POST', '/api/login', { email: 'boss@example.com', password: 'Correct-Horse-9!' }); ok(r.s === 200, 'admin login');
  r = await call('GET', '/api/tg/info'); ok(r.s === 200 && r.j.enabled && r.j.bot === 'testbot' && r.j.linked === false, 'info: bot enabled, not linked');
  ok(!SENT.some(x => /^(send|edit|forward|copy)/.test(x.m)), 'starting the server (a deploy) posts nothing to Telegram');
  const today = new Date().toISOString().slice(0, 10);
  r = await call('POST', '/api/sync', { kv: { prio: [{ id: 'p1', n: 'High' }, { id: 'p2', n: 'Medium' }, { id: 'p3', n: 'Low' }], stat: [{ id: 's1', n: 'Active', w: true }, { id: 's2', n: 'At shop', w: false }], tg: { work: '-100888', topic: '', times: [], tz: 'America/Chicago' }, comps: [{ id: 'cM', n: 'Main', c: '#000', inv: '-100999', mgr: '-100777' }] }, upserts: [{ c: 'trucks', id: 't1', d: { num: '4382', status: 's2', miles: 1000, company: 'cM' } }, { c: 'trucks', id: 't2', d: { num: '4391', status: 's1', miles: 5, company: 'cM' } }, { c: 'issues', id: 'i1', d: { title: '4382 brakes', desc: 'squealing', pr: 'p1', status: 'open' } }, { c: 'docs', id: 'd1', d: { kind: 'truck', uid: 't2', title: 'Registration', exp: '2020-01-01' } }] }); ok(r.s === 200, 'seed data');
  // webhook security
  r = await hook('/help', 555, 'private', null); ok(r.s === 403, 'webhook without secret refused');
  r = await hook('/help', 555, 'private', 'wrong'); ok(r.s === 403, 'webhook with wrong secret refused');
  await sleep(500); SENT.length = 0; r = await hook('/status'); await sleep(500); ok(r.s === 200 && SENT.length === 0, 'unlinked chat gets NO reply');
  r = await hook('hello bot'); await sleep(300); ok(SENT.length === 0, 'unlinked free text gets NO reply');
  SENT.length = 0; r = await hook('/chatid', 999, 'group', undefined, 777); await sleep(200); ok(SENT.length === 0, '/chatid from a stranger gets no reply');
  // link
  r = await call('POST', '/api/tg/code'); ok(r.s === 200 && /^[A-Z2-9]{8}$/.test(r.j.code) && r.j.link.includes('testbot?start=' + r.j.code), 'link code issued');
  const code = r.j.code;
  SENT.length = 0; await hook('/start WRONGCODE'); await sleep(200); ok(SENT.length === 0, 'bad code from an unlinked person: silence');
  await hook('/start ' + code); await sleep(300); ok(/Linked to/.test(last().b.text), 'valid code links the chat');
  await hook('/start ' + code); await sleep(200); ok(/wrong or expired/.test(last().b.text), 'code is single-use (owner is told)');
  await hook('/chatid', 999, 'group'); await sleep(200); ok(/999/.test(last().b.text), 'owner can /chatid in a group');
  r = await call('GET', '/api/tg/info'); ok(r.j.linked === true, 'info shows linked');
  // AI assistant (owner only)
  SENT.length = 0; await hook('how many trucks'); await sleep(400); ok(/ANTHROPIC_API_KEY/.test(last().b.text) && AIREQ.length === 0, 'without a key the owner is told how to switch the AI on');
  process.env.ANTHROPIC_API_KEY = 'sk-test'; SENT.length = 0;
  await hook('how many trucks do I have'); await sleep(900); ok(AIREQ.length === 2 && AIREQ[0].key === 'sk-test' && AIREQ[0].b.tools.length >= 8 && /owner of TOPGFLEET/.test(AIREQ[0].b.system) && /4382/.test(JSON.stringify(AIREQ[1].b.messages)) && /^Done: /.test(last().b.text), 'free text goes to the AI, tool result is fed back, answer is sent');
  { const n0 = AIREQ.length; SENT.length = 0;
    await call('POST', '/tg/hook', { update_id: 91, message: { caption: 'what is this?', document: { file_id: 'F1', file_name: 'inv.pdf', mime_type: 'application/pdf', file_size: 1000 }, chat: { id: 555, type: 'private' }, from: { id: 555 } } }, { 'X-Telegram-Bot-Api-Secret-Token': 'hooksecret-hooksecret-1234567890' }); await sleep(600);
    const rq = AIREQ[n0], lm = rq && rq.b.messages[rq.b.messages.length - 1];
    ok(lm && Array.isArray(lm.content) && lm.content[0].type === 'document' && lm.content[0].source.media_type === 'application/pdf' && /what is this\?/.test(lm.content[1].text) && /file id/.test(lm.content[1].text), 'a PDF sent to the bot is read by the AI (and kept on the site)');
    SENT.length = 0; await call('POST', '/tg/hook', { update_id: 92, message: { document: { file_id: 'F2', file_name: 'list.docx', file_size: 1000 }, chat: { id: 555, type: 'private' }, from: { id: 555 } } }, { 'X-Telegram-Bot-Api-Secret-Token': 'hooksecret-hooksecret-1234567890' }); await sleep(300);
    ok(SENT.some(x => x.m === 'sendMessage' && /cannot open/.test(x.b.text)), 'a Word file: the bot says to send PDF or a photo instead of staying silent'); }
  SENT.length = 0; await hook('bulk trailers please'); await sleep(800);
  { const st = (await call('GET', '/api/state')).j, T = ((st.DB || {}).trailers || []).filter(x => ['27V442', '26V519', '27V123'].includes(x.num)); ok(T.length === 3 && SENT.some(x => x.m === 'sendMessage' && /Done: .*"saved":3/.test(x.b.text)), 'a list is added in one go (save_records)'); }
  SENT.length = 0; await hook('cutoff list please'); await sleep(800);
  { const st = (await call('GET', '/api/state')).j; ok(((st.DB || {}).trailers || []).some(x => x.num === 'CUT-1') && SENT.some(x => x.m === 'sendMessage' && /Done:/.test(x.b.text)), 'a reply cut off half-way is asked again in smaller pieces, not given up'); }
  SENT.length = 0; await call('POST', '/tg/hook', { update_id: 93, message: { sticker: { file_id: 'S' }, chat: { id: 555, type: 'private' }, from: { id: 555 } } }, { 'X-Telegram-Bot-Api-Secret-Token': 'hooksecret-hooksecret-1234567890' }); await sleep(200);
  ok(SENT.some(x => x.m === 'sendMessage' && /could not read that message/.test(x.b.text) && /sticker/.test(x.b.text)), 'something the bot cannot read gets an answer, not silence');
  SENT.length = 0; await call('POST', '/tg/hook', { update_id: 94, message: { sticker: { file_id: 'S' }, chat: { id: 9191, type: 'private' }, from: { id: 9191 } } }, { 'X-Telegram-Bot-Api-Secret-Token': 'hooksecret-hooksecret-1234567890' }); await sleep(200);
  ok(!SENT.some(x => x.m === 'sendMessage'), 'strangers still get no reply');
  AIREQ.length = 0; await hook('rename note on 4382'); await sleep(900); r = await call('GET', '/api/state'); ok(r.j.DB.trucks.find(x => x.id === 't1').notes === 'by ai', 'AI tool call changed the record on the site');
  AIREQ.length = 0; await hook('hi again'); await sleep(600); ok(AIREQ.length === 1 && AIREQ[0].b.messages.length >= 3, 'conversation memory is kept');
  await hook('/new'); await sleep(200); AIREQ.length = 0; await hook('hi'); await sleep(500); ok(AIREQ[0].b.messages.length === 1, '/new clears the memory');
  SENT.length = 0; AIREQ.length = 0; await hook('how many trucks', 556, 'private', undefined, 556); await sleep(400); ok(SENT.length === 0 && AIREQ.length === 0, 'stranger gets nothing and costs no AI call');
  // commands
  await hook('/status'); await sleep(300); ok(/Trucks: 2/.test(last().b.text) && /At shop/.test(last().b.text), '/status lists trucks by status');
  await hook('/alerts'); await sleep(300); const al = last().b.text; ok(/4391: Registration/.test(al) && /4382: At shop/.test(al) && /brakes/.test(al), '/alerts shows expired doc, can’t-work truck, High issue');
  await hook('/digest off'); await sleep(200); r = await call('GET', '/api/tg/info'); ok(r.j.digest === false, '/digest off stored');
  // group commands only for configured groups
  await hook('/alerts', 4242, 'group'); await sleep(200); ok(/not configured/.test(last().b.text), 'unknown group refused');
  SENT.length = 0; await hook('/alerts', -100777, 'supergroup', undefined, 888); await sleep(200); ok(SENT.length === 0, 'non-owner in a configured group: no reply');
  await hook('/alerts', -100777, 'supergroup'); await sleep(300); ok(/Alerts/.test(last().b.text) && String(last().b.chat_id) === '-100777', 'configured managers group gets alerts');
  // new High issue pings managers group
  SENT.length = 0; await call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i2', d: { title: '4391 no lights', pr: 'p1', status: 'open' } }, { c: 'issues', id: 'i3', d: { title: 'wiper', pr: 'p3', status: 'open' } }] }); await sleep(500);
  const hot = SENT.filter(x => x.m === 'sendMessage' && x.b.chat_id === '-100777'); ok(hot.length === 1 && /no lights/.test(hot[0].b.text) && !/wiper/.test(hot[0].b.text), 'new High issue pings the managers chat of ITS company (Low one does not)');
  SENT.length = 0; await call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i2', d: { title: '4391 no lights', pr: 'p1', status: 'open', desc: 'edit' } }] }); await sleep(300); ok(SENT.filter(x => x.m === 'sendMessage').length === 0, 'editing an issue does not ping again');
  // new invoice goes to the invoice group
  r = await call('POST', '/api/sync', { kv: { tg: { work: '-100888', topic: '', times: [], tz: 'America/Chicago' } } }); ok(r.s === 200, 'set telegram settings');
  // ---- parking lists to the workers group + schedule + trailer statuses ----
  { const D1 = d => { const c = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }), t0 = new Date(c + 'T12:00:00Z'); t0.setUTCDate(t0.getUTCDate() + d); return t0.toISOString().slice(0, 10); }; // days are counted in the same time zone the test sets for the bot (America/Chicago), not in UTC
    r = await call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: 'pk1', d: { id: 'pk1', num: 'P-1', company: 'c1', status: 's1' } }, { c: 'trailers', id: 'pk2', d: { id: 'pk2', num: 'P-9', company: 'c1', status: 'active' } }, { c: 'trailers', id: 'pk3', d: { id: 'pk3', num: 'P-5', company: 'c1', status: 'active' } },
      { c: 'park', id: 'a1', d: { id: 'a1', kind: 'truck', uid: 'pk1', loc: 'Dallas lot', driver: 'Ali K', phone: '+1555', from: D1(-3), to: D1(1) } }, { c: 'park', id: 'a2', d: { id: 'a2', kind: 'trailer', uid: 'pk2', loc: 'Far yard', from: D1(0), to: D1(9) } }, { c: 'park', id: 'a3', d: { id: 'a3', kind: 'trailer', uid: 'pk3', loc: 'Old yard', from: D1(-9), to: D1(-1) } }] }); ok(r.s === 200, 'parking records saved');
    SENT.length = 0; r = await call('POST', '/api/park/send', { kind: 'due', scope: 'all' }); await sleep(300); let m = last();
    ok(r.s === 200 && r.j.ok && m && m.b.chat_id === '-100888' && /due soon \(2\)/.test(m.b.text) && m.b.text.includes('P-1') && m.b.text.includes('ends tomorrow') && m.b.text.includes('Ali K') && !m.b.text.includes('+1555') && m.b.text.includes('Truck unit:') && m.b.text.includes('Booking days:') && m.b.text.includes('(drop off)') && m.b.text.includes('Location:') && m.b.text.includes('P-5') && m.b.text.includes('overdue by 1 day') && !m.b.text.includes('P-9'), 'due list: ends within 2 days or overdue, goes to the workers group: ' + (m && m.b.text.slice(0, 160)));
    SENT.length = 0; r = await call('POST', '/api/park/send', { kind: 'full', scope: 'all' }); await sleep(300); m = last();
    ok(r.j.ok && m.b.text.includes('full list') && m.b.text.includes('P-9') && m.b.text.includes('Location:</b> Far yard') && m.b.text.includes('P-1'), 'full list has every unit');
    await call('POST', '/api/sync', { upserts: [{ c: 'park', id: 'a4', d: { id: 'a4', kind: 'truck', uid: 'pk1', loc: 'Closed yard', from: D1(-4), to: D1(0), status: 'closed' } }] });
    SENT.length = 0; r = await call('POST', '/api/park/send', { kind: 'full', scope: 'all' }); await sleep(300); ok(!last().b.text.includes('Closed yard'), 'closed parking is left out of the lists');
    SENT.length = 0; r = await call('POST', '/api/park/send', { kind: 'due', scope: 'c1' }); await sleep(300); ok(/P-1/.test(last().b.text), 'company scope keeps its own units');
    SENT.length = 0; r = await call('POST', '/api/park/send', { kind: 'due', scope: 'zzz' }); await sleep(300); ok(/Nothing ends/.test(last().b.text) && !/P-1/.test(last().b.text), 'another company: nothing due');
    r = await call('POST', '/api/park/sched', { kind: 'due', scope: 'all', date: D1(1), time: '08:30', daily: false }); ok(r.s === 200 && r.j.items.length === 1, 'schedule saved');
    const sid = r.j.items[0].id; r = await call('POST', '/api/park/sched', { kind: 'full', scope: 'c1', time: '07:00', daily: true }); ok(r.s === 200 && r.j.items.length === 2, 'daily schedule saved');
    r = await call('POST', '/api/park/sched', { kind: 'due', time: '99:99', date: D1(1) }); ok(r.s === 400, 'bad time refused');
    r = await call('GET', '/api/park/sched'); ok(r.s === 200 && r.j.items.length === 2, 'schedules listed');
    // a schedule that is due fires once and a one-time one disappears
    r = await call('POST', '/api/park/sched', { kind: 'due', scope: 'all', date: D1(-1), time: '00:00', daily: false }); SENT.length = 0;
    const dueId = (await call('GET', '/api/park/sched')).j.items.find(x => x.date === D1(-1)).id;
    await require('../lib/telegram.js').tick(); await sleep(400); r = await call('GET', '/api/park/sched');
    ok(!r.j.items.some(x => x.id === dueId) && SENT.some(x => x.m === 'sendMessage' && /Parking/.test(x.b.text)), 'a due one-time schedule is sent by the minute timer and removed');
    r = await call('DELETE', '/api/park/sched/' + sid); ok(r.s === 200 && !r.j.items.some(x => x.id === sid), 'schedule deleted');
    r = await call('POST', '/api/sync', { kv: { tstat: [{ id: 'active', n: 'Active', c: '#22c55e', ic: 'check' }, { id: 'x1', n: 'Parked', c: '#3b82f6', ic: 'pin' }] } }); ok(r.s === 200, 'owner can edit trailer statuses');
    r = await call('POST', '/api/sync', { kv: { tstat: [] } }); ok(r.s === 400, 'empty status list refused');
    r = await call('POST', '/api/sync', { kv: { stEd: ['u1'] } }); ok(r.s === 200, 'owner can allow people to edit trailer statuses'); }

  SENT.length = 0; await call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'v1', d: { truck: 't1', amt: 150, reason: 'truck', method: 'efs', who: 'sp', sby: 'pct', split: [{ p: 'co', v: 25 }, { p: 'dr', v: 75 }], desc: 'brake pads', num: '77', date: '2026-11-17' } }] }); await sleep(500);
  const iv = SENT.filter(x => x.m === 'sendMessage' && x.b.chat_id === '-100999'); ok(iv.length === 1 && /^Truck: 4382\nTrailer:\nDriver name:\nReason: Truck Issue — brake pads\nAmount: \$150\.00\nPayment method: EFS Money Code\nInvoice number: 77\nResponsible: Split charge \(Company 25%, Driver 75%\)\nDate: 2026-11-17\nLink: <a href="https:\/\/localhost:\d+\/invoices\?id=v1">Open invoice<\/a>$/.test(iv[0].b.text), 'new invoice is posted in the requested format');
  SENT.length = 0; await call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'v1', d: { truck: 't1', amt: 160, reason: 'truck', method: 'efs', who: 'co' } }] }); await sleep(300); ok(SENT.filter(x => x.m === 'sendMessage').length === 0, 'editing an invoice does not post again');
  ok(SENT.some(x => x.m === 'editMessageText' && /Amount: \$160\.00/.test(x.b.text) && /Responsible: Company pays/.test(x.b.text)), 'but the message already in the group is edited to the new text');
  SENT.length = 0; await call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'vP', d: { truck: 't1', trailerT: '5522105', drv: 'Jatavious & Ashley', amt: 60, reason: 'parking', method: 'zelle', who: 'vn', date: '2026-11-27', pfrom: '2026-11-27', pto: '2026-12-01', ploc: 'Yard', pphone: '1', num: 'PPIVX39H' } }] }); await sleep(300);
  { const m = SENT.find(x => x.m === 'sendMessage' && /5522105/.test(x.b.text)); ok(m && /Driver name: Jatavious &amp; Ashley\nReason: parking\nBooked: 11-27-2026 → 12-01-2026\nParking location: Yard\nAmount: \$60\.00\nPayment method: Zelle\nBooking number: PPIVX39H\nResponsible: Vendor pays\nDate: 2026-11-27/.test(m.b.text), 'parking caption: Booked from / to right after the reason, and Booking number instead of Invoice number'); }
  SENT.length = 0; await call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'vQ', d: { co: 'cM', trailerT: '27V123', drv: 'Kossivi', amt: 75, reason: 'parking', vendor: 'SecurPark', method: 'cc', who: 'co', date: '2026-12-10', pfrom: '2026-12-10', pto: '2026-12-18', ploc: '7399 Graham Rd, Fairburn, GA', num: 'BK-77' } }] }); await sleep(300);
  { const m = SENT.find(x => x.m === 'sendMessage' && /27V123/.test(x.b.text)); ok(m && !/Truck:/.test(m.b.text) && /^Trailer: 27V123\nDriver name: Kossivi\nReason: parking\nBooked: 12-10-2026 → 12-18-2026\nParking location: 7399 Graham Rd, Fairburn, GA\nParking operator: SecurPark\nAmount: \$75\.00/.test(m.b.text), 'trailer parking: no "Truck:" line; the parking place and operator are in the message'); }
  { // ---- 2E: a team truck (two drivers) — the invoice message names both drivers
    const co = (await call('GET', '/api/state')).j.DB.trucks.find(x => x.id === 't1').company;
    r = await call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: 'tE1', d: { num: '9191', status: 's1', company: co, team: true } }, { c: 'drivers', id: 'dE1', d: { name: 'Ann Team', truck: 'tE1', duty: 'on' } }, { c: 'drivers', id: 'dE2', d: { name: 'Bo Team', truck: 'tE1', duty: 'on' } }] });
    ok(r.s === 200, '2E: a team truck and its two drivers are saved');
    SENT.length = 0; await call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'vE1', d: { truck: 'tE1', amt: 20, reason: 'truck', method: 'efs', who: 'co', desc: 'wipers', num: 'E1', date: '2026-11-18' } }] }); await sleep(500);
    const m1 = SENT.find(x => x.m === 'sendMessage' && /Truck: 9191/.test(x.b.text)); ok(m1 && /Driver name: Ann Team &amp; Bo Team\n/.test(m1.b.text), '2E: the invoice message of a team truck names both drivers (' + (m1 ? m1.b.text.split('\n')[2] : 'no message') + ')');
    SENT.length = 0; await call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'vE2', d: { truck: 'tE1', drv: 'Cy Visitor', amt: 21, reason: 'truck', method: 'efs', who: 'co', desc: 'mirror', num: 'E2', date: '2026-11-18' } }] }); await sleep(400);
    const m2 = SENT.find(x => x.m === 'sendMessage' && /Truck: 9191/.test(x.b.text)); ok(m2 && /Driver name: Cy Visitor\n/.test(m2.b.text), '2E: a driver typed on the invoice is still the one named');
    SENT.length = 0; await call('POST', '/api/sync', { upserts: [{ c: 'drivers', id: 'dE2', d: { name: 'Bo Team', truck: '', duty: 'on' } }, { c: 'inv', id: 'vE3', d: { truck: 'tE1', amt: 22, reason: 'truck', method: 'efs', who: 'co', desc: 'horn', num: 'E3', date: '2026-11-18' } }] }); await sleep(400);
    const m3 = SENT.find(x => x.m === 'sendMessage' && /Truck: 9191/.test(x.b.text)); ok(m3 && /Driver name: Ann Team\n/.test(m3.b.text), '2E: one driver left on the truck → one name, as before');
    const st2 = (await call('GET', '/api/state')).j; ok(st2.DB.trucks.find(x => x.id === 'tE1').team === true, '2E: the team mark is a plain field of the truck and is kept by the server');
  }
  // per-company invoice chat
  r = await call('POST', '/api/sync', { kv: { comps: [{ id: 'cM', n: 'Main', c: '#000', inv: '-100999', mgr: '-100777' }, { id: 'cA', n: 'Alpha', c: '#111', inv: '-100555' }, { id: 'cB', n: 'Beta', c: '#222' }] }, upserts: [{ c: 'trucks', id: 't7', d: { num: '7777', status: 's1', company: 'cA' } }, { c: 'trucks', id: 't8', d: { num: '8888', status: 's1', company: 'cB' } }] }); ok(r.s === 200, 'company chat set');
  SENT.length = 0; await call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'vA', d: { truck: 't7', amt: 10, reason: 'truck', method: 'efs', who: 'co', date: '2026-11-17' } }, { c: 'inv', id: 'vB', d: { truck: 't8', amt: 20, reason: 'truck', method: 'efs', who: 'co', date: '2026-11-17' } }] }); await sleep(700);
  ok(SENT.filter(x => x.m === 'sendMessage' && x.b.chat_id === '-100555' && /7777/.test(x.b.text)).length === 1, 'invoice of company A goes to company A chat');
  ok(SENT.filter(x => x.m === 'sendMessage' && x.b.chat_id === '-100555' && /8888/.test(x.b.text)).length === 0, 'company B invoice not in A chat');
  ok(SENT.filter(x => x.m === 'sendMessage' && /8888/.test(x.b.text)).length === 0, 'company without an invoice chat: nothing is sent (no general group any more)');
  r = await call('POST', '/api/invoices/vA/telegram', {}); ok(r.s === 200 && r.j.ok && r.j.tgm && r.j.tgm.link === 'https://t.me/c/555/555' && r.j.tg, 'send route returns the Telegram link of the posted message');
  r = await call('GET', '/api/state'); { const iv = (r.j.DB.inv || []).find(x => x.id === 'vA'); ok(iv && iv.tgm && iv.tgm.link === 'https://t.me/c/555/555' && iv.tg, 'the link and sent date are saved on the invoice'); }
  // attachments: upload a PDF, attach to an invoice, it follows the message into the group
  const pdfBuf = Buffer.from('%PDF-1.4\n%t\n'); const up = await new Promise(z => { const rq = http.request({ port, method: 'POST', path: '/api/files', headers: { Host: 'localhost:' + port, 'X-Requested-With': 'tf', 'Content-Type': 'application/pdf', 'Content-Length': pdfBuf.length, 'X-Filename': encodeURIComponent('bill 1.pdf'), Cookie: 'tf_sid=' + jar } }, res => { let b = ''; res.on('data', d => b += d); res.on('end', () => z(JSON.parse(b))); }); rq.end(pdfBuf); });
  ok(up.id, 'file uploaded');
  SENT.length = 0; await call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'v2', d: { truck: 't1', amt: 10, reason: 'tow', method: 'cc', who: 'co', files: [{ id: up.id, name: 'bill 1.pdf', type: 'application/pdf', size: 12 }, { id: '../../etc/passwd', name: 'x' }, { id: 'nonexistent', name: 'y' }] } }] }); await sleep(700);
  const docs = SENT.filter(x => x.m === 'sendDocument' && x.b.chat_id === '-100999');
  ok(docs.length === 1 && docs[0].b.files[0] === 'bill 1.pdf' && /^Truck: 4382/.test(docs[0].b.caption) && SENT.filter(x => x.m === 'sendMessage' && x.b.chat_id === '-100999').length === 0, 'single file: one message, file with the invoice text as caption (bad ids ignored)');
  const up2 = await new Promise(z => { const rq = http.request({ port, method: 'POST', path: '/api/files', headers: { Host: 'localhost:' + port, 'X-Requested-With': 'tf', 'Content-Type': 'application/pdf', 'Content-Length': pdfBuf.length, 'X-Filename': encodeURIComponent('two.pdf'), Cookie: 'tf_sid=' + jar } }, res => { let b = ''; res.on('data', d => b += d); res.on('end', () => z(JSON.parse(b))); }); rq.end(pdfBuf); });
  SENT.length = 0; await call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'v3', d: { truck: 't1', amt: 20, reason: 'tow', method: 'cc', who: 'co', files: [{ id: up.id }, { id: up2.id }] } }] }); await sleep(700);
  const alb = SENT.filter(x => x.m === 'sendMediaGroup');
  ok(alb.length === 1 && alb[0].b.media.length === 2 && alb[0].b.media[0].type === 'document' && /^Truck: 4382/.test(alb[0].b.media[1].caption) && !alb[0].b.media[0].caption && alb[0].b.files.join() === 'bill 1.pdf,two.pdf', 'several files: one album, text as the caption of the last file (bottom)');
  SENT.length = 0; await call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'v3', d: { truck: 't1', amt: 25, reason: 'tow', method: 'cc', who: 'co', files: [{ id: up.id }, { id: up2.id }] } }] }); await sleep(700);
  ok(SENT.some(x => x.m === 'editMessageCaption' && x.b.message_id === 556 && /Amount: \$25\.00/.test(x.b.caption)) && !SENT.some(x => /^send/.test(x.m)), 'edited amount: the caption in the group is edited in place');
  SENT.length = 0; await call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'v3', d: { truck: 't1', amt: 25, reason: 'tow', method: 'cc', who: 'co', files: [{ id: up2.id }] } }] }); await sleep(900);
  ok(SENT.filter(x => x.m === 'deleteMessage').map(x => x.b.message_id).join() === '555,556' && SENT.some(x => x.m === 'sendDocument' && x.b.files[0] === 'two.pdf'), 'a file removed: the old album is deleted and the invoice is posted again with the new files');
  const upF = (buf, mime, name) => new Promise(z => { const rq = http.request({ port, method: 'POST', path: '/api/files', headers: { Host: 'localhost:' + port, 'X-Requested-With': 'tf', 'Content-Type': mime, 'Content-Length': buf.length, 'X-Filename': encodeURIComponent(name), Cookie: 'tf_sid=' + jar } }, res => { let b = ''; res.on('data', d => b += d); res.on('end', () => z(JSON.parse(b))); }); rq.end(buf); });
  const jb = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]); const p1 = await upF(jb, 'image/jpeg', 'a.jpg'), p2 = await upF(jb, 'image/jpeg', 'b.jpg');
  SENT.length = 0; await call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'v4', d: { truck: 't1', amt: 30, reason: 'tow', method: 'cc', who: 'co', files: [{ id: up.id }, { id: p1.id }, { id: p2.id }] } }] }); await sleep(900);
  const seq = SENT.filter(x => /^send(MediaGroup|Document|Photo|Message)$/.test(x.m) && x.b.chat_id === '-100999');
  ok(seq.length === 1 && seq[0].m === 'sendMediaGroup' && seq[0].b.media.length === 3 && seq[0].b.media.every(m => m.type === 'document'), 'everything goes as ONE document album');
  ok(/^Truck: 4382/.test(seq[0].b.media[seq[0].b.media.length - 1].caption || '') && seq[0].b.media.filter(m => m.caption).length === 1, 'invoice text is the single caption of the album');
  // admin actions
  // "Save and check" must never post into a group: the groups are only asked about (is the bot in there?); the one test message goes to the private chat of whoever pressed the button
  SENT.length = 0; r = await call('POST', '/api/tg/test');
  ok(r.s === 200 && r.j.results.length >= 4 && r.j.results.every(x => x.ok) && ['workers', 'Main invoices', 'Main managers', 'you'].every(k => r.j.results.some(x => x.group === k)), 'the check answers for every group and for the linked chat');
  { const posted = SENT.filter(x => /^(send|edit|forward|copy|delete|pin)/.test(x.m));
    ok(posted.length === 1 && String(posted[0].b.chat_id) === '555' && /test message/.test(posted[0].b.text), 'the test message went to the private chat only');
    const gc = SENT.filter(x => x.m === 'getChat').map(x => String(x.b.chat_id));
    ok(gc.length >= 3 && new Set(gc).size === gc.length && ['-100888', '-100999', '-100777'].every(c => gc.includes(c)), 'every configured group was only checked, not written to (getChat: ' + gc.join(',') + ')');
    ok(!posted.some(x => gc.includes(String(x.b.chat_id))), 'NOTHING was posted into a group (workers, any company\'s invoices or managers)'); }
  { const tg0 = { work: '-100888', topic: '', times: [], tz: 'America/Chicago' };
    await call('POST', '/api/sync', { kv: { tg: { ...tg0, work: '-100404' } } }); SENT.length = 0; r = await call('POST', '/api/tg/test');
    const w = (r.j.results || []).find(x => x.group === 'workers'); ok(w && w.ok === false && /chat not found/.test(w.error) && !SENT.some(x => x.m === 'sendMessage' && String(x.b.chat_id) === '-100404'), 'a group the bot cannot see is reported, and nothing is posted there');
    await call('POST', '/api/sync', { kv: { tg: { ...tg0, work: '-100405' } } }); SENT.length = 0; r = await call('POST', '/api/tg/test');
    const l = (r.j.results || []).find(x => x.group === 'workers'); ok(l && l.ok === false && /not in this chat/.test(l.error) && !SENT.some(x => x.m === 'sendMessage' && String(x.b.chat_id) === '-100405'), 'a group the bot has left is reported, and nothing is posted there');
    r = await call('POST', '/api/sync', { kv: { tg: tg0 } }); ok(r.s === 200, 'telegram settings put back'); }
  SENT.length = 0; r = await call('POST', '/api/tg/send-now'); ok(r.s === 200 && r.j.ok && SENT.some(x => x.b.chat_id === '-100888' && /Open issues — All companies · \d+/.test(x.b.text) && x.b.text.includes('\n<a href="http://localhost:' + port + '/issue/i1">4382 brakes - squealing</a>') && !x.b.text.includes('🔴')), 'send-now posts the full list of open issues (by company, every line a link, no marker in front) to the fleet team group');
  r = await call('POST', '/api/tg/reconnect'); ok(r.s === 200 && r.j.ok && SENT.some(x => x.m === 'setWebhook' && x.b.secret_token && /\/tg\/hook$/.test(x.b.url)), 'reconnect registers webhook with secret');
  // "Send the list" button of the Issues page: only what each issue is, every line a link; to the fleet-team group or to the managers group(s)
  { const base = 'http://localhost:' + port, comps0 = [{ id: 'cM', n: 'Main', c: '#000', inv: '-100999', mgr: '-100777' }], SEP = '———————————————';
    const texts = (chat) => SENT.filter(x => x.m === 'sendMessage' && x.b.chat_id === chat && /issues — /.test(x.b.text || '')).map(x => x.b.text);
    const allTo = (chat) => SENT.filter(x => x.m === 'sendMessage' && x.b.chat_id === chat).map(x => x.b.text);   // every message of a list (the later ones have no head)
    const openN = async () => ((await call('GET', '/api/state')).j.DB.issues || []).filter(x => x.status !== 'closed').length;
    await call('POST', '/api/sync', { kv: { comps: [...comps0, { id: 'cZ', n: 'Zeta Line', c: '#111', inv: '', mgr: '' }] }, upserts: [
      { c: 'trucks', id: 'tz', d: { num: '5500', status: 's1', miles: 1, company: 'cZ' } },
      { c: 'issues', id: 'iz1', d: { title: '5500 check engine light', desc: 'first line ok\nSECRET-DESC', pr: 'p2', status: 'open', created: 1000 } },
      { c: 'issues', id: 'iz2', d: { title: '4391 wiper <b>blade</b> & tape', pr: 'p3', status: 'open', created: 2000 } },
      { c: 'issues', id: 'iz3', d: { title: 'Shop sweep, no unit named', pr: 'p1', status: 'open', created: 3000 } },
      { c: 'issues', id: 'iz4', d: { title: '4382 closed already', pr: 'p1', status: 'closed' } }] });
    const N = await openN();
    SENT.length = 0; r = await call('POST', '/api/issues/send', { scope: 'all', to: 'work' });
    const w = texts('-100888');
    ok(r.s === 200 && r.j.ok && r.j.n === N && r.j.chats === 1 && w.length === 1, 'issue list → the fleet-team group: one message, the answer counts the issues: ' + JSON.stringify(r.j));
    ok(w[0] && w[0].startsWith('📋 <b>Open issues — All companies · ' + N + '</b>'), 'its head names the scope and the count');
    ok(w[0] && w[0].includes('<a href="' + base + '/issue/i1">4382 brakes - squealing</a>') && w[0].includes('<a href="' + base + '/issue/iz1">5500 check engine light - first line ok</a>'), 'each issue is ONE short line, “unit - what is wrong”, as a link to its entry');
    ok(w[0] && w[0].endsWith(SEP) && w[0].includes(SEP + '\n<b>Main</b>\n') && w[0].includes(SEP + '\n<b>Zeta Line</b>\n') && w[0].includes(SEP + '\n<b>No company</b>\n') && w[0].indexOf('<b>Main</b>') < w[0].indexOf('<b>Zeta Line</b>') && w[0].indexOf('<b>Zeta Line</b>') < w[0].indexOf('<b>No company</b>'), 'by company, in the order of the Companies list: a separator, the company, its lines; the issues with no company last; a separator at the end');
    ok(w[0] && w[0].indexOf('<b>Main</b>') < w[0].indexOf('/issue/i1"') && w[0].indexOf('/issue/i1"') < w[0].indexOf('<b>Zeta Line</b>') && w[0].indexOf('<b>Zeta Line</b>') < w[0].indexOf('/issue/iz1"') && w[0].indexOf('<b>No company</b>') < w[0].indexOf('/issue/iz3"'), 'every line sits under its own company');
    ok(w[0] && !/SECRET-DESC/.test(w[0]) && !w[0].includes('iz4') && !w[0].includes('closed already'), 'only the first line of what is wrong goes out (the rest stays on the site); no closed issue');
    ok(w[0] && w[0].includes('4391 wiper &lt;b&gt;blade&lt;/b&gt; &amp; tape'), 'a title is escaped, it cannot break the message');
    ok(w[0] && w[0].indexOf('/issue/i1"') < w[0].indexOf('/issue/iz2"') && w[0].includes('\n<a href="' + base + '/issue/i1">') && w[0].includes('\n<a href="' + base + '/issue/iz3">') && !w[0].includes('🔴') && !w[0].includes('🟠') && !w[0].includes('⚪'), 'the most urgent come first in a company; no marker in front of any line (the exact format that was asked for)');
    ok(w[0] && !/team members only/.test(w[0]) && !SENT.some(x => x.m === 'sendMessage' && x.b.chat_id === '-100777'), 'no explanations in the message; the managers group is not touched');
    // a company
    SENT.length = 0; r = await call('POST', '/api/issues/send', { scope: 'cM', to: 'work', only: 'open' });
    ok(r.s === 200 && r.j.ok && texts('-100888').length === 1 && /Open issues — Main · /.test(texts('-100888')[0]) && texts('-100888')[0].includes('/issue/i1"') && !texts('-100888')[0].includes('/issue/iz1"') && !texts('-100888')[0].includes('<b>Zeta Line</b>') && texts('-100888')[0].includes(SEP + '\n<b>Main</b>\n') && !/ · Main</.test(texts('-100888')[0] + '<'), 'one company: only its block: ' + JSON.stringify(r.j));
    // only the High ones
    SENT.length = 0; r = await call('POST', '/api/issues/send', { scope: 'all', to: 'work', only: 'hot' });
    ok(r.s === 200 && r.j.ok && /High priority issues — All companies · /.test(texts('-100888')[0]) && texts('-100888')[0].includes('/issue/iz3"') && !texts('-100888')[0].includes('/issue/iz1"'), 'only High priority: the hot ones, a different head');
    // the managers groups: each company its own, a company without a group is told, issues naming no unit go nowhere
    SENT.length = 0; r = await call('POST', '/api/issues/send', { scope: 'all', to: 'mgr' });
    ok(r.s === 200 && r.j.ok && r.j.chats === 1 && r.j.skipped.join() === 'Zeta Line' && r.j.noCo >= 1, 'managers: Main’s group gets its list, Zeta (no group) is reported, issues with no unit are not sent: ' + JSON.stringify(r.j));
    { const m = texts('-100777')[0] || '';
      ok(texts('-100777').length === 1 && /^📋 <b>Open issues — \d+<\/b>\n/.test(m) && m.includes(SEP + '\n<b>Main</b>\n') && m.includes('\n4382 brakes - squealing') && !m.includes('🔴') && m.includes('4391 wiper &lt;b&gt;blade&lt;/b&gt; &amp; tape') && !m.includes('<a ') && !m.includes('/issue/') && !/5500|Zeta|Shop sweep|SECRET/.test(m) && m.endsWith(SEP) && texts('-100888').length === 0, 'the managers group gets only its own company’s issues, the same lines WITHOUT links; the fleet-team group nothing'); }
    SENT.length = 0; r = await call('POST', '/api/issues/send', { scope: 'cZ', to: 'mgr' });
    ok(r.s === 200 && r.j.ok === false && r.j.error === 'no_mgr' && r.j.skipped.join() === 'Zeta Line' && !SENT.some(x => x.m === 'sendMessage'), 'a company with no managers group: nothing sent, the answer says so');
    SENT.length = 0; r = await call('POST', '/api/issues/send', { scope: 'cZ', to: 'work', only: 'hot' });
    ok(r.s === 200 && r.j.ok && r.j.none === true && !SENT.some(x => x.m === 'sendMessage'), 'nothing to send: no empty message');
    r = await call('POST', '/api/issues/send', { scope: 'nope', to: 'work' }); ok(r.s === 200 && r.j.ok === false && r.j.error === 'scope', 'an unknown company is refused');
    // the topic of the fleet-team group
    await call('POST', '/api/sync', { kv: { tg: { work: '-100888', topic: '42', times: [], tz: 'America/Chicago' } } });
    SENT.length = 0; await call('POST', '/api/issues/send', { scope: 'cM', to: 'work' });
    ok(SENT.some(x => x.m === 'sendMessage' && x.b.chat_id === '-100888' && x.b.message_thread_id === 42), 'a group with topics: the list goes to that topic');
    await call('POST', '/api/sync', { kv: { tg: { work: '', topic: '', times: [], tz: 'America/Chicago' } } });
    SENT.length = 0; r = await call('POST', '/api/issues/send', { scope: 'all', to: 'work' }); ok(r.s === 200 && r.j.ok === false && r.j.error === 'no_work' && !SENT.some(x => x.m === 'sendMessage'), 'no fleet-team group set: the answer says so, nothing is sent');
    await call('POST', '/api/sync', { kv: { tg: { work: '-100888', topic: '', times: [], tz: 'America/Chicago' } } });
    // a long list is cut into messages that fit Telegram, and the rest is a pointer to the site
    await call('POST', '/api/sync', { upserts: Array.from({ length: 100 }, (_, k) => ({ c: 'issues', id: 'ib' + k, d: { title: '4391 long issue number ' + k + ' ' + 'x'.repeat(60), pr: 'p3', status: 'open', created: 5000 + k } })) });
    SENT.length = 0; r = await call('POST', '/api/issues/send', { scope: 'cM', to: 'work' });
    { const L = allTo('-100888'); ok(r.s === 200 && r.j.ok && L.length >= 4 && L.every(t => t.length <= 4000 && t.endsWith(SEP)) && L.reduce((n, t) => n + (t.match(/\/issue\/ib\d+"/g) || []).length, 0) === 100 && L.slice(1).every(t => t.startsWith(SEP + '\n<b>Main</b>\n')), 'a long list: several messages, every one fits and ends with the separator, the company’s name again on each, all 100 lines are there: ' + L.map(t => t.length).join()); }
    // who may press it
    r = await call('POST', '/api/users', { name: 'Isl', username: 'isl', email: 'isl@example.com', role: 'member', password: 'Purple-Anchor-42' }); const islId = r.j && r.j.id;
    { const keep = jar; jar = ''; await call('POST', '/api/login', { email: 'isl@example.com', password: 'Purple-Anchor-42' });
      r = await call('POST', '/api/issues/send', { scope: 'all', to: 'work' }); ok(r.s === 403, 'a member cannot send the list unless the owner allowed integrations');
      jar = keep; }
    r = await call('POST', '/api/sync', { kv: { intEd: [islId] } }); ok(r.s === 200, 'owner allows that member to use integrations');
    { const keep = jar; jar = ''; await call('POST', '/api/login', { email: 'isl@example.com', password: 'Purple-Anchor-42' });
      SENT.length = 0; r = await call('POST', '/api/issues/send', { scope: 'cM', to: 'work' }); ok(r.s === 200 && r.j.ok && SENT.some(x => x.m === 'sendMessage'), 'an allowed member can');
      jar = keep; }
    // restore what the next checks expect
    await call('POST', '/api/sync', { kv: { comps: comps0, intEd: [] }, deletes: [...['iz1', 'iz2', 'iz3', 'iz4'].map(id => ({ c: 'issues', id })), ...Array.from({ length: 100 }, (_, k) => ({ c: 'issues', id: 'ib' + k })), { c: 'trucks', id: 'tz' }] });
  }
  // unlink
  await hook('/stop'); await sleep(200); r = await call('GET', '/api/tg/info'); ok(r.j.linked === true, '/stop with nothing running does not unlink (it stops the answer being worked on: test/tgstop.js)');
  await hook('/unlink'); await sleep(200); r = await call('GET', '/api/tg/info'); ok(r.j.linked === false, '/unlink unlinks');
  // member role cannot use admin actions
  r = await call('POST', '/api/users', { name: 'Mem', username: 'mem', email: 'mem@example.com', role: 'member', password: 'Purple-Anchor-42' }); ok(r.s === 200, 'member created');
  jar = ''; await call('POST', '/api/login', { email: 'mem@example.com', password: 'Purple-Anchor-42' });
  r = await call('POST', '/api/tg/test'); ok(r.s === 403, 'member cannot send test'); r = await call('POST', '/api/tg/send-now'); ok(r.s === 403, 'member cannot send-now'); r = await call('POST', '/api/tg/reconnect'); ok(r.s === 403, 'member cannot reconnect');
  // owner lets a member edit integrations
  { jar = ''; await call('POST', '/api/login', { email: 'boss@example.com', password: 'Correct-Horse-9!' }); const st = await call('GET', '/api/state'); const memId = st.j.team.find(x => x.u === 'mem').id;
    jar = ''; await call('POST', '/api/login', { email: 'mem@example.com', password: 'Purple-Anchor-42' });
    r = await call('POST', '/api/sync', { kv: { tg: { work: '-100111', topic: '', times: ['08:00'], tz: 'Asia/Tashkent' } } }); ok(r.s === 403, 'member cannot change Telegram settings by default');
    r = await call('POST', '/api/sync', { kv: { intEd: [memId] } }); ok(r.s === 403, 'member cannot grant themselves integrations access');
    jar = ''; await call('POST', '/api/login', { email: 'boss@example.com', password: 'Correct-Horse-9!' });
    r = await call('POST', '/api/sync', { kv: { intEd: [memId] } }); ok(r.s === 200, 'owner grants integrations access');
    jar = ''; await call('POST', '/api/login', { email: 'mem@example.com', password: 'Purple-Anchor-42' });
    r = await call('POST', '/api/sync', { kv: { tg: { work: '-100111', topic: '', times: ['08:00'], tz: 'Asia/Tashkent' } } }); ok(r.s === 200, 'allowed member can change Telegram settings');
    r = await call('POST', '/api/sync', { kv: { tg: { work: 'abc', times: [], tz: 'Asia/Tashkent' } } }); ok(r.s === 400, 'bad chat id refused');
    r = await call('POST', '/api/sync', { kv: { tg: { work: '', times: [], tz: 'Mars/Base' } } }); ok(r.s === 400, 'bad time zone refused');
    r = await call('POST', '/api/tg/test'); ok(r.s === 200, 'allowed member can send the test');
    r = await call('POST', '/api/sync', { kv: { comps: [{ id: 'cM', n: 'Main', inv: 'x1' }] } }); ok(r.s === 403 || r.s === 400, 'member without company access cannot edit companies / bad id refused');
  }
  // AI page: access for members, costs, log
  { const LI = async who => { jar = ''; await call('POST', '/api/login', who === 'owner' ? { email: 'boss@example.com', password: 'Correct-Horse-9!' } : { email: 'mem@example.com', password: 'Purple-Anchor-42' }); };
    await LI('owner'); const memId = (await call('GET', '/api/state')).j.team.find(x => x.u === 'mem').id;
    await LI('mem'); r = await call('POST', '/api/tg/code'); await hook('/start ' + r.j.code, 700, 'private', undefined, 700); await sleep(300);
    await LI('owner'); await call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: 't1', d: { num: '4382', status: 's2', miles: 1000, company: 'cM', notes: 'x' } }] });
    SENT.length = 0; AIREQ.length = 0; await hook('how many trucks', 700, 'private', undefined, 700); await sleep(500); ok(SENT.length === 0 && AIREQ.length === 0, 'linked member without access: no reply, no AI call');
    r = await call('POST', '/api/ai/config', { users: { [memId]: 'read' } }); ok(r.s === 200, 'owner gives a member read-only access');
    SENT.length = 0; AIREQ.length = 0; await hook('rename note on 4382', 700, 'private', undefined, 700); await sleep(900);
    ok(AIREQ.length >= 1 && AIREQ[0].b.tools.length === 4 && !AIREQ[0].b.tools.some(t => t.name === 'save_record') && /NOT the owner/.test(AIREQ[0].b.system) && /READ-ONLY/.test(AIREQ[0].b.system), 'read-only member: only look-up tools, told who they are');
    r = await call('GET', '/api/state'); ok(r.j.DB.trucks.find(x => x.id === 't1').notes === 'x', 'read-only member cannot change data even if the model tries');
    await call('POST', '/api/ai/config', { users: { [memId]: 'edit' } }); AIREQ.length = 0; await hook('rename note on 4382', 700, 'private', undefined, 700); await sleep(900);
    r = await call('GET', '/api/state'); ok(AIREQ[0].b.tools.length === 6 && AIREQ[0].b.tools.some(t => t.name === 'save_records') && r.j.DB.trucks.find(x => x.id === 't1').notes === 'by ai', 'edit member can change records (no delete / settings tools)');
    r = await call('GET', '/api/ai/admin'); ok(r.s === 200 && r.j.users.some(u => u.id === memId && u.setting === 'edit' && u.n >= 1 && u.tot > 0) && r.j.recent.length >= 1 && r.j.rates.inp === 2, 'owner sees per-person usage and recent requests');
    r = await call('GET', '/api/ai/costs'); ok(r.s === 200 && r.j.month.n >= 5 && r.j.month.cost > 0 && r.j.days.length >= 1 && r.j.breakdown.parts.sys > 0 && r.j.top[0].q && r.j.forecast > 0 && r.j.byUser.length >= 2, 'owner sees the expenses with breakdown');
    r = await call('GET', '/api/ai/log?user=all'); ok(r.s === 200 && r.j.rows.length >= 5 && r.j.rows.some(x => /rename note/.test(x.q) && x.a), 'owner can read the full request log');
    r = await call('GET', '/api/ai/log?user=' + memId); ok(r.s === 200 && r.j.rows.length >= 2 && r.j.rows.every(x => x.who === 'Mem'), 'log can be filtered by person');
    await LI('mem');
    r = await call('GET', '/api/ai/costs'); ok(r.s === 403, 'member cannot see expenses by default');
    r = await call('GET', '/api/ai/log'); ok(r.s === 403, 'member cannot read the log');
    r = await call('GET', '/api/ai/admin'); ok(r.s === 403, 'member cannot open the admin data');
    r = await call('POST', '/api/ai/config', { open: true }); ok(r.s === 403, 'member cannot change the AI settings');
    r = await call('GET', '/api/state'); ok(r.j.user.ai.access === 'edit' && r.j.user.ai.costOk === false, 'state tells the member their access');
    await LI('owner'); await call('POST', '/api/ai/config', { costUsers: [memId] }); await LI('mem');
    r = await call('GET', '/api/ai/costs'); ok(r.s === 200 && r.j.top.every(x => x.q === null) && r.j.month.cost > 0, 'allowed member sees expenses, but not what people asked');
    await LI('owner'); r = await call('POST', '/api/ai/config', { cap: 0.01 }); ok(r.s === 200, 'budget cap set');
    SENT.length = 0; await hook('hi', 700, 'private', undefined, 700); await sleep(500); ok(/budget/i.test(last().b.text), 'member is stopped when the monthly budget is used up');
    await call('POST', '/api/ai/config', { cap: 0, on: false }); SENT.length = 0; AIREQ.length = 0; await hook('hi', 700, 'private', undefined, 700); await sleep(400); ok(SENT.length === 0 && AIREQ.length === 0, 'master switch off: member gets nothing');
    await call('POST', '/api/ai/config', { on: true, open: true, level: 'read', users: { [memId]: 'default' } }); AIREQ.length = 0; await hook('hi', 700, 'private', undefined, 700); await sleep(500); ok(AIREQ.length === 1 && AIREQ[0].b.tools.length === 4, '"open for everyone" gives linked staff read-only access');
    r = await call('POST', '/api/ai/config', { users: { [memId]: 'none' } }); AIREQ.length = 0; await hook('hi', 700, 'private', undefined, 700); await sleep(400); ok(AIREQ.length === 0, 'an explicit "no access" beats "open for everyone"');
    r = await call('POST', '/api/ai/config', { cap: -5 }); ok(r.s === 400, 'bad budget refused');
  }
  // section access
  { const LI = async who => { jar = ''; await call('POST', '/api/login', who === 'owner' ? { email: 'boss@example.com', password: 'Correct-Horse-9!' } : { email: 'mem@example.com', password: 'Purple-Anchor-42' }); };
    await LI('owner'); await call('POST', '/api/sync', { upserts: [{ c: 'park', id: 'pdel', d: { id: 'pdel', kind: 'truck', uid: 'pk1', loc: 'x', to: '2999-01-01', status: 'closed' } }] }); const memId2 = (await call('GET', '/api/state')).j.team.find(x => x.u === 'mem').id;
    await LI('mem'); r = await call('POST', '/api/sync', { deletes: [{ c: 'park', id: 'pdel' }] }); ok(r.s === 403, 'a member cannot delete parking records by default');
    await LI('owner'); r = await call('POST', '/api/sync', { kv: { pkDel: [memId2] } }); ok(r.s === 200, 'owner approves a person to delete parking');
    await LI('mem'); r = await call('POST', '/api/sync', { kv: { pkDel: [] } }); ok(r.s === 403, 'the member cannot grant it to themselves');
    r = await call('POST', '/api/sync', { deletes: [{ c: 'park', id: 'pdel' }] }); ok(r.s === 200, 'the approved member can delete');
    r = await call('POST', '/api/park/send', { kind: 'due', scope: 'all' }); ok(r.s === 403, 'a member cannot send the parking lists by default');
    r = await call('POST', '/api/park/sched', { kind: 'due', scope: 'all', time: '07:00', daily: true }); ok(r.s === 403, 'nor schedule them');
    r = await call('POST', '/api/sync', { kv: { pkSend: [memId2] } }); ok(r.s === 403, 'the member cannot approve themselves to send');
    await LI('owner'); r = await call('POST', '/api/sync', { kv: { pkSend: [memId2] } }); ok(r.s === 200, 'owner approves a person to send the parking lists'); await LI('mem');
    r = await call('POST', '/api/park/send', { kind: 'due', scope: 'all' }); ok(r.s === 200, 'the approved member can send');
    await LI('owner'); await call('POST', '/api/sync', { kv: { pkSend: [] } }); await LI('mem');
    r = await call('POST', '/api/park/send', { kind: 'due', scope: 'all' }); ok(r.s === 403, 'taking the approval back stops it again');
    await call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'pinI', d: { id: 'pinI', title: 'P1', loc: 'Somewhere', status: 'open' } }] });
    await call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'pinI', d: { id: 'pinI', title: 'P1', loc: 'Somewhere', status: 'open', lat: 35.1, lng: -97.1, llFor: 'Somewhere' } }] });
    let pr = (await call('GET', '/api/state')).j; let pi = ((pr.DB || pr.db || {}).issues || []).find(x => x.id === 'pinI');
    ok(pi && pi.lat === undefined, 'a member cannot move a pin by default');
    await LI('owner'); r = await call('POST', '/api/sync', { kv: { pinMove: [memId2] } }); ok(r.s === 200, 'owner lets a person move pins'); await LI('mem');
    await call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'pinI', d: { id: 'pinI', title: 'P1', loc: 'Somewhere', status: 'open', lat: 35.1, lng: -97.1, llFor: 'Somewhere' } }] });
    pr = (await call('GET', '/api/state')).j; pi = ((pr.DB || pr.db || {}).issues || []).find(x => x.id === 'pinI');
    ok(pi && pi.lat === 35.1, 'the approved person can');
    await LI('owner'); await call('POST', '/api/sync', { kv: { pinMove: [] }, deletes: [{ c: 'issues', id: 'pinI' }] }); await LI('mem');
    await call('POST', '/api/sync', { upserts: [{ c: 'vend', id: 'rvS', d: { id: 'rvS', name: 'Rev shop', revs: [{ id: 'm1', by: 'someone else', at: 1, text: 'member review' }] } }] });
    let st = (await call('GET', '/api/state')).j, vs = ((st.DB || {}).vend || []).find(v => v.id === 'rvS'); const memName = vs && vs.revs[0] && vs.revs[0].by;
    ok(vs && vs.revs.length === 1 && memName !== 'someone else', 'a new review is signed with the real name of who wrote it');
    await LI('owner'); await call('POST', '/api/sync', { upserts: [{ c: 'vend', id: 'rvS', d: { id: 'rvS', name: 'Rev shop', revs: vs.revs.map(r => ({ ...r, text: 'x' })) } }] }); await LI('mem');
    st = (await call('GET', '/api/state')).j; vs = ((st.DB || {}).vend || []).find(v => v.id === 'rvS'); await call('POST', '/api/sync', { upserts: [{ c: 'vend', id: 'rvS', d: { id: 'rvS', name: 'Rev shop', revs: [{ ...vs.revs[0], text: 'member review' }] } }] });
    await LI('owner'); await call('POST', '/api/sync', { upserts: [{ c: 'vend', id: 'rvS', d: { id: 'rvS', name: 'Rev shop', revs: [] } }] });
    st = (await call('GET', '/api/state')).j; vs = ((st.DB || {}).vend || []).find(v => v.id === 'rvS');
    ok(vs && vs.revs.length === 0, 'the owner can remove any review'); await LI('mem');
    await call('POST', '/api/sync', { upserts: [{ c: 'vend', id: 'rvS', d: { id: 'rvS', name: 'Rev shop', revs: [{ id: 'm2', at: 1, text: 'again' }] } }] });
    await LI('owner'); await call('POST', '/api/sync', { upserts: [{ c: 'vend', id: 'rvO', d: { id: 'rvO', name: 'X', revs: [] } }] }); await LI('mem');
    st = (await call('GET', '/api/state')).j; const mine0 = ((st.DB || {}).vend || []).find(v => v.id === 'rvS');
    await call('POST', '/api/sync', { upserts: [{ c: 'vend', id: 'rvS', d: { id: 'rvS', name: 'Rev shop', revs: [] } }] });
    st = (await call('GET', '/api/state')).j; vs = ((st.DB || {}).vend || []).find(v => v.id === 'rvS');
    ok(mine0 && mine0.revs.length === 1 && vs && vs.revs.length === 0, 'the author can remove their own review');
    r = await call('POST', '/api/sync', { kv: { hideF: { tr: [], tl: [] } } }); ok(r.s === 403, 'a member cannot change the hidden fields');
    await LI('owner'); r = await call('POST', '/api/sync', { kv: { hideF: { tr: ['vin'], tl: [] } } }); ok(r.s === 200, 'the owner can');
    r = await call('POST', '/api/sync', { kv: { hideF: { tr: ['<b>'] } } }); ok(r.s === 400, 'junk is refused'); await call('POST', '/api/sync', { kv: { hideF: { tr: ['plate', 'cab', 'owner'], tl: ['ins', 'notes'] } } }); await LI('mem');
    { const stat = (await call('GET', '/api/state')).j.S ? null : null;
      r = await call('POST', '/api/sync', { kv: { stat: [{ id: 's1', n: 'Active', c: '#22c55e', ic: 'check' }] } }); ok(r.s === 403, 'a member cannot change truck statuses by default');
      await LI('owner'); await call('POST', '/api/sync', { kv: { stEd: [memId2] } }); await LI('mem');
      r = await call('POST', '/api/sync', { kv: { stat: [{ id: 's1', n: 'Active', c: '#22c55e', ic: 'check' }] } }); ok(r.s === 200, 'an approved member can change truck statuses');
      r = await call('POST', '/api/sync', { kv: { tstat: [{ id: 'active', n: 'Active', c: '#22c55e', ic: 'check' }] } }); ok(r.s === 200, 'and trailer statuses');
      await LI('owner'); await call('POST', '/api/sync', { kv: { stEd: [] } }); await LI('mem');
      r = await call('POST', '/api/sync', { kv: { tstat: [{ id: 'active', n: 'Active', c: '#22c55e', ic: 'check' }] } }); ok(r.s === 403, 'approval can be taken back'); }
    await LI('owner'); const memId = (await call('GET', '/api/state')).j.team.find(x => x.u === 'mem').id;
    await call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'vS', d: { truck: 't1', amt: 5, reason: 'truck', method: 'efs', who: 'co', date: '2026-11-17' } }] });
    r = await call('POST', '/api/access', { user: memId, deny: ['invoices', 'maintenance'] }); ok(r.s === 200 && r.j.deny[memId].length === 2, 'owner blocks two sections for a member');
    r = await call('GET', '/api/geo?q=Dallas%20TX'); ok(r.s === 200 && r.j.lat === 32.78 && r.j.lng === -96.8, 'free geocode works');
    r = await call('GET', '/api/eta?a=32.78,-96.8&b=33.1,-97.2'); ok(r.s === 200 && r.j.mi === 100 && r.j.min === 90, 'free ETA works (100 mi, 90 min)');
    r = await call('GET', '/api/eta?a=x&b=y'); ok(r.s === 400, 'bad ETA input refused');
    r = await call('POST', '/api/access', { user: memId, deny: ['nonsense'] }); ok(r.s === 400, 'unknown section refused');
    await LI('mem'); r = await call('GET', '/api/state'); ok(r.j.user.deny.join() === 'invoices,maintenance' && r.j.DB.inv.length === 0, 'member state: deny list, invoices not sent');
    r = await call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'vX', d: { amt: 1 } }] }); ok(r.s === 403, 'blocked section: cannot write invoices');
    r = await call('POST', '/api/sync', { upserts: [{ c: 'plans', id: 'pX', d: { truck: 't1', name: 'oil' } }] }); ok(r.s === 403, 'blocked section: cannot write maintenance plans');
    r = await call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: 't1', d: { num: '4382', status: 's2', miles: 1100, company: 'cM', notes: 'by ai' } }] }); ok(r.s === 200, 'other sections still work');
    r = await call('POST', '/api/invoices/vS/telegram', {}); ok(r.s === 403, 'blocked invoices: cannot post an invoice to Telegram');
    r = await call('POST', '/api/sync', { upserts: [{ c: 'plans', id: 'pPM', d: { id: 'pPM', truck: 't1', name: 'PM service', pm: 1, everyMi: 25000 } }] }); ok(r.s === 200, 'Maintenance blocked but PM open: the PM service plan can still be saved');
    await LI('owner'); r = await call('POST', '/api/access', { user: memId, deny: ['pm'] }); ok(r.s === 200 && r.j.deny[memId].join() === 'pm', 'owner blocks the PM section');
    await LI('mem'); r = await call('GET', '/api/state'); ok(r.j.user.deny.join() === 'pm', 'member sees PM blocked');
    r = await call('POST', '/api/sync', { upserts: [{ c: 'plans', id: 'pPM', d: { id: 'pPM', truck: 't1', name: 'PM service', pm: 1, everyMi: 30000 } }] }); ok(r.s === 403, 'PM blocked: cannot change a PM service plan');
    r = await call('POST', '/api/sync', { upserts: [{ c: 'plans', id: 'pX2', d: { id: 'pX2', truck: 't1', name: 'oil' } }] }); ok(r.s === 200, 'PM blocked: other maintenance plans still work');
    r = await call('POST', '/api/access', { user: memId, deny: [] }); ok(r.s === 403, 'member cannot change section access');
    r = await call('GET', '/api/access'); ok(r.s === 403, 'member cannot read section access');
    await LI('owner'); r = await call('POST', '/api/access', { user: memId, deny: [] }); ok(r.s === 200 && !r.j.deny[memId], 'owner opens everything again');
    r = await call('POST', '/api/access/section', { section: 'documents', allow: [] }); ok(r.s === 200 && r.j.deny[memId].includes('documents'), 'per-section: nobody but the owner gets Documents');
    r = await call('POST', '/api/access/section', { section: 'documents', allow: [memId] }); ok(r.s === 200 && !(r.j.deny[memId] || []).includes('documents'), 'per-section: picked person gets it back');
    r = await call('POST', '/api/access/section', { section: 'trucks', allow: [memId], read: [memId] }); ok(r.s === 200 && r.j.read[memId].includes('trucks') && !(r.j.deny[memId] || []).includes('trucks'), 'per-section: person set to read only');
    await LI('mem'); r = await call('GET', '/api/state'); ok(r.j.user.ro.includes('trucks') && r.j.DB.trucks.length > 0, 'read-only: member still sees the data and is told');
    r = await call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: 't1', d: { num: '4382', status: 's2', miles: 1200, company: 'cM' } }] }); ok(r.s === 403, 'read-only: cannot write trucks');
    r = await call('POST', '/api/sync', { upserts: [{ c: 'plans', id: 'pY', d: { truck: 't1', name: 'oil' } }] }); ok(r.s === 200, 'read-only on one section does not block others');
    await LI('owner'); r = await call('POST', '/api/access/section', { section: 'trucks', allow: [memId], read: [] }); ok(r.s === 200 && !(r.j.read[memId] || []).includes('trucks'), 'per-section: back to can edit');
    await LI('mem'); r = await call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: 't1', d: { num: '4382', status: 's2', miles: 1200, company: 'cM' } }] }); ok(r.s === 200, 'can edit again');
    await LI('owner');
    r = await call('POST', '/api/access/section', { section: 'bogus', allow: [] }); ok(r.s === 400, 'per-section: unknown section refused');
    await LI('owner'); r = await call('POST', '/api/access', { user: memId, deny: [] });
    await LI('mem'); r = await call('POST', '/api/sync', { upserts: [{ c: 'plans', id: 'pX', d: { truck: 't1', name: 'oil' } }] }); ok(r.s === 200, 'after opening, writes work again');
  }

  { // ---- Settings -> Data & backup: "Download all data" and the weekly copy in Telegram (owner only)
    const zlib = require('zlib'), BKM = require('../lib/backup.js'), TGM = require('../lib/telegram.js');
    const bin = (method, url) => new Promise(rs => { const rq = http.request({ port, method, path: url, headers: { Host: 'localhost:' + port, 'X-Requested-With': 'tf', ...(jar ? { Cookie: 'tf_sid=' + jar } : {}) } }, res => { const ch = []; res.on('data', d => ch.push(d)); res.on('end', () => rs({ s: res.statusCode, h: res.headers, b: Buffer.concat(ch) })); }); rq.end(); });
    const unzip = buf => { let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--; const cnt = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16); const out = {};
      for (let i = 0; i < cnt; i++) { const m = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), cs = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), lo = buf.readUInt32LE(p + 42), name = buf.slice(p + 46, p + 46 + nl).toString('utf8'); p += 46 + nl + el + cl;
        const d = buf.slice(lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28), lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28) + cs), raw = m === 8 ? zlib.inflateRawSync(d) : d; out[name] = { raw, ok: BKM.crc32(raw) === crc }; } return out; };
    const owner = async () => { jar = ''; return call('POST', '/api/login', { email: 'boss@example.com', password: 'Correct-Horse-9!' }); };

    // nobody signed in, and a member: no way in
    jar = ''; let z = await bin('GET', '/api/backup/download'); ok(z.s === 401, 'backup: not signed in -> 401 (' + z.s + ')');
    jar = ''; await call('POST', '/api/login', { email: 'mem@example.com', password: 'Purple-Anchor-42' });
    z = await bin('GET', '/api/backup/download'); ok(z.s === 403 && !/zip/.test(z.h['content-type'] || ''), 'backup: a member cannot download all data (403)');
    r = await call('GET', '/api/backup/status'); ok(r.s === 403, 'backup: a member cannot read the backup settings');
    r = await call('POST', '/api/backup/weekly', { on: true }); ok(r.s === 403, 'backup: a member cannot switch the weekly copy on');
    r = await call('POST', '/api/backup/send-now'); ok(r.s === 403, 'backup: a member cannot ask for a copy in Telegram');

    // the owner downloads
    await owner(); SENT.length = 0;
    const todayD = TGM.nowIn((((await call('GET', '/api/state')).j.S || {}).tg || {}).tz).date;   // the company's time zone, like the site's "today"
    z = await bin('GET', '/api/backup/download');
    ok(z.s === 200 && /^application\/zip/.test(z.h['content-type']) && z.h['content-disposition'] === `attachment; filename="topgfleet-data-${todayD}.zip"` && /no-store/.test(z.h['cache-control']) && !z.h['content-encoding'], 'backup: the owner gets a zip, named with the date, not cached, not re-compressed');
    const U = unzip(z.b), tx = k => U[k].raw.toString('utf8');
    ok(Object.keys(U).length === 13 && Object.values(U).every(f => f.ok) && ['README.txt', 'trucks.csv', 'trailers.csv', 'drivers.csv', 'invoices.csv', 'parking.csv', 'documents.csv', 'inspections.csv', 'issues.csv', 'pm_plans.csv', 'service_history.csv', 'shops.csv', 'data.json'].every(k => U[k]), 'backup: 13 intact files (' + Object.keys(U).length + ')');
    const st0 = (await call('GET', '/api/state')).j, T0 = st0.DB.trucks;
    ok(T0.length >= 1 && T0.every(t => tx('trucks.csv').includes(String(t.num))), 'backup: every truck on the site is in trucks.csv (' + T0.length + ')');
    ok(JSON.parse(tx('data.json')).collections.trucks.length === T0.length && JSON.parse(tx('data.json')).collections.trailers.length === st0.DB.trailers.length, 'backup: data.json has every truck and trailer');
    ok(!/sk-test|hooksecret|Correct-Horse|Purple-Anchor/.test(Object.values(U).map(f => f.raw.toString('utf8')).join('\n')), 'backup: no password, key or webhook secret anywhere in the copy');
    await sleep(250);   // the log line is written in the background
    r = await call('GET', '/api/audit'); ok(r.s === 200 && r.j.rows.some(x => x.action === 'backup.download'), 'backup: the download is in the activity log (' + r.s + ' ' + (r.j && r.j.rows ? r.j.rows.slice(0, 6).map(x => x.action).join(',') : JSON.stringify(r.j)) + ')');

    // status, the weekly switch and the Telegram link
    r = await call('GET', '/api/backup/status'); const linked0 = r.j.linked; ok(r.s === 200 && r.j.weekly === false && r.j.enabled === true && r.j.last === null, 'backup: status — weekly off, bot on (' + JSON.stringify(r.j) + ')');
    if (linked0) { await hook('/unlink'); await sleep(200); }
    r = await call('GET', '/api/backup/status'); ok(r.j.linked === false, 'backup: status — owner not linked to Telegram');
    r = await call('POST', '/api/backup/weekly', { on: true }); ok(r.s === 409 && r.j.error === 'not_linked', 'backup: weekly cannot be switched on before Telegram is linked');
    r = await call('POST', '/api/backup/send-now'); ok(r.s === 409 && r.j.error === 'not_linked', 'backup: send-now says "not linked"');
    r = await call('POST', '/api/tg/code'); await hook('/start ' + r.j.code); await sleep(300);
    r = await call('GET', '/api/backup/status'); ok(r.j.linked === true, 'backup: status — linked after /start');
    SENT.length = 0; r = await call('POST', '/api/backup/send-now'); await sleep(200);
    { const d = SENT.filter(x => x.m === 'sendDocument'); ok(r.s === 200 && r.j.ok === true && d.length === 1 && String(d[0].b.chat_id) === '555' && d[0].b.files.length === 1 && d[0].b.files[0] === `topgfleet-data-${todayD}.zip` && /Copy of your fleet data/.test(d[0].b.caption), 'backup: send-now sends the zip as a document to the owner\'s private chat, with a caption (' + JSON.stringify(d.map(x => x.b)) + ')'); }
    r = await call('POST', '/api/backup/weekly', { on: true }); ok(r.s === 200 && r.j.weekly === true, 'backup: weekly switched on');
    r = await call('GET', '/api/backup/status'); ok(r.j.weekly === true && r.j.last === null, 'backup: status — weekly on, nothing sent yet');
    // the weekly job itself
    const X = await TGM.botFor('main'); SENT.length = 0;
    const w = await TGM.weeklyBackup(X, '2026-12-14'); const d1 = SENT.filter(x => x.m === 'sendDocument');
    ok(w.sent === 1 && d1.length === 1 && String(d1[0].b.chat_id) === '555' && /2026-12-14/.test(d1[0].b.caption) && d1[0].b.files[0] === 'topgfleet-data-2026-12-14.zip', 'backup: the weekly job sends the copy to the owner (' + JSON.stringify(w) + ')');
    r = await call('GET', '/api/backup/status'); ok(typeof r.j.last === 'number' && Date.now() - r.j.last < 60e3 && r.j.lastOk === true, 'backup: the weekly job remembers when it last ran');
    // when it is due: Monday, the morning-summary hour, once a day
    const H = +process.env.DIGEST_HOUR || 8;
    ok(TGM.backupDue({ h: H, date: '2026-12-14' }, {}) === true, 'due: Monday at the morning hour');
    ok(TGM.backupDue({ h: H, date: '2026-12-14' }, { backup: '2026-12-14' }) === false, 'due: not twice on the same Monday');
    ok(TGM.backupDue({ h: H, date: '2026-12-14' }, { backup: '2026-12-07' }) === true, 'due: again the next Monday');
    ok(TGM.backupDue({ h: H, date: '2026-12-15' }, {}) === false && TGM.backupDue({ h: H, date: '2026-12-20' }, {}) === false, 'due: not on a Tuesday or a Sunday');
    ok(TGM.backupDue({ h: (H + 5) % 24, date: '2026-12-14' }, {}) === false && TGM.backupDue(null, {}) === false, 'due: not at another hour');
    // a failing send is reported, not hidden
    { const real = global.fetch; global.fetch = async (u, o) => String(u).endsWith('/sendDocument') ? { json: async () => ({ ok: false, description: 'chat not found' }) } : real(u, o);
      r = await call('POST', '/api/backup/send-now'); ok(r.s === 502 && r.j.ok === false && r.j.error === 'failed', 'backup: when Telegram refuses, send-now says it failed (502)');
      const w2 = await TGM.weeklyBackup(X, '2026-12-21'); ok(w2.sent === 0 && w2.failed === 1, 'backup: the weekly job counts the failure');
      r = await call('GET', '/api/backup/status'); ok(r.j.lastOk === false, 'backup: status shows the last weekly copy did not arrive');
      global.fetch = real; }
    // switched off: nothing is sent
    r = await call('POST', '/api/backup/weekly', { on: false }); ok(r.s === 200 && r.j.weekly === false, 'backup: weekly switched off');
    SENT.length = 0; const w3 = await TGM.weeklyBackup(X, '2026-12-28'); ok(w3.skipped === 'off' && !SENT.some(x => x.m === 'sendDocument'), 'backup: off means nothing is sent');
    await sleep(250);
    r = await call('GET', '/api/audit'); ok(['backup.weekly', 'backup.send'].every(a => r.j.rows.some(x => x.action === a)), 'backup: the switch and the manual send are in the activity log');
    await hook('/unlink'); await sleep(200);
  }
  console.log(errs.length ? `\n${errs.length} FAILED of ${n}` : `\nALL ${n} TG CHECKS PASSED`);
  srv.close(); await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(errs.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
