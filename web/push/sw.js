const SW_VERSION = 'poolcoachai-push-v1';
const SHOWN_CHANNEL = 'pcai-push';

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', event => {
  event.waitUntil((async () => {
    let data = {};
    try {
      data = event.data ? event.data.json() : {};
    } catch {
      return;
    }
    if (data.v !== 1 || typeof data.deliveryId !== 'string') return;

    const title = typeof data.title === 'string' ? data.title : 'PoolCoachAI';
    const body = typeof data.body === 'string' ? data.body : '';
    const payload = typeof data.payload === 'string' ? data.payload : '';
    const notificationId = String(data.notificationId ?? data.deliveryId);
    const shownAt = new Date().toISOString();
    await self.registration.showNotification(title, {
      body,
      tag: notificationId,
      data: {
        deliveryId: data.deliveryId,
        notificationId,
        kind: data.kind,
        key: data.key,
        payload,
        ackUrl: data.ackUrl,
      },
    });

    const subscription = await self.registration.pushManager.getSubscription();
    if (subscription && typeof data.ackUrl === 'string') {
      try {
        await fetch(data.ackUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            endpoint: subscription.endpoint,
            deliveryId: data.deliveryId,
          }),
        });
      } catch {
        // The browser notification was already shown; the server can only under-report it.
      }
    }
    const shown = {
      type: 'shown',
      deliveryId: data.deliveryId,
      notificationId,
      kind: data.kind,
      key: data.key,
      title,
      body,
      shownAt,
      payload,
    };
    try {
      const channel = new BroadcastChannel(SHOWN_CHANNEL);
      channel.postMessage(shown);
      channel.close();
    } catch {
      // Some older browser engines do not implement BroadcastChannel in workers.
    }
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) client.postMessage(shown);
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const data = event.notification.data ?? {};
  const payload = typeof data.payload === 'string' ? data.payload : '';
  const target = payload ? `/?n=${encodeURIComponent(payload)}` : '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async clients => {
      const client = clients.find(candidate => 'focus' in candidate);
      if (client) {
        client.postMessage({ type: 'tap', payload });
        return client.focus();
      }
      return self.clients.openWindow(target);
    }),
  );
});
