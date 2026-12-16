# Pharmacy Bill — private bill-reader service

This is a tiny web service (a **Cloudflare Worker**) that reads bills for the app.
It runs on **your** Cloudflare account and holds the AI key as a **secret**, so:

- shops never see or enter any key, model, or provider — the AI settings disappear from their app;
- you change the key or model in **one place** here, and **every** shop updates instantly (no app update);
- shops' own data (stock, distributors) never comes here — only the bill image goes out, and matching happens inside each shop's app.

You pay for all scans. On **Claude Haiku** a bill costs roughly **₹0.1–0.4** each, so it folds easily into the fee you charge shops.

---

## What you need (one time)

1. **A Claude API key** — go to [console.anthropic.com](https://console.anthropic.com) → sign in → **Billing** → add a card and a little credit (this is the API Console, **separate** from a Claude Pro subscription — Pro does not include API access) → **API keys → Create key** → copy it (starts with `sk-ant-`).
2. **A free Cloudflare account** — [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up).
3. **Node.js** on your computer (to run the deploy command) — [nodejs.org](https://nodejs.org).

---

## Deploy (about 10 minutes)

Open a terminal **in this `reader-service` folder** and run:

```bash
npx wrangler login
```

That opens your browser to approve Cloudflare access. Then set the two secrets:

```bash
npx wrangler secret put AI_KEY
```
Paste your Claude key when asked.

```bash
npx wrangler secret put APP_TOKEN
```
Type any password you like (e.g. `pb-9f3k-2xqz`). **Remember it** — I need it to put in the app.

Now publish:

```bash
npx wrangler deploy
```

When it finishes it prints your Worker's address, like:

```
https://pharmacy-bill-reader.YOURNAME.workers.dev
```

**Copy that address.**

---

## Lock it to your app (recommended)

So only your app can use the Worker, set your app's web address as `ALLOWED_ORIGIN`:

1. Cloudflare dashboard → **Workers & Pages** → **pharmacy-bill-reader** → **Settings → Variables**.
2. Add a variable `ALLOWED_ORIGIN` = your app's address (no trailing slash), e.g.
   `https://shantanubhoumik66-afk.github.io`
3. Save. (Or edit `ALLOWED_ORIGIN` in `wrangler.toml` and run `npx wrangler deploy` again.)

---

## Finish

Send me these two things and I'll put them in the app and publish:

1. the **Worker address** (`https://pharmacy-bill-reader.YOURNAME.workers.dev`)
2. the **APP_TOKEN** you chose

I set them in `js/ai.js` (`AI_PROXY_URL` and `AI_PROXY_TOKEN`). The moment that's live:
every shop's app sends bills to your Worker, and the whole AI section vanishes from their Settings.

---

## Changing the AI later

- **Different model** (e.g. the more accurate `claude-sonnet-5-5` for hard bills): Cloudflare → your Worker → **Settings → Variables** → set `MODEL` → Save. Every shop uses it at once.
- **New key** (rotate / replace): `npx wrangler secret put AI_KEY` again, or set it in the dashboard.
- **Switch to Gemini**: set `PROVIDER` = `gemini` and `MODEL` = `gemini-3.5-flash`, and make `AI_KEY` a Gemini key.

## A note on security

The app sends `APP_TOKEN` with each request. Because the app runs in the browser, a very
technical person could read that token from the app and call the Worker directly. The real
guard is **`ALLOWED_ORIGIN`** (only your app's web page is accepted) plus Cloudflare's built-in
rate limits. If you ever want it fully locked (only paid, licensed shops can use it), tell me —
I can make the Worker require each shop's signed licence instead of a shared token.
