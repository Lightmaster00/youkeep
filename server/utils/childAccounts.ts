import type Database from 'better-sqlite3';
import { STRICTEST_CHILD_RULES, minutesUntilClosing, parseChildRules, type ChildRules, type ScreenTime } from '../../shared/childRules';

/**
 * Child accounts: ordinary users with `child_rules`. They only see the
 * channels an admin picked for them (videoAccess.ts, auth.ts), have Music and
 * Podcasts only when allowed, and their playback is limited per day and by
 * hour (middleware/childLimits.ts refuses the files).
 */

/** The player reports what it played this often; a report never counts for more. */
const MAX_REPORT_S = 60;
const KEEP_DAYS = 30;

/** The rules of a stored value; null when the account is not a child's. */
export function readChildRules(raw: string | null | undefined): ChildRules | null {
  if (raw === null || raw === undefined) return null;
  try {
    const result = parseChildRules(JSON.parse(raw));
    if (result.ok) return result.rules;
  } catch {}
  return STRICTEST_CHILD_RULES;
}

/** Local day of the server (the container's TZ), like the download schedules. */
function today(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function usedSecondsToday(db: Database.Database, userId: string, now = new Date()): number {
  return (db.prepare('SELECT seconds FROM child_screen_time WHERE user_id = ? AND day = ?').get(userId, today(now)) as { seconds: number } | undefined)?.seconds ?? 0;
}

export function getScreenTime(db: Database.Database, userId: string, rules: ChildRules, now = new Date()): ScreenTime {
  const usedSeconds = usedSecondsToday(db, userId, now);
  const closing = minutesUntilClosing(rules, now.getHours() * 60 + now.getMinutes());
  const hours = closing === null ? null : Math.max(0, closing * 60 - now.getSeconds());
  const daily = rules.dailyMinutes === null ? null : Math.max(0, rules.dailyMinutes * 60 - usedSeconds);
  const left = [hours, daily].filter((s): s is number => s !== null);
  return {
    allowed: left.every((s) => s > 0),
    reason: hours === 0 ? 'hours' : daily === 0 ? 'daily' : null,
    remainingSeconds: left.length > 0 ? Math.min(...left) : null,
    usedSeconds,
    from: rules.from,
  };
}

/** Adds played time. Two devices at once, or a player that reports too much, never count for more than the time that passed. */
export function addScreenTime(db: Database.Database, userId: string, seconds: number, now = new Date()): void {
  const at = now.getTime();
  db.transaction(() => {
    const last = (db.prepare('SELECT MAX(updated_at) AS at FROM child_screen_time WHERE user_id = ?').get(userId) as { at: number | null }).at;
    const passed = last === null ? MAX_REPORT_S : Math.max(0, (at - last) / 1000);
    const counted = Math.round(Math.min(MAX_REPORT_S, Math.max(0, seconds), passed));
    db.prepare(`
      INSERT INTO child_screen_time (user_id, day, seconds, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, day) DO UPDATE SET seconds = seconds + excluded.seconds, updated_at = excluded.updated_at
    `).run(userId, today(now), counted, at);
    db.prepare('DELETE FROM child_screen_time WHERE user_id = ? AND updated_at < ?').run(userId, at - KEEP_DAYS * 86_400_000);
  })();
}
