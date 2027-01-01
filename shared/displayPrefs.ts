// Pure module shared by the Nitro server and the Vue app (app code imports it
// via the `#shared/displayPrefs` alias, server code with relative paths): no Nuxt auto-imports and no I/O in here.

export type Density = 'compact' | 'comfortable' | 'spacious';
export type LandingSpace = 'auto' | 'video' | 'music' | 'podcasts';

export const DENSITIES: readonly Density[] = ['compact', 'comfortable', 'spacious'];
export const LANDING_SPACES: readonly LandingSpace[] = ['auto', 'video', 'music', 'podcasts'];
export const HIDEABLE_NAV_LINKS = ['/videos', '/shorts', '/channels', '/subscriptions', '/playlists'] as const;

export type HomeSectionId =
  | 'continue' | 'subscriptions' | 'forYou' | 'popular' | 'becauseYouWatched' | 'byCategory'
  | 'shorts' | 'playlists' | 'discoverChannels' | 'recentMusic' | 'newEpisodes';
export type PopularRanking = 'localViewers' | 'youtubeViews' | 'trending7d' | 'watchTime';

export const HOME_SECTION_IDS: readonly HomeSectionId[] = [
  'continue', 'subscriptions', 'forYou', 'popular', 'becauseYouWatched', 'byCategory',
  'shorts', 'playlists', 'discoverChannels', 'recentMusic', 'newEpisodes',
];
// Home section ids that existed once and were removed ('recent' was the video
// "Recently added" row). Stored or submitted lists that still name one are
// accepted and the id is dropped, so old preferences never fail to load.
export const RETIRED_HOME_SECTION_IDS: readonly string[] = ['recent'];
// Old ids that were renamed: accepted and read as the new id.
export const RENAMED_HOME_SECTION_IDS: Readonly<Record<string, HomeSectionId>> = { suggested: 'forYou' };
// The app defaults of earlier versions. A stored list equal to one of them was
// never chosen by anyone: it reads as absent, so the current default applies.
export const OLD_DEFAULT_HOME_SECTIONS: readonly (readonly string[])[] = [
  ['popular', 'suggested', 'subscriptions'],
  ['recent', 'popular', 'suggested', 'subscriptions'],
];
// Sections a logged-out visitor can see (the others need a user). The server
// mirrors this by returning null for guests in the personal builders of
// server/api/home/feed.get.ts: update both together.
// recentMusic/newEpisodes are listed because guests may see public content;
// the music/podcast visibility rules still filter what they get.
export const GUEST_HOME_SECTIONS: readonly HomeSectionId[] = ['popular', 'byCategory', 'shorts', 'recentMusic', 'newEpisodes'];
// The home rows that belong to a module other than Video (hidden when it is off).
export const MEDIA_HOME_SECTION_MODULE: Readonly<Partial<Record<HomeSectionId, 'music' | 'podcasts'>>> = {
  recentMusic: 'music',
  newEpisodes: 'podcasts',
};
export const POPULAR_RANKINGS: readonly PopularRanking[] = ['localViewers', 'youtubeViews', 'trending7d', 'watchTime'];
export const ROW_SIZES: readonly number[] = [10, 15, 20, 30];
export const SUBSCRIPTION_CHANNEL_COUNTS: readonly number[] = [4, 8, 12, 16];

export interface DisplayPrefs {
  density: Density;
  hiddenNavLinks: string[];
  landingSpace: LandingSpace;
  homeSections: HomeSectionId[];
  homeHero: boolean;
  autoplaySuggestions: boolean;
  evenVolume: boolean;
  popularRanking: PopularRanking;
  rowSize: number;
  subscriptionChannels: number;
}

export type PrefsPartial = Partial<DisplayPrefs>;
export type PrefKey = keyof DisplayPrefs;
export const PREF_KEYS: readonly PrefKey[] = [
  'density', 'hiddenNavLinks', 'landingSpace',
  'homeSections', 'homeHero', 'autoplaySuggestions', 'popularRanking', 'rowSize', 'subscriptionChannels', 'evenVolume',
];

// The default home list leaves out recentMusic/newEpisodes on purpose: they
// are opt-in rows of other modules.
export const APP_DEFAULTS: DisplayPrefs = {
  density: 'comfortable',
  hiddenNavLinks: [],
  landingSpace: 'auto',
  homeSections: ['continue', 'subscriptions', 'forYou', 'popular', 'becauseYouWatched', 'byCategory', 'shorts', 'playlists', 'discoverChannels'],
  homeHero: true,
  // Opt-in: ending a video outside a playlist stays a stop until the viewer
  // asks for the first sidebar suggestion to play.
  autoplaySuggestions: false,
  // Loud videos, songs and episodes are lowered to the level of the others.
  evenVolume: true,
  popularRanking: 'localViewers',
  rowSize: 15,
  subscriptionChannels: 8,
};

export class InvalidPrefError extends Error {
  key: string;
  constructor(key: string, message: string) {
    super(message);
    this.name = 'InvalidPrefError';
    this.key = key;
  }
}

// Thrown for a homeSections list made only of retired ids: callers treat the
// key as absent (inherit the default), never as an error.
class RetiredOnlyError extends Error {
  key: string;
  constructor(key: string) {
    super(`${key} only named removed sections.`);
    this.key = key;
  }
}

export interface ValidatedChange {
  set: PrefsPartial;
  remove: PrefKey[];
}

function validateValue(key: PrefKey, value: unknown): DisplayPrefs[PrefKey] {
  if (key === 'density') {
    if (typeof value === 'string' && (DENSITIES as readonly string[]).includes(value)) return value as Density;
    throw new InvalidPrefError(key, `density must be one of: ${DENSITIES.join(', ')}.`);
  }
  if (key === 'landingSpace') {
    if (typeof value === 'string' && (LANDING_SPACES as readonly string[]).includes(value)) return value as LandingSpace;
    throw new InvalidPrefError(key, `landingSpace must be one of: ${LANDING_SPACES.join(', ')}.`);
  }
  if (key === 'homeHero') {
    if (typeof value === 'boolean') return value;
    throw new InvalidPrefError(key, 'homeHero must be a boolean.');
  }
  if (key === 'autoplaySuggestions') {
    if (typeof value === 'boolean') return value;
    throw new InvalidPrefError(key, 'autoplaySuggestions must be a boolean.');
  }
  if (key === 'evenVolume') {
    if (typeof value === 'boolean') return value;
    throw new InvalidPrefError(key, 'evenVolume must be a boolean.');
  }
  if (key === 'popularRanking') {
    if (typeof value === 'string' && (POPULAR_RANKINGS as readonly string[]).includes(value)) return value as PopularRanking;
    throw new InvalidPrefError(key, `popularRanking must be one of: ${POPULAR_RANKINGS.join(', ')}.`);
  }
  if (key === 'rowSize') {
    if (typeof value === 'number' && ROW_SIZES.includes(value)) return value;
    throw new InvalidPrefError(key, `rowSize must be one of: ${ROW_SIZES.join(', ')}.`);
  }
  if (key === 'subscriptionChannels') {
    if (typeof value === 'number' && SUBSCRIPTION_CHANNEL_COUNTS.includes(value)) return value;
    throw new InvalidPrefError(key, `subscriptionChannels must be one of: ${SUBSCRIPTION_CHANNEL_COUNTS.join(', ')}.`);
  }
  if (key === 'homeSections') {
    if (!Array.isArray(value)) throw new InvalidPrefError(key, 'homeSections must be an array.');
    const seen = new Set<string>();
    const kept: string[] = [];
    for (const raw of value) {
      if (typeof raw === 'string' && RETIRED_HOME_SECTION_IDS.includes(raw)) continue;
      const renamed = typeof raw === 'string' && Object.prototype.hasOwnProperty.call(RENAMED_HOME_SECTION_IDS, raw);
      const item = renamed ? RENAMED_HOME_SECTION_IDS[raw as string]! : raw;
      if (typeof item !== 'string' || !(HOME_SECTION_IDS as readonly string[]).includes(item)) {
        throw new InvalidPrefError(key, `homeSections may only contain: ${HOME_SECTION_IDS.join(', ')}.`);
      }
      if (seen.has(item)) {
        // An old and a new name of the same row: keep the first.
        if (renamed || Object.values(RENAMED_HOME_SECTION_IDS).includes(item as HomeSectionId)) continue;
        throw new InvalidPrefError(key, 'homeSections must not contain duplicates.');
      }
      seen.add(item);
      kept.push(item);
    }
    // A list that named only retired ids would now hide every row: treat it as
    // never chosen, so the inherited default applies instead of an empty home.
    if (kept.length === 0 && value.length > 0) throw new RetiredOnlyError(key);
    return kept as HomeSectionId[];
  }
  // hiddenNavLinks
  if (!Array.isArray(value)) {
    throw new InvalidPrefError(key, 'hiddenNavLinks must be an array.');
  }
  const allowed = HIDEABLE_NAV_LINKS as readonly string[];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !allowed.includes(item)) {
      throw new InvalidPrefError(key, `hiddenNavLinks may only contain: ${allowed.join(', ')}.`);
    }
    if (seen.has(item)) {
      throw new InvalidPrefError(key, 'hiddenNavLinks must not contain duplicates.');
    }
    seen.add(item);
  }
  return [...value] as string[];
}

// Unknown keys are ignored; an invalid value for a known key throws; null is a
// removal marker (back to the inherited default).
export function validatePartial(input: unknown): ValidatedChange {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new InvalidPrefError('body', 'A JSON object of preferences is required.');
  }
  const set: PrefsPartial = {};
  const remove: PrefKey[] = [];
  for (const key of PREF_KEYS) {
    if (!(key in input)) continue;
    const value = (input as Record<string, unknown>)[key];
    if (value === null) {
      remove.push(key);
      continue;
    }
    try {
      (set as Record<string, unknown>)[key] = validateValue(key, value);
    } catch (err) {
      // Only retired ids: the same as clearing the key.
      if (err instanceof RetiredOnlyError) remove.push(key);
      else throw err;
    }
  }
  return { set, remove };
}

/** A stored homeSections list that is exactly an earlier app default. */
function isOldDefaultHomeSections(value: unknown): boolean {
  return Array.isArray(value)
    && OLD_DEFAULT_HOME_SECTIONS.some((old) => old.length === value.length && old.every((id, i) => value[i] === id));
}

// Stored JSON that is missing or corrupt is an empty partial; otherwise each
// known key is validated alone so one bad value never discards the others.
// null is a write-time removal marker only and is dropped here.
export function parseStoredPartial(raw: string | null | undefined): PrefsPartial {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out: PrefsPartial = {};
  for (const key of PREF_KEYS) {
    if (!(key in parsed)) continue;
    const value = (parsed as Record<string, unknown>)[key];
    if (value === null) continue;
    if (key === 'homeSections' && isOldDefaultHomeSections(value)) continue;
    try {
      (out as Record<string, unknown>)[key] = validateValue(key, value);
    } catch {
      // invalid stored value for this key: ignore it
    }
  }
  return out;
}

export function mergePrefs(base: DisplayPrefs, partial: PrefsPartial | null | undefined): DisplayPrefs {
  return {
    density: partial?.density ?? base.density,
    hiddenNavLinks: [...(partial?.hiddenNavLinks ?? base.hiddenNavLinks)],
    landingSpace: partial?.landingSpace ?? base.landingSpace,
    homeSections: [...(partial?.homeSections ?? base.homeSections)],
    homeHero: partial?.homeHero ?? base.homeHero,
    autoplaySuggestions: partial?.autoplaySuggestions ?? base.autoplaySuggestions,
    evenVolume: partial?.evenVolume ?? base.evenVolume,
    popularRanking: partial?.popularRanking ?? base.popularRanking,
    rowSize: partial?.rowSize ?? base.rowSize,
    subscriptionChannels: partial?.subscriptionChannels ?? base.subscriptionChannels,
  };
}

export function applyChange(current: PrefsPartial, change: ValidatedChange): PrefsPartial {
  const next: PrefsPartial = { ...current, ...change.set };
  for (const key of change.remove) delete next[key];
  return next;
}

export interface DisplayView {
  effective: DisplayPrefs;
  defaults: DisplayPrefs;
  overrides: PrefsPartial | null;
  adminDefaults: PrefsPartial;
}

export function buildView(adminDefaults: PrefsPartial, overrides: PrefsPartial | null): DisplayView {
  const defaults = mergePrefs(APP_DEFAULTS, adminDefaults);
  return { effective: mergePrefs(defaults, overrides), defaults, overrides, adminDefaults };
}
