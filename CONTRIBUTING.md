# Contributing to YouKeep

Thanks for your interest! YouKeep is a Nuxt 4 app (Vue 3 + Nitro) with SQLite (`better-sqlite3`)
and `yt-dlp`.

## Run it from source

Node 22 or newer, `ffmpeg` and `yt-dlp` on the PATH.

```sh
npm ci
npm run dev        # http://localhost:3000, the first visit creates the administrator
npm test           # the whole Vitest suite
npm run build      # production build in .output/
```

Data goes to `./data` (database, downloads) unless the download folders are mounted as in
`docker-compose.yml`.

## Before opening a pull request

- `npm test` passes; add a test next to the code you change (`tests/unit`, `tests/integration`).
- Interface text goes into the `i18n/` catalogues.
- Server routes check the session and the user's rights (`server/utils/auth.ts`) — see
  [`docs/SECURITY.md`](docs/SECURITY.md) for the threat model.
- A change to the database adds a migration in `server/utils/db.ts`; never edit an existing one.
- One change per pull request, with a short description of what it does and how you checked it.

Every pull request is tested, built as a Docker image and started by GitHub Actions.
[`docs/MANUAL_TEST_PLAN.md`](docs/MANUAL_TEST_PLAN.md) lists what to try by hand for a release.

## Licence

YouKeep is AGPL-3.0. By contributing, you agree that your contribution is released under it.
