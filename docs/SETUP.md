# Setting up EarnTime

Three parts: start the server, prepare your kid's phone, connect them. You only do this once.

Stuck? Upload the project to [Claude](https://claude.ai) and paste the message you see. See the [README](../README.md#let-claude-help-you).

## What you need

- A computer that can stay on (Windows, Mac or Linux). This is your **server**.
- [Docker Desktop](https://www.docker.com/products/docker-desktop/), free for personal use. On Linux, Docker Engine works too.
- Your kid's Android phone, Android 9 or newer. **It must be factory reset**, which erases it.
- A USB cable that can transfer data.

## 1. Start the server

1. Download the project (green **Code** button → **Download ZIP**) and unzip it somewhere permanent.
2. In the project folder, make a copy of `.env.example` and name the copy `.env`.
3. Open `.env` in a text editor and change two lines:
   - `ADMIN_PASSWORD=` your own password for the panel, at least 8 characters
   - `TZ=` your [time zone name](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones), for example `Asia/Manila`
4. Open a terminal **in the project folder** and run:

   ```bash
   docker compose up -d --build
   ```

5. On the same computer, open <http://localhost:8787/panel/> and log in. You should see an empty panel.

**Your server address:** other devices on your Wi-Fi use the computer's own address, such as
`http://192.168.1.20:8787`. Find it in the computer's network settings (IPv4 address). Ask your router to
always give the computer the same address, or it may change. Then open the panel on **your** phone and use **Add to Home screen**.

A home address only works on your Wi-Fi. When your kid's phone is out of the house it keeps counting time,
but games and changes from the panel wait until it's back. To use it anywhere, see [Use it away from home](#use-it-away-from-home).

## 2. Prepare your kid's phone

EarnTime needs a special Android permission called **Device Owner** to pause apps. Android only gives it
to a phone with **no accounts on it**, so the phone needs a factory reset.

1. Remove Family Link or any other parental-control app.
2. **Back up photos, messages and anything important.** Then factory reset the phone.
3. While setting the phone up again, **skip signing in to Google**. You can do that later.
4. Turn on developer options: Settings → About phone → tap **Build number** 7 times.
5. In developer options, turn on **USB debugging**.

## 3. Install the app

1. Download the `.apk` file from [Releases](https://github.com/Maaaccccc/EarnTime/releases/latest).
2. Download Google's [platform-tools](https://developer.android.com/tools/releases/platform-tools) and unzip it. It contains `adb`, which talks to the phone.
3. Put the `.apk` in the `platform-tools` folder and open a terminal there.
4. Connect the phone by USB and tap **Allow** on the phone.
5. Run these one at a time. Use your APK's file name. On Windows PowerShell and on a Mac, write `./adb` instead of `adb`.

   ```bash
   adb devices
   ```
   Shows one phone with the word `device`.

   ```bash
   adb install earntime-0.4.7.apk
   ```
   Shows `Success`.

   ```bash
   adb shell dpm set-device-owner com.earntime.app/.AdminReceiver
   ```
   Shows `Success`. If it says there are already some accounts, wait a minute and try again. If it keeps
   saying so, an account is still on the phone.

   ```bash
   adb shell appops set com.earntime.app GET_USAGE_STATS allow
   ```
   Shows nothing. That's fine.

   ```bash
   adb shell dumpsys deviceidle whitelist +com.earntime.app
   ```

On Mac and Linux, `scripts/setup-device.sh path/to/earntime.apk` does all of this if `adb` is installed.

## 4. Connect the phone

1. In the panel, tap **Add phone** and give it a name. You get a 6-digit code.
2. Open EarnTime on the phone. You should see ✅ Device Owner and ✅ Usage access.
3. Type your server address (with `http://`) and the code, then tap **Pair this phone**.
4. The phone shows **Time left today**, and the panel shows it as **Online**.
5. Now sign in to Google and install your kid's apps.
6. Turn off USB debugging.

**Time stops updating?** Some brands (vivo, Xiaomi, Huawei, Oppo, Samsung and others) close apps in the
background. Allow EarnTime to run in the background, turn on autostart, and set its battery use to
*unrestricted*. [dontkillmyapp.com](https://dontkillmyapp.com) has steps for each brand.

## Use it away from home

Your server then needs a public `https://` address. **Use a strong panel password**, because anyone can reach the login page.

**Cloudflare Tunnel** (built in, needs your own domain name on Cloudflare):
1. In the Cloudflare dashboard, open *Networks → Tunnels*, create a *Cloudflared* tunnel and copy its token.
2. Add a public hostname, such as `earntime.yourdomain.com`, with service **HTTP** and URL `earntime:8080`.
3. In `.env`, set `COMPOSE_PROFILES=tunnel` and `TUNNEL_TOKEN=` your token.
4. Run `docker compose up -d`.

**Your own reverse proxy** (Nginx Proxy Manager, Caddy, Traefik): send the address to port 8787 and turn on WebSockets.

## Updating

**Server, panel and games:** download the new ZIP and copy it over your project folder. **Keep your `.env`
file and `data` folder.** Then run `docker compose up -d --build`.

**Phone app:** download the new `.apk` from Releases, put it in the `APKUpdate` folder on the server, then in the
panel tap **More ▼ → Phone app → Update Phone**. No cable needed. The phone only accepts a newer version signed with the same key.

## Removing EarnTime

In the panel, tap **More ▼ → Release phone**. This unpauses everything and gives up the special permission.
Then uninstall the app like any other. **Do this before you delete the server.**

## For developers

**Run without Docker** (Node.js 22.13+):

```bash
cd server && npm install
ADMIN_PASSWORD=devpassword npm run dev       # http://localhost:8080
```

**Build the app** (JDK 17+ and Android SDK platform 36):

```bash
cd android
./gradlew assembleDebug      # app/build/outputs/apk/debug/app-debug.apk
```

For a real phone, build a signed release so later updates install over it. Raise `versionCode` in
`android/app/build.gradle.kts` each time.

```bash
keytool -genkeypair -keystore ~/earntime.jks -alias earntime -keyalg RSA -keysize 4096 -validity 36500
cat > ~/earntime-signing.properties <<EOF
storeFile=/home/you/earntime.jks
storePassword=...
keyAlias=earntime
keyPassword=...
EOF
EARNTIME_SIGNING=~/earntime-signing.properties ./gradlew assembleRelease   # app/build/outputs/apk/release/app-release.apk
```

Back up the key and its password outside the project. Your own build has a different key from the APK in
Releases, so a phone can't switch between them with an update: release and uninstall first, then set it up again.

**Emulator:** it reaches your computer at `http://10.0.2.2:8080`. Use a plain AOSP image
(`system-images;android-36;default;x86_64`). On Google APIs images, setting Device Owner may wrongly report accounts.
