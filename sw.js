// Service worker: guarda la app en el dispositivo para que abra al instante
// y funcione sin internet (los datos ya viven en IndexedDB).
// Cambia VERSION cada vez que publiques cambios para que se actualice.
const VERSION = 'v2-2026-12-09';
const CORE = [
  './', './index.html', './ciclicos.html', './manifest.webmanifest',
  './css/app.css', './js/app.js', './js/core.js', './js/store.js', './js/excel.js', './js/firebase-config.js',
  './lib/exceljs.min.js', './lib/jszip.min.js', './lib/FileSaver.min.js',
  './img/icono.svg', './img/icono-192.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// Mismo origen: responde desde caché y actualiza en segundo plano.
// Otros orígenes (Firebase, CDNs de los módulos antiguos): red normal.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const hit = await cache.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then(r => { if (r.ok) cache.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
