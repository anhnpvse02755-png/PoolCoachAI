import { createHash } from 'node:crypto';
import { createAuth } from './auth.mjs';
import { createDirectus } from './directus.mjs';
import {
  deviceIdFor,
  RequestError,
  serverKindsFor,
  validateRegister,
} from './devices.mjs';

export const MAX_BODY_BYTES = 32 * 1024;
export const MAX_ACK_BYTES = 8 * 1024;
const LEASE_MS = 6 * 60 * 60 * 1000;
const DEVICE_LIMIT = 10;

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

function readJson(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', chunk => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        reject(new RequestError('body', 'body_too_large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        resolve(value);
      } catch {
        reject(new RequestError('body'));
      }
    });
    req.on('error', () => {
      if (!settled) reject(new RequestError('body'));
    });
  });
}

function hashUser(userId) {
  return createHash('sha256').update(userId).digest('hex').slice(0, 12);
}

function directusNotFound(error) {
  return error?.status === 404 || error?.code === 'NOT_FOUND';
}

export function createApp({
  config,
  directus: injectedDirectus,
  planner,
  fetch = globalThis.fetch,
  now = () => new Date(),
  log = () => {},
}) {
  const directus = injectedDirectus ?? createDirectus({
    url: config.directusUrl,
    serviceToken: config.serviceToken,
    fetch,
  });
  const auth = createAuth({ directus });
  const registrationCalls = new Map();

  async function userFor(req, res) {
    try {
      const userId = await auth.userFor(req.headers.authorization);
      if (!userId) json(res, 401, { error: 'unauthorized' });
      return userId;
    } catch {
      json(res, 503, { error: 'unavailable' });
      return null;
    }
  }

  async function handle(req, res) {
    const origin = req.headers.origin;
    const allowed = config.allowedOrigins?.includes(origin);
    res.setHeader?.('vary', 'Origin');
    if (allowed) res.setHeader?.('access-control-allow-origin', origin);
    if (req.method === 'OPTIONS') {
      if (allowed) {
        res.setHeader?.('access-control-allow-methods', 'GET, POST, DELETE');
        res.setHeader?.('access-control-allow-headers', 'authorization, content-type');
        res.setHeader?.('access-control-max-age', '600');
      }
      res.writeHead(204);
      res.end();
      return { status: 204 };
    }

    const path = req.url?.split('?')[0] ?? '/';
    if (req.method === 'GET' && path === '/healthz') {
      const healthy = !config.enabled || !planner || planner.healthy;
      json(res, healthy ? 200 : 503, {
        ok: healthy,
        enabled: config.enabled,
        helper: planner ? planner.healthy : null,
      });
      return { status: healthy ? 200 : 503 };
    }
    if (req.method === 'GET' && path === '/push/config') {
      let seedFingerprint = '';
      if (config.enabled) {
        try {
          const info = await planner?.info();
          if (typeof info?.fingerprint !== 'string' || !info.fingerprint) {
            throw new Error('helper_info_invalid');
          }
          seedFingerprint = info.fingerprint;
        } catch (error) {
          log(JSON.stringify({
            event: 'config_helper_unavailable',
            error: error?.code ?? 'unavailable',
          }));
          json(res, 503, { error: 'unavailable' });
          return { status: 503 };
        }
      }
      json(res, 200, {
        enabled: config.enabled,
        publicKey: config.vapid?.publicKey ?? '',
        seedFingerprint,
        serverNow: now().toISOString(),
      });
      return { status: 200 };
    }
    if (req.method === 'POST' && path === '/push/ack') {
      let body;
      try {
        body = await readJson(req, MAX_ACK_BYTES);
      } catch {
        res.writeHead(204);
        res.end();
        return { status: 204 };
      }
      if (
        typeof body.endpoint === 'string' &&
        typeof body.deliveryId === 'string' &&
        body.deliveryId.length <= 128
      ) {
        const deviceId = deviceIdFor(body.endpoint);
        try {
          const delivery = await directus.getDelivery(body.deliveryId);
          if (delivery?.device === deviceId && !delivery.shown_at) {
            const shownAt = now().toISOString();
            await directus.updateDelivery(body.deliveryId, { shown_at: shownAt });
            await directus.updateDevice(deviceId, { last_ack_at: shownAt });
          }
        } catch {
          // Acknowledgements are intentionally idempotent and reveal no row state.
        }
      }
      res.writeHead(204);
      res.end();
      return { status: 204 };
    }

    const deleteMatch = req.method === 'DELETE' && path.match(/^\/push\/devices\/([a-f0-9]{64})$/);
    const isRegister = req.method === 'POST' && path === '/push/devices';
    if (!isRegister && !deleteMatch) {
      json(res, 404, { error: 'not_found' });
      return { status: 404 };
    }

    if (isRegister) {
      let body;
      let registration;
      try {
        body = await readJson(req, MAX_BODY_BYTES);
        registration = validateRegister(body);
      } catch (error) {
        const code = error instanceof RequestError ? error.code : 'invalid';
        const field = error instanceof RequestError ? error.field : 'body';
        json(res, code === 'body_too_large' ? 413 : 400,
          code === 'unsupported_channel' ? { error: code } : { error: 'invalid', field });
        return { status: code === 'body_too_large' ? 413 : 400 };
      }
      const userId = await userFor(req, res);
      if (!userId) return { status: res.statusCode ?? 401 };
      const currentTime = now();
      const recent = (registrationCalls.get(userId) ?? [])
        .filter(time => currentTime.getTime() - time < 60 * 60 * 1000);
      if (recent.length >= 30) {
        registrationCalls.set(userId, recent);
        json(res, 429, { error: 'rate_limited' });
        return { status: 429, userId };
      }
      recent.push(currentTime.getTime());
      registrationCalls.set(userId, recent);
      if (config.enabled && registration.vapidPublicKey !== config.vapid.publicKey) {
        json(res, 409, { error: 'vapid_mismatch' });
        return { status: 409, userId };
      }

      try {
        const deviceId = deviceIdFor(registration.endpoint);
        const helperInfo = config.enabled && planner ? await planner.info() : null;
        const kinds = serverKindsFor({
          seedFingerprint: registration.seedFingerprint,
          enabled: config.enabled,
          helperFingerprint: helperInfo?.fingerprint,
        });
        const existing = await findDevice(deviceId);
        const timestamp = currentTime.toISOString();
        const leaseUntil = config.enabled
          ? new Date(currentTime.getTime() + LEASE_MS).toISOString()
          : null;
        const row = {
          id: deviceId,
          user: userId,
          channel: 'web',
          endpoint: registration.endpoint,
          p256dh_key: registration.p256dh,
          auth_key: registration.auth,
          seed_fingerprint: registration.seedFingerprint,
          timezone: registration.timezone,
          platform: 'web',
          mode: 'server',
          server_kinds: kinds,
          lease_until: leaseUntil,
          last_seen_at: timestamp,
          failure_count: 0,
        };
        if (existing) await directus.updateDevice(deviceId, row);
        else await directus.createDevice({ ...row, created_at: timestamp });

        const userDevices = await directus.devicesOfUser(userId);
        const ordered = userDevices
          .filter(device => device.id !== deviceId)
          .sort((a, b) => Date.parse(a.last_seen_at ?? 0) - Date.parse(b.last_seen_at ?? 0));
        const excess = Math.max(0, userDevices.length - DEVICE_LIMIT);
        if (excess) await directus.deleteDevices(ordered.slice(0, excess).map(device => device.id));

        json(res, 200, {
          deviceId,
          serverKinds: kinds,
          leaseUntil,
          serverNow: timestamp,
          enabled: config.enabled,
        });
        return { status: 200, userId };
      } catch (error) {
        log(JSON.stringify({ event: 'register_failed', error: error?.code ?? 'unavailable' }));
        json(res, 503, { error: 'unavailable' });
        return { status: 503, userId };
      }
    }

    const userId = await userFor(req, res);
    if (!userId) return { status: res.statusCode ?? 401 };
    try {
      const deviceId = deleteMatch[1];
      const device = await directus.getDevice(deviceId);
      if (device?.user === userId) await directus.deleteDevices([deviceId]);
    } catch (error) {
      if (!directusNotFound(error)) {
        json(res, 503, { error: 'unavailable' });
        return { status: 503, userId };
      }
    }
    res.writeHead(204);
    res.end();
    return { status: 204, userId };
  }

  return async (req, res) => {
    const started = Date.now();
    const result = await handle(req, res).catch(error => {
      log(JSON.stringify({ event: 'request_failed', error: error?.code ?? 'internal' }));
      if (!res.headersSent) json(res, 500, { error: 'internal' });
      else res.end();
      return { status: 500 };
    });
    const route = req.url?.split('?')[0] ?? '/';
    const safePath = route === '/push/devices' ||
      route === '/push/ack' ||
      route === '/push/config' ||
      route === '/healthz'
      ? route
      : /^\/push\/devices\/[a-f0-9]{64}$/.test(route)
        ? '/push/devices/:id'
        : '/other';
    const status = result?.status ?? res.statusCode ?? 500;
    log(JSON.stringify({
      method: req.method,
      path: safePath,
      status,
      ms: Date.now() - started,
      ...(result?.userId ? { user: hashUser(result.userId) } : {}),
    }));
  };

  async function findDevice(id) {
    try {
      return await directus.getDevice(id);
    } catch (error) {
      if (directusNotFound(error)) return null;
      throw error;
    }
  }
}
