import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPlanRequest, settingsPrefs } from '../src/requests.mjs';

test('settings map booleans and incomplete seen pair is omitted', () => {
  assert.deepEqual(settingsPrefs({
    recommendation: true, maintenance: false, schedule: true, streak: false,
  }), {
    recommendation: true, maintenance: false, schedule: true, streak: false,
  });
  const result = buildPlanRequest({
    userId: 'u1',
    nowUtc: '2026-12-01T00:00:00.000Z',
    tz: 'UTC',
    mode: 'due',
    settings: { recommendation: true, schedule: true, streak: false, maintenance: false, last_seen_at: 'x' },
    deliveries: [],
    data: {},
  });
  assert.equal(result.seen, null);
});

test('only sent recommendation deliveries are sent to helper', () => {
  const result = buildPlanRequest({
    userId: 'u1',
    nowUtc: '2026-12-01T00:00:00.000Z',
    tz: 'UTC',
    mode: 'upcoming',
    settings: {
      recommendation: true,
      maintenance: true,
      schedule: true,
      streak: true,
      last_seen_cat: 'aiming',
      last_seen_drill_id: 'd1',
      last_seen_at: '2026-11-30T00:00:00.000Z',
    },
    deliveries: [
      { kind: 'recommendation', key: 'a', sent_at: '2026-11-30T12:00:00.000Z' },
      { kind: 'recommendation', key: 'b', sent_at: null },
      { kind: 'schedule', key: 'c', sent_at: '2026-11-30T12:00:00.000Z' },
    ],
    data: { drill_logs: [] },
  });
  assert.deepEqual(result.seen, {
    cat: 'aiming',
    drillId: 'd1',
    atUtc: '2026-11-30T00:00:00.000Z',
  });
  assert.deepEqual(result.sentRecommendations, [
    { key: 'a', atUtc: '2026-11-30T12:00:00.000Z' },
  ]);
});
