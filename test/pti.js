'use strict';
// PTI bot test: driver groups linked by name, videos, trigger word, album to the Outsource group, reminders, site API (fake Telegram, no network).
const path = require('path'), fs = require('fs'), os = require('os'), http = require('http');
const EP = require('embedded-postgres').default;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfpg3-')); try { fs.chmodSync(dir, 0o777); if (process.getuid() === 0) require('child_process').execSync('chown -R postgres ' + dir); } catch {}
const SENT = [], FILEGETS = []; const realFetch = global.fetch; let topicN = 100;
global.fetch = async (u, o) => {
  if (String(u).startsWith('https://api.telegram.org/bot')) {
    const m = String(u).split('/').pop(); const form = o && o.body && typeof o.body !== 'string'; const b = o && typeof o.body === 'string' ? JSON.parse(o.body) : form ? Object.fromEntries([...o.body.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : '[file]'])) : {}; SENT.push({ m, b, form });
    const res = m === 'getMe' ? { ok: true, result: { username: 'testbot', id: 7 } } : m === 'getFile' ? (String(b.file_id) === 'BADGET' ? { ok: false, description: 'Bad Request: wrong file_id' } : { ok: true, result: { file_id: b.file_id, file_path: 'photos/' + b.file_id + '.bin', file_size: 120 } }) : String(b.chat_id) === '-100999' ? { ok: false, description: 'Bad Request: chat not found' } : String(b.chat_id) === '-5396518928' ? { ok: false, description: 'Bad Request: group chat was upgraded to a supergroup chat', parameters: { migrate_to_chat_id: -1005953803059 } } : String(b.chat_id) === '-5400000001' ? { ok: false, description: 'Bad Request: group chat was upgraded to a supergroup chat', parameters: { migrate_to_chat_id: -1005400000009 } } : String(b.chat_id) === '-5400000002' ? { ok: false, description: 'Bad Request: group chat was upgraded to a supergroup chat', parameters: { migrate_to_chat_id: -1005400000010 } } : String(b.chat_id) === '-4009999' && m === 'sendMessage' ? { ok: false, description: 'Bad Request: have no rights to send a message' } : m === 'getChat' ? { ok: true, result: { id: +b.chat_id, type: String(b.chat_id).startsWith('-100') ? 'supergroup' : 'group', title: 'Chat ' + b.chat_id } } : m === 'getChatMember' ? { ok: true, result: String(b.chat_id) === '-4009999' ? { status: 'restricted', can_send_messages: false } : { status: 'member' } } : form && m === 'sendVideo' ? { ok: true, result: { message_id: 2, video: { file_id: 'TGVID' } } } : form && m === 'sendPhoto' ? { ok: true, result: { message_id: 3, photo: [{ file_id: 'TGPIC' }] } } : form && m === 'sendMediaGroup' ? { ok: false, description: 'Request Entity Too Large' } : m === 'createForumTopic' ? { ok: true, result: { message_thread_id: ++topicN, name: b.name } } : String(b.chat_id) === '-100999' ? { ok: false, description: 'Bad Request: chat not found' } : { ok: true, result: { message_id: 1 } };
    return { json: async () => res };
  }
  if (String(u).startsWith('https://api.telegram.org/file/bot')) { const fid = String(u).split('/').pop().replace(/\.bin$/, ''); FILEGETS.push(fid);
    const bytes = /^NOTJPG/.test(fid) ? Buffer.from('this is not a picture') : /^PDF/.test(fid) ? Buffer.from('%PDF-1.4 fake ' + fid) : /^PNG/.test(fid) ? Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG fake ' + fid)]) : Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('JFIF fake photo ' + fid)]);
    return { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) }; }
  return realFetch(u, o);
};
(async () => {
  const pg = new EP({ databaseDir: dir, user: 'tf', password: 'tf', port: 54333, persistent: false });
  await pg.initialise(); await pg.start(); await pg.createDatabase('tf');
  Object.assign(process.env, { DATABASE_URL: 'postgres://tf:tf@localhost:54333/tf', APP_SECRET: 'z'.repeat(40), RATE_LOGIN_MAX: '1000', ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'Correct-Horse-9!', DATA_DIR: path.join(os.tmpdir(), 'tff3-' + process.pid), TELEGRAM_BOT_TOKEN: '123:TESTTOKEN', TELEGRAM_WEBHOOK_SECRET: 'hooksecret-hooksecret-1234567890' });
  const { app, bootstrap } = require('../server.js'); await bootstrap();
  const srv = app.listen(0), port = srv.address().port; let jar = '', n = 0; const errs = [];
  const call = (method, url, body, h = {}) => new Promise(r => { const data = body === undefined ? null : JSON.stringify(body);
    const rq = http.request({ port, method, path: url, headers: { Host: 'localhost:' + port, 'X-Requested-With': 'tf', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(jar ? { Cookie: 'tf_sid=' + jar } : {}), ...h } }, res => { let b = ''; res.on('data', d => b += d); res.on('end', () => { const sc = res.headers['set-cookie']; if (sc) { const m = /tf_sid=([^;]*)/.exec(sc[0]); if (m) jar = m[1]; } let j; try { j = JSON.parse(b); } catch {} r({ s: res.statusCode, j }); }); }); if (data) rq.write(data); rq.end(); });
  const ok = (c, m) => { n++; if (!c) { errs.push(m); console.log('  FAIL', m); } };
  const sleep = ms => new Promise(z => setTimeout(z, ms));
  const H = { 'X-Telegram-Bot-Api-Secret-Token': 'hooksecret-hooksecret-1234567890' };
  let uid = 100; const upd = u => call('POST', '/tg/hook', { update_id: ++uid, ...u }, H);
  let lastMid = 0; const msg = (chat, title, extra) => upd({ message: { message_id: (lastMid = ++uid), date: Math.floor(Date.now() / 1000), chat: { id: chat, type: 'supergroup', title }, from: { id: 9001, first_name: 'Clay' }, ...extra } });
  let r = await call('POST', '/api/login', { email: 'boss@example.com', password: 'Correct-Horse-9!' }); ok(r.s === 200, 'login');
  r = await call('POST', '/api/sync', { kv: { comps: [{ id: 'c1', n: 'RAWDEAL LOGISTICS LLC' }, { id: 'c2', n: 'TURAN CARGO' }], stat: [{ id: 's1', n: 'Active', w: true }, { id: 's2', n: 'In Shop', w: false }], ptiOff: ['s2'], tg: { tz: 'America/Chicago', ptiGrp: '-100500', ptiTime: '09:30', ptiOn: true }, ptiTrig: 'pti ok, accepted' },
    upserts: [{ c: 'trucks', id: 't1', d: { num: '8136', company: 'c1', status: 's1' } }, { c: 'trucks', id: 't2', d: { num: '#3522 - PATRICK PETIT', company: 'c2', status: 's1' } }, { c: 'trucks', id: 't3', d: { num: '04', company: 'c1', status: 's1' } }, { c: 'trucks', id: 't4', d: { num: '04', company: 'c2', status: 's2' } },
      { c: 'drivers', id: 'd1', d: { name: 'Clay Jayshon', truck: 't1' } }] });
  ok(r.s === 200, 'setup saved (trigger word, PTI group, statuses)');
  r = await call('POST', '/api/sync', { kv: { tg: { ptiTime: '9:30' } } }); ok(r.s === 400, 'a bad reminder time is refused');

  // the bot is added to driver groups: linked from the group name
  SENT.length = 0; await upd({ my_chat_member: { chat: { id: -1007001, type: 'supergroup', title: 'RAWDEAL 8136 Clay Jayshon' }, new_chat_member: { status: 'member', user: { id: 7 } } } }); await sleep(300);
  let st = (await call('GET', '/api/state')).j.DB;
  ok(st.trucks.find(t => t.id === 't1').tg === '-1007001' && !SENT.some(x => x.m === 'sendMessage' && String(x.b.chat_id) === '-1007001'), 'added to "RAWDEAL 8136 Clay Jayshon" → linked to truck 8136 (RAWDEAL), nothing written in the group');
  await upd({ my_chat_member: { chat: { id: -1007002, type: 'supergroup', title: '3522 Patrick' }, new_chat_member: { status: 'member', user: { id: 7 } } } }); await sleep(200);
  await upd({ my_chat_member: { chat: { id: -1007003, type: 'supergroup', title: 'Truck 04 Demetrious' }, new_chat_member: { status: 'member', user: { id: 7 } } } }); await sleep(200);
  await upd({ my_chat_member: { chat: { id: -1007004, type: 'supergroup', title: 'TURAN 04 team' }, new_chat_member: { status: 'member', user: { id: 7 } } } }); await sleep(200);
  st = (await call('GET', '/api/state')).j.DB;
  ok(st.trucks.find(t => t.id === 't2').tg === '-1007002', 'a truck number written with its driver ("#3522 - PATRICK PETIT") is found');
  ok(!st.trucks.some(t => t.tg === '-1007003') && st.trucks.find(t => t.id === 't4').tg === '-1007004', 'number in two companies: no company in the name → not linked; company in the name → that company’s truck');
  r = await call('GET', '/api/pti'); ok(r.s === 200 && r.j.groups.some(g => g.chat === '-1007003' && !g.truck), 'the unmatched group is listed for the owner');
  r = await call('POST', '/api/pti/link', { chat: '-1007003', truck: 't3' }); st = (await call('GET', '/api/state')).j.DB; ok(r.s === 200 && st.trucks.find(t => t.id === 't3').tg === '-1007003', 'the owner links it by hand');

  // reminders: once a day, OFF statuses skipped, a gone group unlinked
  SENT.length = 0; r = await call('POST', '/api/pti/remind-now', {}); await sleep(200);
  const rem = SENT.filter(x => x.m === 'sendMessage');
  ok(r.j.linked === 4 && r.j.off === 1 && r.j.done === 0, 'send now says why some were skipped (Count as OFF status)');
  ok(r.s === 200 && r.j.sent === 3 && rem.some(x => String(x.b.chat_id) === '-1007001' && /PTI/.test(x.b.text) && /8136/.test(x.b.text)) && !rem.some(x => String(x.b.chat_id) === '-1007004'), 'reminders go to every linked truck not done (In Shop = OFF is skipped)');

  // driver posts 2 videos, a stranger says the trigger word, then the team member replies
  const vid = (fid, dur) => msg(-1007001, 'RAWDEAL 8136 Clay Jayshon', { video: { file_id: fid, duration: dur } });
  await vid('V1', 40); await vid('V2', 55); await sleep(200);
  const v2 = lastMid;
  SENT.length = 0; await msg(-1007001, 'RAWDEAL 8136 Clay Jayshon', { text: 'pti ok', from: { id: 4242, first_name: 'Stranger' }, reply_to_message: { message_id: v2, date: Math.floor(Date.now() / 1000), from: { id: 9001 }, video: { file_id: 'V2', duration: 55 } } }); await sleep(300);
  ok(!SENT.some(x => /sendMediaGroup|sendVideo/.test(x.m)), 'the trigger word from someone not on the team does nothing');
  r = await call('POST', '/api/tg/code'); await upd({ message: { message_id: ++uid, date: Math.floor(Date.now() / 1000), text: '/start ' + r.j.code, chat: { id: 5555, type: 'private' }, from: { id: 5555 } } }); await sleep(300);
  SENT.length = 0; await msg(-1007001, 'RAWDEAL 8136 Clay Jayshon', { text: 'PTI OK 👍', from: { id: 5555, first_name: 'Boss' }, reply_to_message: { message_id: v2, date: Math.floor(Date.now() / 1000), from: { id: 9001 }, video: { file_id: 'V2', duration: 55 } } }); await sleep(400);
  const alb = SENT.find(x => x.m === 'sendMediaGroup');
  ok(alb && String(alb.b.chat_id) === '-100500' && alb.b.media.length === 2 && alb.b.media.map(x => x.media).join() === 'V1,V2' && /Unit 8136<\/b> · RAWDEAL LOGISTICS LLC/.test(alb.b.media[0].caption) && /Clay Jayshon/.test(alb.b.media[0].caption) && /🕑 \d{1,2}:\d\d [AP]M/.test(alb.b.media[0].caption), 'team member replies with the trigger → both videos go as ONE album to the PTI group, unit + company under it');
  ok(/✅ CIO/.test(alb.b.media[0].caption) && !/Owner/.test(alb.b.media[0].caption), 'the album says it was accepted by CIO: the owner stays anonymous in the PTI group too (' + String(alb.b.media[0].caption).split('\n').pop() + ')');
  ok(SENT.some(x => x.m === 'createForumTopic' && /RAWDEAL LOGISTICS/.test(x.b.name)) && alb.b.message_thread_id === 101, 'no RAWDEAL topic yet → one is made and the album goes into it');
  ok(SENT.some(x => x.m === 'sendMessage' && String(x.b.chat_id) === '-1007001' && /PTI accepted/.test(x.b.text)), 'the driver group is told the PTI is accepted');
  { const acc1 = SENT.find(x => x.m === 'sendMessage' && String(x.b.chat_id) === '-1007001' && /PTI accepted/.test(x.b.text));
    ok(acc1 && acc1.b.text === '✅ PTI accepted for unit <b>8136</b> (2 photos / videos). Thank you! The next PTI is due next week.' && !/this week|a week|Saturday|twice/.test(acc1.b.text), '1 PTI a week: the short text, nothing about "twice a week" (' + (acc1 && acc1.b.text) + ')'); }
  // photos count too, and only what came after the last accepted PTI is sent next time
  await msg(-1007001, 'RAWDEAL 8136 Clay Jayshon', { photo: [{ file_id: 'P1s' }, { file_id: 'P1' }] }); const p1 = lastMid; await sleep(100);
  await msg(-1007001, 'RAWDEAL 8136 Clay Jayshon', { photo: [{ file_id: 'P2' }] }); await sleep(100);
  await msg(-1007001, 'RAWDEAL 8136 Clay Jayshon', { photo: [{ file_id: 'OLD' }], date: Math.floor(Date.now() / 1000) - 3600 }); await sleep(100);   // an hour earlier: not part of this PTI
  await msg(-1007001, 'RAWDEAL 8136 Clay Jayshon', { photo: [{ file_id: 'LATE' }], date: Math.floor(Date.now() / 1000) + 20 * 60 }); await sleep(100);   // 20 min later: not part of it
  SENT.length = 0; await msg(-1007001, 'RAWDEAL 8136 Clay Jayshon', { text: 'pti ok', from: { id: 5555, first_name: 'Boss' }, reply_to_message: { message_id: p1, date: Math.floor(Date.now() / 1000), from: { id: 9001 }, photo: [{ file_id: 'P1' }] } }); await sleep(400);
  const pa = SENT.find(x => x.m === 'sendMediaGroup');
  ok(pa && pa.b.media.map(x => x.type + ':' + x.media).join() === 'photo:P1,photo:P2', 'a reply to a PHOTO works: only the photos sent within 10 min of it go (largest size), as one album; earlier/later ones and the videos already sent are not included');
  // a topic made by people is learnt from messages in it
  await upd({ message: { message_id: ++uid, date: Math.floor(Date.now() / 1000), message_thread_id: 77, is_topic_message: true, text: 'hi', chat: { id: -100500, type: 'supergroup', title: 'PTI Outsource' }, from: { id: 1 }, reply_to_message: { message_id: 77, forum_topic_created: { name: 'TURAN' } } } }); await sleep(200);
  await msg(-1007002, '3522 Patrick', { video: { file_id: 'W1', duration: 90 } }); await sleep(100); const w1 = lastMid;
  SENT.length = 0; await msg(-1007002, '3522 Patrick', { text: 'accepted', from: { id: 5555, first_name: 'Boss' }, reply_to_message: { message_id: w1, date: Math.floor(Date.now() / 1000), from: { id: 9001 }, video: { file_id: 'W1', duration: 90 } } }); await sleep(400);
  const one = SENT.find(x => x.m === 'sendVideo');
  ok(one && one.b.video === 'W1' && one.b.message_thread_id === 77 && /TURAN CARGO/.test(one.b.caption) && !SENT.some(x => x.m === 'createForumTopic'), 'one video → sent as a video into the existing "TURAN" topic (learnt from the group)');
  // done for the week: no more reminders
  SENT.length = 0; r = await call('POST', '/api/pti/remind-now', {}); await sleep(200);
  ok(r.j.sent === 1 && !SENT.some(x => x.m === 'sendMessage' && ['-1007001', '-1007002'].includes(String(x.b.chat_id))), 'after the PTI is accepted, that truck is not asked again this week');

  // the site report
  r = await call('GET', '/api/pti'); const wk = Object.keys(r.j.weeks).sort().pop(), W = r.j.weeks[wk];
  ok(W.t1.done && W.t1.n === 4, 'report: truck 8136 done with 4 files (2 videos + 2 photos)');
  ok((W.t3.rem || []).length === 1 && !W.t3.done, 'report: truck 04 reminded (one day counted once), not done');
  r = await call('POST', '/api/pti/note', { week: wk, truck: 't3', note: 'Home time' }); ok(r.s === 200 && r.j.r.note === 'Home time', 'a reason is saved');
  r = await call('POST', '/api/pti/mark', { week: wk, truck: 't3', done: true }); ok(r.s === 200 && r.j.r.done && r.j.r.src === 'site', 'marked sent from the site');
  r = await call('POST', '/api/pti/mark', { week: 'x', truck: 't3', done: true }); ok(r.s === 400, 'bad week refused');

  // the weekly plan: stickers (Sunday) + daily messages, the driver tagged; media uploaded once, then Telegram's id reused
  const raw = (url, buf, type, name) => new Promise(z => { const rq = http.request({ port, method: 'POST', path: url, headers: { Host: 'localhost:' + port, 'X-Requested-With': 'tf', 'Content-Type': type, 'Content-Length': buf.length, 'X-Filename': name, Cookie: 'tf_sid=' + jar } }, res => { let b = ''; res.on('data', d => b += d); res.on('end', () => { let j; try { j = JSON.parse(b); } catch {} z({ s: res.statusCode, j }); }); }); rq.write(buf); rq.end(); });
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(200)]);
  r = await raw('/api/pti/media', mp4, 'video/mp4', 'how-to-pti.mp4'); ok(r.s === 200 && r.j.id && r.j.mime === 'video/mp4', 'a sticker video is uploaded');
  const vidId = r.j.id;
  r = await raw('/api/pti/media', Buffer.from('not a video at all'), 'video/mp4', 'x.mp4'); ok(r.s === 400, 'a fake video is refused');
  { const g = await new Promise(z => http.get({ port, path: '/api/files/' + vidId, headers: { Host: 'localhost:' + port, Range: 'bytes=0-9', Cookie: 'tf_sid=' + jar } }, res => { let n = 0; res.on('data', d => n += d.length); res.on('end', () => z({ s: res.statusCode, n, cc: res.headers['cache-control'] || '', ct: res.headers['content-type'] })); }));
    ok(g.s === 206 && g.n === 10 && /immutable/.test(g.cc) && g.ct === 'video/mp4', 'a video is served in parts (Range) and the browser keeps it — not downloaded again each time'); }
  const days = {}; for (let d = 1; d <= 7; d++) days[d] = { stk: 's1' }; days[3] = { stk: 's2', text: 'good day brother, please do not forget to send PTI video today ({unit})' };
  r = await call('POST', '/api/sync', { kv: { ptiCfg: { tagPos: 'start', stickers: [{ id: 's1', file: vidId, mime: 'video/mp4', name: 'how-to-pti.mp4', cap: 'Hello! This is how the PTI is done.' }, { id: 's2', file: vidId, mime: 'video/mp4', name: 'b.mp4', cap: 'Part 2 for {unit}' }], days } } });
  ok(r.s === 200, 'stickers and daily messages saved');
  r = await call('POST', '/api/sync', { kv: { ptiCfg: { stickers: [{ cap: 'x'.repeat(1200) }] } } }); ok(r.s === 400, 'a too long caption is refused');
  // the driver writes in his group (with a username): the bot learns him; his name is in the group name → he is tagged
  await msg(-1007003, 'RAWDEAL 04 Demetrious', { text: 'hello', from: { id: 7777, first_name: 'Demetrious', last_name: 'Lewis', username: 'demlewis' } }); await sleep(200);
  r = await call('GET', '/api/pti'); let gg = r.j.groups.find(g => g.chat === '-1007003');
  ok(gg && gg.tags.length === 0 && gg.sug.length === 1 && gg.sug[0].u === 'demlewis' && gg.members.some(m => m.id === '7777'), 'the driver is found by his name in the group name — only a SUGGESTION, nobody is tagged by itself');
  r = await call('GET', '/api/pti/preview?chat=-1007003&day=1'); ok(r.s === 200 && r.j.p.items.length === 1 && !/@/.test(r.j.p.items[0].text), 'nothing is tagged until the driver is typed in by hand');
  await call('POST', '/api/pti/group', { chat: '-1007003', drv: '@demlewis' }); r = await call('GET', '/api/pti'); gg = r.j.groups.find(g => g.chat === '-1007003');
  ok(gg.drvSet && gg.tags[0].u === 'demlewis' && gg.sug.length === 0, 'typed in by hand → he is tagged (@demlewis)');
  r = await call('GET', '/api/pti/preview?chat=-1007003&day=1');
  ok(r.s === 200 && r.j.p.items.length === 1 && r.j.p.items[0].file === vidId && /^@demlewis Hello! This is how the PTI is done\./.test(r.j.p.items[0].text), 'a day sends the sticker chosen for it (video + caption, the driver tagged)');
  r = await call('GET', '/api/pti/preview?chat=-1007003&day=3'); ok(r.j.p.items.length === 2 && r.j.p.items[0].text === 'Part 2 for 04' && r.j.p.items[1].text === '@demlewis good day brother, please do not forget to send PTI video today (04)', 'another day another sticker (sticker 2), then the extra text — the driver is tagged only in the extra text');
  await call('POST', '/api/sync', { kv: { ptiCfg: { tagPos: 'start', stickers: [{ id: 't1', cap: 'Weekly PTI is mandatory!' }], days: { 5: { stk: 't1' } } } } });
  r = await call('GET', '/api/pti/preview?chat=-1007003&day=5'); ok(r.j.p.items.length === 1 && !r.j.p.items[0].file && r.j.p.items[0].text === '@demlewis Weekly PTI is mandatory!', 'a sticker can be just a text (no video); with no extra text the driver is tagged in it');
  r = await call('POST', '/api/sync', { kv: { ptiCfg: { tagPos: 'end', stickers: [], days: { 3: { text: 'Sir {driver}, PTI please' } } } } });
  r = await call('GET', '/api/pti/preview?chat=-1007003&day=3'); ok(r.j.p.items[0].text === 'Sir @demlewis, PTI please', '{driver} puts the tag where it is written');
  r = await call('GET', '/api/pti/preview?chat=-1007003&day=4'); ok(/please do not forget to send the PTI video today for unit 04/i.test(r.j.p.items[0].text) && /\n@demlewis$/.test(r.j.p.items[0].text), 'an empty day sends the standard reminder; tag at the end when chosen');
  r = await call('POST', '/api/pti/group', { chat: '-1007003', drv: '@William, 123456789' }); r = await call('GET', '/api/pti/preview?chat=-1007003&day=3');
  ok(r.j.p.items[0].text === 'Sir @William <a href="tg://user?id=123456789">driver</a>, PTI please', 'the driver set by hand: @username, or a Telegram id (a mention link)');
  await call('POST', '/api/pti/group', { chat: '-1007003', drv: '' }); r = await call('GET', '/api/pti'); gg = r.j.groups.find(g => g.chat === '-1007003'); ok(gg.tags.length === 0 && !gg.drvSet && gg.sug[0].u === 'demlewis', 'cleared → nobody is tagged, the suggestion comes back');
  await call('POST', '/api/pti/group', { chat: '-1007003', drv: '@demlewis' });
  // real sending with media: uploaded the first time, Telegram's id after that
  await call('POST', '/api/sync', { kv: { ptiCfg: { tagPos: 'start', stickers: [{ id: 's1', file: vidId, mime: 'video/mp4', name: 'a.mp4', cap: 'How to do the PTI' }, { id: 's2', file: vidId, mime: 'video/mp4', name: 'b.mp4', cap: 'Part 2' }], days: Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map(d => [d, { stk: 's1' }])) } } });
  await call('POST', '/api/pti/mark', { week: wk, truck: 't3', done: false });
  SENT.length = 0; await call('POST', '/api/pti/remind-now', {}); await sleep(300);
  const up = SENT.find(x => x.m === 'sendVideo' && x.form && String(x.b.chat_id) === '-1007003');
  ok(up && up.b.video === '[file]' && /^@demlewis /.test(up.b.caption), 'the video is uploaded to the group with the caption, the driver tagged');
  SENT.length = 0; await call('POST', '/api/pti/remind-now', {}); await sleep(300);
  const again = SENT.find(x => x.m === 'sendVideo' && String(x.b.chat_id) === '-1007003');
  ok(again && !again.form && again.b.video === 'TGVID', 'next time Telegram’s file id is reused (no upload again)');
  // a sticker with several videos / photos → one album, the caption (tag) under the first; new files uploaded in the same request
  r = await raw('/api/pti/media', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(100)]), 'image/png', 'dash.png'); const picId = r.j.id;
  await call('POST', '/api/sync', { kv: { ptiCfg: { tagPos: 'start', stickers: [{ id: 's1', files: [{ file: vidId, mime: 'video/mp4', name: 'a.mp4' }, { file: picId, mime: 'image/png', name: 'dash.png' }], cap: 'Two parts' }], days: Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map(d => [d, { stk: 's1' }])) } } });
  r = await call('GET', '/api/pti/preview?chat=-1007003&day=2'); ok(r.j.p.items[0].files.length === 2 && /^@demlewis Two parts$/.test(r.j.p.items[0].text), 'preview: a sticker with 2 files');
  SENT.length = 0; await call('POST', '/api/pti/remind-now', {}); await sleep(300);
  const alb2 = SENT.find(x => x.m === 'sendMediaGroup' && String(x.b.chat_id) === '-1007003'), md = alb2 && (typeof alb2.b.media === 'string' ? JSON.parse(alb2.b.media) : alb2.b.media);
  const pre = SENT.findIndex(x => x.m === 'sendPhoto' && x.form && String(x.b.chat_id) === '-100500' && x.b.disable_notification === 'true'), del = SENT.findIndex(x => x.m === 'deleteMessage' && String(x.b.chat_id) === '-100500');
  ok(pre >= 0 && del > pre && SENT.indexOf(alb2) > del, 'a new file is first uploaded on its own (quietly, to the PTI group, then deleted) — never several big files in one request');
  ok(alb2 && !alb2.form && md.length === 2 && md[0].type === 'video' && md[0].media === 'TGVID' && md[1].type === 'photo' && md[1].media === 'TGPIC' && /^@demlewis Two parts$/.test(md[0].caption), 'then the album goes with Telegram ids only (no upload, no 50 MB limit), caption + tag under the first');
  await call('POST', '/api/sync', { kv: { ptiCfg: { tagPos: 'end', stickers: [{ id: 'tx', cap: '❗❗❗ WEEKLY TRUCK PTI ❗❗❗' }, { id: 'v', files: [{ file: vidId, mime: 'video/mp4', name: 'a.mp4', poster: picId }], cap: 'x' }], days: Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map(d => [d, { stk: 'tx' }])) } } });
  SENT.length = 0; r = await call('POST', '/api/pti/remind-now', {}); await sleep(200);
  ok(r.s === 200 && SENT.some(x => x.m === 'sendMessage' && String(x.b.chat_id) === '-1007003' && x.b.text === '❗❗❗ WEEKLY TRUCK PTI ❗❗❗\n@demlewis'), 'a text-only sticker on the day: sent as a message, the driver tagged (' + r.s + ' ' + JSON.stringify(r.j).slice(0, 200) + ')');
  r = await call('GET', '/api/pti'); ok(Object.values(r.j.weeks[wk].t3.remAt || {}).length >= 1, 'the time of each reminder is kept for the report');

  // a company's own plan for a day (the other days follow All companies)
  await call('POST', '/api/sync', { kv: { ptiCfg: { tagPos: 'start', stickers: [{ id: 'g', cap: 'General text' }, { id: 'r', cap: 'RAWDEAL text' }], days: { 2: { stk: 'g' }, 3: { stk: 'g' } }, co: { c1: { days: { 2: { stk: 'r' } } } } } } });
  r = await call('GET', '/api/pti/preview?chat=-1007003&day=2'); ok(r.j.p.items[0].text === '@demlewis RAWDEAL text', 'a company can change a day for itself (RAWDEAL truck gets the RAWDEAL sticker)');
  r = await call('GET', '/api/pti/preview?chat=-1007003&day=3'); ok(r.j.p.items[0].text === '@demlewis General text', 'a day it did not change follows All companies');
  r = await call('GET', '/api/pti/preview?chat=-1007002&day=2'); ok(/General text$/.test(r.j.p.items[0].text), 'another company keeps the All companies plan');
  // send now for one company only
  await call('POST', '/api/pti/mark', { week: wk, truck: 't3', done: false });
  SENT.length = 0; r = await call('POST', '/api/pti/remind-now', { co: 'c2' }); await sleep(200);
  ok(r.s === 200 && !SENT.some(x => String(x.b.chat_id) === '-1007003'), 'Send now with a company chosen: only that company’s groups');
  // the company topic chosen on the site
  r = await call('POST', '/api/pti/topic', { co: 'c1', thread: 'https://t.me/c/1234567/88/990' }); ok(r.s === 200 && r.j.coTopic.c1 === '88', 'a company’s topic set from a message link');
  r = await call('GET', '/api/pti'); ok(r.j.coTopic.c1 === '88' && r.j.topics.some(x => x.name === 'TURAN'), 'the site sees the topics and the choice');
  r = await call('POST', '/api/pti/topic', { co: 'c1', thread: 'nonsense' }); ok(r.s === 400, 'a wrong link is refused');
  // the bot leaves a group from the site
  SENT.length = 0; r = await call('POST', '/api/pti/group', { chat: '-1007010', leave: true }); st = (await call('GET', '/api/state')).j.DB;
  ok(r.s === 200 && SENT.some(x => x.m === 'leaveChat' && String(x.b.chat_id) === '-1007010') && !st.trucks.some(t => t.tg === '-1007010') && !(await call('GET', '/api/pti')).j.groups.some(g => g.chat === '-1007010'), 'Remove the bot: it leaves the Telegram group, the truck is unlinked, the group is off the list');
  // the PTI group was turned into a supergroup (topics on): its id changed — the bot follows the new id by itself
  await call('POST', '/api/sync', { kv: { tg: { tz: 'America/Chicago', ptiGrp: '-5396518928', ptiTime: '09:30', ptiOn: true } } });
  await call('POST', '/api/pti/mark', { week: wk, truck: 't1', done: false });
  await msg(-1007001, 'RAWDEAL 8136 Clay Jayshon', { video: { file_id: 'M1', duration: 30 } }); const m1 = lastMid; await sleep(100);
  SENT.length = 0; await msg(-1007001, 'RAWDEAL 8136 Clay Jayshon', { text: 'pti ok', from: { id: 5555, first_name: 'Boss' }, reply_to_message: { message_id: m1, date: Math.floor(Date.now() / 1000), from: { id: 9001 }, video: { file_id: 'M1' } } }); await sleep(500);
  st = (await call('GET', '/api/state')).j;
  ok(SENT.some(x => /sendVideo|sendMediaGroup/.test(x.m) && String(x.b.chat_id) === '-1005953803059') && st.S.tg.ptiGrp === '-1005953803059', 'the PTI group became a supergroup: the PTI goes to its new id, and the new id is saved');
  r = await call('POST', '/api/pti/repost', { week: wk, truck: 't1' }); ok(r.s === 200 && r.j.ok, 'an accepted PTI can be sent to the PTI group again');
  { const Q = require('../lib/db').q, row = (await Q("SELECT value FROM kv WHERE ws='main' AND key='ptiBot'")).rows[0], v = row && row.value;   // an acceptance written before the owner was anonymous carries his real name
    if (v && v.weeks && v.weeks[wk] && v.weeks[wk].t1) { v.weeks[wk].t1.by = 'Owner'; await Q("UPDATE kv SET value=$1 WHERE ws='main' AND key='ptiBot'", [JSON.stringify(v)]); }
    SENT.length = 0; r = await call('POST', '/api/pti/repost', { week: wk, truck: 't1' }); await sleep(200);
    const al = SENT.find(x => /sendVideo|sendMediaGroup/.test(x.m)), md = al && (typeof al.b.media === 'string' ? JSON.parse(al.b.media) : al.b.media), cp = al ? String(al.b.caption || (md && md[0] && md[0].caption) || '') : '';
    ok(r.s === 200 && r.j.ok && /✅ CIO/.test(cp) && !/Owner/.test(cp), 'sent again from an old record that names him: the group reads CIO (' + cp.split('\n').pop() + ')'); }
  // a gone group is unlinked; a renamed group is re-linked
  await call('POST', '/api/pti/mark', { week: wk, truck: 't3', done: false });
  await call('POST', '/api/pti/link', { chat: '-100999', truck: 't3' }); SENT.length = 0; await call('POST', '/api/pti/remind-now', {}); st = (await call('GET', '/api/state')).j.DB;
  ok(!st.trucks.find(t => t.id === 't3').tg, 'a group the bot is no longer in is unlinked');
  await msg(-1007003, 'Truck 04 Demetrious', { new_chat_title: 'RAWDEAL 04 Demetrious' }); await sleep(300); st = (await call('GET', '/api/state')).j.DB;
  ok(st.trucks.find(t => t.id === 't3').tg === '-1007003', 'renaming a group to include the company re-links it');
  await upd({ my_chat_member: { chat: { id: -1007003, type: 'supergroup', title: 'x' }, new_chat_member: { status: 'kicked', user: { id: 7 } } } }); await sleep(200); st = (await call('GET', '/api/state')).j.DB;
  ok(!st.trucks.find(t => t.id === 't3').tg, 'bot removed from a group → the truck is unlinked');
  // a group the bot could not match: a name for the site, or added by its id; or hidden as not a driver group
  await upd({ my_chat_member: { chat: { id: -1007010, type: 'supergroup', title: 'FOREVER TEAM' }, new_chat_member: { status: 'member', user: { id: 7 } } } }); await sleep(200);
  r = await call('POST', '/api/pti/group', { chat: '-1007010', name: 'RAWDEAL 8136 spare' }); st = (await call('GET', '/api/state')).j.DB;
  ok(r.s === 200 && r.j.truck === 't1' && st.trucks.find(t => t.id === 't1').tg === '-1007010', 'a name given on the site is matched like a group name → linked');
  r = await call('GET', '/api/pti'); ok(r.j.groups.some(g => g.chat === '-1007010' && g.alias === 'RAWDEAL 8136 spare' && g.title === 'FOREVER TEAM'), 'the site name is kept; the Telegram name is not changed');
  r = await call('POST', '/api/pti/group', { chat: '-1007020', name: 'whatever', truck: 't2' }); st = (await call('GET', '/api/state')).j.DB;
  ok(r.s === 200 && st.trucks.find(t => t.id === 't2').tg === '-1007020', 'a group added by its id with a truck picked');
  r = await call('POST', '/api/pti/group', { chat: '-1007030', name: 'no number here' }); ok(r.s === 200 && r.j.truck === '', 'no truck in the name: saved, not linked');
  r = await call('POST', '/api/pti/group', { chat: '-1007030', drop: true }); r = await call('GET', '/api/pti'); ok(r.j.groups.some(g => g.chat === '-1007030' && g.ign), 'not a driver group: hidden');
  r = await call('POST', '/api/pti/group', { chat: 'abc', name: 'x' }); ok(r.s === 400, 'bad id refused');
  // PM: a team member writes the keyword + mileage in a driver group → the truck's mileage is updated, the bot says thanks
  st = (await call('GET', '/api/state')).j.DB; const pmT = st.trucks.find(t => t.tg === '-1007010' || t.tg === '-1007001');
  r = await call('POST', '/api/sync', { kv: { pmTrig: 'mileage, odo' } }); ok(r.s === 200, 'mileage keyword saved');
  SENT.length = 0; await msg(Number(pmT.tg), 'x', { text: 'Mileage\n742,350', from: { id: 5555, first_name: 'Boss' } }); await sleep(300);
  st = (await call('GET', '/api/state')).j.DB; let pmT2 = st.trucks.find(t => t.id === pmT.id);
  ok(pmT2.miles === '742350' && pmT2.mh.some(h => h.mi === 742350 && h.src === 'telegram' && h.by === 'CIO') && SENT.some(x => x.m === 'sendMessage' && /Thank you/.test(x.b.text) && /742,350 mi/.test(x.b.text)), 'keyword + mileage on the next line → mileage updated, the bot thanks');
  // a Samsara truck keeps its own odometer: the team's number is kept as a difference on its PM plan; the person is written as CIO
  r = await call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: pmT.id, d: { ...pmT2, tsid: 'S1' } }] }); ok(r.s === 200, 'the truck is linked to Samsara for a moment');
  SENT.length = 0; await msg(Number(pmT.tg), 'x', { text: 'Mileage\n743,350', from: { id: 5555, first_name: 'Boss' } }); await sleep(300);
  st = (await call('GET', '/api/state')).j.DB; { const pl = (st.plans || []).find(p => p.truck === pmT.id && p.pm && p.src === 'dash'); ok(!!pl && pl.off === 1000 && pl.offBy === 'CIO', 'a Samsara truck: the difference is kept on its PM plan, written by CIO (' + (pl && pl.offBy) + ')'); }
  r = await call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: pmT.id, d: { ...pmT2, tsid: '' } }] }); ok(r.s === 200, 'and unlinked again');
  SENT.length = 0; await msg(Number(pmT.tg), 'x', { text: 'odo 800000', from: { id: 4242, first_name: 'Stranger' } }); await sleep(250);
  st = (await call('GET', '/api/state')).j.DB; ok(st.trucks.find(t => t.id === pmT.id).miles === '742350' && !SENT.some(x => /Thank you/.test(x.b.text || '')), 'someone not on the team: ignored');
  // a Samsara truck: the number written is the truck dash → the difference is kept on its PM plan, Samsara's mileage untouched
  { const d0 = st.trucks.find(t => t.id === pmT.id); const { id: _i, ...dd } = d0; await call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: pmT.id, d: { ...dd, tsid: 'sam9', miles: '250000' } }] }); }
  SENT.length = 0; await msg(Number(pmT.tg), 'x', { text: 'mileage 980,000', from: { id: 5555, first_name: 'Boss' } }); await sleep(300);
  st = (await call('GET', '/api/state')).j.DB; { const pl = st.plans.find(p => p.truck === pmT.id && p.pm);
    ok(st.trucks.find(t => t.id === pmT.id).miles === '250000' && pl && pl.id && pl.src === 'dash' && pl.off === 730000 && SENT.some(x => /dash mileage updated/.test(x.b.text || '')), 'Samsara truck: dash 980,000 vs Samsara 250,000 → difference 730,000 kept, Samsara mileage untouched'); }
  // Send now: a chosen sticker / text to all, to those who did not send, to those who sent — the weekly plan is untouched
  SENT.length = 0; r = await call('POST', '/api/pti/broadcast', { kind: 'pti', stk: '', text: 'Hello drivers', aud: 'all' }); await sleep(200);
  const bc = SENT.filter(x => x.m === 'sendMessage' && /Hello drivers/.test(x.b.text));
  ok(r.s === 200 && r.j.ok && r.j.sent === bc.length && bc.length >= 2, 'broadcast to all the driver groups (' + JSON.stringify(r.j).slice(0, 160) + ')');
  SENT.length = 0; r = await call('POST', '/api/pti/broadcast', { kind: 'pti', stk: '', text: 'Thanks', aud: 'done' }); await sleep(200);
  ok(r.s === 200 && r.j.total < bc.length, 'only those who already sent: fewer groups');
  r = await call('POST', '/api/pti/broadcast', { kind: 'pti', stk: '', text: '', aud: 'all' }); ok(r.s === 400, 'nothing to send: refused');
  r = await call('POST', '/api/pti/broadcast', { kind: 'pm', stk: '', text: 'Send your mileage', aud: 'manual' }); ok(r.s === 200 && r.j.ok, 'PM broadcast to the manual trucks');
  // one sticker library: PM bot messages use a sticker saved in the shared (PTI) list
  await call('POST', '/api/sync', { kv: { ptiCfg: { tagPos: 'start', stickers: [{ id: 'sx9', cap: 'Send a photo of your dashboard' }], days: {} } } });
  SENT.length = 0; r = await call('POST', '/api/pti/broadcast', { kind: 'pm', stk: 'sx9', text: '', aud: 'all' }); await sleep(300);
  ok(r.s === 200 && r.j.ok && r.j.sent >= 1 && SENT.some(x => x.m === 'sendMessage' && /photo of your dashboard/.test(x.b.text || '')), 'PM bot messages can send a sticker from the shared library (' + JSON.stringify(r.j).slice(0, 120) + ')');
  r = await call('POST', '/tg/hook', {}, {}); ok(r.s === 403, 'webhook still needs the secret');

  // ================= DVIR: a driver writes it in the truck's group (Phase 3A) =================
  {
    // the groups as the earlier part of this test left them: truck 8136 is linked to -1007010, truck 3522 to -1007020, truck 04 (TURAN) to -1007004
    const T1 = -1007010, T1N = 'FOREVER TEAM', T2 = -1007020, T2N = 'whatever', T3 = -1007004, T3N = 'TURAN 04 team', T9 = -1007009, T9N = 'RAWDEAL 9009 Test Driver';
    const state = async () => (await call('GET', '/api/state')).j.DB, insps = async () => (await state()).insp || [], dv = async () => (await insps()).filter(x => x.kind === 'dvir');
    const thanks = (chat, re) => SENT.filter(x => x.m === 'sendMessage' && String(x.b.chat_id) === String(chat) && /DVIR received/.test(x.b.text) && (!re || re.test(x.b.text)));
    const photo = (fid, extra) => ({ photo: [{ file_id: fid + '_s', file_size: 10 }, { file_id: fid, file_size: 5000 }], ...(extra || {}) });
    const clips = async () => { const p = (await call('GET', '/api/pti')).j; let c = 0; for (const w of Object.values(p.weeks || {})) if (w.t9) c += w.t9.clips || 0; return c; };   // PTI clips counted for the new truck t9 (its PTI is not done)
    const dir = process.env.DATA_DIR, fileId = x => x.files && x.files[0] && x.files[0].id;

    const state0 = await state();
    // a fresh truck whose PTI is not done: the PTI clip count tells whether a photo was taken for PTI
    r = await call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: 't9', d: { num: '9009', company: 'c1', status: 's1' } }] }); ok(r.s === 200, 'a new truck 9009 for the DVIR photo tests');
    await upd({ my_chat_member: { chat: { id: T9, type: 'supergroup', title: T9N }, new_chat_member: { status: 'member', user: { id: 7 } } } }); await sleep(300);
    ok(((await state()).trucks.find(t => t.id === 't9') || {}).tg === String(T9), 'its group is linked by name');

    ok(['t1', 't2', 't4'].every((id, i) => ((state0.trucks.find(t => t.id === id) || {}).tg === String([T1, T2, T3][i]))), 'the three driver groups are linked to their trucks');

    // a defect, only words
    SENT.length = 0;
    await msg(T1, T1N, { text: 'DVIR left marker light out' }); await sleep(500);
    let L = await dv(), a = L.find(x => /marker/.test(x.note || ''));
    ok(a && a.unit === '8136' && a.result === 'def' && a.driver === 'Clay Jayshon' && a.note === 'left marker light out' && a.reviewed === false && a.src === 'tg' && /^\d{4}-\d\d-\d\d$/.test(a.date) && a.tgBy === 'Clay', 'DVIR with words: an inspection for the truck, kind DVIR, a defect, the site’s driver, not reviewed, from Telegram (' + JSON.stringify(a || null).slice(0, 200) + ')');
    ok(thanks(T1, /defect/).length === 1 && /8136/.test(thanks(T1)[0].b.text) && thanks(T1)[0].b.reply_to_message_id === lastMid, 'the bot thanks the driver in the group, as a reply to his message, and says it is a defect');
    ok(!a.files && !a.tgv, 'no photos → no files');

    // “all is fine” texts are OK
    SENT.length = 0;
    await msg(T1, T1N, { text: 'dvir' }); await sleep(250);
    await msg(T1, T1N, { text: 'DVIR: all good, no defects' }); await sleep(250);
    await msg(T1, T1N, { text: '#dvir 8136 okay' }); await sleep(250);
    await msg(T1, T1N, { text: 'Truck 8136\nDVIR ok' }); await sleep(250);
    L = await dv(); const oks = L.filter(x => x.result === 'ok');
    ok(oks.length === 4 && oks.every(x => x.unit === '8136' && x.reviewed === false), 'a bare word, “all good, no defects”, “#dvir 8136 okay” and the word on the second line are OK reports (' + oks.length + ')');
    ok(L.some(x => x.note === 'all good, no defects') && L.some(x => x.note === 'Truck 8136\nok') && !oks.find(x => /dvir/i.test(x.note || '')), 'what was written is kept as the note, without the keyword');
    ok(thanks(T1, /OK/).length === 4, 'one thank-you for each (OK)');

    // not a report
    const before = (await dv()).length; SENT.length = 0;
    await msg(T1, T1N, { text: 'I sent the DVIR yesterday' }); await sleep(200);
    await msg(T1, T1N, { text: 'dvirs are boring' }); await sleep(200);
    await msg(T1, T1N, { text: 'DVIR received, thanks', from: { id: 5555, first_name: 'Boss' } }); await sleep(250);
    await msg(T1, T1N, { text: '/dvir left light' }); await sleep(200);
    await msg(-1009111, 'Random chat nobody linked', { text: 'DVIR light out' }); await sleep(250);
    ok((await dv()).length === before && !thanks(T1).length && !SENT.some(x => String(x.b.chat_id) === '-1009111'), 'the word in the middle of a sentence, a longer word, the team’s own message, a /command and a group that is not linked to a truck: no report, no answer');

    // another truck: the unit is the truck’s number as written on the site; the driver the site does not know is the sender
    SENT.length = 0;
    await msg(T2, T2N, { text: 'DVIR brake light', from: { id: 9002, first_name: 'Pat', last_name: 'Smith' } }); await sleep(400);
    const t2 = (await state()).trucks.find(t => t.id === 't2'); L = await dv(); const b2 = L.find(x => x.note === 'brake light');
    ok(b2 && b2.unit === t2.num && b2.driver === 'Pat Smith' && thanks(T2, /3522/).length === 1 && !/PETIT/.test(thanks(T2)[0].b.text), 'another truck: the unit is that truck’s number; a sender the site does not know is named as in Telegram; the message says 3522, not the long name');

    // one photo with the words: the photo is kept with the report
    SENT.length = 0;
    await msg(T1, T1N, photo('PH1', { caption: 'DVIR cracked mirror' })); await sleep(700);
    L = await dv(); const p1 = L.find(x => /cracked mirror/.test(x.note || ''));
    ok(p1 && p1.files && p1.files.length === 1 && p1.files[0].type === 'image/jpeg' && /^dvir-8136-\d{4}-\d\d-\d\d-1\.jpg$/.test(p1.files[0].name) && p1.files[0].size > 10 && /^[A-Za-z0-9_-]{10,40}$/.test(p1.files[0].id), 'a photo with the words: one JPEG file kept with the report (' + JSON.stringify(p1 && p1.files).slice(0, 160) + ')');
    ok(FILEGETS.includes('PH1') && !FILEGETS.includes('PH1_s'), 'the biggest size of the photo is the one downloaded');
    { const bytes = fs.readFileSync(path.join(dir, fileId(p1))); ok(bytes[0] === 0xff && bytes[1] === 0xd8 && /PH1/.test(bytes.toString()), 'the file is on the volume with the photo’s bytes'); }
    r = await call('GET', '/api/files/' + fileId(p1)); ok(r.s === 200, 'the site can open the photo (/api/files)');
    ok(thanks(T1, /defect/).length === 1, 'one thank-you');

    // an album: the words under the first photo, the others follow at the same moment
    SENT.length = 0; const c2 = await clips(), mgN = 'MG' + Date.now();
    await Promise.all([msg(T9, T9N, photo('AL1', { caption: 'DVIR brake hose leaking', media_group_id: mgN })), msg(T9, T9N, photo('AL2', { media_group_id: mgN })), msg(T9, T9N, photo('AL3', { media_group_id: mgN }))]);
    await sleep(2000);
    L = await dv(); const al = L.filter(x => /brake hose/.test(x.note || ''));
    ok(al.length === 1 && al[0].files && al[0].files.length === 3, 'an album of three photos with the words under one: ONE report with three photos (' + al.length + ' report(s), ' + (al[0] && al[0].files && al[0].files.length) + ' file(s))');
    ok(thanks(T9).length === 1 && (await clips()) === c2, 'the driver is thanked once; none of the three counts as a PTI clip');

    // an album where the words come under the second photo (the first one was already seen as a normal photo)
    SENT.length = 0; const c3 = await clips(), mg2 = 'MH' + Date.now();
    await msg(T9, T9N, photo('BL1', { media_group_id: mg2 })); await sleep(1000);
    ok((await clips()) === c3 + 1, '(a photo on its own is a PTI clip, as before)');
    { const p = (await call('GET', '/api/pti')).j; const md = Object.values(p.weeks || {}).map(w => (w.t9 || {}).md || []).flat(); ok(md.length >= 1 && md.every(x => Array.isArray(x) && x.length === 3 && x[0] > 1e9 && ['v', 'p', 'd'].includes(x[1])), 'the time of every photo / video the driver sent is shown for the report (' + md.length + ')'); }
    { const p = (await call('GET', '/api/pti')).j, ent = Object.values(p.weeks || {}).map(w => (w.t9 || {}).md || []).flat().filter(x => x[2]).pop();
      ok(!!ent && ent[2] > 0, 'each file carries its Telegram message id (the report links to that message in the group)');
      ok(!JSON.stringify(p).includes('"fid"') && !/PH1|BL1/.test(JSON.stringify(Object.values(p.weeks || {}).map(w => (w.t9 || {}).md))), 'no Telegram file id is sent to the browser'); }
    await msg(T9, T9N, photo('BL2', { caption: 'DVIR tire sidewall bulge', media_group_id: mg2 })); await sleep(1500);
    L = await dv(); const bl = L.filter(x => /sidewall/.test(x.note || ''));
    ok(bl.length === 1 && bl[0].files && bl[0].files.length === 2 && (await clips()) === c3, 'the first photo of that album joins the report and leaves the PTI count');

    // photos first, then the words as a reply to one of them
    SENT.length = 0; const c4 = await clips();
    await msg(T9, T9N, photo('RP1')); await sleep(300); const rpMid = lastMid;
    ok((await clips()) === c4 + 1, '(the photo is a PTI clip for now)');
    await msg(T9, T9N, { text: 'DVIR dent on the door', reply_to_message: { message_id: rpMid, date: Math.floor(Date.now() / 1000), from: { id: 9001 }, ...photo('RP1') } }); await sleep(1000);
    L = await dv(); const rp = L.find(x => /dent on the door/.test(x.note || ''));
    ok(rp && rp.files && rp.files.length === 1 && thanks(T9).length === 1 && (await clips()) === c4, 'the words as a reply to a photo: that photo joins the report and leaves the PTI count');

    // a video is not kept; a picture sent as a file and a PDF are
    SENT.length = 0;
    await msg(T1, T1N, { video: { file_id: 'VID1', duration: 12 }, caption: 'DVIR tire wear' }); await sleep(500);
    L = await dv(); const vv = L.find(x => /tire wear/.test(x.note || ''));
    ok(vv && !vv.files && vv.tgv === 1 && thanks(T1).length === 1 && /Videos are not kept/.test(thanks(T1)[0].b.text) && !FILEGETS.includes('VID1'), 'a video with the words: the report is made, the video is not downloaded, the driver is asked for photos');
    SENT.length = 0;
    await msg(T1, T1N, { document: { file_id: 'PDF1', mime_type: 'application/pdf', file_name: 'dvir form.pdf' }, caption: 'DVIR form attached' }); await sleep(600);
    await msg(T1, T1N, { document: { file_id: 'PNG1', mime_type: 'image/png', file_name: 'door.png' }, caption: 'DVIR door picture' }); await sleep(600);
    L = await dv(); const pd = L.find(x => /form attached/.test(x.note || '')), pg = L.find(x => /door picture/.test(x.note || ''));
    ok(pd && pd.files && pd.files[0].type === 'application/pdf' && pd.files[0].name === 'dvir form.pdf' && pg && pg.files && pg.files[0].type === 'image/png' && pg.files[0].name === 'door.png', 'a PDF and a PNG sent as files are kept with their names and types');
    SENT.length = 0;
    await msg(T1, T1N, photo('NOTJPG1', { caption: 'DVIR fake picture' })); await sleep(500);
    await msg(T1, T1N, photo('BADGET', { caption: 'DVIR lost picture' })); await sleep(500);
    L = await dv(); const nf = L.find(x => /fake picture/.test(x.note || '')), lf = L.find(x => /lost picture/.test(x.note || ''));
    ok(nf && !nf.files && lf && !lf.files && thanks(T1).length === 2, 'bytes that are not a picture, or a file Telegram will not give: nothing is stored, the report is still made');

    // the same update twice → one report
    SENT.length = 0; const dupMsg = { message_id: ++uid, date: Math.floor(Date.now() / 1000), chat: { id: T1, type: 'supergroup', title: T1N }, from: { id: 9001, first_name: 'Clay' }, text: 'DVIR twice delivered' };
    await upd({ message: dupMsg }); await upd({ message: dupMsg }); await sleep(600);
    L = await dv(); ok(L.filter(x => x.note === 'twice delivered').length === 1 && thanks(T1).length === 1, 'the same message delivered twice makes one report');

    // the keyword: other words, empty = off, the inspections module off
    r = await call('POST', '/api/sync', { kv: { dvirTrig: 'DVIR, ДВИР' } }); ok(r.s === 200, 'DVIR keywords saved (two words)');
    await msg(T1, T1N, { text: 'ДВИР бампер разбит' }); await sleep(400);
    L = await dv(); const ru = L.find(x => /бампер/.test(x.note || '')); ok(ru && ru.result === 'def' && ru.note === 'бампер разбит', 'a keyword in another alphabet works');
    r = await call('POST', '/api/sync', { kv: { dvirTrig: '' } }); ok(r.s === 200, 'empty keyword saved');
    const n1 = (await dv()).length; SENT.length = 0; await msg(T1, T1N, { text: 'DVIR while it is off' }); await sleep(300);
    ok((await dv()).length === n1 && !thanks(T1).length, 'empty keyword = DVIR is off');
    r = await call('POST', '/api/sync', { kv: { dvirTrig: 'x'.repeat(121) } }); ok(r.s === 400, 'a keyword over 120 characters is refused');
    r = await call('POST', '/api/sync', { kv: { dvirTrig: 'DVIR' } }); ok(r.s === 200, 'keyword back to DVIR');
    r = await call('POST', '/api/sync', { kv: { mods: { insp: false } } }); ok(r.s === 200, 'Inspections switched off');
    SENT.length = 0; await msg(T1, T1N, { text: 'DVIR module is off' }); await sleep(300);
    ok((await dv()).length === n1 && !thanks(T1).length, 'Inspections switched off for the company → DVIR is off too');
    r = await call('POST', '/api/sync', { kv: { mods: {} } }); ok(r.s === 200, 'Inspections back on');
    SENT.length = 0; await msg(T1, T1N, { text: 'DVIR light is back on' }); await sleep(400);
    ok((await dv()).some(x => x.note === 'light is back on'), 'and it works again');

    // the team can still use the word in the PTI flow (the PTI trigger is not touched)
    // a runaway sender: 30 reports a day for one truck, the rest are ignored
    SENT.length = 0;
    for (let i = 0; i < 33; i++) { await msg(T3, T3N, { text: 'DVIR spam ' + i }); }
    await sleep(3500);
    L = await dv(); const sp = L.filter(x => /^spam \d+$/.test(x.note || ''));
    ok(sp.length === 30, 'one truck group cannot make more than 30 reports a day (' + sp.length + ')');

    // who may change the word: the owner, and people the owner approved (the same people as for the PTI and PM words)
    {
      const ownerJar = jar;
      r = await call('POST', '/api/users', { name: 'Mia', username: 'mia', email: 'mia@example.com', role: 'member', password: 'Blue-Tractor-77' }); ok(r.s === 200, 'a team member for the keyword rights test'); const miaId = r.j && r.j.id;
      jar = ''; r = await call('POST', '/api/login', { email: 'mia@example.com', password: 'Blue-Tractor-77' }); ok(r.s === 200, 'the member logs in');
      r = await call('POST', '/api/sync', { kv: { dvirTrig: 'HACK' } }); ok(r.s === 403 && r.j.error === 'role', 'a member the owner did not approve cannot change the DVIR word');
      jar = ownerJar; r = await call('POST', '/api/sync', { kv: { ptiTrigEd: [miaId] } }); ok(r.s === 200, 'the owner approves her (keyword editors)');
      jar = ''; r = await call('POST', '/api/login', { email: 'mia@example.com', password: 'Blue-Tractor-77' });
      r = await call('POST', '/api/sync', { kv: { dvirTrig: 'DVIR, check' } }); ok(r.s === 200, 'an approved member can change it');
      jar = ownerJar; r = await call('POST', '/api/sync', { kv: { dvirTrig: 'DVIR', ptiTrigEd: [] } }); ok(r.s === 200, 'back to the owner, the word DVIR, nobody else approved');
    }

    // what the site sees
    const full = await dv(); const one = full.find(x => /cracked mirror/.test(x.note || ''));
    ok(one && one.id && one.src === 'tg' && one.tgc === String(T1) && Array.isArray(one.tgm) && one.tgm.length >= 1, 'the report is an ordinary inspection record the site loads with the other data');
  }

  // ---- a company that wants 2 PTIs a week (the number is set per company on the PTI Resources page)
  r = await call('POST', '/api/sync', { kv: { ptiCfg: { per: 9 } } }); ok(r.s === 400, 'PTIs a week: 9 is refused (1 to 7)');
  r = await call('POST', '/api/sync', { kv: { ptiCfg: { co: { c2: { per: 0 } } } } }); ok(r.s === 400, 'PTIs a week: 0 is refused for a company too');
  r = await call('POST', '/api/sync', { kv: { ptiCfg: { per: 1, co: { c2: { per: 2 } } } }, upserts: [{ c: 'trucks', id: 'tp', d: { num: '7777', company: 'c2', status: 's1' } }] }); ok(r.s === 200, 'TURAN wants 2 PTIs a week, the others 1');
  await upd({ my_chat_member: { chat: { id: -1007099, type: 'supergroup', title: 'TURAN 7777 Sam' }, new_chat_member: { status: 'member', user: { id: 7 } } } }); await sleep(250);
  const accIn = async (chat, title, fid) => { await msg(chat, title, { video: { file_id: fid, duration: 30 } }); await sleep(120); const mid = lastMid; SENT.length = 0;
    await msg(chat, title, { text: 'PTI OK', from: { id: 5555, first_name: 'Boss' }, reply_to_message: { message_id: mid, date: Math.floor(Date.now() / 1000), from: { id: 9001 }, video: { file_id: fid, duration: 30 } } }); await sleep(400);
    return SENT.filter(x => x.m === 'sendMessage' && String(x.b.chat_id) === String(chat)).map(x => x.b.text).join(' | '); };
  const acc = fid => accIn(-1007099, 'TURAN 7777 Sam', fid);
  const t1 = await acc('P1');
  ok(t1 === '✅ PTI accepted for unit <b>7777</b> (1 of 2 for this week). Thank you!\n\nPlease send the second PTI when you have time, by Saturday.', '1st of 2 PTIs: thanks, then one polite line: the second one when there is time, by Saturday (' + JSON.stringify(t1) + ')');
  ok(!/due from|next week|Sunday|We always|twice a week|more to go/.test(t1), '1st of 2: no "due from <weekday>", no "next week", no lecture about the rule');
  r = await call('GET', '/api/pti'); let wr = Object.values(r.j.weeks).map(w => w.tp).filter(Boolean).pop();
  ok(wr && !wr.done && wr.cnt === 1 && wr.need === 2, 'after the 1st PTI the week is NOT done yet (1 of 2)');
  const t2 = await acc('P2');
  ok(t2 === '✅ PTI accepted for unit <b>7777</b> (2 of 2 for this week). Thank you!\n\nBoth PTIs are done for this week. The next PTI is due next week.' && !/when you have time/.test(t2), '2nd PTI: all done for the week (' + JSON.stringify(t2) + ')');
  r = await call('GET', '/api/pti'); wr = Object.values(r.j.weeks).map(w => w.tp).filter(Boolean).pop();
  ok(wr && wr.done && wr.cnt === 2, 'after the 2nd PTI the week is done');
  // a company that wants 3 a week gets its own wording: how many are left, by when
  r = await call('POST', '/api/sync', { kv: { ptiCfg: { per: 1, co: { c2: { per: 3 } } } }, upserts: [{ c: 'trucks', id: 'tq', d: { num: '7778', company: 'c2', status: 's1' } }] }); ok(r.s === 200, 'TURAN now wants 3 PTIs a week');
  await upd({ my_chat_member: { chat: { id: -1007098, type: 'supergroup', title: 'TURAN 7778 Ann' }, new_chat_member: { status: 'member', user: { id: 7 } } } }); await sleep(250);
  const u1 = await accIn(-1007098, 'TURAN 7778 Ann', 'Q1'), u2 = await accIn(-1007098, 'TURAN 7778 Ann', 'Q2'), u3 = await accIn(-1007098, 'TURAN 7778 Ann', 'Q3');
  ok(u1 === '✅ PTI accepted for unit <b>7778</b> (1 of 3 for this week). Thank you!\n\nPlease send 2 more PTIs when you have time, by Saturday.', '1st of 3: 2 more PTIs, when there is time, by Saturday (' + JSON.stringify(u1) + ')');
  ok(u2 === '✅ PTI accepted for unit <b>7778</b> (2 of 3 for this week). Thank you!\n\nPlease send the last PTI when you have time, by Saturday.', '2nd of 3: the last one (' + JSON.stringify(u2) + ')');
  ok(u3 === '✅ PTI accepted for unit <b>7778</b> (3 of 3 for this week). Thank you!\n\nAll 3 PTIs are done for this week. The next PTI is due next week.', '3rd of 3: all done for the week (' + JSON.stringify(u3) + ')');
  ok(!/We always|times a week|more to go|due from/.test(u1 + u2 + u3), '3 a week: no lecture about the rule either');
  r = await call('GET', '/api/pti'); { const w3 = Object.values(r.j.weeks).map(w => w.tq).filter(Boolean).pop(); ok(w3 && w3.done && w3.cnt === 3 && w3.need === 3, 'after the 3rd PTI the week is done (3 of 3)'); }
  // a company with 1 a week keeps the short wording
  r = await call('POST', '/api/sync', { kv: { ptiCfg: { per: 1 } } }); ok(r.s === 200, 'back to 1 PTI a week for everyone');

  /* a reminder Telegram refuses is remembered (the report shows it); a group that moved to a new id is followed; a read-only look at a unit's group */
  { const S0 = (await call('GET', '/api/state')).j.S;
    r = await call('POST', '/api/sync', { kv: { comps: [...(S0.comps || []), { id: 'c9', n: 'ZETA LLC' }, { id: 'c10', n: 'OMEGA LLC' }] }, upserts: [
      { c: 'trucks', id: 'u1', d: { num: '9101', company: 'c9', status: 's1', tg: '-4009999' } }, { c: 'trucks', id: 'u2', d: { num: '9102', company: 'c9', status: 's1', tg: '-5400000001' } },
      { c: 'trucks', id: 'u5', d: { num: '9105', company: 'c9', status: 's1', tg: '-1009000005' } }, { c: 'trucks', id: 'u3', d: { num: '9103', company: 'c10', status: 's1', tg: '-5400000002' } },
      { c: 'trucks', id: 'u4', d: { num: '9104', company: 'c10', status: 's1' } }, { c: 'trucks', id: 'u6', d: { num: '9106', company: 'c10', status: 's1', tg: '-100999' } }] }); ok(r.s === 200, 'units for the reminder error tests saved');
    SENT.length = 0; r = await call('POST', '/api/pti/remind-now', { co: 'c9' }); await sleep(400);
    const to = c => SENT.filter(x => x.m === 'sendMessage' && String(x.b.chat_id) === c).length;
    ok(r.s === 200 && to('-4009999') === 1 && to('-5400000001') === 1 && to('-1005400000009') === 1 && to('-1009000005') === 1, 'every unit was tried; the moved group was tried again at its new id: ' + JSON.stringify(SENT.map(x => x.m + ' ' + x.b.chat_id)));
    st = (await call('GET', '/api/state')).j.DB; ok(st.trucks.find(t => t.id === 'u1').tg === '-4009999', 'a group that refuses (no rights to send) stays linked');
    ok(st.trucks.find(t => t.id === 'u2').tg === '-1005400000009', 'a group Telegram moved to a supergroup: the unit follows it to the new id');
    r = await call('GET', '/api/pti'); { const W2 = r.j.weeks[wk] || {};
      ok(W2.u1 && /no rights to send a message/.test(W2.u1.err) && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(W2.u1.errAt) && !(W2.u1.rem || []).length, "Telegram's refusal is saved on the unit's week with the time: " + JSON.stringify(W2.u1));
      ok(W2.u2 && (W2.u2.rem || []).length === 1 && !W2.u2.err, 'the moved unit was reminded at its new id (counted) and has no error');
      ok(W2.u5 && (W2.u5.rem || []).length === 1 && !W2.u5.err, 'a normal unit is reminded and has no error');
      ok(r.j.groups.some(g => g.chat === '-1005400000009' && g.truck === 'u2'), 'the page lists the new group id for that unit'); }
    r = await call('GET', '/api/pti/why?wk=' + wk); ok(r.s === 200 && r.j.u.u1 && /no rights to send a message/.test(r.j.u.u1.err) && !r.j.u.u2 && !r.j.u.u5, 'the facts route: the refused unit with its error, not the reminded ones');
    SENT.length = 0;
    r = await call('POST', '/api/pti/check-group', { truck: 'u5' }); ok(r.s === 200 && r.j.state === 'ok' && r.j.super === true && r.j.type === 'supergroup' && r.j.member === 'member' && !r.j.cantSend, 'check group: a supergroup the bot is a member of');
    r = await call('POST', '/api/pti/check-group', { truck: 'u1' }); ok(r.s === 200 && r.j.state === 'ok' && r.j.super === false && r.j.type === 'group' && r.j.member === 'restricted' && r.j.cantSend === true, 'check group: an ordinary group where the bot cannot send');
    r = await call('POST', '/api/pti/check-group', { truck: 'u3' }); ok(r.s === 200 && r.j.state === 'moved' && r.j.to === '-1005400000010', 'check group: a group that moved to a new id says where');
    r = await call('POST', '/api/pti/check-group', { truck: 'u6' }); ok(r.s === 200 && r.j.state === 'gone', 'check group: a group the bot cannot find');
    r = await call('POST', '/api/pti/check-group', { truck: 'u4' }); ok(r.s === 200 && r.j.state === 'nogroup', 'check group: a unit with no Telegram group');
    r = await call('POST', '/api/pti/check-group', { truck: 'nope' }); ok(r.s === 400, 'check group: an unknown unit is refused');
    ok(!SENT.some(x => /^send/.test(x.m)), 'checking a group sends nothing to it');
    await call('POST', '/api/pti/link', { chat: '-1009000006', truck: 'u1' }); r = await call('POST', '/api/pti/remind-now', { co: 'c9' }); await sleep(300);
    r = await call('GET', '/api/pti'); ok(r.j.weeks[wk].u1 && !r.j.weeks[wk].u1.err && (r.j.weeks[wk].u1.rem || []).length === 1, 'when a later reminder gets through the saved error is cleared'); }
  console.log(errs.length ? `\n${errs.length} FAILED of ${n}` : `\nALL ${n} PTI CHECKS PASSED`);
  srv.close(); await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(errs.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
