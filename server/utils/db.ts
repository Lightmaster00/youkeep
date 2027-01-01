import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import { getDataDir } from './dataDir';
import { applyPendingRestore } from './dbRestore';
import { ensurePodcastPubTs } from './podcastPubDate';
import { ensureMediaImports } from './mediaImportsTable';
import { ensureChannelCategories } from './channelCategories';
import { applyAutoSyncDefaults, SYNC_TYPE_CONFIG } from './autoSync';
import { applyPerformancePragmas, FTS_UPDATE_TRIGGERS, migrateFtsTriggers, migrateFtsRenameTriggers, runPlannerMaintenance } from './dbTuning';

let dbInstance: Database.Database | null = null;

export function getDb(): Database.Database {
  if (dbInstance?.open) return dbInstance;
  // Only graceful shutdown closes the connection. Reopening it silently would
  // leave a connection that is never checkpointed nor closed (and rerun the
  // migrations) for whatever late caller asked: refuse instead.
  if (dbInstance) throw new Error('The database connection is closed (the server is shutting down).');
  return reopenDb();
}

/** Opens the app database, replacing a closed connection (tests, explicit recovery). */
export function reopenDb(): Database.Database {
  if (dbInstance?.open) return dbInstance;
  const dataDir = getDataDir();
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  // A backup an admin chose to restore replaces the database before it opens.
  try {
    applyPendingRestore(dataDir);
  } catch (err) {
    console.error('[backup] The prepared restore could not be applied:', err);
  }

  dbInstance = openDatabase(path.join(dataDir, 'youkeep.db'));
  return dbInstance;
}

/**
 * Opens (creating or migrating as needed) the database file at `dbPath`. The
 * app uses it once, through getDb(); tests use it to check the real init path
 * on a database file of their own.
 */
export function openDatabase(dbPath: string): Database.Database {
  const db = new Database(dbPath);

  // Enable foreign keys
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  applyPerformancePragmas(db);

  // Create tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'user')),
      must_change_password INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS api_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      label TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS channels (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      avatar_url TEXT,
      banner_url TEXT,
      download_videos INTEGER DEFAULT 1,
      download_shorts INTEGER DEFAULT 0,
      download_lives INTEGER DEFAULT 0,
      date_after TEXT,
      sync_status TEXT DEFAULT 'paused',
      visibility TEXT DEFAULT 'public',
      custom_save_path TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS personal_playlists (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      user_id TEXT NOT NULL,
      visibility TEXT DEFAULT 'private' CHECK(visibility IN ('public', 'unlisted', 'private')),
      share_token TEXT UNIQUE,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS personal_playlist_videos (
      playlist_id TEXT NOT NULL,
      video_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      PRIMARY KEY (playlist_id, video_id),
      FOREIGN KEY (playlist_id) REFERENCES personal_playlists(id) ON DELETE CASCADE,
      FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
    );

    -- "Watch later": a per-user queue of videos, newest first.
    CREATE TABLE IF NOT EXISTS watch_later (
      user_id TEXT NOT NULL,
      video_id TEXT NOT NULL,
      added_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, video_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS videos (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      channel_id TEXT NOT NULL,
      upload_date TEXT,
      duration INTEGER,
      view_count INTEGER,
      local_video_path TEXT,
      local_thumbnail_path TEXT,
      download_status TEXT NOT NULL CHECK(download_status IN ('pending', 'downloading', 'completed', 'failed')),
      download_progress INTEGER DEFAULT 0,
      download_speed TEXT,
      download_eta TEXT,
      size_bytes INTEGER,
      priority INTEGER DEFAULT 0,
      visibility TEXT DEFAULT 'public',
      share_token TEXT UNIQUE,
      is_manually_queued INTEGER DEFAULT 0,
      is_short INTEGER DEFAULT 0,
      like_count INTEGER DEFAULT 0,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_channel_access (
      user_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      PRIMARY KEY (user_id, channel_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_subscriptions (
      user_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, channel_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      video_id TEXT NOT NULL,
      author TEXT NOT NULL,
      author_thumbnail TEXT,
      text TEXT NOT NULL,
      time_text TEXT,
      like_count INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS video_chapters (
      id TEXT PRIMARY KEY,
      video_id TEXT NOT NULL,
      start_time REAL NOT NULL,
      title TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('youtube', 'sponsorblock')),
      FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_history (
      user_id TEXT NOT NULL,
      video_id TEXT NOT NULL,
      watched_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, video_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_hidden_videos (
      user_id TEXT NOT NULL,
      video_id TEXT NOT NULL,
      hidden_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, video_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_preferences (
      user_id TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      video_id TEXT NOT NULL,
      user_id TEXT,
      reason TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS playlists (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      channel_id TEXT NOT NULL,
      thumbnail_url TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS playlist_videos (
      playlist_id TEXT NOT NULL,
      video_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      PRIMARY KEY (playlist_id, video_id),
      FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
      FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS music_artists (
      id TEXT PRIMARY KEY,
      channel_id TEXT UNIQUE,
      name TEXT NOT NULL,
      description TEXT,
      avatar_url TEXT,
      banner_url TEXT,
      sync_status TEXT DEFAULT 'paused',
      visibility TEXT DEFAULT 'public',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS music_albums (
      id TEXT PRIMARY KEY,
      artist_id TEXT NOT NULL,
      title TEXT NOT NULL,
      release_year INTEGER,
      cover_url TEXT,
      source TEXT NOT NULL CHECK(source IN ('youtube', 'manual')),
      created_at INTEGER NOT NULL,
      FOREIGN KEY (artist_id) REFERENCES music_artists(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS music_tracks (
      id TEXT PRIMARY KEY,
      artist_id TEXT NOT NULL,
      album_id TEXT,
      title TEXT NOT NULL,
      track_number INTEGER,
      genre TEXT,
      language TEXT,
      duration INTEGER,
      view_count INTEGER,
      upload_date TEXT,
      download_status TEXT DEFAULT 'pending',
      download_progress INTEGER DEFAULT 0,
      download_speed TEXT,
      download_eta TEXT,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (artist_id) REFERENCES music_artists(id) ON DELETE CASCADE,
      FOREIGN KEY (album_id) REFERENCES music_albums(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS music_track_artists (
      track_id TEXT NOT NULL,
      artist_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('primary', 'feat')),
      PRIMARY KEY (track_id, artist_id),
      FOREIGN KEY (track_id) REFERENCES music_tracks(id) ON DELETE CASCADE,
      FOREIGN KEY (artist_id) REFERENCES music_artists(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS music_play_history (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      played_at INTEGER NOT NULL,
      FOREIGN KEY (track_id) REFERENCES music_tracks(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS music_favorites (
      user_id TEXT NOT NULL,
      track_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, track_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (track_id) REFERENCES music_tracks(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS music_user_playlists (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS music_user_playlist_tracks (
      playlist_id TEXT NOT NULL,
      track_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      added_at INTEGER NOT NULL,
      PRIMARY KEY (playlist_id, track_id),
      FOREIGN KEY (playlist_id) REFERENCES music_user_playlists(id) ON DELETE CASCADE,
      FOREIGN KEY (track_id) REFERENCES music_tracks(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS podcast_shows (
      id TEXT PRIMARY KEY,
      feed_url TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      author TEXT,
      cover_url TEXT,
      language TEXT,
      sync_status TEXT DEFAULT 'paused',
      visibility TEXT DEFAULT 'public',
      last_checked_at INTEGER,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS podcast_episodes (
      id TEXT PRIMARY KEY,
      show_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      audio_url TEXT NOT NULL,
      local_file_path TEXT,
      local_thumbnail_path TEXT,
      duration INTEGER,
      episode_number INTEGER,
      season_number INTEGER,
      pub_date TEXT,
      download_status TEXT DEFAULT 'pending',
      download_progress INTEGER DEFAULT 0,
      download_speed TEXT,
      download_eta TEXT,
      last_error TEXT,
      share_token TEXT UNIQUE,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (show_id) REFERENCES podcast_shows(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS podcast_show_follows (
      user_id TEXT NOT NULL,
      show_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, show_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (show_id) REFERENCES podcast_shows(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS podcast_episode_progress (
      user_id TEXT NOT NULL,
      episode_id TEXT NOT NULL,
      position_seconds INTEGER NOT NULL,
      duration_seconds INTEGER,
      completed INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, episode_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (episode_id) REFERENCES podcast_episodes(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS search_platforms (
      id TEXT PRIMARY KEY,
      api_key TEXT NOT NULL DEFAULT '',
      api_secret TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );

    -- Translated video text per language (YouTube localizations). A row with
    -- NULL title and description is a negative entry: no translation exists.
    CREATE TABLE IF NOT EXISTS video_translations (
      video_id TEXT NOT NULL,
      lang TEXT NOT NULL,
      title TEXT,
      description TEXT,
      fetched_at INTEGER NOT NULL,
      PRIMARY KEY (video_id, lang),
      FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
    );

    -- DeArrow answers (server/utils/dearrow.ts). A row with NULL title and
    -- thumb_time is a negative entry: nothing was submitted for this video.
    CREATE TABLE IF NOT EXISTS video_dearrow (
      video_id TEXT PRIMARY KEY,
      title TEXT,
      thumb_time REAL,
      video_duration REAL,
      fetched_at INTEGER NOT NULL,
      FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
    );
  `);

  // Run schema updates if columns are missing (database migration)
  try { db.exec(`ALTER TABLE channels ADD COLUMN download_videos INTEGER DEFAULT 1;`); } catch (e) {}
  try { db.exec(`ALTER TABLE channels ADD COLUMN download_shorts INTEGER DEFAULT 0;`); } catch (e) {}
  try { db.exec(`ALTER TABLE channels ADD COLUMN download_lives INTEGER DEFAULT 0;`); } catch (e) {}
  try { db.exec(`ALTER TABLE channels ADD COLUMN date_after TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE channels ADD COLUMN sync_status TEXT DEFAULT 'paused';`); } catch (e) {}
  try { db.exec(`ALTER TABLE videos ADD COLUMN priority INTEGER DEFAULT 0;`); } catch (e) {}
  try { db.exec(`ALTER TABLE channels ADD COLUMN visibility TEXT DEFAULT 'public';`); } catch (e) {}
  try { db.exec(`ALTER TABLE videos ADD COLUMN visibility TEXT DEFAULT 'public';`); } catch (e) {}
  try { db.exec(`ALTER TABLE videos ADD COLUMN share_token TEXT;`); } catch (e) {}
  try { db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_videos_share_token ON videos(share_token);`); } catch (e) {}
  try { db.exec(`ALTER TABLE videos ADD COLUMN is_manually_queued INTEGER DEFAULT 0;`); } catch (e) {}
  try { db.exec(`ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0;`); } catch (e) {}
  try { db.exec(`ALTER TABLE users ADD COLUMN first_name TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE users ADD COLUMN last_name TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE users ADD COLUMN email TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE users ADD COLUMN phone TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE users ADD COLUMN dob TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE users ADD COLUMN ui_language TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE users ADD COLUMN content_language TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE channels ADD COLUMN custom_save_path TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE videos ADD COLUMN is_short INTEGER DEFAULT 0;`); } catch (e) {}
  try { db.exec(`ALTER TABLE videos ADD COLUMN like_count INTEGER DEFAULT 0;`); } catch (e) {}
  try { db.exec(`ALTER TABLE videos ADD COLUMN last_error TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE videos ADD COLUMN was_live INTEGER DEFAULT 0;`); } catch (e) {}
  try { db.exec(`ALTER TABLE user_history ADD COLUMN watch_time_seconds INTEGER DEFAULT 0;`); } catch (e) {}
  try { db.exec(`ALTER TABLE music_tracks ADD COLUMN local_file_path TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE music_tracks ADD COLUMN local_thumbnail_path TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE music_tracks ADD COLUMN size_bytes INTEGER;`); } catch (e) {}
  try { db.exec(`ALTER TABLE music_tracks ADD COLUMN has_clip INTEGER DEFAULT 0;`); } catch (e) {}
  try { db.exec(`ALTER TABLE videos ADD COLUMN retry_count INTEGER DEFAULT 0;`); } catch (e) {}
  try { db.exec(`ALTER TABLE music_tracks ADD COLUMN retry_count INTEGER DEFAULT 0;`); } catch (e) {}
  try { db.exec(`ALTER TABLE podcast_episodes ADD COLUMN retry_count INTEGER DEFAULT 0;`); } catch (e) {}
  // Background listing after a follow: 'importing' | 'done' | 'failed' (NULL = done before this existed).
  try { db.exec(`ALTER TABLE music_artists ADD COLUMN import_status TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE music_artists ADD COLUMN import_error TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE channels ADD COLUMN import_status TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE channels ADD COLUMN import_error TEXT;`); } catch (e) {}
  // Album matching (iTunes): see server/utils/albumMatch.ts.
  try { db.exec(`ALTER TABLE music_albums ADD COLUMN external_id TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE music_albums ADD COLUMN album_type TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE music_albums ADD COLUMN matched_by TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE music_tracks ADD COLUMN album_match_status TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE music_tracks ADD COLUMN album_match_at INTEGER;`); } catch (e) {}
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_music_albums_artist_external ON music_albums(artist_id, external_id) WHERE external_id IS NOT NULL;`);
  // A track whose album came from yt-dlp metadata (or an older manual edit) is
  // never matched: mark it 'manual' the first time it is seen.
  db.exec(`UPDATE music_tracks SET album_match_status = 'manual' WHERE album_id IS NOT NULL AND album_match_status IS NULL;`);
  ensurePodcastPubTs(db);
  // Files an administrator adds by hand, until they are in the library.
  ensureMediaImports(db);
  // API token expiry and scope ('full' | 'read'): tokens created before this
  // migration keep full access and never expire.
  try { db.exec(`ALTER TABLE api_tokens ADD COLUMN expires_at INTEGER;`); } catch (e) {}
  try { db.exec(`ALTER TABLE api_tokens ADD COLUMN scope TEXT NOT NULL DEFAULT 'full';`); } catch (e) {}
  // Phones connected with the mobile app are tokens of kind 'device'
  // (server/utils/devices.ts); the others were made by hand.
  try { db.exec(`ALTER TABLE api_tokens ADD COLUMN kind TEXT NOT NULL DEFAULT 'token';`); } catch (e) {}
  try { db.exec(`ALTER TABLE api_tokens ADD COLUMN platform TEXT;`); } catch (e) {}
  // Session idle timeout (server/utils/auth.ts): sessions from before this
  // migration count as "remember me" so nobody is signed out by an upgrade.
  try { db.exec(`ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER;`); } catch (e) {}
  try { db.exec(`ALTER TABLE sessions ADD COLUMN remember INTEGER NOT NULL DEFAULT 1;`); } catch (e) {}
  // Two-factor authentication (server/utils/totp.ts): the secret is stored
  // encrypted (AES-256-GCM, key derived from csrf_secret), totp_last_step is
  // the replay guard, and the ten recovery codes are bcrypt hashes.
  try { db.exec(`ALTER TABLE users ADD COLUMN totp_secret_enc TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;`); } catch (e) {}
  try { db.exec(`ALTER TABLE users ADD COLUMN totp_last_step INTEGER;`); } catch (e) {}
  // When a session last proved a TOTP code: creating an API token from a
  // session needs one less than ten minutes old while TOTP is on.
  try { db.exec(`ALTER TABLE sessions ADD COLUMN totp_verified_at INTEGER;`); } catch (e) {}
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_recovery_codes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      used_at INTEGER,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_user_recovery_codes_user ON user_recovery_codes(user_id);`); } catch (e) {}
  // Home, subscriptions and recommendations: YouTube categories and tags (JSON
  // arrays, filled after a download or by the metadata backfill), the
  // server-side resume position, and "seen" marks of subscription videos.
  try { db.exec(`ALTER TABLE videos ADD COLUMN categories TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE videos ADD COLUMN tags TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE videos ADD COLUMN metadata_enriched_at INTEGER;`); } catch (e) {}
  // Channel categories (server/utils/channelCategories.ts): the automatic
  // ones (JSON array, recomputed from the enriched videos) and an admin's
  // override (JSON array, NULL = automatic).
  try { db.exec(`ALTER TABLE channels ADD COLUMN categories TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE channels ADD COLUMN categories_override TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE user_history ADD COLUMN position_seconds INTEGER NOT NULL DEFAULT 0;`); } catch (e) {}
  try { db.exec(`ALTER TABLE user_history ADD COLUMN duration_seconds INTEGER;`); } catch (e) {}
  try { db.exec(`ALTER TABLE user_history ADD COLUMN position_updated_at INTEGER;`); } catch (e) {}
  // Per-channel download quality (server/utils/downloadQuality.ts): NULL = the
  // global default_download_quality setting, which itself defaults to 'best'.
  try { db.exec(`ALTER TABLE channels ADD COLUMN download_quality TEXT;`); } catch (e) {}
  // Per-channel retention (server/utils/retention.ts): keep the N last videos
  // and/or the videos less than X days old; NULL = that limit is off. Shorts
  // count in their own bucket by default.
  try { db.exec(`ALTER TABLE channels ADD COLUMN retention_keep_last INTEGER;`); } catch (e) {}
  try { db.exec(`ALTER TABLE channels ADD COLUMN retention_max_age_days INTEGER;`); } catch (e) {}
  try { db.exec(`ALTER TABLE channels ADD COLUMN retention_shorts_separate INTEGER DEFAULT 1;`); } catch (e) {}
  // Set for good on a video a person added or queued (is_manually_queued is
  // cleared once it is downloaded): retention never removes it.
  try { db.exec(`ALTER TABLE videos ADD COLUMN added_by_hand INTEGER NOT NULL DEFAULT 0;`); } catch (e) {}
  // Videos a retention pass removed: a later sync never re-queues these ids
  // (an admin adding one by hand removes its record and re-queues it).
  db.exec(`
    CREATE TABLE IF NOT EXISTS pruned_videos (
      video_id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL,
      pruned_at INTEGER NOT NULL,
      reason TEXT NOT NULL
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_seen_videos (
      user_id TEXT NOT NULL,
      video_id TEXT NOT NULL,
      seen_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, video_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
    );
  `);
  // Notification destinations (server/utils/notifications.ts): ntfy, Discord
  // or a generic webhook, each with its own events. config_json holds the
  // secrets (token, webhook URL, signing secret): masked by the API, never logged.
  db.exec(`
    CREATE TABLE IF NOT EXISTS notification_targets (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK(type IN ('ntfy', 'discord', 'webhook')),
      name TEXT NOT NULL,
      config_json TEXT NOT NULL DEFAULT '{}',
      events_json TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );
  `);
  // Security log (server/utils/securityLog.ts): capped and purged after 90 days.
  db.exec(`
    CREATE TABLE IF NOT EXISTS security_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at INTEGER NOT NULL,
      type TEXT NOT NULL,
      ip TEXT,
      user_id TEXT,
      username TEXT,
      details TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_security_events_created_at ON security_events(created_at);
  `);

  // Indexes on frequently filtered/joined columns that lack one (primary keys
  // and the FTS/share_token indexes above already cover the rest).
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_videos_channel_id ON videos(channel_id);
    CREATE INDEX IF NOT EXISTS idx_videos_download_status ON videos(download_status);
    CREATE INDEX IF NOT EXISTS idx_videos_visibility ON videos(visibility);
    CREATE INDEX IF NOT EXISTS idx_videos_channel_visibility_status ON videos(channel_id, visibility, download_status);
    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_user_history_user_id ON user_history(user_id);
    CREATE INDEX IF NOT EXISTS idx_user_history_video_id ON user_history(video_id);
    CREATE INDEX IF NOT EXISTS idx_personal_playlist_videos_playlist_id ON personal_playlist_videos(playlist_id);
    CREATE INDEX IF NOT EXISTS idx_music_play_history_user_track ON music_play_history(user_id, track_id);
    CREATE INDEX IF NOT EXISTS idx_music_play_history_user_played ON music_play_history(user_id, played_at DESC);
    CREATE INDEX IF NOT EXISTS idx_music_tracks_artist_id ON music_tracks(artist_id);
    CREATE INDEX IF NOT EXISTS idx_music_tracks_album_id ON music_tracks(album_id);
    CREATE INDEX IF NOT EXISTS idx_comments_video_id ON comments(video_id);
    CREATE INDEX IF NOT EXISTS idx_video_chapters_video_id ON video_chapters(video_id);
    CREATE INDEX IF NOT EXISTS idx_podcast_episodes_show_id ON podcast_episodes(show_id);
    CREATE INDEX IF NOT EXISTS idx_music_favorites_user_created ON music_favorites(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_music_user_playlists_user_id ON music_user_playlists(user_id);
    CREATE INDEX IF NOT EXISTS idx_music_user_playlist_tracks_track_id ON music_user_playlist_tracks(track_id);
    CREATE INDEX IF NOT EXISTS idx_podcast_show_follows_user_created ON podcast_show_follows(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_podcast_episode_progress_user_updated ON podcast_episode_progress(user_id, updated_at DESC);
  `);

  // Child-side indexes of foreign keys whose primary key starts with another
  // column: without them every cascade (deleting an artist, a show, a video,
  // a channel or a user) scanned the whole child table once per deleted row.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_music_play_history_track_id ON music_play_history(track_id);
    CREATE INDEX IF NOT EXISTS idx_music_favorites_track_id ON music_favorites(track_id);
    CREATE INDEX IF NOT EXISTS idx_music_track_artists_artist_id ON music_track_artists(artist_id);
    CREATE INDEX IF NOT EXISTS idx_music_albums_artist_id ON music_albums(artist_id);
    CREATE INDEX IF NOT EXISTS idx_podcast_episode_progress_episode_id ON podcast_episode_progress(episode_id);
    CREATE INDEX IF NOT EXISTS idx_podcast_show_follows_show_id ON podcast_show_follows(show_id);
    CREATE INDEX IF NOT EXISTS idx_personal_playlist_videos_video_id ON personal_playlist_videos(video_id);
    CREATE INDEX IF NOT EXISTS idx_playlist_videos_video_id ON playlist_videos(video_id);
    CREATE INDEX IF NOT EXISTS idx_user_hidden_videos_video_id ON user_hidden_videos(video_id);
    CREATE INDEX IF NOT EXISTS idx_reports_video_id ON reports(video_id);
    CREATE INDEX IF NOT EXISTS idx_user_channel_access_channel_id ON user_channel_access(channel_id);
    CREATE INDEX IF NOT EXISTS idx_user_subscriptions_channel_id ON user_subscriptions(channel_id);
    CREATE INDEX IF NOT EXISTS idx_api_tokens_user_id ON api_tokens(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_music_tracks_artist_status ON music_tracks(artist_id, download_status);
    CREATE INDEX IF NOT EXISTS idx_podcast_episodes_show_status ON podcast_episodes(show_id, download_status);
    CREATE INDEX IF NOT EXISTS idx_videos_channel_upload ON videos(channel_id, upload_date);
    CREATE INDEX IF NOT EXISTS idx_user_history_user_watched ON user_history(user_id, watched_at);
    -- Covering index for the home "popular" aggregation: COUNT(DISTINCT user_id)
    -- GROUP BY video_id over the whole history. Without it SQLite walks
    -- idx_user_history_video_id and looks up every row for user_id.
    CREATE INDEX IF NOT EXISTS idx_user_history_video_user ON user_history(video_id, user_id);
    CREATE INDEX IF NOT EXISTS idx_user_seen_videos_video_id ON user_seen_videos(video_id);
  `);

  // A row without an id cannot be updated or deleted by id (TEXT PRIMARY KEY
  // accepts NULL in SQLite): a worker would retry it forever.
  for (const table of ['videos', 'music_tracks', 'podcast_episodes']) {
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS ${table}_require_id BEFORE INSERT ON ${table}
      WHEN new.id IS NULL OR new.id = ''
      BEGIN
        SELECT RAISE(ABORT, '${table}: id is required');
      END;
    `);
  }

  // Usernames are unique without regard to case. An older database that
  // already holds such duplicates keeps working; an admin has to rename one.
  try {
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase ON users(lower(username));');
  } catch (err) {
    console.warn('[Database] Some usernames differ only by case; rename them to enable the case-insensitive uniqueness check:', (err as Error).message);
  }

  // Setup FTS5 Virtual Table for Search (if not exists)
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS videos_fts USING fts5(
        id UNINDEXED,
        title,
        description,
        channel_title,
        tokenize='porter'
      );
    `);

    // Create triggers to keep FTS table in sync with videos table
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS videos_ai AFTER INSERT ON videos BEGIN
        INSERT INTO videos_fts(rowid, id, title, description, channel_title)
        VALUES (
          new.rowid, 
          new.id, 
          new.title, 
          new.description, 
          (SELECT title FROM channels WHERE id = new.channel_id)
        );
      END;

      CREATE TRIGGER IF NOT EXISTS videos_ad AFTER DELETE ON videos BEGIN
        DELETE FROM videos_fts WHERE rowid = old.rowid;
      END;
    `);
    db.exec(FTS_UPDATE_TRIGGERS.videos_au);

    // Backfill any missing entries in FTS index
    db.exec(`
      INSERT INTO videos_fts(rowid, id, title, description, channel_title)
      SELECT rowid, id, title, description, (SELECT title FROM channels WHERE id = channel_id)
      FROM videos
      WHERE rowid NOT IN (SELECT rowid FROM videos_fts);
    `);
  } catch (err) {
    console.error('FTS5 virtual table initialization warning (ensure your SQLite build supports FTS5):', err);
  }

  // What the archive checks found (archiveCheck.ts).
  db.exec(`
    CREATE TABLE IF NOT EXISTS video_checks (
      video_id TEXT PRIMARY KEY,
      file_state TEXT,
      file_checked_at INTEGER,
      youtube_state TEXT,
      youtube_checked_at INTEGER,
      gone_since INTEGER,
      gone_confirmed INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
    );
  `);

  // How loud each file is (loudness.ts): kind is 'video', 'music' or 'podcast'.
  db.exec(`
    CREATE TABLE IF NOT EXISTS media_loudness (
      kind TEXT NOT NULL,
      media_id TEXT NOT NULL,
      lufs REAL,
      measured_at INTEGER NOT NULL,
      PRIMARY KEY (kind, media_id)
    );
  `);

  // Smart playlists: their rules as JSON, instead of a list of entries.
  try { db.exec(`ALTER TABLE personal_playlists ADD COLUMN rules TEXT;`); } catch (e) {}
  try { db.exec(`ALTER TABLE music_user_playlists ADD COLUMN rules TEXT;`); } catch (e) {}

  // Child accounts (childAccounts.ts): their rules as JSON, NULL for everyone else.
  try { db.exec(`ALTER TABLE users ADD COLUMN child_rules TEXT;`); } catch (e) {}
  db.exec(`
    CREATE TABLE IF NOT EXISTS child_screen_time (
      user_id TEXT NOT NULL,
      day TEXT NOT NULL,
      seconds INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, day),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  // Song lyrics already asked for (lyrics.ts). No text at all: none were found.
  db.exec(`
    CREATE TABLE IF NOT EXISTS music_lyrics (
      track_id TEXT PRIMARY KEY,
      synced TEXT,
      plain TEXT,
      instrumental INTEGER NOT NULL DEFAULT 0,
      fetched_at INTEGER NOT NULL,
      FOREIGN KEY (track_id) REFERENCES music_tracks(id) ON DELETE CASCADE
    );
  `);

  // What is said in the videos (subtitleIndex.ts). The index holds no text.
  db.exec(`
    CREATE TABLE IF NOT EXISTS subtitle_passages (
      id INTEGER PRIMARY KEY,
      video_id TEXT NOT NULL,
      lang TEXT NOT NULL,
      start_s REAL NOT NULL,
      end_s REAL NOT NULL,
      FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_subtitle_passages_video_id ON subtitle_passages(video_id);

    CREATE TABLE IF NOT EXISTS video_subtitle_scans (
      video_id TEXT PRIMARY KEY,
      scanned_at INTEGER NOT NULL,
      FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS subtitles_fts USING fts5(
      text,
      content='',
      contentless_delete=1,
      tokenize="unicode61 remove_diacritics 2"
    );

    CREATE TRIGGER IF NOT EXISTS subtitle_passages_ad AFTER DELETE ON subtitle_passages BEGIN
      DELETE FROM subtitles_fts WHERE rowid = old.id;
    END;
  `);

  // Setup FTS5 Virtual Table for Music Track Search (if not exists)
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS music_tracks_fts USING fts5(
        id UNINDEXED,
        title,
        artist_name,
        album_title,
        genre,
        tokenize='porter'
      );
    `);

    db.exec(`
      CREATE TRIGGER IF NOT EXISTS music_tracks_ai AFTER INSERT ON music_tracks BEGIN
        INSERT INTO music_tracks_fts(rowid, id, title, artist_name, album_title, genre)
        VALUES (
          new.rowid,
          new.id,
          new.title,
          (SELECT name FROM music_artists WHERE id = new.artist_id),
          (SELECT title FROM music_albums WHERE id = new.album_id),
          new.genre
        );
      END;

      CREATE TRIGGER IF NOT EXISTS music_tracks_ad AFTER DELETE ON music_tracks BEGIN
        DELETE FROM music_tracks_fts WHERE rowid = old.rowid;
      END;
    `);
    db.exec(FTS_UPDATE_TRIGGERS.music_tracks_au);

    db.exec(`
      INSERT INTO music_tracks_fts(rowid, id, title, artist_name, album_title, genre)
      SELECT rowid, id, title,
        (SELECT name FROM music_artists WHERE id = music_tracks.artist_id),
        (SELECT title FROM music_albums WHERE id = music_tracks.album_id),
        genre
      FROM music_tracks
      WHERE rowid NOT IN (SELECT rowid FROM music_tracks_fts);
    `);
  } catch (err) {
    console.error('FTS5 virtual table initialization warning (music_tracks_fts):', err);
  }

  // Setup FTS5 Virtual Table for Podcast Episode Search (if not exists)
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS podcast_episodes_fts USING fts5(
        id UNINDEXED,
        title,
        description,
        show_title,
        tokenize='porter'
      );
    `);

    db.exec(`
      CREATE TRIGGER IF NOT EXISTS podcast_episodes_ai AFTER INSERT ON podcast_episodes BEGIN
        INSERT INTO podcast_episodes_fts(rowid, id, title, description, show_title)
        VALUES (
          new.rowid,
          new.id,
          new.title,
          new.description,
          (SELECT title FROM podcast_shows WHERE id = new.show_id)
        );
      END;

      CREATE TRIGGER IF NOT EXISTS podcast_episodes_ad AFTER DELETE ON podcast_episodes BEGIN
        DELETE FROM podcast_episodes_fts WHERE rowid = old.rowid;
      END;
    `);
    db.exec(FTS_UPDATE_TRIGGERS.podcast_episodes_au);

    db.exec(`
      INSERT INTO podcast_episodes_fts(rowid, id, title, description, show_title)
      SELECT rowid, id, title, description,
        (SELECT title FROM podcast_shows WHERE id = podcast_episodes.show_id)
      FROM podcast_episodes
      WHERE rowid NOT IN (SELECT rowid FROM podcast_episodes_fts);
    `);
  } catch (err) {
    console.error('FTS5 virtual table initialization warning (podcast_episodes_fts):', err);
  }

  // Older databases still have full-text update triggers that fire on every
  // column (each download progress tick re-indexed the description).
  try {
    migrateFtsTriggers(db);
  } catch (err) {
    console.error('[Database] Could not migrate the full-text update triggers:', err);
  }
  try {
    migrateFtsRenameTriggers(db);
  } catch (err) {
    console.error('[Database] Could not set up the full-text rename triggers:', err);
  }

  // Seed settings if missing
  // Global download quality for channels without their own choice (downloadQuality.ts).
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('default_download_quality', 'best')").run();

  const settingsCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'downloader_paused'").get() as { count: number };
  if (settingsCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('downloader_paused', '0')").run();
    console.log('Seeded setting downloader_paused: 0');
  }

  const syncAllCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'sync_all_active'").get() as { count: number };
  if (syncAllCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('sync_all_active', '0')").run();
    console.log('Seeded setting sync_all_active: 0');
  }

  const cronEnabledCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'sync_cron_enabled'").get() as { count: number };
  if (cronEnabledCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('sync_cron_enabled', '0')").run();
    console.log('Seeded setting sync_cron_enabled: 0');
  }

  const cronScheduleCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'sync_cron_schedule'").get() as { count: number };
  if (cronScheduleCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('sync_cron_schedule', ?)").run(SYNC_TYPE_CONFIG.video.defaultSchedule);
    console.log(`Seeded setting sync_cron_schedule: ${SYNC_TYPE_CONFIG.video.defaultSchedule}`);
  }

  const musicSyncAllCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'music_sync_all_active'").get() as { count: number };
  if (musicSyncAllCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('music_sync_all_active', '0')").run();
    console.log('Seeded setting music_sync_all_active: 0');
  }

  const musicCronEnabledCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'music_sync_cron_enabled'").get() as { count: number };
  if (musicCronEnabledCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('music_sync_cron_enabled', '0')").run();
    console.log('Seeded setting music_sync_cron_enabled: 0');
  }

  const musicCronScheduleCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'music_sync_cron_schedule'").get() as { count: number };
  if (musicCronScheduleCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('music_sync_cron_schedule', ?)").run(SYNC_TYPE_CONFIG.music.defaultSchedule);
    console.log(`Seeded setting music_sync_cron_schedule: ${SYNC_TYPE_CONFIG.music.defaultSchedule}`);
  }

  const podcastSyncAllCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'podcast_sync_all_active'").get() as { count: number };
  if (podcastSyncAllCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('podcast_sync_all_active', '0')").run();
    console.log('Seeded setting podcast_sync_all_active: 0');
  }

  const podcastCronEnabledCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'podcast_sync_cron_enabled'").get() as { count: number };
  if (podcastCronEnabledCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('podcast_sync_cron_enabled', '0')").run();
    console.log('Seeded setting podcast_sync_cron_enabled: 0');
  }

  const podcastCronScheduleCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'podcast_sync_cron_schedule'").get() as { count: number };
  if (podcastCronScheduleCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('podcast_sync_cron_schedule', ?)").run(SYNC_TYPE_CONFIG.podcast.defaultSchedule);
    console.log(`Seeded setting podcast_sync_cron_schedule: ${SYNC_TYPE_CONFIG.podcast.defaultSchedule}`);
  }

  // One-time: automatic sync on by default (new and existing installs).
  applyAutoSyncDefaults(db);

  const defaultDirCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'default_downloads_dir'").get() as { count: number };
  if (defaultDirCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('default_downloads_dir', '')").run();
    console.log('Seeded setting default_downloads_dir: empty');
  }

  const podcastIndexKeyCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'podcastindex_api_key'").get() as { count: number };
  if (podcastIndexKeyCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('podcastindex_api_key', '')").run();
  }

  const podcastIndexSecretCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'podcastindex_api_secret'").get() as { count: number };
  if (podcastIndexSecretCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('podcastindex_api_secret', '')").run();
  }

  const searchPlatformIds = ['podcastindex', 'listennotes', 'youtube_data_api'];
  for (const platformId of searchPlatformIds) {
    const platformCheck = db.prepare('SELECT COUNT(*) as count FROM search_platforms WHERE id = ?').get(platformId) as { count: number };
    if (platformCheck.count === 0) {
      db.prepare('INSERT INTO search_platforms (id, api_key, api_secret, updated_at) VALUES (?, ?, ?, ?)').run(platformId, '', '', Date.now());
    }
  }

  // One-time migration: carry forward any previously-saved PodcastIndex
  // credentials from the old named settings rows into the new generic
  // search_platforms table. Gated on a dedicated migration-done flag (not
  // on "destination still empty") so it genuinely runs exactly once ever —
  // otherwise clearing the key via the new Search Platforms panel and
  // restarting the server would silently resurrect the old value forever,
  // since nothing writes the old settings rows anymore.
  const migrationFlagRow = db.prepare("SELECT value FROM settings WHERE key = 'search_platforms_migrated'").get() as { value: string } | undefined;
  if (migrationFlagRow?.value !== '1') {
    const oldPodcastIndexKeyRow = db.prepare("SELECT value FROM settings WHERE key = 'podcastindex_api_key'").get() as { value: string } | undefined;
    const oldPodcastIndexSecretRow = db.prepare("SELECT value FROM settings WHERE key = 'podcastindex_api_secret'").get() as { value: string } | undefined;
    if (oldPodcastIndexKeyRow?.value || oldPodcastIndexSecretRow?.value) {
      db.prepare("UPDATE search_platforms SET api_key = ?, api_secret = ?, updated_at = ? WHERE id = 'podcastindex'")
        .run(oldPodcastIndexKeyRow?.value || '', oldPodcastIndexSecretRow?.value || '', Date.now());
    }
    if (migrationFlagRow === undefined) {
      db.prepare("INSERT INTO settings (key, value) VALUES ('search_platforms_migrated', '1')").run();
    } else {
      db.prepare("UPDATE settings SET value = '1' WHERE key = 'search_platforms_migrated'").run();
    }
  }

  const sponsorBlockCategorySeeds = ['sponsor', 'intro', 'outro', 'selfpromo', 'interaction', 'filler'];
  for (const category of sponsorBlockCategorySeeds) {
    const key = `sponsorblock_${category}`;
    const check = db.prepare('SELECT COUNT(*) as count FROM settings WHERE key = ?').get(key) as { count: number };
    if (check.count === 0) {
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(key, 'ignore');
      console.log(`Seeded setting ${key}: ignore`);
    }
  }

  const maxConcurrentCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'max_concurrent_downloads'").get() as { count: number };
  if (maxConcurrentCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('max_concurrent_downloads', '2')").run();
    console.log('Seeded setting max_concurrent_downloads: 2');
  }

  const musicPausedCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'music_downloader_paused'").get() as { count: number };
  if (musicPausedCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('music_downloader_paused', '0')").run();
    console.log('Seeded setting music_downloader_paused: 0');
  }

  const musicMaxConcurrentCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'music_max_concurrent_downloads'").get() as { count: number };
  if (musicMaxConcurrentCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('music_max_concurrent_downloads', '2')").run();
    console.log('Seeded setting music_max_concurrent_downloads: 2');
  }

  const podcastPausedCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'podcast_downloader_paused'").get() as { count: number };
  if (podcastPausedCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('podcast_downloader_paused', '0')").run();
    console.log('Seeded setting podcast_downloader_paused: 0');
  }

  const podcastMaxConcurrentCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'podcast_max_concurrent_downloads'").get() as { count: number };
  if (podcastMaxConcurrentCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('podcast_max_concurrent_downloads', '2')").run();
    console.log('Seeded setting podcast_max_concurrent_downloads: 2');
  }

  const musicModuleEnabledCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'music_module_enabled'").get() as { count: number };
  if (musicModuleEnabledCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('music_module_enabled', '1')").run();
    console.log('Seeded setting music_module_enabled: 1');
  }

  const videoModuleEnabledCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'video_module_enabled'").get() as { count: number };
  if (videoModuleEnabledCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('video_module_enabled', '1')").run();
    console.log('Seeded setting video_module_enabled: 1');
  }

  const podcastsModuleEnabledCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'podcasts_module_enabled'").get() as { count: number };
  if (podcastsModuleEnabledCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('podcasts_module_enabled', '1')").run();
    console.log('Seeded setting podcasts_module_enabled: 1');
  }

  const contentSearchModeCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'content_search_mode'").get() as { count: number };
  if (contentSearchModeCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('content_search_mode', 'per_space')").run();
    console.log('Seeded setting content_search_mode: per_space');
  }

  const musicDownloadClipsCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'music_download_clips'").get() as { count: number };
  if (musicDownloadClipsCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('music_download_clips', '0')").run();
    console.log('Seeded setting music_download_clips: 0');
  }

  const albumMatchingCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'album_matching_enabled'").get() as { count: number };
  if (albumMatchingCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('album_matching_enabled', '1')").run();
    console.log('Seeded setting album_matching_enabled: 1');
  }

  const metadataBackfillCheck = db.prepare("SELECT COUNT(*) as count FROM settings WHERE key = 'metadata_backfill_enabled'").get() as { count: number };
  if (metadataBackfillCheck.count === 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('metadata_backfill_enabled', '1')").run();
    console.log('Seeded setting metadata_backfill_enabled: 1');
  }

  // The one-off channel categories migration, then the startup pass for
  // channels whose categories were never computed.
  ensureChannelCategories(db);

  // After the migrations: planner statistics (ANALYZE when there are none).
  runPlannerMaintenance(db);

  return db;
}
