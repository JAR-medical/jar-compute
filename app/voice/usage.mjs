/** Sums for the dashboard. Days are counted in UTC, as on the servers. */

const DAY = 24 * 60 * 60 * 1000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * Everything the account used, as one list of { day, source, name, requests, seconds, errors }: dictations and requests
 * with the user's own API keys count the same. source: the id of an API key, or 'playground'.
 * usage: read with the sign-in. dictation: what the server says to an API key. Its `days` are the dictations that a
 * server still counts apart, in 'dictation'. It leaves them empty once they are part of `usage`.
 */
export function usageRows({ dictation, usage }) {
  return [
    ...(dictation?.days || []).map((d) => ({ ...d, source: 'dictation', name: '' })),
    ...(usage?.map((r) => ({ day: r.day, source: r.api_key_id || 'playground', name: '', requests: r.request_count, seconds: r.audio_seconds, errors: r.error_count })) || dictation?.usage || []),
  ];
}

/** What a source is called. keys: the API keys of the account, if they are known. */
export const sourceName = ({ source, name }, keys) => ({ dictation: 'JAR Auris', playground: 'Playground' }[source] || keys?.find((k) => k.id === source)?.name || name || 'Deleted key');

/** Until the service counts the days, the dictations of this device stand in. */
export const localUsage = (days) => ({ days: Object.entries(days).map(([day, d]) => ({ day, requests: d.count, seconds: d.ms / 1000, errors: 0 })) });

export function total(rows) {
  const sum = { requests: 0, seconds: 0, errors: 0 };
  for (const r of rows) for (const key of Object.keys(sum)) sum[key] += r[key];
  return sum;
}

/** The last `days` days, and as many before them. */
export function periods(rows, days, now = Date.now()) {
  const start = isoDay(now - (days - 1) * DAY), before = isoDay(now - (2 * days - 1) * DAY);
  return { current: rows.filter((r) => r.day >= start), previous: rows.filter((r) => r.day >= before && r.day < start) };
}

/** One entry per day, or per week for long periods: { from, to, seconds, requests, errors }. */
export function buckets(rows, days, now = Date.now()) {
  const size = days > 45 ? 7 : 1;
  const list = Array.from({ length: Math.floor(days / size) }, (_, i, n = Math.floor(days / size)) => ({
    from: isoDay(now - ((n - i) * size - 1) * DAY), to: isoDay(now - (n - i - 1) * size * DAY), seconds: 0, requests: 0, errors: 0,
  }));
  for (const r of rows) {
    const entry = list.find((b) => r.day >= b.from && r.day <= b.to);
    if (!entry) continue;
    entry.seconds += r.seconds;
    entry.requests += r.requests;
    entry.errors += r.errors;
  }
  return list;
}

/** How much more than before, as a share. Null if there is nothing to compare with. */
export const change = (now, before) => (before > 0 ? (now - before) / before : null);
