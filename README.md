<p align="center">
  <img src="public/icon.svg" width="88" alt="" />
</p>

<h1 align="center">YouKeep</h1>

<p align="center">
  <b>Your own YouTube, music and podcast library, on your server.</b><br />
  Follow channels, artists and shows; YouKeep downloads them with yt-dlp and plays them back in a clean web app.<br />
  One container, SQLite, no Elasticsearch.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-8b5cf6" /></a>
  <a href="https://github.com/Lightmaster00/youkeep/actions/workflows/docker.yml"><img alt="Tests and image" src="https://github.com/Lightmaster00/youkeep/actions/workflows/docker.yml/badge.svg" /></a>
  <img alt="Docker image: amd64 and arm64" src="https://img.shields.io/badge/docker-amd64%20%7C%20arm64-0ea5e9" />
</p>

![Home](docs/screenshots/home.webp)

<table>
  <tr>
    <td><img src="docs/screenshots/watch.webp" alt="Watching a video" /></td>
    <td><img src="docs/screenshots/music-lyrics.webp" alt="An album, with the lyrics following the song" /></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/podcasts.webp" alt="Podcasts, with where you stopped" /></td>
    <td><img src="docs/screenshots/search.webp" alt="Search finds words said in the videos" /></td>
  </tr>
</table>

<p align="center"><img src="docs/screenshots/phone.webp" width="520" alt="On a phone" /></p>

<sub>Every channel, video, song and show in these screenshots is invented.</sub>

## Why another one?

There are good tools already. [Pinchflat](https://github.com/kieraneglin/pinchflat) downloads for Plex, Jellyfin or Kodi and has no player of its own. [Tube Archivist](https://github.com/tubearchivist/tubearchivist) is a full video archive with its own player, built on Elasticsearch and Redis (three containers, a few GB of RAM).

YouKeep is for people who want to **watch and listen in YouKeep itself**, with a small footprint:

- **Videos, music and podcasts in one place.** Channels and Shorts, artists and albums (with lyrics and radio), podcast feeds (with where you stopped). One search covers all three, words said in the videos included.
- **A household, not just one admin.** Accounts with their own history, likes and playlists; **child accounts** limited to the channels you pick, with minutes per day and allowed hours.
- **One container.** Node and SQLite; images for `amd64` and `arm64` (Raspberry Pi 4/5, ARM NAS). Ready-made template for Unraid.
- **Careful by default.** Sign-in required, two-factor login, administration that can stay on your local network, no tracking and no outside fonts or scripts. See [docs/SECURITY.md](docs/SECURITY.md).

The server is free and open source (AGPL-3.0). A paid mobile app (Android, Android TV, iPhone) is planned; the web app does everything without it. Free apps for Samsung and LG TVs come with the server: see your server's **/tv** page and [docs/TV_APPS.md](docs/TV_APPS.md) (they are not covered by the AGPL).

## Quick start

```yaml
# docker-compose.yml
services:
  youkeep:
    image: ghcr.io/lightmaster00/youkeep:latest
    container_name: youkeep
    restart: unless-stopped
    init: true
    ports:
      - "3000:3000"
    volumes:
      - ./data:/app/data                     # database and settings
      - ./downloads/videos:/downloads/videos
      - ./downloads/music:/downloads/music
      - ./downloads/podcasts:/downloads/podcasts
    environment:
      - PUID=1000      # owner of the files YouKeep writes
      - PGID=1000
      - TZ=Europe/Paris
```

```bash
docker compose up -d
```

Open `http://<your-server>:3000` and create the administrator account. Then add a channel, an artist or a podcast feed in **Settings → Library**. The repository's [`docker-compose.yml`](docker-compose.yml) has every option, commented.

## Features

**Videos**
- Follow channels and playlists; new videos, Shorts and lives are downloaded on a schedule, in the quality you pick per channel (up to 2160p, or audio only).
- A player with chapters, subtitles, speed, theater mode, a sleep timer and resume where you stopped. Shorts in their own vertical viewer.
- Search in titles, descriptions and **what is said** (subtitles), opening the video at that moment.
- Per-channel retention (keep the last N videos, or those under X days), with playlists and videos in progress always kept.
- Optional [DeArrow](https://dearrow.ajay.app/) titles and thumbnails in place of clickbait ones.

**Music**
- Artists and albums from YouTube Music, with covers matched automatically; liked songs, playlists, smart playlists, radio from any song.
- Lyrics that follow the song (optional, from [LRCLIB](https://lrclib.net)).

**Podcasts**
- Any RSS feed, or an OPML import; episodes downloaded as they come out, progress kept per user.

**Everyone at home**
- Several accounts, each with its own history, likes, playlists and display preferences, in 9 languages.
- Child accounts limited to chosen channels, with daily minutes and allowed hours.
- Lock-screen and headphone controls, even volume across loud and quiet files.

**For the admin**
- Import a Google Takeout `subscriptions.csv` or an OPML file.
- Nightly database backups with one-click restore; an archive check that finds missing or damaged files.
- Notifications through ntfy, Discord or a signed webhook.
- Cookies, proxy, speed limit and pauses for yt-dlp when YouTube gets picky.
- API tokens (read-only or full, with expiry) for scripts.

<details>
<summary>Every feature, in detail</summary>

- **Automated Ingestion & Download**: Fetches metadata and automatically queues downloads for channels, playlists, shorts, or lives.
- **Dedicated Shorts Interface**: Scrollable reels viewer styled as a smartphone frame.
- **Lock Screen Controls**: Videos, music and podcasts show their title and cover on the lock screen and answer to headphone buttons and media keys.
- **Sleep Timer**: Every player can stop after 15 to 90 minutes, or at the end of the current video, song or episode. The volume goes down over the last ten seconds (except on iPhone, where a page cannot set it).
- **Even Volume**: Loud videos, songs and episodes are lowered to the level of the others while they play (files are never changed). On by default, per user, in Account → Display. New downloads are measured at once, an existing library at night from 3:00, two hours at most per night. No effect on iPhone and iPad.
- **Lyrics**: The music player can show a song's lyrics and follow them line by line; click a line to go there. Off by default (Settings → Downloads → Advanced), because the title, artist, album and length of a song are then sent to [LRCLIB](https://lrclib.net).
- **Smart Playlists**: Playlists that fill themselves from rules, for videos (channels, categories, watched or not, length, date, words in the title) and for music (artists, genres, liked, played or not, length, date). Private to their owner.
- **Child Accounts**: An account that only sees the channels you pick, with or without Music and Podcasts, with a number of minutes a day and allowed hours (Settings → Users). Turn on "Visitors must sign in" (Settings → System) as well, otherwise signing out shows everything public. Hours follow the container's `TZ`.
- **Search in What Is Said**: The search page also looks in the subtitles and opens the video at the right moment. New downloads are added at once; an existing archive is read in the background after the update. Only videos downloaded with subtitles (French, English or Spanish, automatic ones included) can be found this way.
- **FTS5 Virtual Table Search**: Highly performant search indexing of video titles, descriptions, and channel names.
- **Robust Authentication**: Multi-user support with custom password modification and optional two-factor login (TOTP), which an admin can make mandatory.
- **Custom Saved Paths**: Map downloaded channels directly to organized directories on disk.
- **Per-Channel Retention**: Each channel can keep only its N last videos or the videos less than X days old (both at once). Older videos are not downloaded in the first place, pruned ones are never re-downloaded by a sync, and videos in personal playlists, added by hand, or being watched are always protected.
- **DeArrow**: Optional community titles and thumbnails in place of clickbait ones. Off by default; only a partial hash of the video id is sent, and thumbnails are frames of your own files. Uses [DeArrow](https://dearrow.ajay.app/) data, licensed under CC BY-NC-SA 4.0.
- **Database Backups**: A checked copy of the database every night, kept in number, with one-click restore.
- **Archive Check**: Finds video files that are missing or damaged and downloads them again, and lists the videos that left YouTube while you still have them (retention never removes those). Settings → System → Archive check. Files are checked on the 1st of each month, since reading them wakes every disk; YouTube is asked about 100 videos a night. Music and podcast files are not checked.
- **Notifications**: ntfy, Discord or a generic webhook (HMAC-signed) when videos arrive, downloads fail for good, the download disk runs low or yt-dlp breaks — batched, rate-limited and secret-safe.
- **YouTube Access Options**: When YouTube asks the server to prove it is not a bot, add your cookies in Settings → Downloads → Advanced. The same place sets a proxy, a speed limit and pauses between requests. They apply to every yt-dlp run.
- **Per-Channel Download Quality**: Each channel picks a maximum resolution (up to 2160p) or audio-only; a global default covers the rest. The choice applies to future downloads only.
- **Subscription Import**: Drop a Google Takeout `subscriptions.csv` (YouTube channels) or an OPML export (podcasts): preview what it holds, pick what to follow, and import in the background with progress tracking and one-click retry of the failures.

</details>

## Directory & Volume Mapping

All persistent data is stored in the `/app/data` folder inside the container. In your `docker-compose.yml`, this is mapped to a local `./data` folder:

- **Database**: `./data/youkeep.db` (stores users, subscriptions, settings, history, and playlists)
- **Media**: `/downloads/videos`, `/downloads/music`, `/downloads/podcasts` (mount a host folder for each; falls back to `./data/downloads/` if not mounted)

---

## Unraid

**Option 1 - template (recommended).** A ready-made Community Applications template is in [`unraid/youkeep.xml`](unraid/youkeep.xml). On the Unraid terminal:

```bash
wget -O /boot/config/plugins/dockerMan/templates-user/my-youkeep.xml \
  https://raw.githubusercontent.com/Lightmaster00/youkeep/main/unraid/youkeep.xml
```

Then Docker tab -> **Add Container** -> pick **YouKeep** in the *Template* dropdown, adjust the paths and click **Apply**.

**Option 2 - manual.** In the Docker tab, **Add Container**:
   - Repository: `ghcr.io/lightmaster00/youkeep:latest` (the package must be public, or build locally with `docker build -t youkeep .` and use `youkeep`)
   - Port `3000` -> `3000`
   - Path `/app/data` -> `/mnt/user/appdata/youkeep` (database and settings)
   - Path `/downloads/videos` -> e.g. `/mnt/user/media/youkeep/videos`
   - Path `/downloads/music` -> e.g. `/mnt/user/media/youkeep/music`
   - Path `/downloads/podcasts` -> e.g. `/mnt/user/media/youkeep/podcasts`
   - Variables `PUID=99` and `PGID=100`
2. Open `http://<unraid-ip>:3000` and create the admin account.

`PUID`/`PGID` set the owner of `/app/data` and of every file the app writes. Make sure each media folder is writable by that uid:gid (Unraid shares are `nobody:users`, i.e. 99:100, by default). The entrypoint only changes ownership of `/app/data`, never of your media folders. A channel with a custom save path set in Settings needs its own extra mount for that path.

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PUID` / `PGID` | `99` / `100` | Owner of `/app/data` and of every file the app writes. `0` (root) is refused unless `ALLOW_ROOT=true` |
| `ALLOW_ROOT` | empty | Set to `true` to run as root anyway (not recommended: yt-dlp and ffmpeg parse untrusted media) |
| `TZ` | `UTC` | Timezone, e.g. `Europe/Paris`; download schedules (cron) run in it |
| `UMASK` | `022` | Permissions of created files (`000` = world-writable). An invalid value (not 3-4 octal digits) is ignored with a warning |
| `COOKIE_SECURE` | auto | Force `Secure` cookies on (`true`) or off (`false`) |
| `TRUST_PROXY` | empty | Number of reverse proxies in front of YouKeep (`true` = `1`). Empty: `X-Forwarded-*` headers are ignored. See below |
| `PORT` | `3000` | Port inside the container (usually just change the host port instead) |

### HTTPS / reverse proxy

Behind a reverse proxy (Nginx Proxy Manager, Traefik, Caddy, Cloudflare Tunnel...) set `TRUST_PROXY=1` (or the number of proxies chained in front of YouKeep). Without it, every visitor arrives from the proxy's address: the login rate limit then counts everyone as one client (a few wrong passwords lock everybody out for 15 minutes) and `X-Forwarded-Proto` is ignored. With `TRUST_PROXY=N` the client address is the Nth entry from the right of `X-Forwarded-For` (the entries to its left are sent by the client and can be forged). Never set it when YouKeep is reachable directly, without the proxy: anyone could then pick their own address.

Session cookies are marked `Secure` only when the request arrives over HTTPS (directly, or through a trusted proxy (`TRUST_PROXY`) that sends `X-Forwarded-Proto: https`). Plain `http://<lan-ip>:3000` works too. Set `COOKIE_SECURE=true` or `false` to force the behaviour.

When the proxy runs on the same host, publish the port on loopback only (`"127.0.0.1:3000:3000"` in `docker-compose.yml`): Docker's published ports bypass host firewalls such as ufw, so `"3000:3000"` also exposes the app directly, around the proxy.

### Backups

YouKeep saves its database every night at 2:10 (or shortly after a start when the last copy is over a day old) and keeps the last 7 copies in `/app/data/backups`. Settings → System → Database backups turns this off, changes how many are kept, saves one now and downloads one. It holds users, settings, history, playlists and the list of your media, not the media files.

Point the backup folder at another disk (mount one in the container, for example `/backups`): copies on the same disk as the database do not survive that disk.

**Restoring.** Pick a copy in Settings → System → Database backups, then restart the container. The current database is kept as `youkeep-before-restore-<date>.db`, and everyone signs in again. If YouKeep no longer starts, stop the container, copy a backup over `/app/data/youkeep.db`, delete `youkeep.db-wal` and `youkeep.db-shm`, and start it.

Media folders can be re-downloaded but are usually worth backing up too.

### Phones

The mobile app (in development) connects to your server's address with a YouKeep account, or by scanning the QR code shown in Account → Phones. Each phone gets its own access, listed and removable on that page; it ends after 90 days unused, or when the password changes. A phone never reaches administration, even with an administrator's account. The routes the app uses are described in [docs/MOBILE_API.md](docs/MOBILE_API.md).

### API tokens

Tokens created in Account give scripts and other clients access with the rights of their owner (an admin's token can manage channels, downloads and settings). Send one as `Authorization: Bearer yk_...`. The secret is shown once, at creation; only its hash is stored.

- **Scope.** *Read-only* (the default) tokens may only make `GET`/`HEAD` requests; any other method gets `403 This API token is read-only.`, admin routes included. *Full access* tokens can also change things. Tokens created before scopes existed keep full access.
- **Expiry.** 30 days, 90 days (the default), 1 year or never. Expired tokens are refused at once and deleted by the hourly cleanup. Tokens created before expiry existed never expire.
- The token list in Account shows each token's scope, expiry and when it was last used (updated at most once a minute).

*Site and YouKeep app only* (Settings → System) turns these tokens off for the whole server.

Create one token per client and revoke it when unused. A token can never manage accounts or credentials (create tokens, change passwords, manage users, search-platform keys), nor wipe the library, tidy it or change the downloads folder: those need a browser session.

---

### Exposure

YouKeep runs on your LAN, through a VPN, or on the internet behind an HTTPS reverse proxy. Before opening it to the internet:

1. Put a reverse proxy (Caddy, Nginx Proxy Manager, Traefik...) with HTTPS in front, and forward only its port 443 on your router. Never forward port 3000.
2. Set `TRUST_PROXY=1` (see above). Without it every visitor looks like the proxy: limits count them as one, and the local-network rules treat them all as outsiders.
3. Open Settings → System → **Opening YouKeep to the internet**: it shows what is still missing (HTTPS, *Visitors must sign in*, two-factor for administrators) and can keep administration on the local network.

On a new install, *Visitors must sign in* is on, and creating the first account from outside the local network asks for a code written in the log (`docker logs youkeep`). Installs made before this keep their setting. Publishing other people's videos without a sign-in may break copyright law where you live: keep sign-in on.

Cloudflare Tunnel hides your address, but Cloudflare restricts video delivery on its Free, Pro and Business plans: read [its policy](https://developers.cloudflare.com/fundamentals/reference/policies-compliances/delivering-videos-with-cloudflare/) first.

See [docs/SECURITY.md](docs/SECURITY.md) for the threat model, known limitations and a hardening checklist. Pages are marked `noindex` and `robots.txt` disallows all crawling.

## Development & Testing

Run the full test suite with:
```bash
npm run test
```

Tests are split into two Vitest projects, configured in `vitest.config.ts`:

- **`server`** (`tests/unit/**`, `tests/integration/**`) — Node-environment tests for `server/` code (API routes, DB utilities, download pipelines).
- **`component`** (`tests/component/**`) — Nuxt-environment tests for Vue components and composables, using [`@nuxt/test-utils`](https://nuxt.com/docs/getting-started/testing) (`mountSuspended()` for components) so Nuxt's auto-imports (`useFetch`, `useState`, `useToast`, etc.) resolve the same way they do in the app.

To iterate on just one project while working:
```bash
npx vitest run --project component
npx vitest run --project server
```

Writing a new component test: start from `tests/component/EmptyState.test.ts` for a simple presentational component, `tests/component/useMusicPlayer.test.ts` for a composable built on `useState`, or `tests/component/BaseModal.test.ts` for interaction/emit/lifecycle behavior. Each file's header comment explains the non-obvious mechanics it depends on (e.g. `useState`'s cross-test singleton behavior, watchers without `immediate: true`) — read it before copying the pattern to a component with different behavior.

### Dependency pins

A few versions are deliberately constrained in `package.json`; keep them until the reasons below stop applying:

- **`nuxt ~4.7.1`** (patches only). The component tests mock a file Nuxt generates (`#build/fetch.client.mjs`, see `tests/setup/component.ts`), which a minor release can move, as 4.7 did. Dependabot proposes the bump and CI gates it.
- **`overrides.vite ~8.3.8`**. Added for Nuxt 4.6, whose production build failed with Vite 8.4 (two rolldown versions in the tree, `[INVALID_EXTERNAL_ID] ... unctx ...`). Nuxt 4.7 asks for Vite `^8.4.0`, so this override should go: remove it, then run the full suite and `npm run build`.
- **`rolldown ~1.5.0`** is a direct dependency on purpose: it satisfies Nuxt's peer dependency.
- **`undici 7.30.5`** is pinned exactly: it backs `safeFetch`/the SSRF-guarded podcast pipeline, so bumps should be deliberate and run through the full suite.

`npm audit` is at **0 vulnerabilities**, kept there by three further overrides whose parents have no upstream fix path yet (their latest releases still require the vulnerable majors):

- **`tar ^8.1.4`** — build-time only (nitropack → archiver, @vercel/nft → node-pre-gyp); the advisories are about extracting hostile archives.
- **`minimatch ^11.0.10`** and **`js-beautify.glob ^15.0.2`** — dev-time only (@vue/test-utils → js-beautify → editorconfig/glob, nitropack → archiver → readdir-glob).

These force majors their parents declare as unsupported, so they are re-validated whenever Dependabot touches them: the full Vitest suite plus `npm run build` (which exercises archiver/readdir-glob through Nitro packaging and js-beautify through the component tests) must stay green. Drop an override as soon as the parent package ships a fixed range.

## License

YouKeep is free and open source: you can use, host, study, change and share it under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). If you let other people use a modified version over a network, you must offer them its source code.

The license covers this repository. Programs YouKeep runs (yt-dlp, ffmpeg) and the data it can fetch (DeArrow, LRCLIB) keep their own terms, and the media you archive stay under the rights of their authors.
