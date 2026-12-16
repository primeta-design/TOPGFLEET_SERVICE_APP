'use strict';
// PDFs of the Reports page: the cost analysis and the driver settlement (what the driver owes the company). Drawn with lib/pdf.js, numbers from lib/analytics.js.
const P = require('./pdf'), RP = require('./reports');

const T = {
  en: {
    gen: 'Prepared', all: 'All companies', cTitle: 'Cost analysis', sTitle: 'Driver settlement', spent: 'Spent', vs: 'Previous period', cpm: 'Cost per mile', miles: 'Miles measured', inv: 'Invoices',
    months: 'Spend by month', cats: 'Spend by category', byCo: 'By company', byTr: 'By truck', unit: 'Unit', cost: 'Cost', mi: 'Miles', chg: 'Change', company: 'Company', trucks: 'Trucks', nInv: 'Invoices',
    issues: 'Costs on issues', linked: 'On issues', unlinked: 'Not on an issue', budget: 'Monthly budget', used: 'used', limit: 'Budget', proj: 'On pace for', none: 'Nothing in this period', noMiles: 'no miles',
    driver: 'Driver', truck: 'Truck', period: 'Period', share: 'Driver share', paid: 'Paid', unpaid: 'Unpaid', date: 'Date', shop: 'Shop', cat: 'Category', total: 'Invoice', status: 'Status', num: 'Invoice no.',
    paidOn: 'paid', due: 'unpaid', sigD: 'Driver signature', sigC: 'Company', rows: 'Invoices put on the driver', foot: 'The driver share is the part of each invoice that was put on the driver (Invoices, Who pays).',
    r: { truck: 'Truck Issue', trailer: 'Trailer Issue', tires: 'Tires', tow: 'Towing', parts: 'Parts', fuel: 'Fuel', lumper: 'Lumper fee', parking: 'Parking', other: 'Other' },
  },
  ru: {
    gen: 'Sostavlen', all: 'Vse kompanii', cTitle: 'Analiz raskhodov', sTitle: 'Raschet s voditelem', spent: 'Raskhody', vs: 'Proshlyy period', cpm: 'Raskhod na milyu', miles: 'Izmerennye mili', inv: 'Invoysy',
    months: 'Raskhody po mesyatsam', cats: 'Raskhody po kategoriyam', byCo: 'Po kompaniyam', byTr: 'Po gruzovikam', unit: 'Yunit', cost: 'Raskhod', mi: 'Mili', chg: 'Izmenenie', company: 'Kompaniya', trucks: 'Gruzoviki', nInv: 'Invoysy',
    issues: 'Raskhody po problemam', linked: 'Po problemam', unlinked: 'Bez problemy', budget: 'Mesyachnyy byudzhet', used: 'ispolzovano', limit: 'Byudzhet', proj: 'Pri tekushchem tempe', none: 'V etom periode nichego', noMiles: 'net mil',
    driver: 'Voditel', truck: 'Gruzovik', period: 'Period', share: 'Dolya voditelya', paid: 'Oplacheno', unpaid: 'Ne oplacheno', date: 'Data', shop: 'Magazin', cat: 'Kategoriya', total: 'Invoys', status: 'Status', num: 'No invoysa',
    paidOn: 'oplacheno', due: 'ne oplacheno', sigD: 'Podpis voditelya', sigC: 'Kompaniya', rows: 'Invoysy na voditelya', foot: 'Dolya voditelya - chast kazhdogo invoysa, otnesennaya na voditelya (Invoysy, Kto platit).',
    r: { truck: 'Problema gruzovika', trailer: 'Problema pritsepa', tires: 'Shiny', tow: 'Evakuator', parts: 'Zapchasti', fuel: 'Toplivo', lumper: 'Lumper', parking: 'Parkovka', other: 'Prochee' },
  },
  uz: {
    gen: 'Tayyorlandi', all: 'Barcha kompaniyalar', cTitle: 'Xarajat tahlili', sTitle: 'Haydovchi hisob-kitobi', spent: 'Xarajat', vs: 'Oldingi davr', cpm: 'Bir mil xarajati', miles: 'O‘lchangan millar', inv: 'Invoyslar',
    months: 'Oylar bo‘yicha xarajat', cats: 'Kategoriya bo‘yicha xarajat', byCo: 'Kompaniya bo‘yicha', byTr: 'Truck bo‘yicha', unit: 'Unit', cost: 'Xarajat', mi: 'Mil', chg: 'O‘zgarish', company: 'Kompaniya', trucks: 'Trucklar', nInv: 'Invoyslar',
    issues: 'Issuelardagi xarajat', linked: 'Issuelarda', unlinked: 'Issuesiz', budget: 'Oylik byudjet', used: 'ishlatildi', limit: 'Byudjet', proj: 'Shu sur’atda', none: 'Bu davrda hech narsa yo‘q', noMiles: 'mil yo‘q',
    driver: 'Haydovchi', truck: 'Truck', period: 'Davr', share: 'Haydovchi ulushi', paid: 'To‘langan', unpaid: 'To‘lanmagan', date: 'Sana', shop: 'Shop', cat: 'Kategoriya', total: 'Invoys', status: 'Holat', num: 'Invoys raqami',
    paidOn: 'to‘langan', due: 'to‘lanmagan', sigD: 'Haydovchi imzosi', sigC: 'Kompaniya', rows: 'Haydovchiga yozilgan invoyslar', foot: 'Haydovchi ulushi — har bir invoysning haydovchiga yozilgan qismi (Invoices, Who pays).',
    r: { truck: 'Truck muammosi', trailer: 'Treyler muammosi', tires: 'Shinalar', tow: 'Evakuator', parts: 'Ehtiyot qismlar', fuel: 'Yoqilg‘i', lumper: 'Lumper', parking: 'Parking', other: 'Boshqa' },
  },
};
const money = RP.money, usd = v => '$' + Math.round(+v || 0).toLocaleString('en-US'), cpmT = v => v == null ? '-' : '$' + (+v).toFixed(3);
const chgT = v => v == null ? '-' : (v > 0 ? '+' : '') + v + '%';
const head = (doc, title, line2, L, today) => {
  doc.rect(0, doc.H - 84, doc.W, 84, '#1f2433');
  doc.y = doc.H - 34; doc.text(title, doc.M, 18, { b: 1, c: '#ffffff' });
  doc.y = doc.H - 54; doc.text(line2, doc.M, 11, { c: '#d3d7e4' });
  doc.y = doc.H - 70; doc.text(L.gen + ' ' + RP.usDate(today || ''), doc.M, 8, { c: '#9aa0b4' });
  doc.text('TOPGFLEET', doc.W - doc.M, 9, { right: 1, b: 1, c: '#c9cdda' });
  doc.y = doc.H - 112;
};

function costs(d, S, o) {
  o = o || {}; const L = T[o.lang] || T.en, doc = P.PDFDoc(595, 842); doc.page();
  const coName = d.co ? ((S.comps || []).find(c => c.id === d.co) || {}).n || d.co : L.all;
  head(doc, L.cTitle, coName + '   |   ' + RP.usDate(d.from) + ' - ' + RP.usDate(d.to), L, o.today);
  P.kpis(doc, [[L.spent, money(d.total)], [L.vs, money(d.prev.total) + (d.change == null ? '' : '  (' + chgT(d.change) + ')')], [L.cpm, cpmT(d.cpm)], [L.inv, String(d.n)]]);
  if (d.mi != null) { doc.text(L.miles + ': ' + d.mi.toLocaleString('en-US') + ' (' + d.nTrucks + ' ' + L.trucks.toLowerCase() + ')', doc.M, 9, { c: '#666666' }); doc.y -= 16; }
  (o.budgets || []).forEach(b => {
    P.table(doc, null, [{ w: 150 }, { w: 330 }], [[L.budget + (b.name ? ' - ' + b.name : ''), usd(b.spent) + ' / ' + usd(b.limit) + '  (' + b.pct + '% ' + L.used + ')  -  ' + L.proj + ' ' + usd(b.proj)]]);
  });
  P.vbars(doc, L.months, d.months.map(m => [m.ym.slice(5) + '/' + m.ym.slice(2, 4), m.total]), v => usd(v));
  P.hbars(doc, L.cats, d.byCategory.map(c => [L.r[c.k] || c.k, c.amt]), v => money(v));
  if (d.byCompany.length > 1) P.table(doc, L.byCo, [{ h: L.company, w: 130 }, { h: L.nInv, w: 55, right: 1 }, { h: L.cost, w: 95, right: 1 }, { h: L.cpm, w: 80, right: 1 }, { h: L.chg, w: 60, right: 1 }],
    d.byCompany.map(c => [c.name || '-', c.n, money(c.cost), cpmT(c.cpm), chgT(c.change)]), { empty: L.none });
  P.table(doc, L.byTr, [{ h: L.unit, w: 80 }, { h: L.nInv, w: 55, right: 1 }, { h: L.cost, w: 95, right: 1 }, { h: L.mi, w: 80, right: 1 }, { h: L.cpm, w: 75, right: 1 }, { h: L.chg, w: 60, right: 1 }],
    d.byTruck.slice(0, 40).map(r => [r.num, r.n, money(r.cost), r.mi != null ? r.mi.toLocaleString('en-US') : L.noMiles, cpmT(r.cpm), chgT(r.change)]), { empty: L.none });
  P.table(doc, L.issues, [{ w: 150 }, { w: 330 }], [[L.linked, money(d.issues.linked) + ' (' + d.issues.nLinked + ' ' + L.inv.toLowerCase() + ')'], [L.unlinked, money(d.issues.unlinked)]]);
  return doc.bytes('TOPGFLEET - ' + L.cTitle + ' - ' + d.from + ' - ' + d.to);
}

function settlement(d, S, o) {
  o = o || {}; const L = T[o.lang] || T.en, doc = P.PDFDoc(595, 842); doc.page();
  const coName = d.co ? ((S.comps || []).find(c => c.id === d.co) || {}).n || d.co : L.all;
  head(doc, L.sTitle, d.driver.name + '   |   ' + RP.usDate(d.from) + ' - ' + RP.usDate(d.to), L, o.today);
  P.kpis(doc, [[L.share, money(d.share)], [L.paid, money(d.paid)], [L.unpaid, money(d.unpaid)], [L.inv, String(d.n)]]);
  P.table(doc, null, [{ w: 90 }, { w: 390 }], [[L.driver, d.driver.name + (d.driver.truck ? '   (' + L.truck + ' ' + d.driver.truck + ')' : '')], [L.company, coName], [L.period, RP.usDate(d.from) + ' - ' + RP.usDate(d.to)]]);
  const rows = d.rows.map(r => { const x = [RP.usDate(r.date), r.unit || '-', r.vendor || (L.r[r.reason] || r.reason), L.r[r.reason] || r.reason, money(r.amt), money(r.share), r.paid ? L.paidOn + ' ' + RP.usShort(r.paid) : L.due]; if (!r.paid) x.c = '#c0392b'; return x; });
  P.table(doc, L.rows, [{ h: L.date, w: 62 }, { h: L.unit, w: 70 }, { h: L.shop, w: 110 }, { h: L.cat, w: 80 }, { h: L.total, w: 66, right: 1 }, { h: L.share, w: 70, right: 1 }, { h: L.status, w: 90 }], rows, { empty: L.none });
  doc.need(90); doc.y -= 26; doc.hr('#999999'); doc.text(L.sigD, doc.M, 8, { c: '#777777' }); doc.y += 0; doc.text(L.sigC, doc.W - doc.M, 8, { right: 1, c: '#777777' });
  doc.y -= 22; doc.text(L.foot, doc.M, 7.5, { c: '#999999' });
  return doc.bytes('TOPGFLEET - ' + L.sTitle + ' - ' + d.driver.name);
}
const fileName = (kind, d) => (kind === 'settlement' ? 'Settlement-' + String(d.driver.name || 'driver') : 'Cost-analysis-' + String(d.co || 'all')).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) + '-' + d.from + '_' + d.to + '.pdf';

module.exports = { costs, settlement, fileName, T };
