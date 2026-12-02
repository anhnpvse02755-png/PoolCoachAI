import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldPruneDevice,
  enforceDeviceLimit,
  deliveryAllowed,
  DEVICE_LIMIT_PER_USER,
  deviceOwnedBy,
} from '../src/scheduler.mjs';

test('prunes gone or repeatedly failing devices', () => {
  assert.equal(shouldPruneDevice({ status: 404, failureCount: 0, now: new Date() }), true);
  assert.equal(shouldPruneDevice({ status: null, failureCount: 5, now: new Date() }), true);
});

test('prunes devices unseen for 60 days', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  assert.equal(shouldPruneDevice({
    status: null,
    failureCount: 0,
    lastSeenAt: '2026-09-30T00:00:00Z',
    now,
  }), true);
});

test('device limit removes oldest before adding eleventh', () => {
  const devices = Array.from({ length: DEVICE_LIMIT_PER_USER }, (_, i) => ({
    id: `d${i}`,
    last_seen_at: `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
  }));
  assert.deepEqual(enforceDeviceLimit(devices, 'd-new'), ['d0']);
});

test('delivery limit allows at most 12 per user per day', () => {
  assert.equal(deliveryAllowed(11), true);
  assert.equal(deliveryAllowed(12), false);
});

test('device ownership rejects another player', () => {
  assert.equal(deviceOwnedBy({ user: 'u1' }, 'u1'), true);
  assert.equal(deviceOwnedBy({ user: 'u1' }, 'u2'), false);
});
