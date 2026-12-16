'use strict';
// Phase A, the small server pieces: the same-invoice rule, short Google Maps links, invoices kept off Telegram, the AI told about a duplicate.
const realFetch = global.fetch, SEEN = [];
const HOPS = {
  'https://maps.app.goo.gl/abc': 'https://goo.gl/maps/xyz',
  'https://goo.gl/maps/xyz': 'https://www.google.com/maps/place/Big+Rig+Tire/@41.2,-87.6,17z/data=!3d41.2!4d-87.6',
  'https://maps.app.goo.gl/loop': 'https://maps.app.goo.gl/loop',
  'https://maps.app.goo.gl/evil': 'https://evil.example.com/maps/place/x',
  'https://maps.app.goo.gl/plain': null
};
const fakeFetch = async (u, o) => {
  SEEN.push(String(u));
  const nx = HOPS[String(u)];
  if (nx) return { status: 302, headers: { get: k => (/location/i.test(k) ? nx : null) } };
  if (nx === null) return { status: 200, headers: { get: () => null } };
  return { status: 404, headers: { get: () => null } };
};
global.fetch = async (u, o) => (/^https:\/\/(maps\.app\.goo\.gl|goo\.gl|evil\.example\.com)\//.test(String(u)) ? fakeFetch(u, o) : realFetch(u, o));

(async () => {
  const Dupes = require('../lib/dupes'), SL = require('../lib/shortlink');
  let okN = 0; const bad = [];
  const chk = (c, m) => { okN++; if (!c) { bad.push(m); console.log('  FAIL', m); } };

  /* ---- the same-invoice rule ---- */
  const A = { id: 'a', vendor: ' Big  Rig Tire ', num: '#INV-7', amt: 120, date: '2026-12-01', truck: 'tr1' };
  chk(Dupes.sameInvoice(A, { id: 'b', vendor: 'big rig tire', num: 'inv-7', amt: 5, date: '2026-01-01' }) === 'num', 'same shop and number (case, spaces, # ignored) = same invoice');
  chk(Dupes.sameInvoice(A, { id: 'b', vendor: 'Other Shop', num: 'INV-7', amt: 120, date: '2026-12-01', truck: 'tr1' }) === null, 'the same number at another shop is not a duplicate');
  chk(Dupes.sameInvoice({ id: 'a', vendor: 'S', num: 'N/A' }, { id: 'b', vendor: 'S', num: 'n/a' }) === null, '"N/A" is no invoice number');
  chk(Dupes.sameInvoice({ id: 'a', vendor: 'S', num: '' }, { id: 'b', vendor: 'S', num: '' }) === null, 'two empty numbers are not the same');
  chk(Dupes.sameInvoice({ id: 'a', vendor: 'S', amt: 99.5, date: '2026-12-02', truck: 't9' }, { id: 'b', vendor: 's', amt: 99.5, date: '2026-12-02', truck: 't9' }) === 'amt', 'same shop, amount, day and truck = same invoice');
  chk(Dupes.sameInvoice({ id: 'a', vendor: 'S', amt: 99.5, date: '2026-12-02', truck: 't9' }, { id: 'b', vendor: 'S', amt: 99.5, date: '2026-12-03', truck: 't9' }) === null, 'another day is another invoice');
  chk(Dupes.sameInvoice({ id: 'a', vendor: 'S', amt: 99.5, date: '2026-12-02', truckT: ' 4381 ' }, { id: 'b', vendor: 'S', amt: 99.5, date: '2026-12-02', truckT: '4381' }) === 'amt', 'a unit that is only typed text still matches');
  chk(Dupes.sameInvoice({ id: 'a', vendor: 'S', amt: 0, date: '2026-12-02', truck: 't9' }, { id: 'b', vendor: 'S', amt: 0, date: '2026-12-02', truck: 't9' }) === null, 'free (0) invoices are not matched by amount');
  chk(Dupes.sameInvoice(A, A) === null && Dupes.sameInvoice(A, { ...A }) === null, 'a record is never its own duplicate');
  chk(Dupes.findInvoiceDup([{ id: 'x', vendor: 'Z', num: '1' }, { id: 'y', vendor: 'big rig tire', num: 'INV-7' }], A).rec.id === 'y', 'findInvoiceDup returns the one that matches');
  chk(Dupes.findInvoiceDup(undefined, A) === null, 'no list: no duplicate');

  /* ---- short Google Maps links ---- */
  let u = await SL.resolve('https://maps.app.goo.gl/abc', fakeFetch);
  chk(u && /google\.com\/maps\/place\/Big\+Rig\+Tire\/@41\.2,-87\.6/.test(u), 'a short link is followed (two hops) to the long place address');
  chk(await SL.resolve('http://maps.app.goo.gl/abc', fakeFetch) === null, 'http is refused');
  chk(await SL.resolve('https://evil.example.com/abc', fakeFetch) === null, 'another host is never opened');
  chk(await SL.resolve('https://goo.gl/other/abc', fakeFetch) === null, 'goo.gl is only for /maps links');
  chk(await SL.resolve('https://maps.app.goo.gl/evil', fakeFetch) === null, 'a redirect to another host is refused');
  chk(await SL.resolve('https://maps.app.goo.gl/loop', fakeFetch, 4) === null, 'a loop ends after a few hops');
  chk(await SL.resolve('https://maps.app.goo.gl/plain', fakeFetch) === null, 'a page that is not Google Maps gives nothing');
  chk(await SL.resolve('https://user:pw@maps.app.goo.gl/abc', fakeFetch) === null, 'a link with a password part is refused');
  chk(await SL.resolve('not a url', fakeFetch) === null && await SL.resolve('', fakeFetch) === null, 'junk gives nothing');
  chk(await SL.resolve('https://maps.app.goo.gl/abc', async () => { throw new Error('net'); }) === null, 'a network error gives nothing');

  /* ---- the server ---- */
  const H = await require('./_h').boot(54344), ok = H.ok;
  const TG = require('../lib/telegram'), CALLS = [];
  TG.notifyNewInvoices = (list) => { CALLS.push(...list.map(x => x.id)); };
  const boss = H.client(); let r = await boss.call('GET', '/api/geo/resolve?u=' + encodeURIComponent('https://maps.app.goo.gl/abc'));
  ok(r.s === 401, 'resolving needs a sign-in');
  r = await boss.login(); ok(r.s === 200, 'owner login');
  SEEN.length = 0;
  r = await boss.call('GET', '/api/geo/resolve?u=' + encodeURIComponent('https://maps.app.goo.gl/abc')); ok(r.s === 200 && /\/maps\/place\/Big\+Rig\+Tire\//.test(r.j.url), 'the server gives the long address');
  r = await boss.call('GET', '/api/geo/resolve?u=' + encodeURIComponent('https://evil.example.com/x')); ok(r.s === 422 && r.j.error === 'link', 'another host: 422');
  ok(!SEEN.some(x => /evil/.test(x)), 'the server did not even open the other host');
  r = await boss.call('GET', '/api/geo/resolve'); ok(r.s === 422, 'no link: 422');

  const sync = (b) => boss.call('POST', '/api/sync', b);
  r = await sync({ upserts: [{ c: 'trucks', id: 'tr1', d: { id: 'tr1', num: '4381', make: 'Volvo' } }] }); ok(r.s === 200, 'a truck exists');
  r = await sync({ upserts: [{ c: 'inv', id: 'ivA', d: { id: 'ivA', vendor: 'Shop A', amt: 50, date: '2026-12-01', truck: 'tr1', reason: 'other' } }] }); ok(r.s === 200, 'a normal invoice is saved');
  await H.sleep(400); ok(CALLS.includes('ivA'), 'a normal new invoice goes to Telegram');
  r = await sync({ upserts: [{ c: 'inv', id: 'ivB', d: { id: 'ivB', vendor: 'Shop B', amt: 60, date: '2026-12-01', truck: 'tr1', reason: 'other', noTg: true, src: 'pm' } }] }); ok(r.s === 200, 'an invoice made from a PM entry is saved');
  await H.sleep(400); ok(!CALLS.includes('ivB'), 'a PM invoice (noTg) is not posted to Telegram');
  { const row = (await H.q("SELECT data FROM records WHERE coll='inv' AND id='ivB'")).rows[0]; ok(row && row.data.noTg === true && row.data.src === 'pm', 'the noTg mark is kept on the record'); }
  r = await sync({ upserts: [{ c: 'inv', id: 'ivC', d: { id: 'ivC', vendor: 'Shop C', amt: 70, date: '2026-12-01', truck: 'tr1', reason: 'other', pend: true, noTg: true } }] });
  r = await sync({ upserts: [{ c: 'inv', id: 'ivC', d: { id: 'ivC', vendor: 'Shop C', amt: 70, date: '2026-12-01', truck: 'tr1', reason: 'other', noTg: true } }] });
  await H.sleep(400); ok(!CALLS.includes('ivC'), 'a PM invoice that waited for approval stays off Telegram when it is approved');

  /* ---- the AI is told about a duplicate before it saves ---- */
  const ai = TG.ai(), owner = (await H.q('SELECT * FROM users WHERE is_owner')).rows[0];
  const inv = { vendor: 'Big Rig Tire', num: 'INV-9', amt: 120, date: '2026-12-01', truck: 'tr1' };
  let a = await ai.runTool(owner, 'owner', 'save_record', { coll: 'inv', data: inv }); ok(a && a.ok && a.created, 'the AI saves a new invoice');
  a = await ai.runTool(owner, 'owner', 'save_record', { coll: 'inv', data: { ...inv, num: ' #inv-9 ', amt: 999 } }); ok(a && /possible duplicate/.test(a.error || '') && /INV-9/.test(a.error), 'the same shop and number again: refused, with the saved one named (' + JSON.stringify(a).slice(0, 80) + ')');
  a = await ai.runTool(owner, 'owner', 'save_record', { coll: 'inv', data: { vendor: 'Big Rig Tire', num: 'INV-10', amt: 120, date: '2026-12-01', truck: 'tr1' } }); ok(a && /possible duplicate/.test(a.error || ''), 'same shop, amount, day and unit: refused too');
  a = await ai.runTool(owner, 'owner', 'save_record', { coll: 'inv', data: { vendor: 'Big Rig Tire', num: 'INV-10', amt: 121, date: '2026-12-01', truck: 'tr1' } }); ok(a && a.ok, 'a different amount is a different invoice');
  a = await ai.runTool(owner, 'owner', 'save_record', { coll: 'inv', data: { ...inv, dupOk: true } }); ok(a && a.ok && a.created && a.record.dupOk === undefined, 'when the person says it is another one, dupOk saves it (and is not stored)');
  const id1 = a.record.id;
  a = await ai.runTool(owner, 'owner', 'save_record', { coll: 'inv', id: id1, data: { notes: 'second copy' } }); ok(a && a.ok && !a.created, 'changing a saved invoice is never blocked by this check');
  a = await ai.runTool(owner, 'owner', 'save_records', { items: [{ coll: 'inv', data: { vendor: 'New Shop', num: 'Q1', amt: 10, date: '2026-12-02' } }, { coll: 'inv', data: { vendor: 'New Shop', num: 'Q1', amt: 10, date: '2026-12-02' } }] });
  ok(a && a.saved === 1 && a.errors.length === 1 && /possible duplicate/.test(a.errors[0].error), 'in a batch the second copy is caught, the first is saved');
  a = await ai.runTool(owner, 'owner', 'save_record', { coll: 'trucks', data: { num: '9999' } }); ok(a && a.ok, 'other records are not affected');

  global.fetch = realFetch;
  console.log(bad.length ? `\n${bad.length} FAILED of ${okN} (pure checks)` : `\n${okN} pure checks passed`);
  if (bad.length) { try { await H.finish(); } catch (e) {} process.exit(1); }
  await H.finish();
})().catch(e => { console.error('TEST CRASH', e); process.exit(1); });
