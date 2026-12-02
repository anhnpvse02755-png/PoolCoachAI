import { createHash } from 'node:crypto';
import webPush from 'web-push';

const MAX_PAYLOAD_BYTES = 3000;
const MAX_TTL_SECONDS = 2_419_200;

export function pushTopic(kind, key) {
  return createHash('sha256')
    .update(`${kind}:${key}`)
    .digest('base64url')
    .slice(0, 32);
}

export function pushUrgency(kind) {
  return kind === 'schedule' || kind === 'streak' ? 'high' : 'normal';
}

export function ttlSeconds(validUntilUtcIso, now) {
  const seconds = Math.floor((new Date(validUntilUtcIso).getTime() - now.getTime()) / 1000);
  return Math.min(MAX_TTL_SECONDS, Math.max(60, seconds));
}

export function createWebPushSender({
  vapid,
  fetch = globalThis.fetch,
  timeoutMs = 10_000,
  implementation = webPush,
}) {
  return {
    async send(device, message, { ttlSeconds: ttl, topic, urgency }) {
      const payload = JSON.stringify(message);
      if (Buffer.byteLength(payload, 'utf8') > MAX_PAYLOAD_BYTES) {
        return { status: 'failed', code: 'payload_too_large' };
      }
      let details;
      try {
        details = implementation.generateRequestDetails(
          {
            endpoint: device.endpoint,
            keys: {
              p256dh: device.key_p256dh ?? device.p256dh_key,
              auth: device.key_auth ?? device.auth_key,
            },
          },
          payload,
          {
            vapidDetails: vapid,
            TTL: ttl,
            topic,
            urgency,
            contentEncoding: 'aes128gcm',
          },
        );
      } catch {
        return { status: 'failed', code: 'invalid_subscription' };
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(details.endpoint, {
          method: details.method,
          headers: details.headers,
          body: details.body,
          signal: controller.signal,
        });
        if (response.status >= 200 && response.status < 300) return { status: 'sent' };
        if (response.status === 404 || response.status === 410) {
          return { status: 'gone', code: response.status };
        }
        if (response.status === 429 || response.status >= 500) {
          const retryAfter = Number(response.headers.get('retry-after'));
          return {
            status: 'retry',
            code: response.status,
            retryAfterMs: Number.isFinite(retryAfter)
              ? Math.min(60_000, Math.max(0, retryAfter * 1000))
              : 0,
          };
        }
        return { status: 'failed', code: response.status };
      } catch (error) {
        return {
          status: 'failed',
          code: error?.name === 'AbortError' ? 'timeout' : 'network',
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function createSenders({ web, fcm = null }) {
  return {
    senderFor(channel) {
      if (channel === 'web') return web;
      if (channel === 'fcm') return fcm;
      return null;
    },
  };
}
