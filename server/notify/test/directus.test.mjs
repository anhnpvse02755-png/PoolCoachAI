import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirectus, DirectusError } from '../src/directus.mjs';

test('readUserData filters owner and requests specified fields', async () => {
  let requested;
  const directus = createDirectus({
    url: 'https://directus.example',
    serviceToken: 'service',
    fetch: async url => {
      requested = new URL(url);
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    },
  });
  const data = await directus.readUserData('u1', { drill_logs: 'id,date,user_created' });
  assert.deepEqual(data, { drill_logs: [] });
  assert.equal(requested.searchParams.get('filter[user_created][_eq]'), 'u1');
  assert.equal(requested.searchParams.get('fields'), 'id,date,user_created');
});

test('claimDelivery returns false for a duplicate', async () => {
  const directus = createDirectus({
    url: 'https://directus.example',
    serviceToken: 'service',
    fetch: async () => new Response(JSON.stringify({
      errors: [{ extensions: { code: 'RECORD_NOT_UNIQUE' } }],
    }), { status: 400 }),
  });
  assert.equal(await directus.claimDelivery({ id: 'd1' }), false);
});

test('network failure is a typed unavailable error', async () => {
  const directus = createDirectus({
    url: 'https://directus.example',
    serviceToken: 'service',
    fetch: async () => { throw new Error('network'); },
  });
  await assert.rejects(
    directus.readUserData('u1', { drill_logs: 'id' }),
    error =>
    error instanceof DirectusError && error.status === 0 && error.code === 'unreachable',
  );
});
