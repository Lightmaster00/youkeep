import type Database from 'better-sqlite3';
import { badRequest } from './validation';
import { isSort, nameKey, type SortKey, type SortList } from '../../shared/mediaSorts';

// The ORDER BY of every sort offered by shared/mediaSorts.ts. Unknown values
// come last whatever the direction, and an id ends every order so that two
// pages never repeat nor skip a row.

const ready = new WeakSet<Database.Database>();
/** SQLite only folds ASCII letters: name_key() files accented titles where a person looks for them. */
function withNameKey(db: Database.Database): void {
  if (ready.has(db)) return;
  db.function('name_key', { deterministic: true }, (value: unknown) => nameKey(value));
  ready.add(db);
}

const last = (column: string, direction: 'ASC' | 'DESC') => `(${column} IS NULL) ASC, ${column} ${direction}`;
const name = (column: string, direction: 'ASC' | 'DESC') => `name_key(${column}) ${direction}, ${column} ${direction}`;

// YouTube's own counts first; what was added by hand has none, so how often it
// is played here decides between those.
const VIDEO_PLAYS = '(SELECT COUNT(*) FROM user_history h WHERE h.video_id = v.id)';
const TRACK_PLAYS = '(SELECT COUNT(*) FROM music_play_history h WHERE h.track_id = t.id)';
const EPISODE_PLAYS = '(SELECT COUNT(*) FROM podcast_episode_progress h WHERE h.episode_id = e.id)';
const EPISODE_DATE = 'COALESCE(e.pub_ts, e.created_at)';

/** The lists sorted here; the others are sorted in the browser. */
type ServerList = Exclude<SortList, 'playlists' | 'playlistItems'>;

const ORDERS: { [L in ServerList]: Partial<Record<SortKey, string>> } = {
  videos: {
    date_desc: 'v.upload_date DESC, v.created_at DESC, v.id ASC',
    date_asc: `${last('v.upload_date', 'ASC')}, v.created_at ASC, v.id ASC`,
    added_desc: 'v.created_at DESC, v.id ASC',
    name_asc: `${name('v.title', 'ASC')}, v.id ASC`,
    name_desc: `${name('v.title', 'DESC')}, v.id ASC`,
    views_desc: `COALESCE(v.view_count, 0) DESC, ${VIDEO_PLAYS} DESC, v.id ASC`,
    views_asc: 'COALESCE(v.view_count, 0) ASC, v.id ASC',
    duration_desc: 'COALESCE(v.duration, 0) DESC, v.id ASC',
    duration_asc: 'COALESCE(v.duration, 0) ASC, v.id ASC',
  },
  tracks: {
    date_desc: `${last('t.upload_date', 'DESC')}, t.created_at DESC, t.id DESC`,
    date_asc: `${last('t.upload_date', 'ASC')}, t.created_at ASC, t.id ASC`,
    added_desc: 't.created_at DESC, t.id DESC',
    name_asc: `${name('t.title', 'ASC')}, t.id ASC`,
    name_desc: `${name('t.title', 'DESC')}, t.id ASC`,
    popular: `COALESCE(t.view_count, 0) DESC, ${TRACK_PLAYS} DESC, t.id ASC`,
    duration_desc: 'COALESCE(t.duration, 0) DESC, t.id ASC',
    duration_asc: `${last('t.duration', 'ASC')}, t.id ASC`,
  },
  albums: {
    date_desc: `${last('al.release_year', 'DESC')}, al.created_at DESC, al.id ASC`,
    date_asc: `${last('al.release_year', 'ASC')}, al.created_at ASC, al.id ASC`,
    added_desc: 'al.created_at DESC, al.id DESC',
    name_asc: `${name('al.title', 'ASC')}, al.id ASC`,
    name_desc: `${name('al.title', 'DESC')}, al.id ASC`,
    popular: `SUM(COALESCE(t.view_count, 0)) DESC, SUM(${TRACK_PLAYS}) DESC, al.id ASC`,
  },
  artists: {
    name_asc: `${name('a.name', 'ASC')}, a.id ASC`,
    name_desc: `${name('a.name', 'DESC')}, a.id ASC`,
    popular: `SUM(COALESCE(t.view_count, 0)) DESC, SUM(${TRACK_PLAYS}) DESC, a.id ASC`,
    tracks_desc: 'COUNT(DISTINCT t.id) DESC, a.id ASC',
    added_desc: 'a.created_at DESC, a.id ASC',
  },
  shows: {
    name_asc: `${name('s.title', 'ASC')}, s.id ASC`,
    name_desc: `${name('s.title', 'DESC')}, s.id ASC`,
    date_desc: `${last(`MAX(${EPISODE_DATE})`, 'DESC')}, s.id ASC`,
    popular: `(SELECT COUNT(*) FROM podcast_show_follows f WHERE f.show_id = s.id) DESC, SUM(CASE WHEN e.id IS NULL THEN 0 ELSE ${EPISODE_PLAYS} END) DESC, s.id ASC`,
    episodes_desc: 'COUNT(e.id) DESC, s.id ASC',
    added_desc: 's.created_at DESC, s.id ASC',
  },
  episodes: {
    date_desc: `${EPISODE_DATE} DESC, e.id DESC`,
    date_asc: `${EPISODE_DATE} ASC, e.id ASC`,
    added_desc: 'e.created_at DESC, e.id DESC',
    name_asc: `${name('e.title', 'ASC')}, e.id ASC`,
    name_desc: `${name('e.title', 'DESC')}, e.id ASC`,
    popular: `${EPISODE_PLAYS} DESC, ${EPISODE_DATE} DESC, e.id ASC`,
    duration_desc: 'COALESCE(e.duration, 0) DESC, e.id ASC',
    duration_asc: `${last('e.duration', 'ASC')}, e.id ASC`,
  },
};

/** The sort a request asks for; '' when it asks for none. Anything unknown is a 400. */
export function requestedSort(list: ServerList, value: unknown): SortKey | '' {
  if (value === undefined || value === null || value === '') return '';
  if (!isSort(list, value)) badRequest('Unknown sort.');
  return value as SortKey;
}

/** `ORDER BY ...` for a sort, or `fallback` (a full order, without the keyword) when none was asked for. */
export function orderBySql(db: Database.Database, list: ServerList, sort: SortKey | '', fallback: string): string {
  if (!sort) return `ORDER BY ${fallback}`;
  withNameKey(db);
  return `ORDER BY ${ORDERS[list][sort]!}`;
}
