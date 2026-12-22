'use strict';
// "Download all data": every section as a CSV, plus one JSON copy of every record, packed into a single .zip.
// No library: the zip is written here with zlib (deflate) and a small CRC-32. Photos and attached files are not included (they stay on the server).
const zlib = require('zlib');

/* ---------- zip ---------- */
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC_T[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function dosStamp(d) { const y = Math.max(1980, d.getUTCFullYear()); return { time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1), date: ((y - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate() }; }
// files: [{ name, data: Buffer | string }] -> a Buffer holding the .zip (names are UTF-8)
function zip(files, when) {
  const { time, date } = dosStamp(when || new Date()), body = [], dir = []; let off = 0;
  for (const f of files) {
    const name = Buffer.from(String(f.name), 'utf8'), raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), 'utf8'), def = zlib.deflateRawSync(raw), crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8); lh.writeUInt16LE(time, 10); lh.writeUInt16LE(date, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(def.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    body.push(lh, name, def);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10); ch.writeUInt16LE(time, 12); ch.writeUInt16LE(date, 14);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(def.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    dir.push(ch, name);
    off += 30 + name.length + def.length;
  }
  const cd = Buffer.concat(dir), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...body, cd, end]);
}

/* ---------- csv ---------- */
// A text that starts with = + - @ would be run as a formula by a spreadsheet: it gets a leading apostrophe (numbers and phone numbers are left alone).
const cell = v => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d\s().,-]+$/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const csv = (head, rows) => '﻿' + [head, ...rows].map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
const day = v => typeof v === 'number' && isFinite(v) ? new Date(v).toISOString().slice(0, 10) : String(v || '').slice(0, 10);

/* ---------- the sections ---------- */
const WHO = { co: 'Company', ow: 'Owner', vn: 'Vendor', dr: 'Driver', br: 'Broker', sp: 'Split' };
const METHOD = { efs: 'EFS', ccheck: 'Comcheck', cc: 'Credit card', zelle: 'Zelle', chk: 'ACH / Wire / Other' };
const REASON = { truck: 'Truck issue', trailer: 'Trailer issue', tires: 'Tires', tow: 'Towing', parts: 'Parts', fuel: 'Fuel', lumper: 'Lumper', parking: 'Parking', other: 'Other' };
const DOCT = { reg: 'Registration', ins: 'Insurance', perm: 'Permit', ann: 'Annual inspection', other: 'Other' };
const INSP = { pre: 'Pre-trip', annual: 'Annual', dot: 'DOT', dvir: 'DVIR' };

// DB = { trucks, trailers, ... } as loadAll gives them; S = the settings; users = Map(user id -> name)
function tables(DB, S, users) {
  S = S || {}; users = users || new Map();
  const L = k => Array.isArray(DB[k]) ? DB[k] : [], map = k => new Map(L(k).map(x => [x.id, x]));
  const T = map('trucks'), R = map('trailers'), I = map('issues');
  const nm = (arr, id) => ((Array.isArray(arr) ? arr : []).find(x => x && x.id === id) || {}).n || '';
  const co = id => nm(S.comps, id), tn = id => (T.get(id) || {}).num || '', rn = id => (R.get(id) || {}).num || '';
  const unit = x => x.kind === 'trailer' ? rn(x.uid) : tn(x.uid);
  const drivers = id => L('drivers').filter(d => d.truck === id).map(d => d.name).join(' / ');
  const byDate = f => (a, b) => String(f(b)).localeCompare(String(f(a)));
  return [
    { file: 'trucks.csv', head: ['Unit', 'Company', 'Status', 'Year', 'Make', 'Model', 'VIN', 'Plate', 'Miles', 'Driver', 'Cab card expires', 'Insurance', 'Ownership', 'Owner', 'Archived', 'Added'],
      rows: L('trucks').map(x => [x.num, co(x.company), nm(S.stat, x.status), x.year, x.make, x.model, x.vin, x.plate, x.miles, drivers(x.id), x.cab, { cov: 'Covered', unc: 'Not covered' }[x.ins] || '', { co: 'Company', le: 'Vendor', oo: 'Owner operator' }[x.own] || '', x.owner, x.archived ? 'yes' : '', day(x.added)]) },
    { file: 'trailers.csv', head: ['Unit', 'Type', 'Status', 'Assigned truck', 'Company', 'Insurance', 'Year', 'Model', 'VIN', 'Plate', 'Notes', 'Archived'],
      rows: L('trailers').map(x => [x.num, x.type, nm(S.tstat, x.status) || x.status, tn(x.truck), co(x.company), { cov: 'Covered', unc: 'Not covered' }[x.ins] || '', x.year, x.model, x.vin, x.plate, x.notes, x.archived ? 'yes' : '']) },
    { file: 'drivers.csv', head: ['Name', 'Phone', 'Email', 'Truck', 'On duty', 'License expires', 'Medical card expires'],
      rows: L('drivers').map(x => [x.name, x.phone, x.mail, tn(x.truck), x.duty === 'off' ? 'no' : 'yes', x.lic, x.med]) },
    { file: 'invoices.csv', head: ['Date', 'Truck', 'Trailer', 'Company', 'Shop', 'Reason', 'Description', 'Amount', 'Paid by', 'Payment method', 'Invoice #', 'Driver', 'Entered by', 'Entered on', 'Awaiting approval'],
      rows: L('inv').slice().sort(byDate(x => x.date)).map(x => [x.date, tn(x.truck) || x.truckT, rn(x.trailer) || x.trailerT, co(x.co), x.vendor, x.rtxt || REASON[x.reason] || x.reason, x.desc, x.free ? 0 : x.amt, WHO[x.who] || x.who, METHOD[x.method] || x.method, x.num, x.drv, x.by, x.byAt, x.pend ? 'yes' : '']) },
    { file: 'parking.csv', head: ['Unit', 'Kind', 'Place', 'From', 'To', 'Status', 'Driver', 'Booking #', 'Booked by'],
      rows: L('park').map(x => [unit(x), x.kind, x.loc, x.from, x.to, x.status, x.driver, x.bnum, x.by]) },
    { file: 'documents.csv', head: ['Unit', 'Kind', 'Document', 'Title', 'Expires', 'Files', 'Notes'],
      rows: L('docs').map(x => [unit(x), x.kind, DOCT[x.type] || x.type, x.title, x.exp, Array.isArray(x.files) ? x.files.length : 0, x.notes]) },
    { file: 'inspections.csv', head: ['Date', 'Unit', 'Kind', 'Result', 'Driver', 'Note', 'Reviewed', 'Reviewed by', 'Reviewed on', 'Photos / files', 'Issue'],
      rows: L('insp').slice().sort(byDate(x => x.date)).map(x => [x.date, x.unit, INSP[x.kind] || x.kind, x.result === 'def' ? 'Defect' : 'OK', x.driver, x.note, x.reviewed ? 'yes' : '', x.revBy, x.revAt ? day(x.revAt) : '', Array.isArray(x.files) ? x.files.length : 0, x.issue ? ((I.get(x.issue) || {}).desc || x.issue) : '']) },
    { file: 'issues.csv', head: ['Created', 'Unit', 'Description', 'Priority', 'Status', 'Location', 'Assigned to', 'Scheduled', 'Closed by', 'Closed on'],
      rows: L('issues').slice().sort(byDate(x => x.created || 0)).map(x => [day(x.created), x.title, x.desc, nm(S.prio, x.pr), x.status, x.loc, users.get(x.owner) || '', x.sched, x.closedBy, x.closedAt ? day(x.closedAt) : '']) },
    { file: 'pm_plans.csv', head: ['Truck', 'Plan', 'Every miles', 'Every days', 'Last miles', 'Last date'],
      rows: L('plans').map(x => [tn(x.truck), x.name, x.everyMi, x.everyDays, x.lastMi, x.lastDate]) },
    { file: 'service_history.csv', head: ['Date', 'Truck', 'Plan', 'Miles', 'Cost', 'Shop', 'Note', 'By'],
      rows: L('svc').slice().sort(byDate(x => x.date)).map(x => [x.date, tn(x.truck), x.plan, x.mi, x.cost, x.vendor, x.note, x.by]) },
    { file: 'shops.csv', head: ['Name', 'Address', 'Phone', 'Website', 'Notes'],
      rows: L('vend').map(x => [x.name, x.addr, x.phone, x.web, x.notes]) },
  ];
}

const README = (today, counts) => `TOPGFLEET data copy — ${today}

Every section is a spreadsheet file (.csv, opens in Excel / Google Sheets / Numbers):
${counts.map(([f, n]) => `  ${f.padEnd(24)} ${n} row${n === 1 ? '' : 's'}`).join('\n')}

data.json holds the same records in full (every field), plus the company, status and priority lists.

Photos and attached files are not inside this copy: they stay on the server and can be opened from the site.
`;

// the files that go into a copy: [{ name, data }] (README, one .csv per section, data.json). ctx: { today: 'YYYY-MM-DD', users: Map(id -> name) }
function entries(DB, S, ctx) {
  ctx = ctx || {}; const today = ctx.today || new Date().toISOString().slice(0, 10), tb = tables(DB, S, ctx.users);
  const files = tb.map(t => ({ name: t.file, data: csv(t.head, t.rows) }));
  const COLL = ['trucks', 'trailers', 'drivers', 'issues', 'plans', 'svc', 'docs', 'inv', 'vend', 'links', 'hist', 'insp', 'park'], cols = {};
  COLL.forEach(k => { cols[k] = Array.isArray(DB[k]) ? DB[k] : []; });
  const set = {}; ['comps', 'stat', 'tstat', 'prio', 'docReq', 'docTerm', 'mods'].forEach(k => { if (S && S[k] !== undefined) set[k] = S[k]; });
  files.push({ name: 'data.json', data: JSON.stringify({ app: 'TOPGFLEET', exported: today, collections: cols, settings: set }, null, 1) });
  files.unshift({ name: 'README.txt', data: README(today, tb.map(t => [t.file, t.rows.length])) });
  return files;
}
// -> Buffer (.zip)
function build(DB, S, ctx) { return zip(entries(DB, S, ctx)); }
const fileName = today => `topgfleet-data-${today}.zip`;

module.exports = { build, entries, zip, crc32, csv, cell, tables, fileName };
