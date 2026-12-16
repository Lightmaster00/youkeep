// A channel's "only after" date filter.

/**
 * A channel's "only after" date as stored (YYYYMMDD), from either YYYYMMDD
 * or YYYY-MM-DD; null for anything else (no filter).
 */
export function normalizeDateAfter(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const [, y, m, d] = match;
  const month = Number(m);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${y}${m}${d}`;
}
