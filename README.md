# Hearth

A self-hosted app for a shared home. It takes turns on chores, splits bills and shared purchases, and estimates when supplies run out. Reminders come from the house, so nobody has to nag.

## Run it

```sh
docker compose up -d --build
```

Open `http://<your server>:4870` straight away: whoever sets up the house first becomes the host. Then invite housemates from the House page.

To reach Hearth from outside your network, put it behind a reverse proxy with HTTPS that sends `X-Forwarded-Proto`.

## Settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4870` | Port to listen on |
| `HEARTH_DB` | `data/hearth.db` (`/data/hearth.db` in Docker) | Database file |
| `HEARTH_NTFY_URL` | `https://ntfy.sh` | [ntfy](https://ntfy.sh) server for reminders |
| `HEARTH_NTFY_TOKEN` | | Access token, if that server needs one |

Reminders are off until a housemate enters an ntfy topic on the House page. Anyone who knows a topic on a public ntfy server can read it, so pick one that can't be guessed.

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

## Develop

Needs Node 22.18 or later.

```sh
npm install
npm run dev     # app on http://localhost:5173, API on port 4870
npm run check   # types
npm test
```
