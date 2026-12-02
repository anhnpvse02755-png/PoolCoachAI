export function settingsPrefs(row) {
  return {
    recommendation: row.recommendation === true,
    maintenance: row.maintenance === true,
    schedule: row.schedule === true,
    streak: row.streak === true,
  };
}

export function buildPlanRequest({
  userId,
  nowUtc,
  tz,
  mode,
  settings,
  deliveries,
  data,
}) {
  const seen =
    typeof settings.last_seen_cat === 'string' &&
    typeof settings.last_seen_drill_id === 'string' &&
    typeof settings.last_seen_at === 'string'
      ? {
          cat: settings.last_seen_cat,
          drillId: settings.last_seen_drill_id,
          atUtc: settings.last_seen_at,
        }
      : null;
  return {
    userId,
    nowUtc,
    tz,
    mode,
    prefs: settingsPrefs(settings),
    seen,
    sentRecommendations: deliveries
      .filter(delivery => delivery.kind === 'recommendation' && delivery.sent_at)
      .map(delivery => ({ key: delivery.key, atUtc: delivery.sent_at })),
    data,
  };
}
