/**
 * firebase-messaging-sw.js — background push for the panel.
 *
 * MUST sit at the SITE ROOT (https://your-site/firebase-messaging-sw.js): that path is what the
 * Firebase SDK registers, and a service worker cannot control paths above itself.
 *
 * Fill in the three values below from Firebase Console → Project settings → General → Your apps.
 * None of them is a secret (they are public identifiers, exactly like in the page itself).
 *
 * The compat build is used because that is the one Google documents for this file. The version is
 * pinned on purpose — do not switch it to a floating version.
 */
importScripts('https://www.gstatic.com/firebasejs/12.19.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/12.19.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'REPLACE_ME',
  projectId: 'REPLACE_ME',
  messagingSenderId: 'REPLACE_ME',
  appId: 'REPLACE_ME',
});

const messaging = firebase.messaging();

/**
 * Data-only messages land here. The server sends BOTH `notification` and `data`, so in most browsers
 * the notification is shown automatically; this handler is the fallback that keeps the Hebrew text
 * and the click target identical.
 */
messaging.onBackgroundMessage((payload) => {
  const n = payload.notification || {};
  const d = payload.data || {};
  const title = n.title || 'עדכון חדש';
  self.registration.showNotification(title, {
    body: n.body || '',
    icon: '/pwa/icons/icon-192.png',
    badge: '/pwa/icons/icon-192.png',
    dir: 'rtl',
    lang: 'he',
    tag: d.kind || 'suite',
    data: { path: d.path || '/panel/' },
  });
});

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
