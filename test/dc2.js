'use strict';
// Documents: how long each kind is valid (term), "N days left", a pencil to edit, an Info panel for a unit, earlier versions that stay (history),
// who may delete, the Documents PDF (charts, one unit), and the way back from the AI assistant pages. Server + the real page (jsdom).
const { JSDOM, VirtualConsole } = require('jsdom');
let H;
(async () => {
  H = await require('./_h').boot(54353, { ANTHROPIC_API_KEY: 'sk-test' }); const { ok } = H;
  const DOCCUR = require('../lib/doccur'), TG = require('../lib/telegram.js'), RP = require('../lib/reports.js');
  const base = 'http://localhost:' + H.port, errs = [];
  const pad = n => String(n).padStart(2, '0'), ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const canon = v => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v, sameJ = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));   // Postgres jsonb does not keep the order of keys
  const day = k => { const d = new Date(); d.setDate(d.getDate() + k); return ymd(d); };
  const iso = k => new Date(Date.now() + k * 864e5).toISOString();

  /* ================= 1. the rule: which record is current and which is history (server and page use the same one) ================= */
  const mk = (id, type, exp, x) => Object.assign({ id, kind: 'truck', uid: 't1', type, exp }, x || {});
  const idAt = k => (Date.now() + k * 864e5).toString(36) + 'abcde';
  const FIX = {
    'the later expiry wins': [mk('x1', 'reg', '2026-01-10'), mk('x2', 'reg', '2027-01-10')],
    'same expiry: the newer upload wins': [mk('y1', 'reg', '2027-01-10', { up: '2026-01-01T00:00:00.000Z' }), mk('y2', 'reg', '2027-01-10', { up: '2026-06-01T00:00:00.000Z' })],
    'same expiry, no upload time: the newer id (its creation time) wins': [mk(idAt(-100), 'ins', '2027-03-03'), mk(idAt(-10), 'ins', '2027-03-03')],
    'a document without a date loses to one with a date': [mk('u1', 'ann', ''), mk('u2', 'ann', '2026-05-05')],
    'a single document without a date is current': [mk('s1', 'ann', '')],
    'permits and "other" documents are never replaced': [mk('p1', 'perm', '2026-01-01'), mk('p2', 'perm', '2027-01-01'), mk('o1', 'other', '2026-01-01'), mk('o2', 'other', '2027-01-01')],
    'other units and other kinds are separate': [mk('a1', 'reg', '2026-01-01'), mk('a2', 'reg', '2027-01-01', { uid: 't2' }), mk('a3', 'reg', '2025-01-01', { kind: 'trailer' }), mk('a4', 'ins', '2024-01-01')],
    'a tie in everything: the larger id wins, always the same': [mk('k2', 'reg', '2027-01-01'), mk('k1', 'reg', '2027-01-01'), mk('k3', 'reg', '2027-01-01')],
    'three renewals: only the latest is current': [mk('r1', 'ann', '2024-05-01'), mk('r3', 'ann', '2026-05-01'), mk('r2', 'ann', '2025-05-01')],
  };

  /* ================= 2. the server ================= */
  const owner = H.client(), ad = H.client(), mb = H.client(), vw = H.client();
  await owner.login();
  const co = 'c1'; let r = await owner.call('POST', '/api/sync', { kv: { comps: [{ id: co, n: 'Alpha Haul' }] } }); ok(r.s === 200, 'a company exists');
  const mkU = async (u, role, c) => { const x = await owner.call('POST', '/api/users', { name: u, username: u, email: u + '@example.com', role, password: 'Purple-Anchor-42' }); const l = await c.login(u + '@example.com', 'Purple-Anchor-42'); return { id: x.j && x.j.id, s: x.s, l: l.s }; };
  const U = { ad: await mkU('ad1', 'admin', ad), mb: await mkU('mb1', 'member', mb), vw: await mkU('vw1', 'viewer', vw) };
  ok(U.ad.s === 200 && U.mb.s === 200 && U.vw.s === 200 && U.ad.l === 200 && U.mb.l === 200 && U.vw.l === 200, 'an admin, a member and a Management person sign in');
  const f = (id, name) => ({ id, name, type: 'application/pdf', size: 120000 });
  const T = (id, num, x) => ({ c: 'trucks', id, d: Object.assign({ id, num, company: co, status: '' }, x || {}) });
  const D = (id, kind, uid, type, exp, x) => ({ c: 'docs', id, d: Object.assign({ id, kind, uid, type, exp, title: '', files: [], vis: true, notes: '' }, x || {}) });
  const TOK = 'Roadside-Token_0123456789abcdefABCD';
  r = await owner.call('POST', '/api/sync', { upserts: [
    T('t1', '101', { rsTok: TOK }), T('t2', '202'), T('t3', '303'), T('t4', '404'), { c: 'trailers', id: 'l1', d: { id: 'l1', num: 'L-1', company: co, type: 'Dry Van' } },
    D('a1', 'truck', 't1', 'reg', day(-40), { title: '2025 registration', iss: day(-405), up: iso(-405), ub: 'Ann', files: [f('fa1', 'reg-2025.pdf')] }),
    D('a2', 'truck', 't1', 'reg', day(200), { title: '2026 registration', iss: day(-165), up: iso(-165), ub: 'Ann', files: [f('fa2', 'reg-2026.pdf'), f('fa2b', 'receipt.jpg')], notes: 'Paid at the DMV' }),
    D('a3', 'truck', 't1', 'ann', day(10), { title: 'Annual inspection', iss: day(-355), up: iso(-355), ub: 'Bob', files: [f('fa3', 'annual.pdf')] }),
    D('a5', 'truck', 't1', 'perm', day(-100), { title: 'Hidden permit', vis: false }),
    D('b1', 'truck', 't2', 'reg', day(-3), { files: [f('fb1', 'reg.pdf')] }), D('b2', 'truck', 't2', 'ins', day(90), { title: 'Progressive policy' }),
    D('c1', 'trailer', 'l1', 'reg', day(400), { iss: day(-100) }),
    D('e1', 'truck', 't4', 'reg', day(50)), D('e2', 'truck', 't4', 'ins', day(60)), D('e3', 'truck', 't3', 'reg', day(70)),
  ] });
  ok(r.s === 200, 'documents are saved with a done-on date, an upload time and who uploaded');
  r = await owner.call('GET', '/api/state'); const sd = (r.j.DB || r.j).docs || [];
  ok(sd.some(x => x.id === 'a2' && x.iss === day(-165) && /^\d{4}-\d\d-\d\dT/.test(x.up) && x.ub === 'Ann'), 'the server keeps the done-on date (iss), the upload time (up) and the uploader (ub)');

  // the term setting: who may save it, and what it may hold
  const kv = v => owner.call('POST', '/api/sync', { kv: { docTerm: v } });
  r = await kv({ ann: { n: 1, u: 'y' }, reg: { n: 6, u: 'm' }, ins: { n: 90, u: 'd' } }); ok(r.s === 200, 'terms in years, months and days are saved');
  r = await owner.call('GET', '/api/state'); ok(sameJ(r.j.S.docTerm, { ann: { n: 1, u: 'y' }, reg: { n: 6, u: 'm' }, ins: { n: 90, u: 'd' } }), 'and given back to every page: ' + JSON.stringify(r.j.S.docTerm));
  for (const [v, why] of [[{ ann: { n: 0, u: 'd' } }, 'zero'], [{ ann: { n: 1.5, u: 'm' } }, 'a fraction'], [{ ann: { n: 3651, u: 'd' } }, 'more than 3650 days'], [{ ann: { n: 121, u: 'm' } }, 'more than 120 months'], [{ ann: { n: 11, u: 'y' } }, 'more than 10 years'], [{ ann: { n: 1, u: 'w' } }, 'weeks'], [{ ann: { n: '2', u: 'y' } }, 'a number written as text'], [{ foo: { n: 1, u: 'y' } }, 'an unknown kind'], [[], 'a list'], ['x', 'a string'], [{ ann: 5 }, 'not an object']]) {
    r = await kv(v); ok(r.s === 400 && r.j.error === 'bad' && r.j.key === 'docTerm', 'a bad term is refused (' + why + ')');
  }
  r = await kv({}); ok(r.s === 200, 'no term at all is allowed'); r = await owner.call('GET', '/api/state'); ok(JSON.stringify(r.j.S.docTerm) === '{}', 'and it means "no term", not the default');
  r = await mb.call('POST', '/api/sync', { kv: { docTerm: { ann: { n: 2, u: 'y' } } } }); ok(r.s === 403, 'a member cannot change the terms (only the owner, or people allowed to configure)');
  r = await ad.call('POST', '/api/sync', { kv: { docTerm: { ann: { n: 2, u: 'y' } } } }); ok(r.s === 403, 'nor an admin without that permission');
  r = await vw.call('POST', '/api/sync', { kv: { docTerm: { ann: { n: 2, u: 'y' } } } }); ok(r.s === 403, 'nor a Management person');
  await kv({ ann: { n: 1, u: 'y' } });

  // who may delete a document
  r = await mb.call('POST', '/api/sync', { deletes: [{ c: 'docs', id: 'a1' }] }); ok(r.s === 403 && r.j.error === 'owner', 'a member cannot delete a document');
  r = await owner.call('GET', '/api/state'); ok(((r.j.DB || r.j).docs || []).some(x => x.id === 'a1'), 'and it is still there');
  r = await mb.call('POST', '/api/sync', { deletes: [{ c: 'docs', id: 'e1' }, { c: 'docs', id: 'e2' }, { c: 'trucks', id: 't4' }] });
  ok(r.s === 200, 'deleting a whole truck takes its documents with it, also for a member (' + r.s + ')');
  r = await mb.call('POST', '/api/sync', { deletes: [{ c: 'docs', id: 'e3' }, { c: 'trucks', id: 't4' }] }); ok(r.s === 403 && r.j.error === 'owner', 'but a document of another unit does not ride along with it');
  r = await vw.call('POST', '/api/sync', { deletes: [{ c: 'docs', id: 'a1' }] }); ok(r.s === 403, 'a Management person cannot delete either');
  r = await ad.call('POST', '/api/sync', { deletes: [{ c: 'docs', id: 'e3' }] }); ok(r.s === 200, 'an admin can delete a document');
  r = await owner.call('POST', '/api/sync', { upserts: [D('a9', 'truck', 't2', 'perm', day(5))] }); r = await owner.call('POST', '/api/sync', { deletes: [{ c: 'docs', id: 'a9' }] }); ok(r.s === 200, 'and so can the owner');

  // the roadside page, the Telegram morning summary, the weekly report: only the current document of each kind
  r = await owner.call('GET', '/api/roadside/' + TOK);
  const rtypes = (r.j.docs || []).map(d => d.type + ':' + d.exp).sort();
  ok(r.s === 200 && rtypes.join() === ['ann:' + day(10), 'reg:' + day(200)].join(), 'roadside page: the current registration and inspection only: not the old registration, not the document marked "not for drivers" (' + rtypes + ')');
  { const DB = { trucks: [{ id: 't1', num: '101' }], trailers: [], drivers: [], plans: [], issues: [], docs: [mk('o1', 'reg', day(-40)), mk('o2', 'reg', day(300)), mk('o3', 'ann', day(-2))] };
    let c = TG.compute(DB, {}, day(0)); ok(c.over.length === 1 && /Annual inspection/.test(c.over[0]) && c.soon.length === 0, 'Telegram morning summary: an expired registration that was renewed is no alert (' + c.over + ')');
    DB.docs = DB.docs.filter(d => d.id !== 'o2'); c = TG.compute(DB, {}, day(0)); ok(c.over.length === 2, 'delete the renewal and the old one is the current one again: it alerts');
    const S = {}; DB.docs = [mk('o1', 'ins', day(5)), mk('o2', 'ins', day(200))]; ok(RP.docsSoon(DB, S, day(0), '', 30).length === 0, 'weekly / monthly report: an insurance that was renewed early is not listed as ending'); DB.docs = [mk('o1', 'ins', day(5))]; ok(RP.docsSoon(DB, S, day(0), '', 30).length === 1, '… and is listed when it is the only one'); }

  /* ================= 3. the real page ================= */
  const sleepN = ms => new Promise(z => setTimeout(z, ms));
  const openPage = async (email, pw) => {
    const jar = {}; const vc = new VirtualConsole(); vc.on('jsdomError', e => errs.push('JSDOM ' + e.message.slice(0, 200)));
    const html = await (await fetch(base + '/')).text();
    const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v;
      const rr = await fetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc = rr.headers.get('set-cookie'); if (sc) { const m = /(tf_sid=[^;]*)/.exec(sc); jar.v = m && m[1].endsWith('=') ? '' : m && m[1]; } return rr; };
    const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + '/', pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; } });
    const w = dom.window; w.print = () => {}; w.scrollTo = () => {}; await sleepN(700);
    const P = { w, d: w.document, ev: c => w.eval(c), click: s => { const e = typeof s === 'string' ? w.document.querySelector(s) : s; if (!e) throw new Error('no el ' + s); e.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); } };
    const sv = (sel, v) => { const e = w.document.querySelector(sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); }; P.set = sv;
    sv('#lem', email); sv('#lpw', pw); P.click('[data-a=login]'); await sleepN(1300);
    P.ev('window.pullRemote=async()=>{}'); return P;
  };
  const A = await openPage('boss@example.com', 'Correct-Horse-9!');
  ok(A.ev('S.in') === true, 'the owner is signed in');
  const q = s => A.d.querySelector(s), qa = s => [...A.d.querySelectorAll(s)], txt = el => (el ? el.textContent : '').replace(/\s+/g, ' ').trim();
  for (const [name, F] of Object.entries(FIX)) {
    const a = JSON.stringify(DOCCUR.current(F).map(d => d.id).sort()), b = A.ev('JSON.stringify(docCur(' + JSON.stringify(F) + ').map(d=>d.id).sort())');
    ok(a === b, 'one rule for the server and the page: ' + name + ' (' + a + ' / ' + b + ')');
  }
  ok(JSON.stringify(DOCCUR.current(FIX['the later expiry wins']).map(d => d.id)) === '["x2"]' && JSON.stringify(DOCCUR.current(FIX['same expiry: the newer upload wins']).map(d => d.id)) === '["y2"]' && JSON.stringify(DOCCUR.current(FIX['a document without a date loses to one with a date']).map(d => d.id)) === '["u2"]' && DOCCUR.current(FIX['permits and "other" documents are never replaced']).length === 4 && JSON.stringify(DOCCUR.current(FIX['a tie in everything: the larger id wins, always the same']).map(d => d.id)) === '["k3"]', 'and the answers are the ones we expect');
  ok(A.ev('JSON.stringify(Object.keys(docTermAll()))') === '["ann"]' && A.ev('docTermOf("ann").n+docTermOf("ann").u') === '1y' && A.ev('docTermOf("reg")') === null, 'the term setting reaches the page (Annual inspection = 1 year; the others have none)');

  // ---- term arithmetic ----
  const ta = (s, n, u) => A.ev(`termAdd(${JSON.stringify(s)},{n:${n},u:"${u}"})`);
  ok(ta('2026-12-10', 1, 'y') === '2027-12-10' && ta('2026-12-10', 6, 'm') === '2027-06-10' && ta('2026-12-10', 90, 'd') === '2027-03-10', 'terms add up: 1 year, 6 months, 90 days');
  ok(ta('2026-08-31', 6, 'm') === '2027-02-28' && ta('2027-01-31', 1, 'm') === '2027-02-28' && ta('2028-01-31', 1, 'm') === '2028-02-29', 'months end on the last day of a shorter month');
  ok(ta('2028-02-29', 1, 'y') === '2029-02-28' && ta('2027-02-28', 1, 'y') === '2028-02-28' && ta('2026-12-31', 2, 'm') === '2027-02-28', 'a leap day plus one year is 28 February');
  ok(A.ev('termSub("2027-12-10",{n:1,u:"y"})') === '2026-12-10' && A.ev('termSub("2027-02-28",{n:1,u:"m"})') === '2027-01-28', 'and back');
  ok(A.ev('termTx({n:1,u:"y"})') === '1 year' && A.ev('termTx({n:18,u:"m"})') === '18 months' && A.ev('termTx({n:90,u:"d"})') === '90 days' && A.ev('termTx({n:1,u:"d"})') === '1 day', 'a term reads as words');
  ok(A.ev('dlTx(25)') === '25 days left' && A.ev('dlTx(1)') === '1 day left' && A.ev('dlTx(0)') === 'Expires today' && A.ev('dlTx(-1)') === 'Expired 1 day ago' && A.ev('dlTx(-6)') === 'Expired 6 days ago', 'days left reads as words');

  // ---- the table ----
  A.ev('go("documents")'); await sleepN(500);
  const rowOf = n => qa('#c table tr.rw').find(rw => rw.querySelector('b').textContent.trim() === n);
  const r101 = rowOf('101'), r202 = rowOf('202'), rL1 = rowOf('L-1'), r303 = rowOf('303');
  ok(!!r101 && !!r202 && !!rL1 && !!r303 && !rowOf('404'), 'the table has a row per unit (the deleted truck is gone)');
  const cells = rw => [...rw.querySelectorAll(':scope > td')].filter(td => !td.classList.contains('bkc'));
  const c101 = cells(r101); // unit, reg, ins, ann, perm?, other?
  ok(/200 days left/.test(txt(c101[1])) && /1 earlier/.test(txt(c101[1])) && /Missing/.test(txt(c101[2])) && /10 days left/.test(txt(c101[3])), 'next to the date: how many days are left; an older version is counted ("1 earlier"); a missing one says Missing (' + txt(c101[1]) + ' | ' + txt(c101[3]) + ')');
  ok(c101[1].querySelectorAll('.tg').length === 1 && txt(c101[1].querySelector('.tg')).includes(A.ev('fd(byId(DB.docs,"a2").exp)')), 'only the current registration is in the table, with its date (the old one is history)');
  ok(/Expired 3 days ago/.test(txt(cells(r202)[1])), 'an expired one says how long ago');
  ok(!/days left/.test(txt(c101[2])) && !!c101[2].querySelector('[data-a=addDocFor][data-t=ins]'), 'a missing document has a plus button');
  ok(c101[1].querySelectorAll('[data-a=docPen]').length === 1 && c101[3].querySelectorAll('[data-a=docPen]').length === 1 && c101[1].querySelectorAll('[data-a=docEdit]').length === 0 && c101[1].querySelector('.tg').dataset.a === 'openDoc' && r101.dataset.a === 'docInfo', 'a pencil beside each date; the date opens Info; the row opens Info');
  ok(c101[1].querySelector('[data-a=docPen]').dataset.id === 'a2', 'the pencil belongs to the current document');
  const cL = cells(rL1); ok(/80|400 days left/.test(txt(cL[1])) && !/Missing/.test(txt(cL[3] || '')), 'a trailer does not need an annual inspection');

  // ---- the date opens the Info panel, never the form ----
  const card = t => qa('#dr .dxc').find(c => txt(c.querySelector('.dxh b')) === t);
  A.click(c101[1].querySelector('.tg')); await sleepN(300);
  ok(!q('#dr [data-a=drSave]') && qa('#dr .dxc').length === 4, 'a click on the date opens Info (not the edit form): a card for each required kind, and for any other document on file (' + qa('#dr .dxc').length + ')');
  ok(/not required/.test(txt(card('Permit').querySelector('.dxh'))) && !/not required/.test(txt(card('Registration').querySelector('.dxh'))), 'a kind that is on file but not required says so');
  ok(txt(q('#dr .dt2 b')) === '101' && /Truck/.test(txt(q('#dr .dt2 small'))), 'Info is headed by the unit');
  ok(/1 Valid/.test(txt(q('#dr .db'))) && /1 Expires soon/.test(txt(q('#dr .db'))) && /1 Missing/.test(txt(q('#dr .db'))), 'Info starts with the count of each state: valid, expires soon, missing');
  ok(!!card('Registration').classList.contains('foc') && /Valid/.test(txt(card('Registration').querySelector('.dxh'))) && /Expires soon/.test(txt(card('Annual inspection').querySelector('.dxh'))) && /Missing/.test(txt(card('Insurance').querySelector('.dxh'))), 'each card says Valid / Expires soon / Missing; the one that was clicked is marked');
  { const c = txt(card('Registration')), up = A.ev('dxDT(Date.parse(byId(DB.docs,"a2").up))');
    ok(c.includes(A.ev('fd(byId(DB.docs,"a2").iss)')) && c.includes(A.ev('fd(byId(DB.docs,"a2").exp)')) && /200 days left/.test(c), 'Registration: done on, expires, days left');
    ok(c.includes(up) && /Ann/.test(c) && /reg-2026\.pdf/.test(c) && /receipt\.jpg/.test(c) && /Paid at the DMV/.test(c), 'the upload date and time ("' + up + '"), who uploaded, the files and the notes');
    ok(card('Registration').querySelectorAll('a[href^="/api/files/"]').length === 2, 'each file opens'); }
  ok(/1 year/.test(txt(card('Annual inspection'))) && !/Term/i.test(txt(card('Registration'))), 'Annual inspection shows its term (1 year); a kind with no term shows none');
  ok(!!card('Insurance').querySelector('[data-a=addDocFor][data-t=ins]') && !!card('Registration').querySelector('[data-a=docEdit]') && !!card('Registration').querySelector('[data-a=docNew]'), 'a missing kind has Add; a present one has Edit and New version');
  { const box = q('#dr .dxp'), main = q('#dr .dxs'), rows = qa('#dr .dxo1');
    ok(!!box && !!main && q('#dr .db').classList.contains('dxsp') && main.nextElementSibling === box && !box.contains(main) && !main.contains(box) && !main.querySelector('.dxo1') && qa('#dr .dxs .dxc').length === 4, 'Info: the cards scroll in one area, and under them sits a separate, smaller box (not inside the cards)');
    ok(rows.length === 1 && box.contains(rows[0]) && /Previous \(history\)/.test(txt(q('#dr .dxph'))) && txt(q('#dr .dxph .tg')) === '1' && !!box.querySelector('.dxpl') && /2025 registration/.test(txt(box)) && /reg-2025\.pdf/.test(txt(box)) && txt(box).includes(A.ev('fd(byId(DB.docs,"a1").exp)')), 'Previous (history): the replaced registration, its dates and its file, listed in the box with its own list');
    ok(!!rows[0].querySelector('[data-a=docEdit][data-id=a1][data-back="truck:t1"]') && /Uploaded/.test(txt(rows[0])) && /Ann/.test(txt(rows[0])) && !/Edited/.test(txt(rows[0])), 'every previous version has its own pencil, and says who uploaded it and when; nobody has edited it yet, so no "Edited" line');
    ok(!!q('#dr .dxc.foc [data-a=sfHist][data-c=docs]') && !!rows[0].querySelector('[data-a=sfHist][data-c=docs][data-id=a1]'), 'the owner has the Changes button on the card and on the previous version (who changed what, when)'); }
  ok(!!q('#dr [data-a=docPdf1]'), 'Info has a PDF button');
  A.ev('closeDr()');
  // the row, outside the date, opens Info too
  A.click(r101.querySelector('td b')); await sleepN(250);
  ok(qa('#dr .dxc').length === 4 && !q('#dr [data-a=drSave]') && !qa('#dr .dxc').some(c => c.classList.contains('foc')), 'a click on the row (the unit) opens the same Info');
  A.ev('closeDr()');

  // ---- the pencil: the form, with the files ----
  A.click(cells(rowOf('101'))[3].querySelector('[data-a=docPen]')); await sleepN(350);
  ok(!q('#dr [data-a=drSave]') && qa('#dr .dxc').length === 4 && q('#dr .dxc.foc').dataset.id === 'a3' && q('#dr .dxc.foc').dataset.dxt === 'ann' && !!q('#dr .dxp'), 'the pencil opens Info on that document (the Annual inspection is marked), with Previous under it; no form yet');
  await sleepN(80); ok(A.d.activeElement && A.d.activeElement.dataset.a === 'docEdit' && A.d.activeElement.dataset.id === 'a3', 'and its Edit button is the one in focus');
  A.click('#dr .dxc.foc [data-a=docEdit]'); await sleepN(350);
  ok(!!q('#dr [data-a=drSave]') && q('#f_type').value === 'ann' && q('#f_unit').value === '101' && !!q('#dr [data-a=attPick], #dr .att, #dr [data-i=attFile], #dr input[type=file]'), 'Edit opens the form of that document, with the file upload');
  ok(!!q('#dr [data-a=drDel]'), 'the owner sees Delete');
  ok(qa('#f_type optgroup').length === 2 && qa('#f_type optgroup')[0].label === 'Required for this unit' && qa('#f_type optgroup')[0].querySelectorAll('option').length === 3 && [...qa('#f_type optgroup')[0].querySelectorAll('option')].map(o => o.value).join() === 'reg,ins,ann', 'the kinds chosen in Required documents come first: ' + qa('#f_type optgroup').map(g => g.label + ':' + [...g.querySelectorAll('option')].map(o => o.value)).join(' | '));
  A.ev('closeDr()');

  // ---- term: done-on + term = the expiry ----
  A.ev('docForm()'); await sleepN(300);
  A.set('#f_unit', '202'); A.set('#f_type', 'ann'); await sleepN(80);
  A.set('#f_iss', '2026-03-10'); await sleepN(80);
  ok(q('#f_exp').value === '2027-03-10' && /Term: 1 year/.test(txt(q('#dxh'))), 'Annual inspection: done on 10 March 2026 → expires 10 March 2027 (1 year)');
  A.set('#f_iss', '2028-02-29'); await sleepN(60); ok(q('#f_exp').value === '2029-02-28', 'a leap day plus 1 year is 28 February');
  A.set('#f_type', 'reg'); await sleepN(60); A.set('#f_iss', '2026-05-05'); await sleepN(60);
  ok(q('#f_exp').value === '2029-02-28' && !txt(q('#dxh')), 'a kind with no term leaves the expiry alone');
  A.set('#f_type', 'ann'); A.set('#f_iss', '2026-07-01'); await sleepN(60);
  A.set('#f_exp', '2027-09-09'); await sleepN(60); A.set('#f_iss', '2026-07-02'); await sleepN(60);
  ok(q('#f_exp').value === '2027-09-09' && !!q('#dxh [data-a=dfTerm]') && q('#dxh [data-a=dfTerm]').dataset.v === '2027-07-02', 'an expiry typed by hand is kept; a link offers the one from the term');
  A.click('#dxh [data-a=dfTerm]'); await sleepN(60); ok(q('#f_exp').value === '2027-07-02', 'and the link puts it in');
  A.set('#f_exp', '2026-06-01'); A.click('#dr [data-a=drSave]'); await sleepN(200);
  ok(!!q('#dr [data-a=drSave]') && qa('#c').length && !A.ev('DB.docs.some(d=>d.uid=="t2"&&d.type=="ann")'), 'an expiry before the done-on date is refused');
  A.set('#f_exp', '2027-07-02'); A.click('#dr [data-a=drSave]'); await sleepN(300);
  { const d = A.ev('JSON.stringify(DB.docs.find(d=>d.uid=="t2"&&d.type=="ann"))'), o = d && JSON.parse(d);
    ok(!!o && o.iss === '2026-07-02' && o.exp === '2027-07-02' && /^\d{4}-\d\d-\d\dT/.test(o.up) && o.ub === 'Owner' && !q('#dr [data-a=drSave]'), 'saved with the done-on date, the upload time and who uploaded: ' + d); }
  ok(A.ev('alertList().some(a=>a.unit=="202"&&a.title.indexOf("Annual")>=0)') === false, 'it is far from expiring, so no alert');

  // ---- New version: the old one stays as history ----
  A.ev('go("documents")'); await sleepN(300);
  const alertsFor = (u, w) => A.ev(`alertList().filter(a=>a.unit=="${u}"&&a.o=="doc"&&${w}).length`);
  ok(alertsFor('101', 'a.title.indexOf("Annual")>=0') === 1, 'the annual inspection of 101 (10 days left) is an alert');
  A.ev('docInfo("truck:t1","ann")'); await sleepN(200);
  A.click(card('Annual inspection').querySelector('[data-a=docNew]')); await sleepN(350);
  ok(/New version/.test(txt(q('#dr .dt2 b'))) && q('#f_iss').value === day(0) && q('#f_exp').value === A.ev('termAdd(today(),{n:1,u:"y"})') && q('#f_files') === null && !q('#dr [data-a=drDel]') && !q('#dr [data-a=sfHist]'), 'New version: done today, expires in a year, no old files or notes copied, no Delete (' + q('#f_iss').value + ' → ' + q('#f_exp').value + ')');
  A.set('#f_exp', day(5)); A.click('#dr [data-a=drSave]'); await sleepN(200);
  ok(!!q('#dr [data-a=drSave]') && A.ev('DB.docs.filter(d=>d.uid=="t1"&&d.type=="ann").length') === 1, 'a new version that expires before the current one is refused');
  A.set('#f_exp', A.ev('termAdd(today(),{n:1,u:"y"})')); A.click('#dr [data-a=drSave]'); await sleepN(500);
  ok(A.ev('DB.docs.filter(d=>d.uid=="t1"&&d.type=="ann").length') === 2 && A.ev('!!byId(DB.docs,"a3")') && A.ev('byId(DB.docs,"a3").exp') === day(10), 'saved as a second record: the old one is untouched');
  ok(qa('#dr .dxc').length === 4 && !q('#dr [data-a=drSave]') && qa('#dr .dxo1').length === 2 && /Annual inspection/.test(txt(q('#dr .dxp'))), 'Info comes back with the earlier versions (now 2)');
  ok(alertsFor('101', 'a.title.indexOf("Annual")>=0') === 0, 'the old annual inspection no longer alerts: it was replaced');
  ok(A.ev('(()=>{const u=unitsDocs().find(x=>x.num=="101");return u.docs.filter(d=>d.type=="ann").length==1&&u.docs.find(d=>d.type=="ann").id!="a3"&&u.hist.some(d=>d.id=="a3")&&u.miss.join()=="ins"})()'), 'the unit lists one annual inspection (the new one); the old one is in its history');
  const nid = A.ev('unitsDocs().find(x=>x.num=="101").docs.find(d=>d.type=="ann").id');
  A.ev('closeDr()');
  // history stays until it is deleted; deleting the newest brings the older one back
  A.ev(`docForm(${JSON.stringify(nid)},{})`); await sleepN(300); A.click('#dr [data-a=drDel]'); await sleepN(250);
  A.click('.mdl [data-a=askYes], #md [data-a=askOk], #md [data-a=askYes], #md .bp'); await sleepN(300);
  ok(A.ev('DB.docs.filter(d=>d.uid=="t1"&&d.type=="ann").length') === 1 && alertsFor('101', 'a.title.indexOf("Annual")>=0') === 1, 'delete the newest: the earlier version is current again, and alerts again');

  // ---- "Edit this record" keeps the record; the upload time moves only when the files change ----
  { const up0 = A.ev('byId(DB.docs,"a2").up'), n0 = A.ev('DB.docs.length'); A.ev('docForm("a2",{})'); await sleepN(300);
    ok(!!q('#dr [data-a=dfMode][data-v=edit]') && q('#dr [data-a=dfMode][data-v=edit]').classList.contains('on'), 'a renewable document opens with "Edit this record | New version"');
    A.set('textarea[name=notes]', 'Paid at the DMV, receipt attached'); A.click('#dr [data-a=drSave]'); await sleepN(300);
    ok(A.ev('byId(DB.docs,"a2").notes') === 'Paid at the DMV, receipt attached' && A.ev('byId(DB.docs,"a2").up') === up0 && A.ev('DB.docs.length') === n0, 'edited in place: the notes change, the upload time stays (' + up0 + ')'); }

  // ---- who changed it, and when ----
  { const o = JSON.parse(A.ev('JSON.stringify(byId(DB.docs,"a2"))'));
    ok(/^\d{4}-\d\d-\d\dT/.test(o.ea) && o.eb === 'Owner' && Math.abs(Date.now() - Date.parse(o.ea)) < 60000, 'a change is stamped with the time and the name of whoever saved it (' + o.ea + ' · ' + o.eb + ')');
    A.ev('docInfo("truck:t1","reg","a2")'); await sleepN(150);
    const c = txt(card('Registration')), ed1 = A.ev('dxDT(Date.parse(byId(DB.docs,"a2").ea))');
    ok(/Edited/.test(c) && c.includes(ed1) && /Owner/.test(c) && /Uploaded/.test(c) && /Ann/.test(c), 'Info says who edited it and when ("' + ed1 + '"), next to who uploaded it');
    A.ev('closeDr()');
    // saving without a change leaves no stamp
    A.ev('docForm("b2",{})'); await sleepN(250);
    ok(!q('#dr .dxmeta') || !/Edited/.test(txt(q('#dr .dxmeta'))), 'a document nobody has edited shows no "Edited" line in its form');
    A.click('#dr [data-a=drSave]'); await sleepN(250);
    ok(!q('#dr [data-a=drSave]') && A.ev('byId(DB.docs,"b2").ea') === undefined && A.ev('byId(DB.docs,"b2").eb') === undefined, 'saving without changing anything does not count as an edit');
    // the form says who and when
    A.ev('docForm("a2",{})'); await sleepN(250);
    { const m = txt(q('#dr .dxmeta')); ok(/Uploaded/.test(m) && /Ann/.test(m) && /Edited/.test(m) && /Owner/.test(m), 'the edit form shows who uploaded the document and who edited it last, with the times (' + m + ')'); }
    A.ev('closeDr()');
    // a previous version can be edited, too, from the Previous box, and says who did it
    A.ev('docInfo("truck:t1","reg","a2")'); await sleepN(150);
    A.click('#dr .dxo1 [data-a=docEdit][data-id=a1]'); await sleepN(300);
    ok(q('#f_unit').value === '101' && !q('#dr [data-a=dfMode]') && /earlier version/.test(txt(q('#dr .note'))) && /Ann/.test(txt(q('#dr .dxmeta'))), 'the pencil of a previous version opens its form (no New version switch), with a note that it is an earlier version');
    A.set('textarea[name=notes]', 'Plate renewed late'); A.click('#dr [data-a=drSave]'); await sleepN(350);
    { const a1 = JSON.parse(A.ev('JSON.stringify(byId(DB.docs,"a1"))'));
      ok(a1.notes === 'Plate renewed late' && a1.eb === 'Owner' && /^\d{4}-\d\d-\d\dT/.test(a1.ea) && a1.ub === 'Ann', 'a previous version is changed in place and stamped; the uploader stays (' + a1.eb + ')');
      ok(!!q('#dr .dxp') && !q('#dr [data-a=drSave]') && /Edited/.test(txt(q('#dr .dxo1'))) && /Owner/.test(txt(q('#dr .dxo1'))) && /Plate renewed late/.test(txt(q('#dr .dxo1'))), 'back in Info the box shows the new note and "Edited … Owner"'); }
    ok(A.ev('docCur(DB.docs).some(d=>d.id=="a1")') === false, 'and it is still a previous version, not the current one');
    // the box folds away and stays folded
    A.click('#dr .dxph'); await sleepN(60);
    ok(q('#dr .dxp').classList.contains('shut') && q('#dr .dxph').getAttribute('aria-expanded') === 'false' && A.ev('ld("tf2_dxp","")') === '1', 'the Previous box can be folded away (and stays so)');
    A.ev('closeDr()'); A.ev('docInfo("truck:t1","reg","a2")'); await sleepN(120);
    ok(q('#dr .dxp').classList.contains('shut'), 'the next Info opens it folded');
    A.click('#dr .dxph'); await sleepN(60); ok(!q('#dr .dxp').classList.contains('shut') && A.ev('ld("tf2_dxp","")') === '', 'and one click opens it again');
    A.ev('closeDr()'); }
  await sleepN(1600);
  { const h = await owner.call('GET', '/api/history?c=docs&id=a2'), f = (h.j.items || []).find(x => x.act === 'edit' && x.f.some(y => y[0] === 'notes'));
    ok(h.s === 200 && !!f && f.by === 'Owner' && !f.f.some(y => y[0] === 'ea' || y[0] === 'eb'), 'the server history also names who and when, and does not list the edit stamps as a change (' + (f ? JSON.stringify(f.f.map(y => y[0])) : 'none') + ')'); }

  // ---- Required documents: the terms ----
  A.ev('go("documents")'); await sleepN(250); A.click('[data-a=docReqEd]'); await sleepN(300);
  ok(qa('#md .dq').length === 8 && qa('#md .dxn').length === 4 && qa('#md .dxu').length === 4, 'Required documents: the check boxes, and a term (number + days / months / years) for each kind');
  ok(q('#md .dxn[data-t=ann]').value === '1' && q('#md .dxu[data-t=ann]').value === 'y' && q('#md .dxn[data-t=reg]').value === '', 'Annual inspection starts as 1 year; the others are empty');
  q('#md .dxn[data-t=reg]').value = '6'; q('#md .dxu[data-t=reg]').value = 'm'; q('#md .dxn[data-t=ann]').value = '0'; A.click('[data-a=docReqSave]'); await sleepN(150);
  ok(!!q('#md .dxn[data-t=ann]') && q('#md .dxn[data-t=ann]').classList.contains('bad') && A.ev('JSON.stringify(S.docTerm)') === '{"ann":{"n":1,"u":"y"}}', 'a term of 0 is refused: the window stays open and nothing is saved');
  q('#md .dxn[data-t=ann]').value = '18'; q('#md .dxu[data-t=ann]').value = 'm'; q('#md .dxn[data-t=ins]').value = '90'; q('#md .dxu[data-t=ins]').value = 'd'; A.click('[data-a=docReqSave]'); await sleepN(250);
  ok(A.ev('JSON.stringify(S.docTerm)') === '{"reg":{"n":6,"u":"m"},"ins":{"n":90,"u":"d"},"ann":{"n":18,"u":"m"}}' && A.ev('JSON.stringify(S.docReq)') === '{"truck":["reg","ins","ann"],"trailer":["reg","ins"]}' && !q('#md .mdl'), 'saved with the same shape as before for the required kinds: ' + A.ev('JSON.stringify(S.docTerm)'));
  await A.ev('flushNow()'); r = await owner.call('GET', '/api/state'); ok(sameJ(r.j.S.docTerm, { reg: { n: 6, u: 'm' }, ins: { n: 90, u: 'd' }, ann: { n: 18, u: 'm' } }), 'the terms are saved for the whole team: ' + JSON.stringify(r.j.S.docTerm));
  ok(A.ev('termTx(docTermOf("ann"))') === '18 months' && A.ev('docTermOf("ins").u') === 'd', 'and used at once');
  A.ev('docForm()'); await sleepN(250); A.set('#f_unit', '202'); A.set('#f_type', 'reg'); A.set('#f_iss', '2026-08-31'); await sleepN(80);
  ok(q('#f_exp').value === '2027-02-28' && /6 months/.test(txt(q('#dxh'))), 'Registration with a 6-month term: done 31 Aug → 28 Feb');
  A.ev('closeDr()');
  // back to the default
  A.ev('S.docTerm={ann:{n:1,u:"y"}};refresh()'); await sleepN(100);

  // ---- the board on a phone ----
  A.ev('localStorage.removeItem("tf2_dcv");dcS().view="cards";page()'); await sleepN(250);
  { const k = qa('#c .dcc').find(c => /101/.test(txt(c.querySelector('b')))); ok(!!k && k.dataset.a === 'docInfo' && /days left/.test(txt(k)) && !!k.querySelector('.dcr [data-a=docPen]') && !k.querySelector('[data-a=docEdit]') && !!k.querySelector('.dcr[data-a=openDoc]'), 'Board: the card opens Info, a row opens its document, with days left and a pencil');
    A.click(k); await sleepN(250); ok(qa('#dr .dxc').length === 4, 'Board: tapping the card opens Info'); A.ev('closeDr()'); }
  A.ev('dcS().view="table";page()'); await sleepN(150);

  // ---- the PDF ----
  const pdfOf = js => A.ev(`(()=>{const b=${js};return Array.from(b).map(c=>String.fromCharCode(c)).join("")})()`);
  const pAll = pdfOf('docsPdfAll(unitsDocs(),{})'), p1 = pdfOf('docsPdfOne(unitsDocs().find(u=>u.num=="101"),true)'), p1n = pdfOf('docsPdfOne(unitsDocs().find(u=>u.num=="101"),false)');
  ok(pAll.startsWith('%PDF') && /Documents Report/.test(pAll) && /Expires soon/.test(pAll) && /Missing/.test(pAll) && /By kind of document/.test(pAll) && /Next to expire/.test(pAll) && /Every unit/.test(pAll), 'the Documents PDF has a title, totals, a chart by kind and a table of every unit');
  ok(/\(101\)/.test(pAll) && /\(202\)/.test(pAll) && /\(L-1\)/.test(pAll) && /\(303\)/.test(pAll) && !/\(404\)/.test(pAll), 'every unit is in it (and the deleted one is not)');
  ok(/On file and not expired/.test(pAll) && /required documents/.test(pAll), 'it counts the documents chosen in Required documents');
  ok(p1.startsWith('%PDF') && /Documents - Truck 101/.test(p1) && /Registration/.test(p1) && /Annual inspection/.test(p1) && /Insurance/.test(p1) && /Missing|No document on file/.test(p1) && /Earlier versions/.test(p1) && /2025 registration/.test(p1) && /Paid at the DMV/.test(p1), 'the one-unit PDF: each required kind with its status, dates, files, notes, and the earlier versions');
  ok(!/Earlier versions/.test(p1n), 'earlier versions can be left out');
  ok(/Uploaded/.test(p1) && /Ann/.test(p1) && /Term:/.test(p1), 'it says when and by whom a document was uploaded, and its term');
  { const DL = []; A.ev('window.saveBlob=(n,b,m)=>{window.__dl=window.__dl||[];window.__dl.push([n,Array.from(b).slice(0,8).map(c=>String.fromCharCode(c)).join(""),m])}');
    A.ev('go("documents")'); await sleepN(250); A.click('#c [data-a=dcPdf]'); await sleepN(250);
    ok(qa('#md input[name=dxs]').length === 2 && /All units in the list \(\d+\)/.test(txt(q('#md'))) && !!q('#md #dx_u') && !!q('#md #dx_h'), 'the PDF button asks: all units in the list, or one unit (typed); with or without earlier versions');
    A.click('#md [data-a=dcPdfGo]'); await sleepN(200); let dl = A.ev('JSON.stringify(window.__dl||[])'); dl = JSON.parse(dl);
    ok(dl.length === 1 && /^documents-\d{4}-\d\d-\d\d\.pdf$/.test(dl[0][0]) && dl[0][1].startsWith('%PDF') && dl[0][2] === 'application/pdf' && !q('#md .mdl'), 'all units: documents-<date>.pdf');
    A.click('#c [data-a=dcPdf]'); await sleepN(200); A.set('#md #dx_u', '101'); await sleepN(60);
    ok(q('#md input[name=dxs][value=one]').checked, 'typing a unit selects "One unit"');
    A.click('#md [data-a=dcPdfGo]'); await sleepN(200); dl = JSON.parse(A.ev('JSON.stringify(window.__dl||[])'));
    ok(dl.length === 2 && /^documents-101-\d{4}-\d\d-\d\d\.pdf$/.test(dl[1][0]), 'one unit: documents-101-<date>.pdf');
    A.click('#c [data-a=dcPdf]'); await sleepN(200); A.set('#md #dx_u', 'nope'); A.click('#md [data-a=dcPdfGo]'); await sleepN(150);
    ok(JSON.parse(A.ev('JSON.stringify(window.__dl||[])')).length === 2 && !!q('#md .mdl'), 'a unit that does not exist is refused');
    A.ev('closeMd()');
    A.ev('docInfo("truck:t1")'); await sleepN(200); A.click('#dr [data-a=docPdf1]'); await sleepN(200);
    dl = JSON.parse(A.ev('JSON.stringify(window.__dl||[])')); ok(dl.length === 3 && /^documents-101-/.test(dl[2][0]), 'the PDF button of Info makes the PDF of that unit');
    A.ev('closeDr()'); }

  // ---- the way back from the AI assistant pages ----
  A.ev('go("aibot")'); await sleepN(500);
  ok(!!q('#c .aibk') && /Settings/.test(txt(q('#c .aibk'))) && A.ev('V') === 'aibot', 'AI assistant: a Settings button at the top');
  A.click('#c .aibk'); await sleepN(300); ok(A.ev('V') === 'profile', 'it goes back to Settings');
  A.ev('go("aiexp")'); await sleepN(400); ok(!!q('#c .aibk') && A.ev('(()=>{document.querySelector("#c .aibk").click();return V})()') === 'profile', 'the AI costs page has it too');
  A.ev('go("documents")'); await sleepN(200); ok(!q('#c .aibk'), 'and no other page has it');

  // the way a person really comes in: Settings → "AI assistant" (Settings remembers the section that was open, and it used to remember "AI assistant" too, which sent Settings straight back to the AI page)
  A.ev('go("profile")'); await sleepN(300);
  A.click('[data-a=pfGo][data-v=int]'); await sleepN(150);
  ok(!!q('#c [data-a=pfGo][data-v=ai]'), 'Settings lists "AI assistant"');
  A.click('#c [data-a=pfGo][data-v=ai]'); await sleepN(500);
  ok(A.ev('V') === 'aibot' && !!q('#c .aibk'), 'Settings → "AI assistant" opens the AI page');
  A.click('#c .aibk'); await sleepN(600);
  ok(A.ev('V') === 'profile' && A.ev('PG.pft') === 'int', '"← Settings" stays on Settings, on the section that was open before (Integrations)');
  A.click('#c [data-a=pfGo][data-v=ai]'); await sleepN(500); A.click('#c .sectabs [data-v=aiexp]'); await sleepN(500);
  ok(A.ev('V') === 'aiexp', 'AI costs is a tab of the AI page');
  A.click('#c .aibk'); await sleepN(600);
  ok(A.ev('V') === 'profile' && A.ev('PG.pft') === 'int', 'the same "← Settings" from the AI costs tab');
  A.ev('go("aibot")'); await sleepN(500); A.click('#sd [data-a=nav][data-v=profile]'); await sleepN(600);
  ok(A.ev('V') === 'profile' && A.ev('PG.pft') !== 'ai', 'the Settings item of the side menu leaves the AI page too');
  A.ev('go("aibot")'); await sleepN(500); A.click('#userp [data-a=nav][data-v=profile]'); await sleepN(600);
  ok(A.ev('V') === 'profile' && A.ev('PG.pft') !== 'ai', 'and so does Profile in the user menu');
  // a memory made by the earlier version of the site (the browser tab keeps it for hours) must not bounce Settings back either
  for (const m of ['{t:Date.now(),pft:"ai"}', '{t:Date.now(),lite:1,pft:"ai"}']) {
    A.ev('go("aibot")'); await sleepN(400); A.ev('MEM.profile=' + m); A.click('#c .aibk'); await sleepN(600);
    ok(A.ev('V') === 'profile' && A.ev('PG.pft') !== 'ai', 'an old memory that says "Settings was on AI assistant" does not send Settings back to the AI page' + (m.includes('lite') ? ' (from the tab storage)' : ''));
  }
  A.ev('go("aibot")'); await sleepN(400); A.ev('go("trucks")'); await sleepN(300);
  ok(A.ev('(MEM.profile||{}).pft') !== 'ai', 'the memory of Settings never keeps "AI assistant" as the open section');
  A.ev('go("documents")'); await sleepN(200);

  /* ---- a member: can use everything except Delete ---- */
  const M = await openPage('mb1@example.com', 'Purple-Anchor-42');
  ok(M.ev('S.in') === true, 'the member is signed in');
  M.ev('go("documents")'); await sleepN(500);
  ok(M.ev('canDelDoc()') === false && M.d.querySelectorAll('#c tr.rw').length >= 3 && M.d.querySelectorAll('#c [data-a=docPen]').length >= 1, 'a member sees the documents and the pencil');
  M.ev('docForm("a2",{})'); await sleepN(300);
  ok(!!M.d.querySelector('#dr [data-a=drSave]') && !M.d.querySelector('#dr [data-a=drDel]'), 'a member edits a document but has no Delete button');
  M.ev('closeDr()'); M.ev('docInfo("truck:t1")'); await sleepN(250);
  ok(M.d.querySelectorAll('#dr .dxc').length === 4 && !!M.d.querySelector('#dr [data-a=docEdit]') && !!M.d.querySelector('#dr [data-a=docNew]'), 'and can make a new version in Info');
  M.ev('closeDr()');
  M.ev('go("documents")'); await sleepN(200); M.ev('A.docReqEd()'); await sleepN(100);
  ok(!M.d.querySelector('#c [data-a=docReqEd]') && M.d.querySelectorAll('#md .dxn').length === 0, 'a member has no Required button and cannot open Required documents (terms)');

  /* ---- a Management person (read only): Info and PDF, nothing else ---- */
  const V = await openPage('vw1@example.com', 'Purple-Anchor-42');
  V.ev('go("documents")'); await sleepN(500);
  ok(V.d.querySelectorAll('#c tr.rw').length >= 3 && V.d.querySelectorAll('#c [data-a=docPen]').length === 0 && V.d.querySelectorAll('#c [data-a=docEdit]').length === 0 && V.d.querySelectorAll('#c [data-a=addDocFor]').length === 0 && !V.d.querySelector('#c [data-a=docReqEd]'), 'a Management person sees the table without pencils or plus buttons');
  V.click(V.d.querySelector('#c tr.rw td b')); await sleepN(300);
  ok(V.d.querySelectorAll('#dr .dxc').length >= 2 && !V.d.querySelector('#dr [data-a=docEdit]') && !V.d.querySelector('#dr [data-a=sfHist]') && !V.d.querySelector('#dr [data-a=docNew]') && !V.d.querySelector('#dr [data-a=addDocFor]') && !!V.d.querySelector('#dr [data-a=docPdf1]'), 'a Management person can open Info and make the PDF, but not edit');
  V.ev('closeDr()');

  ok(errs.length === 0, 'no script errors in any page' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  await H.finish();
})().catch(async e => { console.error(e); if (H) { H.ok(false, 'the test stopped on an error: ' + (e && e.message)); await H.finish(); } else process.exit(1); });
