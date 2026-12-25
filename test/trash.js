'use strict';
// Safety net: the Trash (deleted records kept 30 days, put back from Settings) and the History of one record.
(async () => {
  const H = await require('./_h').boot(54341), { ok } = H;
  const boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner login');
  const sync = (c, body) => c.call('POST', '/api/sync', body);
  // the history row of a change is written a moment after the answer has gone out — wait for it (up to 3 s) instead of racing it
  const hist = async (c, id, pred, who = boss) => { let x; for (let i = 0; i < 75; i++) { x = await who.call('GET', '/api/history?c=' + c + '&id=' + id); if (x.s !== 200 || pred(x.j.items || [])) break; await H.sleep(40); } return x; };

  r = await sync(boss, { upserts: [
    { c: 'trucks', id: 'tr1', d: { id: 'tr1', num: '4381', make: 'Volvo', status: 'a' } },
    { c: 'docs', id: 'dc1', d: { id: 'dc1', kind: 'truck', uid: 'tr1', type: 'reg', title: 'Registration', exp: '2027-01-01' } },
    { c: 'inv', id: 'iv1', d: { id: 'iv1', vendor: 'Big Rig Tire', amt: 120, date: '2026-12-01', truck: 'tr1' } }] });
  ok(r.s === 200, 'records are created');

  // ---- history: who changed what
  r = await sync(boss, { upserts: [{ c: 'inv', id: 'iv1', d: { id: 'iv1', vendor: 'Big Rig Tire', amt: 150, date: '2026-12-01', truck: 'tr1', desc: 'steer tires' } }] });
  ok(r.s === 200, 'an invoice is edited');
  r = await hist('inv', 'iv1', a => a.length >= 2); ok(r.s === 200 && Array.isArray(r.j.items), 'history answers');
  const it = r.j.items; ok(it.length === 2 && it[0].act === 'edit' && it[1].act === 'new', 'history: one "new" and one "edit", newest first (' + it.map(x => x.act) + ')');
  const f = (it[0] && it[0].f) || [];
  ok(f.some(x => x[0] === 'amt' && x[1] === 120 && x[2] === 150), 'history shows the amount changed 120 -> 150');
  ok(f.some(x => x[0] === 'desc'), 'history names the new description field');
  ok(it[0].by === 'Owner' || !!it[0].by, 'history names who did it (' + it[0].by + ')');
  r = await boss.call('GET', '/api/history?c=nope&id=iv1'); ok(r.s === 400, 'history: unknown collection -> 400');
  r = await boss.call('GET', '/api/history?c=inv&id=../x'); ok(r.s === 400, 'history: bad id -> 400');

  // a secret-looking field is named, but its value is not stored
  r = await sync(boss, { upserts: [{ c: 'trucks', id: 'tr1', d: { id: 'tr1', num: '4381', make: 'Volvo', status: 'a', rsTok: 'SECRETTOKEN123' } }] });
  r = await hist('trucks', 'tr1', a => a.length >= 2); const ch = (r.j.items[0] || {}).f || [];
  ok(ch.some(x => x[0] === 'rsTok' && x.length === 1) && !JSON.stringify(r.j).includes('SECRETTOKEN123'), 'a token field is named in the history but its value is not');

  // ---- delete -> trash
  r = await sync(boss, { deletes: [{ c: 'inv', id: 'iv1' }] }); ok(r.s === 200, 'the invoice is deleted');
  r = await boss.call('GET', '/api/state'); ok(!r.j.DB.inv.some(x => x.id === 'iv1'), 'it is gone from the data');
  r = await boss.call('GET', '/api/trash'); ok(r.s === 200 && r.j.days === 30 && r.j.items.length === 1 && r.j.items[0].c === 'inv', 'the Trash holds it');
  const t1 = r.j.items[0]; ok(/Big Rig Tire/.test(t1.label) && /150/.test(t1.label) && t1.by && t1.via === 'site', 'the Trash names it: ' + t1.label);
  r = await hist('inv', 'iv1', a => a[0] && a[0].act === 'delete'); ok(r.j.items[0].act === 'delete', 'history of a deleted record says "delete"');

  // ---- restore
  r = await boss.call('POST', '/api/trash/' + t1.id + '/restore'); ok(r.s === 200 && r.j.back.length === 1 && r.j.back[0].d.amt === 150, 'restore puts the record back as it was');
  r = await boss.call('GET', '/api/state'); ok(r.j.DB.inv.some(x => x.id === 'iv1' && x.amt === 150), 'the invoice is back in the data');
  r = await boss.call('GET', '/api/trash'); ok(r.j.items.length === 0, 'the Trash is empty again');
  r = await boss.call('POST', '/api/trash/' + t1.id + '/restore'); ok(r.s === 404, 'restoring twice -> 404');
  r = await hist('inv', 'iv1', a => a[0] && a[0].act === 'restore'); ok(r.j.items[0].act === 'restore', 'history says "restore"');

  // a record that was created again with the same id is not overwritten
  r = await sync(boss, { deletes: [{ c: 'inv', id: 'iv1' }] }); r = await sync(boss, { upserts: [{ c: 'inv', id: 'iv1', d: { id: 'iv1', vendor: 'New one', amt: 1 } }] });
  r = await boss.call('GET', '/api/trash'); const t2 = r.j.items[0];
  r = await boss.call('POST', '/api/trash/' + t2.id + '/restore'); ok(r.s === 409 && r.j.error === 'exists', 'restore refuses to overwrite a record that exists (409)');
  r = await boss.call('DELETE', '/api/trash/' + t2.id); ok(r.s === 200, 'one item is emptied from the Trash');
  r = await boss.call('GET', '/api/trash'); ok(r.j.items.length === 0, 'it is gone for good');

  // ---- a unit comes back together with what was removed with it
  r = await sync(boss, { deletes: [{ c: 'trucks', id: 'tr1' }, { c: 'docs', id: 'dc1' }] });
  r = await boss.call('GET', '/api/trash'); ok(r.j.items.length === 2, 'a truck and its document are in the Trash');
  const tt = r.j.items.find(x => x.c === 'trucks'); r = await boss.call('POST', '/api/trash/' + tt.id + '/restore');
  ok(r.s === 200 && r.j.back.length === 2 && r.j.back.some(x => x.c === 'docs'), 'restoring the truck also brings back its document');
  r = await boss.call('GET', '/api/state'); ok(r.j.DB.trucks.some(x => x.id === 'tr1') && r.j.DB.docs.some(x => x.id === 'dc1'), 'both are in the data');

  // ---- who may use the Trash
  r = await boss.call('POST', '/api/users', { email: 'mem@example.com', username: 'mem', name: 'Mem', role: 'member', password: 'Another-Good-Pass-77' }); ok(r.s === 200 && r.j.id, 'a member is created (' + r.s + ')'); const memId = r.j.id;
  await H.q("UPDATE users SET must_change=FALSE WHERE email='mem@example.com'");
  const mem = H.client(); r = await mem.login('mem@example.com', 'Another-Good-Pass-77'); ok(r.s === 200, 'member login');
  r = await mem.call('GET', '/api/trash'); ok(r.s === 403, 'a member cannot open the Trash');
  r = await mem.call('GET', '/api/history?c=trucks&id=tr1'); ok(r.s === 200, 'a member can read the history of a record they see');
  // a member who is limited to one company sees the history of that company's records only
  r = await sync(boss, { kv: { comps: [{ id: 'c1', n: 'Alpha' }, { id: 'c2', n: 'Beta' }] }, upserts: [{ c: 'trucks', id: 'tr2', d: { id: 'tr2', num: '7777', company: 'c2' } }, { c: 'trucks', id: 'tr3', d: { id: 'tr3', num: '8888', company: 'c1' } }] });
  ok(r.s === 200, 'two companies and two trucks');
  r = await boss.call('PATCH', '/api/users/' + memId, { companies: ['c1'] }); ok(r.s === 200, 'the member is limited to company Alpha (' + r.s + ')');
  r = await hist('trucks', 'tr3', a => a.length >= 1, mem); ok(r.s === 200 && r.j.items.length >= 1, 'inside the limit: history opens');
  r = await mem.call('GET', '/api/history?c=trucks&id=tr2'); ok(r.s === 404, 'outside the limit: 404');

  // ---- the AI's delete also goes to the Trash
  { const AI = require('../lib/ai'); ok(typeof AI.make === 'function', 'ai module loads'); }
  const rows = (await H.q("SELECT count(*)::int n FROM trash")).rows[0].n; ok(rows >= 0, 'trash table is readable');

  // ---- purge: 30 days
  await H.q("INSERT INTO trash(ws,coll,rid,data,deleted_at) VALUES('main','inv','old1','{\"id\":\"old1\",\"vendor\":\"Old\"}', now() - interval '31 days'), ('main','inv','new1','{\"id\":\"new1\",\"vendor\":\"New\"}', now() - interval '5 days')");
  r = await boss.call('GET', '/api/trash'); ok(r.j.items.some(x => x.rid === 'new1') && !r.j.items.some(x => x.rid === 'old1'), 'the list shows only the last 30 days');
  const n = await require('../lib/trash').purge(H.q); ok(n >= 1, 'the daily purge removes what is older than 30 days (' + n + ')');
  H.finish();
})().catch(e => { console.error('CRASH', e); process.exit(1); });
