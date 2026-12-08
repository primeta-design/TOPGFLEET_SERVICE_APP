'use strict';
// PTI bot test: driver groups linked by name, videos, trigger word, album to the Outsource group, reminders, site API (fake Telegram, no network).
const path = require('path'), fs = require('fs'), os = require('os'), http = require('http');
const EP = require('embedded-postgres').default;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfpg3-')); try { fs.chmodSync(dir, 0o777); if (process.getuid() === 0) require('child_process').execSync('chown -R postgres ' + dir); } catch {}
const SENT = []; const realFetch = global.fetch; let topicN = 100;
global.fetch = async (u, o) => {
  if (String(u).startsWith('https://api.telegram.org/bot')) {
    const m = String(u).split('/').pop(); const form = o && o.body && typeof o.body !== 'string'; const b = o && typeof o.body === 'string' ? JSON.parse(o.body) : form ? Object.fromEntries([...o.body.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : '[file]'])) : {}; SENT.push({ m, b, form });
    const res = m === 'getMe' ? { ok: true, result: { username: 'testbot', id: 7 } } : String(b.chat_id) === '-100999' ? { ok: false, description: 'Bad Request: chat not found' } : String(b.chat_id) === '-5396518928' ? { ok: false, description: 'Bad Request: group chat was upgraded to a supergroup chat', parameters: { migrate_to_chat_id: -1005953803059 } } : form && m === 'sendVideo' ? { ok: true, result: { message_id: 2, video: { file_id: 'TGVID' } } } : form && m === 'sendPhoto' ? { ok: true, result: { message_id: 3, photo: [{ file_id: 'TGPIC' }] } } : form && m === 'sendMediaGroup' ? { ok: false, description: 'Request Entity Too Large' } : m === 'createForumTopic' ? { ok: true, result: { message_thread_id: ++topicN, name: b.name } } : String(b.chat_id) === '-100999' ? { ok: false, description: 'Bad Request: chat not found' } : { ok: true, result: { message_id: 1 } };
    return { json: async () => res };
  }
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
  ok(SENT.some(x => x.m === 'createForumTopic' && /RAWDEAL LOGISTICS/.test(x.b.name)) && alb.b.message_thread_id === 101, 'no RAWDEAL topic yet → one is made and the album goes into it');
  ok(SENT.some(x => x.m === 'sendMessage' && String(x.b.chat_id) === '-1007001' && /PTI accepted/.test(x.b.text)), 'the driver group is told the PTI is accepted');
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
  ok(gg && gg.tags.length === 1 && gg.tags[0].u === 'demlewis' && gg.members.some(m => m.id === '7777'), 'the driver is found by his name in the group name (tag @demlewis)');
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
  await call('POST', '/api/pti/group', { chat: '-1007003', drv: '' }); r = await call('GET', '/api/pti'); gg = r.j.groups.find(g => g.chat === '-1007003'); ok(gg.tags[0].u === 'demlewis' && !gg.drvSet, 'cleared → back to automatic');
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
  ok(pmT2.miles === '742350' && pmT2.mh.some(h => h.mi === 742350 && h.src === 'telegram') && SENT.some(x => x.m === 'sendMessage' && /Thank you/.test(x.b.text) && /742,350 mi/.test(x.b.text)), 'keyword + mileage on the next line → mileage updated, the bot thanks');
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
  r = await call('POST', '/tg/hook', {}, {}); ok(r.s === 403, 'webhook still needs the secret');
  console.log(errs.length ? `\n${errs.length} FAILED of ${n}` : `\nALL ${n} PTI CHECKS PASSED`);
  srv.close(); await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(errs.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
