'use strict';
// The platform owner (the owner of the main workspace) stays anonymous to everybody else. Wherever a name would show for what he did or what was
// given to him (a history line, a note, "closed by", a message in a group, the team list) the other people see "CIO". He sees his own name only in his own account.
//   shown(u)          the name to WRITE into a shared record or a message: him -> "CIO", everybody else -> their name
//   names(q)          the names to hide when something written EARLIER (with his real name) is READ by somebody else
//   deep(set, value)  a copy of an answer in which the "who did it" fields that hold one of those names say "CIO"
//   reserved(name,u)  true for the word "CIO" as somebody else's name (it would be taken for him)
//   stub(u)           his row in the team list the other people receive: no name, e-mail, sign-in name, Telegram name or photo
//   guard(set, res)   makes every JSON answer of a request pass through deep()
const ALIAS = 'CIO';
const BYKEY = /^(?:by|cby|ub|eb|[a-z]+By|[a-z]+_by)$/;   // the fields that hold the name of the person who did it: by, cby, ub, eb, closedBy, apprBy, revBy, offBy ...
const isBy = k => typeof k === 'string' && BYKEY.test(k);
const is = u => !!(u && u.is_owner && u.super);
const shown = u => is(u) ? ALIAS : String((u && u.name) || '');
const reserved = (name, u) => !is(u) && String(name || '').trim().toLowerCase() === ALIAS.toLowerCase();   // nobody else may be called CIO: that word stands for him in every record

// his names: the one he has now and the ones he had before (remember() keeps them when he renames himself)
let cache = null;
const forget = () => { cache = null; };   // his name changed: look again at once
async function names(q) {
  if (cache && Date.now() - cache.at < 15000) return cache.set;
  const set = new Set(), add = v => { const n = String(v || '').trim().toLowerCase(); if (n) set.add(n); };
  for (const r of (await q('SELECT name FROM users WHERE is_owner AND super')).rows) add(r.name);
  const o = (await q("SELECT value FROM kv WHERE ws='main' AND key='cioOld'")).rows[0];
  if (o && Array.isArray(o.value)) o.value.forEach(add);
  cache = { at: Date.now(), set };
  return set;
}
async function remember(q, old) {
  old = String(old || '').trim(); if (!old) return;
  const r = (await q("SELECT value FROM kv WHERE ws='main' AND key='cioOld'")).rows[0], list = r && Array.isArray(r.value) ? r.value.slice() : [];
  if (!list.some(x => String(x).trim().toLowerCase() === old.toLowerCase())) list.push(old);
  await q("INSERT INTO kv(ws,key,value) VALUES('main','cioOld',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [JSON.stringify(list.slice(-20))]);
  forget();
}

// "CIO" for a stored name that is his (also "Name (Telegram)" and "Name (AI)"); anything else stays as it is
function maskStr(set, v) {
  if (typeof v !== 'string' || !v || !set || !set.size) return v;
  const t = v.trim().toLowerCase();
  if (set.has(t)) return ALIAS;
  const i = t.indexOf(' (');
  if (i > 0 && t.endsWith(')') && set.has(t.slice(0, i))) return ALIAS + v.trim().slice(i);
  return v;
}
const fix = async (q, v) => maskStr(await names(q), v);

// a copy of the answer in which every "who did it" field that holds his name says CIO. Only the branches that change are copied, nothing is changed in place
function deep(set, v, key) {
  if (!set || !set.size) return v;
  if (typeof v === 'string') return key !== undefined && isBy(key) ? maskStr(set, v) : v;
  if (!v || typeof v !== 'object' || v instanceof Date || Buffer.isBuffer(v)) return v;
  if (Array.isArray(v)) {
    let out = null;
    for (let i = 0; i < v.length; i++) { const r = deep(set, v[i], key); if (r !== v[i]) { if (!out) out = v.slice(); out[i] = r; } }
    return out || v;
  }
  let out = null;
  for (const k of Object.keys(v)) { const x = v[k], r = deep(set, x, k); if (r !== x) { if (!out) out = Object.assign({}, v); out[k] = r; } }
  return out || v;
}
// the changed fields of a record in the History: [field, old, new]
const maskDiff = (set, f) => Array.isArray(f) ? f.map(e => Array.isArray(e) && e.length === 3 && isBy(e[0]) ? [e[0], maskStr(set, e[1]), maskStr(set, e[2])] : e) : f;

// his row in the team list the OTHER people receive (the id stays: an issue given to him still finds its row)
const stub = u => ({ id: u.id, n: ALIAS, u: '', m: '', r: u.role, owner: true, cio: true, c: null, av: null, tg: '', co: null, test: false });

function guard(set, res) { if (!set || !set.size) return; const send = res.json.bind(res); res.json = body => send(deep(set, body)); }

module.exports = { ALIAS, is, shown, reserved, names, remember, forget, maskStr, fix, deep, maskDiff, stub, guard, isBy };
