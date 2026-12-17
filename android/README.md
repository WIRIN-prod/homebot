# Homebot for Android

A window onto your own Homebot. It tries every address in `HOMEBOT_SITES`, trusts your server's certificate authority, and keeps only your server's pages inside the app.

```sh
android/build.sh /path/to/.env      # needs Docker and the running ignis-caddy container; writes dist/homebot.apk beside the .env
```

- **Away from home:** the app joins your tailnet by itself, so the Tailscale app needn't be on. The first time it opens, it asks you to **Sign in to Tailscale** with the account your server uses; come back to the app and sign in to Homebot with your passphrase as usual. It shows up in your Tailscale admin as `homebot-app`; turn off its key expiry there or you'll sign in again every few months. Only Homebot's tailnet addresses in `HOMEBOT_SITES` (`*.ts.net` or `100.x`) go through it. The Go code is in `tailnet/`, and `build.sh` builds it for 64-bit ARM phones only.
- **Install:** open Homebot in the phone's browser, sign in, and choose **Get the Android app** in the sidebar (or copy the APK over). Needs Android 10 or newer.
- **Notifications** when an agent needs you or finishes: tap **Also notify me outside this tab**. They keep coming after you swipe Homebot away: a "Homebot is connected" notification shows that it is still running, and **Disconnect** on it stops everything until you open Homebot again. Needs you, Finished, Usage, Board and Apps each have their own sound and switch in Android's settings for Homebot, under Notifications.
- **While Homebot is closed** the app asks your server for news by itself: every 30 to 60 seconds with the screen on, every 3 to 6 minutes with it off, and about every 9 minutes once the phone has been lying still for long. It uses the addresses where you are signed in to Homebot, so sign in once at home and once away. The sign-in lasts 14 days; when it ends, one notification asks you to sign in again. If your notifications are off in Homebot, or you locked it, swiping it away stops it.
  - Agents running in terminals notify only while the page is open. After the phone restarts, open Homebot once.
  - If notifications stop after a while, the phone's battery manager closed the app: set Homebot's battery use to **Unrestricted** in Android's settings.
- **Attach** uses the phone's file and photo picker. **Downloads** are saved to Downloads.
- **Share to Homebot:** in another app, share text or pictures and choose Homebot: they open in a new chat, ready to send.
- **Volume keys** scroll the terminal, chat or file on screen; turn that off in the sidebar. **Back** closes a dialog or menu first.
- **Updates:** raise `versionCode` and `versionName` in `app/build.gradle` and build again; the app then offers the update in its sidebar. Android asks you to allow Homebot to install apps the first time.

The APK contains your addresses and public certificate, so don't publish it. Rebuild if either changes. It is signed with the key in `~/.config/homebot/android/`: **back that folder up**, because without it the app must be uninstalled before a new build installs.
