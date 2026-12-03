/**
 * sw.js — the panel's service worker: an offline shell, nothing more.
 *
 * Rules it follows:
 *   * ONLY same-origin GET requests are cached. Firebase, Google and the callables are never cached
 *     (a cached lead list would be a stale lead list, and a cached auth response would be a bug).
 *   * HTML uses network-first with an offline fallback, so a deploy is picked up immediately.
 *   * the module files use stale-while-revalidate, so the panel opens instantly on a phone.
 *
 * Copy this file to the SITE ROOT (/sw.js) — a service worker can only control the paths below it.
 * Push notifications are handled by firebase-messaging-sw.js, which must ALSO be at the root.
 */
const VERSION = 'suite-v1';
const SHELL = ['/panel/', '/panel/index.html', '/panel/panel.js', '/panel/panel.css.js', '/pwa/offline.html', '/pwa/manifest.webmanifest', '/pwa/icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION).then((c) => Promise.allSettled(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' }))))).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // never cache Google / the callables
  const isHtml = req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html');

  if (isHtml) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('/pwa/offline.html')))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((hit) => {
      const fresh = fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(VERSION).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => hit);
      return hit || fresh;
    })
  );
});

/** A notification click opens the panel (or focuses it if it is already open). */
self.addEventListener('notificationclick', (event) => {
  const path = (event.notification && event.notification.data && event.notification.data.path) || '/panel/';
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) if (c.url.includes('/panel/') && 'focus' in c) return c.focus();
      return self.clients.openWindow(path);
    })
  );
});
