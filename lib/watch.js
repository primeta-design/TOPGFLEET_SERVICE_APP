'use strict';
// The live watch: what is NEWS in the numbers Samsara reports for a truck — a serious fault code, a low fuel or DEF level.
// The Samsara pull keeps one snapshot per truck (kv "telemLive"); decide() compares it with what was told before. Pure functions: no database, no network.

const LEVELS = ['off', 'stop', 'warn', 'any'];   // Settings → Telegram → "Fault codes": which codes are told to the office
const NEED = { stop: 3, warn: 2, any: 1 };
const FRESH_MS = 3 * 3600e3;      // a reading older than this says nothing about now
const REPEAT_MS = 6 * 3600e3;     // new codes on a truck that is already in trouble are told at most this often
const FUEL_BACK = 10;             // fuel / DEF is "full again" this many points above the alert level
const LOW_DEFAULT = 15;

// f = { lights: ['warning', 'stop', …], cel: bool, codes: [{ src, code, desc }] }  →  0 nothing · 1 a code or an emissions lamp · 2 amber warning / check-engine light · 3 red stop / protect lamp
function severity(f) {
  if (!f) return 0;
  const L = Array.isArray(f.lights) ? f.lights : [], hasCodes = Array.isArray(f.codes) && f.codes.length > 0;
  if (L.includes('stop') || L.includes('protect')) return 3;
  if (L.includes('warning') || (f.cel && !L.length)) return 2;     // amber lamp, or the OBD-II check-engine light
  if (L.includes('emissions') || hasCodes) return 1;
  return 0;
}
const keyOf = c => String((c && c.src) || '').replace(/ \(.*\)$/, '') + '|' + String((c && c.code) || '');
const levelOf = v => (LEVELS.includes(v) ? v : 'warn');
const lowOf = v => { const n = Math.round(+v); return v === undefined || v === null || v === '' || !isFinite(n) ? LOW_DEFAULT : Math.max(0, Math.min(40, n)); };   // 0 = off

/* prev: what was remembered for this truck, snap: { f: {at, lights, cel, codes}, fuel: {v, at}, def: {v, at} },
   o: { lvl, low, now, seq }  →  { state, events: [{ type: 'fault' | 'faultMore' | 'faultClear' | 'lowFuel' | 'lowDef', … }] } */
function decide(prev, snap, o) {
  prev = prev || {}; snap = snap || {};
  if (o.seq != null && prev.seq === o.seq) return { state: prev, events: [] };   // this snapshot was already looked at
  const now = o.now, need = NEED[levelOf(o.lvl)], low = lowOf(o.low), fresh = at => { const t = Date.parse(at || ''); return isFinite(t) && now - t < FRESH_MS; };
  const st = { ...prev, seq: o.seq }, ev = [];
  const f = snap.f;
  if (need && f && fresh(f.at)) {
    const sev = severity(f), keys = (f.codes || []).map(keyOf).sort(), was = (prev.sev || 0) >= need;
    if (sev >= need) {
      const fresh_ = keys.filter(k => !(prev.keys || []).includes(k));
      if (!was) { ev.push({ type: 'fault', sev, lights: f.lights || [], codes: f.codes || [] }); st.alertAt = now; }
      else if (sev > (prev.sev || 0)) { ev.push({ type: 'faultMore', sev, lights: f.lights || [], codes: f.codes || [] }); st.alertAt = now; }
      else if (fresh_.length && now - (prev.alertAt || 0) > REPEAT_MS) { ev.push({ type: 'faultMore', sev, lights: f.lights || [], codes: (f.codes || []).filter(c => fresh_.includes(keyOf(c))) }); st.alertAt = now; }
      st.sev = sev; st.keys = keys; st.clear = 0;
    } else if (was) {   // it must be gone in two snapshots in a row (a lamp can blink off for a moment)
      st.clear = (prev.clear || 0) + 1;
      if (st.clear >= 2) { ev.push({ type: 'faultClear', keys: prev.keys || [] }); st.sev = 0; st.keys = []; st.clear = 0; }
    } else { st.sev = sev; st.keys = keys; st.clear = 0; }
  }
  if (low > 0) for (const [k, type] of [['fuel', 'lowFuel'], ['def', 'lowDef']]) {
    const x = snap[k]; if (!x || !fresh(x.at) || !isFinite(+x.v)) continue;
    if (+x.v < low) { if (!prev[k]) { ev.push({ type, v: Math.round(+x.v) }); st[k] = now; } }
    else if (+x.v >= low + FUEL_BACK) st[k] = 0;     // filled up again: the next drop is news
  }
  return { state: st, events: ev };
}

// the text kept on the issue and shown in the message: "SPN 3226 · FMI 2 — Aftertreatment NOx — Data erratic" (at most three codes)
function codeLines(codes, max = 3) {
  const L = (codes || []).slice(0, max).map(c => String(c.code || '?') + (c.desc ? ' — ' + String(c.desc).slice(0, 120) : ''));
  return L.join('; ') + ((codes || []).length > max ? ' (+' + (codes.length - max) + ')' : '');
}
const lampsOf = f => (Array.isArray(f) ? f : []).join(' + ');

module.exports = { LEVELS, NEED, FRESH_MS, REPEAT_MS, FUEL_BACK, LOW_DEFAULT, severity, keyOf, levelOf, lowOf, decide, codeLines, lampsOf };
