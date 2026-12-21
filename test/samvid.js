'use strict';
// Video Library, the video side — against a fake Samsara and a fake Telegram (no network):
//  · a long clip in high quality is asked in pieces of at most a minute and joined here;
//  · the sound is kept, and can be taken out when the clip is downloaded;
//  · "Send to bot": the bot sends the clip (all of it, with the sound) to the private chat the person linked; a clip over Telegram's size limit goes in parts.
const path = require('path'), fs = require('fs'), os = require('os'), http = require('http'), { execFileSync } = require('child_process');
const EP = require('embedded-postgres').default;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfpgv-')); try { fs.chmodSync(dir, 0o777); if (process.getuid() === 0) require('child_process').execSync('chown -R postgres ' + dir); } catch {}
const FF = require('ffmpeg-static'), work = fs.mkdtempSync(path.join(os.tmpdir(), 'samvd-')), DATA = path.join(os.tmpdir(), 'tfvd-' + process.pid);
const mk = (...a) => execFileSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', ...a]);
mk('-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=15', '-f', 'lavfi', '-i', 'sine=f=440', '-t', '4', '-shortest', '-pix_fmt', 'yuv420p', path.join(work, 'road.mp4'));   // 4 s, with a sound
mk('-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=15', '-t', '4', '-pix_fmt', 'yuv420p', path.join(work, 'cab.mp4'));   // 4 s, no sound
mk('-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=15', '-f', 'lavfi', '-i', 'sine=f=330', '-t', '24', '-shortest', '-c:v', 'libx264', '-g', '15', '-b:v', '500k', '-maxrate', '500k', '-bufsize', '1000k', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(work, 'long.mp4'));   // 24 s, a key frame every second (so it can be cut), about 2 MB
mk('-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=15,noise=alls=60:allf=t+u', '-f', 'lavfi', '-i', 'sine=f=220', '-t', '6', '-shortest', '-c:v', 'libx264', '-b:v', '6M', '-minrate', '6M', '-maxrate', '6M', '-bufsize', '3M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(work, 'noisy.mp4'));   // 6 s, 1280 × 720, noisy: about 6 Mbit/s, hard to make small
const probe = f => { let e = ''; try { execFileSync(FF, ['-hide_banner', '-i', f], { stdio: ['ignore', 'ignore', 'pipe'] }); } catch (x) { e = String(x.stderr); } const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(e), v = /Video:[^\n]*?,\s*(\d{2,5})x(\d{2,5})/.exec(e);
  return { dur: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0, w: v ? +v[1] : 0, h: v ? +v[2] : 0, aud: /Audio:/.test(e), vid: /Video: h264/.test(e) }; };
const realFetch = global.fetch, sleep = ms => new Promise(z => setTimeout(z, ms));
const POSTS = [], RET = {}, RIDS = [], HIST = [], TGOK = [], TGBAD = [], PEND = new Set(); let postN = 0, failPostN = 0, pendAll = false, mediaFile = 'road', tgMode = 'ok', tgDelay = 0;
const tgMock = async (method, o) => {
  const J = j => ({ ok: true, status: 200, json: async () => j });
  if (method === 'getMe') return J({ ok: true, result: { id: 99, username: 'tfbot' } });
  if (method === 'sendVideo') {
    const fd = o.body, f = fd.get('video'), buf = Buffer.from(await f.arrayBuffer()), rec = { chat: fd.get('chat_id'), caption: fd.get('caption'), parse: fd.get('parse_mode'), stream: fd.get('supports_streaming'), w: fd.get('width'), h: fd.get('height'), dur: fd.get('duration'), name: f.name, size: buf.length, file: path.join(work, 'tg' + (TGOK.length + TGBAD.length) + '.mp4') };
    fs.writeFileSync(rec.file, buf); if (tgDelay) await sleep(tgDelay);
    if (tgMode === 'blocked') { TGBAD.push(rec); return J({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }); }
    if (tgMode === '429once') { tgMode = 'ok'; TGBAD.push(rec); return J({ ok: false, error_code: 429, description: 'Too Many Requests: retry after 1', parameters: { retry_after: 1 } }); }
    TGOK.push(rec); return J({ ok: true, result: { message_id: TGOK.length, chat: { id: +rec.chat, username: 'nate_tg', first_name: 'Nate', type: 'private' } } });
  }
  return J({ ok: true, result: true });
};
global.fetch = async (u, o = {}) => {
  const url = String(u);
  if (url.startsWith('https://media.example/')) return new Response(fs.readFileSync(path.join(work, url.split('/')[3] + '.mp4')), { status: 200 });   // a real Response: the file is streamed to disk
  const tm = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)/.exec(url); if (tm) return tgMock(tm[2], o);
  if (!url.startsWith('https://api.samsara.com/')) return realFetch(u, o);
  const U = new URL(url), p = U.pathname, m = o.method || 'GET', J = (j, st = 200) => ({ ok: st < 300, status: st, json: async () => j });
  if (p === '/fleet/vehicles') return J({ data: [{ id: '281474', name: '149', vin: '3AKJHHDR9NSMR9807', make: 'FREIGHTLINER', model: 'Cascadia', year: '2022' }], pagination: { hasNextPage: false } });
  if (p === '/fleet/trailers') return J({ data: [], pagination: { hasNextPage: false } });
  if (p === '/fleet/vehicles/stats') return J({ data: [{ id: '281474', gps: { time: new Date().toISOString() } }], pagination: { hasNextPage: false } });
  if (p === '/cameras/media/retrieval' && m === 'POST') {
    postN++; if (postN === failPostN) return J({ message: 'Exceeded rate limit.' }, 429);
    const b = JSON.parse(o.body), rid = 'r' + postN; POSTS.push(b); RIDS.push(rid); RET[rid] = { ...b, file: mediaFile };
    return J({ data: { retrievalId: rid, quotaStatus: 'Current monthly usage is 1.0 seconds of high-res video out of 900000.0 available.' } });
  }
  if (p === '/cameras/media/retrieval') {
    const rid = U.searchParams.get('retrievalId'), b = RET[rid]; if (!b) return J({ data: { media: [] } });
    const st = pendAll || PEND.has(rid) ? 'pending' : 'available';
    return J({ data: { media: b.inputs.map(inp => ({ input: inp, mediaType: b.mediaType, status: st, startTime: b.startTime, endTime: b.endTime, vehicleId: b.vehicleId, ...(st === 'available' ? { urlInfo: { url: `https://media.example/${inp === 'dashcamDriverFacing' ? 'cab' : b.file}/${rid}`, urlExpiryTime: b.endTime } } : {}) })) } });
  }
  if (p === '/fleet/vehicles/stats/history') {   // the speed written on the picture: two pages of GPS points
    HIST.push(Object.fromEntries(U.searchParams)); const base = Date.parse(U.searchParams.get('startTime')) + 30e3, second = !!U.searchParams.get('after'), pt = i => ({ time: new Date(base + (second ? 40e3 : 0) + i * 1000).toISOString(), speedMilesPerHour: second ? 55 : 40 });
    return J({ data: [{ id: '281474', gps: Array.from({ length: 30 }, (_, i) => pt(i)) }], pagination: { hasNextPage: !second, endCursor: second ? '' : 'c1' } });
  }
  return J({ message: 'unknown ' + p }, 404);
};
(async () => {
  const pg = new EP({ databaseDir: dir, user: 'tf', password: 'tf', port: 54351, persistent: false });
  await pg.initialise(); await pg.start(); await pg.createDatabase('tf');
  Object.assign(process.env, { DATABASE_URL: 'postgres://tf:tf@localhost:54351/tf', APP_SECRET: 'z'.repeat(40), RATE_LOGIN_MAX: '1000', ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'Correct-Horse-9!', DATA_DIR: DATA, TELEGRAM_BOT_TOKEN: '123456:' + 'A'.repeat(35), TELEGRAM_WEBHOOK_SECRET: 'hooksecret-hooksecret-1234567890' });
  const { app, bootstrap } = require('../server.js'); await bootstrap();
  const db = { query: require('../lib/db').q, end: async () => { } };
  const srv = app.listen(0), port = srv.address().port; let jar = '', n = 0; const errs = [];
  const call = (method, url, body) => new Promise(r => { const data = body === undefined ? null : JSON.stringify(body);
    const rq = http.request({ port, method, path: url, headers: { Host: 'localhost:' + port, 'X-Requested-With': 'tf', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(jar ? { Cookie: 'tf_sid=' + jar } : {}) } }, res => { const ch = []; res.on('data', c => ch.push(c)); res.on('end', () => { const sc = res.headers['set-cookie']; if (sc) { const m = /tf_sid=([^;]*)/.exec(sc.join(';')); if (m) jar = m[1]; } const b = Buffer.concat(ch); let j = null; try { j = JSON.parse(b.toString()); } catch {} r({ s: res.statusCode, j, b, h: res.headers }); }); });
    if (data) rq.write(data); rq.end(); });
  const ok = (c, m) => { n++; if (!c) { errs.push(m); console.log('  FAIL', m); } };
  const near = (a, b, d) => Math.abs(a - b) <= d;
  const start = () => new Date(Date.now() - 600e3).toISOString();
  const req = b => call('POST', '/api/sam/videos', { acc: veh.acc, sid: veh.sid, start: start(), tz: 'America/Chicago', ...b });
  const get = async id => (await call('GET', '/api/sam/videos/' + id)).j.job;
  const ready = async id => { let j = await get(id); for (let i = 0; i < 160 && (j.status === 'pending' || j.status === 'processing'); i++) { await sleep(400); j = await get(id); } return j; };
  const mine = async id => ((await call('GET', '/api/sam/videos')).j.jobs || []).find(x => x.id === id);
  const dl = async (id, q = '') => { const r = await call('GET', `/api/sam/videos/${id}/file${q}`); if (r.s === 200) fs.writeFileSync(path.join(work, 'dl.mp4'), r.b); return { ...r, p: probe(path.join(work, 'dl.mp4')), cd: r.h['content-disposition'] || '' }; };
  let r = await call('POST', '/api/login', { email: 'boss@example.com', password: 'Correct-Horse-9!' }); ok(r.s === 200, 'login');
  await call('POST', '/api/sync', { kv: { comps: [{ id: 'c1', n: 'RAWDEAL' }] }, upserts: [{ c: 'trucks', id: 't1', d: { id: 't1', num: '149', company: 'c1', tsid: '281474' } }] });
  r = await call('POST', '/api/telem', { p: 'samsara', n: 'Main', key: 'samsara_api_' + 'x'.repeat(30) }); ok(r.s === 200, 'Samsara account added');
  r = await call('GET', '/api/sam/find?q=149'); const veh = r.j.list.find(x => x.kind === 'vehicle'); ok(veh && veh.sid === '281474', 'the truck is found');
  const owner = (await db.query("SELECT id FROM users WHERE email='boss@example.com'")).rows[0].id;

  /* ---------- how a clip is asked from Samsara: pieces of at most a minute ---------- */
  pendAll = true; let n0 = POSTS.length;
  r = await req({ sec: 150, cams: 'road' });
  { const P = POSTS.slice(n0), t = b => Date.parse(b.endTime) - Date.parse(b.startTime);
    ok(r.s === 200 && P.length === 3 && P.every(b => b.mediaType === 'videoHighRes' && b.vehicleId === '281474' && b.inputs.join() === 'dashcamRoadFacing' && t(b) === 50000), '150 s in high quality: three requests of 50 s, every one high resolution');
    ok(P[0].endTime === P[1].startTime && P[1].endTime === P[2].startTime && P[0].startTime === r.j.job.start && P[2].endTime === r.j.job.end, 'the pieces follow each other exactly and cover the whole period');
    ok(r.j.job.o.res === 'high' && r.j.job.parts && r.j.job.parts.n === 3 && r.j.job.parts.ok === 0 && r.j.job.status === 'pending', 'the row says: 3 pieces, none there yet'); }
  r = await call('DELETE', '/api/sam/videos/' + r.j.job.id); ok(r.j.ok, 'removed');
  n0 = POSTS.length; r = await req({ sec: 600, cams: 'both' }); { const P = POSTS.slice(n0); ok(r.s === 200 && P.length === 10 && P.every(b => Date.parse(b.endTime) - Date.parse(b.startTime) === 60000 && b.mediaType === 'videoHighRes' && b.inputs.length === 2), '10 minutes, both cameras: ten pieces of exactly a minute'); } await call('DELETE', '/api/sam/videos/' + r.j.job.id);
  n0 = POSTS.length; r = await req({ sec: 61 }); { const P = POSTS.slice(n0); ok(P.length === 2 && P.every(b => Date.parse(b.endTime) - Date.parse(b.startTime) === 30500), '61 s: two pieces of 30.5 s (none longer than a minute, none tiny)'); } await call('DELETE', '/api/sam/videos/' + r.j.job.id);
  n0 = POSTS.length; r = await req({ sec: 60 }); ok(POSTS.length === n0 + 1 && POSTS[n0].mediaType === 'videoHighRes' && r.j.job.parts === null, '60 s: one high-resolution request (as before)'); await call('DELETE', '/api/sam/videos/' + r.j.job.id);
  n0 = POSTS.length; r = await req({ sec: 90, q: 'std' }); ok(POSTS.length === n0 + 1 && POSTS[n0].mediaType === 'videoLowRes' && r.j.job.o.res === 'low', '90 s, "standard": one lower-quality request'); await call('DELETE', '/api/sam/videos/' + r.j.job.id);
  n0 = POSTS.length; r = await req({ sec: 30, q: 'std' }); ok(POSTS[n0].mediaType === 'videoHighRes' && r.j.job.o.res === 'high', 'a clip under a minute is high quality whatever is chosen'); await call('DELETE', '/api/sam/videos/' + r.j.job.id);
  failPostN = postN + 1; r = await req({ sec: 150 }); ok(r.s === 400 && (await call('GET', '/api/sam/videos')).j.jobs.length === 0, 'Samsara refuses the first request: an error, no row');
  failPostN = postN + 2; n0 = POSTS.length; const nA = postN; r = await req({ sec: 150 });
  ok(r.s === 200 && postN === nA + 2 && POSTS.length === n0 + 1 && r.j.job.parts.n === 3 && r.j.job.parts.ok === 0, 'Samsara refuses the second request: no more are made, the row is kept with what was asked'); const idPart = r.j.job.id;
  pendAll = false;
  // a clip whose second piece is not uploaded yet: the row shows how many pieces are there
  n0 = POSTS.length; r = await req({ sec: 100, cams: 'road' }); const idWait = r.j.job.id; PEND.add(RIDS[RIDS.length - 1]);
  { const j = await get(idWait); ok(j.status === 'pending' && j.parts.n === 2 && j.parts.ok === 1, 'one of two pieces is there: "1 of 2", still waiting for the truck'); }
  const pend2 = RIDS[RIDS.length - 1];
  // the partial one: only the first piece exists
  { const j = await ready(idPart); ok(j.status === 'ready' && j.miss === 2 && j.parts.n === 3 && j.parts.ok === 1 && j.out && near(j.dur, 4, 1.5) && j.aud === true, 'pieces that could not be asked for are missing: the clip is made from the one there is, and says 2 are missing'); }

  /* ---------- three pieces, joined: full size, the sound ---------- */
  r = await req({ sec: 150, cams: 'road' }); const id3 = r.j.job.id; let j3 = await ready(id3);
  ok(j3.status === 'ready' && j3.out && j3.parts.ok === 3 && j3.miss === 0 && j3.aud === true && j3.w === 640 && j3.h === 360 && near(j3.dur, 12, 1.5) && j3.size > 1000, 'three pieces joined into one file: kept here, sound track, own size (not enlarged), 3 × 4 s');
  r = await dl(id3); ok(r.s === 200 && /attachment/.test(r.cd) && !/no-sound/.test(r.cd) && r.p.aud && r.p.vid && near(r.p.dur, 12, 1.5), 'download: the whole clip with its sound');
  r = await dl(id3, '?snd=0'); ok(r.s === 200 && /_no-sound\.mp4/.test(r.cd) && !r.p.aud && r.p.vid && near(r.p.dur, 12, 1.5) && r.p.w === 640, 'download "without sound": the same clip, picture untouched, no sound track');
  // the waiting one: the piece arrives
  PEND.delete(pend2); await sleep(8300);
  { const j = await ready(idWait); ok(j.status === 'ready' && j.parts.ok === 2 && j.miss === 0 && near(j.dur, 8, 1.5), 'the second piece arrived: ready, 2 × 4 s'); }

  /* ---------- on the picture: time and speed written per piece; both cameras; one camera without sound ---------- */
  HIST.length = 0; r = await req({ sec: 100, cams: 'road', speed: true, stamp: true }); { const j = await ready(r.j.job.id);
    ok(j.status === 'ready' && j.aud === true && j.h === 360 && j.w === 640 && near(j.dur, 8, 1.5), 'speed and time on the picture: ready, sound kept, size not enlarged');
    ok(HIST.length === 2 && HIST[0].types === 'gps' && !HIST[0].after && HIST[1].after === 'c1', 'the speed is read from every page of Samsara’s GPS history'); }
  r = await req({ sec: 100, cams: 'both', stamp: true }); { const j = await ready(r.j.job.id); ok(j.status === 'ready' && j.w === 1280 && j.h === 360 && j.aud === true && near(j.dur, 8, 1.5), 'both cameras side by side (2 × 640 wide), the sound of the road camera'); }
  r = await req({ sec: 30, cams: 'driver', audio: true }); { const j = await ready(r.j.job.id); ok(j.status === 'ready' && j.aud === false, 'the camera has no sound: the row says so (aud = false)');
    const d1 = await dl(j.id), d2 = await dl(j.id, '?snd=0'); ok(d1.s === 200 && !d1.p.aud && d2.s === 200 && !/no-sound/.test(d2.cd) && d2.b.length === d1.b.length, 'nothing to take out: "without sound" gives the same file'); }
  r = await req({ sec: 30, cams: 'road', audio: false }); { const j = await ready(r.j.job.id); const d = await dl(j.id); ok(j.status === 'ready' && j.aud === false && d.s === 200 && !d.p.aud && d.p.vid && d.p.w === 640, 'sound switched off when asked for: the file has none (picture copied, not re-encoded)'); }

  /* ---------- the size: Original / 1080p … 240p (the cameras have no 4K and no 60 / 90 fps; a picture is never made bigger than the camera gave) ---------- */
  let idSm = null;
  { const plain = await ready((await req({ sec: 30, cams: 'road' })).j.job.id);   // the camera's own picture, copied
    ok(plain.status === 'ready' && plain.w === 640 && plain.h === 360 && near(plain.fps, 15, 0.6) && plain.o.h === undefined, 'no size chosen: the camera’s own 640 × 360 picture, its frame rate (15 fps) is on the row');
    r = await req({ sec: 30, cams: 'road', h: 240 }); const s240 = await ready(r.j.job.id); idSm = s240.id;
    ok(r.j.job.o.h === 240 && s240.status === 'ready' && s240.h === 240 && s240.w === 426 && s240.aud === true && near(s240.dur, 4, 1.5) && near(s240.fps, 15, 0.6) && s240.size > 1000, '240p chosen: the same clip made smaller here (426 × 240), the sound and the frame rate kept');
    const d240 = await dl(s240.id); ok(d240.s === 200 && d240.p.h === 240 && d240.p.aud && d240.p.vid, 'download: the 240p file (H.264, with its sound)');
    const d240n = await dl(s240.id, '?snd=0'); ok(d240n.s === 200 && d240n.p.h === 240 && !d240n.p.aud && d240n.p.vid, '240p without sound: the same picture, no sound track');
    for (const h of [360, 480, 720, 1080]) { r = await req({ sec: 30, cams: 'road', h }); const j = await ready(r.j.job.id);
      ok(r.j.job.o.h === h && j.status === 'ready' && j.w === 640 && j.h === 360 && near(j.size, plain.size, 64), h + 'p chosen but the camera has only 360p: never made bigger — the camera’s own file, copied (same size as with no choice)'); }
    r = await req({ sec: 30, cams: 'road', h: 1234 }); ok(r.s === 200 && r.j.job.o.h === undefined, 'a size that does not exist is ignored (the camera’s own picture)');
    r = await req({ sec: 30, cams: 'road', h: 'abc' }); ok(r.s === 200 && r.j.job.o.h === undefined, 'a size that is not a number is ignored');
    r = await req({ sec: 100, cams: 'road', h: 360, speed: true, stamp: true }); { const j = await ready(r.j.job.id); ok(j.status === 'ready' && j.h === 360 && j.w === 640 && j.aud === true && near(j.dur, 8, 1.5), '360p asked for with speed / time on the picture: written at the size the camera has (not enlarged)'); }
    r = await req({ sec: 100, cams: 'road', h: 240, stamp: true }); { const j = await ready(r.j.job.id); ok(j.status === 'ready' && j.h === 240 && j.w === 426 && j.aud === true && near(j.dur, 8, 1.5), '240p with the time on the picture: two pieces joined, written at 240p'); }
    r = await req({ sec: 100, cams: 'both', h: 240, stamp: true }); { const j = await ready(r.j.job.id); ok(j.status === 'ready' && j.h === 240 && j.w === 852 && j.aud === true && near(j.dur, 8, 1.5), 'both cameras side by side at 240p: each 240 high (2 × 426 wide), the sound of the road camera'); }
    const nP = POSTS.length; pendAll = true; r = await req({ sec: 90, q: 'std', h: 480 }); pendAll = false;
    ok(POSTS.length === nP + 1 && POSTS[nP].mediaType === 'videoLowRes' && r.j.job.o.res === 'low' && r.j.job.o.h === 480, '"Standard" over a minute and a size: one lower-resolution request; the size is kept for the picture made here'); await call('DELETE', '/api/sam/videos/' + r.j.job.id); }
  // a hard-to-compress 1280 × 720 picture (about 6 Mbit/s from the camera): every smaller size is really smaller, and stays under the most it should take
  { mediaFile = 'noisy'; const src = (await ready((await req({ sec: 30, cams: 'road' })).j.job.id)); const kbps = j => Math.round(j.size * 8 / 1000 / (j.dur || 1));
    ok(src.status === 'ready' && src.w === 1280 && src.h === 720 && kbps(src) > 4000 && near(src.fps, 15, 0.6), 'the test camera: 1280 × 720, about ' + kbps(src) + ' kbit/s (copied as it is)');
    r = await req({ sec: 30, cams: 'road', h: 720 }); { const j = await ready(r.j.job.id); ok(j.status === 'ready' && j.w === 1280 && j.h === 720 && near(j.size, src.size, 64), '720p chosen and the camera has 720p: its own file, copied (same size)'); }
    const cap = { 480: 1400, 360: 800, 240: 450 }; let last = kbps(src);   // the picture's top kbit/s per size (+ the sound, + the first seconds, which the rate control lets through: a 6 s test clip shows it much more than a minute does)
    for (const h of [480, 360, 240]) { r = await req({ sec: 30, cams: 'road', h }); const j = await ready(r.j.job.id), top = cap[h] + Math.round(0.9 * 2 * cap[h] / (j.dur || 1)) + 140;
      ok(j.status === 'ready' && j.h === h && j.aud === true && kbps(j) <= top && kbps(j) < last && j.size < src.size / 2, h + 'p: ' + j.w + ' × ' + j.h + ', ' + kbps(j) + ' kbit/s (at most ' + top + ' here), smaller than the size before (' + last + ')'); last = kbps(j); }
    r = await req({ sec: 30, cams: 'road', h: 1080, stamp: true }); { const j = await ready(r.j.job.id); ok(j.status === 'ready' && j.h === 720 && j.w === 1280 && kbps(j) <= 5000 + 160, '1080p with the time on the picture: written at the camera’s 720, not enlarged, ' + kbps(j) + ' kbit/s'); }
    r = await req({ sec: 30, cams: 'road', stamp: true }); { const j = await ready(r.j.job.id); ok(j.status === 'ready' && j.h === 720 && kbps(j) > 2800, 'Original with the time on the picture: new picture at high quality (CRF 21, no cap), ' + kbps(j) + ' kbit/s'); }
    mediaFile = 'road'; }

  /* ---------- Send to bot ---------- */
  const post = (id, b) => call('POST', `/api/sam/videos/${id}/telegram`, b || {});
  const sent = async (id, st = ['sent', 'failed']) => { let j = await mine(id); for (let i = 0; i < 150 && !(j.tg && st.includes(j.tg.st)); i++) { await sleep(300); j = await mine(id); } return j; };
  r = await post(id3); ok(r.s === 409 && r.j.error === 'not_linked', 'Telegram not linked yet: 409 not_linked (the page opens the link-the-bot window)');
  r = await post('nope'); ok(r.s === 404, 'an unknown clip → 404');
  await db.query("INSERT INTO tg_chats(chat_id,user_id) VALUES('555001',$1)", [owner]);
  r = await call('POST', '/api/sam/videos', { acc: veh.acc, sid: veh.sid, start: start(), sec: 10, tz: 'America/Chicago' }); const idP = r.j.job.id; pendAll = true;   // a clip that is not ready cannot be sent
  r = await post(idP); ok(r.s === 409 && r.j.error === 'notready', 'a clip that is not ready cannot be sent'); pendAll = false; await ready(idP);
  r = await post(id3); ok(r.s === 200 && r.j.ok === true, 'Send to bot: accepted at once (the sending goes on in the background)');
  { const j = await sent(id3); ok(j.tg && j.tg.st === 'sent' && j.tg.n === 1 && j.tg.to === '@nate_tg', 'the row says: sent, to @nate_tg');
    const t = TGOK[TGOK.length - 1], pr = probe(t.file);
    ok(TGOK.length === 1 && t.chat === '555001' && t.stream === 'true' && t.parse === 'HTML' && t.w === '640' && t.h === '360' && +t.dur >= 11 && /149/.test(t.caption) && /RAWDEAL|HD/.test(t.caption) && /🔊/.test(t.caption) && !/Part/.test(t.caption), 'the bot sent ONE video to the linked chat: playable (streaming), with size and length, caption with the truck, HD and the sound mark');
    ok(pr.aud && pr.vid && near(pr.dur, 12, 1.5) && t.size === fs.statSync(path.join(DATA, 'samvid', id3 + '.mp4')).size, 'what arrived is the very file (all 12 s, sound track), not a copy of lower quality'); }
  r = await post(id3); ok(r.s === 200, 'sending again is allowed'); await sleep(100);
  { const j = await sent(id3, ['sent']); ok(TGOK.length === 2, 'sent again'); }
  r = await post(id3, { sound: false }); { await sleep(200); const j = await sent(id3, ['sent']); let k = 0; for (let i = 0; i < 60 && TGOK.length < 3; i++) await sleep(250);
    const t = TGOK[TGOK.length - 1], pr = probe(t.file); ok(TGOK.length === 3 && !pr.aud && pr.vid && near(pr.dur, 12, 1.5) && /🔇/.test(t.caption) && !/🔊/.test(t.caption), '"without sound": the bot sends the same clip with no sound track (and the caption says so)'); }
  // a big clip goes in parts, by time, nothing re-encoded
  mediaFile = 'long'; r = await req({ sec: 30, cams: 'road' }); mediaFile = 'road'; const idL = r.j.job.id; { const j = await ready(idL); ok(j.status === 'ready' && j.aud === true && j.w === 1280 && j.h === 720 && near(j.dur, 24, 1.5) && j.size > 1500000, 'a bigger clip (24 s, 1280 × 720, about 2 MB): kept at its own size'); }
  process.env.TG_VIDEO_MAX = '700000'; const k0 = TGOK.length; r = await post(idL); ok(r.s === 200, 'the big one is sent'); { const j = await sent(idL); const P = TGOK.slice(k0), tot = P.reduce((a, x) => a + probe(x.file).dur, 0);
    ok(j.tg.st === 'sent' && j.tg.n === P.length && P.length >= 3 && P.every(x => x.size <= 700000), 'over the limit: sent in parts, every part under it (' + P.length + ' parts)');
    ok(P.every((x, i) => new RegExp(`Part ${i + 1} of ${P.length}`).test(x.caption) && /_part\d+\.mp4$/.test(x.name)) && P.every(x => probe(x.file).aud && probe(x.file).h === 720) && near(tot, 24, 2.5), 'the parts are numbered, keep the sound and the 720 picture, and together are the whole 24 s'); }
  { const k1 = TGOK.length; r = await post(idL, { sound: false }); const j = await sent(idL, ['sent']); for (let i = 0; i < 80 && TGOK.length - k1 < 3; i++) await sleep(250); const P = TGOK.slice(k1); ok(P.length >= 3 && P.every(x => !probe(x.file).aud && x.size <= 700000), 'a big clip without sound: parts too, none has a sound track'); }
  delete process.env.TG_VIDEO_MAX;
  // a clip made smaller says its size in the caption, and what arrives is that smaller file
  { const k = TGOK.length; r = await post(idSm); const j = await sent(idSm); const t = TGOK[TGOK.length - 1];
    ok(j.tg.st === 'sent' && TGOK.length === k + 1 && /240p/.test(t.caption) && !/ HD /.test(t.caption) && t.w === '426' && t.h === '240' && probe(t.file).h === 240 && probe(t.file).aud, 'Send to bot: a 240p clip goes as 240p (the caption says 240p, the file is the small one, with its sound)'); }
  // Telegram's answers
  tgMode = 'blocked'; r = await post(id3); { const j = await sent(id3, ['failed']); ok(j.tg.st === 'failed' && j.tg.err === 'blocked', 'the person blocked the bot (or never pressed Start): "failed — blocked" is shown'); }
  tgMode = '429once'; { const t0 = Date.now(), k = TGOK.length; r = await post(id3); await sleep(300); const j = await sent(id3, ['sent']); ok(j.tg.st === 'sent' && TGOK.length === k + 1 && Date.now() - t0 >= 900, 'Telegram said "wait 1 second": the bot waited and sent it again'); }
  tgDelay = 1500; { const k = TGOK.length; r = await post(id3); const r2 = await post(id3); ok(r.s === 200 && r2.s === 429 && r2.j.error === 'busy', 'pressed twice while it is being sent: the second is refused (busy)'); await sent(id3, ['sent']); for (let i = 0; i < 20 && TGOK.length === k; i++) await sleep(200); } tgDelay = 0;
  // the file was cleaned away from the server: made again from Samsara
  fs.rmSync(path.join(DATA, 'samvid', id3 + '.mp4'), { force: true });
  { const L = (await call('GET', '/api/sam/videos')).j.jobs; ok(L.find(x => x.id === id3).gone === true && L.find(x => x.id === idL).gone === false && L.every(x => typeof x.gone === 'boolean'), 'the list says which clips have lost their saved file (gone), so the page can offer "prepare again" instead of a broken download'); }
  r = await call('GET', `/api/sam/videos/${id3}/file`); ok(r.s === 409 && r.j.error === 'preparing', 'the file is gone: "being prepared again" (409), not an error page');
  { const j = await ready(id3); ok(j.status === 'ready' && j.out && j.gone === false && j.aud === true && near(j.dur, 12, 1.5), 'it is put together again from Samsara'); r = await dl(id3); ok(r.s === 200 && r.p.aud, 'and can be downloaded again'); }
  // older requests (made before pieces existed) still work: Samsara's own file through a fresh link; sound taken out here; sent to Telegram
  { const iso = new Date(Date.now() - 900e3).toISOString(), iso2 = new Date(Date.now() - 840e3).toISOString(), cur = (await db.query("SELECT value FROM kv WHERE ws='main' AND key='samvid'")).rows[0].value;
    const old = { id: 'vold1', ws: 'main', rid: 'rOLD', acc: veh.acc, accN: 'Main', sid: '281474', name: '149', truck: 't1', num: '149', co: 'c1', start: iso, end: iso2, inputs: ['dashcamRoadFacing'], o: { res: 'low', cams: 'road', audio: true, speed: false, stamp: false, tz: 'America/Chicago' }, status: 'ready', at: iso, by: 'Boss', chk: 0, files: [{ input: 'dashcamRoadFacing', start: iso }], done: iso };
    const old2 = { ...old, id: 'vold2', rid: 'rOLD2', status: 'pending', files: undefined, done: undefined };
    RET.rOLD = { inputs: ['dashcamRoadFacing'], mediaType: 'videoLowRes', startTime: iso, endTime: iso2, vehicleId: '281474', file: 'road' }; RET.rOLD2 = { ...RET.rOLD };
    await db.query("UPDATE kv SET value=$1 WHERE ws='main' AND key='samvid'", [JSON.stringify([...cur, old, old2])]);
    const L = (await call('GET', '/api/sam/videos')).j.jobs, o1 = L.find(x => x.id === 'vold1'); ok(o1 && o1.parts === null && o1.out === false && o1.files.length === 1 && o1.status === 'ready', 'an older request is listed as before');
    r = await call('GET', '/api/sam/videos/vold1/file?i=0'); ok(r.s === 302 && /^https:\/\/media\.example\/road\/rOLD/.test(r.h.location), 'an older request: download goes to a fresh Samsara link');
    r = await dl('vold1', '?i=0&snd=0'); ok(r.s === 200 && /_no-sound/.test(r.cd) && !r.p.aud && r.p.vid, 'an older request, without sound: made here from Samsara’s file');
    const k = TGOK.length; r = await post('vold1'); const j = await sent('vold1'); ok(j.tg.st === 'sent' && TGOK.length === k + 1 && probe(TGOK[k].file).aud, 'an older request is sent to Telegram too (with its sound)');
    const w = await ready('vold2'); ok(w.status === 'ready' && w.out && w.aud === true && w.parts === null, 'an older request that was still waiting is put together by the new code'); }
  // each person sees only their own sending; a person without the Video Library cannot send
  r = await call('POST', '/api/users', { name: 'Mem', username: 'mem', email: 'mem@example.com', role: 'member', password: 'Another-Good-Pass-77' }); const mem = r.j && r.j.id; ok(r.s === 200 && mem, 'a member is added'); await db.query("UPDATE users SET must_change=FALSE WHERE id=$1", [mem]);
  jar = ''; r = await call('POST', '/api/login', { email: 'mem@example.com', password: 'Another-Good-Pass-77' }); ok(r.s === 200, 'the member logs in'); r = await call('GET', '/api/sam/videos');
  ok(r.s === 200 && r.j.jobs.length > 3 && r.j.jobs.every(x => x.tg === null), 'another person sees the clips but not what the owner sent to Telegram');
  r = await post(id3); ok(r.s === 409 && r.j.error === 'not_linked', 'the other person has not linked Telegram: nothing is sent to anybody else');
  jar = ''; await call('POST', '/api/login', { email: 'boss@example.com', password: 'Correct-Horse-9!' });
  r = await call('POST', '/api/access', { user: mem, deny: ['vlib'] }); ok(r.s === 200, 'the section is closed for the member'); jar = ''; await call('POST', '/api/login', { email: 'mem@example.com', password: 'Another-Good-Pass-77' });
  r = await post(id3); ok(r.s === 403, 'blocked Video Library: cannot send either'); r = await dl(id3); ok(r.s === 403, 'blocked Video Library: cannot download either');

  /* ---------- pure functions ---------- */
  const SLx = require('../lib/samlive').make({}, { dataDir: path.join(work, 'unit') }), T0 = Date.parse('2026-12-20T18:00:00Z');
  { const ass = SLx.assFileP({ o: { stamp: true, speed: true, tz: 'UTC' } }, [{ t0: T0, dur: 3 }, { t0: T0 + 65e3, dur: 2 }], [{ t: T0 - 5000, mph: 30 }, { t: T0 + 2000, mph: 45 }, { t: T0 + 65e3, mph: 45 }], 640, 360), L = ass.split('\n').filter(l => l.startsWith('Dialogue'));
    const at = (s, st) => L.find(l => l.includes(`,${s},`) && l.includes(`,${st},`));
    ok(/06:00:00 PM/.test(at('0:00:00.00', 'T') || '') && /06:00:02 PM/.test(L.find(l => l.includes('0:00:02.00,0:00:03.00')) || '') && /06:01:05 PM/.test(L.find(l => l.includes('0:00:03.00,0:00:04.00')) || '') && /06:01:06 PM/.test(L.find(l => l.includes('0:00:04.00,0:00:05.00')) || ''), 'the clock on the picture starts again from the real time of every piece (06:00:02 → 06:01:05), not 06:00:03');
    const sp = L.filter(l => /MPH/.test(l)); ok(sp.length === 2 && /0:00:00.00,0:00:02.00,S.*30 MPH/.test(sp[0]) && /0:00:02.00,0:00:05.00,S.*45 MPH/.test(sp[1]), 'the speed lines are joined across the pieces while the number stays the same'); }
  { const a = await SLx._probe(path.join(work, 'road.mp4')), b = await SLx._probe(path.join(work, 'cab.mp4')); ok(a.aud && a.w === 640 && a.h === 360 && near(a.dur, 4, .5) && !b.aud && b.w === 480, 'probe: length, size and whether there is a sound track'); }
  { const tmp = fs.mkdtempSync(path.join(work, 'tp-')), info = await SLx._probe(path.join(work, 'long.mp4')); process.env.TG_VIDEO_MAX = '700000';
    const P = await SLx._tgParts(path.join(work, 'long.mp4'), tmp, info, true); ok(P.length >= 3 && P.every(x => x.size <= 700000 && fs.existsSync(x.path)) && P.every((x, i) => i === 0 || x.off > P[i - 1].off) && near(P.reduce((a, x) => a + x.dur, 0), 24, 2), 'tgParts: cut by time into parts under the limit, in order');
    delete process.env.TG_VIDEO_MAX; const one = await SLx._tgParts(path.join(work, 'road.mp4'), tmp, await SLx._probe(path.join(work, 'road.mp4')), true); ok(one.length === 1 && one[0].path === path.join(work, 'road.mp4'), 'tgParts: a clip that fits and keeps its sound is sent as it is');
    const nos = await SLx._tgParts(path.join(work, 'road.mp4'), tmp, await SLx._probe(path.join(work, 'road.mp4')), false); ok(nos.length === 1 && !(await SLx._probe(nos[0].path)).aud, 'tgParts: without sound, a copy with no sound track');
    fs.rmSync(tmp, { recursive: true, force: true }); }
  { const vd = path.join(work, 'unit', 'samvid'); fs.mkdirSync(vd, { recursive: true }); const f = (nm, kb, ageMin) => { const p = path.join(vd, nm); fs.writeFileSync(p, Buffer.alloc(kb * 1024)); const t = new Date(Date.now() - ageMin * 60e3); fs.utimesSync(p, t, t); return p; };
    const old = f('old.mp4', 100, 9 * 1440), a = f('a.mp4', 600, 120), b = f('b.mp4', 600, 60); process.env.VID_CAP_MB = '1'; SLx._sweep(); delete process.env.VID_CAP_MB;
    ok(!fs.existsSync(old) && !fs.existsSync(a) && fs.existsSync(b), 'clean-up: a clip older than 7 days goes; over the size limit the oldest go first and the newest stays'); }
  console.log(errs.length ? `\n${errs.length} FAILED of ${n}` : `\nALL ${n} VIDEO CHECKS PASSED`);
  await db.end(); srv.close(); await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true }); fs.rmSync(DATA, { recursive: true, force: true }); process.exit(errs.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
