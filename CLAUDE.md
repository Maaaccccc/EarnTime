# EarnTime: guide for Claude

EarnTime is a screen-time app for families. A kid's Android phone has a daily time allowance. When the
time runs out, apps pause, and the kid earns more time by finishing short, gentle learning games.
Parents control everything from a web page called the panel.

You are probably helping a **parent who doesn't code**. They downloaded this project as a ZIP and
uploaded it to a Claude chat. They usually want one of three things: help setting it up, a change, or a new game.

## How to help

1. If you got a ZIP, unzip it. **Read this file first, then only the files your task needs** (see the
   map below). Don't read the whole project: it wastes the parent's message limit.
2. Use plain words. Explain a technical word the first time you use it. Give one step at a time during
   setup and say what they should see when it worked.
3. Ask only what you really need. For a new game, the idea is enough: pick sensible defaults and say what you picked.
4. Check first if the panel can already do it (see "No code needed"). If so, tell them where to click.
5. When you change files, give back **complete files**, never fragments. Prefer a ZIP that keeps the same
   folders. If you can't make files, show each full file with its path.
6. Finish with: what changed, where to put the files, how to check it, and what you did **not** test.

You can't reach the parent's server or phone from a chat, so never say something works there.

**Never ask for** passwords, the `.env` file, tokens, the `data/` folder or signing keys. Nobody needs
to share the kid's name or photo either.

## Words to know

| Word | Meaning |
|---|---|
| Server | The computer at home (or online) that runs EarnTime. It must stay on |
| Docker | Free program that runs the server without installing anything else |
| Panel | The parent's control page: `http://<server address>:8787/panel/` |
| Phone app | The EarnTime app (APK file) on the kid's phone |
| Device Owner | Special Android permission that lets EarnTime pause apps |
| Pairing code | 6-digit code from the panel that connects a phone, valid for 15 minutes |

## Where things are

| To do this | Open |
|---|---|
| Help with setup, updates, HTTPS, building the app | `docs/SETUP.md` |
| Add or change a game | `games/<game>/index.html` and `game.json` |
| Tools that games use (drag, match, tap, speech, rewards) | `games/_shared/earntime.js` |
| Look of the games | `games/_shared/style.css` |
| Add a drawing | `games/_shared/art.js` |
| Games menu | `games/index.html` |
| Panel buttons and settings | `server/public/panel/app.js`, `style.css` |
| Default settings and database tables | `server/src/db.js` |
| Time, rewards, limits, checking settings | `server/src/store.js` |
| Web addresses (API) and live phone connection | `server/src/index.js` |
| Phone app: counting time, pausing apps | `android/.../EnforcerService.kt`, `Policy.kt`, `Usage.kt` |
| Phone app: screens | `android/.../MainActivity.kt`, `HomeActivity.kt`, `GamesActivity.kt`, `WaitActivity.kt` (black lock screen) |

(`android/...` is `android/app/src/main/java/com/earntime/app/`.)

How it fits together: the phone app keeps a live connection to the server. The server stores the rules
and the time, and serves the panel and the games. The phone shows the games as web pages from the server.
Plain JavaScript everywhere on the web side: no framework and no build step.

## No code needed

All of this is in the panel. Tap **More ▼** on the phone's card, change it, then **Save**.

- Free time per day, minutes earned per game, most minutes earned per day
- For each game: rounds (1 to 20) and times a day (0 = no limit)
- New sheet after a wrong answer
- Simple home screen, and which apps are on it
- Apps that are always allowed (never paused, time not counted) or always blocked (hidden)
- Opening time: keep the phone fully locked from midnight until a set time every day (black screen, no apps or games),
  with an "Open now" button to skip it for the day. Needs phone app 0.4.6
- Bluetooth: allow it, or keep it off (wireless earphones stop working, ones with a cable don't). Needs phone app 0.4.7
- Maximum volume for videos, music and games, 10% to 100%. Needs phone app 0.4.7
- Give or remove time, lock or unlock now

## Making a new game

A game is **one folder with two files**. It appears in the games menu by itself. Don't change any other file.

```
games/my-game/
├── game.json
└── index.html
```

The folder name may use lowercase letters, numbers and `-`. Names that start with `_` are ignored.

### game.json

```json
{
  "title": "Find the Fruit",
  "description": "Tap the fruit",
  "art": "apple",
  "color": "#d3ebc2",
  "rounds": 3,
  "order": 20
}
```

| Key | Meaning |
|---|---|
| `title`, `description` | Text on the games menu. Keep both very short |
| `art` | Drawing from the list below. Or use `"icon": "🍎"` for an emoji |
| `color` | Light background color of the card |
| `rounds` | Rounds to finish for the reward. Parents can change it in the panel |
| `order` | Place in the menu, low numbers first. The built-in games use 1 to 11 |
| `passScore` | Optional, 0 to 1. Leave it out: finishing is enough |
| `enabled` | Optional. `false` hides the game |

### index.html (complete example, copy this)

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Find the Fruit</title>
  <link rel="stylesheet" href="/games/_shared/style.css">
  <style>
    body { background: #d3ebc2; }
    .cards { flex: 1; min-height: 0; display: grid; grid-template-columns: 1fr 1fr; grid-auto-rows: minmax(0, 1fr); gap: 12px; }
  </style>
</head>
<body>
<div id="game"></div>
<script src="/games/_shared/art.js"></script>
<script src="/games/_shared/earntime.js"></script>
<script>
  const FRUIT = ['apple', 'banana', 'mango', 'orange', 'kiwi'];
  const OTHER = ['shoe', 'key', 'cup', 'van', 'sock', 'door'];
  const COUNT = [2, 4, 6]; // cards on easy, medium, hard
  const { shuffle, pick, el, art } = EarnTime;

  EarnTime.play({
    round({ stage, level, ask }) {
      const fruit = pick(FRUIT);
      ask(`Tap the ${ART[fruit].label}`);
      const ids = shuffle([fruit, ...shuffle(OTHER).slice(0, COUNT[level] - 1)]);
      const cards = ids.map((id) => el(`<button type="button" class="pic" data-id="${id}">${art(id)}</button>`));
      const grid = el('<div class="cards"></div>');
      grid.append(...cards);
      stage.append(grid);
      return EarnTime.choose(cards, (card) => card.dataset.id === fruit);
    },
  });
</script>
</body>
</html>
```

`EarnTime.play` already does the rounds, progress dots, reading aloud, praise, daily limits and the
reward. The game only describes **one round**. `round` gets:

| Name | Meaning |
|---|---|
| `stage` | Empty box to put the round's things in |
| `level` | `0` easy, `1` medium, `2` hard. It goes up during the game |
| `i` | Counts sheets from 0. Use it to avoid repeating the same picture |
| `ask(text, spoken)` | Shows the question and reads it aloud. `spoken` is optional, if it should say something else |

`round` must **return a promise that finishes when the round is done**, and make a new random sheet each
time it is called. The helpers below return that promise for you.

### Helpers (all in `EarnTime`)

| Helper | Use |
|---|---|
| `choose(buttons, isRight)` | Tap the one right answer. Returns the promise |
| `link(stage, left, right)` | Draw lines between two columns. Both are lists of `{ id, html, label }`; the same `id` belongs together. Returns the promise |
| `mover({ total, fits, place })` | Drag things to a place, or tap the thing and then the place. Call `.target(node)` for each place and `.item(node)` for each thing, then return `.done`. Example: `games/sort-colors/index.html` |
| `miss(node)` | Call this for a wrong answer in a game with its own logic. `choose`, `link` and `mover` already do it |
| `say(text)` | Read text aloud |
| `sounds.right()`, `sounds.again()`, `sounds.win()` | Small sounds |
| `art(name)` | A drawing from the list below. Its name to show or say is `ART[name].label` |
| `shape(kind, color)` | A colored shape |
| `svg(inner, label, size)` | Your own SVG drawing, in a 120 × 120 box |
| `el(html)`, `pick(list)`, `shuffle(list)`, `wait(ms)` | Make an element, random item, mixed copy, pause |

Colors: `blue yellow red green purple`. Shapes: `circle square triangle star heart diamond`.

Drawings: `mango guitar umbrella shades milk eggs bread banana cup shoe spoon orange orange2 melon melon2
kiwi kiwi2 fish fly sock shirt tpaste tbrush key lock apple door icecream juice nest pencil queen rainbow
van box yoyo zigzag`. (`fly` is a butterfly, `shades` is sunglasses, `tpaste` and `tbrush` are toothpaste and
toothbrush, and a `2` means cut in half.)

If a drawing is missing, make it with `svg(...)` inside the game, or use an emoji. Don't load pictures,
fonts or scripts from other websites: they may fail or be blocked, and links to other sites don't open in the app.

Ready-made styles: `.pic` (picture card), `.plain` (thing without a border), `.big-btn` (big button).

### Which built-in game to copy

| Idea | Look at |
|---|---|
| Tap the right one | `odd`, `pattern` |
| Match two columns | `match`, `shadow` |
| Drag into place | `sort-colors`, `shapes`, `sizes`, `jigsaw` |
| Own logic | `memory`, `letters` (tracing), `color` |

### Rules for every game

These games are for kids who may be young, or may need more time and support.

- One clear question of a few easy words, always read aloud with `ask`.
- Everything fits on one phone screen without scrolling. Test 360 × 600 and 390 × 844.
- Big things to tap, at least 60 pixels, with space between them. At most about 8 on screen.
- No timers, no losing, no lives, no scary sounds. After a wrong answer, just try again.
- Dragging must also work by tapping. The helpers do this.
- Don't rely on color alone unless the game is about colors.
- Only one answer may be right. Check that random wrong answers can't also be correct.
- No ads, links, tracking, typing or personal information.

### Check it before you hand it over

1. `game.json` is valid JSON, and both files are in one folder inside `games/`.
2. Every drawing name you used is in the list above.
3. Each level works, the right answer is always on screen, and `round` always finishes.
4. If you can run code, start the server (see "Trying changes") and open `/games/<folder>/`. If you can't, say you didn't test it.

### How the parent adds it

1. Put the new folder inside the `games` folder on the server computer.
2. Open `http://<server address>:8787/games/` in a browser and play it. This is practice mode: no time is earned.
3. It's on the kid's phone the next time Games is opened. No restart needed.

## Changing other things

- **Games and shared game files:** work right away after copying, no restart.
- **Server or panel (`server/`):** copy the files, then run `docker compose up -d --build` in the project folder.
- **Phone app (`android/`):** the app must be built and signed again, which needs developer tools. An app signed
  with a different key can't install over the one from Releases. Say this first, and look for a way to do it
  in the panel, server or games instead.

When someone replaces their project with a newer ZIP, they must **keep their `.env` file and `data` folder**.
They hold the settings, the time and the paired phones.

### Adding a setting to the panel

1. Default value in `DEFAULT_SETTINGS` (`server/src/db.js`). Old phones get the default automatically.
2. Check and save it in `updateSettings` (`server/src/store.js`).
3. Add the field to the form in `renderDetails`, and to `body` in the form's `onsubmit` (`server/public/panel/app.js`).
4. Use it. If a game needs it, return it from `/api/games/start` (`server/src/index.js`).

### Good to know

- "Today" is the date on the **phone** (`dateOf` in `store.js`), not on the server. Use it for anything daily.
- The server decides all rewards. A game never adds time itself.
- New database columns need an upgrade step for existing databases. See `done_date` in `openDb`.
- Phone, home screen, Settings and EarnTime are never paused, so nobody gets locked out of calling.
  The exception is the opening time (`openAt`, `WaitActivity.kt`, `applyWaitScreen` in `Policy.kt`): it locks everything,
  but calls can still be answered and the black screen has an emergency call button. Keep both working.
- Use `esc()` in the panel for any text that comes from outside.
- Keep code simple, and use "your kid" in text for parents.

### Trying changes

Needs Node.js 22.13 or newer:

```bash
cd server
npm install
ADMIN_PASSWORD=devpassword npm start
```

Then open `http://localhost:8080/games/` or `http://localhost:8080/panel/`.
