# Telegram-Stremio Cloudflare streaming Worker

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/DinukaSandeepa/telegram-stremio-cf-worker)

Your own version of the optional **Cloudflare streaming** Worker for
[Telegram-Stremio](https://github.com/weebzone/Telegram-Stremio). Video bytes are pulled from
Telegram by Cloudflare and sent straight to Stremio / Nuvio, while your app only serves catalogs,
tokens and limits. Your bot tokens stay in your own Cloudflare account.

It speaks the exact protocol the app already uses (`Backend/helper/cf_stream.py`,
`Backend/fastapi/routes/cf_routes.py`), so the app needs no changes: you just enter this Worker's
URL and secret in **Settings → Cloudflare Streaming**.

## What it does

| App feature | Worker side |
|---|---|
| Signed links `/dl/{token}/{id}/{name}?e=…&s=…` (48 h) | Checks the HMAC signature and expiry, then streams with full HTTP Range support (seeking works) |
| `GET /api/cf/config` | Loads API ID / hash, bot tokens and the userbot session from the app (signed), keeps them 10 minutes |
| `POST /api/sync` (sent by the app when you save settings) | Reloads the config right away |
| `POST /api/cf/usage` | Reports bytes per token (daily / monthly limits), stream starts and live streams every 15 s, so the dashboard shows Cloudflare streams |
| Library files, split uploads (`parts`) and stored zips | Supported, with the same chat-id rules as the app |
| Global Search files | Streamed through the userbot session the app sends (Pyrogram session converted automatically) |
| Users' own bots / per-user Worker | Deploy one more copy for that user (see below) |

### How it works

- The Worker (`src/index.ts`) checks the link and picks a bot at random. If that bot can't read the
  file, it tries up to two more.
- Each bot runs in its own **Durable Object** (`src/bot.ts`) that keeps one logged-in Telegram
  (MTProto) connection, using [mtcute](https://mtcute.dev) over a raw TCP socket to Telegram's DCs
  (`src/transport.ts`). The bot's login is saved in the Durable Object, so it logs in once, not per stream.
- Telegram's encryption (AES-IGE, AES-CTR, SHA-256) runs in mtcute's WebAssembly module, which is the
  heaviest part of the work (`src/crypto.ts`).
- A second Durable Object (`src/config.ts`) holds the config from your app.
- When nothing has played for 10 minutes, a bot logs off so its Durable Object can sleep.

## Cost and the CPU limit (read this first)

Every byte from Telegram has to be decrypted. `npm run bench` measures it: about **15–20 ms of CPU per
MB** streamed (measured on a 2.1 GHz server; Cloudflare's machines are usually a bit faster).

- **Workers Free plan:** 10 ms of CPU per request, which is about half a megabyte. **Streams will
  not play on the Free plan.**
- **Workers Paid plan ($5 a month):** a request may use up to 5 minutes of CPU when you raise the
  limit, which `wrangler.jsonc` does (`"limits": { "cpu_ms": 300000 }`). That is roughly 15 GB per
  request, more than any movie. Players also split playback into many range requests.
- The decrypting happens inside Durable Objects, which are billed by active time (at 128 MB), not
  CPU. The $5 plan includes 400,000 GB-s, about 860 hours of active streaming a month; after that it
  is $12.50 per million GB-s (about $0.0016 per streaming hour). Bandwidth is free.

Pricing sources: [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/),
[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/),
[Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/).

## Deploy

You need a Cloudflare account on the **Workers Paid plan** (see above). Pick one of the two ways.

### One-click deploy (easiest)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/DinukaSandeepa/telegram-stremio-cf-worker)

1. Click the button and sign in to Cloudflare. Cloudflare copies this repo into your own GitHub or
   GitLab account and sets up automatic builds, so later pushes to your copy redeploy the Worker.
2. On the setup page fill in:
   - **ORIGIN_URL:** your app's public URL, the same as **Settings → Base URL** in the app (no trailing slash).
   - **SHARED_SECRET:** a long random value, for example from `openssl rand -hex 32` (or any password
     generator). Keep it for the next step.

   The two Durable Objects (`BOT`, `CONFIG`) are created for you.
3. Click **Create and deploy**. When it finishes, the dashboard shows the Worker URL, like
   `https://telegram-stremio-cf-worker.<you>.workers.dev`. Opening it shows
   "Telegram-Stremio Cloudflare streaming Worker is running".
4. Connect the app as in step 4 of the manual deploy below.

To change `ORIGIN_URL` or `SHARED_SECRET` later, use **Workers & Pages → your Worker → Settings →
Variables and Secrets**. To change `LOG_LEVEL`, edit `wrangler.jsonc` in your copy of the repo and push.

If the build fails with **"CPU limits are not supported for the Free plan"**, your account is on the
Workers Free plan. Upgrade to Workers Paid at **Workers & Pages → Plans** and retry the build
(**your Worker → Deployments → Retry build**, or push any commit to your copy). Deleting the
`limits` block would let the deploy pass on Free, but streams would not play: on Free both the
Worker and its Durable Objects get only 10 ms of CPU per request.

### Manual deploy with Wrangler

You need Node.js 20+.

```bash
git clone https://github.com/DinukaSandeepa/telegram-stremio-cf-worker
cd telegram-stremio-cf-worker
npm install
npx wrangler login
```

1. Store your app's public URL, the same as **Settings → Base URL** in the app (for example
   `https://stremio.example.com`, no trailing slash):

   ```bash
   npx wrangler secret put ORIGIN_URL
   ```

2. Make a shared secret and store it in Cloudflare (it never goes in the repo):

   ```bash
   openssl rand -hex 32
   npx wrangler secret put SHARED_SECRET
   ```

   Paste the random value when asked. Keep it for step 4.
3. Deploy:

   ```bash
   npx wrangler deploy
   ```

   Wrangler prints the Worker URL, like `https://telegram-stremio-cf-worker.<you>.workers.dev`.
   Opening it shows "Telegram-Stremio Cloudflare streaming Worker is running".
4. In the app, open **Settings → Cloudflare Streaming**:
   - **Worker URL:** the URL from step 3
   - **Shared Secret:** the value from step 2
   - **Stremio Links:** **Both** while you test (Stremio lists an extra "(Cloudflare)" stream), then
     **Cloudflare only**

   Save. The app calls the Worker's `/api/sync`, and the Worker loads your bot tokens.
5. Play something through the "(Cloudflare)" stream and watch the logs:

   ```bash
   npx wrangler tail
   ```

   The first play takes a few extra seconds while each bot logs in to Telegram. Your bots must be in
   your channels, as they already are for the app.

### A Worker for one user (users' own bots)

Click the **Deploy to Cloudflare** button again and give the Worker another name (for example
`tsw-alice`) and its own secret, still pointing at **your** app. Or with Wrangler:

```bash
npx wrangler deploy --name tsw-alice
npx wrangler secret put ORIGIN_URL --name tsw-alice
npx wrangler secret put SHARED_SECRET --name tsw-alice
```

Then in the app's **Access** page, tap that user's **☁ Cloudflare** button and enter that Worker's URL
and secret. The app sends that Worker only that user's own bots.

## Settings

| Name | Where | What |
|---|---|---|
| `ORIGIN_URL` | `wrangler secret put` (or the setup page) | Your app's public URL |
| `SHARED_SECRET` | `wrangler secret put` (or the setup page) | Same value as **Shared Secret** in the app |
| `LOG_LEVEL` | `wrangler.jsonc` vars | Telegram client logs: 0 off, 1 errors, 2 warnings (default), 3 info, 4 debug |

## Troubleshooting

- **403 "Link expired or invalid":** the secret in the app and in the Worker differ, or the link is older than 48 hours.
- **502 "Could not load config from the app":** the Worker can't reach `ORIGIN_URL`, or the app rejected the signature (check the secret). The app must be reachable from the internet.
- **503 "Telegram login failed":** check `npx wrangler tail`. A `FLOOD_WAIT` means Telegram wants the bot to wait before logging in again.
- **404 after trying several bots:** none of the tried bots can read the message. Make sure every bot is an admin in the channel.
- **500 "Worker is not configured":** `ORIGIN_URL` or `SHARED_SECRET` is missing; set them under **Settings → Variables and Secrets** or with `wrangler secret put`.
- **Stream stops after a while on the Free plan:** that is the 10 ms CPU limit; see "Cost and the CPU limit".

## Develop and test

```bash
npm run check   # TypeScript
npm test        # signing, id decoding, ranges, zips and byte slicing, checked against the app's Python code
npm run bench   # CPU per MB for Telegram decryption
```

To run locally against an imitation of the app (no Telegram needed for the signing and config parts):

```bash
python3 scripts/fake_app.py &                     # fake app on http://127.0.0.1:8799
printf 'SHARED_SECRET=test-secret-123\nORIGIN_URL=http://127.0.0.1:8799\n' > .dev.vars
npx wrangler dev
python3 scripts/fake_app.py link '{"chat_id": 1234567890, "msg_id": 42}' http://127.0.0.1:8787
```

`.dev.vars` is ignored by git, so local secrets never get committed.

## Credits

Built for [weebzone/Telegram-Stremio](https://github.com/weebzone/Telegram-Stremio). Telegram client:
[mtcute](https://github.com/mtcute/mtcute) (MIT).
