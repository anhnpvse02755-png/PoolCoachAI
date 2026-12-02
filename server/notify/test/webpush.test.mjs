import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createPublicKey, randomBytes, verify } from 'node:crypto';
import webPush from 'web-push';
import { createSenders, createWebPushSender, pushTopic, pushUrgency, ttlSeconds } from '../src/webpush.mjs';

function setup(status, headers = {}) {
  let call;
  const sender = createWebPushSender({
    vapid: { subject: 'mailto:ops@example.com', publicKey: 'pub', privateKey: 'priv' },
    implementation: {
      generateRequestDetails(subscription, payload, options) {
        return {
          endpoint: subscription.endpoint,
          method: 'POST',
          headers: { 'content-encoding': options.contentEncoding, 'content-type': 'application/octet-stream' },
          body: Buffer.from(payload),
        };
      },
    },
    fetch: async (...args) => {
      call = args;
      return new Response('', { status, headers });
    },
  });
  return { sender, get call() { return call; } };
}

test('push topic, urgency, and TTL are stable and bounded', () => {
  assert.match(pushTopic('schedule', 'x'), /^[A-Za-z0-9_-]{32}$/);
  assert.equal(pushUrgency('schedule'), 'high');
  assert.equal(pushUrgency('recommendation'), 'normal');
  assert.equal(ttlSeconds('2026-12-01T00:01:00Z', new Date('2026-12-01T00:00:00Z')), 60);
});

test('2xx sends, gone statuses prune, retry responses parse Retry-After', async () => {
  const device = { endpoint: 'https://push.example', key_p256dh: 'p', key_auth: 'a' };
  assert.deepEqual(await setup(201).sender.send(device, { body: 'b' }, {}), { status: 'sent' });
  assert.deepEqual(await setup(410).sender.send(device, {}, {}), { status: 'gone', code: 410 });
  assert.deepEqual(
    await setup(429, { 'retry-after': '5' }).sender.send(device, {}, {}),
    { status: 'retry', code: 429, retryAfterMs: 5000 },
  );
  assert.deepEqual(await setup(400).sender.send(device, {}, {}), { status: 'failed', code: 400 });
});

test('oversized messages are not transmitted', async () => {
  const configured = setup(201);
  const result = await configured.sender.send(
    { endpoint: 'https://push.example', key_p256dh: 'p', key_auth: 'a' },
    { body: 'x'.repeat(3100) },
    {},
  );
  assert.deepEqual(result, { status: 'failed', code: 'payload_too_large' });
  assert.equal(configured.call, undefined);
});

test('real web-push creates aes128gcm payload and a valid VAPID JWT', async () => {
  const vapid = webPush.generateVAPIDKeys();
  const receiver = createECDH('prime256v1');
  receiver.generateKeys();
  const auth = randomBytes(16);
  let request;
  const sender = createWebPushSender({
    vapid: { ...vapid, subject: 'mailto:ops@example.com' },
    fetch: async (url, init) => {
      request = { url, init };
      return new Response('', { status: 201 });
    },
  });
  const result = await sender.send({
    endpoint: 'https://fcm.googleapis.com/fcm/send/subscription',
    key_p256dh: receiver.getPublicKey().toString('base64url'),
    key_auth: auth.toString('base64url'),
  }, {
    v: 1,
    deliveryId: 'delivery',
    title: 'PoolCoachAI',
    body: 'Reminder',
  }, {
    ttlSeconds: 3600,
    topic: 'topic_123',
    urgency: 'normal',
  });

  assert.deepEqual(result, { status: 'sent' });
  const headers = Object.fromEntries(
    Object.entries(request.init.headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
  assert.equal(headers['content-encoding'], 'aes128gcm');
  assert.equal(headers.ttl, 3600);
  assert.ok(Buffer.isBuffer(request.init.body));

  const authHeader = headers.authorization;
  const jwt = authHeader.slice('vapid t='.length).split(',')[0];
  const [encodedHeader, encodedPayload, encodedSignature] = jwt.split('.');
  const signature = Buffer.from(encodedSignature, 'base64url');
  const publicBytes = Buffer.from(vapid.publicKey, 'base64url');
  const publicKey = createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: publicBytes.subarray(1, 33).toString('base64url'),
      y: publicBytes.subarray(33, 65).toString('base64url'),
      ext: true,
    },
    format: 'jwk',
  });
  assert.equal(verify(
    'sha256',
    Buffer.from(`${encodedHeader}.${encodedPayload}`),
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    signature,
  ), true);
  const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  assert.equal(payload.aud, 'https://fcm.googleapis.com');
  assert.equal(payload.sub, 'mailto:ops@example.com');
  assert.ok(payload.exp <= Math.floor(Date.now() / 1000) + 24 * 60 * 60);
});

test('senderFor returns null for an unavailable channel', () => {
  const web = {};
  const senders = createSenders({ web });
  assert.equal(senders.senderFor('web'), web);
  assert.equal(senders.senderFor('fcm'), null);
});
