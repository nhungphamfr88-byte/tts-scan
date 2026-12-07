const cacheName = 'tts-scan-app-v4';
const shell = ['./app.html', './direct-peer.js?v=2', './scanner.js?v=4', './app.webmanifest', './icon-192.png', './icon-512.png'];
const urls = new Set(shell.map(file => new URL(file, self.location).href));

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(key => key.startsWith('tts-scan-app-') && key !== cacheName).map(key => caches.delete(key)))
  ).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || !urls.has(event.request.url)) return;
  event.respondWith(fetch(event.request).catch(() => caches.open(cacheName).then(cache => cache.match(event.request))));
});
