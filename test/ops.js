'use strict';
// Backup v2: the streaming zip, the S3 client (against a fake store), the daily copy + self-check, the full download, and Restore.
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), zlib = require('zlib');
const Z = require('../lib/zipx'), S3 = require('../lib/s3');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- a fake S3 store (path style): remembers objects, answers PUT / GET / DELETE / list (2 per page)
const OBJ = new Map(), LOG = [];
const fake = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), parts = decodeURIComponent(u.pathname).split('/').filter(Boolean), bucket = parts.shift(), key = parts.join('/');
  LOG.push({ m: req.method, p: u.pathname, auth: req.headers.authorization, sha: req.headers['x-amz-content-sha256'], date: req.headers['x-amz-date'] });
  if (bucket !== 'bk' || !/^AWS4-HMAC-SHA256 Credential=testkey\//.test(req.headers.authorization || '')) { res.statusCode = 403; return res.end('<Error><Message>denied</Message></Error>'); }
  const chunks = []; req.on('data', d => chunks.push(d)); req.on('end', () => {
    if (req.method === 'PUT') { OBJ.set(key, Buffer.concat(chunks)); res.statusCode = 200; return res.end(); }
    if (req.method === 'DELETE') { OBJ.delete(key); res.statusCode = 204; return res.end(); }
    if (req.method === 'GET' && !key) {
      const pre = u.searchParams.get('prefix') || '', tok = +(u.searchParams.get('continuation-token') || 0), all = [...OBJ.keys()].filter(k => k.startsWith(pre)).sort(), page = all.slice(tok, tok + 2);
      res.setHeader('content-type', 'application/xml'); return res.end(`<?xml version="1.0"?><ListBucketResult><IsTruncated>${tok + 2 < all.length}</IsTruncated>${tok + 2 < all.length ? `<NextContinuationToken>${tok + 2}</NextContinuationToken>` : ''}${page.map(k => `<Contents><Key>${k.replace(/&/g, '&amp;')}</Key><Size>${OBJ.get(k).length}</Size><LastModified>2026-01-01T00:00:00.000Z</LastModified></Contents>`).join('')}</ListBucketResult>`);
    }
    if (req.method === 'GET') { if (!OBJ.has(key)) { res.statusCode = 404; return res.end('<Error><Message>nope</Message></Error>'); } return res.end(OBJ.get(key)); }
    res.statusCode = 405; res.end();
  });
});

(async () => {
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  const fport = fake.address().port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zx-'));
  let bad = 0, n = 0; const chk = (c, m) => { n++; if (!c) { bad++; console.log('  FAIL', m); } };

  /* ---------- the zip writer / reader ---------- */
  {
    const f = path.join(tmp, 'a.zip'), big = Buffer.alloc(3 * 1024 * 1024 + 17, 7), src = path.join(tmp, 'pic.bin'); fs.writeFileSync(src, big);
    const w = await new Z.ZipWriter(f).open();
    await w.addBuffer('hello.txt', 'Salom, dunyo — ✓'); await w.addBuffer('data.json', JSON.stringify({ a: 1, list: new Array(500).fill('x') }));
    chk(await w.addFile('files/abc', src), 'a file is added'); chk(!(await w.addFile('files/none', path.join(tmp, 'missing'))), 'a missing file is skipped');
    const r = await w.finish(); chk(r.entries === 3, 'three entries');
    const z = await Z.openZip(f);
    chk(z.entries.map(e => e.name).join() === 'hello.txt,data.json,files/abc', 'names are listed');
    chk((await z.read(z.by.get('hello.txt'))).toString() === 'Salom, dunyo — ✓', 'text comes back (UTF-8)');
    chk(JSON.parse((await z.read(z.by.get('data.json'))).toString()).list.length === 500, 'json comes back');
    chk(Buffer.compare(await z.read(z.by.get('files/abc')), big) === 0, 'a stored file comes back byte for byte');
    await z.extract(z.by.get('files/abc'), path.join(tmp, 'out.bin')); chk(Buffer.compare(fs.readFileSync(path.join(tmp, 'out.bin')), big) === 0, 'extract writes the same bytes');
    let tooBig = false; try { await z.read(z.by.get('files/abc'), 1000); } catch { tooBig = true; } chk(tooBig, 'an entry over the limit is refused');
    await z.close();
    chk((await Z.verifyZip(f)).length === 0, 'a good zip verifies');
    // standard tools can read it too
    try { const o = require('child_process').execFileSync('python3', ['-c', 'import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); print(z.testzip(), len(z.namelist()), z.read("hello.txt").decode())', f]).toString().trim(); chk(o === 'None 3 Salom, dunyo — ✓', 'python zipfile reads and tests it: ' + o); } catch (e) { chk(false, 'python zipfile: ' + e.message.slice(0, 100)); }
    // a flipped byte is caught
    const buf = fs.readFileSync(f); buf[100] ^= 0xFF; fs.writeFileSync(path.join(tmp, 'bad.zip'), buf);
    const badList = await Z.verifyZip(path.join(tmp, 'bad.zip')).catch(() => ['x']); chk(badList.length >= 1, 'a damaged zip is caught');
    let nz = false; fs.writeFileSync(path.join(tmp, 'junk.zip'), 'this is not a zip'); try { await Z.openZip(path.join(tmp, 'junk.zip')); } catch { nz = true; } chk(nz, 'a file that is not a zip is refused');
  }

  /* ---------- the S3 client ---------- */
  const env = { BACKUP_S3_ENDPOINT: 'http://127.0.0.1:' + fport, BACKUP_S3_BUCKET: 'bk', BACKUP_S3_KEY: 'testkey', BACKUP_S3_SECRET: 'testsecret', BACKUP_S3_REGION: 'us-east-1', BACKUP_S3_PREFIX: 'topgfleet' };
  {
    chk(S3.cfg({}) === null && S3.cfg({ BACKUP_S3_BUCKET: 'b' }) === null, 'without all settings there is no S3');
    const c = S3.cfg(env); chk(c && c.style === 'path' && c.prefix === 'topgfleet' && c.bucket === 'bk', 'settings are read');
    const c2 = S3.cfg({ BACKUP_S3_BUCKET: 'mybucket', BACKUP_S3_KEY: 'k', BACKUP_S3_SECRET: 's', BACKUP_S3_REGION: 'eu-west-1' }); chk(c2.endpoint === 'https://s3.eu-west-1.amazonaws.com' && c2.style === 'virtual', 'plain AWS: regional endpoint, virtual-hosted style');
    // the AWS documentation's own example (GET with a Range header): this is how we know the signature is right
    const aws = { endpoint: 'https://s3.amazonaws.com', bucket: 'examplebucket', region: 'us-east-1', key: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', prefix: '', style: 'virtual' };
    const sg = S3.sign(aws, { method: 'GET', objKey: 'test.txt', headers: { range: 'bytes=0-9' }, payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', date: new Date('2013-05-24T00:00:00Z') });
    chk(sg.signature === 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41', 'SigV4 matches the AWS example (GET object)');
    const sg2 = S3.sign(aws, { method: 'GET', objKey: '', query: { 'max-keys': '2', prefix: 'J' }, payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', date: new Date('2013-05-24T00:00:00Z') });
    chk(sg2.signature === '34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7', 'SigV4 matches the AWS example (list)');
    const sg3 = S3.sign(aws, { method: 'PUT', objKey: 'test$file.text', headers: { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' }, payloadHash: '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072', date: new Date('2013-05-24T00:00:00Z') });
    chk(sg3.signature === '98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd', 'SigV4 matches the AWS example (PUT, odd characters)');
    await S3.put(c, 'x/one.txt', Buffer.from('hello')); await S3.put(c, 'x/two & three.txt', Buffer.from('world')); await S3.put(c, 'x/three.txt', Buffer.from('!!'));
    const f1 = path.join(tmp, 'up.bin'); fs.writeFileSync(f1, Buffer.alloc(300000, 5)); await S3.put(c, 'x/file.bin', f1, 'application/octet-stream');
    chk(OBJ.get('topgfleet/x/file.bin').length === 300000, 'a file is streamed up');
    chk((await S3.get(c, 'x/one.txt')) === 'hello', 'an object is read back');
    const ls = await S3.list(c, 'x/'); chk(ls.length === 4 && ls.some(o => o.key === 'x/two & three.txt') && ls.every(o => o.key.startsWith('x/')), 'list pages through 4 objects (2 per page) and decodes names: ' + ls.map(o => o.key));
    await S3.del(c, 'x/one.txt'); chk(!OBJ.has('topgfleet/x/one.txt'), 'delete removes it');
    chk(LOG.every(l => /SignedHeaders=(content-type;)?host;x-amz-content-sha256;x-amz-date,/.test(l.auth) && /^\d{8}T\d{6}Z$/.test(l.date)), 'every request is signed over host, content hash and date');
    const bad = { ...c, secret: 'x' }; let denied = false; try { await S3.get({ ...bad, bucket: 'other' }, 'x/two.txt'); } catch (e) { denied = /403/.test(e.message); } chk(denied, 'an error from the store carries its status');
    for (const k of [...OBJ.keys()]) OBJ.delete(k);
  }
  fs.rmSync(tmp, { recursive: true, force: true });

  /* ---------- the server: daily copy, full download, restore ---------- */
  const H = await require('./_h').boot(54342, { ...env, OPS_OFF: '1' }), ok = H.ok;
  const boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner login');
  const sync = (c, b) => c.call('POST', '/api/sync', b);
  r = await sync(boss, { upserts: [
    { c: 'trucks', id: 'tr1', d: { id: 'tr1', num: '4381', make: 'Volvo' } }, { c: 'trucks', id: 'tr2', d: { id: 'tr2', num: '4382', make: 'Kenworth' } },
    { c: 'inv', id: 'iv1', d: { id: 'iv1', vendor: 'Big Rig Tire', amt: 120, date: '2026-12-01', truck: 'tr1' } },
    { c: 'issues', id: 'is1', d: { id: 'is1', title: '4381 brake', status: 'open', created: Date.now() } }], kv: { prio: [{ id: 'hi', n: 'High' }] } });
  ok(r.s === 200, 'data is created');
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'); const big = Buffer.concat([png, Buffer.alloc(4000, 9)]);
  r = await boss.call('POST', '/api/files', big, { ct: 'image/png', headers: { 'X-Filename': 'bill.png' } }); ok(r.s === 200 && r.j.id, 'a picture is uploaded'); const fid = r.j.id;
  r = await sync(boss, { upserts: [{ c: 'docs', id: 'dc1', d: { id: 'dc1', kind: 'truck', uid: 'tr1', type: 'reg', title: 'Registration', files: [{ id: fid, name: 'bill.png' }] } }] });

  // a copy that is 40 days old sits in S3: the daily run removes it
  OBJ.set('topgfleet/main/snapshots/topgfleet-2020-01-01.zip', Buffer.from('old'));
  r = await boss.call('GET', '/api/ops/backup'); ok(r.s === 200 && r.j.s3.on === true && r.j.s3.bucket === 'bk' && r.j.keepDays === 30, 'the status shows off-site storage is set up');
  r = await boss.call('POST', '/api/ops/backup/run'); ok(r.s === 200 && r.j.state.ok === true, 'the copy is made and passes its own check');
  const st = r.j.state; ok(st.s3 === 'ok' && st.up === 1 && st.counts.trucks === 2 && st.counts.inv === 1 && st.bytes > 500, 'off-site: copy + 1 picture went up (' + JSON.stringify({ s3: st.s3, up: st.up, e: st.s3err }) + ')');
  ok([...OBJ.keys()].some(k => /^topgfleet\/main\/snapshots\/topgfleet-\d{4}-\d\d-\d\d\.zip$/.test(k)) && OBJ.has('topgfleet/main/files/' + fid) && !OBJ.has('topgfleet/main/snapshots/topgfleet-2020-01-01.zip'), 'S3 holds the copy and the picture; the 30+ day old copy is gone');
  r = await boss.call('POST', '/api/ops/backup/run'); ok(r.j.state.up === 0, 'the second run uploads no picture again');
  r = await boss.call('GET', '/api/ops/backup'); ok(r.j.snaps.length === 1 && /^topgfleet-\d{4}-\d\d-\d\d\.zip$/.test(r.j.snaps[0].name) && r.j.state.ok, 'one copy on the server, status remembered');
  const snapName = r.j.snaps[0].name;
  r = await boss.call('GET', '/api/ops/backup/snapshot/' + snapName); ok(r.s === 200 && r.h['content-type'] === 'application/zip' && r.buf.length > 500, 'the copy can be downloaded');
  { const f = path.join(os.tmpdir(), 'dl-' + Date.now() + '.zip'); fs.writeFileSync(f, r.buf); const z = await Z.openZip(f); const names = z.entries.map(e => e.name);
    ok(['README.txt', 'data.json', 'kv.json', 'files.json', 'manifest.json', 'trucks.csv', 'invoices.csv'].every(x => names.includes(x)) && !names.some(x => x.startsWith('files/')), 'the copy holds the data, settings, file list and manifest (no pictures)');
    const man = JSON.parse((await z.read(z.by.get('manifest.json'))).toString()); ok(man.app === 'TOPGFLEET' && man.format === 2 && man.ws === 'main' && man.counts.trucks === 2, 'the manifest says what is inside');
    const kv = JSON.parse((await z.read(z.by.get('kv.json'))).toString()).kv; ok(kv.prio && !('tgbot' in kv) && !('telem' in kv) && !('bkState' in kv), 'settings are in, secrets are not'); await z.close(); fs.unlinkSync(f); }
  r = await boss.call('GET', '/api/ops/backup/snapshot/..%2F..%2Fetc%2Fpasswd'); ok(r.s === 400, 'a path trick is refused');
  r = await boss.call('GET', '/api/ops/backup/snapshot/topgfleet-1999-01-01.zip'); ok(r.s === 404, 'a copy that is not there: 404');

  // the self-check notices a damaged copy
  { const dir = path.join(H.env.DATA_DIR, 'backups', 'main'), bf = path.join(dir, snapName), bb = fs.readFileSync(bf); const cp = path.join(os.tmpdir(), 'dmg-' + Date.now() + '.zip'); const dm = Buffer.from(bb); dm[200] ^= 0xFF; fs.writeFileSync(cp, dm);
    const OPS = require('../lib/ops'); void OPS; const res = await (async () => { try { return await Z.verifyZip(cp); } catch { return ['x']; } })(); ok(res.length >= 1, 'a flipped byte inside a copy is found by the check'); fs.unlinkSync(cp); }

  // the full download: with pictures
  r = await boss.call('GET', '/api/ops/backup/full'); ok(r.s === 200 && r.buf.length > 4000, 'the full download works');
  { const f = path.join(os.tmpdir(), 'full-' + Date.now() + '.zip'); fs.writeFileSync(f, r.buf); const z = await Z.openZip(f); const en = z.by.get('files/' + fid);
    ok(!!en && Buffer.compare(await z.read(en), big) === 0, 'the picture is inside, byte for byte'); const man = JSON.parse((await z.read(z.by.get('manifest.json'))).toString()); ok(man.kind === 'full' && man.filesIncluded === 1, 'the manifest counts it'); await z.close(); fs.writeFileSync(path.join(os.tmpdir(), 'ops-full.zip'), r.buf); fs.unlinkSync(f); }
  { const left = fs.existsSync(path.join(H.env.DATA_DIR, 'tmp')) ? fs.readdirSync(path.join(H.env.DATA_DIR, 'tmp')).filter(x => /^full-/.test(x)) : []; await sleep(100); ok(left.length === 0 || fs.readdirSync(path.join(H.env.DATA_DIR, 'tmp')).filter(x => /^full-/.test(x)).length === 0, 'the temporary file is removed after the download'); }

  // ---- restore
  const fullZip = fs.readFileSync(path.join(os.tmpdir(), 'ops-full.zip'));
  // now change things: delete a truck and an invoice, edit another truck, change a permission list and a setting
  r = await sync(boss, { deletes: [{ c: 'trucks', id: 'tr1' }, { c: 'inv', id: 'iv1' }], upserts: [{ c: 'trucks', id: 'tr2', d: { id: 'tr2', num: '4382', make: 'CHANGED' } }, { c: 'trucks', id: 'tr9', d: { id: 'tr9', num: '9999' } }], kv: { prio: [{ id: 'x', n: 'Other' }] } });
  await H.q("DELETE FROM files WHERE id=$1", [fid]); fs.unlinkSync(path.join(H.env.DATA_DIR, fid));
  await H.q("INSERT INTO kv(ws,key,value) VALUES('main','pageDeny','{\"u1\":[\"invoices\"]}') ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value");
  r = await boss.call('POST', '/api/ops/restore/upload', Buffer.from('not a zip at all'), { ct: 'application/zip' }); ok(r.s === 422 && r.j.error === 'format', 'a file that is not a copy is refused');
  r = await boss.call('POST', '/api/ops/restore/upload', fullZip, { ct: 'application/zip' }); ok(r.s === 200 && r.j.ok && r.j.token, 'a copy is read: ' + (r.j.error || ''));
  const pv = r.j, row = c => pv.rows.find(x => x.c === c);
  ok(row('trucks').file === 2 && row('trucks').now === 2 && row('trucks').add === 1 && row('trucks').change === 1 && row('trucks').remove === 1, 'the preview counts trucks: 1 would come back, 1 would change, 1 would go (' + JSON.stringify(row('trucks')) + ')');
  ok(row('inv').add === 1 && pv.pics === 1 && pv.hasKv && pv.kind === 'full', 'the preview sees the invoice, the picture and the settings');
  r = await boss.call('POST', '/api/ops/restore/apply', { token: pv.token, mode: 'missing', confirm: 'no' }); ok(r.s === 400 && r.j.error === 'confirm', 'without typing RESTORE nothing happens');
  r = await boss.call('POST', '/api/ops/restore/apply', { token: 'zzz', mode: 'missing', confirm: 'RESTORE' }); ok(r.s === 404, 'an unknown token: 404');
  r = await boss.call('POST', '/api/ops/restore/apply', { token: pv.token, mode: 'missing', confirm: 'RESTORE' }); ok(r.s === 200 && r.j.ok && /^pre-restore-/.test(r.j.safety), 'restore "add what is missing" works, a safety copy is made first');
  r = await boss.call('GET', '/api/state'); let DB = r.j.DB;
  ok(DB.trucks.some(x => x.id === 'tr1') && DB.inv.some(x => x.id === 'iv1'), 'the deleted truck and invoice are back');
  ok(DB.trucks.find(x => x.id === 'tr2').make === 'CHANGED' && DB.trucks.some(x => x.id === 'tr9'), 'what exists now was not touched (edit and new truck stay)');
  ok(r.j.S.prio[0].id === 'x', 'an existing setting was not overwritten');
  ok((await H.q("SELECT 1 FROM files WHERE id=$1", [fid])).rows.length === 1 && fs.existsSync(path.join(H.env.DATA_DIR, fid)), 'the picture is back on the server and in the list');
  r = await boss.call('GET', '/api/files/' + fid); ok(r.s === 200 && Buffer.compare(r.buf, big) === 0, 'and it opens');
  r = await boss.call('GET', '/api/ops/backup'); ok(r.j.snaps.some(x => /^pre-restore-/.test(x.name)), 'the safety copy is listed');
  r = await boss.call('POST', '/api/ops/restore/apply', { token: pv.token, mode: 'missing', confirm: 'RESTORE' }); ok(r.s === 404, 'a token works once');

  r = await boss.call('POST', '/api/ops/restore/upload', fullZip, { ct: 'application/zip' }); const pv2 = r.j;
  r = await boss.call('POST', '/api/ops/restore/apply', { token: pv2.token, mode: 'replace', confirm: 'restore' }); ok(r.s === 200 && r.j.ok, 'restore "replace everything" works (RESTORE typed in any case)');
  r = await boss.call('GET', '/api/state'); DB = r.j.DB;
  ok(DB.trucks.length === 2 && !DB.trucks.some(x => x.id === 'tr9') && DB.trucks.find(x => x.id === 'tr2').make === 'Kenworth', 'the data equals the copy again (new truck gone, edit reverted)');
  ok(r.j.S.prio[0].id === 'hi', 'the setting is back as it was');
  r = await boss.call('GET', '/api/trash'); ok(r.j.items.some(x => x.rid === 'tr9' && x.via === 'restore'), 'what the restore removed went to the Trash');
  { const pd = await H.q("SELECT value FROM kv WHERE ws='main' AND key='pageDeny'"); ok(pd.rows[0] && pd.rows[0].value.u1, 'access lists are never changed by a restore'); }

  // a copy from another workspace is refused; a member cannot use any of it
  { const zf = path.join(os.tmpdir(), 'ws-' + Date.now() + '.zip'); const w = await new Z.ZipWriter(zf).open(); await w.addBuffer('data.json', JSON.stringify({ app: 'TOPGFLEET', collections: { trucks: [] } })); await w.addBuffer('manifest.json', JSON.stringify({ ws: 'other-co' })); await w.finish();
    r = await boss.call('POST', '/api/ops/restore/upload', fs.readFileSync(zf), { ct: 'application/zip' }); ok(r.s === 422 && r.j.error === 'other_ws', 'a copy of another company is refused'); fs.unlinkSync(zf); }
  { const zf = path.join(os.tmpdir(), 'old-' + Date.now() + '.zip'); const w = await new Z.ZipWriter(zf).open(); await w.addBuffer('data.json', JSON.stringify({ app: 'TOPGFLEET', exported: '2026-01-01', collections: { trucks: [{ id: 'old1', num: '1' }], issues: [] }, settings: { stat: [{ id: 's1', n: 'Working' }] } })); await w.finish();
    r = await boss.call('POST', '/api/ops/restore/upload', fs.readFileSync(zf), { ct: 'application/zip' }); ok(r.s === 200 && r.j.kind === 'old' && !r.j.hasKv, 'an old-style copy (data.json only) is understood');
    r = await boss.call('POST', '/api/ops/restore/apply', { token: r.j.token, mode: 'missing', confirm: 'RESTORE' }); ok(r.s === 200, 'and can be applied'); fs.unlinkSync(zf);
    r = await boss.call('GET', '/api/state'); ok(r.j.DB.trucks.some(x => x.id === 'old1') && r.j.DB.trucks.length === 3, 'its truck was added'); }
  r = await boss.call('POST', '/api/users', { email: 'mem@example.com', username: 'mem', name: 'Mem', role: 'member', password: 'Another-Good-Pass-77' }); await H.q("UPDATE users SET must_change=FALSE WHERE email='mem@example.com'");
  const mem = H.client(); await mem.login('mem@example.com', 'Another-Good-Pass-77');
  for (const [m, u] of [['GET', '/api/ops/backup'], ['POST', '/api/ops/backup/run'], ['GET', '/api/ops/backup/full'], ['POST', '/api/ops/restore/upload'], ['POST', '/api/ops/backup/s3test']]) { r = await mem.call(m, u, m === 'POST' ? {} : undefined); ok(r.s === 403, 'a member cannot ' + m + ' ' + u); }
  r = await boss.call('POST', '/api/ops/backup/s3test'); ok(r.j.ok === true, 'the connection test writes, reads and removes a small file');

  // retention on the server: a 40-day-old copy is removed, a 10-day-old one stays
  { const dir = path.join(H.env.DATA_DIR, 'backups', 'main'); fs.writeFileSync(path.join(dir, 'topgfleet-2020-02-02.zip'), 'x'); const d10 = new Date(Date.now() - 10 * 864e5).toISOString().slice(0, 10); fs.writeFileSync(path.join(dir, `topgfleet-${d10}.zip`), 'x');
    await boss.call('POST', '/api/ops/backup/run'); const left = fs.readdirSync(dir); ok(!left.includes('topgfleet-2020-02-02.zip') && left.includes(`topgfleet-${d10}.zip`), 'copies older than 30 days are removed from the server'); }
  // a failing store: the run still succeeds locally, says the off-site part failed
  process.env.BACKUP_S3_SECRET = ''; r = await boss.call('POST', '/api/ops/backup/run'); ok(r.j.state.ok === true && r.j.state.s3 === 'off', 'with the store switched off the copy is still made');
  process.env.BACKUP_S3_SECRET = 'testsecret'; process.env.BACKUP_S3_BUCKET = 'wrong'; r = await boss.call('POST', '/api/ops/backup/run'); ok(r.j.state.ok === true && r.j.state.s3 === 'fail' && /403/.test(r.j.state.s3err || ''), 'a wrong bucket: the copy is made, the off-site part reports its error (' + (r.j.state.s3err || '') + ')');
  process.env.BACKUP_S3_BUCKET = 'bk';

  fake.close(); console.log(bad + (H.ok ? 0 : 0) ? `\n${bad} local checks FAILED` : `\n(${n} local checks passed)`);
  if (bad) { H.ok(false, bad + ' local checks failed'); }
  H.finish();
})().catch(e => { console.error('CRASH', e); process.exit(1); });
