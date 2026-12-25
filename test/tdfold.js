'use strict';
// Today: every card folds.
//  · each card has one arrow in the top right corner of its title row (the Issues card keeps its own arrow, the three health numbers get one in their corner);
//    a folded card keeps its title and count and hides its rows; this browser remembers the choice (tf_tdf; the Issues card keeps its old key tf_tdis)
//  · "Fold all / Unfold all" next to "Add issue": one click folds every card (the three numbers become one line), one click opens them again;
//    it says "Unfold all" by itself when everything is folded, and is not there when there is nothing to fold
//  · a person who may only read can fold and unfold (that changes nothing but the screen); three languages
const { JSDOM, VirtualConsole } = require('jsdom');
let H;
(async () => {
  H = await require('./_h').boot(54377, { OPS_OFF: '1' }); const { ok, sleep } = H;
  const base = 'http://localhost:' + H.port, errs = [];
  const boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner signs in');
  const DAY = 24 * 36e5, today = new Date().toISOString().slice(0, 10), old = new Date(Date.now() - 6 * DAY).toISOString();
  const TKR = (id, num, st, x) => ({ c: 'trucks', id, d: { id, num, company: 'c1', status: st, ...(x || {}) } });
  r = await boss.call('POST', '/api/sync', { kv: { prio: [{ id: 'p1', n: 'High', c: '#ef4444' }, { id: 'p2', n: 'Medium', c: '#f59e0b' }], stat: [{ id: 's1', n: 'Active', w: true }, { id: 's2', n: 'Out of service', w: false }], comps: [{ id: 'c1', n: 'Alpha Freight', c: '#3b82f6' }] },
    upserts: [TKR('t1', '4381', 's1'), TKR('t2', '4382', 's2'), TKR('t3', '4383', 's1', { tsid: '503', seenAt: old }), TKR('t4', '4384', 's1', { tsid: '504', seenAt: old }),
      { c: 'issues', id: 'i1', d: { id: 'i1', title: '4381', desc: 'brake light is out', pr: 'p1', status: 'open', created: Date.now() - DAY } },
      { c: 'issues', id: 'i2', d: { id: 'i2', title: '4382', desc: 'coolant leak', pr: 'p2', status: 'open', created: Date.now() - 2 * DAY } },
      { c: 'inv', id: 'v1', d: { id: 'v1', truck: 't1', trailer: '', amt: 250, date: today, reason: 'repair', method: 'card', who: 'company', num: 'A-1' } }] });
  ok(r.s === 200, 'data saved: a truck that cannot run, two trucks Samsara has not heard from for six days, two open issues, a payment this week');
  const txt = el => (el ? el.textContent : '').replace(/\s+/g, ' ').trim();
  const openPage = async (email, pw) => {
    const jar = {}; const vc = new VirtualConsole(); vc.on('jsdomError', e => errs.push('JSDOM ' + e.message.slice(0, 200)));
    const html = await (await fetch(base + '/')).text();
    const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v;
      const rr = await fetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc = rr.headers.get('set-cookie'); if (sc) { const m = /(tf_sid=[^;]*)/.exec(sc); jar.v = m && m[1].endsWith('=') ? '' : m && m[1]; } return rr; };
    const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + '/', pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; } });
    const w = dom.window; w.print = () => {}; w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = function () {}; await sleep(700);
    const P = { w, d: w.document, ev: c => w.eval(c), click: s => { const e = typeof s === 'string' ? w.document.querySelector(s) : s; if (!e) throw new Error('no el ' + s); e.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); } };
    P.set = (sel, v) => { const e = w.document.querySelector(sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };
    P.set('#lem', email); P.set('#lpw', pw); P.click('[data-a=login]'); await sleep(1300); P.ev('window.pullRemote=async()=>{}'); return P;
  };
  {
    const P = await openPage('boss@example.com', 'Correct-Horse-9!'), D0 = P.d, q = s => D0.querySelector(s), qa = s => [...D0.querySelectorAll(s)];
    P.ev('localStorage.removeItem("tf_tdf");localStorage.removeItem("tf_tdis");go("today");page()'); await sleep(500);
    const keys = () => qa('#c [data-a=tdFold]').map(b => b.dataset.k), cardOf = k => { const b = q('#c [data-a=tdFold][data-k="' + k + '"]'); return b && b.closest('.tdc'); }, rowsIn = c => c ? c.querySelectorAll('.tdr, .nc, .tdchips, .tdpay').length : -1;
    const folded = () => P.ev('JSON.stringify(ld("tf_tdf",{}))');
    P.ev('go("today");page()'); await sleep(300);
    // what is on the screen
    const cards = qa('#c .tdc').map(c => (c.querySelector('[data-a=tdFold]') || c.querySelector('[data-a=tdIssTog]') || {}).dataset); const KS = keys();
    ok(['bell', 'zap', 'receipt'].every(k => KS.includes(k)), 'the cards that have something each have an arrow: ' + KS.join());
    ok(qa('#c .tdc').every(c => c.querySelectorAll('[data-a=tdFold], [data-a=tdIssTog]').length === 1), 'every card has exactly one fold arrow (the Issues card keeps its own)');
    ok(qa('#c [data-a=tdFold]').every(b => b.getAttribute('aria-expanded') === 'true' && b.getAttribute('aria-label')), 'all start open, and the arrow says what it does for a screen reader');
    ok(/\.tdc \.ch>\.bi\{position:absolute;right:10px/.test(P.ev('[...document.head.querySelectorAll("style")].map(x=>x.textContent).join(" ")')), 'the arrow sits in the corner of the header, so on a narrow phone it never drops onto a line of its own');
    ok(!!q('#c .tdis') && q('#c .tdis [data-a=tdIssTog]').getAttribute('aria-expanded') === 'true' && qa('#c .tdis .tdr').length === 2, 'the Issues card is open with its two issues');
    ok(!!q('#tdh') && !!q('#tdh .tdhx[data-k=kpi]') && qa('#tdh .tdhk').length >= 1, 'the health numbers have an arrow in their corner');
    ok(rowsIn(cardOf('zap')) > 0 && rowsIn(cardOf('bell')) > 0 && rowsIn(cardOf('receipt')) > 0, 'cards show their rows');
    const title = c => txt(c.querySelector('.ch h2')), cnt = c => txt(c.querySelector('.ch .tg'));
    const zapT = title(cardOf('zap')), zapN = cnt(cardOf('zap'));
    // one card
    P.click('#c [data-a=tdFold][data-k="zap"]'); await sleep(250);
    { const c = cardOf('zap'); ok(rowsIn(c) === 0 && title(c) === zapT && cnt(c) === zapN, 'folding Samsara-silent trucks hides its rows and keeps its title and count: ' + zapT + ' ' + zapN);
      ok(c.querySelector('[data-a=tdFold]').getAttribute('aria-expanded') === 'false', 'the arrow says folded');
      ok(rowsIn(cardOf('bell')) > 0 && rowsIn(cardOf('receipt')) > 0 && qa('#c .tdis .tdr').length === 2, 'the other cards stay open');
      ok(await folded() === '{"zap":1}', 'the choice is kept in this browser: ' + await folded()); }
    P.ev('go("trucks")'); await sleep(250); P.ev('go("today")'); await sleep(350);
    ok(rowsIn(cardOf('zap')) === 0, 'after leaving the page and coming back it is still folded');
    ok(/Fold all/.test(txt(q('[data-a=tdFoldAll]'))), 'one card folded: the button still says “Fold all”');
    P.click('#c [data-a=tdFold][data-k="zap"]'); await sleep(250); ok(rowsIn(cardOf('zap')) > 0 && await folded() === '{}', 'the arrow opens it again, and the memory is empty');
    // the Issues card: its old memory and its old arrow
    P.click('#c .tdis [data-a=tdIssTog]'); await sleep(250); ok(qa('#c .tdis .tdr').length === 0 && P.ev('ld("tf_tdis",true)') === false && !!q('#c .tdis .ch h2') && /Issues/.test(txt(q('#c .tdis .ch h2'))), 'the Issues card folds with its own arrow (and its old memory key tf_tdis)');
    P.click('#c .tdis [data-a=tdIssTog]'); await sleep(250); ok(qa('#c .tdis .tdr').length === 2, 'and opens again');
    // one by one until everything is folded: the button turns by itself
    for (const k of ['bell', 'zap', 'receipt']) { P.click('#c [data-a=tdFold][data-k="' + k + '"]'); await sleep(150); }
    ok(/Fold all/.test(txt(q('[data-a=tdFoldAll]'))), 'the Issues card and the health numbers are still open: the button says “Fold all”');
    P.click('#c .tdis [data-a=tdIssTog]'); await sleep(150);
    ok(/Fold all/.test(txt(q('[data-a=tdFoldAll]'))) && !!q('#tdh .tdhk'), 'every card is folded but the three numbers are still open: the button still says “Fold all”');
    P.click('#tdh .tdhx'); await sleep(250);
    { const b = q('[data-a=tdFoldAll]'); ok(/Unfold all/.test(txt(b)) && b.dataset.v === '0', 'everything is folded (the numbers became one line): the button turns into “Unfold all” by itself'); }
    { const f = q('#tdh.tdhf .tdhs'); ok(!!f && /%/.test(txt(f)) && f.dataset.k === 'kpi' && f.getAttribute('aria-expanded') === 'false' && !q('#tdh .tdhk'), 'the three numbers are one line with the percentages: ' + txt(f)); }
    P.click('#tdh .tdhs'); await sleep(250); ok(!!q('#tdh .tdhk') && /Fold all/.test(txt(q('[data-a=tdFoldAll]'))), 'a click on that line opens the numbers again');
    // all at once
    P.click('[data-a=tdFoldAll]'); await sleep(300);
    ok(qa('#c .tdc').every(c => rowsIn(c) === 0) && !q('#tdh .tdhk') && /Unfold all/.test(txt(q('[data-a=tdFoldAll]'))), 'Fold all: every card is folded, the numbers are one line, the button says “Unfold all”');
    ok(qa('#c .tdc .ch h2').length >= 4 && qa('#c .tdc .ch h2').every(h => txt(h).length > 0), 'every card still shows its title');
    P.ev('go("trucks")'); await sleep(250); P.ev('go("today")'); await sleep(350); ok(qa('#c .tdc').every(c => rowsIn(c) === 0), 'it is still folded after a visit to another page');
    P.click('[data-a=tdFoldAll]'); await sleep(300);
    ok(qa('#c .tdc').every(c => rowsIn(c) > 0 || c.classList.contains('tdis') && qa('#c .tdis .tdr').length > 0) && !!q('#tdh .tdhk') && /Fold all/.test(txt(q('[data-a=tdFoldAll]'))) && qa('#c .tdis .tdr').length === 2, 'Unfold all: everything is open again, the Issues card too');
    ok(await folded() === '{}' && P.ev('ld("tf_tdis",true)') === true, 'and the memory is empty');
    // the arrow of the Issues card as a plain key (a bookmark or an old tab may call it that way)
    P.ev('A.tdFold({dataset:{k:"flag"}})'); await sleep(200); ok(qa('#c .tdis .tdr').length === 0, 'the key “flag” goes to the Issues card’s own memory'); P.ev('A.tdFold({dataset:{k:"flag"}})'); await sleep(200);
    // a damaged memory (anything but a list of folded cards) is ignored and does not break the page
    for (const bad of ['null', '[1,2]', '"x"', '5', '{']) { P.ev(`localStorage.setItem("tf_tdf",${JSON.stringify(bad)});go("today");page()`); await sleep(250);
      ok(qa('#c .tdc').length >= 4 && qa('#c .tdc').every(c => rowsIn(c) > 0 || c.classList.contains('tdis')) && !!q('#tdh .tdhk'), 'a damaged memory (' + bad + ') is ignored: all the cards are open'); }
    P.ev('localStorage.removeItem("tf_tdf");page()'); await sleep(200);
    // three languages
    for (const lg of ['uz', 'ru']) { P.ev(`S.lang="${lg}";page()`); await sleep(250); const b = txt(q('[data-a=tdFoldAll]')); ok(!/td_/.test(b) && b.length > 4 && !/Fold all/.test(b), 'language ' + lg + ': the button reads in words: ' + b); }
    P.ev('S.lang="en";page()'); await sleep(200);
    ok(P.ev('["tdFold","tdFoldAll","fuFoldAll"].every(n=>RO_A.test(n))') === true && P.ev('RO_VA.test("fuRefresh")') === true && P.ev('!RO_A.test("fuSend")&&!RO_A.test("fuSendAll")') === true, 'a read-only person may fold (and refresh the fuel list); sending is not on their list');
    ok(errs.length === 0, 'no page error: ' + errs.join(' | '));
  }
  // nothing to fold: no button
  {
    const P = await openPage('boss@example.com', 'Correct-Horse-9!'), D0 = P.d;
    P.ev('DB.trucks.length=0;DB.issues.length=0;DB.inv.length=0;DB.docs.length=0;DB.trailers.length=0;go("today");page()'); await sleep(500);
    ok(/All clear|nothing/i.test(txt(D0.querySelector('#c'))) || !D0.querySelector('#c .tdc'), 'nothing to do: no cards');
    ok(!D0.querySelector('[data-a=tdFoldAll]'), 'and no “Fold all” button (there is nothing to fold)');
  }
  // a person who may only read Today folds and unfolds like anybody
  {
    r = await boss.call('POST', '/api/users', { name: 'Mia Reader', username: 'mia', email: 'mia@example.com', role: 'member', password: 'Purple-Anchor-42' }); const miaId = r.j && r.j.id;
    r = await boss.call('POST', '/api/access', { user: miaId, deny: [], read: ['today', 'trucks'] }); ok(r.s === 200, 'Today is set to “only read” for Mia');
    const P = await openPage('mia@example.com', 'Purple-Anchor-42'), D0 = P.d; P.ev('localStorage.removeItem("tf_tdf");go("today");page()'); await sleep(600);
    ok(P.ev('pageMode("today")') === 'read', 'her Today is read-only');
    const rows = () => [...D0.querySelectorAll('#c .tdc[class*="tdc"] .tdr')].length;
    const b = D0.querySelector('#c [data-a=tdFold][data-k="zap"]'); ok(!!b, 'she sees the arrows');
    const n0 = rows(); P.click(b); await sleep(300); ok(rows() < n0 && P.ev('JSON.stringify(ld("tf_tdf",{}))') === '{"zap":1}', 'and folding works for her (no “no permission”)');
    P.click('[data-a=tdFoldAll]'); await sleep(300); ok(rows() === 0, 'Fold all works for her too');
    ok(errs.length === 0, 'no page error for her: ' + errs.join(' | '));
  }
  H.finish();
})().catch(e => { console.error(e && e.stack || e); if (H) { H.ok(false, 'the test stopped with an error: ' + (e && e.message)); H.finish(); } else process.exit(1); });
