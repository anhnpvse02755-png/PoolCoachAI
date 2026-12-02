import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deviceIdFor,
  RequestError,
  serverKindsFor,
  validateRegister,
} from '../src/devices.mjs';

const valid = {
  channel: 'web',
  endpoint: 'https://fcm.googleapis.com/fcm/send/example',
  p256dh: 'base64url_key',
  auth: 'auth_key',
  timezone: 'Asia/Ho_Chi_Minh',
  seedFingerprint: 'v1-1-1-deadbeef',
  vapidPublicKey: 'public',
};

test('device ids are stable SHA-256 endpoint hashes', () => {
  assert.equal(deviceIdFor(valid.endpoint), deviceIdFor(valid.endpoint));
  assert.match(deviceIdFor(valid.endpoint), /^[a-f0-9]{64}$/);
});

test('matching seed enables all server kinds; mismatch omits recommendations', () => {
  const same = serverKindsFor({
    seedFingerprint: 'same',
    helperFingerprint: 'same',
    enabled: true,
  });
  assert.equal(same.length, 4);
  assert.equal(
    serverKindsFor({ seedFingerprint: 'old', helperFingerprint: 'new', enabled: true })
      .includes('recommendation'),
    false,
  );
  assert.deepEqual(serverKindsFor({ seedFingerprint: 'same', helperFingerprint: 'same', enabled: false }), []);
});

test('registration validates push origin, timezone, channel, and VAPID key', () => {
  assert.deepEqual(validateRegister(valid), {
    channel: 'web',
    endpoint: valid.endpoint,
    p256dh: valid.p256dh,
    auth: valid.auth,
    timezone: valid.timezone,
    seedFingerprint: valid.seedFingerprint,
    vapidPublicKey: 'public',
  });
  for (const endpoint of ['http://127.0.0.1/x', 'https://evil.example/x']) {
    assert.throws(() => validateRegister({ ...valid, endpoint }), error =>
      error instanceof RequestError && error.field === 'endpoint',
    );
  }
  assert.throws(() => validateRegister({ ...valid, timezone: 'Mars/Olympus' }), error =>
    error instanceof RequestError && error.field === 'timezone',
  );
  assert.throws(() => validateRegister({ ...valid, channel: 'fcm' }), error =>
    error instanceof RequestError && error.code === 'unsupported_channel',
  );
});
