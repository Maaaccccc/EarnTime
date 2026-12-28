# ⏳ EarnTime

Self-hosted screen time for Android where **learning earns phone time**.

- A daily allowance of phone time (e.g. 5 hours)
- Each finished educational game adds more (e.g. +30 minutes)
- When time runs out, apps are paused until they plays a game or you give more time
- A control panel on **your** phone: see time left, add or remove time, lock/unlock, change the rules

Built for families who want something simpler and more encouraging than "the phone just stops". Games are large, calm and read aloud, with no timers and gentle "try again" feedback.

```
your-server (Docker)                         the phone (Android 9+)
├── /panel  control panel (add to home)      EarnTime app, Device Owner
├── /games  educational games webapp   ◄──── ├── counts screen time
└── /api    rules, balance, history    ◄───► ├── pauses apps at 0
            (live WebSocket to phone)        └── opens /games, even when locked out
```

No Google services or cloud accounts: everything runs on your own server.

## 1. Run the server

```bash
git clone https://github.com/<you>/earntime && cd earntime
cp .env.example .env        # set ADMIN_PASSWORD and TZ
docker compose up -d --build
```

Open `http://<server>:8787/panel/`, log in, and use **Add to Home screen** on your phone.

For use outside your home network, give it an HTTPS address. Two options:

**Cloudflare Tunnel (built in, no open ports):**
1. Cloudflare dashboard → *Networks → Tunnels → Create a tunnel* (Cloudflared), name it `earntime`, and copy the token.
2. Add a *Public hostname*: `earntime.yourdomain.com` → service **HTTP**, URL **`earntime:8080`**.
3. In `.env`, set `COMPOSE_PROFILES=tunnel` and `TUNNEL_TOKEN=<token>`, then `docker compose up -d`.

**Your own reverse proxy** (Nginx Proxy Manager, Caddy, Traefik…): proxy `earntime.yourdomain.com` to port 8787 with **WebSockets enabled** (the phone connects to `/ws/device`).

## 2. Build the app

Requires JDK 17+ and the Android SDK (platform 36).

```bash
cd android
./gradlew assembleDebug      # app/build/outputs/apk/debug/app-debug.apk
```

Debug builds are marked *test-only*, so adb can remove the Device Owner during development. For a real phone, build a signed release so future updates install over it:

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

Keep the keystore and its password safe: updates must be signed with the same key.

## 3. Set up the phone

Device Owner gives the app the right to pause apps. Android only allows it on a phone with **no accounts** on it, so this means a factory reset.

1. If the phone uses Family Link or another parental-control app, remove it first.
2. Back up photos and anything important, then factory reset.
3. During setup, **skip** signing in to a Google account.
4. Enable Developer options (tap *Build number* 7 times) and **USB debugging**, and connect to your computer.
5. Run:
   ```bash
   scripts/setup-device.sh android/app/build/outputs/apk/debug/app-debug.apk
   ```
6. In the panel, **Add phone** to get a 6-digit code. On the phone, enter the server address and the code.
7. Now you can sign in to a Google account again and install her apps.
8. Optional: turn off USB debugging.

**Phone brand notes:** some brands (vivo, Xiaomi, Huawei, Oppo, Samsung…) close background apps aggressively. If the time stops updating, allow EarnTime to *run in background / autostart* and set its battery use to *unrestricted*. See [dontkillmyapp.com](https://dontkillmyapp.com).

## Using it

| In the panel | What happens on the phone |
|---|---|
| +15m / +30m / +1h / −15m | Balance updates within a second |
| Lock now | Screen turns off, apps paused, until you unlock |
| Rules | Daily allowance, minutes per game, daily cap on earned time |
| Games | How many rounds each game takes to earn the reward, how many times a day it can be finished (0 = no limit, resets with the phone's date), and whether a wrong answer starts a new sheet |
| Apps → Always allowed | Never paused and not counted (e.g. messaging, an educational app) |
| Apps → Blocked | Hidden from the phone completely, as if uninstalled (unblock any time) |
| Release phone | Unpauses everything and drops Device Owner, so the app can be uninstalled |

Phone, home screen, Settings and EarnTime are never paused or hidden. Long-press the "EarnTime" title on the phone for parent info (connection, permissions).

## Updating the phone app over the internet

After the first USB install, app updates go over the internet:

1. Build a new signed release with a higher `versionCode` (`android/app/build.gradle.kts`).
2. Copy the APK into the `APKUpdate/` folder on the server (the newest `.apk` there is used).
3. In the panel: phone → **More ▼ → Phone app → ⬆️ Update Phone**.

The phone downloads it, checks the SHA-256, that it's EarnTime and that it's newer, then installs it
silently (Device Owner) and restarts. The panel shows *Downloading → Installing → Installed*.
Android also refuses any APK not signed with your key, so keep the keystore safe.

## Adding games

A game is a folder in `games/` with two files. It shows up immediately, without a restart or rebuild.

```
games/
└── my-game/
    ├── game.json    { "title": "Colors", "description": "Find the color", "icon": "🎨", "rounds": 3, "order": 12 }
    └── index.html
```

`EarnTime.play` handles rounds, progress dots, reading aloud, praise and rewards. A game only describes one round:

```html
<link rel="stylesheet" href="/games/_shared/style.css">
<div id="game"></div>
<script src="/games/_shared/art.js"></script>
<script src="/games/_shared/earntime.js"></script>
<script>
  const { shuffle, el, art } = EarnTime;
  EarnTime.play({
    round({ stage, level, ask }) {            // level: 0 easy, 1 medium, 2 hard
      ask('Tap the fish');                    // shown and read aloud
      const cards = shuffle(['fish', 'cup', 'shoe']).map((id) => el(`<button class="pic" data-id="${id}">${art(id)}</button>`));
      stage.append(...cards);
      return EarnTime.choose(cards, (b) => b.dataset.id === 'fish'); // resolves when the round is done
    },
  });
</script>
```

Tools for rounds: `EarnTime.choose` (tap one answer), `EarnTime.link` (draw lines between two columns) and `EarnTime.mover` (drag things to their place). Dragging and tapping both work. Drawings are in `games/_shared/art.js`.

`game.json` options:

| Key | Meaning |
|---|---|
| `title`, `description` | Shown on the games screen |
| `art` or `icon` | Drawing from `art.js`, or an emoji |
| `color` | Card color on the games screen |
| `rounds` | Rounds to play for the reward (default 3). The panel can change it per phone, 1 to 20 |
| `order` | Sort order (lower first) |
| `passScore` | Minimum `score / total` (0–1) to earn time; default `0` = finishing is enough |
| `enabled` | `false` hides the game |

Games opened in a normal browser run in practice mode (no rewards); rewards only count from inside the app.

## Development

```bash
cd server && npm install
ADMIN_PASSWORD=devpassword npm run dev       # http://localhost:8080
```

An Android emulator reaches your computer at `http://10.0.2.2:8080`. Use a plain AOSP system image (`system-images;android-36;default;x86_64`); on Google APIs images `dpm set-device-owner` may wrongly report existing accounts.

## License

MIT
