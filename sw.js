// Offline-First Service Worker (V1.6)
// Network-first with short timeout so online users always see fresh code after a deploy,
// while offline/weak-network mobile users still fall back to the cached app shell seamlessly.
const CACHE_NAME = 'asset-pilot-shell-v1.6';
const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon.svg',
  './css/styles.css',
  './js/math.js',
  './js/quotes.js',
  './js/crypto-sync.js',
  './js/storage.js',
  './js/app.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        SHELL_ASSETS.map((url) =>
          fetch(new Request(url, { cache: 'reload' })).then((res) => {
            if (res && res.ok) return cache.put(url, res);
          })
        )
      )
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Never cache live market quotes or GitHub sync API calls
  if (url.origin !== self.location.origin) return;
  if (event.request.method !== 'GET') return;

  // Network-first for app shell so updates apply immediately on refresh;
  // fall back to cache when offline or if network fails.
  event.respondWith(
    fetch(event.request.url, { cache: 'no-cache' })
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
