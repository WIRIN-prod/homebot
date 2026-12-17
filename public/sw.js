// Only for notifications: phones can show them only through a service worker, and a tap has to bring Homebot back.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { key, session, url } = event.notification.data || {};
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(([client]) => {
    if (!client) return self.clients.openWindow(url || (session ? `/?${/^s_/.test(session) ? 's' : 'term'}=${encodeURIComponent(session)}` : '/'));
    client.postMessage({ homebot: 'open', key, url });
    return client.focus();
  }));
});
