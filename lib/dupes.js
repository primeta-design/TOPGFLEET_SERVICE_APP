'use strict';
// "Is this invoice already here?" One rule for the site (Save asks twice) and for the AI (it is told before it saves).
const norm = v => String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, ' ');
const numOf = v => norm(v).replace(/^#\s*/, '');
const isNA = v => /^(n\s*\/?\s*a|none|no|-+|—|–)$/i.test(String(v || '').trim());

// 'num' = same shop and the same invoice number; 'amt' = same shop, amount, day and unit; null = not the same
function sameInvoice(a, b) {
  if (!a || !b || a === b || (a.id && a.id === b.id)) return null;
  const va = norm(a.vendor), vb = norm(b.vendor), na = numOf(a.num), nb = numOf(b.num);
  if (va && va === vb && na && !isNA(na) && na === nb) return 'num';
  const am = Number(a.amt), bm = Number(b.amt);
  if (am > 0 && Math.abs(am - bm) < 0.005 && a.date && a.date === b.date && va === vb) {
    const ta = a.truck ? 'id:' + a.truck : norm(a.truckT), tb = b.truck ? 'id:' + b.truck : norm(b.truckT);
    if (ta && !isNA(ta) && ta === tb) return 'amt';
  }
  return null;
}
function findInvoiceDup(list, rec) {
  for (const x of list || []) { const why = sameInvoice(rec, x); if (why) return { rec: x, why }; }
  return null;
}
module.exports = { sameInvoice, findInvoiceDup };
