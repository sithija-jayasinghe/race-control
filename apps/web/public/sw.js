// Shows approval notifications, also when no Race Control page is open. That's all it does: it never
// answers requests or caches anything, so it can't serve an old version of the app.

self.addEventListener('install', () => self.skipWaiting());

/** The notification to show. Every push must show one (iPhone requires it), even if it can't be read. */
function readMessage(event) {
  try {
    const { title, body, path, tag } = event.data.json();
    if (title && path) return { title, body, path, tag };
  } catch {
    // Fall through.
  }
  return { title: 'An agent needs your OK', body: 'Open Race Control to answer.', path: '/', tag: undefined };
}

self.addEventListener('push', (event) => {
  const { title, body, path, tag } = readMessage(event);
  event.waitUntil(self.registration.showNotification(title, { body, tag, icon: '/icon-192.png', badge: '/badge.png', data: { path } }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const home = self.location.origin;
  const wanted = new URL(event.notification.data?.path ?? '/', home);
  // Only ever our own pages.
  const url = wanted.origin === home ? wanted.href : `${home}/`;
  event.waitUntil(
    (async () => {
      const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = pages.find((page) => page.url === url);
      return open ? open.focus() : self.clients.openWindow(url);
    })(),
  );
});
