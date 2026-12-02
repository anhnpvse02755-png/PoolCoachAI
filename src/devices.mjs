import { createHash } from 'node:crypto';

export const KINDS = Object.freeze([
  'schedule',
  'streak',
  'maintenance',
  'recommendation',
]);

const PUSH_HOSTS = [
  host => host === 'fcm.googleapis.com',
  host => host.endsWith('.push.services.mozilla.com'),
  host => host.endsWith('.notify.windows.com'),
  host => host.endsWith('.push.apple.com'),
];

export class RequestError extends Error {
  constructor(field, code = 'invalid') {
    super(code);
    this.field = field;
    this.code = code;
  }
}

export function deviceIdFor(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function serverKindsFor({ seedFingerprint, enabled, helperFingerprint }) {
  if (!enabled) return [];
  return seedFingerprint && seedFingerprint === helperFingerprint
    ? [...KINDS]
    : KINDS.filter(kind => kind !== 'recommendation');
}

export function validateRegister(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new RequestError('body');
  }
  if (body.channel !== 'web') {
    throw new RequestError('channel', body.channel === 'fcm' ? 'unsupported_channel' : 'invalid');
  }
  const { endpoint, p256dh, auth, timezone, seedFingerprint, vapidPublicKey } = body;
  if (
    typeof endpoint !== 'string' ||
    endpoint.length > 1024 ||
    !isAllowedPushEndpoint(endpoint)
  ) {
    throw new RequestError('endpoint');
  }
  if (typeof p256dh !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(p256dh)) {
    throw new RequestError('p256dh');
  }
  if (typeof auth !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(auth)) {
    throw new RequestError('auth');
  }
  if (typeof timezone !== 'string' || timezone.length > 100) {
    throw new RequestError('timezone');
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
  } catch {
    throw new RequestError('timezone');
  }
  if (
    seedFingerprint !== null &&
    seedFingerprint !== undefined &&
    (typeof seedFingerprint !== 'string' || seedFingerprint.length > 64)
  ) {
    throw new RequestError('seedFingerprint');
  }
  if (typeof vapidPublicKey !== 'string' || vapidPublicKey.length > 200) {
    throw new RequestError('vapidPublicKey');
  }
  return {
    channel: 'web',
    endpoint,
    p256dh,
    auth,
    timezone,
    seedFingerprint: seedFingerprint ?? null,
    vapidPublicKey,
  };
}

export function isAllowedPushEndpoint(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      PUSH_HOSTS.some(matches => matches(url.hostname.toLowerCase()));
  } catch {
    return false;
  }
}
