/// <reference lib="webworker" />
import { precacheAndRoute, cleanupOutdatedCaches, createHandlerBoundToURL } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { clientsClaim } from 'workbox-core';

// The service worker: the small piece of Riley that keeps running when Riley is closed.
//
// It does two jobs. The first is the one it always did — hold the app's files so the
// screen appears instantly and works on a bad connection. Vite used to write this file
// for us; it is written by hand now only because the second job cannot be generated:
// receiving a notification while the app is shut, and opening the right chat when the
// notification is tapped.
//
// Nothing secret lives here. The file is served to every browser, so the notice arrives
// already written by the server and this only shows it.

// ---------- the app's files (job one, unchanged in behaviour) ----------
self.skipWaiting();
clientsClaim();
cleanupOutdatedCaches();
const files = self.__WB_MANIFEST;
precacheAndRoute(files);
// On the dev server nothing is precached, and binding to a page that is not there stops the
// whole worker from starting (so notifications could never be tried on localhost).
const hasApp = files.some((f) => (f.url || f) === 'index.html');

// Any address the user navigates to is answered with the app itself — except /api, which
// must always reach the real server. This is the same rule the generated worker had.
if (hasApp) registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html'), { denylist: [/^\/api/] }));

// A page that is open when this worker takes over still runs the version before it. Pages from
// 2026-12-16 on move by themselves (lib/update.js) and say so when asked here. Older ones cannot,
// so they are reloaded. Never the public pages, where somebody may be half way through a form.
const PUBLIC = /^\/(apply|sign|portal)(\/|$)/i;
const movesItself = (page) => new Promise((done) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => done(true);
  setTimeout(() => done(false), 1500);
  page.postMessage({ type: 'moves-itself' }, [port2]);
});
self.addEventListener('activate', (event) => event.waitUntil((async () => {
  await self.clients.claim();
  const pages = await self.clients.matchAll({ type: 'window' });
  await Promise.all(pages.filter((p) => !PUBLIC.test(new URL(p.url).pathname)).map(async (p) => {
    // Not waited for: the reload itself waits until this worker is ready.
    if (!(await movesItself(p))) p.navigate(p.url).catch(() => {});
  }));
})()));

// ---------- notifications (job two) ----------

// One notice, already addressed and written by server/push.js.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data?.text() }; }

  // A browser will show its own blunt "This site has been updated in the background" if
  // we receive a push and show nothing, so there is always a notification, even if the
  // payload arrived empty.
  // Closing the one already showing before putting up the next matters on a Mac: there,
  // Chrome swaps the text of a same-tag notification in silence, so every message after
  // the first in a chat arrived with no banner at all. Closed and shown fresh, it pops up.
  const tag = data.tag || 'jarvis';
  if (data.url?.startsWith('/portal')) self.navigator.setAppBadge?.().catch(() => {}); // a dot on the tenants' app, gone when they open it
  event.waitUntil(self.registration.getNotifications({ tag })
    .then((open) => open.forEach((n) => n.close()), () => {})
    .then(() => self.registration.showNotification(data.title || 'JNRPro', {
    body: data.body || 'You have a new message',
    // The tag is the chat. A second message from the same chat replaces the first rather
    // than stacking up ten notices while someone is typing a paragraph one line at a time.
    tag,
    renotify: true,
    icon: data.icon || '/icons/icon-192.png', // the tenants' app has its own (server/tenantApp.js)
    // Android paints the status-bar badge as one flat colour from the image's see-through
    // parts, so the full square app icon came out as a white box. This is the outline alone.
    badge: data.badge || '/icons/badge-96.png',
    data: { url: data.url || '/' },
    // A new job for maintenance: it stays until tapped and buzzes hard. An iPhone ignores both and rings as usual,
    // which is why the server rings again every few minutes until the job is accepted (server/workOrders.js).
    ...(data.loud ? { requireInteraction: true, vibrate: [600, 200, 600, 200, 600, 200, 900] } : {}),
  })));
});

// Tapping it. If Riley is already open somewhere, that window is brought forward and
// told which chat to show; opening a second copy of the app instead would lose whatever
// the person was in the middle of.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // The staff app and the tenants' (/portal) are two apps on one site: each opens its own notices.
    const portal = (address) => /^\/portal(\/|$)/.test(new URL(address, self.location.origin).pathname);
    const mine = open.find((c) => new URL(c.url).origin === self.location.origin && portal(c.url) === portal(url));
    if (mine) {
      await mine.focus();
      mine.postMessage({ type: 'notification', url });
      return;
    }
    await self.clients.openWindow(url);
  })());
});
