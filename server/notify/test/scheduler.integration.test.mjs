import test from 'node:test';
import assert from 'node:assert/strict';
import { createScheduler, eligible } from '../src/scheduler.mjs';

const nowValue = new Date('2026-12-01T10:00:00.000Z');
const item = {
  id: 'notice-1',
  kind: 'schedule',
  key: 'schedule:1',
  atUtc: nowValue.toISOString(),
  validUntilUtc: '2026-12-01T10:30:00.000Z',
  title: 'PoolCoachAI',
  body: 'Reminder',
  payload: { route: '/schedule' },
};

function device(overrides = {}) {
  return {
    id: 'device-1',
    user: 'user-1',
    channel: 'web',
    mode: 'server',
    server_kinds: ['schedule', 'streak', 'maintenance'],
    lease_until: '2026-12-01T16:00:00.000Z',
    failure_count: 0,
    last_seen_at: nowValue.toISOString(),
    seed_fingerprint: 'seed',
    timezone: 'UTC',
    ...overrides,
  };
}

function fixture({ devices = [device()], dueItems = [item] } = {}) {
  const rows = new Map();
  const sent = [];
  const updates = [];
  const deleted = [];
  const directus = {
    deleteDeliveriesBefore: async () => {},
    listServerDevices: async () => devices,
    devicesOfUser: async user => devices.filter(row => row.user === user),
    deleteDevices: async ids => deleted.push(...ids),
    updateDevice: async (id, patch) => updates.push({ id, patch }),
    readSettings: async () => ({
      recommendation: false,
      maintenance: true,
      schedule: true,
      streak: false,
      timezone: 'UTC',
    }),
    readUserData: async () => ({ drill_logs: [] }),
    deliveriesOfUser: async () => [...rows.values()],
    claimDelivery: async row => {
      if (rows.has(row.id)) return false;
      rows.set(row.id, row);
      return true;
    },
    updateDelivery: async (id, patch) => Object.assign(rows.get(id), patch),
  };
  const planner = {
    info: async () => ({
      fingerprint: 'seed',
      fields: { drill_logs: 'id,user_created' },
      settingsFields: 'id,recommendation',
    }),
    plan: async request => ({
      ok: true,
      items: request.mode === 'due' ? dueItems : [],
    }),
  };
  const scheduler = createScheduler({
    directus,
    planner,
    senders: {
      senderFor: () => ({
        send: async (...args) => {
          sent.push(args);
          return { status: 'sent' };
        },
      }),
    },
    config: { enabled: true, publicUrl: 'https://notify.example' },
    now: () => new Date(nowValue),
    sleep: async () => {},
  });
  return { scheduler, rows, sent, updates, deleted, directus };
}

test('eligible requires a current server lease and matching server kind', () => {
  assert.equal(eligible(device(), item, nowValue), true);
  assert.equal(eligible(device({ server_kinds: ['streak'] }), item, nowValue), false);
  assert.equal(eligible(device({ lease_until: '2026-12-01T10:04:00.000Z' }), item, nowValue), false);
});

test('cycle claims before sending and records accepted deliveries', async () => {
  const { scheduler, rows, sent, updates } = fixture();
  await scheduler.cycle();
  assert.equal(sent.length, 1);
  const [delivery] = rows.values();
  assert.equal(delivery.sent_at, nowValue.toISOString());
  assert.equal(delivery.device, 'device-1');
  assert.equal(updates.some(update => update.patch.last_success_at), true);
  assert.equal(scheduler.lastCycleAt.toISOString(), nowValue.toISOString());
  scheduler.stop();
});

test('a concurrent cycle and tick are serialized', async () => {
  const base = fixture();
  let release;
  let active = 0;
  let maximum = 0;
  base.directus.deleteDeliveriesBefore = async () => {
    active++;
    maximum = Math.max(maximum, active);
    await new Promise(resolve => { release = resolve; });
    active--;
  };
  const first = base.scheduler.cycle();
  const second = base.scheduler.tick();
  await new Promise(resolve => setImmediate(resolve));
  release();
  await Promise.all([first, second]);
  assert.equal(maximum, 1);
  base.scheduler.stop();
});
