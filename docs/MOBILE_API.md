# Mobile API

What the YouKeep mobile app relies on. `tests/integration/mobile-devices.test.ts` checks the answers described here.

Changes: an addition adds a name to `features` in `GET /api/server`. Changing or removing something the app uses raises `apiVersion` (`shared/mobileApi.ts`).

## Recognising a server

`GET /api/server`, without an account:

```json
{ "app": "youkeep", "apiVersion": 1, "features": ["deviceLogin", "devicePairing"] }
```

## Signing in

Every sign-in names the phone: `"device": { "name": "Pixel 9", "platform": "android" }` (`android` or `ios`). It answers:

```json
{ "success": true, "token": "yk_…", "user": { "id": "…", "username": "…", "role": "user", "mustChangePassword": false, "totpEnabled": false, "totpSetupRequired": false, "child": null } }
```

The token is given once. Send it as `Authorization: Bearer yk_…` on `/api` and `/downloads*` requests.

- **Password:** `POST /api/auth/login` with `{ username, password, device }`. With two-factor on, it answers `{ "totpRequired": true, "challenge": "…" }` instead: send `{ challenge, code, device }` to `POST /api/auth/login/totp` within five minutes, from the same address.
- **QR code:** it contains `youkeep://pair?server=<address>&code=<code>`. Send `{ code, device }` to `POST /api/auth/device/pair`. A code works once, within five minutes.

| Status | Meaning |
| --- | --- |
| 401 | Wrong user name or password, wrong two-factor code, or used or expired QR code. `data.restartLogin`: start again from the password |
| 403 | `data.reason` is `passwordChange` or `twoFactorSetup`: something to finish on the site first |
| 429 | Too many attempts |

## Staying connected

- The token ends after 90 days unused. Each use extends it.
- A 401 later means it was removed or has ended: go back to the sign-in screen.
- `GET /api/auth/me` returns the account.
- `POST /api/auth/logout` disconnects the phone.
- Administration, passwords, API tokens and the list of phones answer 403 to a phone.

## Child accounts

They connect like the others. `child` then holds their rules. While something plays, report it with `POST /api/account/screen-time` and `{ "seconds": 30 }`, at most every minute. When the time is over, audio and video files answer 403; `GET /api/account/screen-time` says why and how much is left.
