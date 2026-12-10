// Scout & Spray — service worker
// Makes the app shell installable and gives it an offline-friendly cache.
// Bump CACHE_VERSION any time the precached file list below changes, so
// returning visitors pick up the new files instead of stale cached ones.
const CACHE_VERSION = 'v10';
const CACHE_NAME = `scout-spray-${CACHE_VERSION}`;

// The app shell: pages + styles + scripts + icons needed to open the app
// and navigate between its pages without a network round trip.
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/my-farms.html',
  '/library.html',
  '/labels.html',
  '/game.html',
  '/planner.html',
  '/manifest.json',
  '/css/map-engine.css',
  '/js/map-engine.js',
  '/js/tier.js',
  '/images/icons/icon-192.png',
  '/images/icons/icon-512.png',
  '/images/icons/icon-maskable-512.png',
  '/images/icons/apple-touch-icon.png',
  '/images/icons/settings-gear.png',
  '/images/tractors/yellow.png',
  '/images/tractors/green.png',
  '/images/tractors/red.png',
  '/images/tractors/orange.png',
  '/images/tractors/teal.png',
  '/images/tractors/blue.png',
  '/images/tractors/purple.png',
  '/images/tractors/pink.png',
  '/images/tractors/white.png',
  '/images/tractors/gray.png',
  '/images/tractors/olive.png',
  '/images/tractors/brown.png',
  '/images/tractors/tan.png',
  '/images/tractors/rare-crown.png',
  '/images/tractors/rare-diamond.png',
  '/images/tractors/rare-wheat.png',
  '/images/tractors/festive-wreath.png',
  '/images/tractors/festive-candycane.png',
  '/images/tractors/festive-santa.png',
  '/images/animals/cow.png',
  '/images/animals/sheep.png',
  '/images/animals/pig.png',
  '/images/animals/rabbit.png',
  '/images/wagon/hay-wagon.png',
  '/images/maize/maize.png',
  '/images/border/hedge.png',
  '/images/border/gate.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(
        names
          .filter((name) => name.startsWith('scout-spray-') && name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;

  // Only handle GET requests for our own origin. Everything else (weather
  // APIs, geocoding, map tiles, Netlify functions, third-party scripts)
  // goes straight to the network, untouched, so that data always stays live.
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) {
    return;
  }

  // Pages (the actual HTML documents) are network-first: during active
  // development the file on disk changes constantly, and cache-first meant
  // a reload could silently show a stale page — confusing when it looks
  // like a fix "didn't take" or even reverted. One reload now always shows
  // what's actually on disk; only falls back to the cache if offline.
  const isPage = req.mode === 'navigate' || req.destination === 'document' ||
    (req.headers.get('accept') || '').includes('text/html');
  if (isPage) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // Everything else (images, css, js) stays cache-first for instant loads,
  // refreshing the cache in the background so the next visit picks up any
  // change without waiting on it now — these change far less often than
  // the pages do, so staleness here isn't the confusing kind.
  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => cached); // offline: fall back to whatever's cached
      return cached || network;
    })
  );
});
