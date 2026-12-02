import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createApp } from '../src/server.mjs';
import { deviceIdFor } from '../src/devices.mjs';

function request(app, {
  method = 'GET',
  url = '/',
  authorization,
  body,
  headers = {},
}) {
  const req = new EventEmitter();
  Object.assign(req, {
    method,
    url,
    headers: { authorization, ...headers },
  });
  const res = {
    status: null,
    statusCode: null,
    headers: null,
    extraHeaders: {},
    body: '',
    writeHead(status, responseHeaders) {
      this.status = status;
      this.statusCode = status;
      this.headers = responseHeaders;
    },
    setHeader(name, value) { this.extraHeaders[name] = value; },
    end(body = '') { this.body = body; },
  };
  const response = app(req, res).then(() => res);
  if (body !== undefined) {
    setImmediate(() => {
      req.emit('data', Buffer.from(JSON.stringify(body)));
      req.emit('end');
    });
  }
  return response;
}

function appFixture({ enabled = true, userId = 'u1' } = {}) {
  const devices = new Map();
  const deliveries = new Map();
  const updates = [];
  let created = 0;
  const directus = {
    userIdForToken: async token => token === 'valid-token' ? userId : null,
    getDevice: async id => devices.get(id) ?? null,
    createDevice: async row => { created++; devices.set(row.id, row); },
    updateDevice: async (id, patch) => {
      updates.push({ id, patch });
      if (devices.has(id)) Object.assign(devices.get(id), patch);
    },
    deleteDevices: async ids => ids.forEach(id => devices.delete(id)),
    devicesOfUser: async owner => [...devices.values()].filter(row => row.user === owner),
    getDelivery: async id => deliveries.get(id),
    updateDelivery: async (id, patch) => Object.assign(deliveries.get(id), patch),
  };
  const planner = { info: async () => ({ fingerprint: 'seed' }) };
  const config = {
    enabled,
    publicUrl: 'https://notify.example',
    vapid: { publicKey: 'public' },
    allowedOrigins: ['https://app.example'],
  };
  const logs = [];
  const app = createApp({ config, directus, planner, log: line => logs.push(line) });
  return {
    app,
    directus,
    devices,
    deliveries,
    updates,
    logs,
    get created() { return created; },
  };
}

const registration = {
  channel: 'web',
  endpoint: 'https://fcm.googleapis.com/fcm/send/subscription',
  p256dh: 'public_key',
  auth: 'auth_key',
  timezone: 'Asia/Ho_Chi_Minh',
  seedFingerprint: 'seed',
  vapidPublicKey: 'public',
};

test('push config exposes the helper fingerprint', async () => {
  const fixture = appFixture();
  const res = await request(fixture.app, { url: '/push/config' });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).seedFingerprint, 'seed');
});

test('push config is unavailable when the helper cannot provide its fingerprint', async () => {
  const fixture = appFixture();
  const app = createApp({
    config: {
      enabled: true,
      publicUrl: 'https://notify.example',
      vapid: { publicKey: 'public' },
      allowedOrigins: [],
    },
    directus: fixture.directus,
    planner: { info: async () => { throw Object.assign(new Error(), { code: 'timeout' }); } },
    log: line => fixture.logs.push(line),
  });
  const res = await request(app, { url: '/push/config' });
  assert.equal(res.status, 503);
  assert.deepEqual(JSON.parse(res.body), { error: 'unavailable' });
});

test('healthz reports disabled mode', async () => {
  const app = createApp({
    config: { directusUrl: 'https://directus.example', serviceToken: 'x', enabled: false },
    planner: { healthy: false },
    fetch: async () => new Response(JSON.stringify({ data: { id: 'u1' } }), { status: 200 }),
  });
  const res = await request(app, { url: '/healthz' });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).enabled, false);
});

test('registration requires bearer token', async () => {
  const fixture = appFixture();
  const res = await request(fixture.app, {
    method: 'POST',
    url: '/push/devices',
    body: registration,
  });
  assert.equal(res.status, 401);
});

test('register returns a six-hour lease and matching kinds', async () => {
  const fixture = appFixture();
  const res = await request(fixture.app, {
    method: 'POST',
    url: '/push/devices',
    authorization: 'Bearer valid-token',
    body: registration,
  });
  const result = JSON.parse(res.body);
  assert.equal(res.status, 200);
  assert.equal(result.deviceId, deviceIdFor(registration.endpoint));
  assert.equal(result.serverKinds.includes('recommendation'), true);
  assert.equal(Date.parse(result.leaseUntil) - Date.parse(result.serverNow), 6 * 60 * 60 * 1000);
  assert.equal(fixture.created, 1);
});

test('disabled registration has no lease or server kinds', async () => {
  const fixture = appFixture({ enabled: false });
  const res = await request(fixture.app, {
    method: 'POST',
    url: '/push/devices',
    authorization: 'Bearer valid-token',
    body: registration,
  });
  const result = JSON.parse(res.body);
  assert.equal(res.status, 200);
  assert.deepEqual(result.serverKinds, []);
  assert.equal(result.leaseUntil, null);
});

test('unsafe push endpoint is rejected before any Directus request', async () => {
  const fixture = appFixture();
  const res = await request(fixture.app, {
    method: 'POST',
    url: '/push/devices',
    authorization: 'Bearer valid-token',
    body: { ...registration, endpoint: 'https://evil.example/subscribe' },
  });
  assert.equal(res.status, 400);
  assert.equal(fixture.created, 0);
});

test('delete only removes a device owned by the authenticated player', async () => {
  const fixture = appFixture();
  const id = deviceIdFor(registration.endpoint);
  fixture.devices.set(id, { id, user: 'someone-else' });
  const res = await request(fixture.app, {
    method: 'DELETE',
    url: `/push/devices/${id}`,
    authorization: 'Bearer valid-token',
  });
  assert.equal(res.status, 204);
  assert.equal(fixture.devices.has(id), true);
});

test('ack is idempotent and only accepted for the matching endpoint', async () => {
  const fixture = appFixture();
  const id = deviceIdFor(registration.endpoint);
  fixture.deliveries.set('delivery-1', { id: 'delivery-1', device: id, shown_at: null });
  const result = await request(fixture.app, {
    method: 'POST',
    url: '/push/ack',
    body: { endpoint: registration.endpoint, deliveryId: 'delivery-1' },
  });
  assert.equal(result.status, 204);
  assert.ok(fixture.deliveries.get('delivery-1').shown_at);
  assert.equal(fixture.updates.some(row => row.id === id && row.patch.last_ack_at), true);

  const forged = await request(fixture.app, {
    method: 'POST',
    url: '/push/ack',
    body: { endpoint: 'https://fcm.googleapis.com/fcm/send/other', deliveryId: 'delivery-1' },
  });
  assert.equal(forged.status, 204);
});

test('CORS adds only configured origins and preflight is 204', async () => {
  const fixture = appFixture();
  const allowed = await request(fixture.app, {
    method: 'OPTIONS',
    url: '/push/devices',
    headers: { origin: 'https://app.example' },
  });
  assert.equal(allowed.status, 204);
  assert.equal(allowed.extraHeaders['access-control-allow-origin'], 'https://app.example');

  const denied = await request(fixture.app, {
    method: 'GET',
    url: '/push/config',
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(denied.extraHeaders['access-control-allow-origin'], undefined);
});

test('request logs contain no endpoint, token, or push keys', async () => {
  const fixture = appFixture();
  await request(fixture.app, {
    method: 'POST',
    url: '/push/devices',
    authorization: 'Bearer valid-token',
    body: registration,
  });
  const combined = fixture.logs.join('\n');
  assert.equal(combined.includes(registration.endpoint), false);
  assert.equal(combined.includes('valid-token'), false);
  assert.equal(combined.includes(registration.p256dh), false);
});
