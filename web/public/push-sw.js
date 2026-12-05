self.addEventListener('push', event => {
  if (!event.data) return;
  event.waitUntil((async () => {
    const data = event.data.json();
    const response = await fetch('/api/push/device', {credentials: 'same-origin', cache: 'no-store'});
    if (!response.ok || (await response.json()).id !== data.device) return;
    await self.registration.showNotification(data.title, {
      body: 'แตะเพื่อเปิด RINLYN Secretary', icon: '/push-icon-192.png',
      tag: data.tag, data: {path: data.path},
    });
  })());
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL(event.notification.data.path, self.location.origin);
  if (target.origin === self.location.origin) event.waitUntil(self.clients.openWindow(target.href));
});
