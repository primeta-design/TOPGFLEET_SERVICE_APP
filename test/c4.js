'use strict';
// C4: the app can be installed (manifest, icons, head tags), the service worker keeps the page and the last data, and shows it when there is no network.
const fs = require('fs'), path = require('path'), vm = require('vm');
(async () => {
  const H = await require('./_h').boot(54349, {}), { ok, sleep } = H;
  const boss = H.client(), pub = H.client();
  const get = (p, o) => pub.call('GET', p, undefined, o);

  /* ---------------- what the server hands out ---------------- */
  let r = await get('/manifest.webmanifest');
  ok(r.s === 200 && /manifest\+json|application\/json/.test(r.h['content-type'] || ''), 'the manifest is served with a JSON type (' + (r.h['content-type'] || '') + ')');
  const man = r.j || {};
  ok(man.name === 'TOPGFLEET' && man.display === 'standalone' && man.scope === '/' && /^\/(\?|$)/.test(man.start_url) && man.background_color && man.theme_color, 'manifest: name, standalone, scope, start page (the site root, so the start page chosen in Settings -> Preferences applies), colors');
  ok(Array.isArray(man.icons) && man.icons.some(i => i.sizes === '192x192' && i.purpose === 'any') && man.icons.some(i => i.sizes === '512x512' && i.purpose === 'any') && man.icons.some(i => i.purpose === 'maskable'), 'manifest: 192 and 512 icons and a maskable one');
  for (const i of man.icons) { const x = await get(i.src); const sig = x.buf.slice(0, 8).toString('hex'); const w = x.buf.readUInt32BE(16), h = x.buf.readUInt32BE(20);
    ok(x.s === 200 && /image\/png/.test(x.h['content-type']) && sig === '89504e470d0a1a0a' && i.sizes === w + 'x' + h, 'icon ' + i.src + ' is a PNG of ' + i.sizes); }
  { const x = await get('/icons/apple-touch-icon.png'); ok(x.s === 200 && x.buf.readUInt32BE(16) === 180 && x.buf.readUInt32BE(20) === 180, 'the iPhone icon is 180×180'); }
  for (const sc of man.shortcuts || []) { const pg = sc.url.split('?')[0]; const x = await get(pg); ok(x.s === 200 && /<html/.test(x.b), 'shortcut ' + pg + ' opens the app'); }
  { const x = await get(man.start_url); ok(x.s === 200 && /<html/.test(x.b), 'the start page opens the app'); }
  r = await get('/sw.js');
  ok(r.s === 200 && /javascript/.test(r.h['content-type'] || '') && /no-cache/.test(r.h['cache-control'] || '') && /^'use strict'/.test(r.b), 'sw.js is served as JavaScript and always checked again (no-cache)');
  r = await get('/');
  ok(/<link rel="manifest" href="\/manifest\.webmanifest">/.test(r.b) && /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png">/.test(r.b) && /<meta name="theme-color"/.test(r.b) && /apple-mobile-web-app-capable/.test(r.b), 'the page links the manifest, the icon and the phone meta tags');
  ok(/worker-src 'self'/.test(r.h['content-security-policy'] || '') && /default-src 'self'/.test(r.h['content-security-policy'] || ''), 'the security policy lets our own service worker run');
  ok(/navigator\.serviceWorker\.register\("\/sw\.js"\)/.test(r.b), 'the page registers the service worker');
  ok(/data-c="pwOff"/.test(r.b) && /data-c="pwNtf"/.test(r.b) && /A\.pwInstall=/.test(r.b), 'the Preferences card with install / offline / notifications is in the page');

  /* ---------------- the service worker itself, in a sandbox ---------------- */
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
  const mk = () => {
    const stores = new Map(), listeners = {}, told = []; let net = null, calls = [];
    const key = u => typeof u === 'string' ? u : new URL(u.url).pathname;
    const open = name => { if (!stores.has(name)) stores.set(name, new Map()); const m = stores.get(name); return { put: async (k, v) => { m.set(key(k), v); }, match: async k => { const v = m.get(key(k)); return v ? v.clone() : undefined; }, delete: async k => m.delete(key(k)), addAll: async L => { for (const u of L) m.set(u, new Response('x')); } }; };
    const caches = { open: async n => open(n), keys: async () => [...stores.keys()], delete: async n => stores.delete(n), match: async () => undefined };
    const self = { location: { origin: 'https://fleet.test' }, addEventListener: (t, f) => { (listeners[t] = listeners[t] || []).push(f); }, skipWaiting: () => Promise.resolve(), clients: { claim: async () => {}, matchAll: async () => [{ postMessage: m => told.push(m.tf), focus: async () => {} }], openWindow: async () => {} }, registration: {} };
    const ctx = vm.createContext({ self, caches, fetch: (req) => { calls.push(new URL(req.url).pathname); if (!net) return Promise.reject(new TypeError('offline')); return Promise.resolve(net(req)); }, Response, Headers, URL, Request, Promise, console });
    vm.runInContext(src, ctx);
    const fire = (type, ev) => { for (const f of listeners[type] || []) f(ev); };
    const fetchEv = (url, o = {}) => { const req = new Request('https://fleet.test' + url, { method: o.method || 'GET', headers: o.headers || {} }); if (o.nav) Object.defineProperty(req, 'mode', { value: 'navigate' }); let p = null; fire('fetch', { request: req, respondWith: x => { p = x; } }); return p; };
    const msg = async d => { let w = null; fire('message', { data: d, waitUntil: x => { w = x; } }); await w; };
    return { stores, told, fire, fetchEv, msg, setNet: f => { net = f; }, calls: () => calls, reset: () => { calls = []; told.length = 0; } };
  };
  const json = (b, st = 200, h = {}) => new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json', ...h } });
  const html = () => new Response('<html>app</html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  const sw = mk();
  { let w = []; sw.fire('install', { waitUntil: x => w.push(x) }); await Promise.all(w); w = []; sw.fire('activate', { waitUntil: x => w.push(x) }); await Promise.all(w); ok(sw.stores.has('tf-shell-v6-1') && sw.stores.get('tf-shell-v6-1').has('/icons/icon-192.png'), 'install: the icons are kept ready'); }

  // data: the network first; the last good answer is kept
  sw.setNet(() => json({ user: { name: 'Boss' } }, 200, { ETag: '"e1"' }));
  let res = await sw.fetchEv('/api/me'); ok(res && (await res.json()).user.name === 'Boss', '/api/me goes to the network when it is there');
  sw.setNet(() => json({ DB: { trucks: [{ id: 't1' }] } }, 200, { ETag: '"s1"' }));
  res = await sw.fetchEv('/api/state'); ok((await res.json()).DB.trucks.length === 1 && sw.stores.get('tf-data').has('/api/state') && sw.stores.get('tf-data').has('/api/me'), '/api/state is answered by the network and the answer is kept');
  sw.reset(); sw.setNet(null);
  res = await sw.fetchEv('/api/state'); await sleep(10);
  ok(res.status === 200 && res.headers.get('x-tf-cache') === '1' && (await res.json()).DB.trucks[0].id === 't1' && sw.told.includes('cache'), 'no network: the last data is shown, marked as from the saved copy, and the page is told');
  res = await sw.fetchEv('/api/state', { headers: { 'If-None-Match': '"s1"' } }); ok(res.status === 304, 'no network and the page already has exactly that data: 304 (nothing to redraw)');
  res = await sw.fetchEv('/api/state', { headers: { 'If-None-Match': '"old"' } }); ok(res.status === 200 && (await res.json()).DB, 'no network and the page has older data: it gets the saved copy');
  sw.reset(); sw.setNet(() => json({ DB: { trucks: [] } }, 200, { ETag: '"s2"' })); res = await sw.fetchEv('/api/state'); await sleep(10);
  ok((await res.json()).DB.trucks.length === 0 && sw.told.includes('live'), 'the network is back: the new data is used and the page is told');
  sw.setNet(() => json({ error: 'x' }, 500)); res = await sw.fetchEv('/api/state'); ok(res.status === 500 && sw.stores.get('tf-data').has('/api/state'), 'a server error is passed on as it is and does not wipe the saved copy');
  sw.setNet(() => json({ error: 'auth' }, 401)); res = await sw.fetchEv('/api/me'); ok(res.status === 401 && !sw.stores.has('tf-data'), 'the session is over (401): everything saved is removed');
  sw.setNet(() => json({ DB: {} }, 200, { ETag: '"s3"' })); await sw.fetchEv('/api/state'); ok(sw.stores.get('tf-data').has('/api/state'), '… and after the next sign-in it is kept again');
  await sw.msg({ tf: 'clear' }); ok(!sw.stores.has('tf-data'), 'signing out (a message from the page) removes the saved data');
  await sw.msg({ tf: 'keep', on: false }); sw.setNet(() => json({ DB: {} }, 200, { ETag: '"s4"' })); await sw.fetchEv('/api/state'); ok(!(sw.stores.get('tf-data') || new Map()).has('/api/state'), 'with “keep data” switched off nothing is saved');
  sw.setNet(null);
  { let threw = false; try { const x = await sw.fetchEv('/api/state'); threw = x && x.type === 'error'; } catch (e) { threw = true; } ok(threw, 'nothing saved + no network = a network error (as without a service worker)'); }
  await sw.msg({ tf: 'keep', on: true });

  // writes, other API calls, files: never touched
  sw.reset(); sw.setNet(() => json({ ok: true }));
  ok(sw.fetchEv('/api/sync', { method: 'POST' }) === null, 'saving (POST) is not touched');
  ok(sw.fetchEv('/api/invoices') === null && sw.fetchEv('/api/files/abc') === null && sw.fetchEv('/api/backup/download') === null && sw.fetchEv('/api/history?c=inv&id=x') === null, 'other API calls and files are not touched');
  ok(sw.fetchEv('/tg/hook', { method: 'POST' }) === null && sw.fetchEv('/healthz') === null, 'the Telegram hook and the health check are not touched');
  { const cross = new Request('https://evil.test/api/state'); let p = null; sw.fire('fetch', { request: cross, respondWith: x => { p = x; } }); ok(p === null, 'other sites’ requests are not touched'); }

  // the page: the network first, the saved copy when offline
  sw.setNet(html); res = await sw.fetchEv('/fleet', { nav: true }); ok((await res.text()).includes('app') && sw.stores.get('tf-shell-v6-1').has('/shell'), 'opening a page: the network answers and the page is kept');
  sw.reset(); sw.setNet(null); res = await sw.fetchEv('/invoices', { nav: true }); await sleep(10); ok((await res.text()).includes('app') && sw.told.includes('cache'), 'no network: any page of the app opens from the saved copy');
  ok(sw.fetchEv('/api/backup/download', { nav: true }) === null && sw.fetchEv('/vendor/x.js', { nav: true }) === null, 'a download link opened in the tab is not replaced by the app');
  sw.setNet(() => new Response('not found', { status: 404, headers: { 'Content-Type': 'text/plain' } })); await sw.fetchEv('/nope', { nav: true }); sw.setNet(null); res = await sw.fetchEv('/x', { nav: true }); ok((await res.text()).includes('app'), 'a 404 page is never kept as the app');
  { const sw2 = mk(); sw2.setNet(null); const x = await sw2.fetchEv('/dashboard', { nav: true }); ok(x.status === 503, 'nothing saved yet and no network: a short “offline” answer'); }

  // static files: the saved copy first
  sw.reset(); sw.setNet(() => new Response('font', { status: 200 })); res = await sw.fetchEv('/vendor/fonts/fonts.css'); await res.text(); await sleep(10);
  sw.setNet(null); res = await sw.fetchEv('/vendor/fonts/fonts.css'); ok((await res.text()) === 'font', 'files under /vendor are kept and used without network');

  // a tap on a notification brings the app forward
  { let closed = false, opened = null, w = null; const nsw = mk(); nsw.fire('notificationclick', { notification: { close: () => { closed = true; }, data: { url: '/alerts' } }, waitUntil: x => { w = x; } }); await w; ok(closed, 'a tapped notification is closed and the app is brought forward'); }

  H.finish();
})().catch(e => { console.error(e); process.exit(1); });
