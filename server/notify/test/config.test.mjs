import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.mjs';

const baseEnv = {
  DIRECTUS_URL: 'https://directus.example',
  PUSH_SERVICE_TOKEN: 'secret',
  PUBLIC_URL: 'https://notify.example',
  ALLOWED_ORIGINS: 'https://app.example',
};

test('PUSH_ENABLED=false disables push config without VAPID keys', () => {
  const config = loadConfig({ ...baseEnv, PUSH_ENABLED: 'false' });
  assert.equal(config.enabled, false);
  assert.equal(config.port, 8080);
  assert.deepEqual(config.allowedOrigins, ['https://app.example']);
});

test('enabled push requires VAPID variables', () => {
  assert.throws(
    () => loadConfig({ ...baseEnv, PUSH_ENABLED: 'true' }),
    /VAPID_PUBLIC_KEY/,
  );
});

test('PUSH_ENABLED must be explicitly true or false', () => {
  assert.throws(
    () => loadConfig({ ...baseEnv, PUSH_ENABLED: 'yes' }),
    /PUSH_ENABLED/,
  );
});

test('invalid PORT is rejected', () => {
  assert.throws(
    () => loadConfig({ ...baseEnv, PUSH_ENABLED: 'false', PORT: '8080x' }),
    /PORT/,
  );
});

test('public URL and allowed origins must be HTTPS origins without paths', () => {
  assert.throws(
    () => loadConfig({ ...baseEnv, PUSH_ENABLED: 'false', PUBLIC_URL: 'https://notify.example/path' }),
    /PUBLIC_URL/,
  );
  assert.throws(
    () => loadConfig({ ...baseEnv, PUSH_ENABLED: 'false', ALLOWED_ORIGINS: 'https://app.example/path' }),
    /ALLOWED_ORIGINS/,
  );
});
