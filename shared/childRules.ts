// Pure module shared by the server and the app: what a child account may do.

export interface ChildRules {
  /** The Music and Podcasts spaces. Videos are always limited to the chosen channels. */
  music: boolean;
  podcasts: boolean;
  /** Minutes of playback a day; null for no limit. */
  dailyMinutes: number | null;
  /** Playback hours as minutes since midnight, server time; both null for any time. */
  from: number | null;
  to: number | null;
}

/** What unreadable rules fall back to: nothing allowed. */
export const STRICTEST_CHILD_RULES: ChildRules = { music: false, podcasts: false, dailyMinutes: 0, from: null, to: null };

export type ChildRulesResult = { ok: true; rules: ChildRules } | { ok: false; error: string };

export function parseChildRules(raw: unknown): ChildRulesResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'child must be an object or null.' };
  const src = raw as Record<string, unknown>;
  for (const key of ['music', 'podcasts']) {
    if (src[key] !== undefined && typeof src[key] !== 'boolean') return { ok: false, error: `${key} must be true or false.` };
  }
  const whole = (value: unknown, max: number) => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
  const daily = src.dailyMinutes ?? null;
  if (daily !== null && !whole(daily, 1440)) return { ok: false, error: 'dailyMinutes must be a whole number between 0 and 1440.' };
  const from = src.from ?? null;
  const to = src.to ?? null;
  if ((from === null) !== (to === null) || (from !== null && (!whole(from, 1439) || !whole(to, 1439) || from === to))) {
    return { ok: false, error: 'The allowed hours need a start and an end that differ.' };
  }
  return { ok: true, rules: { music: src.music === true, podcasts: src.podcasts === true, dailyMinutes: daily as number | null, from: from as number | null, to: to as number | null } };
}

/** Minutes until the allowed hours end: 0 outside them, null without any. Hours may run past midnight. */
export function minutesUntilClosing(rules: Pick<ChildRules, 'from' | 'to'>, minuteNow: number): number | null {
  const { from, to } = rules;
  if (from === null || to === null) return null;
  const inside = from < to ? minuteNow >= from && minuteNow < to : minuteNow >= from || minuteNow < to;
  if (!inside) return 0;
  return (to - minuteNow + 1440) % 1440;
}

export interface ScreenTime {
  allowed: boolean;
  /** Why playback is refused. */
  reason: 'daily' | 'hours' | null;
  /** Seconds of playback left now; null without any limit. */
  remainingSeconds: number | null;
  usedSeconds: number;
  /** When playback opens each day, in minutes since midnight (server time). */
  from: number | null;
}
