// Network first so updates show up immediately; cached shell only when the server is unreachable.
const C = 'tmuxlab-v24';
self.addEventListener('install', () => self.skipWaiting());
// older caches could hold sign-in links with their key in the address
self.addEventListener('activate', (e) => e.waitUntil(caches.keys()
  .then((all) => Promise.all(all.filter((k) => k.startsWith('tmuxlab-') && k !== C).map((k) => caches.delete(k))))
  .then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(C).then((c) => c.put(e.request.url.split('#')[0], copy)); }
    return r;
  }).catch(() => caches.match(e.request)));
});
