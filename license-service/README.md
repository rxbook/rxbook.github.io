# Pharmacy Bill — licence & renewal service

This is a small Cloudflare Worker that lets a shop **renew by paying online**
instead of you sending them a code. After the payment is confirmed, the worker
signs a fresh licence and the app activates itself automatically.

**Why a worker is needed:** your app is a plain website, so it cannot prove a
payment happened by itself (anyone could fake it). This worker takes the payment
through **PhonePe**, checks it with PhonePe, and only then creates the licence.
It holds your **private signing key** as a secret, so the shop still cannot make
or extend its own licence — you (the server) decide the price and the new expiry.

> Until expiry nothing changes. **On expiry the app becomes read-only** (view and
> print only — no new bills, sales or stock edits) and shows a **Pay to renew**
> button. The shop pays, the app comes back to life. No code to type.

> **Google Pay works automatically.** The PhonePe payment page lets the shop pay
> with **any UPI app — Google Pay, PhonePe, Paytm — or a card**. You don't set up
> Google Pay separately; it's one of the choices on that page, and it still
> auto-activates the app.

---

## What you need first (one time)

1. **A PhonePe for Business / Payment Gateway account** with KYC done. From the
   PhonePe business dashboard get: **Client ID**, **Client Secret**, and the
   **Client Version**. (PhonePe onboarding is a business step — only you can do
   it. A sole proprietor with a GST number can usually apply.)
2. **Node.js** on your computer (you already use this for the reader service).
3. Your private **license-generator.html** open — you'll copy one value from it.

> Fees: PhonePe charges a small fee per payment (typically around 1–2%). That is
> between you and PhonePe; the app/worker don't add anything.

---

## Set it up

All commands run inside this `license-service` folder.

**1. Install the tool (first time only)**
```bash
npm install -g wrangler
```

**2. Log in to Cloudflare**
```bash
npx wrangler login
```

**3. Create the storage, then paste its id into `wrangler.toml`**
```bash
npx wrangler kv namespace create LICENCES
```
Copy the `id` it prints, open `wrangler.toml`, un-comment the `[[kv_namespaces]]`
block and put the id there.

**4. Set the secrets** (each command asks you to paste the value)
```bash
npx wrangler secret put LICENCE_PRV
```
→ paste the value of `const PRV="..."` from your **license-generator.html**
  (the long text between the quotes). This is your private signing key — it never
  leaves your computer except into this encrypted secret.

```bash
npx wrangler secret put PHONEPE_CLIENT_ID
npx wrangler secret put PHONEPE_CLIENT_SECRET
npx wrangler secret put ADMIN_TOKEN
```
→ `ADMIN_TOKEN` is any password you invent; you'll use it to register shops.

Optional:
```bash
npx wrangler secret put APP_TOKEN      # a shared password; if set, also put the same value in the app (see below)
```

**5. Set your price** — open `wrangler.toml` and edit `RENEW_AMOUNT` (rupees) and
`RENEW_MONTHS`. Keep `PHONEPE_ENV = "sandbox"` while testing; change it to
`"production"` when you go live. Also set `ALLOWED_ORIGIN` to your app's address.

**6. Deploy**
```bash
npx wrangler deploy
```
It prints a URL like `https://pharmacy-bill-licence.<you>.workers.dev`. **Copy it.**

**7. Turn it on in the app** — open `js/license.js`, set:
```js
const RENEW_API = 'https://pharmacy-bill-licence.<you>.workers.dev';
const RENEW_TOKEN = '';   // put your APP_TOKEN here if you set one in step 4
```
Bump the version (`sw.js` + `js/app.js`) and publish the app as usual.

### Optional: a direct "Pay to my Google Pay" button (no gateway)

If you'd rather let a shop pay you **directly** by UPI (cheaper — no PhonePe fee),
set these in `js/license.js` as well:
```js
const UPI_VPA   = 'yourname@okhdfcbank';   // your Google Pay / UPI id
const UPI_NAME  = 'PHARMACY BILL';
const UPI_AMOUNT = '2000';                  // optional fixed amount (blank = shop types it)
```
This adds a **Pay to Google Pay / UPI directly** button that opens the shop's UPI
app on a phone. **Important:** a direct UPI payment can't be confirmed by the app,
so after paying the shop still needs a renewal code from you. Use it only as a
cheaper fallback — the PhonePe button above is the one that activates by itself.

---

## Register a shop's price (optional)

If you want a **different price or period for one shop**, register it. Otherwise
the defaults from `wrangler.toml` are used automatically.

From the **license-generator.html** page use the "Online renewal" panel, or by
command line:
```bash
curl -X POST https://pharmacy-bill-licence.<you>.workers.dev/admin/shop \
  -H "x-admin-token: YOUR_ADMIN_TOKEN" \
  -H "content-type: application/json" \
  --data '{"id":"katari01","shop":"KATARI MEDIWELL PHARMACY","exp":"2025-04-01","months":12,"amount":2500,"scan":true,"scanCap":30}'
```
- `id` — any short unique id for the shop (keep it the same forever).
- `exp` — their current expiry date (new time is added on top of this).
- `amount` — rupees. `months` — period. `scan`/`scanCap` — give scanning on renewal.

---

## How a renewal works (so you can explain it)

1. Shop's licence expires → the app is **read-only** and shows **Pay to renew**.
2. Shop taps it → the app asks this worker to start a payment → the shop is sent
   to **PhonePe** to pay by UPI / card.
3. PhonePe confirms the payment → the worker **signs a new licence** for that shop.
4. The app comes back, checks the payment, gets the licence, and **activates**.
   The shop is working again — you did nothing and got paid first.

If the shop closes the page before it refreshes, the app finishes the renewal the
next time it opens (it remembers the pending payment, and the optional PhonePe
webhook also pre-creates the licence).

---

## Notes & limits

- **One-time payment each renewal.** The shop must actively pay when it expires.
  They cannot edit until they pay — that solves the "I'll pay later" problem —
  but they can still sit in read-only. (A true auto-debit subscription would also
  remove the chasing; that's a bigger build and needs PhonePe AutoPay.)
- **Your manual codes still work.** The old "paste a renewal code" box is still
  there as a backup (and for first-time activation), so nothing breaks if the
  worker is down or a shop can't pay online.
- **Check the PhonePe API once.** PhonePe updated their API recently; the endpoint
  paths used here (`/checkout/v2/pay`, `/checkout/v2/order/{id}/status`,
  `/v1/oauth/token`) are the current Standard Checkout v2 ones. If PhonePe shows
  you different paths in your dashboard, they can be adjusted in `worker.js`.
- Test with `PHONEPE_ENV = "sandbox"` and PhonePe's test credentials before going
  live. Switch to `"production"` only when a sandbox renewal works end to end.
