'use strict';
// TOPGFLEET service worker. It does two things only: the app opens fast (the page and its files are kept), and when the connection is gone
// the app shows the last data it received. Nothing is sent from here and no push message is used.
// - the page and its files:  the network first (so a new version arrives at once), the saved copy when there is no network
// - GET /api/me and GET /api/state: the network first; the last good answer is kept, and shown when there is no network ("offline")
// - everything else (saving, files, Telegram, other /api): not touched, goes straight to the network
// The saved data is removed when the person signs out (the page tells us) and when the server says the session is over (401 / 403).
const V = 'v6-1', SHELL = 'tf-shell-' + V, DATA = 'tf-data';
const PRE = ['/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'];
const OFFLINE_OK = new Set(['/api/me', '/api/state']);
const SKIP_NAV = /^\/(api|tg|vendor|icons|healthz)(\/|$)/;
let off = false;   // the last data request was answered from the saved copy

const tell = m => self.clients.matchAll({ includeUncontrolled: true }).then(cs => cs.forEach(c => c.postMessage({ tf: m }))).catch(() => {});
self.addEventListener('install', e => { e.waitUntil(caches.open(SHELL).then(c => c.addAll(PRE)).catch(() => {}).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil((async () => { for (const k of await caches.keys()) if (k.startsWith('tf-shell-') && k !== SHELL) await caches.delete(k); await self.clients.claim(); })()); });
// the page's wishes: forget the saved data now; keep / do not keep saved data from now on (a marker in its own cache, because this worker can be stopped at any time)
const keepOff = async () => !!(await (await caches.open('tf-cfg')).match('/keep-off'));
self.addEventListener('message', e => {
  const m = e.data || {};
  if (m.tf === 'clear') e.waitUntil(caches.delete(DATA));
  else if (m.tf === 'keep') e.waitUntil(caches.open('tf-cfg').then(c => (m.on === false ? c.put('/keep-off', new Response('1')) : c.delete('/keep-off'))));
});

async function nav(req) {
  const c = await caches.open(SHELL);
  try {
    const r = await fetch(req);
    if (r.ok && /text\/html/i.test(r.headers.get('content-type') || '')) c.put('/shell', r.clone()).catch(() => {});
    return r;
  } catch (er) {
    const m = await c.match('/shell'); if (m) { off = true; tell('cache'); return m; }
    return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
}
async function data(req, url) {
  const c = await caches.open(DATA), key = url.pathname;
  try {
    const r = await fetch(req);
    if (r.status === 200) { if (!(await keepOff())) c.put(key, r.clone()).catch(() => {}); if (off) { off = false; tell('live'); } }
    else if (r.status === 401 || r.status === 403) await caches.delete(DATA);   // the session is over: nothing of it stays on this device
    return r;
  } catch (er) {
    const m = await c.match(key); if (!m) return Response.error();
    off = true; tell('cache');
    const et = m.headers.get('etag'), inm = req.headers.get('if-none-match');
    if (et && inm && et === inm) return new Response(null, { status: 304, headers: { ETag: et, 'X-TF-Cache': '1' } });   // the page already shows exactly this
    const h = new Headers(m.headers); h.set('X-TF-Cache', '1');
    return new Response(await m.blob(), { status: 200, headers: h });
  }
}
async function stale(req) {
  const c = await caches.open(SHELL), m = await c.match(req);
  const net = fetch(req).then(r => { if (r.ok) c.put(req, r.clone()).catch(() => {}); return r; }).catch(() => null);
  return m || (await net) || Response.error();
}
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') { if (!SKIP_NAV.test(url.pathname)) e.respondWith(nav(req)); return; }
  if (OFFLINE_OK.has(url.pathname)) { e.respondWith(data(req, url)); return; }
  if (/^\/(vendor|icons)\//.test(url.pathname) || url.pathname === '/manifest.webmanifest') e.respondWith(stale(req));
});

// a notification the page showed (a new High priority issue, …): a tap brings the app forward
self.addEventListener('notificationclick', e => {
  e.notification.close(); const u = (e.notification.data && e.notification.data.url) || '/alerts';
  e.waitUntil((async () => {
    const cs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of cs) { if ('focus' in c) { await c.focus(); try { if ('navigate' in c) await c.navigate(u); } catch (er) {} return; } }
    await self.clients.openWindow(u);
  })());
});
