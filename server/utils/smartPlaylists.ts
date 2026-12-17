import type Database from 'better-sqlite3';
import { NOT_LATELY_DAYS, parseMusicRules, parseVideoRules, type MusicRules, type VideoRules } from '../../shared/smartPlaylists';
import { readChildRules } from './childAccounts';
import { effectiveCategoriesSql } from './channelCategories';
import { visibleTrackCondition, type FavoritesSession } from './musicFavorites';
import { normaliseLabelKey, rawValuesForKeys } from './musicDiscover';
import { badRequest } from './validation';
import { videoVisibilitySql, type VideoViewer } from './videoAccess';
import { completedSql, inProgressSql } from './watchProgress';

/**
 * Smart playlists: the `rules` column of a playlist, looked up each time it is
 * read, always as its owner (their history, what they may see). They are
 * private, since what they hold tells what their owner watched.
 */

export const SMART_IS_PRIVATE = 'A smart playlist is always private.';
export const SMART_HAS_RULES = 'A smart playlist fills itself: change its rules instead.';

const DAY_MS = 86_400_000;
/** A shuffled order that only changes from one day to the next, so "next" stays put. */
const shuffled = (alias: string) => `((${alias}.rowid * 2654435761 + ${Math.floor(Date.now() / DAY_MS) * 7919}) % 4294967291)`;

/** The stored rules; null for an ordinary playlist (or rules nothing can read any more). */
export function storedVideoRules(raw: string | null | undefined): VideoRules | null {
  return stored(raw, parseVideoRules);
}
export function storedMusicRules(raw: string | null | undefined): MusicRules | null {
  return stored(raw, parseMusicRules);
}
function stored<T>(raw: string | null | undefined, parse: (value: unknown) => { ok: true; rules: T } | { ok: false }): T | null {
  if (!raw) return null;
  let value: unknown = {};
  try { value = JSON.parse(raw); } catch {}
  const result = parse(value);
  if (result.ok) return result.rules;
  const fallback = parse({});
  return fallback.ok ? fallback.rules : null;
}

/** Rules of a request body, or a 400. */
export function readVideoRules(raw: unknown): VideoRules {
  const result = parseVideoRules(raw);
  return result.ok ? result.rules : badRequest(result.error);
}
export function readMusicRules(raw: unknown): MusicRules {
  const result = parseMusicRules(raw);
  return result.ok ? result.rules : badRequest(result.error);
}

/** The account a playlist belongs to, as the viewer its rules are read for. */
export function ownerAsViewer(db: Database.Database, userId: string): VideoViewer {
  const row = db.prepare('SELECT role, child_rules FROM users WHERE id = ?').get(userId) as { role: 'admin' | 'user'; child_rules: string | null } | undefined;
  return { id: userId, role: row?.role ?? 'user', child: readChildRules(row?.child_rules) };
}

const VIDEO_ORDER: Record<VideoRules['sort'], () => string> = {
  newest: () => 'v.upload_date DESC',
  oldest: () => 'v.upload_date ASC',
  added: () => 'v.created_at DESC',
  shortest: () => 'v.duration ASC',
  longest: () => 'v.duration DESC',
  popular: () => 'v.view_count DESC',
  random: () => shuffled('v'),
};

/** The downloaded videos that match, in order. */
export function smartVideoIds(db: Database.Database, owner: VideoViewer, rules: VideoRules): string[] {
  const visible = videoVisibilitySql(owner);
  const where = ["v.download_status = 'completed'", visible.sql, 'v.id NOT IN (SELECT video_id FROM user_hidden_videos WHERE user_id = ?)'];
  const params: unknown[] = [owner.id, ...visible.params, owner.id];
  const add = (sql: string, ...values: unknown[]) => { where.push(sql); params.push(...values); };

  if (rules.channels.length > 0) add('v.channel_id IN (SELECT value FROM json_each(?))', JSON.stringify(rules.channels));
  if (rules.categories.length > 0) {
    const wanted = JSON.stringify(rules.categories);
    const has = (list: string) => `EXISTS (SELECT 1 FROM json_each(${list}) have JOIN json_each(?) want ON have.value = want.value COLLATE NOCASE)`;
    add(`(${has("CASE WHEN json_valid(v.categories) THEN v.categories ELSE '[]' END")} OR ${has(effectiveCategoriesSql('c'))})`, wanted, wanted);
  }
  if (rules.followedOnly) add('v.channel_id IN (SELECT channel_id FROM user_subscriptions WHERE user_id = ?)', owner.id);
  if (rules.kind !== 'all') add('v.is_short = ?', rules.kind === 'short' ? 1 : 0);
  if (rules.watched === 'unwatched') add(`COALESCE(${completedSql()}, 0) = 0`);
  if (rules.watched === 'watched') add(completedSql());
  if (rules.watched === 'started') add(inProgressSql());
  for (const word of rules.words.split(/\s+/).filter(Boolean)) add("v.title LIKE ? ESCAPE '\\'", `%${word.replace(/[\\%_]/g, '\\$&')}%`);
  if (rules.minMinutes !== null) add('v.duration >= ?', rules.minMinutes * 60);
  if (rules.maxMinutes !== null) add('v.duration <= ?', rules.maxMinutes * 60);
  if (rules.withinDays !== null) add('v.upload_date >= ?', new Date(Date.now() - rules.withinDays * DAY_MS).toISOString().slice(0, 10).replace(/-/g, ''));

  return (db.prepare(`
    SELECT v.id FROM videos v JOIN channels c ON c.id = v.channel_id
    LEFT JOIN user_history h ON h.video_id = v.id AND h.user_id = ?
    WHERE ${where.join(' AND ')} ORDER BY ${VIDEO_ORDER[rules.sort]()}, v.id LIMIT ?
  `).all(...params, rules.limit) as { id: string }[]).map((row) => row.id);
}

const MUSIC_ORDER: Record<MusicRules['sort'], () => string> = {
  added: () => 't.created_at DESC',
  mostPlayed: () => 'COALESCE(p.plays, 0) DESC, t.title COLLATE NOCASE',
  longUnheard: () => 'COALESCE(p.last, 0) ASC',
  title: () => 't.title COLLATE NOCASE',
  random: () => shuffled('t'),
};

/** The downloaded songs that match, in order. */
export function smartTrackIds(db: Database.Database, owner: FavoritesSession, rules: MusicRules): string[] {
  const where = [visibleTrackCondition(owner)];
  const params: unknown[] = [owner.id];
  const add = (sql: string, ...values: unknown[]) => { where.push(sql); params.push(...values); };

  if (rules.artists.length > 0) {
    const wanted = JSON.stringify(rules.artists);
    add('(t.artist_id IN (SELECT value FROM json_each(?)) OR t.id IN (SELECT track_id FROM music_track_artists WHERE artist_id IN (SELECT value FROM json_each(?))))', wanted, wanted);
  }
  if (rules.genres.length > 0) {
    const spellings = (db.prepare('SELECT DISTINCT genre FROM music_tracks WHERE genre IS NOT NULL').all() as { genre: string }[]).map((r) => r.genre);
    add('t.genre IN (SELECT value FROM json_each(?))', JSON.stringify(rawValuesForKeys(spellings, rules.genres.map(normaliseLabelKey))));
  }
  if (rules.likedOnly) add('t.id IN (SELECT track_id FROM music_favorites WHERE user_id = ?)', owner.id);
  if (rules.played === 'never') add('p.last IS NULL');
  if (rules.played === 'played') add('p.last IS NOT NULL');
  if (rules.played === 'notLately') add('COALESCE(p.last, 0) < ?', Date.now() - NOT_LATELY_DAYS * DAY_MS);
  if (rules.minMinutes !== null) add('t.duration >= ?', rules.minMinutes * 60);
  if (rules.maxMinutes !== null) add('t.duration <= ?', rules.maxMinutes * 60);
  if (rules.withinDays !== null) add('t.created_at >= ?', Date.now() - rules.withinDays * DAY_MS);

  return (db.prepare(`
    SELECT t.id FROM music_tracks t JOIN music_artists a ON a.id = t.artist_id
    LEFT JOIN (SELECT track_id, COUNT(*) AS plays, MAX(played_at) AS last FROM music_play_history WHERE user_id = ? GROUP BY track_id) p ON p.track_id = t.id
    WHERE ${where.join(' AND ')} ORDER BY ${MUSIC_ORDER[rules.sort]()}, t.id LIMIT ?
  `).all(...params, rules.limit) as { id: string }[]).map((row) => row.id);
}

/**
 * The entries of a personal video playlist as (video_id, position), whichever
 * kind it is: a FROM source with one parameter.
 */
export function playlistEntries(db: Database.Database, playlist: { id: string; user_id: string; rules: string | null }): { sql: string; param: string } {
  const rules = storedVideoRules(playlist.rules);
  if (!rules) return { sql: '(SELECT video_id, position FROM personal_playlist_videos WHERE playlist_id = ?)', param: playlist.id };
  return { sql: '(SELECT value AS video_id, key AS position FROM json_each(?))', param: JSON.stringify(smartVideoIds(db, ownerAsViewer(db, playlist.user_id), rules)) };
}

/** What a list shows of a smart playlist: how many videos, and the first one. */
export function smartPlaylistCard(db: Database.Database, owner: VideoViewer, raw: string): { video_count: number; cover_video_id: string | null; thumbnail_path: string | null } {
  const ids = smartVideoIds(db, owner, storedVideoRules(raw)!);
  const first = ids[0] ?? null;
  const cover = first && (db.prepare('SELECT local_thumbnail_path AS path FROM videos WHERE id = ?').get(first) as { path: string | null } | undefined);
  return { video_count: ids.length, cover_video_id: first, thumbnail_path: cover ? cover.path : null };
}
