function pushUrlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((char) => char.charCodeAt(0)));
}

window.poolCoachPush = {
  onTap: null,
  onShown: null,
  get permission() {
    return 'Notification' in window ? Notification.permission : 'unsupported';
  },
  get timeZone() {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  },
  async subscribe(vapidPublicKey) {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
    if (!vapidPublicKey) return null;
    const registration = await navigator.serviceWorker.register('/push/sw.js', { scope: '/push/' });
    await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: pushUrlBase64ToUint8Array(vapidPublicKey),
      });
    }
    const json = subscription.toJSON();
    return {
      endpoint: json.endpoint,
      p256dh: json.keys?.p256dh,
      auth: json.keys?.auth,
    };
  },
  async unsubscribe() {
    if (!('serviceWorker' in navigator)) return false;
    const registration = await navigator.serviceWorker.getRegistration('/push/');
    const subscription = await registration?.pushManager.getSubscription();
    return subscription ? subscription.unsubscribe() : true;
  },
};

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (event) => {
    const data = event.data;
    if (data?.type === 'tap' && typeof data.payload === 'string') {
      window.poolCoachPush.onTap?.(data.payload);
    } else if (data?.type === 'shown') {
      window.poolCoachPush.onShown?.();
    }
  });
}
