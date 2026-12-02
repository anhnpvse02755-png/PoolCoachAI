function blank(value) {
  return value === undefined || value === null || value.trim().length === 0;
}

export function loadConfig(env) {
  const bad = [];
  if (blank(env.DIRECTUS_URL)) bad.push('DIRECTUS_URL');
  if (blank(env.PUSH_SERVICE_TOKEN)) bad.push('PUSH_SERVICE_TOKEN');
  if (!['true', 'false'].includes(env.PUSH_ENABLED)) bad.push('PUSH_ENABLED');
  if (blank(env.ALLOWED_ORIGINS)) bad.push('ALLOWED_ORIGINS');
  if (blank(env.PUBLIC_URL)) bad.push('PUBLIC_URL');
  if (env.PUSH_ENABLED === 'true') {
    if (blank(env.VAPID_PUBLIC_KEY)) bad.push('VAPID_PUBLIC_KEY');
    if (blank(env.VAPID_PRIVATE_KEY)) bad.push('VAPID_PRIVATE_KEY');
    if (blank(env.VAPID_SUBJECT)) bad.push('VAPID_SUBJECT');
  }
  if (bad.length) throw new Error(`Thiếu hoặc sai biến môi trường: ${bad.join(', ')}`);

  const port = env.PORT?.trim() || '8080';
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error('Thiếu hoặc sai biến môi trường: PORT');
  }
  let publicUrl;
  let directusUrl;
  try {
    publicUrl = new URL(env.PUBLIC_URL);
    if (
      publicUrl.protocol !== 'https:' ||
      publicUrl.username ||
      publicUrl.password ||
      publicUrl.pathname !== '/' ||
      publicUrl.search ||
      publicUrl.hash
    ) {
      throw new Error();
    }
  } catch {
    bad.push('PUBLIC_URL');
  }
  try {
    directusUrl = new URL(env.DIRECTUS_URL);
    if (
      !['https:', 'http:'].includes(directusUrl.protocol) ||
      directusUrl.username ||
      directusUrl.password ||
      (directusUrl.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(directusUrl.hostname))
    ) {
      throw new Error();
    }
  } catch {
    bad.push('DIRECTUS_URL');
  }
  const allowedOrigins = blank(env.ALLOWED_ORIGINS)
    ? []
    : env.ALLOWED_ORIGINS.split(',').map(origin => origin.trim().replace(/\/+$/, '')).filter(Boolean);
  if (allowedOrigins.length === 0) bad.push('ALLOWED_ORIGINS');
  for (const origin of allowedOrigins) {
    try {
      const parsed = new URL(origin);
      if (
        parsed.origin !== origin ||
        parsed.username ||
        parsed.password ||
        !['https:', 'http:'].includes(parsed.protocol) ||
        (parsed.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname))
      ) {
        bad.push('ALLOWED_ORIGINS');
        break;
      }
    } catch {
      bad.push('ALLOWED_ORIGINS');
      break;
    }
  }
  if (bad.length) throw new Error(`Thiếu hoặc sai biến môi trường: ${[...new Set(bad)].join(', ')}`);
  const subject = env.VAPID_SUBJECT?.trim();
  if (env.PUSH_ENABLED === 'true' && subject && !/^(https:\/\/|mailto:).+/.test(subject)) {
    throw new Error('Thiếu hoặc sai biến môi trường: VAPID_SUBJECT');
  }
  return {
    port: Number(port),
    directusUrl: directusUrl.toString().replace(/\/+$/, ''),
    serviceToken: env.PUSH_SERVICE_TOKEN,
    allowedOrigins,
    publicUrl: publicUrl.toString().replace(/\/+$/, ''),
    vapid: {
      publicKey: env.VAPID_PUBLIC_KEY?.trim(),
      privateKey: env.VAPID_PRIVATE_KEY?.trim(),
      subject,
    },
    enabled: env.PUSH_ENABLED === 'true',
    planBin: env.NOTIFY_PLAN_BIN?.trim() || '/app/bin/notify_plan',
  };
}
