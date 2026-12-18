// Guarda la app en el celular para que abra sin internet.
// Con internet siempre usa la versión más nueva.
const COPIA = 'mi-joule'
const ARCHIVOS = ['./', 'app.css', 'manifest.webmanifest', 'iconos/icono.svg', 'iconos/icono-180.png',
  'js/app.js', 'js/joule.js', 'js/protocolo.js', 'js/reloj.js', 'js/simulador.js']

self.addEventListener('install', (e) => {
  self.skipWaiting()
  e.waitUntil(caches.open(COPIA).then((c) => c.addAll(ARCHIVOS)))
})
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return
  e.respondWith((async () => {
    const copia = await caches.open(COPIA)
    try {
      const r = await fetch(e.request, { cache: 'no-cache' })
      if (r.ok) copia.put(e.request, r.clone())
      return r
    } catch {
      return (await copia.match(e.request, { ignoreSearch: true })) ?? Response.error()
    }
  })())
})
