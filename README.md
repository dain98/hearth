![Hearth: chores, bills and supplies for a shared home](docs/banner.png)

A self-hosted app for a shared home. It takes turns on chores, splits bills and shared purchases, estimates when supplies run out, and keeps the notes everyone needs. Reminders come from the house, so nobody has to nag.

## Run it with Docker

```sh
mkdir hearth && cd hearth
curl -O https://raw.githubusercontent.com/dain98/hearth/main/docker-compose.yml
docker compose up -d
```

Open `http://<your server>:4870` straight away: whoever sets up the house first becomes the host. Then invite housemates from the House page. If strangers could get there before you, set `HEARTH_SETUP_CODE` first, and setup will ask for it.

To update:

```sh
docker compose pull && docker compose up -d
```

There's also an [Android app](https://github.com/dain98/hearth-android), with receipt scanning from the Share menu and its own reminders.

On an iPhone, open Hearth in Safari and tap **Share**, then **Add to Home Screen**. It gets its own icon, opens full screen, and still shows the last version of the house when you're offline. Sign in again the first time you open it from there. Other browsers can install it too.

To reach Hearth from outside your network, put it behind a reverse proxy with HTTPS that sends `X-Forwarded-Proto`.

One copy of Hearth is one house. For another, repeat this in a different folder with `HEARTH_PORT` set, and give each house its own hostname: browsers share sign-ins between ports.

## Run it on Railway

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/deploy/hearth?referralCode=OIcwSe&utm_medium=integration&utm_source=template&utm_campaign=generic)

When the deploy finishes, open the service's address and enter the `HEARTH_SETUP_CODE` from its Variables tab. It's also in the deploy log.

Keep it at one replica, with app sleeping off so that reminders are sent. Expect a few seconds of downtime on each update, because a volume can only be used by one copy at a time.

If you build the service yourself instead, attach a volume at `/data`, set the healthcheck path to `/api/session`, press Deploy, and generate a domain under Networking. Hearth won't run on Railway without a volume, because every deploy would erase the house. Railway may still show such a deploy as successful, but the log says what's missing.

## Settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4870` | Port to listen on |
| `HEARTH_DB` | `data/hearth.db` (`/data/hearth.db` in Docker) | Database file. On Railway it's always on the volume |
| `HEARTH_SETUP_CODE` | None, or a random one in the log on Railway | Code needed to set up the house |
| `HEARTH_NTFY_URL` | `https://ntfy.sh` | [ntfy](https://ntfy.sh) server for reminders |
| `HEARTH_NTFY_TOKEN` | | Access token, if that server needs one |

Reminders are off until a housemate turns them on, in one of two ways:

- **On the device itself:** open House and switch on "Remind me on this device". Hearth has to be at an `https://` address, and on an iPhone it has to be opened from the home screen (iOS 16.4 or newer). The server sends them through the browser maker's push service, such as Apple's, encrypted so that only the device can read them.
- **Through ntfy:** enter a topic under House, in "You and how you get paid". Anyone who knows a topic on a public ntfy server can read it, so pick one that can't be guessed.

## How it behaves

- Weeks start on Monday. An unfinished turn stays with its person until the day the next one is due.
- New housemates join every chore that all the others share.
- The whole house uses one currency, set under House. Changing it keeps every number as it is.
- Receipts are read in the browser, using files Hearth serves itself. Photos are kept in the database.
- The host can connect a vision model under House to read receipts instead: OpenAI, Anthropic, Gemini, OpenRouter, Ollama or anything else with an OpenAI-compatible API. Hearth lists the models that can read images where the service says which those are (Anthropic, OpenRouter and Ollama do). Photos are then sent there. If it fails, the built-in reader takes over.
- The model's API key is stored unencrypted in the database, and so in your backups.
- PayPal and Venmo open with the amount filled in. Zelle has no payment links, so Hearth shows the details to copy. Venmo and Zelle only appear when the house uses US dollars.
- Monthly bills are added on their day. Any missed while the server was off are added when it starts again.
- When you say an item has run out, its estimate moves halfway towards how long it really lasted.
- A housemate can be removed once they're settled up.

## Back up

```sh
docker compose stop && docker compose cp hearth:/data ./hearth-backup && docker compose start
```

## If the host forgets their password

```sh
docker compose exec hearth node dist/server.js reset-password "Name"
```

On Railway, run the `node` part inside `railway ssh`.

## Develop

Needs Node 22.18 or later.

```sh
npm install
npm run dev     # app on http://localhost:5173, API on port 4870
npm run check   # types
npm run lint    # likely mistakes and unused code
npm test

npx playwright install                       # once
npm run build && npm run test:browser        # Chrome, Firefox and Safari
docker build -t hearth . && test/container.sh hearth
```

## License

[MIT](LICENSE). The typeface, Zilla Slab, has [its own license](src/web/fonts/LICENSE).
