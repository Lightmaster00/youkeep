# How YouKeep is built

One Nuxt 4 application: the Vue interface (`app/`) and the Nitro server (`server/`) are built
together and run as one Node process, in one Docker image.

## Folders

| Folder | What's in it |
|--------|--------------|
| `app/pages` | Routes: home, watch, shorts, channels, subscriptions, playlists, music, podcasts, search, account, settings, admin |
| `app/components`, `app/composables`, `app/layouts`, `app/spaces` | Interface pieces and the state they share |
| `server/api` | REST API, grouped as `auth`, `account`, `admin`, `channels`, `videos`, `playlists`, `music`, `podcasts`, `subscriptions`, `settings`, `home` |
| `server/middleware` | Applied to every request: request limits, security headers, CSRF, login, admin-only and child-account limits, forced password change and TOTP setup |
| `server/routes` | The downloaded files (videos, music, podcasts, DeArrow thumbnails) |
| `server/plugins` | Background jobs: scheduler, nightly backups, archive check, loudness, subtitle index, database maintenance, session cleanup, clean shutdown |
| `server/utils` | The work itself: `db.ts` (SQLite schema and migrations), downloads and the queue worker, channel ingest, music and podcast downloaders, notifications, backups, archive check, DeArrow, child accounts, API tokens… |
| `shared/` | Types and helpers used by both sides |
| `i18n/` | Interface text |
| `tests/` | Vitest: unit and integration tests (the server is exercised in-process) |
| `unraid/` | Community Applications template |

## Data

- `data/youkeep.db`: SQLite (users, subscriptions, videos, music, podcasts, playlists, settings,
  history), with FTS5 tables for search (titles, descriptions, subtitles).
- Media in `/downloads/videos`, `/downloads/music`, `/downloads/podcasts`.
- Nightly checked copies of the database (Settings › Backups).

## Downloads

Ingest reads a channel, playlist or feed with `yt-dlp`, stores the metadata and queues the videos;
the queue worker downloads them one by one (quality, retention and access options per channel), then
fetches subtitles, chapters and loudness. Music and podcasts have their own downloaders.

## Security

Threat model and what is protected: [`SECURITY.md`](SECURITY.md).

## CI

`.github/workflows/docker.yml` (*Test and publish*): runs the tests, builds the Docker image, starts
it (`scripts/check-image.sh`), then publishes it to GHCR.
