import { createHash } from 'node:crypto';
import { buildPlanRequest } from './requests.mjs';
import { deviceIdFor, serverKindsFor } from './devices.mjs';
import { pushTopic, pushUrgency, ttlSeconds } from './webpush.mjs';

export const SEND_LIMIT_PER_DAY = 12;
export const DEVICE_LIMIT_PER_USER = 10;
export const CYCLE_MS = 15 * 60 * 1000;
export const TICK_MS = 60 * 1000;
const LEASE_MS = 6 * 60 * 60 * 1000;
const LEASE_SKEW_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_MS = 30 * DAY_MS;
const STALE_DEVICE_MS = 60 * DAY_MS;

export function shouldPruneDevice({ status, failureCount, lastSeenAt, now }) {
  if (status === 404 || status === 410) return true;
  if (failureCount >= 5) return true;
  if (!lastSeenAt) return false;
  return now.getTime() > new Date(lastSeenAt).getTime() + STALE_DEVICE_MS;
}

export function enforceDeviceLimit(devices, newDeviceId) {
  const ordered = [...devices].sort((a, b) =>
    new Date(a.last_seen_at ?? 0).getTime() - new Date(b.last_seen_at ?? 0).getTime(),
  );
  if (ordered.some(device => device.id === newDeviceId)) return [];
  return ordered.slice(0, Math.max(0, ordered.length + 1 - DEVICE_LIMIT_PER_USER))
    .map(device => device.id);
}

export function deliveryAllowed(deliveryCountToday) {
  return deliveryCountToday < SEND_LIMIT_PER_DAY;
}

export function deviceOwnedBy(device, userId) {
  return device?.user === userId;
}

export function eligible(device, item, now) {
  const at = Date.parse(item.atUtc);
  const validUntil = Date.parse(item.validUntilUtc);
  const leaseUntil = Date.parse(device.lease_until);
  return device.mode === 'server' &&
    Array.isArray(device.server_kinds) &&
    device.server_kinds.includes(item.kind) &&
    Number.isFinite(leaseUntil) &&
    now.getTime() < leaseUntil - LEASE_SKEW_MS &&
    Number.isFinite(at) &&
    Number.isFinite(validUntil) &&
    at <= now.getTime() &&
    now.getTime() < validUntil;
}

export function createScheduler({
  directus,
  planner,
  senders,
  config,
  now = () => new Date(),
  log = () => {},
  setInterval: scheduleInterval = globalThis.setInterval,
  clearInterval: cancelInterval = globalThis.clearInterval,
  sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
}) {
  let chain = Promise.resolve();
  let cycleTimer;
  let tickTimer;
  let started = false;
  let lastCycleAt = null;
  const queue = new Map();

  function serial(work) {
    const run = chain.then(work, work);
    chain = run.catch(() => {});
    return run;
  }

  async function cycleWork() {
    const current = now();
    try {
      await directus.deleteDeliveriesBefore(new Date(current.getTime() - RETENTION_MS).toISOString());
      if (!config.enabled) {
        lastCycleAt = current;
        return;
      }
      const allDevices = await directus.listServerDevices();
      const activeDevices = [];
      for (const device of allDevices) {
        if (shouldPruneDevice({
          failureCount: Number(device.failure_count ?? 0),
          lastSeenAt: device.last_seen_at,
          now: current,
        })) {
          await directus.deleteDevices([device.id]);
          continue;
        }
        activeDevices.push(device);
      }

      const helperInfo = await planner.info();
      const byUser = new Map();
      for (const device of activeDevices) {
        const kinds = serverKindsFor({
          seedFingerprint: device.seed_fingerprint,
          enabled: true,
          helperFingerprint: helperInfo.fingerprint,
        });
        const patch = {};
        if (JSON.stringify(device.server_kinds ?? []) !== JSON.stringify(kinds)) {
          patch.server_kinds = kinds;
          device.server_kinds = kinds;
        }
        if (Number(device.failure_count ?? 0) === 0) {
          patch.lease_until = new Date(current.getTime() + LEASE_MS).toISOString();
          device.lease_until = patch.lease_until;
        }
        if (Object.keys(patch).length) await directus.updateDevice(device.id, patch);
        const group = byUser.get(device.user) ?? [];
        group.push(device);
        byUser.set(device.user, group);
      }

      for (const [userId, devices] of byUser) {
        try {
          await runUser(userId, devices, 'due');
          await runUser(userId, devices, 'upcoming');
        } catch (error) {
          log(JSON.stringify({
            event: 'user_cycle_failed',
            user: hashUser(userId),
            error: error?.code ?? 'unavailable',
          }));
        }
      }
      lastCycleAt = current;
    } catch (error) {
      log(JSON.stringify({ event: 'cycle_failed', error: error?.code ?? 'unavailable' }));
      throw error;
    }
  }

  async function tickWork() {
    if (!config.enabled) return;
    const current = now();
    for (const [userId, times] of queue) {
      const due = times.filter(at => at <= current.getTime());
      if (!due.length) continue;
      try {
        const devices = (await directus.devicesOfUser(userId))
          .filter(device => device.mode === 'server');
        if (devices.length) await runUser(userId, devices, 'due');
      } catch (error) {
        log(JSON.stringify({
          event: 'tick_failed',
          user: hashUser(userId),
          error: error?.code ?? 'unavailable',
        }));
      }
      const remaining = times.filter(at => at > current.getTime());
      if (remaining.length) queue.set(userId, remaining);
      else queue.delete(userId);
    }
  }

  async function runUser(userId, devices, mode) {
    const settings = await directus.readSettings(userId, (await planner.info()).settingsFields);
    if (!settings) return;
    const info = await planner.info();
    const data = await directus.readUserData(userId, info.fields);
    const since = new Date(now().getTime() - RETENTION_MS).toISOString();
    const deliveries = await directus.deliveriesOfUser(userId, since);
    const grouped = groupBy(devices, device => device.timezone || settings.timezone || 'UTC');
    let upcoming = [];

    for (const [tz, zoneDevices] of grouped) {
      let response;
      try {
        response = await planner.plan(buildPlanRequest({
          userId,
          nowUtc: now().toISOString(),
          tz,
          mode,
          settings,
          deliveries,
          data,
        }));
        if (!response.ok) throw Object.assign(new Error('plan_failed'), { code: response.error });
      } catch (error) {
        log(JSON.stringify({
          event: 'plan_failed',
          user: hashUser(userId),
          error: error?.code ?? 'unavailable',
        }));
        continue;
      }
      if (mode === 'upcoming') {
        for (const item of response.items ?? []) {
          if (zoneDevices.some(device => device.server_kinds?.includes(item.kind))) {
            const at = Date.parse(item.atUtc);
            if (Number.isFinite(at) && at > now().getTime() && at <= now().getTime() + DAY_MS) {
              upcoming.push(at);
            }
          }
        }
        continue;
      }
      await sendDue(userId, zoneDevices, response.items ?? [], deliveries);
    }
    if (mode === 'upcoming') {
      upcoming = [...new Set(upcoming)].sort((a, b) => a - b);
      if (upcoming.length) queue.set(userId, upcoming);
      else queue.delete(userId);
    }
  }

  async function sendDue(userId, devices, items, deliveries) {
    const distinct = new Set(
      deliveries.filter(delivery => Date.parse(delivery.at) >= now().getTime() - DAY_MS)
        .map(delivery => `${delivery.kind}\0${delivery.key}`),
    );
    const countedThisRun = new Set();
    for (const item of items) {
      for (const device of devices) {
        const current = now();
        if (!eligible(device, item, current)) continue;
        const distinctKey = `${item.kind}\0${item.key}`;
        if (!distinct.has(distinctKey) && !countedThisRun.has(distinctKey) &&
            distinct.size + countedThisRun.size >= SEND_LIMIT_PER_DAY) {
          log(JSON.stringify({ event: 'cap_reached', user: hashUser(userId) }));
          continue;
        }
        const deliveryId = createHash('sha256')
          .update(`${device.id}|${item.kind}|${item.key}`)
          .digest('hex');
        const claim = {
          id: deliveryId,
          user: userId,
          device: device.id,
          notification_id: item.id,
          kind: item.kind,
          key: item.key,
          title: item.title,
          body: item.body,
          payload: typeof item.payload === 'string' ? item.payload : JSON.stringify(item.payload),
          at: item.atUtc,
          valid_until: item.validUntilUtc,
          sent_at: null,
          shown_at: null,
        };
        const claimed = await directus.claimDelivery(claim);
        if (!claimed) continue;
        countedThisRun.add(distinctKey);
        const sender = senders.senderFor(device.channel);
        if (!sender) {
          await recordFailure(device, deliveryId, 'unsupported_channel');
          continue;
        }
        const message = {
          v: 1,
          deliveryId,
          notificationId: item.id,
          kind: item.kind,
          key: item.key,
          title: item.title,
          body: item.body,
          payload: item.payload,
          ackUrl: `${config.publicUrl}/push/ack`,
        };
        const options = {
          ttlSeconds: ttlSeconds(item.validUntilUtc, current),
          topic: pushTopic(item.kind, item.key),
          urgency: pushUrgency(item.kind),
        };
        let result;
        for (let attempt = 0; attempt < 3; attempt++) {
          result = await sender.send(device, message, options);
          if (result.status !== 'retry' || attempt === 2) break;
          await sleep(Math.max(attempt === 0 ? 2_000 : 8_000, result.retryAfterMs ?? 0));
        }
        if (result.status === 'sent') {
          const sentAt = now().toISOString();
          await directus.updateDelivery(deliveryId, { sent_at: sentAt });
          await directus.updateDevice(device.id, { last_success_at: sentAt, failure_count: 0 });
          device.failure_count = 0;
        } else if (result.status === 'gone') {
          await directus.deleteDevices([device.id]);
        } else {
          await recordFailure(device, deliveryId, result.code ?? 'failed');
        }
      }
    }
  }

  async function recordFailure(device, deliveryId, reason) {
    const failures = Number(device.failure_count ?? 0) + 1;
    if (failures >= 5) {
      await directus.deleteDevices([device.id]);
    } else {
      await directus.updateDevice(device.id, { failure_count: failures });
      device.failure_count = failures;
    }
    log(JSON.stringify({ event: 'push_failed', error: String(reason).slice(0, 40) }));
    await directus.updateDelivery(deliveryId, { failure_code: String(reason).slice(0, 40) });
  }

  function cycle() {
    return serial(cycleWork);
  }

  function tick() {
    return serial(tickWork);
  }

  function start() {
    if (started) return;
    started = true;
    cycle().catch(() => {});
    cycleTimer = scheduleInterval(() => cycle().catch(() => {}), CYCLE_MS);
    tickTimer = scheduleInterval(() => tick().catch(() => {}), TICK_MS);
  }

  function stop() {
    if (!started) return;
    started = false;
    if (cycleTimer !== undefined) cancelInterval(cycleTimer);
    if (tickTimer !== undefined) cancelInterval(tickTimer);
    cycleTimer = undefined;
    tickTimer = undefined;
  }

  return {
    cycle,
    tick,
    start,
    stop,
    get lastCycleAt() { return lastCycleAt; },
  };
}

function groupBy(values, keyFor) {
  const groups = new Map();
  for (const value of values) {
    const key = keyFor(value);
    const group = groups.get(key) ?? [];
    group.push(value);
    groups.set(key, group);
  }
  return groups;
}

function hashUser(userId) {
  return createHash('sha256').update(userId).digest('hex').slice(0, 12);
}
