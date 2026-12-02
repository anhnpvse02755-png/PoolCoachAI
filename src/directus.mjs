export class DirectusError extends Error {
  constructor(status, code = 'unavailable') {
    super(`Directus ${code}`);
    this.status = status;
    this.code = code;
  }
}

function errorCode(text) {
  try {
    const body = JSON.parse(text);
    return body.errors?.[0]?.extensions?.code ?? body.errors?.[0]?.code ?? 'request_failed';
  } catch {
    return 'request_failed';
  }
}

export function createDirectus({
  url,
  serviceToken,
  fetch = globalThis.fetch,
  timeoutMs = 10_000,
}) {
  const base = url.replace(/\/+$/, '');

  async function call(method, path, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetch(base + path, {
        method,
        headers: {
          authorization: `Bearer ${serviceToken}`,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch {
      throw new DirectusError(0, 'unreachable');
    } finally {
      clearTimeout(timer);
    }
    const text = await response.text();
    if (!response.ok) {
      throw new DirectusError(response.status, errorCode(text));
    }
    if (!text) return null;
    try {
      return JSON.parse(text).data;
    } catch {
      throw new DirectusError(response.status, 'invalid_response');
    }
  }

  const get = path => call('GET', path);
  const post = (path, body) => call('POST', path, body);
  const patch = (path, body) => call('PATCH', path, body);
  const del = path => call('DELETE', path);

  async function collection(name, userId, fields) {
    const params = new URLSearchParams({
      'filter[user_created][_eq]': userId,
      fields,
      limit: '-1',
    });
    return (await get(`/items/${name}?${params}`)) ?? [];
  }

  return {
    url: base,
    userIdForToken: async token => {
      const result = await callWithToken('GET', '/users/me', undefined, token);
      return result?.id ?? null;
    },
    listServerDevices: async () => {
      const params = new URLSearchParams({
        'filter[mode][_eq]': 'server',
        limit: '-1',
      });
      return (await get(`/items/push_devices?${params}`)) ?? [];
    },
    devicesOfUser: async userId => {
      const params = new URLSearchParams({
        'filter[user][_eq]': userId,
        limit: '-1',
      });
      return (await get(`/items/push_devices?${params}`)) ?? [];
    },
    getDevice: id => get(`/items/push_devices/${encodeURIComponent(id)}`),
    createDevice: row => post('/items/push_devices', row),
    updateDevice: (id, patchBody) =>
      patch(`/items/push_devices/${encodeURIComponent(id)}`, patchBody),
    deleteDevices: async ids => {
      for (const id of ids) await del(`/items/push_devices/${encodeURIComponent(id)}`);
    },
    readUserData: async (userId, fields) => {
      const data = {};
      for (const [name, fieldList] of Object.entries(fields)) {
        data[name] = await collection(name, userId, fieldList);
      }
      return data;
    },
    readSettings: async (userId, fields) => {
      const params = new URLSearchParams({
        'filter[id][_eq]': userId,
        fields,
        limit: '1',
      });
      const rows = await get(`/items/notification_settings?${params}`);
      return rows?.[0] ?? null;
    },
    deliveriesOfUser: async (userId, sinceIso) => {
      const params = new URLSearchParams({
        'filter[user][_eq]': userId,
        'filter[at][_gte]': sinceIso,
        limit: '-1',
      });
      return (await get(`/items/push_deliveries?${params}`)) ?? [];
    },
    claimDelivery: async row => {
      try {
        await post('/items/push_deliveries', row);
        return true;
      } catch (error) {
        if (error instanceof DirectusError && error.code === 'RECORD_NOT_UNIQUE') {
          return false;
        }
        throw error;
      }
    },
    getDelivery: id => get(`/items/push_deliveries/${encodeURIComponent(id)}`),
    updateDelivery: (id, patchBody) =>
      patch(`/items/push_deliveries/${encodeURIComponent(id)}`, patchBody),
    deleteDeliveriesBefore: async iso => {
      const params = new URLSearchParams({ 'filter[at][_lt]': iso });
      await del(`/items/push_deliveries?${params}`);
    },
  };

  async function callWithToken(method, path, body, token) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetch(base + path, {
        method,
        headers: { authorization: `Bearer ${token}` },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch {
      throw new DirectusError(0, 'unreachable');
    } finally {
      clearTimeout(timer);
    }
    let text;
    try {
      text = await response.text();
    } catch {
      throw new DirectusError(0, 'unreachable');
    }
    if (!response.ok) throw new DirectusError(response.status, errorCode(text));
    if (!text) return null;
    try {
      return JSON.parse(text).data;
    } catch {
      throw new DirectusError(response.status, 'invalid_response');
    }
  }
}
