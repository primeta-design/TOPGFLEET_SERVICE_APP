'use strict';
// Which document records are "current" and which are history.
// A registration, an insurance or an annual inspection is renewed: when a unit has several of the same kind, the newest one
// (the latest expiry; on a tie the one uploaded last) is the current one, and the earlier ones stay as history, so nobody is
// warned about a paper that has already been replaced. A permit or an "other" document is a record of its own: every one is current.
// The web page (public/index.html, docHistSet) has the same rule; test/doccur.js checks that the two agree.
const RENEW = ['reg', 'ins', 'ann'];

// when a record was uploaded (ms): its `up` stamp, or the time inside the id the page made for it (0 when neither is there)
function stamp(d) {
  const u = d && d.up ? Date.parse(d.up) : NaN; if (!isNaN(u)) return u;
  const id = String((d && d.id) || '');
  if (/^[0-9a-z]{9,14}$/.test(id)) { const n = parseInt(id.slice(0, 8), 36); if (n > 1.5778e12 && n < Date.now() + 864e5) return n; }
  return 0;
}
// does record a beat record b as the current one?
function beats(a, b) {
  const ea = String(a.exp || ''), eb = String(b.exp || ''); if (ea !== eb) return ea > eb;
  const sa = stamp(a), sb = stamp(b); if (sa !== sb) return sa > sb;
  return String(a.id || '') > String(b.id || '');
}
// the ids of the records that are history
function history(docs) {
  const best = new Map(), gone = new Set();
  for (const d of docs || []) {
    if (!d || !RENEW.includes(d.type)) continue;
    const k = (d.kind || '') + '|' + (d.uid || '') + '|' + d.type, c = best.get(k);
    if (!c) best.set(k, d); else if (beats(d, c)) { gone.add(c.id); best.set(k, d); } else gone.add(d.id);
  }
  return gone;
}
// the records that are not history
function current(docs) { const g = history(docs); return (docs || []).filter(d => d && !g.has(d.id)); }

module.exports = { RENEW, stamp, beats, history, current };
