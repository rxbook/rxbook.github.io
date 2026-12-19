# Pharmacy Bill — licence & renewal service (Cashfree)

This is a small Cloudflare Worker that lets a shop **renew by paying online**.
After Cashfree confirms the payment, the Worker signs a fresh licence and the
app **activates itself** — you never send a code by hand, and you never have to
know "did this shop pay?".

**Why a Worker is needed:** your app is a plain website, so it cannot prove a
payment happened by itself. This Worker takes the payment through **Cashfree**,
asks Cashfree whether it was paid, and only then creates the licence. It holds
your **private signing key** as a secret, so a shop still cannot make or extend
its own licence — you (the server) decide the price and the new expiry.

> Until expiry nothing changes. **On expiry the app becomes read-only** (view and
> print only) and shows a **Pay to renew** button. The shop pays → the app
> confirms it → the app comes back to life. No code to type.

> **Google Pay works** — the Cashfree page lets the shop pay with any UPI app
> (Google Pay, PhonePe, Paytm), card or net-banking, on a **phone or a laptop**.

---

## What you need first (one time)

1. **A Cashfree account.** Sign up at **cashfree.com** for the **Payment Gateway**.
   - You can usually onboard as an **Individual / unregistered business WITHOUT a
     GST number** — using **PAN + bank account + address proof**. (Approval isn't
     guaranteed and a small one-time fee may apply for no-GST accounts.)
   - Money settles into **your own bank account** (matching your PAN).
2. From the Cashfree dashboard → **Developers → API Keys**, copy your
   **App ID** and **Secret Key** (there are separate **Test** and **Production**
   keys — use the Test ones first).
3. **Node.js** on your computer (same as the reader service).
4. Your private **license-generator.html** open — you'll copy one value from it.

> Fee: Cashfree charges a small fee per payment (~2%). Factor it into your price
> (e.g. ₹2400 → about ₹48 fee).

---

## Set it up

Run these inside this `license-service` folder.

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
block, and put the id there.

**4. Set the secrets** (each command asks you to paste the value)
```bash
npx wrangler secret put LICENCE_PRV
```
→ paste the value of `const PRV="..."` from your **license-generator.html**.

```bash
npx wrangler secret put CF_CLIENT_ID
```
→ your Cashfree **App ID**.

```bash
npx wrangler secret put CF_CLIENT_SECRET
```
→ your Cashfree **Secret Key** (this also verifies Cashfree's webhook).

```bash
npx wrangler secret put ADMIN_TOKEN
```
→ any password you invent; you'll use it to set per-shop prices.

Optional:
```bash
npx wrangler secret put APP_TOKEN      # a shared password; if set, also put the same value in the app
```

**5. Set your price** — open `wrangler.toml` and edit `RENEW_AMOUNT` (normal
shop) and `RENEW_AMOUNT_SCAN` (scanning shop), in rupees. Keep `CF_ENV = "sandbox"`
while testing; change to `"production"` when live. `ALLOWED_ORIGIN` is already
your app's address.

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
Bump the version (`sw.js` + `js/app.js`) and publish. (Send me the URL and I can
do this edit for you.)

**8. (Recommended) Add the webhook in Cashfree** — in the Cashfree dashboard →
**Developers → Webhooks**, add:
```
https://pharmacy-bill-licence.<you>.workers.dev/cashfree/callback
```
This is a backstop so the licence is ready even if the shop closes the page
right after paying. (It's optional — the app also checks the status on its own.)

---

## Set a shop's price (optional)

Any shop renews at the default price automatically. To give **one shop** a
different price/period, register it — from the **license-generator.html**
"Online renewal" panel, or by command line:
```bash
curl -X POST https://pharmacy-bill-licence.<you>.workers.dev/admin/shop \
  -H "x-admin-token: YOUR_ADMIN_TOKEN" \
  -H "content-type: application/json" \
  --data '{"shop":"KATARI MEDIWELL PHARMACY","exp":"2025-04-01","months":12,"amount":2500,"scan":true,"scanCap":30}'
```
The shop is matched by its **name**, so type it exactly as in the licence.

---

## How a renewal works

1. Shop's licence expires → the app is **read-only** and shows **Pay to renew**.
2. Shop taps it → the app asks this Worker to start a payment → the shop is sent
   to **Cashfree** to pay by Google Pay / UPI / card (phone or laptop).
3. Cashfree confirms the payment → the Worker **signs a new licence**.
4. The app checks the payment, gets the licence, and **activates itself**. You
   did nothing and got paid first.

---

## Notes

- **One-time payment each renewal.** The shop must actively pay when it expires;
  they can't edit until they do.
- **Your manual codes still work** as a backup and for first-time activation.
- Test with `CF_ENV = "sandbox"` and Cashfree **Test** keys first. Switch to
  `"production"` + Production keys only when a sandbox renewal works end to end.
- If Cashfree shows different API version/paths in your dashboard, adjust
  `CF_API_VERSION` in `wrangler.toml` (the endpoints are standard Payment Links).
