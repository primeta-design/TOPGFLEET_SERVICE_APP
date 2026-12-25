'use strict';
// Press a Samsara code (or its row, or the ⓘ button) and an info window opens: what the code means in plain words, what the lamps mean, what to look at first,
// how many times it was seen and which module sent it. It works on Issues → Samsara codes and in the issue form, in three languages, for Management too.
// A person who can only read an issue (Management, or somebody with read-only access to Issues) gets an info view of the issue instead of a greyed-out form:
// the short title, the full text (a Samsara fault with the same info window), the facts, photos and costs; the notes only for a read-only team member, never for Management.
// Samsara is never called: the page gets its list injected.
const { JSDOM, VirtualConsole } = require('jsdom');
let H;
(async () => {
  H = await require('./_h').boot(54373, {}); const { ok } = H;
  const base = 'http://localhost:' + H.port, errs = [];
  const sleepN = ms => new Promise(z => setTimeout(z, ms));
  const now = Date.now(), HR = 36e5;

  const owner = H.client(), vw = H.client();
  await owner.login();
  let r = await owner.call('POST', '/api/sync', { kv: { comps: [{ id: 'c1', n: 'Alpha Haul', c: '#3b82f6' }, { id: 'c2', n: 'Beta & Freight', c: '#22c55e' }] } }); ok(r.s === 200, 'two companies exist');
  const mk = async (name, email, role) => { const x = await owner.call('POST', '/api/users', { name, username: name.toLowerCase(), email, role, password: 'Purple-Anchor-42' }); ok(x.s === 200, name + ' exists'); return x; };
  await mk('Mia', 'vw1@example.com', 'viewer'); await mk('Rita', 'ro1@example.com', 'member'); await mk('Edd', 'ed1@example.com', 'member');
  r = await owner.call('GET', '/api/state'); const team = r.j.team, uid = n => (team.find(x => x.n === n) || {}).id;
  ok(!!uid('Mia') && !!uid('Rita') && !!uid('Edd'), 'the three people are in the team');
  // Rita may only read Today (and so Issues); Ed (and Mia, who is Management) may still use it
  r = await owner.call('POST', '/api/access/section', { section: 'today', allow: [uid('Mia'), uid('Rita'), uid('Edd')], read: [uid('Rita')] }); ok(r.s === 200, 'Rita is read-only on Today / Issues');

  const T = (id, num, co) => ({ c: 'trucks', id, d: { id, num, company: co, status: 's1', tsid: 's' + num } });
  const FIL = [{ id: 'file1', name: 'leak.jpg', type: 'image/jpeg', size: 2048 }, { id: 'file2', name: 'quote.pdf', type: 'application/pdf', size: 5120 }];
  r = await owner.call('POST', '/api/sync', { upserts: [
    T('t1', '1688', 'c1'), T('t2', '4890', 'c1'), T('t3', '6027', 'c2'),
    { c: 'issues', id: 'f1', d: { id: 'f1', title: '1688', src: 'fault', tid: 't1', pr: 'p1', status: 'open', created: now - 8 * 24 * HR, cby: 'Samsara',
      desc: 'Samsara: SPN 793 · FMI 11 — Wheel Sensor ABS Axle 3 Left — Other Failure Mode; SPN 524133 · FMI 31 — Condition Exists; P0420 — Catalyst System Efficiency Below Threshold · lamps: Warning + Emissions',
      cmt: [{ at: now - HR, by: 'Marcus', txt: 'Ordered the sensor.' }] } },
    { c: 'issues', id: 'i2', d: { id: 'i2', title: '4890', desc: 'coolant leak from radiator\nsecond line', pr: 'p2', status: 'open', created: now - 30 * HR, cby: 'Marcus', loc: 'Yard B', sched: '2026-12-30', owner: uid('Edd'), files: FIL,
      cmt: [{ at: now - 2 * HR, by: 'Marcus', txt: 'Ordered the radiator.' }, { at: now - HR, by: 'Ana', txt: 'Shop booked for Friday.' }] } },
    { c: 'issues', id: 'i3', d: { id: 'i3', title: '6027', desc: '<b>bold</b> & <script>window.__xss=1</script>', pr: 'p3', status: 'open', created: now - HR, cby: 'Marcus' } },
    { c: 'inv', id: 'v1', d: { id: 'v1', num: '777', vendor: 'Shop X', amt: 250, date: '2026-12-01', issue: 'i2', truck: 't2' } },
  ] });
  ok(r.s === 200, 'three issues (a Samsara fault, a plain one with notes, photos and a cost, one with markup in its text) are saved');

  /* ---- the real page ---- */
  const openPage = async (email, pw) => {
    const jar = {}; const vc = new VirtualConsole(); vc.on('jsdomError', e => errs.push('JSDOM ' + e.message.slice(0, 200)));
    const html = await (await fetch(base + '/')).text();
    const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v;
      const rr = await fetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc = rr.headers.get('set-cookie'); if (sc) { const m = /(tf_sid=[^;]*)/.exec(sc); jar.v = m && m[1].endsWith('=') ? '' : m && m[1]; } return rr; };
    const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + '/', pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; } });
    const w = dom.window; w.print = () => {}; w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = function () {}; await sleepN(700);
    const P = { w, d: w.document, ev: c => w.eval(c), click: s => { const e = typeof s === 'string' ? w.document.querySelector(s) : s; if (!e) throw new Error('no el ' + s); e.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); } };
    P.set = (sel, v) => { const e = w.document.querySelector(sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };
    P.set('#lem', email); P.set('#lpw', pw); P.click('[data-a=login]'); await sleepN(1300);
    P.ev('window.pullRemote=async()=>{}'); return P;
  };
  const txt = el => (el ? el.textContent : '').replace(/\s+/g, ' ').trim();
  // what the injected Samsara list holds: t1 has six kinds of code and two lamps; t2 has a lamp and no code; t3 has an old-style failure type
  const smf = P => P.ev(`(()=>{const now=Date.now(),iso=k=>new Date(now+k).toISOString(),c=(src,code,desc,x)=>Object.assign({src,code,desc,k:src+"|"+code,ck:null},x||{});
    SMF.d={at:iso(-120e3),connected:true,errors:[],wait:0,rows:[
     {id:"t1",num:"1688",company:"c1",at:iso(-18*36e5),sev:3,lights:["warning","emissions"],cel:true,codes:[
       c("J1939","SPN 793 · FMI 11","Wheel Sensor ABS Axle 3 Left — Other Failure Mode",{n:7,ecu:"Brake Controller"}),
       c("J1939","SPN 524133 · FMI 31","Condition Exists",{n:2,ecu:"Engine"}),
       c("J1939","SPN 3216 · FMI 13","Aftertreatment 1 Intake NOx — Out Of Calibration"),
       c("J1939","SPN 3226 · FMI 2",'<img src=x onerror="window.__xss=1"> Aftertreatment — Data Erratic'),
       c("OBD-II (pending)","P0420","Catalyst System Efficiency Below Threshold (Bank 1)"),
       c("OEM","DTC1234","Maker specific thing")]},
     {id:"t2",num:"4890",company:"c1",at:iso(-30*60e3),sev:3,lights:["stop"],cel:true,codes:[c("OBD-II","","")]},
     {id:"t3",num:"6027",company:"c2",at:iso(-3*36e5),sev:1,lights:[],cel:false,codes:[c("J1939","SPN 100 · FMI 25","Engine Oil Pressure — Reserved By SAE")]}]};
    SMF.at=Date.now();SAMN=3})()`);
  const show = async (P, tab) => { P.ev('go("issues");PG.fl="sam";PG.smt=' + JSON.stringify(tab) + ';PG.iq="";page()'); await sleepN(200); };
  const M = P => P.d.querySelector('#md .mdl');
  const shut = async P => { if (M(P)) { P.click('#md .df [data-a=mdClose]'); await sleepN(60); } };
  const cards = P => [...P.d.querySelectorAll('#md .fic')];

  const O = await openPage('boss@example.com', 'Correct-Horse-9!');
  ok(O.ev('S.in') === true && O.ev('pageMode("issues")') === 'edit', 'the owner is signed in and may edit');
  smf(O); await show(O, 'hi');

  /* ---- the box: what can be pressed ---- */
  { const row = O.d.querySelector('#c .smr[data-smrow=t1]'), fb = row && row.querySelector('.fbx');
    ok(!!row && row.dataset.a === 'smInfo' && !!fb, 'the row of 1688 opens the info (data-a=smInfo) and has the code box');
    ok(fb.dataset.tid === 't1' && fb.dataset.un === '1688' && /Warning \+ Emissions/.test(fb.dataset.lp) && fb.dataset.mo === '0', 'the box knows its truck, unit, lamps and how many codes were not listed');
    ok(fb.querySelector('.fbs').dataset.a === 'fbInfo' && fb.querySelector('.fbs').dataset.k === '0' && fb.querySelector('.fbn').dataset.a === 'fbInfo' && fb.querySelector('.fbl').dataset.a === 'fbInfo', 'the first code, the +N badge and the lamps are pressable');
    const L = [...fb.querySelectorAll('.fbb .fbc:not(.fbm)')];
    ok(L.length === 6 && L.every((e, k) => e.dataset.a === 'fbInfo' && e.dataset.k === String(k)), 'every code line of the box is pressable and knows its place (' + L.length + ' lines)');
    ok(!!fb.querySelector('.fbi[data-a=fbInfo] svg') && !!fb.querySelector('[data-a=fbTog]') && !!fb.querySelector('[data-a=fbCopy]'), 'the ⓘ button sits beside the arrow and Copy, which stay'); }

  /* ---- press the first code ---- */
  O.click('#c .smr[data-smrow=t1] .fbs'); await sleepN(100);
  { const m = M(O); ok(!!m, 'pressing the first code opens a window');
    ok(/Fault code info/.test(txt(m.querySelector('.dt2 b'))) && txt(m.querySelector('.dt2 small')) === '1688 · Alpha Haul', 'the title says what it is, the line under it names the unit and the company (' + txt(m.querySelector('.dt2 small')) + ')');
    ok(/Last report from Samsara: 18h ago/.test(txt(m.querySelector('.fiu'))), 'it says when Samsara last reported (' + txt(m.querySelector('.fiu')) + ')');
    const lamps = [...m.querySelectorAll('.fil')].map(txt);
    ok(lamps.length === 2 && /^Warning\s*Amber WARNING lamp/.test(lamps[0]) && /^Emissions\s*Emissions lamp.*emission-control/.test(lamps[1]), 'each lamp that is on has its own line with what it means (' + lamps.map(x => x.slice(0, 40)).join(' | ') + ')');
    const C = cards(O); ok(C.length === 6, 'one card per code (6)');
    ok(C[0].classList.contains('fif') && txt(C[0].querySelector('.fict')) === 'Wheel Sensor ABS Axle 3 Left', 'the code that was pressed is first and marked; its name is the part Samsara names (' + txt(C[0].querySelector('.fict')) + ')');
    ok(txt(C[0].querySelector('.fics')) === 'SPN 793 · FMI 11 · J1939 · seen 7× · module: Brake Controller', 'under it: the code, J1939, how many times, which module (' + txt(C[0].querySelector('.fics')) + ')');
    ok(/FMI 11 — A failure was found but its exact cause is unknown/.test(txt(C[0])) && /Check first/.test(txt(C[0])) && /scan tool or dealer diagnostics/.test(txt(C[0])), 'FMI 11 in plain words and what to do first');
    ok(txt(C[1].querySelector('.fict')) === 'SPN 524133 · FMI 31' && /FMI 31 — The condition exists/.test(txt(C[1])) && /520192–524287/.test(txt(C[1])) && /Manufacturer-specific code/.test(txt(C[1])), 'a manufacturer-defined SPN: the code is its title and the card says that only the maker knows its meaning');
    ok(/FMI 13 — Out of calibration/.test(txt(C[2])) && /calibration or relearn/.test(txt(C[2])) && txt(C[2].querySelector('.fict')) === 'Aftertreatment 1 Intake NOx', 'FMI 13: out of calibration, relearn');
    ok(/FMI 2 — The reading is erratic/.test(txt(C[3])) && /connector/.test(txt(C[3])), 'FMI 2: erratic reading, look at the connector');
    ok(/P — powertrain/.test(txt(C[4])) && /Pending — seen once so far/.test(txt(C[4])) && /freeze-frame/.test(txt(C[4])) && txt(C[4].querySelector('.fict')) === 'Catalyst System Efficiency Below Threshold (Bank 1)', 'an OBD-II pending code: the letter, pending, freeze-frame');
    ok(/Manufacturer-specific code/.test(txt(C[5])) && !/FMI/.test(txt(C[5])), 'a maker code (OEM) is sent to the maker\'s service information');
    ok(/General guidance, not a repair order/.test(txt(m.querySelector('.fin'))), 'the window ends with the note that this is general guidance');
    ok(O.d.querySelectorAll('#md img').length === 0 && O.ev('window.__xss') === undefined && /<img src=x/.test(txt(C[3].querySelector('.fict'))), 'text that came from Samsara is shown as text, never run'); }
  await shut(O); ok(!M(O), 'Close closes it');

  /* ---- other ways to open it ---- */
  O.click('#c .smr[data-smrow=t1] .fbb .fbc[data-k="1"]'); await sleepN(80);
  ok(!!M(O) && cards(O).length === 6 && txt(cards(O)[0].querySelector('.fict')) === 'SPN 524133 · FMI 31' && cards(O)[0].classList.contains('fif') && txt(cards(O)[1].querySelector('.fict')) === 'Wheel Sensor ABS Axle 3 Left', 'pressing the second line puts that code first and marks it');
  await shut(O);
  O.click('#c .smr[data-smrow=t1] .fbi'); await sleepN(80);
  ok(!!M(O) && txt(cards(O)[0].querySelector('.fict')) === 'Wheel Sensor ABS Axle 3 Left' && O.d.querySelectorAll('#md .fic.fif').length === 0, 'the ⓘ button opens it with no code marked');
  await shut(O);
  O.click('#c .smr[data-smrow=t1] .fbn'); await sleepN(80); ok(!!M(O) && O.d.querySelectorAll('#md .fic.fif').length === 0, 'the +N badge opens it'); await shut(O);
  O.click('#c .smr[data-smrow=t1] .fbl'); await sleepN(80); ok(!!M(O) && O.d.querySelectorAll('#md .fil').length === 2, 'the lamps open it'); await shut(O);
  O.click('#c .smr[data-smrow=t1] .smt'); await sleepN(80); ok(!!M(O) && cards(O).length === 6, 'a press on the row itself opens it'); await shut(O);
  // what must not open it
  O.click('#c .smr[data-smrow=t1] [data-a=fbTog]'); await sleepN(60);
  ok(!M(O) && O.d.querySelector('#c .smr[data-smrow=t1] .fbx').classList.contains('on'), 'the arrow only unfolds the box');
  O.click('#c .smr[data-smrow=t1] [data-a=fbTog]'); await sleepN(60);
  O.click('#c .smr[data-smrow=t1] [data-a=openIssue]'); await sleepN(250);
  ok(!M(O) && !!O.d.querySelector('#dr .fg'), '"Open issue" opens the issue form, not the info');
  O.ev('closeDr()');
  O.click('#c .smr[data-smrow=t2] [data-a=smIssue]'); await sleepN(250);
  ok(!M(O) && !!O.d.querySelector('#dr .fg'), '"Add issue" opens the issue form, not the info');
  O.ev('closeDr()');
  O.click('#c .smr[data-smrow=t1] a[data-a=tpOpen]'); await sleepN(250);
  ok(!M(O) && O.ev('V') !== 'issues', 'the unit number still goes to the truck, not to the info');
  await show(O, 'hi');
  // a selected text is being copied, not pressed
  { const w = O.w, line = O.d.querySelector('#c .smr[data-smrow=t1] .fbb .fbc'), rg = O.d.createRange(); rg.selectNodeContents(line); const sel = w.getSelection(); sel.removeAllRanges(); sel.addRange(rg);
    O.click(line); await sleepN(60); ok(!M(O) && String(sel).trim().length > 5, 'with a text selected, a press on a code line does not open the window');
    O.click('#c .smr[data-smrow=t1] .smt'); await sleepN(60); ok(!M(O), '… nor a press on the row');
    O.click('#c .smr[data-smrow=t1] .fbi'); await sleepN(60); ok(!!M(O), 'but the ⓘ button always does'); await shut(O); sel.removeAllRanges(); }

  /* ---- a lamp without a code, and a failure type that has no standard text ---- */
  O.click('#c .smr[data-smrow=t2] .fbi'); await sleepN(80);
  { const m = M(O), C = cards(O); ok(!!m && txt(m.querySelector('.dt2 small')) === '4890 · Alpha Haul' && /^Stop\s*Red STOP lamp.*as soon as it is safe/.test(txt(m.querySelector('.fil'))), 'a truck with only the red lamp: the lamp is explained (' + txt(m.querySelector('.fil')).slice(0, 60) + ')');
    ok(C.length === 1 && txt(C[0].querySelector('.fict')) === 'Lamp is on, no code reported' && !/Check first/.test(txt(C[0])), 'and the "no code" line gets a card without invented advice'); }
  await shut(O);
  await show(O, 'lt');
  O.click('#c .smr[data-smrow=t3] .fbi'); await sleepN(80);
  { const C = cards(O); ok(C.length === 1 && /FMI 25 — Reserved By SAE/.test(txt(C[0])) && /1688|6027/.test(txt(M(O).querySelector('.dt2 small'))) && txt(M(O).querySelector('.dt2 small')) === '6027 · Beta & Freight', 'a failure type outside the standard list shows what Samsara wrote for it; the company name with & is shown as it is (' + txt(M(O).querySelector('.dt2 small')) + ')'); }
  await shut(O);

  /* ---- three languages ---- */
  await show(O, 'hi');
  { const keys = O.ev('Object.keys(D).filter(k=>/^(fi|ii)_/.test(k))'); ok(keys.length > 60, 'the info strings are there (' + keys.length + ')');
    const bad = O.ev('Object.keys(D).filter(k=>/^(fi|ii)_/.test(k)).filter(k=>!Array.isArray(D[k])||D[k].length!==3||D[k].some(x=>!String(x).trim()))');
    ok(bad.length === 0, 'every string has English, Uzbek and Russian text' + (bad.length ? ': ' + bad.join() : ''));
    const apo = O.ev('Object.keys(D).filter(k=>/^(fi|ii)_/.test(k)).filter(k=>/\'/.test(D[k][1]))'); ok(apo.length === 0, 'no straight apostrophe in the Uzbek text' + (apo.length ? ': ' + apo.join() : ''));
    const ru = O.ev('Object.keys(D).filter(k=>/^(fi|ii)_/.test(k)).filter(k=>!/[А-Яа-я]/.test(D[k][2]))'); ok(ru.length === 0, 'every Russian text is Russian' + (ru.length ? ': ' + ru.join() : '')); }
  O.ev('S.lang="uz";page()'); await sleepN(150); O.click('#c .smr[data-smrow=t1] .fbs'); await sleepN(80);
  ok(/Xato kodi haqida ma’lumot/.test(txt(M(O))) && /Nima degani/.test(txt(M(O))) && /Avval nimani tekshirish kerak/.test(txt(M(O))) && /Samsara’ning oxirgi xabari/.test(txt(M(O))) && /chiqqan 7×/.test(txt(M(O))) && /blok: Brake Controller/.test(txt(M(O))), 'in Uzbek: title, headings, "last report", "seen 7×", "module"');
  ok(/Sariq WARNING chirog‘i/.test(txt(M(O))) && /noma’lum/.test(txt(cards(O)[0])), 'in Uzbek: the lamp and the FMI text');
  await shut(O);
  O.ev('S.lang="ru";page()'); await sleepN(150); O.click('#c .smr[data-smrow=t1] .fbs'); await sleepN(80);
  ok(/Информация о коде ошибки/.test(txt(M(O))) && /Что это значит/.test(txt(M(O))) && /Жёлтая лампа WARNING/.test(txt(M(O))) && /Последний отчёт Samsara/.test(txt(M(O))) && /появлялся 7×/.test(txt(M(O))), 'in Russian too');
  await shut(O); O.ev('S.lang="en";page()'); await sleepN(150);

  /* ---- the issue form: the same box, the same window ---- */
  O.ev('issueForm("f1")'); await sleepN(250);
  { const fb = O.d.querySelector('#dr .fbx'); ok(!!fb && fb.dataset.tid === 't1' && fb.querySelectorAll('.fbb .fbc:not(.fbm)').length === 3, 'in the form of a Samsara issue the code box has the ⓘ and pressable lines (3 codes)');
    O.click('#dr .fbb .fbc[data-k="2"]'); await sleepN(80);
    const C = cards(O), L = [...O.d.querySelectorAll('#md .fil')].map(txt);
    ok(!!M(O) && C.length === 3 && txt(C[0].querySelector('.fict')) === 'Catalyst System Efficiency Below Threshold' && C[0].classList.contains('fif') && /P — powertrain/.test(txt(C[0])) && !/Pending/.test(txt(C[0])), 'a press on the third code: P0420 first, an OBD-II card (the issue text carries no "(OBD-II)" mark)');
    ok(/Wheel Sensor ABS Axle 3 Left/.test(txt(C[1])) && /FMI 11/.test(txt(C[1])) && /seen 7×/.test(txt(C[1])), 'the codes that Samsara still reports bring how many times they were seen (the issue text is matched with the live list)');
    ok(L.length === 2 && /Warning/.test(L[0]) && /Emissions/.test(L[1]) && !O.d.querySelector('#md .smi'), 'the lamps come from the box, and the window does not repeat the issue it was opened from');
    ok(!!O.d.querySelector('#dr .dp'), 'the form stays under the window'); }
  await shut(O); O.ev('closeDr()');

  /* ===================== the issue as an info view for a person who cannot edit ===================== */
  O.ev('issueForm("i2")'); await sleepN(250);
  ok(!!O.d.querySelector('#dr .fg') && !O.d.querySelector('#dr .isi') && !!O.d.querySelector('#dr #sfcmt') && O.d.querySelectorAll('#dr [data-a=sfCmtDel]').length === 2, 'the owner still gets the form: fields, the box to write a note, and delete on the notes');
  O.ev('closeDr();DR.iiRO=1'); O.ev('issueForm("i2")'); await sleepN(150);
  ok(O.d.querySelectorAll('#dr [data-a=sfCmtDel]').length === 2, 'and the form does not inherit the read-only mark of an earlier info view');
  O.ev('closeDr()');

  const V = await openPage('vw1@example.com', 'Purple-Anchor-42'); smf(V);
  ok(V.ev('isMgmt()') === true && V.ev('pageMode("issues")') === 'read' && V.ev('issNoEdit()') === true, 'Mia (Management) can only read Issues');
  ok(V.ev('RO_A.test("fbInfo")&&RO_A.test("smInfo")&&RO_A.test("isnAll")') === true, 'the info actions are allowed for people who may only read');
  V.ev('issueForm("i2")'); await sleepN(250);
  { const dr = V.d.querySelector('#dr'), t0 = txt(dr);
    ok(!!dr.querySelector('.isi') && !dr.querySelector('.fg') && dr.querySelectorAll('input,select,textarea').length === 0, 'Management gets an info view: no form, no input, no select');
    ok(txt(dr.querySelector('.dh .dt2 b')) === 'Issue' && txt(dr.querySelector('.dh .dt2 small')) === '4890 · Alpha Haul', 'title Issue, and under it the unit and the company');
    ok(txt(dr.querySelector('.iit')) === '4890 Alpha Haul' && /coolant leak from radiator second line/.test(txt(dr.querySelector('.iid'))), 'the short title and the full text');
    const rows = Object.fromEntries([...dr.querySelectorAll('.iir')].map(e => [txt(e.children[0]), txt(e.children[1])]));
    ok(rows.Priority === 'Medium' && rows.Stage === 'Open' && /Edd$/.test(rows['Assigned to']) && /Dec 30, 2026/.test(rows['Scheduled for']) && rows['Current location'] === 'Yard B' && /^by Marcus · /.test(rows.Opened) && rows.Closed === undefined, 'the facts: priority, stage, assignee, date, location, who opened it, when (' + JSON.stringify(rows).slice(0, 220) + ')');
    ok(/Open 1 day/.test(txt(dr.querySelector('.sfinfo'))) && !!dr.querySelector('[data-a=isLink]'), 'how long it has been open, and Copy link');
    ok(!dr.querySelector('.sfpost') && !dr.querySelector('#sfcmt') && !/updates on this issue/i.test(t0) && !/Ordered the radiator|Shop booked/.test(t0) && !/Conclusion with AI/.test(t0), 'no notes, no box to write one, no AI conclusion: Management never reads them');
    ok(dr.querySelector('img[src="/api/files/file1"]') && /quote\.pdf/.test(t0) && dr.querySelectorAll('a[href^="/api/files/"][target=_blank]').length === 2, 'the photo and the file are there, each with an Open link');
    ok(/#777/.test(t0) && /Shop X/.test(t0) && /\$250\.00/.test(t0) && /Total \$250\.00/.test(t0), 'the cost: the invoice and the total');
    ok(dr.querySelectorAll('.df button').length === 1 && txt(dr.querySelector('.df button')) === 'Close', 'the only button at the bottom is Close');
    V.click('#dr .df [data-a=drClose]'); await sleepN(60); ok(V.d.querySelector('#dr').innerHTML === '', 'Close closes it'); }
  // the fault issue: the box with the info window inside the info view
  V.ev('issueForm("f1")'); await sleepN(250);
  { const dr = V.d.querySelector('#dr'); ok(!!dr.querySelector('.isi .fbx') && /read only — it comes from Samsara/.test(txt(dr)) && /Samsara fault|Code gone|fault/i.test(txt(dr.querySelector('.sfinfo'))), 'a Samsara issue: the code box with its read-only mark and the Samsara chip');
    ok(dr.querySelectorAll('.fbb .fbc:not(.fbm)').length === 3 && !dr.querySelector('.sfpost'), 'its three codes, and still no notes for Management');
    V.click('#dr .fbi'); await sleepN(80); ok(!!M(V) && cards(V).length === 3 && /Fault code info/.test(txt(M(V))), 'the ⓘ opens the code info over it, also for Management');
    ok(V.ev('document.querySelector("#ts").style.display') !== 'block', 'and no "view only" message came up'); await shut(V); V.ev('closeDr()'); }
  // text with markup in it
  V.ev('issueForm("i3")'); await sleepN(200);
  ok(/<b>bold<\/b> & <script>window\.__xss=1<\/script>/.test(txt(V.d.querySelector('#dr .iid'))) && V.ev('window.__xss') === undefined && !V.d.querySelector('#dr .iid b'), 'the text of an issue is shown as text, never run');
  V.ev('closeDr()');
  // from the Samsara codes tab
  await show(V, 'hi');
  ok(!!V.d.querySelector('#c .smr[data-smrow=t1]'), 'Management sees the Samsara codes rows');
  V.click('#c .smr[data-smrow=t1] .fbs'); await sleepN(100);
  ok(!!M(V) && cards(V).length === 6 && V.ev('document.querySelector("#ts").style.display') !== 'block', 'he opens the code info from a row too, with no "view only" message');
  await shut(V);
  V.click('#c .smr[data-smrow=t1] [data-a=openIssue]'); await sleepN(250);
  ok(!!V.d.querySelector('#dr .isi') && !V.d.querySelector('#dr .fg'), '"Open issue" on a row gives him the info view');
  V.ev('closeDr()');

  // a team member who was given read-only access: an info view with the notes to read
  const R = await openPage('ro1@example.com', 'Purple-Anchor-42'); smf(R);
  ok(R.ev('isMgmt()') === false && R.ev('pageMode("issues")') === 'read', 'Rita (a member with read-only Issues) is not Management');
  R.ev('issueForm("i2")'); await sleepN(250);
  { const dr = R.d.querySelector('#dr'); ok(!!dr.querySelector('.isi') && !dr.querySelector('.fg') && dr.querySelectorAll('input,select,textarea').length === 0, 'she gets the info view as well');
    ok(!!dr.querySelector('.sfpost.isn') && dr.querySelectorAll('.sfcmi').length === 2 && /Ordered the radiator/.test(txt(dr)) && /Shop booked for Friday/.test(txt(dr)), 'and she reads the notes of the team');
    ok(!dr.querySelector('#sfcmt') && !dr.querySelector('[data-a=sfCmtAdd]') && dr.querySelectorAll('[data-a=sfCmtDel]').length === 0, 'but she cannot write one or delete one'); }
  R.ev('closeDr()');

  // somebody who may edit gets the form
  const E = await openPage('ed1@example.com', 'Purple-Anchor-42');
  ok(E.ev('pageMode("issues")') === 'edit', 'Edd may edit Issues');
  E.ev('issueForm("i2")'); await sleepN(250);
  ok(!!E.d.querySelector('#dr .fg') && !E.d.querySelector('#dr .isi') && !!E.d.querySelector('#dr #sfcmt'), 'and he gets the form with the box for a new note');

  ok(errs.length === 0, 'no script errors in any page' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  await H.finish();
})().catch(async e => { console.error(e); if (H) { H.ok(false, 'the test stopped on an error: ' + (e && e.message)); await H.finish(); } else process.exit(1); });
