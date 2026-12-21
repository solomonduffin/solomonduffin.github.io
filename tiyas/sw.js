// Newest files when online, saved copies when not.
const NAME = 'tiyas';
const FILES = ['./', 'style.css', 'app.js', 'audio.js', 'dsp.js', 'ear.js', 'zip.js', 'phrases.js', 'manifest.webmanifest', 'fonts/anybody.woff2', 'fonts/hanken.woff2', 'icon-180.png'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(NAME).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith((async () => {
    const cache = await caches.open(NAME);
    try {
      const r = await fetch(e.request, { cache: 'no-cache' }); // always check for an update
      if (r.ok) cache.put(e.request, r.clone());
      return r;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: true })) ?? Response.error();
    }
  })());
});
