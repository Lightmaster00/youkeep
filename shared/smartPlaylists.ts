// Pure module shared by the server and the app: the rules of smart playlists,
// which have no list of their own. What they hold is looked up when opened.

export const VIDEO_WATCHED = ['any', 'unwatched', 'started', 'watched'] as const;
export const VIDEO_KINDS = ['video', 'short', 'all'] as const;
export const VIDEO_SORTS = ['newest', 'oldest', 'added', 'shortest', 'longest', 'popular', 'random'] as const;
export const MUSIC_PLAYED = ['any', 'never', 'notLately', 'played'] as const;
export const MUSIC_SORTS = ['added', 'mostPlayed', 'longUnheard', 'title', 'random'] as const;
/** "Not lately": no play in this many days. */
export const NOT_LATELY_DAYS = 30;
export const SMART_LIMITS = [25, 50, 100, 200, 500] as const;
const MAX_PICKS = 100;
const MAX_WORDS = 100;

export interface VideoRules {
  channels: string[];
  categories: string[];
  followedOnly: boolean;
  watched: typeof VIDEO_WATCHED[number];
  kind: typeof VIDEO_KINDS[number];
  words: string;
  minMinutes: number | null;
  maxMinutes: number | null;
  withinDays: number | null;
  sort: typeof VIDEO_SORTS[number];
  limit: number;
}

export interface MusicRules {
  artists: string[];
  genres: string[];
  likedOnly: boolean;
  played: typeof MUSIC_PLAYED[number];
  minMinutes: number | null;
  maxMinutes: number | null;
  withinDays: number | null;
  sort: typeof MUSIC_SORTS[number];
  limit: number;
}

export const DEFAULT_VIDEO_RULES: VideoRules = {
  channels: [], categories: [], followedOnly: false, watched: 'unwatched', kind: 'video', words: '',
  minMinutes: null, maxMinutes: null, withinDays: null, sort: 'newest', limit: 100,
};
export const DEFAULT_MUSIC_RULES: MusicRules = {
  artists: [], genres: [], likedOnly: false, played: 'any', minMinutes: null, maxMinutes: null, withinDays: null, sort: 'added', limit: 100,
};

type Problem = { ok: false; error: string };

class RuleError extends Error {}

function reader(raw: Record<string, unknown>) {
  const at = (key: string) => (raw[key] === null ? undefined : raw[key]);
  return {
    list(key: string): string[] {
      const value = at(key) ?? [];
      if (!Array.isArray(value) || value.length > MAX_PICKS || value.some((v) => typeof v !== 'string' || !v || v.length > 200)) {
        throw new RuleError(`${key} must be a list of at most ${MAX_PICKS} names.`);
      }
      return [...new Set(value as string[])];
    },
    flag(key: string): boolean {
      const value = at(key) ?? false;
      if (typeof value !== 'boolean') throw new RuleError(`${key} must be true or false.`);
      return value;
    },
    pick<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
      const value = at(key) ?? fallback;
      if (!(allowed as readonly unknown[]).includes(value)) throw new RuleError(`${key} must be one of: ${allowed.join(', ')}.`);
      return value as T;
    },
    number(key: string, min: number, max: number): number | null {
      const value = at(key);
      if (value === undefined) return null;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new RuleError(`${key} must be a whole number between ${min} and ${max}.`);
      return value;
    },
    text(key: string, max: number): string {
      const value = at(key) ?? '';
      if (typeof value !== 'string' || value.length > max) throw new RuleError(`${key} must be a text of at most ${max} characters.`);
      return value.trim();
    },
  };
}

function common(r: ReturnType<typeof reader>) {
  const minMinutes = r.number('minMinutes', 0, 1440);
  const maxMinutes = r.number('maxMinutes', 1, 1440);
  if (minMinutes !== null && maxMinutes !== null && minMinutes > maxMinutes) throw new RuleError('The shortest length is above the longest one.');
  return { minMinutes, maxMinutes, withinDays: r.number('withinDays', 1, 3650), limit: r.number('limit', 1, 500) ?? 100 };
}

function checked<T>(raw: unknown, build: (r: ReturnType<typeof reader>) => T): { ok: true; rules: T } | Problem {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'rules must be an object.' };
  try {
    return { ok: true, rules: build(reader(raw as Record<string, unknown>)) };
  } catch (err) {
    if (err instanceof RuleError) return { ok: false, error: err.message };
    throw err;
  }
}

/** Checks rules from a request; missing ones do not filter. */
export function parseVideoRules(raw: unknown) {
  return checked<VideoRules>(raw, (r) => ({
    channels: r.list('channels'),
    categories: r.list('categories'),
    followedOnly: r.flag('followedOnly'),
    watched: r.pick('watched', VIDEO_WATCHED, 'any'),
    kind: r.pick('kind', VIDEO_KINDS, 'video'),
    words: r.text('words', MAX_WORDS),
    sort: r.pick('sort', VIDEO_SORTS, 'newest'),
    ...common(r),
  }));
}

export function parseMusicRules(raw: unknown) {
  return checked<MusicRules>(raw, (r) => ({
    artists: r.list('artists'),
    genres: r.list('genres'),
    likedOnly: r.flag('likedOnly'),
    played: r.pick('played', MUSIC_PLAYED, 'any'),
    sort: r.pick('sort', MUSIC_SORTS, 'added'),
    ...common(r),
  }));
}
