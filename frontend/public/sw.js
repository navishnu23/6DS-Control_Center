/* 6DS Control Center service worker.
 *
 * Caches ONLY the app's own static files (the HTML shell, hashed JS/CSS bundles, icons, logo). It never stores
 * or answers /api requests or the /ws WebSocket: vehicle, swap and user data always come live from the server,
 * nothing private is kept on the device, and no swap can be performed offline.
 */
// replaced with a unique build id by vite.config.ts, so every new build is detected as an update
const VERSION = 'sixds-__BUILD_ID__'
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/brand/sun-mobility-logo.png', '/brand/sun-mobility-emblem.png',
  '/icons/icon-192.png', '/icons/icon-512.png']

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).catch(() => {}))
})

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k)
    await self.clients.claim()
  })())
})

self.addEventListener('message', (e) => { if (e.data === 'SKIP_WAITING') self.skipWaiting() })

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return // writes always go straight to the server
  const url = new URL(req.url)
  if (url.origin !== location.origin) return
  if (url.pathname.startsWith('/api/') || url.pathname === '/ws' || url.pathname === '/sw.js') return // never cached

  // hashed build files never change: cache first
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/') || url.pathname.startsWith('/brand/')) {
    e.respondWith(caches.open(VERSION).then(async (c) => {
      const hit = await c.match(req)
      if (hit) return hit
      const res = await fetch(req)
      if (res.ok) c.put(req, res.clone())
      return res
    }))
    return
  }
  // pages: network first (always the newest app), cached shell only when offline
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put('/index.html', copy)) }
      return res
    }).catch(async () => (await caches.match('/index.html')) || new Response('Offline', { status: 503 })))
  }
})
