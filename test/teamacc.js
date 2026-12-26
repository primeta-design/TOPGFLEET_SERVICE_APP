'use strict';
// Three things the owner asked for:
//  1) The bot speaks the language the owner picked in Settings. There is no "Message language" box and there are no quiet hours.
//  2) Team: everybody sees the whole team, except the owner (he stays anonymous: other people get him only as "CIO", no name, e-mail or photo). The Management people do not see each other.
//  3) Section access: no ready-made roles. The owner opens a person and chooses, page by page, no access / only read / can change
//     (also for Management people, who can only be given "no access" or "only read").
// Telegram and Samsara are not called.
const { JSDOM, VirtualConsole } = require('jsdom');
let H;
(async () => {
  H = await require('./_h').boot(54374, {}); const { ok } = H;
  const base = 'http://localhost:' + H.port, errs = [];
  const sleepN = ms => new Promise(z => setTimeout(z, ms));
  const owner = H.client(); await owner.login();
  const PW = 'Purple-Anchor-42';
  const mk = async (name, email, role) => { const x = await owner.call('POST', '/api/users', { name, username: name.toLowerCase(), email, role, password: PW }); ok(x.s === 200, name + ' (' + role + ') is added'); return x; };
  await mk('Anna', 'anna@example.com', 'admin'); await mk('Bob', 'bob@example.com', 'member'); await mk('Mia', 'mia@example.com', 'viewer'); await mk('Mike', 'mike@example.com', 'viewer');
  let r = await owner.call('POST', '/api/sync', { kv: { comps: [{ id: 'cz', n: 'Zed Haul', c: '#22c55e', mgr: '-1001001' }] } }); ok(r.s === 200, 'one company exists');
  r = await owner.call('GET', '/api/state'); ok(r.s === 200, 'the owner reads the state');
  const ids = Object.fromEntries(r.j.team.map(x => [x.n, x.id])), ownerName = (r.j.team.find(x => x.owner) || {}).n;
  ok(r.j.team.length === 5 && ['Anna', 'Bob', 'Mia', 'Mike'].every(n => ids[n]) && !!ownerName, 'the owner sees all five (' + r.j.team.map(x => x.n).join(', ') + ')');

  /* ---------------- 1) the team that each person is sent ---------------- */
  const as = async (email, f) => { const c = H.client(); const lr = await c.login(email, PW); ok(lr.s === 200, email + ' signs in'); return f(c); };
  const names = x => x.j.team.map(m => m.n).sort().join();
  await as('anna@example.com', async c => { const x = await c.call('GET', '/api/state'); ok(x.s === 200 && x.j.team.length === 5 && x.j.team.some(m => m.owner), 'an admin gets the whole team; the owner is only a nameless "CIO" line (' + names(x) + ')');
    { const o = x.j.team.find(m => m.owner); ok(!!o && o.n === 'CIO' && o.cio === true && !o.m && !o.u && !o.tg && !o.av, 'his line has no name, e-mail, sign-in name, Telegram name or photo'); } });
  await as('bob@example.com', async c => { const x = await c.call('GET', '/api/state'); ok(x.s === 200 && x.j.team.length === 5 && x.j.team.some(m => m.owner) && x.j.team.some(m => m.n === 'Mia') && x.j.team.some(m => m.n === 'Mike'), 'a member gets the whole team: the owner and the Management people too (' + names(x) + ')');
    ok(x.j.team.every(m => m.id === ids.Bob ? m.m === 'bob@example.com' : !m.m), 'but only his own e-mail address'); });
  await as('mia@example.com', async c => { const x = await c.call('GET', '/api/state'); ok(x.s === 200 && x.j.team.length === 4 && x.j.team.some(m => m.owner) && ['Anna', 'Bob', 'Mia'].every(n => x.j.team.some(m => m.n === n)) && !x.j.team.some(m => m.n === 'Mike'), 'Mia (Management) gets everybody except the other Management person (' + names(x) + ')'); });
  await as('mike@example.com', async c => { const x = await c.call('GET', '/api/state'); ok(x.s === 200 && x.j.team.length === 4 && !x.j.team.some(m => m.n === 'Mia') && x.j.team.some(m => m.n === 'Mike'), 'and Mike does not get Mia (' + names(x) + ')'); });

  /* ---------------- the real page ---------------- */
  const openPage = async (email, pw) => {
    const jar = {}; const vc = new VirtualConsole(); vc.on('jsdomError', e => errs.push('JSDOM ' + e.message.slice(0, 200)));
    const html = await (await fetch(base + '/')).text();
    const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v;
      const rr = await fetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc = rr.headers.get('set-cookie'); if (sc) { const m = /(tf_sid=[^;]*)/.exec(sc); jar.v = m && m[1].endsWith('=') ? '' : m && m[1]; } return rr; };
    const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + '/', pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; } });
    const w = dom.window; w.print = () => {}; w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = function () {}; await sleepN(700);
    const P = { w, d: w.document, ev: c => w.eval(c), click: s => { const e = typeof s === 'string' ? w.document.querySelector(s) : s; if (!e) throw new Error('no el ' + s); e.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); } };
    P.set = (sel, v) => { const e = w.document.querySelector(sel); if (!e) throw new Error('no el ' + sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };
    P.set('#lem', email); P.set('#lpw', pw); P.click('[data-a=login]'); await sleepN(1300);
    P.ev('window.pullRemote=async()=>{}'); return P;
  };
  const txt = el => (el ? el.textContent : '').replace(/\s+/g, ' ').trim();
  const tab = async (P, k) => { P.ev('go("profile");PG.pft=' + JSON.stringify(k) + ';page()'); await sleepN(700); };
  const teamRows = P => [...P.d.querySelectorAll('#pf_team .tmr')].map(e => ({ n: txt(e.querySelector('.tmi b')), role: txt(e.querySelector('.tmro')), you: /\(?you\)?/.test(txt(e.querySelector('.tmi'))), btns: e.querySelectorAll('button,input,select').length, el: e }));
  const st = async () => (await owner.call('GET', '/api/state')).j;

  /* ---------------- 2) Telegram: no language box, no quiet hours ---------------- */
  const O = await openPage('boss@example.com', 'Correct-Horse-9!');
  ok(O.ev('S.in') === true && O.ev('USER.owner') === true, 'the owner is signed in');
  await tab(O, 'int');
  { const sec = O.d.querySelector('#pf_int');
    ok(!!sec && !sec.querySelector('[data-c=sfTgLang]') && !sec.querySelector('[data-c=sfTgQ]') && !sec.querySelector('input[type=time][data-k]'), 'Settings → Integrations: no "Message language" box and no quiet-hours boxes');
    ok(!/Quiet hours|Jim soatlar|Тихие часы|During these hours messages arrive without a sound/i.test(txt(sec)), 'and no word about quiet hours');
    const sel = sec.querySelectorAll('select[data-c=coLang]');
    ok(sel.length >= 1 && [...sel].every(x => /Owner’s language/.test(txt(x.options[0])) && [...x.options].map(o => o.value).join() === ',en,uz,ru'), 'a company may still have a language of its own; without one it is "' + txt(sel[0] && sel[0].options[0]) + '" (' + sel.length + ' companies)'); }
  ok(O.ev('typeof sfTgExtra') === 'undefined' && O.ev('typeof C.sfTgLang') === 'undefined' && O.ev('typeof C.sfTgQ') === 'undefined', 'the old handlers are gone');
  ok(O.ev('["sf_tgl_h","sf_q_t","sf_q_h","sf_q_on","sf_q_from","sf_q_to"].every(k=>!(k in D))') === true && O.ev('"sf_tgl_t" in D&&"sf_tgl_def" in D&&"sf_tgl_co" in D') === true, 'the strings of the removed boxes are gone, the Companies column keeps its own');

  // the language of the bot = the language the owner picked
  const tgLang = async () => ((await st()).S.tg || {}).lang;
  O.ev('S.lang="en"'); r = await owner.call('POST', '/api/sync', { kv: { tg: { tz: 'America/Chicago', lang: 'ru' } } }); ok(r.s === 200 && (await tgLang()) === 'ru', 'start: the stored bot language is Russian');
  O.ev('A.lang({dataset:{v:"uz"}})'); await sleepN(900);
  ok(O.ev('S.lang') === 'uz' && (await tgLang()) === 'uz', 'the owner picks Uzbek in Settings → the bot speaks Uzbek (' + (await tgLang()) + ')');
  O.ev('A.lang({dataset:{v:"ru"}})'); await sleepN(900); ok((await tgLang()) === 'ru', 'Russian → Russian');
  O.ev('A.lang({dataset:{v:"en"}})'); await sleepN(900); ok((await tgLang()) === 'en', 'English → English');
  { const tz = ((await st()).S.tg || {}).tz; ok(tz === 'America/Chicago', 'the other Telegram settings are left alone (time zone ' + tz + ')'); }
  // somebody else changing their own language does not change the bot
  const An = await openPage('anna@example.com', PW);
  An.ev('A.lang({dataset:{v:"uz"}})'); await sleepN(900); ok((await tgLang()) === 'en' && An.ev('S.lang') === 'uz', 'an admin picks Uzbek for herself → the bot stays as the owner chose');
  An.ev('A.lang({dataset:{v:"en"}})'); await sleepN(500);
  // a stored language that differs from the owner's is corrected when the owner opens the site
  r = await owner.call('PATCH', '/api/me', { prefs: { lang: 'uz' } }); ok(r.s === 200, 'the owner’s saved language is Uzbek');
  r = await owner.call('POST', '/api/sync', { kv: { tg: { tz: 'America/Chicago', lang: 'en' } } }); ok(r.s === 200 && (await tgLang()) === 'en', 'while the bot still has English');
  const O2 = await openPage('boss@example.com', 'Correct-Horse-9!'); await sleepN(2200);
  ok(O2.ev('S.lang') === 'uz' && (await tgLang()) === 'uz', 'the page loads in Uzbek → the bot is set to Uzbek at once (' + (await tgLang()) + ')');

  /* ---------------- 3) Team ---------------- */
  await tab(O, 'team');
  { const R = teamRows(O); ok(R.length === 5 && R.some(x => x.role === 'Owner') && R.every(x => x.btns > 0), 'the owner’s Team: five people, each with their controls (' + R.map(x => x.n + '[' + x.role + ']').join(' ') + ')'); }
  ok(O.ev('(()=>{const a=USER.avatar;USER.avatar="/own.png";const r=avOf("CIO");USER.avatar=a;return r})()') === '/own.png', 'in his own screen the notes written as CIO show his photo');
  const B = await openPage('bob@example.com', PW); await tab(B, 'team');
  { const R = teamRows(B); ok(R.length === 4, 'a member sees four people in Team: the owner stays out (' + R.map(x => x.n).join(', ') + ')');
    ok(!R.some(x => x.role === 'Owner' || x.n === 'CIO') && R.some(x => x.n === 'Mia' && x.role === 'Management') && R.some(x => x.n === 'Mike' && x.role === 'Management') && R.some(x => x.n === 'Anna' && x.role === 'Admin') && R.some(x => x.n === 'Bob' && x.you), 'both Management people, the admin and himself, no owner line');
    ok(R.every(x => x.btns === 0 && !x.el.querySelector('.tmb,[data-a=usrEdit],[data-a=tmRole]')), 'plain lines: no controls, no e-mail, no sign-in details');
    ok(!/@example\.com|\bIP\b|[Dd]evice|Last sign-in|\bOnline\b/.test(txt(B.d.querySelector('#pf_team'))), 'nothing private on the page'); }
  const M = await openPage('mia@example.com', PW); await tab(M, 'team');
  { const R = teamRows(M); ok(R.length === 3 && !R.some(x => x.n === 'Mike') && !R.some(x => x.role === 'Owner' || x.n === 'CIO') && R.some(x => x.n === 'Mia' && x.you) && R.some(x => x.n === 'Anna') && R.some(x => x.n === 'Bob'), 'Mia (Management) sees Anna, Bob and herself, not Mike and not the owner (' + R.map(x => x.n).join(', ') + ')'); }
  { const nm = M.ev('(()=>{const x=S.team.slice();S.team.push({id:"zz9",n:"Zed",u:"zed",m:"",r:"viewer",c:"#888"});S.team.push({id:"zz8",n:"CIO",u:"",m:"",r:"owner",owner:true,cio:true,c:null});const v=tmVisible().map(m=>m.n).join();S.team=x;return v})()'); ok(!/Zed/.test(nm) && /Mia/.test(nm) && !/Owner|CIO/.test(nm), 'the page keeps the other Management people and the owner’s nameless line out of the list by itself too, even if the data had them (' + nm + ')'); }
  await tab(An, 'team');
  { const R = teamRows(An); ok(R.length === 4 && !R.some(x => x.role === 'Owner' || x.n === 'CIO'), 'an admin sees four: no owner line (' + R.map(x => x.n + '[' + x.role + ']:' + x.btns).join(' ') + ')');
    const by = n => R.find(x => x.n === n);
    ok(by('Bob').btns > 0 && by('Mia').btns === 0 && by('Mike').btns === 0 && by('Anna').el.querySelector('[data-a=acEdit]'), 'she keeps her controls over the member and herself; the Management people are plain lines');
    ok(R.map(x => x.n).join() === (await st()).team.filter(x => !x.owner).map(x => x.n).join(), 'in the order of the team'); }

  /* ---------------- 4) Section access ---------------- */
  await tab(O, 'pacc');
  { const sec = O.d.querySelector('#pf_pacc'), t0 = txt(sec);
    ok(!sec.querySelector('[data-c=roleSet]') && !/Pick a ready role|Dispatcher|Accounting|Full access/.test(t0) && O.ev('typeof ROLES_P') === 'undefined' && O.ev('typeof rolesBlock') === 'undefined' && O.ev('typeof C.roleSet') === 'undefined', 'no ready-made roles any more (no list, no words, no code)');
    ok(O.ev('["rl_t","rl_s","rl_custom","rl_disp","rl_acct","rl_mnt","rl_safe","rl_full","rl_done"].every(k=>!(k in D))') === true, 'and no strings for them');
    ok(/You decide, person by person/.test(t0), 'the page says that the owner decides (' + t0.slice(0, 120) + ')');
    const rows = [...sec.querySelectorAll('.paccp')];
    ok(rows.length === 4 && rows.map(e => txt(e.querySelector('b'))).join() === 'Anna,Bob,Mia,Mike', 'a list of the four people (' + rows.map(e => txt(e.querySelector('b'))).join() + ')');
    ok(txt(rows[1].querySelector('.paccs')) === 'Sees 15 of 15 pages · can change 15' && txt(rows[2].querySelector('.paccs')) === 'Sees 15 of 15 pages (read only)', 'what each one gets now: Bob "' + txt(rows[1].querySelector('.paccs')) + '", Mia "' + txt(rows[2].querySelector('.paccs')) + '"');
    ok(sec.querySelectorAll('[data-a=paccEd]').length >= 13, 'the page-by-page list with its pencils is still there (' + sec.querySelectorAll('[data-a=paccEd]').length + ')'); }

  // one person
  const MD = () => O.d.querySelector('#md .mdl');
  O.click('#pf_pacc .paccp'); await sleepN(60);
  ok(!!MD(), 'pressing a person (any part of the line) opens his page list');
  O.ev('closeMd()'); await sleepN(40);
  O.click('#pf_pacc [data-a=paccPer][data-id="' + ids.Bob + '"] button'); await sleepN(80);
  { const m = MD(); ok(!!m && txt(m.querySelector('.dt2 b')) === 'Bob' && /Member · Section access/.test(txt(m.querySelector('.dt2 small'))), 'Bob’s window: his name, Member · Section access');
    const sels = [...m.querySelectorAll('select[data-c=paccPLv]')];
    ok(sels.length === 15 && sels.every(s => [...s.options].map(o => o.value).join() === 'none,read,edit' && s.value === 'edit'), 'fifteen pages, each: No access / Only read / Can edit (now all "edit")');
    ok(['Daily', 'Parking & costs', 'Maintenance', 'Safety'].every(g => [...m.querySelectorAll('.lbl')].some(l => txt(l) === g)) && !/AI/.test([...m.querySelectorAll('.lbl')].map(txt).join()), 'grouped like the menu, without the AI pages');
    ok(m.querySelectorAll('[data-a=paccPAll]').length === 3 && /Everything: can change/.test(txt(m)) && /Everything: only read/.test(txt(m)) && /Everything: no access/.test(txt(m)), 'three buttons that set every page at once (these are not roles)');
    ok(!/Dispatcher|Accounting|Safety officer/.test(txt(m)), 'no role names'); }
  // change two pages
  O.set('#md select[data-k=invoices]', 'none'); await sleepN(500);
  O.set('#md select[data-k=trucks]', 'read'); await sleepN(500);
  r = await owner.call('GET', '/api/access');
  ok(r.s === 200 && (r.j.deny[ids.Bob] || []).join() === 'invoices' && (r.j.read[ids.Bob] || []).join() === 'trucks', 'saved on the server: invoices hidden, trucks read-only (' + JSON.stringify([r.j.deny[ids.Bob], r.j.read[ids.Bob]]) + ')');
  ok(!!MD() && O.d.querySelector('#md select[data-k=invoices]').value === 'none' && O.d.querySelector('#md select[data-k=trucks]').value === 'read', 'the window stays open with the new values');
  ok(txt(O.d.querySelector('#pf_pacc .paccp[data-id="' + ids.Bob + '"] .paccs')) === 'Sees 14 of 15 pages · can change 13', 'the line behind it is updated: "' + txt(O.d.querySelector('#pf_pacc .paccp[data-id="' + ids.Bob + '"] .paccs')) + '"');
  { const b = await openPage('bob@example.com', PW);
    ok(b.ev('pageMode("invoices")') === 'none' && b.ev('pageMode("trucks")') === 'read' && b.ev('pageMode("trailers")') === 'edit', 'Bob’s own page: invoices are gone, trucks are read only, trailers are his to change');
    ok(!b.d.querySelector('#sd [data-v=invoices]') && !!b.d.querySelector('#sd [data-v=trucks]'), 'the menu has no Invoices for him');
    const tr = await (async () => { const c = H.client(); await c.login('bob@example.com', PW); return c; })();
    r = await tr.call('POST', '/api/sync', { upserts: [{ c: 'trucks', id: 'tx', d: { id: 'tx', num: '9001', status: 's1' } }] }); ok(r.s === 403, 'and the server refuses his change of a truck (' + r.s + ')');
    r = await tr.call('POST', '/api/sync', { upserts: [{ c: 'trailers', id: 'ty', d: { id: 'ty', num: 'T9001', status: 's1' } }] }); ok(r.s === 200, 'but lets him change a trailer (' + r.s + ')'); }
  // everything at once
  O.click('#md [data-a=paccPAll][data-v=none]'); await sleepN(600);
  r = await owner.call('GET', '/api/access'); ok((r.j.deny[ids.Bob] || []).length === 15, '"Everything: no access" hides all fifteen pages');
  ok([...O.d.querySelectorAll('#md select[data-c=paccPLv]')].every(s => s.value === 'none'), 'and the window shows it');
  O.click('#md [data-a=paccPAll][data-v=read]'); await sleepN(600);
  r = await owner.call('GET', '/api/access'); ok(!(r.j.deny[ids.Bob] || []).length && (r.j.read[ids.Bob] || []).length === 15, '"Everything: only read" → nothing hidden, all fifteen read-only');
  O.click('#md [data-a=paccPAll][data-v=edit]'); await sleepN(600);
  r = await owner.call('GET', '/api/access'); ok(!(r.j.deny[ids.Bob] || []).length && !(r.j.read[ids.Bob] || []).length, '"Everything: can change" → back to the start');
  O.ev('closeMd()');

  // a Management person: the owner chooses for them too
  O.click('#pf_pacc [data-a=paccPer][data-id="' + ids.Mia + '"] button'); await sleepN(80);
  { const m = MD(); ok(!!m && /Management · Section access/.test(txt(m.querySelector('.dt2 small'))), 'Mia’s window: Management · Section access');
    const sels = [...m.querySelectorAll('select[data-c=paccPLv]')];
    ok(sels.length === 15 && sels.every(s => [...s.options].map(o => o.value).join() === 'none,read' && s.value === 'read'), 'for a Management person: No access / Only read, never "Can edit"');
    ok(m.querySelectorAll('[data-a=paccPAll]').length === 2 && !/Everything: can change/.test(txt(m)) && /can never change them/.test(txt(m)), 'two bulk buttons, and the note that she can never change anything'); }
  O.set('#md select[data-k=vlib]', 'none'); await sleepN(500); O.set('#md select[data-k=parking]', 'none'); await sleepN(500);
  r = await owner.call('GET', '/api/access'); ok((r.j.deny[ids.Mia] || []).slice().sort().join() === 'parking,vlib', 'Mia: Video library and Parking are hidden (' + JSON.stringify(r.j.deny[ids.Mia]) + ')');
  O.ev('A.paccPAll({dataset:{id:"' + ids.Mia + '",v:"edit"}})'); await sleepN(600); r = await owner.call('GET', '/api/access'); ok((r.j.deny[ids.Mia] || []).slice().sort().join() === 'parking,vlib', 'a "can change everything" press for a Management person does nothing (' + JSON.stringify(r.j.deny[ids.Mia]) + ')');
  ok(txt(O.d.querySelector('#pf_pacc .paccp[data-id="' + ids.Mia + '"] .paccs')) === 'Sees 13 of 15 pages (read only)', 'her line: "' + txt(O.d.querySelector('#pf_pacc .paccp[data-id="' + ids.Mia + '"] .paccs')) + '"');
  { const m = await openPage('mia@example.com', PW); ok(m.ev('pageMode("vlib")') === 'none' && m.ev('pageMode("parking")') === 'none' && m.ev('pageMode("trucks")') === 'read', 'on her own page those two are gone, the rest is read only');
    ok(!m.d.querySelector('#sd [data-v=vlib]') && !m.d.querySelector('#sd [data-v=parking]') && !!m.d.querySelector('#sd [data-v=trucks]'), 'and gone from her menu'); }
  O.click('#md [data-a=paccPAll][data-v=none]'); await sleepN(600); r = await owner.call('GET', '/api/access'); ok((r.j.deny[ids.Mia] || []).length === 15, 'for Mia too: "Everything: no access"');
  O.click('#md [data-a=paccPAll][data-v=read]'); await sleepN(600); r = await owner.call('GET', '/api/access'); ok(!(r.j.deny[ids.Mia] || []).length, 'and "Everything: only read" brings it all back');
  O.ev('closeMd()');

  // a page that is off for everybody (Modules) says so
  r = await owner.call('POST', '/api/sync', { kv: { mods: { park: false } } }); ok(r.s === 200, 'Parking is switched off for everybody in Modules');
  O.ev('S.mods={park:false}'); O.click('#pf_pacc [data-a=paccPer][data-id="' + ids.Bob + '"] button'); await sleepN(80);
  { const rows = [...O.d.querySelectorAll('#md .paccr')], pk = rows.find(e => txt(e.querySelector('b')) === 'Parking'), tk = rows.find(e => txt(e.querySelector('b')) === 'Trucks');
    ok(pk && /Switched off for everybody in Modules/.test(txt(pk)) && tk && !/Switched off/.test(txt(tk)), 'that page carries the note "Switched off for everybody in Modules"'); }
  O.ev('closeMd()');

  // the per-page window still works
  O.click('#pf_pacc [data-a=paccEd][data-k=trucks]'); await sleepN(80);
  { const m = MD(); ok(!!m && m.querySelectorAll('select[data-c=paccLv]').length === 4, 'the old way works too: a page and the four people (' + (m ? m.querySelectorAll('select[data-c=paccLv]').length : 0) + ')'); }
  O.set('#md select[data-c=paccLv][data-id="' + ids.Bob + '"]', 'none'); await sleepN(500);
  r = await owner.call('GET', '/api/access'); ok((r.j.deny[ids.Bob] || []).join() === 'trucks', 'a change there is the same setting (Bob: trucks hidden)');
  O.ev('closeMd()'); O.click('#pf_pacc [data-a=paccPer][data-id="' + ids.Bob + '"] button'); await sleepN(80);
  ok(O.d.querySelector('#md select[data-k=trucks]').value === 'none', 'and the person’s window shows it');
  O.set('#md select[data-k=trucks]', 'edit'); await sleepN(500); O.ev('closeMd()');

  // Settings → Modules points to Section access
  await tab(O, 'mods');
  { const a = O.d.querySelector('#pf_mods a[data-a=pfOpen][data-v=pacc]'); ok(!!a && /Section access/.test(txt(a)) && /who sees what, person by person/.test(txt(a.parentElement)), 'Modules says where to choose person by person (' + txt(a && a.parentElement).slice(0, 110) + ')');
    O.click(a); await sleepN(500); ok(O.ev('V') === 'profile' && O.ev('PG.pft') === 'pacc', 'the link opens Section access'); }
  { const b = await openPage('anna@example.com', PW); await tab(b, 'mods'); ok(!b.d.querySelector('#pf_mods a[data-a=pfOpen][data-v=pacc]'), 'an admin has no such link (only the owner decides)'); }

  // three languages
  { const keys = O.ev('Object.keys(D).filter(k=>/^(pacc_(pt|ps|pg|pgs|sum|sum_v|pedit|pm_s|pm_v|pall_edit|pall_ro|pall_none|modoff)|mods_pp|pacc_s|tm_adm_note|sf_tgl_def)$/.test(k))');
    ok(keys.length === 17, 'all the new and changed strings exist (' + keys.length + ')');
    const bad = O.ev('Object.keys(D).filter(k=>/^(pacc_(pt|ps|pg|pgs|sum|sum_v|pedit|pm_s|pm_v|pall_edit|pall_ro|pall_none|modoff)|mods_pp|pacc_s|tm_adm_note|sf_tgl_def)$/.test(k)).filter(k=>!Array.isArray(D[k])||D[k].length!==3||D[k].some(x=>!String(x).trim())||/\'/.test(D[k][1])||!/[А-Яа-я]/.test(D[k][2]))');
    ok(bad.length === 0, 'English, Uzbek (no straight apostrophe) and Russian for each' + (bad.length ? ': ' + bad.join() : '')); }
  O.ev('S.lang="ru";go("profile");PG.pft="pacc";page()'); await sleepN(500);
  ok(/Вы решаете по каждому человеку/.test(txt(O.d.querySelector('#pf_pacc'))) && /Видит 15 из 15 страниц · может менять 15/.test(txt(O.d.querySelector('#pf_pacc'))), 'in Russian the page and the line under each person read well');
  O.ev('S.lang="uz";page()'); await sleepN(300);
  ok(/15 ta sahifadan 15 tasini ko‘radi · 15 tasini o‘zgartira oladi/.test(txt(O.d.querySelector('#pf_pacc'))), 'in Uzbek too');
  O.ev('S.lang="en";page()');

  ok(errs.length === 0, 'no script errors in any page' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  await H.finish();
})().catch(async e => { console.error(e); if (H) { H.ok(false, 'the test stopped on an error: ' + (e && e.message)); await H.finish(); } else process.exit(1); });
