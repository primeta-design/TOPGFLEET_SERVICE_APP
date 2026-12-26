'use strict';
// The owner stays anonymous. Everybody else sees "CIO" wherever his name would show: in the team list (his row has no name, e-mail, Telegram name or photo),
// in the people written on records (who added, who closed, notes, history, trash), in what the assistant tells, in what the bot posts to groups.
// His own screen keeps his name in his own account. Telegram and Samsara are not called.
const fs = require('fs'), path = require('path');
(async () => {
  const H = await require('./_h').boot(54382, { ADMIN_NAME: 'Nate Quill', OPS_OFF: '1' }), { ok } = H;
  const CIO = require('../lib/cio'), PW = 'Purple-Anchor-42', NAME = 'Nate Quill', MAIL = 'boss@example.com', now = Date.now();
  const boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'the owner signs in');
  r = await boss.call('GET', '/api/me'); const ownerId = r.j.user.id;
  ok(r.j.user.cio === true && r.j.user.name === NAME, 'the owner is told that he is the anonymous one, and sees his own name');
  const mk = async (name, email, role) => { const x = await boss.call('POST', '/api/users', { name, username: name.toLowerCase(), email, role, password: PW }); ok(x.s === 200, name + ' (' + role + ') is added'); return x.j.id; };
  const aid = await mk('Andrew', 'andrew@example.com', 'admin'); await mk('Bea', 'bea@example.com', 'member'); await mk('Vic', 'vic@example.com', 'viewer');
  r = await boss.call('PATCH', '/api/me', { tg: 'nate_fleet', avatar: 'data:image/png;base64,iVBORw0KGgo=' }); ok(r.s === 200, 'the owner has a photo and a Telegram name');
  const as = async email => { const c = H.client(); const lr = await c.login(email, PW); ok(lr.s === 200, email + ' signs in'); return c; };
  const andrew = await as('andrew@example.com'), bea = await as('bea@example.com'), vic = await as('vic@example.com');
  const st = async c => { const x = await c.call('GET', '/api/state'); ok(x.s === 200, 'state answers'); return x.j; };
  const raw = async (coll, id) => ((await H.q("SELECT data FROM records WHERE ws='main' AND coll=$1 AND id=$2", [coll, id])).rows[0] || {}).data;

  /* ---------------- the data: his name written the old way, in every kind of place ---------------- */
  r = await boss.call('POST', '/api/sync', { upserts: [
    { c: 'trucks', id: 't1', d: { id: 't1', num: '4381' } },
    { c: 'issues', id: 'i1', d: { id: 'i1', title: '4381', desc: 'Check engine', pr: 'p1', status: 'closed', created: now - 1e6, closedAt: now, cby: NAME, closedBy: NAME, owner: ownerId,
      cmt: [{ id: 'n1', by: NAME, at: now - 5e5, txt: NAME + ' called the shop' }, { id: 'n2', by: 'Andrew', at: now - 4e5, txt: 'ok' }],
      log: [{ at: now - 3e5, by: NAME + ' (Telegram)', act: 'tg:take' }, { at: now - 2e5, by: 'nate quill (AI)', act: 'edit' }] } },
    { c: 'issues', id: 'i3', d: { id: 'i3', title: '4381', desc: 'Plain', pr: 'p1', status: 'open', created: now, cby: NAME } },
    { c: 'inv', id: 'v1', d: { id: 'v1', vendor: 'Big Rig Tire', amt: 100, date: '2026-12-01', truck: 't1', by: NAME, apprBy: NAME } },
    { c: 'inv', id: 'v2', d: { id: 'v2', vendor: 'Cheap Oil', amt: 20, date: '2026-12-02', truck: 't1', by: 'Andrew' } },
    { c: 'docs', id: 'dc1', d: { id: 'dc1', kind: 'truck', uid: 't1', type: 'reg', exp: '2027-01-01', ub: NAME, eb: NAME } },
    { c: 'vend', id: 'vd1', d: { id: 'vd1', name: 'Shop One', revs: [{ id: 'r1', by: NAME, at: 1, text: 'good' }] } }] });
  ok(r.s === 200, 'the records are saved');

  /* ---------------- 1) the team that each person is sent ---------------- */
  const bossSt = await st(boss), ownerRow = bossSt.team.find(m => m.id === ownerId);
  ok(ownerRow && ownerRow.n === NAME && ownerRow.m === MAIL && ownerRow.u && ownerRow.tg === 'nate_fleet' && !!ownerRow.av && !ownerRow.cio, 'the owner sees his own row in full');
  for (const [who, c] of [['an admin', andrew], ['a member', bea], ['a Management person', vic]]) {
    const s = await st(c), row = s.team.find(m => m.id === ownerId), js = JSON.stringify(s);
    ok(row && row.n === 'CIO' && row.cio === true && row.owner === true && !row.u && !row.m && !row.tg && !row.av && !row.co, who + ' gets his row without a name, e-mail, sign-in name, Telegram name or photo');
    ok(!js.includes(MAIL) && !js.includes('nate_fleet') && !/boss/i.test(JSON.stringify(s.team)) && !s.team.some(m => /nate|quill/i.test(JSON.stringify(m))), who + ': nothing of him in the team list (' + s.team.map(m => m.n).join(', ') + ')');
    ok(s.team.length === bossSt.team.length, who + ': the row is there (an issue given to him still finds its row)');
  }
  r = await andrew.call('GET', '/api/avatar/' + ownerId); ok(r.s === 404, 'his photo is not served to an admin (' + r.s + ')');
  r = await bea.call('GET', '/api/avatar/' + ownerId); ok(r.s === 404, 'nor to a member');
  r = await boss.call('GET', '/api/avatar/' + ownerId); ok(r.s === 200 && /image\/png/.test(r.h['content-type']), 'the owner reads his own photo');
  r = await andrew.call('GET', '/api/users'); { const L = r.j && r.j.users; ok(r.s === 200 && Array.isArray(L) && !L.some(u => u.id === ownerId || /nate/i.test(JSON.stringify(u))), 'the admin list of users does not hold him'); }

  /* ---------------- 2) the names written on records ---------------- */
  { const s = await st(andrew), iss = s.DB.issues.find(i => i.id === 'i1');
    ok(iss.cby === 'CIO' && iss.closedBy === 'CIO' && iss.cmt[0].by === 'CIO' && iss.cmt[1].by === 'Andrew', 'issue: created by, closed by and the note author say CIO, other people keep their name');
    ok(iss.log[0].by === 'CIO (Telegram)' && iss.log[1].by === 'CIO (AI)', 'the "(Telegram)" and "(AI)" tails stay, the name is CIO (' + iss.log.map(x => x.by) + ')');
    ok(iss.cmt[0].txt === NAME + ' called the shop', 'a sentence somebody typed is not touched');
    const inv = s.DB.inv.find(i => i.id === 'v1'), inv2 = s.DB.inv.find(i => i.id === 'v2'), d = s.DB.docs.find(x => x.id === 'dc1'), v = s.DB.vend.find(x => x.id === 'vd1');
    ok(inv.by === 'CIO' && inv.apprBy === 'CIO' && inv2.by === 'Andrew', 'invoice: added by / approved by');
    ok(d.ub === 'CIO' && d.eb === 'CIO', 'document: uploaded by / edited by');
    ok(v.revs[0].by === 'CIO', 'shop review: written by');
    ok((JSON.stringify(s).match(/Nate/g) || []).length === 1, 'his name is left in one place only: the sentence somebody typed');
    ok(s.team.find(m => m.id === ownerId).n === 'CIO' && iss.owner === ownerId, 'an issue given to him is given to "CIO"'); }
  { const s = await st(boss), iss = s.DB.issues.find(i => i.id === 'i1'); ok(iss.cby === NAME && iss.cmt[0].by === NAME, 'the owner’s own screen is not changed (the data is kept as it was written)'); }
  { const d = await raw('issues', 'i1'); ok(d.cby === NAME && d.cmt[0].by === NAME, 'and the stored records are not rewritten by reading'); }
  { const s = await st(vic), iss = s.DB.issues.find(i => i.id === 'i1'); ok(!iss || (iss.cby === 'CIO' && iss.cmt === undefined), 'a Management person: CIO too, and still no notes'); }

  /* ---------------- 3) history and trash ---------------- */
  const hist = async (c, id, pred, who) => { let x; for (let i = 0; i < 75; i++) { x = await who.call('GET', '/api/history?c=' + c + '&id=' + id); if (x.s !== 200 || pred(x.j.items || [])) break; await H.sleep(40); } return x; };
  r = await boss.call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'v1', d: { id: 'v1', vendor: 'Big Rig Tire', amt: 150, date: '2026-12-01', truck: 't1', by: NAME, apprBy: 'Andrew' } }] }); ok(r.s === 200, 'the owner edits an invoice');
  r = await hist('inv', 'v1', a => a.length >= 2, andrew); ok(r.s === 200 && r.j.items.length >= 2, 'the history answers');
  { const it = r.j.items; ok(it.every(x => x.by === 'CIO'), 'history: every line made by him says CIO (' + it.map(x => x.by) + ')');
    const f = (it.find(x => x.act === 'edit') || {}).f || []; ok(f.some(x => x[0] === 'amt' && x[2] === 150), 'history: the change itself is shown');
    ok(f.some(x => x[0] === 'apprBy' && x[1] === 'CIO' && x[2] === 'Andrew') && !JSON.stringify(it).includes('Nate'), 'history: a changed "approved by" shows CIO, never his name'); }
  { const x = await hist('inv', 'v1', a => a.length >= 2, boss); ok(x.s === 200 && x.j.items.length >= 2 && x.j.items.every(i => i.by === 'CIO'), 'the owner’s own history says CIO too (' + (x.j.items || []).map(i => i.by) + ')'); }
  r = await boss.call('POST', '/api/sync', { deletes: [{ c: 'inv', id: 'v2' }] }); ok(r.s === 200, 'the owner deletes an invoice');
  r = await andrew.call('GET', '/api/trash'); ok(r.s === 200 && r.j.items.length >= 1 && r.j.items.every(x => x.by === 'CIO') && !JSON.stringify(r.j).includes('Nate'), 'trash: deleted by CIO (' + (r.j.items || []).map(x => x.by) + ')');
  { const x = await boss.call('GET', '/api/trash'); ok(x.s === 200 && x.j.items.length >= 1 && x.j.items.every(i => i.by === 'CIO'), 'the owner’s own trash says CIO too (' + (x.j.items || []).map(i => i.by) + ')'); }
  { const t = (r.j.items || [])[0]; if (t) { const b = await andrew.call('POST', '/api/trash/' + t.id + '/restore'); ok(b.s === 200 && !JSON.stringify(b.j).includes('Nate'), 'trash: a restored record does not carry his name'); } }

  /* ---------------- 4) saving on top of his older words: no false conflict, no leak ---------------- */
  r = await boss.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i2', d: { id: 'i2', title: '4381', desc: 'Rattle', pr: 'p1', status: 'open', created: now, cby: NAME, cmt: [{ id: 'm1', by: NAME, at: now, txt: 'first' }] } }] }); ok(r.s === 200, 'an open issue with his note');
  { const seen = (await st(andrew)).DB.issues.find(i => i.id === 'i2');
    r = await andrew.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i2', d: { ...seen, cmt: [...seen.cmt, { id: 'm2', by: 'Andrew', at: now + 1, txt: 'seen' }] }, k: ['cmt'], b: { cmt: seen.cmt } }] });
    ok(r.s === 200, 'Andrew adds a note under his older one: not refused (' + r.s + ')');
    const d = await raw('issues', 'i2'); ok(d.cmt.length === 2 && d.cmt[1].by === 'Andrew' && d.cmt[1].txt === 'seen' && d.cby === NAME, 'both notes are saved, the rest of the record is as it was');
    r = await andrew.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i2', d: { ...seen, cmt: [{ id: 'zz', by: 'Andrew', at: now, txt: 'late' }] }, k: ['cmt'], b: { cmt: [] } }] });
    ok(r.s === 409 && r.j.items && r.j.items[0] && !JSON.stringify(r.j).includes('Nate'), 'a real conflict is still a conflict, and the copy that comes back does not name him (' + r.s + ')'); }
  /* a shop review of his cannot be removed by somebody else */
  { const seen = (await st(andrew)).DB.vend.find(x => x.id === 'vd1');
    r = await andrew.call('POST', '/api/sync', { upserts: [{ c: 'vend', id: 'vd1', d: { ...seen, revs: [] } }] }); ok(r.s === 200, 'Andrew tries to remove the review');
    const d = await raw('vend', 'vd1'); ok(d.revs.length === 1 && d.revs[0].id === 'r1', 'his review stays (only its writer, or the owner, can remove it)'); }
  /* a whole record (not only the changed fields) saved by somebody else: the History lists what changed, not his name */
  r = await boss.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i5', d: { id: 'i5', title: '4381', desc: 'Squeak', pr: 'p1', status: 'open', created: now, cby: NAME, cmt: [{ id: 'q1', by: NAME, at: now, txt: 'first' }] } }] }); ok(r.s === 200, 'an open issue that he started');
  { const seen = (await st(andrew)).DB.issues.find(i => i.id === 'i5');
    r = await andrew.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i5', d: { ...seen, desc: 'Squeak on the left' } }] }); ok(r.s === 200, 'Andrew saves the whole record and changes one field');
    const x = await hist('issues', 'i5', a => a.some(i => i.act === 'edit'), andrew), e = (x.j.items || []).find(i => i.act === 'edit'), f = (e && e.f) || [];
    ok(f.length === 1 && f[0][0] === 'desc', 'the History lists the one field that changed, not the fields that hold his name (' + JSON.stringify(f.map(i => i[0])) + ')'); }

  /* ---------------- 5) what the server writes when he acts ---------------- */
  r = await boss.call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'v7', d: { id: 'v7', vendor: 'New Shop', amt: 5, date: '2026-12-03', truck: 't1' } }] }); ok(r.s === 200, 'the owner adds an invoice without a name');
  { const d = await raw('inv', 'v7'); ok(d.by === 'CIO', 'who added it: CIO (' + d.by + ')'); }
  r = await andrew.call('POST', '/api/sync', { upserts: [{ c: 'inv', id: 'v8', d: { id: 'v8', vendor: 'Other Shop', amt: 6, date: '2026-12-03', truck: 't1' } }] }); ok(r.s === 200, 'Andrew adds one');
  { const d = await raw('inv', 'v8'); ok(d.by === 'Andrew', 'his own name stays on his own work'); }

  /* ---------------- 6) he renames himself: the old name is still hidden ---------------- */
  r = await boss.call('PATCH', '/api/me', { name: 'Nathan Q' }); ok(r.s === 200, 'the owner changes his name');
  await boss.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i4', d: { id: 'i4', title: '4381', desc: 'After', pr: 'p1', status: 'open', created: now, cby: 'Nathan Q' } }] });
  { const s = await st(andrew); ok(s.DB.issues.find(i => i.id === 'i1').cby === 'CIO' && s.DB.issues.find(i => i.id === 'i4').cby === 'CIO', 'the old name and the new name both read CIO');
    ok(!JSON.stringify(s).match(/nathan|quill\b(?! called)/i) && s.team.find(m => m.id === ownerId).n === 'CIO', 'nothing of either name in the answer'); }
  { const s = await st(boss); ok(s.team.find(m => m.id === ownerId).n === 'Nathan Q', 'the owner sees his new name in his own account'); }

  /* ---------------- 7) the assistant ---------------- */
  const TGm = require('../lib/telegram'), AI = TGm.ai();
  const rowOf = async e => (await H.q('SELECT * FROM users WHERE email=$1', [e])).rows[0], andrewRow = await rowOf('andrew@example.com'), ownerRowDb = await rowOf(MAIL);
  { const L = await AI.runTool(andrewRow, 'read', 'list_users', {}); ok(Array.isArray(L) && L.some(u => u.name === 'CIO') && !JSON.stringify(L).match(/nath|quill|boss@/i), 'the assistant lists people: him as CIO, without an e-mail address'); }
  { const L = await AI.runTool(ownerRowDb, 'owner', 'list_users', {}); ok(Array.isArray(L) && L.some(u => u.name === 'Nathan Q' && u.email === MAIL), 'the owner’s assistant lists him by name'); }
  { const L = await AI.runTool(andrewRow, 'read', 'list_records', { coll: 'issues', limit: 100 }); const i1 = (L.records || []).find(i => i.id === 'i1');
    ok(i1 && i1.cby === 'CIO' && i1.cmt[0].by === 'CIO' && i1.log[0].by === 'CIO (Telegram)', 'the assistant reads records with his name as CIO'); }
  { const L = await AI.runTool(andrewRow, 'read', 'list_records', { coll: 'issues', search: 'plain' }), M = await AI.runTool(andrewRow, 'read', 'list_records', { coll: 'issues', search: 'nate quill' }), O = await AI.runTool(ownerRowDb, 'owner', 'list_records', { coll: 'issues', search: 'nate quill' });
    ok((L.records || []).length === 1 && (L.records[0].cby === 'CIO'), 'the assistant finds the record by its text');
    ok(!(M.records || []).some(i => i.id === 'i3') && (O.records || []).some(i => i.id === 'i3'), 'searching for his name finds nothing in the "created by" of a record for Andrew (the owner finds it)'); }

  /* ---------------- 7b) he renames himself a second time, in the people editor: every older name stays hidden ---------------- */
  r = await boss.call('POST', '/api/sync', { upserts: [{ c: 'issues', id: 'i6', d: { id: 'i6', title: '4381', desc: 'Third', pr: 'p1', status: 'open', created: now, cby: 'Nathan Q' } }] }); ok(r.s === 200, 'a record written under the name he has now');
  r = await boss.call('PATCH', '/api/users/' + ownerId, { name: 'Quill N' }); ok(r.s === 200, 'the owner renames himself in the people editor');
  CIO.forget();   // a moment later: his list of names is looked at again every 15 seconds
  { const s = await st(andrew); ok(s.DB.issues.find(i => i.id === 'i6').cby === 'CIO' && s.DB.issues.find(i => i.id === 'i1').cby === 'CIO', 'the name he had a moment ago and the first one both read CIO'); }

  /* ---------------- 8) the rule is in the code too: nobody writes his real name into something shared ---------------- */
  const root = path.join(__dirname, '..'), files = ['server.js', ...fs.readdirSync(path.join(root, 'lib')).filter(f => f.endsWith('.js') && f !== 'cio.js').map(f => 'lib/' + f)];
  const bad = [];
  for (const f of files) fs.readFileSync(path.join(root, f), 'utf8').split('\n').forEach((line, i) => {
    const code = line.replace(/\/\/.*$/, '');
    if (/\b(?:by|offBy|apprBy|revBy|closedBy|cby)\s*[:=]\s*[^,;)}]*\b(?:req\.u|lu|user|u)\.name\b/.test(code)) bad.push(f + ':' + (i + 1));
    if (/\b(?:esc|T|FLOW\.T)\([^)]*\b(?:req\.u|lu)\.name\b/.test(code) && !/\bu\.is_owner\s*\?/.test(code)) bad.push(f + ':' + (i + 1) + ' (text)');
  });
  ok(bad.length === 0, 'no place writes or posts a person’s raw name as "who did it" (' + bad.join(', ') + ')');
  const rawName = [];   // the name of the person who acts is never used as it is stored: CIO.shown(...) says CIO for him
  for (const f of files) fs.readFileSync(path.join(root, f), 'utf8').split('\n').forEach((line, i) => { if (/\b(?:req\.u|lu|user)\.name\b/.test(line.replace(/\/\/.*$/, ''))) rawName.push(f + ':' + (i + 1)); });
  ok(rawName.length === 0, 'the acting person’s name is always taken through CIO.shown(...) (' + rawName.join(', ') + ')');
  { const calls = fs.readFileSync(path.join(root, 'server.js'), 'utf8').split('\n').filter(l => /\bmergePatch\(/.test(l) && !/function mergePatch/.test(l));
    ok(calls.length >= 2 && calls.every(l => /mergePatch\([^)]*req\.cio\)/.test(l)), 'every field-level merge is compared with the page’s copy of the record (his name as CIO): ' + calls.length + ' places'); }
  // lib/cio.js itself
  ok(CIO.shown({ is_owner: true, super: true, name: 'X' }) === 'CIO' && CIO.shown({ is_owner: true, super: false, name: 'Tenant Boss' }) === 'Tenant Boss' && CIO.shown({ name: 'Bea' }) === 'Bea', 'only the platform owner is CIO: another workspace’s owner keeps his name');
  { const set = new Set(['nate quill']); ok(CIO.maskStr(set, ' NATE quill ') === 'CIO' && CIO.maskStr(set, 'Nate Quill (AI)') === 'CIO (AI)' && CIO.maskStr(set, 'Nate Quillen') === 'Nate Quillen' && CIO.maskStr(set, 'Andrew') === 'Andrew', 'name matching: whole names only, with or without a tail');
    const o = { by: 'Nate Quill', note: 'Nate Quill', list: [{ cby: 'nate quill' }] }, d = CIO.deep(set, o); ok(d.by === 'CIO' && d.note === 'Nate Quill' && d.list[0].cby === 'CIO' && o.by === 'Nate Quill' && o.list[0].cby === 'nate quill', 'masking makes a copy: the original is not changed'); }
  await H.finish();
})().catch(e => { console.error(e); process.exit(1); });
