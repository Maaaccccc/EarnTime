# ⏳ EarnTime

**Your kid earns phone time by playing short learning games.**

Most screen-time apps just stop the phone. EarnTime gives your kid a friendly way to get more time: finish
a game about colors, shapes, letters or matching, and earn 30 more minutes. You choose all the numbers.

![EarnTime on your kid's phone: time left, the simple home screen, and the time's up screen](docs/images/phone.png)

## How it works

1. **Your kid gets free time every day.** For example, 2 hours.
2. **When it runs out, apps pause.** Calls, Settings and the games still work.
3. **Your kid plays a game and earns more time.** The apps come back by themselves.
4. **You stay in charge from your own phone.** Give time, take time, lock the phone or change the rules.

## The games

Eleven games with big pictures and questions read aloud. There are no timers and no losing. After a wrong
answer, your kid simply tries again. They were made with kids who need a little more time and support in mind.

![The games menu and all eleven games](docs/images/games.png)

## Your control panel

The panel is a web page you open on your phone or computer.

![The parent's control panel](docs/images/panel.png)

| You can | What happens |
|---|---|
| **Give or remove time** | The phone updates right away |
| **Opening time** | The phone stays locked every day until the time you pick, for example 3:00 PM. A black screen says when it opens |
| **Bluetooth** | Keep it off so wireless earphones and speakers can't be used |
| **Maximum volume** | Set how loud videos, music and games can get |
| **Lock now** | The screen turns off and apps pause until you unlock |
| **Set the rules** | Free time per day, minutes per game, and the most that can be earned |
| **Set each game** | How many rounds it takes, and how many times a day it can be played |
| **New sheet after a wrong answer** | For when your kid is just guessing |
| **Simple home screen** | Only the apps you pick, in big buttons |
| **Allow or block apps** | Always allow a messaging app, or hide an app completely |
| **See the activity** | Which games your kid finished, and the last 14 days |

## Is it right for you?

**You need:**
- An Android phone for your kid (Android 9 or newer). It doesn't work on iPhone.
- A computer at home that can stay on. It runs the EarnTime server.
- Some time and patience for the first setup.

**Good to know first:**
- ⚠️ **Your kid's phone must be factory reset once.** This erases it, so back up photos first. Android requires this for apps that can pause other apps.
- Everything runs on your own computer. There's no EarnTime account, no ads and no tracking.
- It works on your home Wi-Fi. Using it outside the house takes an extra step.

## Get started

1. **Download the project:** the green **Code** button at the top → **Download ZIP**.
2. **Download the phone app:** the `.apk` file in [Releases](https://github.com/Maaaccccc/EarnTime/releases/latest).
3. **Follow the [setup guide](docs/SETUP.md)**, or let Claude walk you through it.

## Let Claude help you

You don't need to know how to code. [Claude](https://claude.ai) is an AI assistant with a free plan, and this
project includes a guide written for it ([CLAUDE.md](CLAUDE.md)).

1. Download the project ZIP (step 1 above).
2. Open a new chat on [claude.ai](https://claude.ai) and attach the ZIP.
3. Copy one of these messages, change it to fit, and send it.

**Help me set it up**
```
Unzip this project and read CLAUDE.md first. Help me set up EarnTime one step at a time.
I'm not a programmer. My computer is: Windows / Mac / Linux.
```

**Make a new game**
```
Unzip this project and read CLAUDE.md first. Make a new game for my kid:
[describe it, for example: count the apples and tap the right number]
Give me the finished game folder and tell me where to put it.
```

**Change something**
```
Unzip this project and read CLAUDE.md first. I want to change this:
[describe it]
Tell me if I can already do it in the panel. If not, give me the complete changed files.
```

**If the ZIP won't upload,** unzip it on your computer and attach `CLAUDE.md` with these files instead:
- For setup: `docs/SETUP.md`
- For a new game: `games/_shared/earntime.js`, `games/_shared/style.css` and `games/odd/index.html`

**Stay safe:** never share your `.env` file, `data` folder or passwords, with Claude or anyone else. The ZIP
from GitHub doesn't contain them.

## Adding a game

A game is a folder with two small files. Put it inside the `games` folder on your server and it shows up
by itself, without a restart. Try it first in your browser at `http://your-server:8787/games/`. The details are in [CLAUDE.md](CLAUDE.md#making-a-new-game).

## What's in the project

| Folder | What it is |
|---|---|
| `android/` | The app on your kid's phone |
| `server/` | The server and your control panel |
| `games/` | The learning games |
| `docs/` | Setup guide and pictures |
| `APKUpdate/` | Put a new phone app here to update the phone without a cable |

## License

[MIT](LICENSE): free to use, change and share.
