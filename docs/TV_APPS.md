# YouKeep on a Samsung or LG TV

The TV app is free. It is activated once with the YouKeep app on your phone, and installed in the
TV's **developer mode**: nothing to buy, but a few steps the first time.

Both files can be downloaded from your YouKeep server's **/tv** page (Account → Phones and TVs →
Apps for Samsung and LG TVs), or from this repository's
[tv-apps release](https://github.com/Lightmaster00/youkeep/releases/tag/tv-apps).

You need:

- an up-to-date YouKeep server that the TV can reach;
- the YouKeep app on your phone, connected to that server;
- a computer (or an Android phone) on the same network as the TV, for the installation.

## Samsung (Tizen, TVs from 2019 on)

1. **Developer mode.** On the TV, open **Apps**, then type `1` `2` `3` `4` `5` on the remote.
   Set **Developer mode** to **On**, enter the IP address of the computer that will install the app,
   then restart the TV (turn it off completely, then on again).
2. **Installer.** On the computer, install [Apps2Samsung](https://github.com/Jellyfin2Samsung/Samsung-Jellyfin-Installer)
   (Windows, macOS, Linux, or its Android app).
3. **Install.** In Apps2Samsung, pick your TV, then **a custom .wgt file**: `youkeep-samsung.wgt`.
   The first time, the tool creates a certificate with your Samsung account (a sign-in in the
   computer's browser); it reuses it afterwards.

YouKeep then appears in the TV's apps.

## LG (webOS 4.5 and later, TVs from 2019 on)

1. **Developer account.** Create a free account at [developer.lge.com](https://webostv.developer.lge.com/).
2. **Developer mode.** On the TV, install the **Developer Mode** app from the LG Content Store,
   sign in with that account, turn **Dev Mode Status** on (the TV restarts), then turn **Key Server** on.
3. **Install.** On the computer, with [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop):
   add the TV, then install `youkeep-lg.ipk`.
   (Or on the command line: `ares-setup-device`, then `ares-install -d <tv> youkeep-lg.ipk`.)

**Important:** on LG, developer mode lasts **1000 hours** (about 40 days). Extend it in the
Developer Mode app (**Extend**): if it runs out, the TV removes the apps installed this way,
YouKeep included, and it has to be installed again.

## Activate the TV

1. Open **YouKeep** on the TV and enter your server's address.
2. The TV shows a **QR code** and a code.
3. On the phone, in the YouKeep app: **Settings → Connect a TV**, scan the QR code (or type the
   code), check the TV's name and choose **Connect**.

The TV opens by itself. It stays connected; you find it in your account's list of devices, where
you can disconnect it.

## Licence

The TV apps are not covered by the server's AGPL licence: they are free to download and use, but
their source is not published.
