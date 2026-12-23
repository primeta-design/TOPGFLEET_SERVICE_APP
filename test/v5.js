'use strict';
// v5 features end to end: truck side panel + page, mileage history, service log, maintenance groups, roadside QR, Telegram link.
const path = require('path'), fs = require('fs'), os = require('os'), http = require('http');
const EP = require('embedded-postgres').default; const { JSDOM, VirtualConsole } = require('jsdom');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfpg5-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
// fake Telegram API (no network)
const SENT = []; const realFetch = global.fetch;
global.fetch = async (u, o) => { if (String(u).startsWith('https://api.telegram.org/bot')) { const m = String(u).split('/').pop(); const b = o && typeof o.body === 'string' ? JSON.parse(o.body) : {}; SENT.push({ m, b }); return { json: async () => m === 'getMe' ? { ok: true, result: { username: 'testbot', id: 7 } } : { ok: true, result: { message_id: 1 } } }; } return realFetch(u, o); };
(async () => {
  try { fs.chmodSync(dir, 0o777); if (process.getuid() === 0) require('child_process').execSync('chown -R postgres ' + dir); } catch {}
  const pg = new EP({ databaseDir: dir, user: 'tf', password: 'tf', port: 54332, persistent: false });
  await pg.initialise(); await pg.start(); await pg.createDatabase('tf');
  Object.assign(process.env, { DATABASE_URL: 'postgres://tf:tf@localhost:54332/tf', APP_SECRET: 'z'.repeat(40), ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'Correct-Horse-9!', RATE_LOGIN_MAX: '1000', DATA_DIR: path.join(os.tmpdir(), 'tff5-' + process.pid), TELEGRAM_BOT_TOKEN: '123:TESTTOKEN', TELEGRAM_WEBHOOK_SECRET: 'hooksecret-hooksecret-1234567890' });
  const { app, bootstrap } = require('../server.js'); await bootstrap();
  const srv = app.listen(0); const port = srv.address().port, base = 'http://localhost:' + port;
  const errs = []; let n = 0; const ok = (c, m) => { n++; if (!c) { errs.push(m); console.log('  FAIL', m); } };

  async function openPage(p = '/') {
    const jar = {}; const vc = new VirtualConsole(); vc.on('jsdomError', e => errs.push('JSDOM ' + e.message.slice(0, 200)));
    const html = await (await realFetch(base + p)).text();
    const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v;
      const r = await realFetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc = r.headers.get('set-cookie'); if (sc) { const m = /(tf_sid=[^;]*)/.exec(sc); jar.v = m && m[1].endsWith('=') ? '' : m && m[1]; } return r; };
    const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + p, pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; win.print = () => {}; win.scrollTo = () => {}; } });
    const w = dom.window; await sleep(800);
    return { w, d: w.document, jar, ev: c => w.eval(c), click: s => { const e = typeof s === 'string' ? w.document.querySelector(s) : s; if (!e) throw new Error('no el ' + s); e.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); } };
  }
  const setv = (P, sel, v) => { const e = P.d.querySelector(sel); e.value = v; e.dispatchEvent(new P.w.Event('input', { bubbles: true })); };
  const state = async P => (await P.w.fetch('/api/state')).json();

  let A = await openPage();
  setv(A, '#lem', 'boss@example.com'); setv(A, '#lpw', 'Correct-Horse-9!'); A.click('[data-a=login]'); await sleep(1100);
  ok(A.ev('S.in') === true, 'logged in');
  ok(/Geist/.test(A.w.getComputedStyle(A.d.body).fontFamily), 'Falcon font (Geist) on the body');
  A.ev(`(()=>{const c=S.comps[0].id;DB.trucks.push({id:"t1",num:"1965",company:c,status:S.stat[0].id,year:2022,make:"Freightliner",model:"Cascadia",vin:"3AKJHHDR2NSNA6660",plate:"P1345928",cab:"2027-03-31",ins:"cov",own:"co",owner:"Cruz Kenelson",miles:"529"},{id:"t2",num:"222",company:c,status:S.stat[0].id,year:2022,make:"FRHT",model:"Cascadia",vin:"V2"});
   DB.plans.push({id:"p1",truck:"t1",name:"Oil change",everyMi:"10000",everyDays:"",lastMi:"",lastDate:""});refresh()})()`);
  await sleep(1500);

  // ---- side panel instead of the edit form ----
  A.ev('go("trucks")'); await sleep(300);
  ok(/--sc:/.test(A.d.querySelector('.tc').getAttribute('style') || ''), 'truck card is tinted by its status colour');
  A.click('.tc[data-id=t1]'); await sleep(250);
  const dr = () => A.d.querySelector('#dr');
  ok(A.ev('V') === 'truck' && A.ev('TRK') === 't1' && !dr().querySelector('[name=num]'), 'clicking a card opens the truck page, not the form');
  A.ev('go("trucks");page();truckView("t1")'); await sleep(200);
  ok(!!dr().querySelector('.kvt') && !dr().querySelector('[name=num]'), 'the truck panel (from a map or a search) is read-only, not the form');
  ok(/3AKJHHDR2NSNA6660/.test(dr().textContent) && !/Cruz Kenelson/.test(dr().textContent) && /Oil change/.test(dr().textContent), 'panel shows VIN and the next PM; owner name hidden by default');
  ok(!/Cab card/.test(dr().textContent) && !/License plate/.test(dr().textContent), 'cab card and plate hidden by default');
  A.ev('S.hideF={tr:[],tl:[]};truckView("t1")'); await sleep(150);
  ok(/Cruz Kenelson/.test(dr().textContent) && /Cab card/.test(dr().textContent) && /License plate/.test(dr().textContent), 'switched back on in Profile → Fields: they show again');
  A.ev('S.hideF={tr:["plate","cab","owner","ins"],tl:["ins","notes"]};openTruck("t1")'); await sleep(150);
  ok(!dr().querySelector('[name=plate]') && !dr().querySelector('[name=cab]') && !dr().querySelector('[name=owner]') && !dr().querySelector('[name=ins]') && !!dr().querySelector('[name=vin]'), 'hidden fields are not in the edit form');
  A.ev('closeDr();openTrailer()'); await sleep(150);
  ok(!dr().querySelector('[name=loc]') && !dr().querySelector('[name=pnote]') && !dr().querySelector('[name=ins]') && !dr().querySelector('[name=notes]') && !!dr().querySelector('[name=plate]'), 'trailer form: no parking fields, insurance and notes hidden');
  A.ev('closeDr();go("trailers")'); await sleep(150);
  ok(!/Parking location|Insurance/.test(A.d.querySelector('#main, main, body').textContent.split('Archived')[0].slice(0, 4000)) , 'trailer table: no parking or insurance columns');
  A.ev('go("trucks");PG.tr.view="table";page()'); await sleep(150);
  ok(!/Cab card|License plate/.test(A.d.querySelector('table').textContent), 'truck table: no cab card or plate columns');
  A.ev('S.hideF={tr:["year","make","model","vin","tg"],tl:["type"]};go("trucks");PG.tr.view="table";page()'); await sleep(150);
  ok(!/Vehicle/.test(A.d.querySelector('table').textContent) && !/Cascadia|Freightliner/.test(A.d.querySelector('table').textContent), 'year, make and model hidden: no vehicle column');
  A.ev('openTruck("t1")'); await sleep(150);
  ok(!A.d.querySelector('#dr [name=vin]') && !A.d.querySelector('#dr [name=make]') && !A.d.querySelector('#dr [name=tg]') && !!A.d.querySelector('#dr [name=num]') && !!A.d.querySelector('#dr [name=miles]'), 'hidden: VIN, make, Telegram group; unit and mileage stay');
  A.ev('closeDr();go("trailers")'); await sleep(150);
  ok(!A.d.querySelector('[data-k=ty]'), 'trailer type hidden: no type filter');
  A.ev('closeDr();go("profile")'); await sleep(150); ok(/Truck & trailer fields/.test(A.d.body.textContent), 'the owner sees Truck & trailer fields');
  A.ev('closeDr();invForm()'); await sleep(150);
  ok(A.d.querySelector('#dr [name=tn]').getAttribute('list') === 'ivtrk' && /Broker trailer/.test(A.d.querySelector('#ivtrl').innerHTML), 'invoice: truck / trailer are typeable, Broker trailer offered');
  A.ev('DR.cfg.onSave({date:today(),amt:"120",tn:"9911",tl:"Broker trailer",reason:"lumper",method:"efs",who:"co",mgr:"x",num:"A1",vendor:"",notes:"",files:"[]"})'); await sleep(300);
  const ivx = JSON.parse(A.ev('JSON.stringify(DB.inv.find(x=>x.truckT=="9911")||null)'));
  ok(ivx && ivx.trailerT === 'Broker trailer' && !ivx.truck && A.ev('invUnits(DB.inv.find(x=>x.truckT=="9911"))') === '9911 + Broker trailer', 'a unit that is not on the site is saved as typed');
  A.ev('closeDr();invForm()'); await sleep(150);
  A.ev('(()=>{const e=document.querySelector("#f_tn");e.value="7788";e.dispatchEvent(new Event("input"))})()'); await sleep(50);
  ok(A.d.querySelector('#f_nco').closest('.fd').style.display !== 'none' && /7788/.test(A.d.querySelector('#f_nco').closest('.fd').textContent), 'a new truck number asks for its company');
  ok(/required|company/i.test(A.ev('DR.cfg.check({tn:"7788",tl:"N/A",nco:"",reason:"Brake job",amt:"10",date:today(),files:"[]"})')||''), 'no company picked: refused');
  A.ev("DB.vend.push({id:\"vx\",name:\"Shop X\"})");A.ev('DR.cfg.onSave({date:today(),amt:"75",tn:"7788",tl:"",nco:DB.trucks[0].company,reason:"Brake job",method:"efs",who:"co",mgr:"x",num:"A3",vendor:"Shop X",files:"[]"})'); await sleep(300);
  ok(A.ev('(()=>{const t=DB.trucks.find(y=>y.num=="7788"),i=DB.inv.find(x=>x.num=="A3");return !!t&&t.company==DB.trucks[0].company&&!!i&&i.truck==t.id&&i.rtxt=="Brake job"&&rsN(i)=="Brake job"})()'), 'the new truck joins that company\'s truck list; the typed reason is kept');
  A.ev('closeDr();invForm()'); await sleep(150);
  A.ev('DR.cfg.onSave({date:today(),amt:"50",tn:"'+A.ev('DB.trucks[0].num')+'",tl:"",reason:"lumper",method:"efs",who:"co",mgr:"x",num:"A2",vendor:"",notes:"",files:"[]"})'); await sleep(300);
  ok(A.ev('!!DB.inv.find(x=>x.num=="A2"&&x.truck==DB.trucks[0].id&&!x.truckT)'), 'a typed number that matches a saved truck links to it');
  A.ev('closeDr();issueForm()'); await sleep(150);
  A.ev('(()=>{const e=document.querySelector("#f_title");e.value="8136";e.dispatchEvent(new Event("input"))})()'); await sleep(50);
  ok(A.d.querySelector('#f_nco').closest('.fd').style.display !== 'none', 'new issue: a unit that is not on the site asks for the company');
  ok(/company/i.test(A.ev('DR.cfg.check({title:"8136",desc:"x",nco:""})') || ''), 'no company: refused');
  ok(A.ev('DR.cfg.check({title:"Yard gate broken",desc:"x",nco:""})') == null, 'a plain title does not need a company');
  A.ev('DR.cfg.onSave({title:"8136",desc:"no start",nco:DB.trucks[0].company,loc:"",pr:S.prio[0].id,owner:"",sched:""})'); await sleep(200);
  ok(A.ev('(()=>{const t=DB.trucks.find(y=>y.num=="8136");return !!t&&t.company==DB.trucks[0].company&&DB.issues.some(i=>i.title=="8136")})()'), 'the unit joins that company\'s truck list');
  A.ev('(()=>{const e=document.querySelector("#f_title");if(e){e.value="8136";e.dispatchEvent(new Event("input"))}})()');
  A.ev('DB.trucks=DB.trucks.filter(y=>y.num!="8136");DB.issues=DB.issues.filter(i=>i.title!="8136")');
  A.ev('DB.vend.push({id:"vk",name:"Krishna Truck",addr:"317 S Morgan Rd, Oklahoma City, OK 73128",lat:35.4601,lng:-97.6541})');
  A.ev('vnWhere("317 S Morgan Rd, Oklahoma City, OK 73128, United States").then(w=>window.__w=w)'); await sleep(100);
  ok(A.ev('JSON.stringify(window.__w)').includes('35.4601'), 'an address that matches a saved shop uses the shop\'s exact point');
  A.ev('DB.vend=DB.vend.filter(v=>v.id!="vk")');
  ok(A.ev('JSON.stringify(ownLL({lat:1,lng:2,llFor:"a"},"a"))') === '{"lat":1,"lng":2,"label":"a"}' && A.ev('ownLL({lat:1,lng:2,llFor:"a"},"b")') == null, 'a pin moved by hand is used until the address changes');
  ok(A.ev('ivAmt("$60")') === 60 && A.ev('ivAmt("$ 1,250.50")') === 1250.5 && A.ev('ivAmt("60$")') === 60 && A.ev('ivAmt("abc")') == null, 'amount works with or without $ and commas');
  A.ev('closeDr();invForm()'); await sleep(150); A.ev('(()=>{const e=document.querySelector("#f_tn");e.value="N/A";e.dispatchEvent(new Event("input"))})()'); await sleep(40);
  ok(A.d.querySelector('#f_nco').closest('.fd').style.display !== 'none' && /Which company/.test(A.d.querySelector('#f_nco').closest('.fd').textContent) && A.ev('DR.cfg.check({tn:"N/A",tl:"Broker trailer",nco:"",reason:"Brake",amt:"5",date:today(),files:"[]"})') === A.ev('t("iv_nco_need")'), 'N/A truck: the company is still asked (for the invoice), nothing is added');
  A.ev('closeDr()');
  A.ev('DB.vend.push({id:"vr",name:"Rev Shop",addr:"x"});vnDrawer(byId(DB.vend,"vr"))'); await sleep(100);
  A.ev('document.querySelector("#rv_in").value="Fast and fair price"'); A.click('[data-a=vnRev]'); await sleep(100);
  ok(A.ev('(()=>{const r=byId(DB.vend,"vr").revs;return r.length==1&&r[0].text=="Fast and fair price"&&!!r[0].by})()') && /Fast and fair price/.test(A.d.querySelector('#dr').textContent), 'a team review is posted and signed');
  A.ev('closeDr();DB.vend=DB.vend.filter(v=>v.id!="vr")');
  A.ev('(()=>{DB.vend.push({id:"vpp",name:"Fleet Pro",addr:"3781 Sullivant Ave",phone:"+16148122276",web:"https://fleetbarn.com/",desc:"Open 24/7, takes Comcheck",lat:39.37,lng:-84.28,revs:[{id:"r1",by:"Nate",at:Date.now(),text:"Ask for Mike"}]});const d=document.createElement("div");d.id="vpp";document.body.appendChild(d);VM.pp={p:{name:"Fleet Pro",note:"3781 Sullivant Ave"},ll:[39.37,-84.28],i:-1,info:{}};vnPpRender()})()');
  { const tx = A.d.querySelector('#vpp').textContent; ok(/Open 24\/7, takes Comcheck/.test(tx) && /\+16148122276/.test(tx) && /fleetbarn\.com/.test(tx) && /Ask for Mike/.test(tx), 'the map popup shows the shop\'s description, phone, website and latest review'); }
  A.ev('VM.pp=null;document.querySelector("#vpp").remove();DB.vend=DB.vend.filter(v=>v.id!="vpp")');
  A.ev('closeDr();pkForm()'); await sleep(200);
  A.ev('(()=>{const f=document.querySelector("#f_from"),t2=document.querySelector("#f_to");f.value="2026-11-25";f.dispatchEvent(new Event("change",{bubbles:true}));t2.value="2026-11-17";f.dispatchEvent(new Event("change",{bubbles:true}))})()'); await sleep(50);
  ok(A.d.querySelector('#f_to').min === '2026-11-25' && A.d.querySelector('#f_to').value === '2026-11-25', 'until cannot be before from: earlier days are blocked');
  A.ev('closeDr()');
  A.ev('DB.park.push({id:"pOw",kind:"truck",uid:DB.trucks[0].id,loc:"Yard",to:today(),status:"open"});go("parking");page()'); await sleep(150);
  ok(!!A.d.querySelector('[data-a=pkDel][data-id=pOw]'), 'the owner can delete an open parking record too');
  A.ev('DB.park=DB.park.filter(p=>p.id!="pOw")');
  A.ev('closeDr();DB.inv.push({id:"rq1",amt:75,date:today(),reason:"lumper",who:"ow",method:"cc",truck:DB.trucks[0].id,split:[]},{id:"rq2",amt:56,date:today(),reason:"other",rtxt:"x",who:"vn",method:"cc",truckT:"N/A",trailerT:"N/A",co:S.comps[S.comps.length-1].id,split:[]});go("invoices");PG.iv&&(PG.iv.per="all");A.ivReport()'); await sleep(300);
  ok(!!A.d.querySelector('#irco') && !!A.d.querySelector('#ircd'), 'report: company picker and Companies diagram button');
  A.click('#ircd'); await sleep(100);
  ok(/Companies diagram/i.test(A.d.querySelector('#irb').textContent), 'the companies diagram shows');
  A.ev('(()=>{const e=document.querySelector("#irco");e.value=e.options[1].value;e.dispatchEvent(new Event("change"))})()'); await sleep(100);
  ok(A.ev('PG.irMk().L.every(x=>(ivCoOf(x)||{}).id==PG.ir.co)') && A.ev('PG.irMk().L.length') >= 1, 'picking a company limits the report to it');
  ok(A.ev('(()=>{try{return irPdf(PG.irMk()).length>500}catch(e){return String(e)}})()') === true, 'the PDF builds with the company diagram');
  A.ev('closeMd();DB.inv=DB.inv.filter(x=>x.id!="rq1"&&x.id!="rq2")');
  A.ev('closeDr();DB.trailers.push({id:"tlv1",num:"26V149",year:"2027",model:"Cadence",plate:"1012545ST",vin:"1DW1A5327TSB99131",type:"dry",company:DB.trucks[0].company});DB.drivers.push({id:"dv1",name:"Ronrico Test",phone:"510-963-7655",duty:"on",lic:"2027-03-10"});go("trailers");page()'); await sleep(150);
  A.click('[data-a=openTrailer][data-id=tlv1]'); await sleep(250);
  { const tx = A.d.querySelector('#c').textContent; ok(A.ev('V') === 'trailer' && /Cadence/.test(tx) && /1012545ST/.test(tx) && /1DW1A5327TSB99131/.test(tx) && !!A.d.querySelector('#c [data-a=tlvEdit]') && !A.d.querySelector('#dr [name=num]'), 'a trailer row opens the trailer page (plate, VIN, model) with Edit'); }
  A.ev('trailerView("tlv1")'); await sleep(150);
  { const tx = A.d.querySelector('#dr').textContent; ok(/Cadence/.test(tx) && /1012545ST/.test(tx) && /1DW1A5327TSB99131/.test(tx) && !!A.d.querySelector('#dr [data-a=tlvEdit]') && !!A.d.querySelector('#dr [data-a=tlPage][data-id=tlv1]'), 'the trailer info panel (from a map or a search) has Edit and an Open page button'); }
  A.click('#dr [data-a=tlvEdit]'); await sleep(150); ok(!!A.d.querySelector('#dr [name=num]'), 'Edit opens the trailer form');
  A.ev('closeDr();go("drivers");page()'); await sleep(150); A.click('[data-a=openDriver2][data-id=dv1]'); await sleep(250);
  { const tx = A.d.querySelector('#c').textContent; ok(A.ev('V') === 'driver' && /510-963-7655/.test(tx) && /Mar 10, 2027/.test(tx) && !!A.d.querySelector('#c [data-a=dvEdit]'), 'a driver row opens the driver page with Edit'); }
  A.ev('driverView("dv1")'); await sleep(150);
  { const tx = A.d.querySelector('#dr').textContent; ok(/510-963-7655/.test(tx) && /Mar 10, 2027/.test(tx) && !!A.d.querySelector('#dr [data-a=dvEdit]') && !!A.d.querySelector('#dr [data-a=drPage][data-id=dv1]'), 'the driver info panel has Edit and an Open page button'); }
  A.ev('closeDr();DB.trailers=DB.trailers.filter(x=>x.id!="tlv1");DB.drivers=DB.drivers.filter(x=>x.id!="dv1")');
  A.ev('VM.pl=[{name:"Fleet Pro Truck Repair",lat:39.95,lng:-83.06,note:"3781 Sullivant Ave, Columbus, OH"}];window.__v0=DB.vend.length');
  A.ev('(async()=>{const f1=new File(["Title,Note,URL,Comment\\nFleet Pro Truck Repair,good tires,https://www.google.com/maps/place/Fleet+Pro/data=!4m2,\\nNew Shop X,,\\"https://www.google.com/maps/place/New+Shop+X/@35.1,-97.2,17z/data=!3d35.1001!4d-97.2002\\",\\n"],"Favorites.csv",{type:"text/csv"});await C.vnFile({files:[f1]});window.__done=1})().catch(e=>window.__err=String(e.stack||e))'); await sleep(4000);
  ok(A.ev('window.__done') === 1 && A.ev('DB.vend.length-window.__v0') === 2 && A.ev('(()=>{const v=DB.vend.find(v=>v.name=="Fleet Pro Truck Repair");return !!v&&v.addr=="3781 Sullivant Ave, Columbus, OH"&&/good tires/.test(v.desc)})()') && A.ev('(()=>{const v=DB.vend.find(v=>v.name=="New Shop X");return !!v&&Math.abs(v.lat-35.1001)<1e-6})()'), 'Google list import: a shop already on the map is merged (one record, info filled), a new one is added');
  A.ev('(async()=>{const f1=new File(["Title,Note,URL\\nFleet Pro Truck Repair,,\\n"],"Again.csv",{type:"text/csv"});await C.vnFile({files:[f1]});window.__d2=1})()'); await sleep(400);
  ok(A.ev('DB.vend.filter(v=>v.name=="Fleet Pro Truck Repair").length') === 1, 'importing it again does not make a second copy');
  A.ev('DB.vend=DB.vend.filter(v=>v.name!="Fleet Pro Truck Repair"&&v.name!="New Shop X");VM.pl=undefined');
  { // the whole Google Takeout .zip, read in the browser; junk is refused; big changes are saved in parts
    const zlib = require('zlib');
    const mkZip = fl => { const loc = [], cen = []; let off = 0; for (const [n, txt] of fl) { const raw = Buffer.from(txt), d = zlib.deflateRawSync(raw), nb = Buffer.from(n);
        const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nb.length, 26);
        const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nb.length, 28); c.writeUInt32LE(off, 42);
        loc.push(h, nb, d); cen.push(c, nb); off += 30 + nb.length + d.length; }
      const cb = Buffer.concat(cen), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(fl.length, 8); e.writeUInt16LE(fl.length, 10); e.writeUInt32LE(cb.length, 12); e.writeUInt32LE(off, 16);
      return Buffer.concat([...loc, cb, e]); };
    const ZIP = process.env.TAKEOUT ? fs.readFileSync(process.env.TAKEOUT) : mkZip([
      ['Takeout/Saved/Favorite places.csv', 'Title,Note,URL,Tags,Comment\n,,,,\nZed Diesel Repair,good,https://www.google.com/maps/place/Zed+Diesel+Repair/data=!4m2!3m1!1s0x86f07d0fbf54eb8d:0xeacd9acd37794ea,,\nQ Truck Service,,https://www.google.com/maps/place/Q/data=!4m2!3m1!1s0x1:0x2,,\n'],
      ['Takeout/Saved/Dont use.csv', 'Title,Note,URL,Tags,Comment\nZed Diesel Repair,Scammer,https://www.google.com/maps/place/Zed+Diesel+Repair/data=!4m2!3m1!1s0x86f07d0fbf54eb8d:0xeacd9acd37794ea,,\n'],
      ['Takeout/Saved/Saved for later.csv', 'Title,Note,URL,Tags,Comment\nSome video,,https://example.com/v,,\n'],
      ['Takeout/Maps (your places)/Saved Places.json', JSON.stringify({ type: 'FeatureCollection', features: [{ geometry: { coordinates: [-118.91, 35.27], type: 'Point' }, properties: { google_maps_url: 'http://maps.google.com/?cid=17246993119693548533', location: { address: '9205 Lilly St, Lamont, CA', name: 'RC Truck Service' } }, type: 'Feature' }] })],
      ['Takeout/Maps (your places)/Reviews.json', '{"features":[{"geometry":{"coordinates":[1,1]},"properties":{"location":{"name":"Reviewed Place"}}}]}']]);
    A.w.DecompressionStream = globalThis.DecompressionStream; A.w.Response = globalThis.Response; const B0 = A.w.Blob; A.w.Blob = globalThis.Blob;
    A.w.__zf = new globalThis.File([ZIP], 'takeout-1.zip'); A.ev('window.__v0=DB.vend.length;VM.locBusy=1');
    A.ev('(async()=>{await C.vnFile({files:[window.__zf]});window.__zd=1})().catch(e=>window.__ze=String(e.stack||e))'); await sleep(process.env.TAKEOUT ? 8000 : 800); A.w.Blob = B0;
    if (process.env.TAKEOUT) console.log('REAL', A.ev('window.__ze'), A.ev('DB.vend.length-window.__v0'), A.ev('DB.vend.filter(v=>v.loc==1).length'), A.ev('DB.vend.filter(v=>/⛔/.test(v.desc||"")).length'), A.ev('JSON.stringify(DB.vend.slice(-2))'));
    else {
      ok(A.ev('window.__zd') === 1 && A.ev('DB.vend.length-window.__v0') === 3, 'Takeout .zip: lists + starred places come in, one shop per place, web links and reviews left out');
      ok(A.ev('(()=>{const z=DB.vend.filter(v=>v.name=="Zed Diesel Repair");return z.length==1&&/⛔/.test(z[0].desc)&&/Scammer/.test(z[0].desc)&&/good/.test(z[0].desc)&&z[0].loc==1&&z[0].pid=="cid:1057459348830655722"})()'), 'a shop in two lists is one record; the “Dont use” list marks it ⛔ with both notes');
      ok(A.ev('(()=>{const r=DB.vend.find(v=>v.name=="RC Truck Service");return !!r&&Math.abs(r.lat-35.27)<1e-6&&r.addr=="9205 Lilly St, Lamont, CA"&&!r.loc})()'), 'starred places keep their exact point and address');
      A.w.__bf = new A.w.File([new Uint8Array([80, 75, 0, 0, 1, 2, 3])], 'x.bin'); A.ev('window.__vb=DB.vend.length;(async()=>{await C.vnFile({files:[window.__bf]})})()'); await sleep(200);
      ok(A.ev('DB.vend.length-window.__vb') === 0, 'a file that is not a list (binary) adds nothing');
    }
    A.ev('VM.locBusy=0;DB.vend=DB.vend.slice(0,window.__v0)');
    A.ev('for(let i=0;i<650;i++)DB.vend.push({id:"bulk"+i,name:"Bulk "+i,lat:null,lng:null,loc:2});save()'); await sleep(4000);
    { const st = await state(A); ok(st.DB.vend.filter(v => /^bulk/.test(v.id)).length === 650, 'a 650-shop change is saved (in parts), not refused'); }
    A.ev('DB.vend=DB.vend.filter(v=>!/^bulk/.test(v.id));save()'); await sleep(3000);
  }
  A.ev('closeDr();go("invoices");invForm()'); await sleep(200);
  { const lb = () => A.d.querySelector('#f_num').closest('.fd').querySelector('label').textContent; const r = A.d.querySelector('#f_reason');
    const l0 = lb(); A.d.querySelector('#f_amt').value = '95'; r.value = 'Parking'; r.dispatchEvent(new A.w.Event('input')); await sleep(200);
    ok(/Invoice number/.test(l0) && /Book parking/.test(A.d.querySelector('#dr').textContent) && A.d.querySelector('#f_paid').checked && A.d.querySelector('#f_amt').value === '95' && /Booking number/.test(A.d.querySelector('#f_bnum').closest('.fd').textContent), 'a new parking invoice opens Book parking: the booking and its payment in one form, with what was typed'); }
  A.ev('closeDr()');
  A.ev('VM.pl=[{name:"Map Only Diesel",lat:40,lng:-90,note:"1 Main St, Peoria, IL"}];DB.vend.push({id:"pkA",name:"Parking",park:1,addr:"915 Visco Dr, Nashville, TN"},{id:"shA",name:"Saved Shop A",addr:"2 Elm St"});closeDr();go("invoices");invForm()'); await sleep(250);
  { const sh = [...A.d.querySelectorAll('#ivshl option')].map(o => o.value), r = A.d.querySelector('#f_reason');
    ok(A.d.querySelector('#f_vendor').getAttribute('list') === 'ivshl' && sh.includes('Map Only Diesel') && sh.includes('Saved Shop A') && !sh.includes('Parking'), 'Shop name lists every shop (saved + Shops Map) and no parkings');
    ok(!A.d.querySelector('#f_sloc').getAttribute('list'), 'shop location (not parking) has no parking list');
    r.value = 'Parking'; r.dispatchEvent(new A.w.Event('input')); await sleep(200);
    ok(A.d.querySelector('#f_loc').getAttribute('list') === 'pklocl' && [...A.d.querySelectorAll('#pklocl option')].some(o => /Visco/.test(o.value)), 'Parking location lists the saved parkings');
    ok(A.ev('ivShopKnown("map only diesel")') === true, 'a Shops Map shop counts as known (no location asked)'); }
  A.ev('closeDr();DB.vend=DB.vend.filter(v=>v.id!="pkA"&&v.id!="shA");VM.pl=undefined');
  A.ev('(()=>{const tk=DB.trucks[0],tl={id:"tlX",num:"26V777",company:tk.company,type:"dry"};DB.trailers.push(tl);DB.park.push({id:"pkL1",kind:"truck",uid:tk.id,loc:"10401 I-10, Baytown, TX",from:"2026-11-30",to:"2026-12-04",driver:"Zahir",note:"dropped"},{id:"pkL2",kind:"trailer",uid:"tlX",loc:"10401 I-10, Baytown, TX",from:"2026-11-30",to:"2026-12-04",driver:"Zahir",note:"dropped"});closeDr();go("parking");page()})()'); await sleep(200);
  ok(A.d.querySelectorAll('#c tr.rw td[data-id=pkL1]').length > 0 && A.d.querySelectorAll('#c tr.rw td[data-id=pkL2]').length === 0 && /26V777/.test([...A.d.querySelectorAll('#c tr.rw')].find(r => r.querySelector('[data-id=pkL1]')).textContent), 'a truck and a trailer dropped together are one row (both units in it)');
  A.ev('A.pkClose({dataset:{id:"pkL1"}})'); await sleep(50);
  ok(A.ev('byId(DB.park,"pkL1").status=="closed"&&byId(DB.park,"pkL2").status=="closed"'), 'Close on that row closes the whole booking');
  A.ev('DB.park=DB.park.filter(p=>p.id!="pkL1"&&p.id!="pkL2");DB.trailers=DB.trailers.filter(y=>y.id!="tlX");page()');
  A.ev('closeDr();DB.trailers.push({id:"tlB1",num:"BRD-1",company:DB.trucks[0].company,type:"dry",model:"Wabash"});PG.tl=null;localStorage.removeItem("tf2_tlv");go("trailers");page()'); await sleep(200);
  ok(!!A.d.querySelector('[data-a=tlView][data-v=board].on') && !!A.d.querySelector('#c .grid .tc[data-a=openTrailer][data-id=tlB1]') && /Wabash/.test(A.d.querySelector('#c .tc[data-id=tlB1]').textContent), 'Trailers: Board view with a card per trailer, grouped by status');
  A.click('[data-a=tlView][data-v=table]'); await sleep(150);
  ok(!A.d.querySelector('#c .grid .tc[data-id=tlB1]') && !!A.d.querySelector('#c tr.rw td[data-id=tlB1]'), 'Table view switches back to the table');
  A.click('[data-a=tlView][data-v=board]'); await sleep(100); A.click('#c .tc[data-id=tlB1]'); await sleep(250);
  ok(A.ev('V') === 'trailer' && /BRD-1/.test(A.d.querySelector('#c').textContent) && !!A.d.querySelector('#c [data-a=tlvEdit]'), 'a board card opens the trailer page');
  A.ev('go("trailers");page();trailerView("tlB1")'); await sleep(150);
  ok(/BRD-1/.test(A.d.querySelector('#dr').textContent) && !!A.d.querySelector('#dr [data-a=tlvEdit]'), 'the trailer info panel opens with Edit');
  A.ev('closeDr();DB.trailers=DB.trailers.filter(y=>y.id!="tlB1")');
  A.ev('DB.drivers=DB.drivers.filter(d=>!/^(Zahirullah|Malyar|Clay Jayshon|Ali Driver)$/i.test(d.name));DB.inv.push({id:"ivD1",date:today(),reason:"parking",amt:10,drv:"Clay Jayshon",truck:DB.trucks[0].id});DB.park.push({id:"pkD1",kind:"truck",uid:DB.trucks[0].id,loc:"X",to:today(),driver:"Zahirullah / Malyar"});save()'); await sleep(300);
  ok(A.ev('["Clay Jayshon","Zahirullah","Malyar"].every(n=>DB.drivers.some(d=>d.name==n))') && A.ev('DB.drivers.find(d=>d.name=="Malyar").company') === A.ev('DB.trucks[0].company'), 'driver names typed in invoices and parking are added to the Drivers page (team names split, company from the truck)');
  A.ev('save()'); await sleep(200); ok(A.ev('DB.drivers.filter(d=>d.name=="Malyar").length') === 1, 'no duplicates');
  await sleep(2500); { const st = await state(A); ok(st.DB.drivers.some(d => d.name === 'Zahirullah'), 'the new drivers are saved on the server'); }
  A.ev('DB.inv=DB.inv.filter(x=>x.id!="ivD1");DB.park=DB.park.filter(p=>p.id!="pkD1");DB.drivers=DB.drivers.filter(d=>!/^(Zahirullah|Malyar|Clay Jayshon)$/.test(d.name));save()'); await sleep(200);
  A.ev('(()=>{const tk=DB.trucks[0],tl={id:"tlE",num:"27V418",company:tk.company,type:"dry"};DB.trailers.push(tl);DB.park.push({id:"pkE1",kind:"truck",uid:tk.id,grp:"gE1",loc:"1601 N 39th St, Tampa, FL 33605",from:"2026-11-30",to:"2026-12-02",driver:"Demetrious Lewis",bnum:"A1"},{id:"pkE2",kind:"trailer",uid:"tlE",grp:"gE1",loc:"1601 N 39th St, Tampa, FL 33605",from:"2026-11-30",to:"2026-12-02",driver:"Demetrious Lewis",bnum:"A1"},{id:"pkE3",kind:"truck",uid:tk.id,grp:"gE2",loc:"1601 N 39th St, Tampa, FL 33605",from:"2026-12-02",to:"2026-12-03",driver:"Demetrious Lewis",bnum:"A2"},{id:"pkE4",kind:"trailer",uid:"tlE",grp:"gE2",loc:"1601 N 39th St, Tampa, FL 33605",from:"2026-12-02",to:"2026-12-03",driver:"Demetrious Lewis",bnum:"A2"});closeDr();go("parking");page()})()'); await sleep(200);
  { const rows = [...A.d.querySelectorAll('#c tr.rw')].filter(r => /27V418/.test(r.textContent)); ok(rows.length === 1 && /Nov 30, 2026/.test(rows[0].textContent) && /Dec 3, 2026/.test(rows[0].textContent) && /extended ×1/.test(rows[0].textContent), 'an extension is one row: first day → last day, marked extended'); }
  A.ev('pkView("pkE1")'); await sleep(100); ok(/Booking history/.test(A.d.querySelector('#dr').textContent) && /A1/.test(A.d.querySelector('#dr').textContent) && /A2/.test(A.d.querySelector('#dr').textContent), 'the panel lists each booking of the stay');
  A.ev('closeDr();A.pkClose({dataset:{id:"pkE1"}})'); await sleep(50); ok(A.ev('["pkE1","pkE2","pkE3","pkE4"].every(i=>byId(DB.park,i).status=="closed")'), 'Close closes the whole stay');
  A.ev('DB.park=DB.park.filter(p=>!/^pkE/.test(p.id));DB.trailers=DB.trailers.filter(y=>y.id!="tlE");page()');
  const ptData = `(()=>{const t=DB.trucks[0],t2=DB.trucks[1];t.tg="-1007001";if(t2)t2.tg="-1007002";const wk=ptWeek(today()),pw=ptAdd(wk,-7);PG.ptw={wk,at:Date.now(),data:{weeks:{[wk]:{[t.id]:{done:today(),by:"Andrew",n:2,sentAt:Math.floor(Date.now()/1000),rem:[today()],remAt:{[today()]:"09:30"}},...(t2?{[t2.id]:{rem:[ptAdd(wk,1),ptAdd(wk,2)]}}:{})},[pw]:t2?{[t2.id]:{rem:[pw]}}:{}},groups:[{chat:"-1007001",title:"RAWDEAL 8136 Clay",truck:t.id,tags:[{id:"77",u:"clayj",n:"Clay"}],members:[{id:"77",u:"clayj",n:"Clay",c:3,med:2}]},{chat:"-1009",title:"Mystery group",tags:[],members:[]}]}};S.ptiTrig="pti ok"})()`;
  // the PTI section: three pages
  ok(A.ev('NAVS.find(g=>g[0]=="g_pti")[1].map(x=>x[0]).join()') === 'pti,ptigrp,ptirep', 'PTI has its own section: Resources, Groups, Report');
  A.ev('closeDr();go("ptirep")'); A.ev(ptData); A.ev('page()'); await sleep(200);
  { const tx = A.d.querySelector('#c').textContent; ok(/SENT — 1 \/ 2/.test(tx) && /NOT SENT — 1 \/ 2/.test(tx) && /accepted by Andrew/.test(tx) && /Missed last week too/.test(tx) && /9:30 AM/.test(tx) && /By company/.test(tx) && /50%/.test(tx), 'Report (this week): sent / not sent, sent at, reminder times, by company, done %'); }
  A.click('[data-a=rpPer][data-v="4w"]'); await sleep(150);
  { const tx = A.d.querySelector('#c').textContent; ok(A.d.querySelectorAll('#c table tr th').length >= 6 && /✔/.test(tx) && /✘/.test(tx), 'Report (4 weeks): a unit × week table'); }
  A.ev('closeDr();go("ptigrp")'); A.ev(ptData); A.ev('page()'); await sleep(200);
  { const tx = A.d.querySelector('#c').textContent; ok(/RAWDEAL 8136 Clay/.test(tx) && /@clayj/.test(tx) && /Mystery group/.test(tx) && /Without a group/.test(tx) && !!A.d.querySelector('[data-a=pgEdit][data-c2="-1009"]'), 'Groups: each group with company, unit, driver tag, bot; units without a group'); }
  // more than one company: a bar per company, its groups, then its units without a group; the whole section folds
  // (nothing is awaited between adding the test company and the last check: every 15 s the page fetches the server's state and puts it over
  // changes that were not saved, and a pull landing in a wait would remove the test company and fail the run at random)
  A.ev('(()=>{try{localStorage.removeItem("tf2_fold_ptg")}catch(e){}if(!S.comps.some(c=>c.id=="cZ"))S.comps.push({id:"cZ",n:"Zed Carriers",c:"#22c55e"});DB.trucks.push({id:"tzz",num:"9990",company:"cZ"});page()})()');
  { const bar = () => [...A.d.querySelectorAll('#c .pgt tr.cogh')].find(b => /Zed Carriers/.test(b.textContent)), chip = () => !!A.d.querySelector('#c .pgt .pgz [data-a=openTruck2][data-id="tzz"]');
    ok(A.d.querySelectorAll('#c .pgt tr.cogh').length >= 2 && !!bar() && /0 groups · 1 without a group/.test(bar().textContent) && chip() && A.d.querySelectorAll('#c .pgt tr.rw').length >= 1 && A.d.querySelectorAll('#c .pgt th').length === 6, 'Groups, more than one company: a bar per company (groups · without a group), its units without a group under it, no Company column');
    A.click('#c .pgt tr.cogh[data-k="cZ"]');
    ok(!chip() && /Zed Carriers/.test(bar().textContent) && /cZ/.test(A.ev('String(localStorage.getItem("tf2_fold_ptg")||"")')), 'the bar folds the company’s units without a group away, and the fold is remembered');
    A.click('#c .pgt tr.cogh[data-k="cZ"]');
    ok(chip(), 'and unfolds them again');
    A.ev('PG.pgq="9990";page()');
    ok(!A.d.querySelector('#c .pgt tr.cogh') && /No group for this unit/.test(A.d.querySelector('#pgqa').textContent) && /Zed Carriers/.test(A.d.querySelector('#pgqa').textContent), 'searching: the plain list and the answer “No group for this unit” with the company');
    A.ev('PG.pgq="";DB.trucks=DB.trucks.filter(x=>x.id!="tzz");S.comps=S.comps.filter(c=>c.id!="cZ");try{localStorage.removeItem("tf2_fold_ptg")}catch(e){}page()'); await sleep(100); }
  A.click('[data-a=pgEdit][data-c2="-1007001"]'); await sleep(150);
  ok(!!A.d.querySelector('#f_drv') && !!A.d.querySelector('[data-a=pgPick][data-v="@clayj"]'), 'Edit a group: driver tag (or pick from the people seen), site name, truck');
  A.click('[data-a=pgPick][data-v="@clayj"]'); ok(A.d.querySelector('#f_drv').value === '@clayj', 'tapping a person fills the tag');
  A.ev('closeDr();go("pti")'); A.ev(ptData); A.ev('PCFG().stickers=[{file:"f1",mime:"video/mp4",name:"a.mp4",cap:"How to"}];page()'); await sleep(200);
  ok(!!A.d.querySelector('#c .prvt') && A.d.querySelector('.prcap').textContent === 'How to' && A.d.querySelectorAll('textarea[data-c=prDay]').length === 7 && A.d.querySelectorAll('select[data-c=prDayStk]').length === 7 && /Sunday/.test(A.d.querySelector('#c').textContent) && !!A.d.querySelector('[data-a=stkAdd]') && !!A.d.querySelector('input[data-c=prTag][value=end]') && !!A.d.querySelector('#prv_g'), 'Resources: the PTI stickers (video + caption) on top, a message for Monday…Saturday, tag position, preview');
  A.ev('(()=>{const e=document.querySelector("textarea[data-c=prDay][data-d=\'3\']");e.value="@x good day";e.dispatchEvent(new Event("change",{bubbles:true}))})()'); await sleep(50);
  ok(A.ev('PCFG().days[3].text') === '@x good day', 'a day message is saved');
  A.ev('(()=>{const e=document.querySelector("select[data-c=prDayStk][data-d=\'2\']");e.value=PCFG().stickers[0].id;e.dispatchEvent(new Event("change",{bubbles:true}))})()'); await sleep(100);
  ok(A.ev('PCFG().days[2].stk') === A.ev('PCFG().stickers[0].id') && A.d.querySelectorAll('#c .prvt').length === 1 && !A.d.querySelector('#c video'), 'Monday picks Sticker 1 (only its name shows under the day, not the video again)');
  A.ev('PCFG().stickers[0].files.push({file:"f2",mime:"image/png",name:"b.png"},{file:"f3",mime:"video/mp4",name:"c.mp4"});page()'); await sleep(100);
  ok(A.d.querySelectorAll('.prstk[data-i="0"] [data-a=prRmFile]').length === 3 && /3 files/.test(A.d.querySelector('.prstk[data-i="0"]').textContent), 'a sticker can hold several videos / photos (sent as one album), each removable');
  A.click('.prstk[data-i="0"] [data-a=prRmFile][data-f="1"]'); await sleep(100); ok(A.ev('PCFG().stickers[0].files.map(f=>f.file).join()') === 'f1,f3', 'removing one keeps the others');
  A.ev('PCFG().stickers[0].files=[PCFG().stickers[0].files[0]];page()');
  A.click('[data-a=stkAdd]'); await sleep(150);
  A.ev('PCFG().stickers[1].cap="Second";page()'); await sleep(100);
  ok(!A.d.querySelector('textarea[data-c=prCap]') && A.d.querySelectorAll('.prcap').length === 2 && /Second/.test(A.d.querySelectorAll('.prcap')[1].textContent), 'captions show as text that fits the card (no small scrolling box)');
  A.click('.prstk[data-i="0"] .prvt'); await sleep(100); ok(!!A.d.querySelector('#md video[data-f="f1"]'), 'a video on a card is only a tile (nothing downloads); it plays when opened'); A.ev('closeMd()');
  A.click('.prcap[data-i="1"]'); await sleep(100);
  ok(!!A.d.querySelector('#md #prcap_ta') && A.d.querySelector('#md #prcap_ta').value === 'Second', 'tapping a caption opens it big, editable');
  A.ev('document.querySelector("#prcap_ta").value="Second, fixed"'); A.click('#md [data-a=prCapSave]'); await sleep(100);
  ok(A.ev('PCFG().stickers[1].cap') === 'Second, fixed' && !A.d.querySelector('#md #prcap_ta'), 'Save keeps the fixed text and closes');
  A.ev('PCFG().stickers[1].cap="Second";page()'); await sleep(50);
  ok(!A.d.querySelector('[data-a=prMv]') && A.d.querySelectorAll('.prstk .prgrip').length === 2, 'stickers have a ⠿ drag handle instead of up / down');
  A.ev(`(()=>{const ev=(n,el)=>el.dispatchEvent(new Event(n,{bubbles:true,cancelable:true}));const c=document.querySelectorAll(".prstk");ev("mousedown",c[1].querySelector(".prgrip"));ev("dragstart",c[1]);ev("dragover",c[0]);ev("drop",c[0]);ev("dragend",c[0])})()`); await sleep(100);
  ok(A.ev('PCFG().stickers[0].cap') === 'Second' && A.ev('PCFG().stickers[1].cap') === 'How to', 'dragging sticker 2 onto sticker 1 swaps their places');
  A.ev('PCFG().stickers.reverse();page()');
  ok(A.ev('PCFG().stickers.length') === 2 && !A.ev('PCFG().stickers[1].file') && !!A.d.querySelector('[data-a=prRep][data-i="1"]'), 'Add sticker makes a text sticker at once (a video / photo can be added to it)');
  // the plan follows the company chosen at the top
  A.ev('PCFG().days={2:{stk:PCFG().stickers[0].id}};PCFG().co={};page()'); await sleep(80);
  A.ev('window.__cc=curCo;curCo=()=>S.comps[0].id;page()'); await sleep(100);
  ok(/as All companies/.test(A.d.querySelector('#c').textContent) && /only/i.test(A.d.querySelector('#c .note').textContent), 'with a company chosen, the days show “as All companies” until changed');
  A.ev('(()=>{const e=document.querySelector("textarea[data-c=prDay][data-d=\'4\']");e.value="Company text";e.dispatchEvent(new Event("change",{bubbles:true}))})()'); await sleep(100);
  ok(A.ev('PCFG().co[S.comps[0].id].days[4].text') === 'Company text' && !A.ev('(PCFG().days[4]||{}).text') && !!A.d.querySelector('[data-a=prDayAll][data-d="4"]'), 'a change made while a company is chosen is that company’s own (All companies unchanged), with ↺ to go back');
  A.click('[data-a=prDayAll][data-d="4"]'); await sleep(80); ok(!A.ev('(PCFG().co||{})[S.comps[0].id]'), '↺ brings the day back to All companies');
  A.ev('curCo=window.__cc;page()'); await sleep(50);
  // the PTI group's company topics; the groups page can add / remove the bot; the report PDF
  A.ev('S.tg.ptiGrp="-100500";ptS().data.topics=[{id:"77",name:"TURAN"}];ptS().data.coTopic={};page()'); await sleep(80);
  ok(!!A.d.querySelector('select[data-c=ptTopic]') && !!A.d.querySelector('input[data-c=ptTopicL]'), 'the PTI group card has a topic for each company (pick, or paste a link)');
  A.ev('closeDr();go("ptigrp")'); A.ev(ptData); A.ev('ptS().data.bot="topgfleet_bot";page()'); await sleep(150);
  ok(!!A.d.querySelector('a[href="https://t.me/topgfleet_bot?startgroup=true"]'), 'PTI Groups: Add the bot to a group (opens Telegram to pick a group)');
  A.click('[data-a=pgEdit][data-c2="-1007001"]'); await sleep(120); ok(!!A.d.querySelector('[data-a=pgLeave]'), 'Edit a group: Remove the bot from this group'); A.ev('closeDr()');
  A.ev('closeDr();go("ptirep")'); A.ev(ptData); A.ev('window.__pdf=null;window.__sb=saveBlob;saveBlob=(n,b)=>{window.__pdf={n,len:b.length,head:String.fromCharCode(...b.slice(0,8))}};A.rpPdf()'); await sleep(400); A.ev('saveBlob=window.__sb');   // the report may wait for the facts of the week from the server first
  ok(A.ev('window.__pdf&&window.__pdf.head') === '%PDF-1.4' && A.ev('window.__pdf.len') > 2000, 'Report → Download PDF makes a real PDF (like the invoice report)');
  A.ev('go("profile");PG.pft="int";page()'); await sleep(150); ok(/pti ok/.test((A.d.querySelector('.sftw') || {}).textContent || '') && !A.d.querySelector('#c input[data-c=ptTrig]'), 'Profile → Integrations: the PTI trigger word is listed with the other Telegram words');
  A.click('[data-a=tgWords]'); await sleep(120); ok(!!A.d.querySelector('#md input[data-c=ptTrig]') && A.d.querySelector('#md input[data-c=ptTrig]').value === 'pti ok' && !!A.d.querySelector('#md input[data-c=dvTrig]') && !!A.d.querySelector('#md input[data-c=pmTrig]'), 'Change words: one window with the PTI, DVIR and mileage words'); A.ev('closeMd()');
  A.ev('DB.trucks.forEach(t=>delete t.tg);PG.ptw=null;S.ptiTrig="";S.ptiCfg={};save()');
  // PM Service: manual (no Samsara) / auto (Samsara), company by company, GOOD / URGENT / OVERDUE
  A.ev(`(()=>{closeDr();const co=DB.trucks[0].company,T=[{id:"pmA",num:"PMA",company:co,miles:"100000"},{id:"pmB",num:"PMB",company:co,miles:"122500"},{id:"pmC",num:"PMC",company:co,miles:"130000",tsid:"sam1"}];DB.trucks.push(...T);DB.plans=DB.plans.filter(p=>!p.pm);
   DB.plans.push({id:"pm0",truck:T[0].id,name:"PM service",pm:1,everyMi:25000,lastMi:90000,lastDate:"2026-11-01"},{id:"pm1",truck:T[1].id,name:"PM service",pm:1,everyMi:25000,lastMi:100000,lastDate:"2026-10-01"},{id:"pm2",truck:T[2].id,name:"PM service",pm:1,everyMi:25000,lastMi:100000,lastDate:"2026-09-01"});go("pm");PG.pm=null;page()})()`); await sleep(200);
  { const tx = A.d.querySelector('#c').textContent; ok(/Without Samsara/.test(tx) && /With Samsara/.test(tx) && !!A.d.querySelector('.pmco') && /OK/.test(tx) && /Due soon/.test(tx), 'PM Service: “Without / With Samsara” tabs, company header rows, OK / Due soon badges'); }
  ok(A.ev('pmRow(byId(DB.trucks,"pmA")).st') === 'ok' && A.ev('pmRow(byId(DB.trucks,"pmB")).st') === 'urg' && A.ev('pmRow(byId(DB.trucks,"pmC")).st') === 'over' && A.ev('pmRow(byId(DB.trucks,"pmB")).left') === 2500, 'next PM = last + 25,000; ≤3,000 left = URGENT, past it = OVERDUE');
  A.click('[data-a=pmTab][data-v=auto]'); await sleep(120); ok(/Overdue/.test(A.d.querySelector('#c').textContent) && A.d.querySelectorAll('.pmt tr.rw').length === 1, 'Auto PM: the Samsara truck, Overdue');
  A.click('[data-a=pmTab][data-v=manual]'); await sleep(80);
  A.ev('pmForm("pmB")'); await sleep(120); ok(!!A.d.querySelector('#f_cur') && !!A.d.querySelector('#f_last') && A.d.querySelector('#f_date').value === A.ev('today()') && A.d.querySelector('#f_int').value === '25000', 'PM form (manual): current mileage, PM mileage, PM date (today, editable), interval 25,000');
  A.ev('(()=>{const o={cur:"123000",last:"123000",date:"2026-12-01",int:"25000",note:"oil + filters"};if(!DR.cfg.check(o))DR.cfg.onSave(o)})()'); await sleep(80);
  ok(A.ev('pmRow(byId(DB.trucks,"pmB")).st') === 'ok' && A.ev('byId(DB.trucks,"pmB").miles') === '123000' && A.ev('pmPlan(byId(DB.trucks,"pmB")).lastDate') === '2026-12-01', 'saving a PM: the truck is GOOD again, the mileage and date kept');
  await sleep(1500); { const st2 = await state(A); const pp = st2.DB.plans.find(p => p.truck === 'pmB' && p.pm); ok(pp && pp.note === 'oil + filters', 'the PM note is saved on the server'); }
  A.ev('pmForm("pmB")'); await sleep(120); ok(A.d.querySelector('#f_note').value === 'oil + filters', 'the note is still there when the form is opened again'); A.ev('closeDr()');
  // Auto truck: mileage "from truck dash" — the difference to Samsara is asked once, then the dash mileage grows with Samsara
  A.ev('pmForm("pmC")'); await sleep(120); ok(!!A.d.querySelector('#dr select[name=src]') && A.d.querySelector('#pm_dash').classList.contains('hide'), 'Auto PM form: Samsara / truck dash choice');
  A.ev('(()=>{const o={src:"dash",dash:"",last:"100000",date:"2026-12-01",int:"25000",note:""};window.__chk=DR.cfg.check(o)})()'); ok(!!A.ev('window.__chk'), 'truck dash chosen the first time: the dash mileage is asked');
  A.ev('(()=>{const o={src:"dash",dash:"980000",last:"960000",date:"2026-12-01",int:"25000",note:""};if(!DR.cfg.check(o))DR.cfg.onSave(o)})()'); await sleep(80);
  ok(A.ev('pmRow(byId(DB.trucks,"pmC")).cur') === 980000 && A.ev('pmPlan(byId(DB.trucks,"pmC")).off') === 850000 && A.ev('pmRow(byId(DB.trucks,"pmC")).left') === 5000, 'dash 980,000 vs Samsara 130,000 → counted on 980,000');
  A.ev('byId(DB.trucks,"pmC").miles="130005"'); ok(A.ev('pmRow(byId(DB.trucks,"pmC")).cur') === 980005, 'Samsara +5 mi → the dash mileage +5 too');
  A.ev('pmForm("pmC")'); await sleep(120); ok(A.d.querySelector('#pm_dre').classList.contains('hide') && /980,005/.test(A.d.querySelector('#dr').textContent), 'second time: not asked again, the dash mileage shown');
  A.ev('(()=>{const o={src:"dash",dash:"",last:"960000",date:"2026-12-01",int:"25000",note:""};ok=!DR.cfg.check(o);if(ok)DR.cfg.onSave(o)})()'); await sleep(80); ok(A.ev('pmPlan(byId(DB.trucks,"pmC")).off') === 850000, 'saved again without the dash mileage: the difference stays');
  A.ev('pmPlan(byId(DB.trucks,"pmC")).src="samsara"'); A.ev('pmForm("pmC")'); await sleep(120); ok(!A.d.querySelector('#f_cur') && /Samsara/.test(A.d.querySelector('#dr').textContent), 'PM form (auto): no current mileage field (it comes from Samsara)'); A.ev('closeDr()');
  A.ev('window.__sb=saveBlob;saveBlob=(n,b)=>{window.__pm={n,head:String.fromCharCode(...b.slice(0,8)),len:b.length}};A.pmPdf();saveBlob=window.__sb'); ok(A.ev('window.__pm.head') === '%PDF-1.4' && A.ev('window.__pm.len') > 1500, 'PM report PDF');
  // the PM exports run from a click, where DB holds every company: they must follow the company picked at the top, like the page does
  { A.ev('(()=>{S.comps.push({id:"cQ",n:"Quick Haul LLC",c:"#14b8a6"});const st=DB.trucks[0].status;for(let i=0;i<3;i++){DB.trucks.push({id:"pq"+i,num:"Q-"+(i+1),company:"cQ",status:st,miles:String(300000+i*1000),tsid:"q"+i,miAt:"2026-12-22"});DB.plans.push({id:"plpq"+i,truck:"pq"+i,name:"PM service",pm:1,everyMi:25000,lastMi:String(300000+i*1000-24000),lastDate:"2026-11-01"})}})()');
    const other = A.ev('byId(DB.trucks,"pmA").num'), has = (t, num) => new RegExp('\\(' + String(num).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\) Tj').test(t);
    const grab = () => { A.ev('window.__pms=[];window.__sb=saveBlob;saveBlob=(n,b)=>{window.__pms.push({n,t:Array.from(b).map(c=>String.fromCharCode(c)).join("")})};A.pmPdf();saveBlob=window.__sb'); return A.ev('window.__pms[0]'); };
    const csv = () => { A.ev('window.__csv="";window.__dl="";window.__RB=Blob;window.Blob=function(p,o){window.__csv=p.join("");return new window.__RB(p,o)};URL.createObjectURL=()=>"blob:x";URL.revokeObjectURL=()=>{};window.__clk=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){window.__dl=this.download};A.pmCsv();HTMLAnchorElement.prototype.click=window.__clk;window.Blob=window.__RB'); return { name: A.ev('window.__dl'), rows: A.ev('window.__csv').replace(/^\ufeff/, '').split('\n').slice(1).filter(Boolean) }; };
    const bulk = () => { A.ev('A.pmBulk()'); const n = A.d.querySelectorAll('#md .pmbt tr[data-id]').length; A.ev('closeMd()'); return n; };
    A.ev('localStorage.setItem("tf_cur","all")'); const pAll = grab(), cAll = csv(), bAll = bulk();
    ok(/All companies/.test(pAll.t) && /^PM-report-all-/.test(pAll.n) && has(pAll.t, 'Q-1') && has(pAll.t, other), 'all companies picked: the PM report has them all (overview first)');
    ok(cAll.rows.length > 3 && cAll.rows.some(r => r.startsWith('"Quick Haul LLC"')) && cAll.rows.some(r => !r.startsWith('"Quick Haul LLC"')) && /^PM_all_/.test(cAll.name) && bAll > 3, 'all companies picked: the PM CSV and the bulk window list every truck');
    A.ev('localStorage.setItem("tf_cur","cQ")'); const pOne = grab(), cOne = csv(), bOne = bulk();
    ok(!/All companies/.test(pOne.t) && /Quick Haul LLC/.test(pOne.t) && has(pOne.t, 'Q-1') && has(pOne.t, 'Q-3') && !has(pOne.t, other) && /^PM-report-Quick_Haul_LLC-/.test(pOne.n), 'one company picked at the top: the PM report is only that company (no overview page, the name says which)');
    ok(has(pOne.t, '300,000') && !/NaN/.test(pOne.t) && /GOOD|URGENT|OVERDUE/.test(pOne.t), 'the table rows are drawn after the first cell (the mileage is in the PDF, no NaN colours)');
    ok(cOne.rows.length === 3 && cOne.rows.every(r => r.startsWith('"Quick Haul LLC"')) && /^PM_Quick_Haul_LLC_/.test(cOne.name), 'one company picked: the PM CSV has only its 3 trucks');
    ok(bOne === 3, 'one company picked: "Enter last PM for many trucks" lists only its 3 trucks (' + bOne + ')');
    // the PDF writer takes the short colour form too (a "#555" used to become NaN and the viewer dropped the rest of the page)
    const pdfx = A.ev('(()=>{const d=PDFDoc(612,792);d.page();d.y=700;d.text("x",50,9,{c:"#555"});d.rect(10,10,5,5,"#abc");d.text("y",50,9,{c:"nonsense"});return Array.from(d.bytes("f")).map(c=>String.fromCharCode(c)).join("")})()');
    ok(/0\.333 0\.333 0\.333 rg/.test(pdfx) && /0\.667 0\.733 0\.800 rg/.test(pdfx) && !/NaN/.test(pdfx), 'PDF colours: "#555" and "#abc" are read, and a bad colour never writes NaN');
    // a team (several companies) picked at the top: the report is those companies, named after the team
    A.ev('window.__tm=S.teams;S.comps.push({id:"cZ",n:"Zed Haul",c:"#ef4444"});DB.trucks.push({id:"pz0",num:"Z-1",company:"cZ",status:DB.trucks[0].status,miles:"1000",tsid:"z0"});S.teams=[{id:"tmQ",n:"Team Q",cos:["cQ",byId(DB.trucks,"pmA").company]}]');
    A.ev('localStorage.setItem("tf_cur","t:tmQ")'); const pTeam = grab();
    ok(A.ev('curSel()') === 't:tmQ' && /^PM-report-Team_Q-/.test(pTeam.n) && /\(Team Q\) Tj/.test(pTeam.t) && has(pTeam.t, 'Q-1') && has(pTeam.t, other) && !has(pTeam.t, 'Z-1'), 'a team picked at the top: the PM report is the team’s companies, named after the team (' + pTeam.n + ')');
    A.ev('localStorage.setItem("tf_cur","cQ")');
    // the Trucks report and the Maintenance report are opened by a click too: same rule
    A.ev('DB.svc.push({id:"svq",truck:"pq0",date:today(),plan:"oil change",vendor:"Qv",cost:"10"},{id:"svo",truck:"pmA",date:today(),plan:"belt swap",vendor:"Ov",cost:"20"})');
    const trRows = () => { A.ev('A.trReport()'); const n = A.d.querySelectorAll('#md table tr').length - 1, seg = Array.from(A.d.querySelectorAll('#md [data-a=trRpScope]')).map(e => e.textContent.trim()).join('|'); A.ev('closeMd()'); return { n, seg }; };
    const mtRows = () => { A.ev('A.mtReport()'); const tx = A.d.querySelector('#mrb').textContent, opts = A.d.querySelectorAll('#mr_t option').length; A.ev('closeMd()'); return { tx, opts }; };
    A.ev('localStorage.setItem("tf_cur","all")'); const tAll = trRows(), mAll = mtRows();
    A.ev('localStorage.setItem("tf_cur","cQ")'); const tOne = trRows(), mOne = mtRows();
    ok(tAll.n > 3 && /oil change/.test(mAll.tx) && /belt swap/.test(mAll.tx) && mAll.opts > 4, 'all companies picked: the Trucks report and the Maintenance report show every company');
    ok(tOne.n === 3 && tOne.seg === 'On the board · 3|All trucks · 3', 'one company picked: the Trucks report lists only its trucks and counts only them (' + tOne.n + ' ' + tOne.seg + ')');
    ok(/oil change/.test(mOne.tx) && !/belt swap/.test(mOne.tx) && mOne.opts === 4, 'one company picked: the Maintenance report has only its records and its trucks in the list (' + mOne.opts + ' options)');
    A.ev('localStorage.setItem("tf_cur","all");S.teams=window.__tm;DB.svc=DB.svc.filter(x=>x.id!="svq"&&x.id!="svo");DB.trucks=DB.trucks.filter(x=>!/^p[qz]/.test(x.id)||x.id=="pmA"||x.id=="pmB"||x.id=="pmC");DB.plans=DB.plans.filter(x=>!/^plpq/.test(x.id));S.comps=S.comps.filter(c=>c.id!="cQ"&&c.id!="cZ")'); }
  A.ev('go("pmres");page()'); await sleep(150); ok(!A.d.querySelector('#c input[data-c=pmTrig]') && !!A.d.querySelector('#c [data-a=tgWords]') && !!A.d.querySelector('[data-a=stkAdd]') && !!A.d.querySelector('[data-a=pmNow]'), 'PM Resources: stickers, the mileage keyword (changed in the words window), Send now');
  A.click('[data-a=pmNow]'); await sleep(80); ok(!!A.d.querySelector('#md input[name=sn_aud][value=manual]') && !!A.d.querySelector('#md input[name=sn_aud][value=due]'), 'Send now (PM): to the manual trucks / PM due / all'); A.ev('closeMd()');
  A.ev('go("pti");page()'); await sleep(100); A.click('[data-a=ptNow]'); await sleep(80);
  ok(!!A.d.querySelector('#md #sn_stk option[value="@today"]') && !!A.d.querySelector('#md input[name=sn_aud][value=not]') && !!A.d.querySelector('#md input[name=sn_aud][value=done]'), 'Send now (PTI): today’s plan or any sticker; to those who did not send / all / those who sent'); A.ev('closeMd()');
  A.ev('DB.plans=DB.plans.filter(p=>!p.pm);DB.trucks=DB.trucks.filter(t=>!/^pm[ABC]$/.test(t.id));save()');
  // who closed it
  A.ev('closeDr();DB.issues.push({id:"icl",title:"X1",desc:"d",status:"open",pr:S.prio[0].id,created:Date.now()});go("issues");page()'); await sleep(150);
  A.click('[data-a=toggleIssue][data-id=icl]'); await sleep(150);
  ok(A.ev('(()=>{const i=byId(DB.issues,"icl");return i.status=="closed"&&!!i.closedBy&&!!i.closedAt})()'), 'closing an issue records who closed it');
  A.ev('PG.fl="closed";page()'); await sleep(100);
  ok(/Closed by/.test(A.d.querySelector('#c, main, body').textContent), 'the closed list says who closed it');
  A.click('[data-a=toggleIssue][data-id=icl]'); await sleep(100); ok(A.ev('!byId(DB.issues,"icl").closedBy'), 'reopening clears it');
  A.ev('DB.issues=DB.issues.filter(i=>i.id!="icl");PG.fl="open"');
  // parking: truck + trailer + booking number, like the invoice; a new unit asks for its company
  A.ev('pkForm()'); await sleep(150);
  ok(!!A.d.querySelector('#f_tn') && !!A.d.querySelector('#f_tl') && /Booking number/.test(A.d.querySelector('#f_bnum').closest('.fd').textContent) && A.d.querySelector('#f_nco').closest('.fd').style.display === 'none', 'parking asks for the truck, the trailer and the booking number');
  A.ev('(()=>{const e=document.querySelector("#f_tn");e.value="5512";e.dispatchEvent(new Event("input"))})()'); await sleep(60);
  ok(A.d.querySelector('#f_nco').closest('.fd').style.display !== 'none', 'parking: a unit that is not on the site asks for the company');
  ok(/company/i.test(A.ev('DR.cfg.check({tn:"5512",tl:"N/A",nco:"",loc:"Yard",bnum:"B1",to:today()})') || ''), 'no company: refused, nothing added');
  ok(A.ev('DR.cfg.check({tn:"N/A",tl:"n/a",nco:"",loc:"Yard",bnum:"B1",to:today()})') === A.ev('t("pk_need_unit")') && A.ev('DR.cfg.check({tn:"",tl:"",nco:"",loc:"Yard",bnum:"B1",to:today()})') === A.ev('t("pk_need_unit")'), 'no unit: refused');
  ok(A.ev('!DB.trucks.some(y=>y.num=="5512")'), 'a refused form leaves no truck behind');
  A.ev('(()=>{const o={tn:"5512",tl:"26V149",nco:DB.trucks[0].company,loc:"Yard 1",bnum:"PPIVX39H",to:today(),from:today()};if(!DR.cfg.check(o))DR.cfg.onSave(o)})()'); await sleep(150);
  ok(A.ev('(()=>{const t=DB.trucks.find(y=>y.num=="5512"),l=DB.trailers.find(y=>y.num=="26V149");const a=DB.park.find(p=>p.uid==t.id),b=l&&DB.park.find(p=>p.uid==l.id);return !!t&&t.company==DB.trucks[0].company&&!!a&&!!b&&a.grp==b.grp&&a.bnum=="PPIVX39H"&&b.bnum=="PPIVX39H"&&l.company==t.company})()'), 'parking saved for the truck and the trailer together with the booking number; new units join that company');
  A.ev('(()=>{const t=DB.trucks.find(y=>y.num=="5512"),p=DB.park.find(p=>p.uid==t.id);closeDr();pkForm(p.id)})()'); await sleep(150);
  ok(A.d.querySelector('#f_tn').value === '5512' && A.d.querySelector('#f_tl').value === '26V149' && A.d.querySelector('#f_bnum').value === 'PPIVX39H', 'opening the booking shows both units and the booking number');
  A.ev('(()=>{closeDr();const t=DB.trucks.find(y=>y.num=="5512"),p=DB.park.find(p=>p.uid==t.id);go("parking");page();document.querySelector("[data-a=pkOpen][data-id=\'"+p.id+"\']").dispatchEvent(new MouseEvent("click",{bubbles:true}))})()'); await sleep(200);
  { const tx = A.d.querySelector('#dr').textContent; ok(/5512/.test(tx) && /26V149/.test(tx) && /PPIVX39H/.test(tx) && /Yard 1/.test(tx) && !!A.d.querySelector('#dr [data-a=pkvEdit]') && !A.d.querySelector('#dr #f_tn'), 'a parking row opens its info panel (both units, booking number) with Edit'); }
  A.click('#dr [data-a=pkvEdit]'); await sleep(150); ok(!!A.d.querySelector('#dr #f_tn'), 'Edit opens the parking form');
  A.ev('closeDr();DR.pkId=DB.park.find(p=>p.bnum=="PPIVX39H").id;A.pkToggle()'); await sleep(100);
  ok(A.ev('DB.park.filter(p=>p.bnum=="PPIVX39H").every(p=>p.status=="closed")'), 'closing the booking closes the truck and the trailer together');
  A.ev('(()=>{const l=DB.trailers.find(y=>y.num=="26V149");DB.park=DB.park.filter(p=>p.uid!=l.id);DB.trailers=DB.trailers.filter(y=>y!==l)})()');
  A.ev('(()=>{const t=DB.trucks.find(y=>y.num=="5512");DB.park=DB.park.filter(p=>p.uid!=t.id);DB.trucks=DB.trucks.filter(y=>y!==t);closeDr()})()');
  A.ev('DB.trucks=DB.trucks.filter(y=>y.num!="7788");DB.inv=DB.inv.filter(x=>!["A1","A2","A3"].includes(x.num));DB.vend=DB.vend.filter(v=>v.id!="vx");S.hideF={tr:["plate","cab","owner"],tl:["ins","notes"]};closeDr();save()'); await sleep(300);
  A.ev('S.hideF={tr:["plate","cab","owner"],tl:["ins","notes"]};save();go("trucks");PG.tr.view="board";page()'); await sleep(150); A.click('.tc[data-id=t1]'); await sleep(250);
  ok(A.ev('V') === 'truck' && A.ev('TRK') === 't1', 'a truck card opens the truck page');
  A.ev('go("trucks");PG.tr.view="board";page();truckView("t1")'); await sleep(200);
  ok(!!dr().querySelector('[data-a=tpOpen]') && !dr().querySelector('[data-a=tpHist]') && !!dr().querySelector('[data-a=tpEdit]'), 'panel buttons: edit and open page (the page itself carries the history)');
  A.click('#dr [data-a=tvIns][data-v=unc]'); await sleep(200);
  ok(A.ev('byId(DB.trucks,"t1").ins') === 'unc' && dr().querySelector('[data-a=tvIns].on').dataset.v === 'unc', 'insurance can be set from the panel');
  A.click('#dr [data-a=tpEdit]'); await sleep(200);
  ok(!!dr().querySelector('[name=num]') && !dr().querySelector('[data-a=drDel]'), 'edit form has no Delete button any more');
  A.ev('closeDr()');

  // ---- truck page ----
  A.ev('TRK="t1";go("truck")'); await sleep(300);
  ok(A.w.location.pathname === '/fleet/t1', 'page lives at /fleet/<id>');
  const c = () => A.d.querySelector('#c').textContent;
  ok(/Truck 1965 \(C\)/.test(c()) && /Telegram PTI/.test(c()) && /Mileage history/.test(c()) && /Truck history/.test(c()) && /Maintenance plans/.test(c()), 'truck page has every section');
  ok(A.d.querySelector('.nv.on') && A.d.querySelector('.nv.on').dataset.v === 'trucks', 'sidebar keeps Trucks highlighted');
  ok(!!A.d.querySelector('#tpm [data-a=tpDel]') && !!A.d.querySelector('#tpm [data-a=rsQr]') && !!A.d.querySelector('#tpm [data-a=tpEdit]'), '"…" menu holds Edit, Roadside QR and Delete');
  const r0 = await realFetch(base + '/fleet/t1'); ok(r0.status === 200 && /<html/i.test(await r0.text()), 'server serves /fleet/<id>');
  const A2 = await openPage('/fleet/t1'); ok(A2.ev('V') === 'truck' || A2.ev('S.in') === false, 'opening /fleet/<id> directly routes to the truck page');

  // ---- mileage history ----
  A.click('[data-a=umOpen]'); await sleep(150); A.d.querySelector('#um_v').value = '1200'; A.d.querySelector('#um_s').click(); await sleep(1500);
  let st = await state(A); let t1 = st.DB.trucks.find(x => x.id === 't1');
  ok(t1.miles === '1200' && Array.isArray(t1.mh) && t1.mh.length === 2 && t1.mh[0].mi === 1200 && t1.mh[0].src === 'manual' && t1.mh[1].mi === 529, 'update mileage keeps the old reading and saves to the server');
  A.ev('openTruck("t1")'); await sleep(150); A.d.querySelector('#dr [name=miles]').value = '1500'; A.click('#dr [data-a=drSave]'); await sleep(1500);
  st = await state(A); t1 = st.DB.trucks.find(x => x.id === 't1'); ok(t1.miles === '1500' && t1.mh.length === 3 && t1.mh[0].src === 'edit', 'changing miles in the form adds a reading');
  ok(/1,500/.test(c()) && A.d.querySelectorAll('.tpt2 tr').length === 4, 'mileage history table lists every reading');

  // ---- service log ----
  A.click('[data-a=lsOpen]'); await sleep(150);
  ok(A.d.querySelector('#ls_ty').value === 'p:p1', 'log service offers the truck\'s plans');
  A.d.querySelector('#ls_mi').value = '1800'; A.d.querySelector('#ls_c').value = '250'; A.d.querySelector('#ls_v').value = 'EZ truck repair';
  A.d.querySelector('.mdl').dispatchEvent(new A.w.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })); await sleep(1500);
  st = await state(A); t1 = st.DB.trucks.find(x => x.id === 't1');
  ok(st.DB.svc.length === 1 && st.DB.svc[0].plan === 'Oil change' && st.DB.svc[0].cost === '250', 'Ctrl+Enter saves the service record');
  ok(st.DB.plans[0].lastMi === '1800' && !!st.DB.plans[0].lastDate && t1.miles === '1800' && t1.mh[0].src === 'service', 'service updates the plan and the mileage');
  ok(/EZ truck repair/.test(c()) && /\$250\.00/.test(c()), 'truck history shows the service');
  A.click('[data-a=lsOpen]'); await sleep(150); A.ev('(()=>{const s=document.querySelector("#ls_ty");s.value="";s.onchange()})()'); A.d.querySelector('#ls_s').click(); await sleep(100);
  ok(!!A.d.querySelector('.mdl') && /note/i.test(A.d.querySelector('#ts').textContent), 'empty note-only service is refused'); A.ev('closeMd()');
  A.ev('DB.inv.push({id:"iv1",truck:"t1",trailer:"",amt:300,reason:"truck",date:"2026-11-18",who:"co",method:"cc",desc:"truck hood repair",split:[]});refresh()'); await sleep(300);
  ok(/truck hood repair/.test(c()) && !!A.d.querySelector('#tph [data-a=thOpen][data-key^="inv:iv1"]'), 'invoices of the truck appear in its history');
  A.click('#tph [data-a=thOpen][data-key^="inv:iv1"]'); await sleep(200);
  ok(!!A.d.querySelector('#dr [data-a=sfOpenInv][data-id=iv1]'), 'a click opens it on the right, with the link to the invoice'); A.ev('closeDr()');

  // ---- maintenance groups ----
  A.ev('go("maintenance")'); await sleep(300);
  ok(A.d.querySelectorAll('.mtg').length === 4 && /No service on record/.test(c()) && /Up to date/.test(c()), 'maintenance shows the four Falcon groups');
  ok(/Set a starting point for 1 truck/.test(c()), 'truck without a plan is listed under No service on record');
  A.click('[data-a=mtStart]'); await sleep(150);
  A.d.querySelector('[data-ms=d][data-id=t2]').value = '2026-10-01'; A.d.querySelector('[data-ms=m][data-id=t2]').value = '400000'; A.d.querySelector('#ms_s').click(); await sleep(1500);
  st = await state(A); const p2 = st.DB.plans.find(p => p.truck === 't2');
  ok(p2 && p2.lastMi === '400000' && p2.lastDate === '2026-10-01' && +p2.everyMi > 0, 'starting point creates a PM plan with the last service');
  ok(!/Set a starting point/.test(c()), 'nothing left without a starting point');

  // ---- roadside QR ----
  A.ev('DB.docs.push({id:"d1",kind:"truck",uid:"t1",type:"reg",title:"Registration",exp:"2027-01-01",vis:true,files:[]},{id:"d2",kind:"truck",uid:"t1",type:"other",title:"Private",vis:false,files:[]});refresh()'); await sleep(300);
  const up = await new Promise(z => { const buf = Buffer.from('%PDF-1.4\n%t\n'); const rq = http.request({ port, method: 'POST', path: '/api/files', headers: { Host: 'localhost:' + port, 'X-Requested-With': 'tf', 'Content-Type': 'application/pdf', 'Content-Length': buf.length, 'X-Filename': 'reg.pdf', Cookie: A.jar.v } }, res => { let b = ''; res.on('data', d => b += d); res.on('end', () => z(JSON.parse(b))); }); rq.end(buf); });
  const up2 = await new Promise(z => { const buf = Buffer.from('%PDF-1.4\n%x\n'); const rq = http.request({ port, method: 'POST', path: '/api/files', headers: { Host: 'localhost:' + port, 'X-Requested-With': 'tf', 'Content-Type': 'application/pdf', 'Content-Length': buf.length, 'X-Filename': 'other.pdf', Cookie: A.jar.v } }, res => { let b = ''; res.on('data', d => b += d); res.on('end', () => z(JSON.parse(b))); }); rq.end(buf); });
  A.ev(`byId(DB.docs,"d1").files=[{id:${JSON.stringify(up.id)},name:"reg.pdf",type:"application/pdf"}];refresh()`); await sleep(300);
  A.ev('TRK="t1";go("truck")'); await sleep(300);
  A.click('#tpm [data-a=rsQr]'); await sleep(1500);
  const tok = A.ev('byId(DB.trucks,"t1").rsTok');
  ok(/^[A-Za-z0-9_-]{32}$/.test(tok || '') && !!A.d.querySelector('.rsq svg path'), 'roadside QR makes a secret link and draws the code');
  ok(A.d.querySelector('#rs_u').value.endsWith('/r/' + tok), 'the link points at /r/<token>');
  let r = await realFetch(base + '/api/roadside/' + tok); let j = await r.json();
  ok(r.status === 200 && j.unit.num === '1965' && j.unit.vin === '3AKJHHDR2NSNA6660' && j.docs.length === 1 && j.docs[0].files[0].id === up.id, 'roadside API (no login) shows the truck and only its visible documents');
  ok(!JSON.stringify(j).includes('Cruz') && !JSON.stringify(j).includes('rsTok'), 'roadside API does not leak the owner or the token');
  r = await realFetch(base + '/api/roadside/' + tok + '/f/' + up.id); ok(r.status === 200 && r.headers.get('content-type') === 'application/pdf', 'its document file opens without login');
  r = await realFetch(base + '/api/roadside/' + tok + '/f/' + up2.id); ok(r.status === 404, 'any other file is refused');
  r = await realFetch(base + '/api/roadside/' + 'x'.repeat(32)); ok(r.status === 404, 'a wrong token gets nothing');
  r = await realFetch(base + '/api/roadside/short'); ok(r.status === 404, 'a short token gets nothing');
  const R = await openPage('/r/' + tok); await sleep(600);
  ok(/Truck 1965/.test(R.d.body.textContent) && /Registration/.test(R.d.body.textContent) && !!R.d.querySelector(`a[href*="/api/roadside/${tok}/f/"]`) && !R.d.querySelector('#lpw'), 'the /r/<token> page shows the documents without a login');
  const Rb = await openPage('/r/' + 'y'.repeat(32)); await sleep(600); ok(/no longer works/.test(Rb.d.body.textContent), 'a dead roadside link says so');
  A.click('[data-a=rsNew]'); await sleep(150); A.d.querySelector('#askY').click(); await sleep(1500);
  const tok2 = A.ev('byId(DB.trucks,"t1").rsTok'); r = await realFetch(base + '/api/roadside/' + tok);
  ok(tok2 !== tok && r.status === 404, 'making a new link kills the old QR'); A.ev('closeMd()');

  // ---- Telegram: one-click link through the bot ----
  r = await A.w.fetch('/api/tg/truck-link', { method: 'POST', headers: { 'X-Requested-With': 'tf', 'Content-Type': 'application/json' }, body: JSON.stringify({ truck: 't1' }) }); j = await r.json();
  ok(r.status === 200 && /^T[A-Z0-9]{10}$/.test(j.code) && j.link === 'https://t.me/testbot?startgroup=' + j.code, 'truck link code issued');
  const hook = (text, chat, type) => new Promise(z => { const data = JSON.stringify({ update_id: 1, message: { text, chat: { id: chat, type }, from: { id: 999 } } }); const rq = http.request({ port, method: 'POST', path: '/tg/hook', headers: { Host: 'localhost:' + port, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), 'X-Telegram-Bot-Api-Secret-Token': 'hooksecret-hooksecret-1234567890' } }, res => { res.resume(); res.on('end', () => z(res.statusCode)); }); rq.end(data); });
  SENT.length = 0; await hook('/start@testbot TWRONGCODE1', -100555, 'supergroup'); await sleep(300); ok(SENT.filter(x => x.m === 'sendMessage').length === 0, 'a wrong code in a group gets no reply');
  await hook('/start@testbot ' + j.code, -100777, 'supergroup'); await sleep(400);
  st = await state(A); ok(st.DB.trucks.find(x => x.id === 't1').tg === '-100777', 'adding the bot with the link connects the truck to that group');
  ok(!SENT.some(x => x.m === 'sendMessage' && String(x.b.chat_id) === '-100777'), 'nothing is written in the group (the PTI page shows it is connected)');
  SENT.length = 0; await hook('/start@testbot ' + j.code, -100888, 'supergroup'); await sleep(300);
  st = await state(A); ok(st.DB.trucks.find(x => x.id === 't1').tg === '-100777' && SENT.length === 0, 'the link works only once');
  A.ev('pullRemote(true)'); await sleep(900); A.ev('page()'); await sleep(200);
  ok(/Connected/.test(c()) && !!A.d.querySelector('[data-a=tgDisc]'), 'truck page shows the group as connected');
  // a member restricted to another company cannot link this truck
  await A.w.fetch('/api/sync', { method: 'POST', headers: { 'X-Requested-With': 'tf', 'Content-Type': 'application/json' }, body: JSON.stringify({ kv: { comps: [{ id: 'cX', n: 'X', c: '#111111' }, ...A.ev('JSON.stringify(S.comps)') && JSON.parse(A.ev('JSON.stringify(S.comps)'))] } }) });
  await A.w.fetch('/api/users', { method: 'POST', headers: { 'X-Requested-With': 'tf', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Cora', username: 'cora', email: 'cora@example.com', role: 'member', password: 'Purple-Anchor-42', companies: ['cX'] }) });
  const M = await openPage(); setv(M, '#lem', 'cora@example.com'); setv(M, '#lpw', 'Purple-Anchor-42'); M.click('[data-a=login]'); await sleep(1100);
  r = await M.w.fetch('/api/tg/truck-link', { method: 'POST', headers: { 'X-Requested-With': 'tf', 'Content-Type': 'application/json' }, body: JSON.stringify({ truck: 't1' }) });
  ok(r.status === 403 || r.status === 404, 'member of another company cannot link the truck (' + r.status + ')');

  // ---- delete lives in the "…" menu ----
  A.ev('TRK="t2";go("truck")'); await sleep(300); A.click('#tpm [data-a=tpDel]'); await sleep(150); A.d.querySelector('#askY').click(); await sleep(1500);
  st = await state(A); ok(!st.DB.trucks.some(x => x.id === 't2') && !st.DB.plans.some(p => p.truck === 't2') && A.ev('V') === 'trucks', 'delete from the menu removes the truck and its plans');
  A.ev('TRK="gone1";go("truck")'); await sleep(200); ok(/not found/.test(c()), 'a missing truck shows a clear message');
  // ---- page size: automatic on wide screens, user size up to 150% ----
  ok(/--uz:1\.36/.test(A.d.querySelector('style').textContent) && /html\{zoom:var\(--uz\)\}/.test(A.d.querySelector('style').textContent), 'automatic page size rules are in place');
  r = await A.w.fetch('/api/me', { method: 'PATCH', headers: { 'X-Requested-With': 'tf', 'Content-Type': 'application/json' }, body: JSON.stringify({ prefs: { sz: { fz: 100, mz: 140, pz: 150 } } }) }); j = await r.json();
  ok(r.status === 200 && j.user.prefs.sz.pz === 150 && j.user.prefs.sz.mz === 140, 'page and menu size can go up to 150%');
  await A.w.fetch('/api/me', { method: 'PATCH', headers: { 'X-Requested-With': 'tf', 'Content-Type': 'application/json' }, body: JSON.stringify({ prefs: { sz: { fz: 100, mz: 100, pz: 100 } } }) });
  // ---- vendors: full-page map, floating search, collapsible list, links to invoices ----
  A.ev('DB.vend.push({id:"vA",name:"EZ Truck Repair",addr:"Joliet, IL",lat:41.5,lng:-88.1});DB.inv.push({id:"ivV",truck:"t1",trailer:"",amt:99,reason:"truck",date:"2026-11-19",who:"co",method:"cc",desc:"brakes",vendor:"EZ Truck Repair",split:[]});refresh()'); await sleep(300);
  A.ev('go("vendors")'); await sleep(400);
  ok(!!A.d.querySelector('#c > #vpage.vnP') && !!A.d.querySelector('#vpage > #vbox') && !!A.d.querySelector('#vpage > .vnTop #vmq') && !!A.d.querySelector('#vpage > .vnAct') && !A.d.querySelector('[data-a=addVendor]'), 'vendors page: map fills the page, search and buttons float on it');
  const sideBefore = A.d.querySelector('#vpage').classList.contains('side'); A.click('#vhandle'); await sleep(100);
  ok(A.d.querySelector('#vpage').classList.contains('side') !== sideBefore && A.ev('ld("tf_vnside",null)') === !sideBefore, 'the list slides in and out and the choice is remembered');
  ok(!!A.d.querySelector('#vplist [data-a=vnInv][data-id=vA]') && !!A.d.querySelector('#vplist [data-a=vnShow][data-id=vA]'), 'each vendor has Show on the map and Its invoices');
  A.click('#vplist [data-a=vnInv][data-id=vA]'); await sleep(300);
  ok(A.ev('V') === 'invoices' && A.d.querySelectorAll('.ivt tr.rw').length === 1 && /brakes/.test(A.d.querySelector('.ivt').textContent), 'Its invoices opens the invoices of that vendor');
  ok(/View/.test(A.d.querySelector('.ivt [data-a=ivView]').textContent) && !!A.d.querySelector('.ivt .vnd'), 'invoice table: labelled View button, vendor kept to two lines');
  // ---- invoices: the server writes who added a new invoice ----
  await A.w.fetch('/api/sync', { method: 'POST', headers: { 'X-Requested-With': 'tf', 'Content-Type': 'application/json' }, body: JSON.stringify({ upserts: [{ c: 'inv', id: 'ivNoBy', d: { truck: 't1', amt: 5, reason: 'truck', method: 'cc', who: 'co', date: '2026-11-21' } }] }) });
  st = await state(A); const nb = st.DB.inv.find(x => x.id === 'ivNoBy'); ok(nb && nb.by && /^\d{4}-\d\d-\d\d$/.test(nb.byAt), 'a new invoice always gets Added by (' + (nb && nb.by) + ')');
  await A.w.fetch('/api/sync', { method: 'POST', headers: { 'X-Requested-With': 'tf', 'Content-Type': 'application/json' }, body: JSON.stringify({ upserts: [{ c: 'inv', id: 'ivNoBy', d: { truck: 't1', amt: 6, reason: 'truck', method: 'cc', who: 'co', date: '2026-11-21', by: 'Someone', byAt: '2026-01-01' } }] }) });
  st = await state(A); ok(st.DB.inv.find(x => x.id === 'ivNoBy').by === 'Someone', 'editing keeps the original author');
  // languages still complete for the new screens
  for (const lg of ['uz', 'ru']) { A.ev(`S.lang="${lg}";TRK="t1";go("truck")`); await sleep(200); ok(!/\b(tp_|tv_|mh_|ls_|th_|tg_|rs_|mt_|um_)[a-z0-9]+\b/.test(A.d.querySelector('#c').textContent), lg + ': no missing translations on the truck page'); }
  A.ev('S.lang="en"');

  // ---- Book parking: unit words, number matching, a unit parked elsewhere, End + Undo, Extend ----
  A.ev('closeDr();closeMd();DB.trucks.push({id:"tW1",num:"Unit 128",company:DB.trucks[0].company,status:S.stat[0].id});DB.trailers.push({id:"lW1",num:"27V123",company:DB.trucks[0].company,type:"dry"})');
  ok(A.ev('uCands(DB.trucks,"128").map(x=>x.id).join()') === 'tW1', '"128" finds "Unit 128"');
  ok(/did you mean Unit 128/i.test(A.ev('unitWords("128 left the trailer",DB.trucks)') || ''), 'words in the unit number are refused, with the unit it means');
  ok(A.ev('unitWords("Unit 128",DB.trucks)') === null && A.ev('unitWords("27V 123",DB.trailers)') === null, 'a real unit name and a spaced number are fine');
  A.ev('DB.park.push({id:"pW1",kind:"trailer",uid:"lW1",loc:"7399 Graham Rd",from:today(),to:"2099-01-01",grp:"gW1"})');
  A.ev('pkForm()'); await sleep(150);
  A.ev('(()=>{const o={what:"trailer",tn:"",tl:"27V123",nco:"",loc:"100 Other St",bnum:"B9",from:today(),to:"2099-01-05"};if(!DR.cfg.check(o))DR.cfg.onSave(o)})()'); await sleep(150);
  ok(/Already parked/.test(A.d.querySelector('#md').textContent) && /7399 Graham Rd/.test(A.d.querySelector('#md').textContent), 'a unit booked somewhere else is asked about before saving');
  A.click('#pkcE'); await sleep(200);
  ok(A.ev('byId(DB.park,"pW1").status') === 'closed' && A.ev('DB.park.some(p=>p.uid=="lW1"&&p.loc=="100 Other St"&&p.status!="closed")'), 'ending the old booking and saving the new one');
  { const pid2 = A.ev('DB.park.find(p=>p.uid=="lW1"&&p.loc=="100 Other St").id');
    A.ev('A.pkClose({dataset:{id:"' + pid2 + '"}})'); await sleep(50); ok(A.ev('byId(DB.park,"' + pid2 + '").status') === 'closed' && !!A.d.querySelector('#ts [data-a=tsUndo]'), 'End closes it at once, with Undo');
    A.click('#ts [data-a=tsUndo]'); await sleep(50); ok(A.ev('byId(DB.park,"' + pid2 + '").status') !== 'closed', 'Undo brings it back');
    A.ev('A.pkExt({dataset:{id:"' + pid2 + '"}})'); await sleep(150);
    ok(A.d.querySelector('#f_tl').value === '27V123' && A.d.querySelector('#f_from').value === '2099-01-05' && A.d.querySelector('#f_to').value === '' && A.d.querySelector('#f_paid').checked, 'Extend: same unit and place, starts when the booking ends, asks the new date and the payment'); }
  A.ev('closeDr();DB.park=DB.park.filter(p=>p.uid!="lW1");DB.trucks=DB.trucks.filter(x=>x.id!="tW1");DB.trailers=DB.trailers.filter(x=>x.id!="lW1")');

  console.log(errs.length ? `\n${errs.length} FAILED of ${n}` : `\nALL ${n} V5 CHECKS PASSED`);
  srv.close(); await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(errs.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
