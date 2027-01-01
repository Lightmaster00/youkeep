// The sorts of every list (videos, songs, albums, artists, shows, episodes),
// shared by the pages that offer them and the routes that apply them.
export const SORTS = {
  videos: ['date_desc', 'date_asc', 'added_desc', 'name_asc', 'name_desc', 'views_desc', 'views_asc', 'duration_desc', 'duration_asc'],
  tracks: ['added_desc', 'date_desc', 'date_asc', 'name_asc', 'name_desc', 'popular', 'duration_desc', 'duration_asc'],
  albums: ['date_desc', 'date_asc', 'added_desc', 'name_asc', 'name_desc', 'popular'],
  artists: ['name_asc', 'name_desc', 'popular', 'tracks_desc', 'added_desc'],
  shows: ['name_asc', 'name_desc', 'date_desc', 'popular', 'episodes_desc', 'added_desc'],
  episodes: ['date_desc', 'date_asc', 'added_desc', 'name_asc', 'name_desc', 'popular', 'duration_desc', 'duration_asc'],
  // Sorted in the browser, where the whole list is.
  playlists: ['added_desc', 'name_asc', 'name_desc', 'items_desc'],
  playlistItems: ['manual', 'date_desc', 'date_asc', 'name_asc', 'name_desc', 'popular', 'duration_desc', 'duration_asc'],
} as const;

export type SortList = keyof typeof SORTS;
export type SortKey = (typeof SORTS)[SortList][number];

/** The catalogue key of a sort, under `sort.`. */
export const SORT_LABELS: Record<SortKey, string> = {
  date_desc: 'dateDesc',
  date_asc: 'dateAsc',
  added_desc: 'addedDesc',
  name_asc: 'nameAsc',
  name_desc: 'nameDesc',
  views_desc: 'popular',
  views_asc: 'leastViewed',
  popular: 'popular',
  duration_desc: 'durationDesc',
  duration_asc: 'durationAsc',
  tracks_desc: 'tracksDesc',
  episodes_desc: 'episodesDesc',
  items_desc: 'itemsDesc',
  manual: 'manual',
};

export function isSort(list: SortList, value: unknown): value is SortKey {
  return typeof value === 'string' && (SORTS[list] as readonly string[]).includes(value);
}

/**
 * What a title is filed under: no case, no accents, no leading punctuation, and
 * numbers by their value, so an accented E is filed under E and "Part 2"
 * before "Part 10".
 */
export function nameKey(value: unknown): string {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/\d+/g, (digits) => digits.padStart(8, '0'));
}

interface Sortable { title?: string | null; upload_date?: string | null; view_count?: number | null; duration?: number | null }

/** The items of a playlist in the asked order ('manual', or anything unknown: as they are). Unknown dates and lengths go last. */
export function sortItems<T extends Sortable>(items: T[], sort: string): T[] {
  const cut = sort.lastIndexOf('_');
  const way = sort.slice(cut + 1) === 'desc' ? -1 : 1;
  const compare: Record<string, (a: T, b: T) => number> = {
    date: (a, b) => unknownLast(a.upload_date, b.upload_date, way),
    duration: (a, b) => unknownLast(a.duration, b.duration, way),
    name: (a, b) => nameKey(a.title).localeCompare(nameKey(b.title)) * way,
  };
  const by = sort === 'popular' ? (a: T, b: T) => (b.view_count ?? 0) - (a.view_count ?? 0) : isSort('playlistItems', sort) ? compare[sort.slice(0, cut)] : undefined;
  return by ? [...items].sort(by) : items;
}

function unknownLast(a: string | number | null | undefined, b: string | number | null | undefined, way: number): number {
  if (!a || !b) return Number(!a) - Number(!b);
  return a === b ? 0 : a < b ? -way : way;
}

/** Playlists in the asked order; they arrive newest first. */
export function sortPlaylists<T extends { title: string }>(playlists: T[], sort: string, count: (playlist: T) => number): T[] {
  if (sort === 'items_desc') return [...playlists].sort((a, b) => count(b) - count(a));
  return sort.startsWith('name_') ? sortItems(playlists, sort) : playlists;
}
