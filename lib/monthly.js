'use strict';
// The owner's monthly report as a PDF (one company, one month): status, cost, downtime days, PM and PTI, documents.
// The numbers come from lib/reports.js (monthly()), the drawing helpers from lib/pdf.js.
const P = require('./pdf'), RP = require('./reports');

const TXT = {
  en: {
    title: 'Monthly fleet report', gen: 'Prepared', trucks: 'Trucks', trailers: 'Trailers', drivers: 'Drivers', open: 'Open issues', spend: 'Spent', coPays: 'Company pays', inv: 'Invoices', down: 'Downtime',
    d: 'd', status: 'Fleet status', trucksN: 'trucks', months: 'Spend, last 6 months', cats: 'Spend by category', top: 'Costliest trucks', unit: 'Unit', invN: 'Invoices', amt: 'Spent', miles: 'Miles', cpm: 'Per mile',
    downT: 'Downtime: days out of service or in shop', days: 'Days', none: 'Nothing this month', health: 'Maintenance, inspections, issues', pm: 'PM on time', pmV: '{0}% - {1} of {2} plans, {3} overdue', pti: 'PTI done (weekly average)', ptiV: '{0}% - about {1} of {2} trucks each week, {3} weeks',
    iss: 'Issues this month', issV: '{0} opened, {1} closed, average {2} days to fix', issV0: '{0} opened, {1} closed', issNow: 'Open now', issNowV: '{0} open, oldest {1} days', docs: 'Documents ending within 30 days', doc: 'Document', ends: 'Ends', left: 'Left', over: 'expired',
    lic: 'Driver license', med: 'Medical card', cab: 'Cab card', noData: 'no data',
    r: { truck: 'Truck Issue', trailer: 'Trailer Issue', tires: 'Tires', tow: 'Towing', parts: 'Parts', fuel: 'Fuel', lumper: 'Lumper fee', parking: 'Parking', other: 'Other' },
  },
  ru: {
    title: 'Mesyachnyy otchet po parku', gen: 'Sostavlen', trucks: 'Gruzoviki', trailers: 'Pritsepy', drivers: 'Voditeli', open: 'Otkrytye problemy', spend: 'Raskhody', coPays: 'Platit kompaniya', inv: 'Invoysy', down: 'Prostoy',
    d: 'dn.', status: 'Sostoyanie parka', trucksN: 'gruzovikov', months: 'Raskhody za 6 mesyatsev', cats: 'Raskhody po kategoriyam', top: 'Samye zatratnye gruzoviki', unit: 'Yunit', invN: 'Invoysy', amt: 'Summa', miles: 'Mili', cpm: 'Za milyu',
    downT: 'Prostoy: dni vne ekspluatatsii ili v servise', days: 'Dni', none: 'V etom mesyatse nichego', health: 'Obsluzhivanie, proverki, problemy', pm: 'PM vovremya', pmV: '{0}% - {1} iz {2} planov, prosrocheno {3}', pti: 'PTI (v srednem za nedelyu)', ptiV: '{0}% - okolo {1} iz {2} gruzovikov v nedelyu, nedel: {3}',
    iss: 'Problemy za mesyats', issV: 'otkryto {0}, zakryto {1}, v srednem {2} dn. na ustranenie', issV0: 'otkryto {0}, zakryto {1}', issNow: 'Seychas otkryto', issNowV: 'otkryto {0}, samaya staraya {1} dn.', docs: 'Dokumenty, srok kotorykh istekaet v techenie 30 dney', doc: 'Dokument', ends: 'Do', left: 'Ostalos', over: 'prosrocheno',
    lic: 'Prava voditelya', med: 'Medkarta', cab: 'Cab card', noData: 'net dannykh',
    r: { truck: 'Problema gruzovika', trailer: 'Problema pritsepa', tires: 'Shiny', tow: 'Evakuator', parts: 'Zapchasti', fuel: 'Toplivo', lumper: 'Lumper', parking: 'Parkovka', other: 'Prochee' },
  },
  uz: {
    title: 'Oylik avtopark hisoboti', gen: 'Tayyorlandi', trucks: 'Trucklar', trailers: 'Treylerlar', drivers: 'Haydovchilar', open: 'Ochiq issuelar', spend: 'Xarajat', coPays: 'Kompaniya to‘laydi', inv: 'Invoyslar', down: 'Ishlamagan kunlar',
    d: 'kun', status: 'Avtopark holati', trucksN: 'ta truck', months: 'Oxirgi 6 oy xarajati', cats: 'Kategoriya bo‘yicha xarajat', top: 'Eng qimmat trucklar', unit: 'Unit', invN: 'Invoyslar', amt: 'Summa', miles: 'Mil', cpm: 'Mil uchun',
    downT: 'Ishlamagan kunlar: servisda yoki ishdan tashqarida', days: 'Kun', none: 'Bu oy hech narsa yo‘q', health: 'Xizmat, tekshiruv, issuelar', pm: 'PM o‘z vaqtida', pmV: '{0}% - {2} ta rejadan {1} tasi, kechikkan {3} ta', pti: 'PTI (haftalik o‘rtacha)', ptiV: '{0}% - haftasiga taxminan {2} ta truckdan {1} tasi, haftalar: {3}',
    iss: 'Shu oy issuelar', issV: '{0} ochildi, {1} yopildi, o‘rtacha {2} kunda tuzatildi', issV0: '{0} ochildi, {1} yopildi', issNow: 'Hozir ochiq', issNowV: '{0} ta ochiq, eng eskisi {1} kun', docs: '30 kun ichida tugaydigan hujjatlar', doc: 'Hujjat', ends: 'Tugaydi', left: 'Qoldi', over: 'muddati o‘tgan',
    lic: 'Haydovchi guvohnomasi', med: 'Tibbiy ma’lumotnoma', cab: 'Cab card', noData: 'ma’lumot yo‘q',
    r: { truck: 'Truck muammosi', trailer: 'Treyler muammosi', tires: 'Shinalar', tow: 'Evakuator', parts: 'Ehtiyot qismlar', fuel: 'Yoqilg‘i', lumper: 'Lumper', parking: 'Parking', other: 'Boshqa' },
  },
};
const fill = (s, ...a) => a.reduce((t, v, i) => t.split('{' + i + '}').join(String(v)), s);
const CPM_MIN = 50;   // the same as the site: a cost per mile needs at least 50 miles

function build(m, o) {
  o = o || {}; const L = TXT[o.lang] || TXT.en, doc = P.PDFDoc(595, 842), W = doc.W; doc.page();
  doc.rect(0, doc.H - 84, W, 84, '#1f2433');
  doc.y = doc.H - 34; doc.text(L.title, doc.M, 18, { b: 1, c: '#ffffff' });
  doc.y = doc.H - 54; doc.text(m.co + '   |   ' + m.month, doc.M, 11, { c: '#d3d7e4' });
  doc.y = doc.H - 70; doc.text(L.gen + ' ' + RP.usDate(o.today || ''), doc.M, 8, { c: '#9aa0b4' });
  doc.text('TOPGFLEET', W - doc.M, 9, { right: 1, b: 1, c: '#c9cdda' });
  doc.y = doc.H - 112;

  const sp = m.spend, inv = sp.n;
  P.kpis(doc, [[L.trucks, String(m.trucks)], [L.trailers, String(m.trailers)], [L.drivers, String(m.drivers)], [L.open, String(m.issues.open)]]);
  P.kpis(doc, [[L.spend, RP.money(sp.total)], [L.coPays, RP.money(sp.mine)], [L.inv, String(inv)], [L.down, m.downtime.days + ' ' + L.d]]);

  P.hbars(doc, L.status, m.status.rows.map(r => [r.n, r.c]), v => v + ' ' + L.trucksN);
  P.vbars(doc, L.months, m.months.map(([k, v]) => [k.slice(5) + '/' + k.slice(2, 4), v]), v => '$' + Math.round(v).toLocaleString('en-US'));
  P.hbars(doc, L.cats, sp.reasons.map(([k, v]) => [L.r[k] || k, v]), v => RP.money(v));

  const rows = sp.top.slice(0, 10).map(e => {
    const mi = m.miles.get(e.id), cpm = mi && mi >= CPM_MIN ? '$' + (e.a / mi).toFixed(2) : '-';
    return [e.num, e.n, RP.money(e.a), mi != null ? mi.toLocaleString('en-US') : '-', cpm];
  });
  P.table(doc, L.top, [{ h: L.unit, w: 90 }, { h: L.invN, w: 60, right: 1 }, { h: L.amt, w: 100, right: 1 }, { h: L.miles, w: 90, right: 1 }, { h: L.cpm, w: 80, right: 1 }], rows, { empty: L.none });

  P.table(doc, L.downT, [{ h: L.unit, w: 120 }, { h: L.days, w: 90, right: 1 }], m.downtime.rows.slice(0, 10).map(r => [r.num, r.days]), { empty: L.none });

  // maintenance, inspections, issues
  const pm = m.pm, pti = m.pti, is = m.issues;
  P.table(doc, L.health, [{ h: '', w: 150 }, { h: '', w: 330 }], [
    [L.pm, pm.n ? fill(L.pmV, pm.pct, pm.onTime, pm.n, pm.over) : L.noData],
    [L.pti, pti.n ? fill(L.ptiV, pti.pct, pti.done, pti.n, pti.weeks) : L.noData],
    [L.iss, is.fixDays == null ? fill(L.issV0, is.opened, is.closed) : fill(L.issV, is.opened, is.closed, is.fixDays)],
    [L.issNow, fill(L.issNowV, is.open, is.oldest)],
  ]);

  const name = k => k === 'lic' ? L.lic : k === 'med' ? L.med : k === 'cab' ? L.cab : String(k);
  P.table(doc, L.docs, [{ h: L.unit, w: 110 }, { h: L.doc, w: 150 }, { h: L.ends, w: 90 }, { h: L.left, w: 90, right: 1 }],
    m.docs.slice(0, 40).map(d => { const r = [d.unit, name(d.label), RP.usDate(d.exp), d.left < 0 ? L.over : d.left + ' ' + L.d]; if (d.left < 0) r.c = '#c0392b'; return r; }), { empty: L.none });
  return doc.bytes('TOPGFLEET - ' + m.co + ' - ' + m.month);
}
const fileName = (m, co) => 'Fleet-report-' + String(co || 'all').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) + '-' + m.ym + '.pdf';

module.exports = { build, fileName, TXT };
