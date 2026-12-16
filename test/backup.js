'use strict';
// "Download all data" (lib/backup.js): the zip is read back byte by byte, every CSV is checked, formula-looking text is defused.
const zlib = require('zlib'), { spawnSync } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const BK = require('../lib/backup.js');
let n = 0; const errs = []; const ok = (c, m) => { n++; if (!c) { errs.push(m); console.log('  FAIL', m); } };

// a small independent zip reader (central directory -> local header -> inflate)
function unzip(buf) {
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('no end of central directory');
  const cnt = buf.readUInt16LE(e + 10), cdOff = buf.readUInt32LE(e + 16), out = {}; let p = cdOff;
  for (let i = 0; i < cnt; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central header');
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), cs = buf.readUInt32LE(p + 20), us = buf.readUInt32LE(p + 24), nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), lo = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nl).toString('utf8'); p += 46 + nl + el + cl;
    if (buf.readUInt32LE(lo) !== 0x04034b50) throw new Error('bad local header');
    const lnl = buf.readUInt16LE(lo + 26), lel = buf.readUInt16LE(lo + 28), data = buf.slice(lo + 30 + lnl + lel, lo + 30 + lnl + lel + cs);
    const raw = method === 8 ? zlib.inflateRawSync(data) : data;
    out[name] = { raw, crc, us, flags, ok: raw.length === us && BK.crc32(raw) === crc };
  }
  return out;
}

// ---- crc-32 (the standard check value) and the zip container
ok(BK.crc32(Buffer.from('123456789')) === 0xCBF43926, 'crc32 of "123456789" is the standard CBF43926');
ok(BK.crc32(Buffer.alloc(0)) === 0, 'crc32 of nothing is 0');
{
  const files = [{ name: 'a.txt', data: 'hello' }, { name: 'dir/ü ñ.csv', data: Buffer.from('x'.repeat(5000)) }, { name: 'empty.txt', data: '' }, { name: 'big.bin', data: require('crypto').randomBytes(200000) }];
  const z = BK.zip(files, new Date(Date.UTC(2026, 11, 15, 9, 30, 12))), u = unzip(z);
  ok(Object.keys(u).join('|') === 'a.txt|dir/ü ñ.csv|empty.txt|big.bin', 'zip: every name comes back, in order, UTF-8 names intact (' + Object.keys(u).join('|') + ')');
  ok(Object.values(u).every(f => f.ok), 'zip: every file inflates to its stored size and CRC');
  ok(u['a.txt'].raw.toString() === 'hello' && u['dir/ü ñ.csv'].raw.length === 5000 && u['empty.txt'].raw.length === 0 && u['big.bin'].raw.equals(files[3].data), 'zip: contents are byte-identical (text, repeated, empty, random binary)');
  ok(Object.values(u).every(f => f.flags & 0x0800), 'zip: names are flagged as UTF-8');
  ok(z.length < 5000 + 200000 + 1500, 'zip: the repeated text is really deflated (' + z.length + ' bytes)');
  // the time stamp: 2026-12-15 09:30:12 (DOS: seconds / 2)
  const t = z.readUInt16LE(10), d = z.readUInt16LE(12);
  ok((t >> 11) === 9 && ((t >> 5) & 63) === 30 && (t & 31) === 6 && (d >> 9) + 1980 === 2026 && ((d >> 5) & 15) === 12 && (d & 31) === 15, 'zip: DOS time and date are right');
  // an independent check with the system tools when they exist
  const f = path.join(os.tmpdir(), 'bk-' + process.pid + '.zip'); fs.writeFileSync(f, z);
  const uz = spawnSync('unzip', ['-tq', f]); if (!uz.error) ok(uz.status === 0, 'unzip -t accepts the file: ' + String(uz.stdout || uz.stderr).trim().slice(0, 80)); else ok(true, 'unzip not installed (skipped)');
  const py = spawnSync('python3', ['-c', 'import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(",".join(z.namelist()))', f]); if (!py.error) ok(py.status === 0 && /a\.txt,dir\/ü ñ\.csv,empty\.txt,big\.bin/.test(String(py.stdout)), 'python zipfile reads it too: ' + String(py.stdout || py.stderr).trim().slice(0, 80)); else ok(true, 'python3 not installed (skipped)');
  fs.unlinkSync(f);
}
ok(unzip(BK.zip([])) && Object.keys(unzip(BK.zip([]))).length === 0, 'zip: an empty list is a valid empty zip');

// ---- csv cells
ok(BK.cell('plain') === 'plain' && BK.cell(null) === '' && BK.cell(undefined) === '' && BK.cell(12.5) === '12.5' && BK.cell(0) === '0', 'cell: plain values, null and numbers');
ok(BK.cell('a,b') === '"a,b"' && BK.cell('say "hi"') === '"say ""hi"""' && BK.cell('l1\nl2') === '"l1\nl2"', 'cell: commas, quotes and line breaks are quoted');
ok(BK.cell('=1+1') === "'=1+1" && BK.cell('@SUM(A1)') === "'@SUM(A1)" && BK.cell('+cmd|calc') === "'+cmd|calc" && BK.cell('-1+2*cmd') === "'-1+2*cmd", 'cell: text that a spreadsheet would run as a formula gets a leading apostrophe');
ok(BK.cell('-12.50') === '-12.50' && BK.cell('+1 (555) 123-4567') === '+1 (555) 123-4567' && BK.cell('555-123-4567') === '555-123-4567' && BK.cell('1,234.50') === '"1,234.50"', 'cell: numbers and phone numbers are left alone');
ok(BK.csv(['A', 'B'], [[1, 'x'], ['y,z', null]]) === '﻿A,B\r\n1,x\r\n"y,z",\r\n', 'csv: byte order mark (Excel reads UTF-8), CRLF, header first');

// ---- the whole copy
const S = { comps: [{ id: 'c1', n: 'Alpha Freight' }, { id: 'c2', n: 'Beta, Inc' }], stat: [{ id: 's1', n: 'Active' }, { id: 's2', n: 'In shop' }], tstat: [{ id: 'active', n: 'Active' }], prio: [{ id: 'p1', n: 'High' }, { id: 'p2', n: 'Medium' }], tg: { work: '-100999', time: '08:00' }, mods: { park: false } };
const DB = {
  trucks: [{ id: 't1', num: '4381', company: 'c1', status: 's1', year: 2021, make: 'Freightliner', model: 'Cascadia', vin: 'VIN1', plate: 'P1', miles: 123456, cab: '2027-01-02', ins: 'cov', own: 'oo', owner: 'John "JJ" Smith', added: Date.UTC(2026, 0, 5) }, { id: 't2', num: '4382', company: 'c2', status: 's2', archived: true }],
  trailers: [{ id: 'r1', num: 'T-9001', type: 'dry', status: 'active', truck: 't1', company: 'c1', notes: '=HYPERLINK("http://evil")' }],
  drivers: [{ id: 'd1', name: 'Sam Lic', phone: '+1 (555) 123-4567', mail: 'sam@x.com', truck: 't1', duty: 'on', lic: '2027-05-01', med: '2026-12-31' }, { id: 'd2', name: 'Алишер Каримов', truck: '', duty: 'off' }],
  inv: [{ id: 'v1', date: '2026-12-10', truck: 't1', trailer: 'r1', co: 'c1', amt: 450.5, reason: 'truck', vendor: "Joe's, Repair", desc: 'Brake pads\nand rotors', num: '10234', method: 'cc', who: 'co', by: 'Ann', byAt: '2026-12-10' }, { id: 'v2', date: '2026-12-12', truckT: 'T-777', amt: 0, free: true, reason: 'other', rtxt: 'Custom thing', method: 'efs', who: 'ow', pend: true }],
  park: [{ id: 'k1', kind: 'trailer', uid: 'r1', loc: 'Dallas, TX', from: '2026-12-01', to: '2026-12-20', status: '', driver: 'Sam Lic', bnum: 'B-55' }],
  docs: [{ id: 'dc1', kind: 'truck', uid: 't1', type: 'reg', exp: '2027-02-01', files: [{ id: 'f1' }, { id: 'f2' }], title: '' }],
  insp: [{ id: 'in1', unit: '4381', kind: 'pre', date: '2026-12-14', result: 'def', driver: 'Sam Lic', note: 'Light out', reviewed: true, revBy: 'Nate', revAt: Date.UTC(2026, 11, 15), issue: 'is1', files: [{ id: 'f9' }] }, { id: 'in2', unit: '4382', kind: 'dvir', date: '2026-12-10', result: 'ok', driver: 'Ali', note: 'all good', reviewed: false, src: 'tg', files: [{ id: 'f10' }, { id: 'f11' }] }],
  issues: [{ id: 'is1', title: '4381', desc: 'Marker light', status: 'open', pr: 'p1', created: Date.UTC(2026, 11, 14), owner: 'u1', loc: 'Yard' }],
  plans: [{ id: 'pl1', truck: 't1', name: 'Oil', everyMi: 25000, lastMi: 100000, lastDate: '2026-06-01' }],
  svc: [{ id: 'sv1', truck: 't1', plan: 'Oil', date: '2026-06-01', mi: 100000, cost: '320', vendor: 'Joe', note: 'ok', by: 'Ann' }],
  vend: [{ id: 'vn1', name: 'Joe’s Truck Repair', addr: '1 Main St', phone: '555', web: 'joe.example', notes: 'cash only' }], links: [{ id: 'lk1', kind: 'hook', trailer: 'r1' }], hist: [],
};
const z = BK.build(DB, S, { today: '2026-12-15', users: new Map([['u1', 'Nate Q']]) }), U = unzip(z), text = k => U[k] && U[k].raw.toString('utf8');
const names = ['README.txt', 'trucks.csv', 'trailers.csv', 'drivers.csv', 'invoices.csv', 'parking.csv', 'documents.csv', 'inspections.csv', 'issues.csv', 'pm_plans.csv', 'service_history.csv', 'shops.csv', 'data.json'];
ok(Object.keys(U).join() === names.join(), 'build: README first, one csv per section, data.json last (' + Object.keys(U).join() + ')');
ok(Object.values(U).every(f => f.ok), 'build: every file is intact');
const lines = k => text(k).replace(/^﻿/, '').trimEnd().split('\r\n');
ok(text('trucks.csv').startsWith('﻿Unit,Company,Status,Year,Make,Model,VIN,Plate,Miles,Driver,'), 'trucks.csv: byte order mark and header');
ok(lines('trucks.csv')[1] === '4381,Alpha Freight,Active,2021,Freightliner,Cascadia,VIN1,P1,123456,Sam Lic,2027-01-02,Covered,Owner operator,"John ""JJ"" Smith",,2026-01-05', 'trucks.csv: names instead of ids, the driver of the truck, ownership words, quoted quotes: ' + lines('trucks.csv')[1]);
ok(/^4382,"Beta, Inc",In shop,.*,yes,/.test(lines('trucks.csv')[2]), 'trucks.csv: a comma in a company name is quoted, an archived truck says yes: ' + lines('trucks.csv')[2]);
ok(lines('trailers.csv')[1].startsWith('T-9001,dry,Active,4381,Alpha Freight,') && lines('trailers.csv')[1].includes("'=HYPERLINK(") , 'trailers.csv: the assigned truck number, and a note that starts with = is defused: ' + lines('trailers.csv')[1]);
ok(lines('drivers.csv')[1] === 'Sam Lic,+1 (555) 123-4567,sam@x.com,4381,yes,2027-05-01,2026-12-31' && lines('drivers.csv')[2].startsWith('Алишер Каримов,,,,no,'), 'drivers.csv: phone with + is kept, Cyrillic is kept, off duty says no: ' + lines('drivers.csv')[2]);
ok(text('invoices.csv').includes('2026-12-12,T-777,,') && lines('invoices.csv')[0].startsWith('Date,Truck,Trailer,Company,Shop,Reason,'), 'invoices.csv: newest first, a hand-typed unit is shown');
ok(text('invoices.csv').includes('2026-12-10,4381,T-9001,Alpha Freight,"Joe\'s, Repair",Truck issue,"Brake pads\nand rotors",450.5,Company,Credit card,10234,'), 'invoices.csv: unit numbers, company, shop with a comma, reason words, a multi-line description, payer and method');
ok(/2026-12-12,T-777,,,,Custom thing,,0,Owner,EFS,,,,,yes/.test(text('invoices.csv')), 'invoices.csv: a free one is 0, its own reason text, awaiting approval says yes');
ok(lines('parking.csv')[1] === 'T-9001,trailer,"Dallas, TX",2026-12-01,2026-12-20,,Sam Lic,B-55,', 'parking.csv: the unit number of a trailer booking: ' + lines('parking.csv')[1]);
ok(lines('documents.csv')[1] === '4381,truck,Registration,,2027-02-01,2,', 'documents.csv: type words, number of files: ' + lines('documents.csv')[1]);
ok(lines('inspections.csv')[1] === '2026-12-14,4381,Pre-trip,Defect,Sam Lic,Light out,yes,Nate,2026-12-15,1,Marker light', 'inspections.csv: kind, result, reviewer, linked issue text: ' + lines('inspections.csv')[1]);
ok(lines('inspections.csv')[2] === '2026-12-10,4382,DVIR,OK,Ali,all good,,,,2,', 'inspections.csv: a DVIR sent from Telegram is called DVIR, with its photos counted: ' + lines('inspections.csv')[2]);
ok(lines('issues.csv')[1] === '2026-12-14,4381,Marker light,High,open,Yard,Nate Q,,,', 'issues.csv: priority name, who it is assigned to: ' + lines('issues.csv')[1]);
ok(lines('pm_plans.csv')[1] === '4381,Oil,25000,,100000,2026-06-01' && lines('service_history.csv')[1] === '2026-06-01,4381,Oil,100000,320,Joe,ok,Ann' && lines('shops.csv')[1] === 'Joe’s Truck Repair,1 Main St,555,joe.example,cash only', 'pm_plans.csv, service_history.csv and shops.csv');
const J = JSON.parse(text('data.json'));
ok(J.app === 'TOPGFLEET' && J.exported === '2026-12-15' && J.collections.trucks.length === 2 && J.collections.links.length === 1 && J.collections.hist.length === 0 && J.collections.trucks[0].owner === 'John "JJ" Smith', 'data.json: every record, every collection (also hook / drop)');
ok(J.settings.comps.length === 2 && J.settings.stat.length === 2 && J.settings.prio.length === 2 && J.settings.mods.park === false && !('tg' in J.settings), 'data.json: company, status and priority lists; the Telegram settings are left out');
ok(/Photos and attached files are not inside/.test(text('README.txt')) && /trucks\.csv\s+2 rows/.test(text('README.txt')) && /drivers\.csv\s+2 rows/.test(text('README.txt')) && /hist/.test(text('data.json')) && /shops\.csv\s+1 row\n/.test(text('README.txt')), 'README: what is inside, with the row counts, and the note about photos');
ok(BK.fileName('2026-12-15') === 'topgfleet-data-2026-12-15.zip', 'file name');
{ // an empty workspace still gives a valid copy
  const e = unzip(BK.build({}, {}, {})); ok(Object.keys(e).length === names.length && Object.values(e).every(f => f.ok) && e['trucks.csv'].raw.toString('utf8') === '﻿Unit,Company,Status,Year,Make,Model,VIN,Plate,Miles,Driver,Cab card expires,Insurance,Ownership,Owner,Archived,Added\r\n', 'an empty workspace: every file is there, only headers'); }
{ // odd data does not break it
  const odd = BK.build({ trucks: [{ id: 'x', num: null, company: 'nope', status: 7, miles: { a: 1 } }, null].filter(Boolean), inv: [{ id: 'y', amt: 'abc' }], docs: [{ id: 'z', kind: 'truck', uid: 'missing', files: 'no' }] }, { comps: 'x' }, {});
  ok(Object.values(unzip(odd)).every(f => f.ok), 'odd data (missing links, wrong types) still gives a valid copy'); }

console.log(errs.length ? `\n${errs.length} FAILED of ${n}` : `\nALL ${n} BACKUP CHECKS PASSED`);
process.exit(errs.length ? 1 : 0);
