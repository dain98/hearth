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

Under **House → Notifications**, choose what you want to hear about on all your devices. By default you get one daily reminder for your unfinished chores due today or yesterday and supplies running low. The host sets the hour in house time. If nothing is due, there's no reminder.

Activity alerts are off by default. Choose new expenses, posted bills, payments or spending changes involving you, handovers and swaps involving your turns, chore completions, supply updates or house notes. Your own actions stay quiet. The server checks every minute and groups changes together. A failed destination retries separately for up to a day. The Android app checks in the background, so alerts can arrive later. Enabling more than one delivery method can give you multiple copies.

## How it behaves

- Weeks start on Monday. An unfinished turn stays with its person until the day the next one is due.
- New housemates join every chore that all the others share.
- The whole house uses one currency, set under House. Changing it keeps every number as it is.
- The built-in receipt reader runs in the browser, using files Hearth serves itself. Saving an attached photo shares it with the house.
- The host can connect a vision model under House: OpenAI, Anthropic, Gemini, OpenRouter, Ollama or another OpenAI-compatible service. When scanning, you can use the built-in reader instead of sending the photo to that service. If the service fails, the built-in reader takes over.
- The model's API key is stored unencrypted in the database, and so in your backups.
- In Money, choose **Settle up**. All shares start checked. If you paid only rent, choose **Clear all**, check Rent and mark that amount paid. Hearth remembers the selected shares. It doesn't send money or change the bill.
- Use **Enter amount instead** for a different amount. Payments without selected items and other credits reduce the oldest entries first. When settling across housemates means the payment can't be matched to expenses between those two people, Hearth asks for an amount instead.
- PayPal and Venmo open with the amount filled in. Zelle has no payment links, so Hearth shows the details to copy. Venmo and Zelle only appear when the house uses US dollars.
- Payment details are shared with the people currently asked to pay you. They aren't kept in the offline copy. Sign out before handing over a shared device: the offline copy can include spending and notes.
- Money keeps a history of expenses and payments, including who changed them. You can undo an edit or deletion when it's still the latest change and safe to reverse. Deleting an expense or removing a receipt doesn't erase its history or the old photo. Everyone in the house can see them. History starts when you update; earlier changes can't be reconstructed.
- If someone else changes a record while you're editing it, reopen it before saving. After a connection failure, retry from the same form rather than starting another purchase.
- Monthly bills are added on their day. Any missed while the server was off are added when it starts again.
- When you say an item has run out, its estimate moves halfway towards how long it really lasted.
- A housemate can be removed once they're settled up.

## Back up, restore and export

**Back up** while Hearth is running. The result is one SQLite file, including recent changes and receipt photos. It also contains passwords in hashed form, sign-ins and any saved API key. Keep it private and store a copy away from the server. Use a new filename each time.

```sh
docker compose exec -u node hearth node dist/server.js backup /tmp/house.db
docker compose cp hearth:/tmp/house.db ./house.db && docker compose exec -u node hearth rm /tmp/house.db
```

**Export** for your own records or a spreadsheet. This JSON file isn't a backup. It includes housemates, expenses and payments, shares, balances, monthly bills and their splits, spending history, supplies and chores. Amounts use the currency's smallest unit; bill percentages are in hundredths of a percent. It leaves out sign-ins, payment handles, notification settings, API keys, photos and the house noticeboard. Names and anything written on expenses and bills are still private.

```sh
docker compose exec -u node hearth node dist/server.js export /tmp/house.json
docker compose cp hearth:/tmp/house.json ./house.json && docker compose exec -u node hearth rm /tmp/house.json
```

**Restore** only from a trusted backup, with Hearth stopped. This takes the house and its passwords back to the day of the backup. Everyone needs to sign in again and turn reminders back on, including ntfy topics. Old invitation and password reset links won't work.

Hearth checks the file and upgrades older backups on a separate copy first. If there's an existing database, it keeps a copy beside it and prints the path. To roll back, stop Hearth and restore that file instead.

```sh
docker compose stop hearth &&
docker compose run --rm --no-deps -T hearth sh -c 'umask 077; cat >/tmp/restore.db && node dist/server.js restore /tmp/restore.db' < ./house.db &&
docker compose up -d hearth
```

To restore a rollback copy that's already in the Docker volume, use `docker compose run --rm --no-deps hearth node dist/server.js restore /data/<rollback-folder>/house.db` in place of the middle command, using the printed path. Keep the whole rollback folder together: any SQLite journal files are part of that copy. If the old database was corrupt, these files are for recovery, not a known-good backup.

**Without Docker**, run these from a built checkout with the same `HEARTH_DB` as your server:

```sh
node dist/server.js backup house.db
node dist/server.js export house.json
# Stop Hearth before restoring. Restart it only after the restore succeeds.
node dist/server.js restore house.db
```

## If the host forgets their password

```sh
docker compose exec hearth node dist/server.js reset-password "Name"
```

On Railway, run the `node` part inside `railway ssh`.

## Develop

When upgrading, refresh open tabs. Clients using the API need to send `If-Match: "<revision>"` when changing or deleting an expense, bill, supply or chore (including turns and restocks). Use one `Idempotency-Key` per expense, bill, payment or restock creation and reuse it on retries. Receipt reading requires the chosen `provider` URL. `/api/house` includes the newest 50 spending entries; continue with `/api/expenses?beforeDate=YYYY-MM-DD&beforeId=N&version=N` using the last entry and house version.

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
