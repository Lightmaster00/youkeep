# Security

## Threat model

YouKeep is a self-hosted archive for a household or a group of friends. It runs on a home LAN, through a VPN (Tailscale, WireGuard), or on the internet behind an HTTPS reverse proxy with *Visitors must sign in* on. It is built to withstand password guessing and automated scans from the internet, not a targeted attack or a flood of traffic, and no outside party has audited it. A VPN, or a login in front of the proxy, remains the safer choice when only a few people need access.

Trust levels:

- **Guests** (not signed in) can open public channels, videos and shorts, and what a share link was made for. Nothing else. With *Visitors must sign in* (on by default on new installs), only share links are left, and each opens its own video or playlist, never the rest of the library.
- **Members** can browse private content, keep their own history, favorites, follows, playlists and progress, and manage their own API tokens.
- **Admins** manage the library, downloads, users and settings. An admin is trusted: admins can point downloads at folders on the server and add feeds on the LAN.
- **API tokens** act for their owner, limited by their scope (read-only or full access) and expiry. They can never create credentials, manage users or run destructive library operations; those need a browser session.

## What is protected

- Passwords are hashed with bcrypt; login runs the same work for unknown users, and failed logins are rate-limited per client address (an IPv6 /64 counts as one), per address and user name, and per account: 25 failures from any addresses close it for 15 minutes to devices it does not know. Its owner still gets in from a browser or address already used. Asking for the password again (password change, two-factor setup) is limited per account.
- Requests from internet addresses are limited per client, by cost: searches, pages, API calls and media files. The local network is not limited.
- *Administration from the local network only* (off by default) refuses every `/api/admin` route to internet addresses, administrators included. It can only be turned on from the local network.
- The first account of a new install, created from an internet address, takes a code written in the server log.
- Two-factor login (TOTP) is optional per account and can be made mandatory by an admin; the server then refuses everything but the setup. Wrong codes lock the account's code step after 10 tries whatever the address; a code works once; recovery codes are stored as bcrypt hashes. The TOTP secrets are encrypted with a key kept in the same database, so protect the database file and its backups.
- Database backups hold everything the database does, password hashes and stored secrets included. They are written readable by the server's user only; downloading or restoring one needs an admin browser session and is recorded in the security log. Restoring an old backup also brings back its passwords and two-factor settings, but not its sign-ins.
- Sessions are random IDs in `HttpOnly`, `SameSite=Lax` cookies (`Secure` over HTTPS), with a 7-day lifetime and at most 20 sessions per user. Unless "Keep me signed in" is ticked at login, a session also ends after 24 hours without use. Changing or resetting a password ends the user's other sessions and revokes their API tokens.
- Every state-changing request from a browser session needs a CSRF token (double-submit, HMAC of the session).
- A phone connected with the mobile app holds a token of its own, with the rights of its account except administration, passwords, API tokens and other phones. It ends after 90 days unused, when removed in Account, or when the password changes. Its QR code carries a random code that works once, within five minutes, and is kept in memory only as a hash; with two-factor on, showing one takes a session that proved a code less than ten minutes ago.
- *Site and YouKeep app only* (off by default) refuses every API token made by hand and turns *Visitors must sign in* on. It does not prove which program is calling: someone with a valid account could still write their own client, with that account's rights.
- API tokens are 256-bit random secrets stored as SHA-256 hashes, shown once; read-only tokens may only make GET/HEAD requests; expired tokens are refused and purged.
- Visibility (public / private / ultra-private) is checked on every page, API and media route, including byte-range requests.
- Outbound requests to addresses that come from third parties (podcast feeds, enclosures, redirects) are refused when they resolve to loopback, link-local, cloud-metadata or (unless an admin typed a LAN feed) private addresses. The check runs again at connect time on the address actually used, so DNS rebinding cannot slip through, and on every redirect hop (at most 5).
- With DeArrow on (off by default), the server asks sponsor.ajay.app about videos people look at. It sends the first four characters of the SHA-256 of the video id, shared by many videos, and no information about the viewer; the request comes from the server's address.
- YouTube cookies added by an admin can sign in to that Google account. Only the YouTube and Google lines of the file are kept, in `ytdlp-cookies.txt` in the data folder, readable by the server's user only. They are never sent back by the API nor logged, and setting them needs an admin browser session. Each yt-dlp run works on its own copy, deleted when it ends. A proxy password is stored in the database, shown masked, and kept out of logs and the process list.
- Every `/api/**` response (all of them depend on who asks) is sent with `Cache-Control: no-store` and `Vary: Cookie, Authorization`, so no shared or browser cache keeps one user's data for another. Media files keep their own caching.
- A security log records failed logins (address, attempted user name, reason), logins from a new address, password changes and resets, two-factor changes, API token creation and revocation, user creation, deletion and role changes, and library wipe/tidy runs. Admins read it in Settings → System → Security log (browser session only, never with an API token). Entries are kept 90 days, at most 5000 of them, failed logins using 2000 at most so that a flood cannot erase the rest; passwords, tokens, hashes and keys are never written to it.
- Response headers: Content-Security-Policy, `X-Content-Type-Options`, `Referrer-Policy`, frame protection, and `noindex` for crawlers.

## Known limitations

- Limits are kept in memory: a restart clears them. A flood of traffic from many addresses has to be stopped by the proxy or the network in front.
- "Local network" means private, loopback and VPN (100.64.0.0/10) addresses. Docker can show its own gateway address instead of the visitor's when YouKeep's port is published directly, for IPv6 in particular: another reason to always go through a proxy with `TRUST_PROXY` set.
- Video files keep their visibility checks, but a browser that already loaded one may keep its copy.
- Admins are fully trusted (see above). Give the admin role only to people you would give shell access to the server's media folders.
- Share links are long random tokens that cannot be rotated individually. Making a video or its channel more restricted ends the links made before; making a playlist private closes its link.
- yt-dlp and ffmpeg process content from the internet. They run as the container user with access to the media folders; keep the image updated so they get security fixes.
- Development dependencies (npm audit, checked 2026-10-19). These advisories have no patched release yet and only affect build tooling, which is not part of the built server:

  | Advisory | Package (latest = affected) | Pulled in by | Why it does not reach the running app |
  | --- | --- | --- | --- |
  | [GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm) (stack exhaustion on deeply nested patterns) | braces 3.0.3, via micromatch 4.0.8, fast-glob, globby 16 | nitropack (build) | Only expands glob patterns written in the build configuration; never sees user input and is not shipped. |
  | [GHSA-86w9-cpqp-85rv](https://github.com/advisories/GHSA-86w9-cpqp-85rv) (RSA PKCS#1 v1.5 signature check too lax) | node-forge 1.4.0 | listhen, via nitropack (dev server) | Only creates the self-signed certificate of `nuxt dev --https`; never used in production. |

  npm also lists `nuxt`, `nitropack`, `listhen`, `@nuxt/nitro-server`, `@nuxt/vite-builder` and `@nuxt/vite-server` only because they depend on the two packages above. The production server in `.output/server` contains just these packages: `@babel`, `@vue`, bcryptjs, better-sqlite3, bindings, devalue, entities, estree-walker, file-uri-to-path, fnv1a-64, hookable, nostics, object-identity, rss-parser, sax, source-map-js, ufo, undici, unhead, vue, vue-bundle-renderer, vue-router, xml2js, xmlbuilder. None of the flagged packages is among them, and none is bundled into the server code. Re-check with `npm audit` after upgrading Nuxt.

## Hardening checklist

- [ ] Put YouKeep behind an HTTPS reverse proxy, or reach it only over a VPN such as Tailscale or WireGuard. Do not forward port 3000 on your router.
- [ ] Go through Settings → System → Opening YouKeep to the internet until nothing is left to do, and turn on *Administration from the local network only*.
- [ ] Make two-factor mandatory (Settings → System), at least for administrators.
- [ ] Behind a proxy, set `TRUST_PROXY` to the number of proxies in front of YouKeep (see the README), and publish the container port on `127.0.0.1` only when the proxy runs on the same host.
- [ ] Use strong, unique passwords for every account, especially admins; do not keep the seeded `admin` password.
- [ ] Prefer read-only API tokens with an expiry; revoke tokens you no longer use.
- [ ] Review the security log in Settings → System from time to time.
- [ ] Back up the data folder (database, settings) regularly; see Backups in the README.
- [ ] Keep the Docker image updated (`docker compose pull && docker compose up -d`) for fixes to YouKeep, Node.js, yt-dlp and ffmpeg.

## Reporting a vulnerability

Please report security issues privately, not in a public issue: use GitHub's "Report a vulnerability" (private security advisory) on the repository, or contact the maintainer directly. Include the version or commit, the steps to reproduce and the impact you expect. You will get an answer as soon as possible; please allow time for a fix before disclosing.
