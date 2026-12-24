# Mobile API

What the YouKeep mobile app relies on. `tests/integration/mobile-devices.test.ts` checks the answers described here.

Changes: an addition adds a name to `features` in `GET /api/server`. Changing or removing something the app uses raises `apiVersion` (`shared/mobileApi.ts`).

## Recognising a server

`GET /api/server`, without an account:

```json
{ "app": "youkeep", "apiVersion": 1, "features": ["deviceLogin", "devicePairing", "tvLink", "mediaLinks", "tvLinkApp"] }
```

## Signing in

Every sign-in names the device: `"device": { "name": "Pixel 9", "platform": "android" }` (`android`, `ios`, `android-tv`, `apple-tv`, `samsung-tv` or `lg-tv`). A password or the site's QR code signs in phones only (`android`, `ios`; a TV gets **403**): TVs sign in with a TV code that the mobile app approves. It answers:

```json
{ "success": true, "token": "yk_…", "user": { "id": "…", "username": "…", "role": "user", "mustChangePassword": false, "totpEnabled": false, "totpSetupRequired": false, "child": null } }
```

The token is given once. Send it as `Authorization: Bearer yk_…` on `/api` and `/downloads*` requests.

- **Password:** `POST /api/auth/login` with `{ username, password, device }`. With two-factor on, it answers `{ "totpRequired": true, "challenge": "…" }` instead: send `{ challenge, code, device }` to `POST /api/auth/login/totp` within five minutes, from the same address.
- **QR code:** it contains `youkeep://pair?server=<address>&code=<code>`. Send `{ code, device }` to `POST /api/auth/device/pair`. A code works once, within five minutes.
- **TV code** (`tvLink`), for a TV where typing a password with the remote is a chore:
  1. `POST /api/auth/tv/start` with `{ device }` answers `{ userCode: "BCDF-GHJK", deviceCode, expiresAt, interval: 5, page: "/tv" }`. Show the code, and a QR code of `<address>/tv?code=<userCode>`. Keep `deviceCode` to yourself: it is the only thing that gets the token.
  2. The mobile app on a phone (`tvLinkApp`) scans that QR code (or takes the typed code), asks `GET /api/account/tv-link?code=<userCode>` for `{ device, expiresAt }`, shows the TV's name, and answers `POST /api/account/tv-link` with `{ code, approve: true | false }`. Only a phone's device token (`android` or `ios`) may: the site, API tokens and other TVs get **403**. The TV apps are free; the mobile app is what connects them. The `/tv` page, where a phone's camera lands, explains this and offers `youkeep://tv?server=<address>&code=<userCode>` to open the app on the code.
  3. Every `interval` seconds, `POST /api/auth/tv/poll` with `{ deviceCode }`: **202** `{ pending: true }` while waiting, **410** once refused or expired (ten minutes; show a new code), and the answer above, with the token, once approved. The link is then used up.
  A place can keep five TVs waiting at a time (429 beyond).

| Status | Meaning |
| --- | --- |
| 401 | Wrong user name or password, wrong two-factor code, or used or expired QR code. `data.restartLogin`: start again from the password |
| 403 | `data.reason` is `passwordChange` or `twoFactorSetup`: something to finish on the site first |
| 429 | Too many attempts |

## Signed media links

A player that cannot send the token (the `<video>` of a TV web app, a cast receiver) asks for signed links (`mediaLinks`): `POST /api/media/links` with `{ "paths": ["/downloads/…/x.mp4", …] }` (1 to 100 files of the server, from a connected device only) answers `{ "links": [...], "expiresAt": … }`, in the same order. A link opens that one file, for reading, for six hours, as the device that asked; it stops working as soon as the device is disconnected from the site.

## Staying connected

- The token ends after 90 days unused. Each use extends it.
- A 401 later means it was removed or has ended: go back to the sign-in screen.
- `GET /api/auth/me` returns the account.
- `POST /api/auth/logout` disconnects the phone.
- Administration, passwords, API tokens and the list of phones answer 403 to a phone.

## Child accounts

They connect like the others. `child` then holds their rules. While something plays, report it with `POST /api/account/screen-time` and `{ "seconds": 30 }`, at most every minute. When the time is over, audio and video files answer 403; `GET /api/account/screen-time` says why and how much is left.
