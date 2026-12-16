'use strict';
// Static checks on public/index.html (no server needed):
//  1. a text key must not be defined twice with different English (two features sharing one key shows the wrong words);
//  2. an action handler A.x must not be defined twice by two different features (the later one silently replaces the first);
//  3. every t("key") used in the page has a definition.
// Keys and handlers that are knowingly redefined later (a newer wording or a newer version of the same feature) are listed below.
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
let n = 0; const errs = [];
const ok = (c, m) => { n++; if (!c) { errs.push(m); console.log('  FAIL', m); } };

// 1. text keys
const RENAMED = new Set(['co_inv_h', 'co_inv_off', 'co_inv_s', 'ix_sent_no', 'iv_op', 'sp_ow', 'w_ow', 'pacc_md_s', 'pacc_s', 'pt_addg_h', 'pti',
  'sv_audit_s', 'sv_srv', 'tf_req_s', 'tf_req_t', 'tg_steps', 'tq_s', 'vm_pl_tab', 'vn_empty', 'vn_mine',
  'tl', 'tr' /* field lists, not text */]);
const defs = new Map();
for (const m of src.matchAll(/(?<![A-Za-z0-9_$.])([a-z][a-z0-9_]*):\["((?:[^"\\]|\\.)*)",/g)) {
  if (!defs.has(m[1])) defs.set(m[1], new Set()); defs.get(m[1]).add(m[2]);
}
const clash = [...defs].filter(([k, v]) => v.size > 1 && !RENAMED.has(k)).map(([k, v]) => k + ' = ' + [...v].map(x => JSON.stringify(x.slice(0, 40))).join(' / '));
ok(clash.length === 0, 'text keys used for two different things: ' + clash.join('; '));
ok(defs.size > 1500, 'dictionary found (' + defs.size + ' keys)');

// 2. action handlers
const UPGRADED = new Set(['lang', 'eye', 'drSave', 'gopen', 'openTruck', 'openTruck2', 'syncV', 'syncM', 'trFind', 'nsSave', 'openTrailer', 'openDriver2',
  'vpSet', 'ivUnitClr', 'ivPick', 'ivTab', 'ivExport', 'ivReport', 'setTheme', 'tgSave', 'tplSend2', 'tmAdd', 'tmInvite', 'tmUser', 'tmTest',
  'acSave', 'acPw', 'coPick', 'vnPpSave', 'vnPpShare', 'vnPlSave', 'vnFull', 'pkToggle', 'pkOpen', 'ptMark', 'ptNow', 'pfGo', 'auditOpen', 'tlAdd']);
const acts = new Map();
for (const m of src.matchAll(/(?<![A-Za-z0-9_$])A\.([A-Za-z0-9_]+)\s*=(?!=)/g)) acts.set(m[1], (acts.get(m[1]) || 0) + 1);
const twice = [...acts].filter(([k, c]) => c > 1 && !UPGRADED.has(k)).map(([k]) => k);
ok(twice.length === 0, 'action handlers defined twice: ' + twice.join(', '));
ok(acts.has('prAdd') && acts.has('stkAdd') && acts.has('prDel') && acts.has('stkDel'), 'priorities and stickers have their own add / delete');

// 3. every t("key") has a definition (keys built at run time are not checked)
const used = new Set([...src.matchAll(/\bt\("([a-z][a-z0-9_]*)"(?!\s*\+)/g)].map(m => m[1]));
const missing = [...used].filter(k => !defs.has(k) && !new RegExp('[{,\\s]' + k + ':\\[').test(src));
ok(missing.length === 0, 'text keys used but never defined: ' + missing.slice(0, 30).join(', '));

// 4. every page address the page uses is served by the server (a reload on it must not say "Not found")
{ const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const P = new Set([...((srv.match(/const PAGES = new Set\(\[([^\]]*)\]/) || [])[1] || '').matchAll(/'([a-z0-9-]+)'/g)].map(m => m[1]));
  const R = new Set([...((src.match(/ROUTES=\{([^}]*)\}/) || [])[1] || '').matchAll(/:"([a-z0-9-]+)"/g)].map(m => m[1]));
  for (const m of src.matchAll(/ROUTES\.[a-z0-9_]+="([a-z0-9-]+)"/g)) R.add(m[1]);
  const lost = [...R].filter(r => !P.has(r));
  ok(R.size > 20 && P.size > 20, 'page addresses found (' + R.size + ' in the page, ' + P.size + ' on the server)');
  ok(lost.length === 0, 'page addresses the server does not serve (reload shows Not found): ' + lost.join(', ')); }

console.log(`\n${n - errs.length}/${n} checks passed`);
process.exit(errs.length ? 1 : 0);
