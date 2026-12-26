/* Offline support: the app opens without internet (bill reading and Drive still need internet).
   App files: ALWAYS revalidated against the network when online (so updates show at once,
   even behind GitHub Pages / browser HTTP caching); saved copy is used only when offline.
   Google/Gemini requests are never cached. */
const VERSION = 'pb-v85';
const SHELL = ['./', 'index.html', 'css/app.css', 'js/qrcode.js', 'js/db.js', 'js/h1.js', 'js/license.js', 'js/import.js', 'js/ai.js', 'js/backup.js', 'js/app.js', 'js/sales.js', 'js/credit.js', 'js/profit.js', 'js/reports.js', 'js/sync.js', 'js/scanner.js', 'js/barcode.js', 'js/compare.js', 'manifest.json', 'icon.svg', 'icon-192.png', 'icon-512.png'];
// Cache fresh copies on install (bypass the HTTP cache so a new version never installs stale files).
self.addEventListener('install', e => e.waitUntil(
  caches.open(VERSION).then(c => Promise.all(SHELL.map(u =>
    fetch(u, { cache: 'reload' }).then(r => { if (r.ok) return c.put(u, r); }).catch(() => {})
  ))).then(() => self.skipWaiting())
));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== VERSION).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('message', e => { if (e.data === 'SKIP_WAITING') self.skipWaiting(); });
self.addEventListener('fetch', e => {
  const req = e.request;
  const u = new URL(req.url);
  if (req.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.startsWith('/visits/')) return;   // the separate "দোকান ডায়েরি" app has its own service worker
  // Network-first with forced revalidation: 'no-cache' makes the browser check the server
  // every time (cheap 304 when unchanged), so a new app version is never masked by a stale
  // HTTP-cached file. Falls back to the saved copy only when the network fails (offline).
  e.respondWith(caches.open(VERSION).then(c =>
    fetch(req, { cache: 'no-cache' }).then(r => { if (r.ok) c.put(req, r.clone()); return r; })
      .catch(async () => (await c.match(req, { ignoreSearch: true })) || (req.mode === 'navigate' ? c.match('index.html') : Response.error()))
  ));
});
