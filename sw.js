// Service worker: guarda la app en el dispositivo para que abra rápido y sin internet.
// Cambia VERSION cada vez que publiques cambios para que se actualice.
const VERSION = 'v29-2026-12-11';
const CORE = [
  './css/app.css', './css/panel.css', './css/modulos.css', './js/app.js', './js/auth.js', './js/en-panel.js', './js/modulo.js',
  './js/icons.js', './js/core.js', './js/store.js', './js/excel.js', './js/firebase-config.js',
  './lib/exceljs.min.js', './lib/xlsx.mini.min.js', './lib/jszip.min.js', './lib/FileSaver.min.js', './img/icono.svg', './img/icono-192.png', './plantillas/ciclico-base.xlsx',
];

self.addEventListener('install', (e) => {
  // cache:'reload' = pedir cada archivo al servidor, sin usar copias viejas del navegador
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(CORE.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

// Copia limpia de una respuesta que vino de una redirección (los navegadores no aceptan
// una respuesta "redirigida" al abrir una página).
async function limpia(r) {
  if (!r || !r.redirected) return r;
  return new Response(await r.blob(), { status: r.status, statusText: r.statusText, headers: r.headers });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;

  // Páginas: primero internet (siempre la versión nueva); si no hay señal, la copia guardada.
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      try {
        const r = await limpia(await fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }));
        if (r.ok) cache.put(url.pathname.replace(/\.html$/, ''), r.clone());
        return r;
      } catch (err) {
        return (await cache.match(url.pathname.replace(/\.html$/, ''))) || (await cache.match('./'))
          || new Response('Sin conexión', { status: 503 });
      }
    })());
    return;
  }

  // Archivos (js, css, librerías): copia guardada al instante y se actualiza en segundo plano.
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const hit = await cache.match(req, { ignoreSearch: true });
    const net = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then(async r => { r = await limpia(r); if (r.ok) cache.put(req, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
