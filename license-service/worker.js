/* ============================================================================
   Pharmacy Bill — licence & renewal service (Cloudflare Worker)

   What it does
   ------------
   • Takes an online renewal PAYMENT from a shop (via Cashfree) and, ONLY after the
     payment is confirmed, creates (signs) a fresh licence for that shop and hands
     it back to the app, which activates itself. No manual code needed.
   • This worker holds the PRIVATE signing key as a secret (LICENCE_PRV). The app
     only has the public key, so a shop still cannot forge or extend its own
     licence — the server decides the price and the new expiry date.

   The app (js/license.js) calls:
     POST /renew/start   {shop, id, curExp, returnUrl, token}
         -> {redirectUrl, merchantOrderId}   (app sends the shop to Cashfree)
     POST /renew/status  {merchantOrderId, token}
         -> {state, licence?, exp?}           (after paying; licence = signed code)
     GET  /licence?id=<id>&token=...
         -> {licence?, exp?}                  (backstop fetch, e.g. after webhook)

   You (the owner) call once per shop, to set their price/period (optional —
   if you skip it, defaults from [vars] are used):
     POST /admin/shop    header x-admin-token: <ADMIN_TOKEN>
         {id, shop, exp, months, amount, scan, scanCap}

   Cashfree may also call (optional reliability backstop):
     POST /cashfree/callback   (webhook; marks paid + pre-mints the licence)

   Set-up: see license-service/README.md.
   ============================================================================ */

/* The private key is NEVER in this file. It is a Worker secret:
      npx wrangler secret put LICENCE_PRV
   Paste the value of  const PRV="..."  from your private license-generator.html. */

const DAY = 86400000;
const te = new TextEncoder();
const td = new TextDecoder();

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(env, origin);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method === 'GET' && path === '/') return json({ ok: true, service: 'pharmacy-bill-licence' }, 200, cors);

    try {
      // ---- owner: register / update a shop's renewal terms ----
      if (path === '/admin/shop' && request.method === 'POST') return await adminShop(request, env, cors);

      // ---- app: start a renewal payment ----
      if (path === '/renew/start' && request.method === 'POST') return await renewStart(request, env, cors);

      // ---- app: check payment, get the signed licence when paid ----
      if (path === '/renew/status' && request.method === 'POST') return await renewStatus(request, env, cors);

      // ---- app: fetch a licence already issued (e.g. after the webhook) ----
      if (path === '/licence' && request.method === 'GET') return await licenceGet(url, env, cors);

      // ---- Cashfree: server-to-server payment webhook (optional) ----
      if (path === '/cashfree/callback' && request.method === 'POST') return await cashfreeWebhook(request, env, cors);

      return json({ error: 'not found' }, 404, cors);
    } catch (e) {
      return json({ error: e.message || 'server error' }, e.status || 500, cors);
    }
  },
};

/* ------------------------------------------------------------------ helpers */

function need(env) {
  if (!env.LICENCES) throw httpErr('this service has no storage yet (bind the LICENCES KV namespace)', 500);
}
function httpErr(msg, status) { return Object.assign(new Error(msg), { status }); }
function checkAppToken(env, body) {
  if (env.APP_TOKEN && body.token !== env.APP_TOKEN) throw httpErr('unauthorized', 401);
}
function safeOrigin(env, origin) {
  if (!env.ALLOWED_ORIGIN) return true;
  return origin === env.ALLOWED_ORIGIN;
}
function isoDay(d) { return new Date(d).toISOString().slice(0, 10); }
function addMonthsISO(startISO, months) {
  const d = new Date(startISO + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + Number(months || 0));
  return isoDay(d);
}
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function b64ToBytes(b64) { const bin = atob(String(b64)); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }

/* ------------------------------------------------------------- licence mint */
/* Build the payload in the SAME key order as license-generator.html so the code
   verifies against the public key already in every app:
     {shop, exp, iss, id, plan, [scan], [scanCap]}  signed over JSON.stringify. */
let _sk;
async function signKey(env) {
  if (_sk) return _sk;
  if (!env.LICENCE_PRV) throw httpErr('renewal is not configured (no LICENCE_PRV secret)', 500);
  _sk = await crypto.subtle.importKey('pkcs8', b64ToBytes(env.LICENCE_PRV), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return _sk;
}
async function mintLicence(env, shop, exp, { id, plan, scan, scanCap } = {}) {
  const payload = { shop: String(shop).trim().toUpperCase(), exp, iss: isoDay(Date.now()), id: id || Math.random().toString(36).slice(2, 10), plan: plan || 'Renewed' };
  if (scan) { payload.scan = true; if (Number(scanCap) > 0) payload.scanCap = Number(scanCap); }
  const dataB = te.encode(JSON.stringify(payload));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, await signKey(env), dataB);
  return { code: b64u(dataB) + '.' + b64u(sig), exp, shop: payload.shop };
}

/* --------------------------------------------------------------- shop store */
/* The shop NAME is the stable key (the app always knows its own name; the
   licence id is random and changes). KV keys:
     shop:<name>  -> {shop, exp, months, amount, scan, scanCap, plan}
     order:<moid> -> {key, id, shop, amount, months, state, issued, ts}
     lic:<name>   -> {code, exp}                                     */
function normName(s) { return String(s || '').trim().toUpperCase().replace(/\s+/g, ' '); }
async function getShop(env, key) { const v = await env.LICENCES.get('shop:' + key, 'json'); return v || null; }
async function putShop(env, key, rec) { await env.LICENCES.put('shop:' + key, JSON.stringify(rec)); }

function renewAmount(env, shop) {
  if (shop && Number(shop.amount)) return Number(shop.amount);     // per-shop price wins
  const scan = !!(shop && shop.scan);
  return Number(scan ? env.RENEW_AMOUNT_SCAN : env.RENEW_AMOUNT) || Number(env.RENEW_AMOUNT) || 0;
}
function renewMonths(env, shop) { return Number(shop && shop.months) || Number(env.RENEW_MONTHS) || 12; }

/* --------------------------------------------------------------- admin/shop */
async function adminShop(request, env, cors) {
  need(env);
  if (!env.ADMIN_TOKEN || request.headers.get('x-admin-token') !== env.ADMIN_TOKEN) throw httpErr('forbidden', 403);
  const b = await request.json();
  if (!b.shop) throw httpErr('shop is required', 400);
  const key = normName(b.shop);
  const rec = {
    shop: key,
    exp: /^\d{4}-\d{2}-\d{2}$/.test(b.exp || '') ? b.exp : isoDay(Date.now()),
    months: Number(b.months) || Number(env.RENEW_MONTHS) || 12,
    amount: Number(b.amount) || Number(env.RENEW_AMOUNT) || 0,
    scan: !!b.scan,
    scanCap: Number(b.scanCap) || 0,
    plan: b.plan ? String(b.plan) : '',
  };
  await putShop(env, key, rec);
  return json({ ok: true, shop: rec }, 200, cors);
}

/* --------------------------------------------------------------- renew/start */
async function renewStart(request, env, cors) {
  need(env);
  const b = await request.json();
  checkAppToken(env, b);
  const licId = String(b.id || '').trim();            // current licence id, reused for continuity
  const shopName = normName(b.shop);
  if (!shopName) throw httpErr('shop is required', 400);
  const key = shopName;

  // Return URL the app comes back to after paying (must be your app's address).
  let returnUrl = String(b.returnUrl || env.ALLOWED_ORIGIN || '');
  if (env.ALLOWED_ORIGIN && returnUrl.indexOf(env.ALLOWED_ORIGIN) !== 0) returnUrl = env.ALLOWED_ORIGIN;
  if (!returnUrl) throw httpErr('no return address configured', 400);

  // Shop registry: use stored terms, or create a default one from [vars].
  let shop = await getShop(env, key);
  if (!shop) {
    // base the current expiry on what the app claims, but never more than ~13 months out (anti-abuse)
    let curExp = /^\d{4}-\d{2}-\d{2}$/.test(b.curExp || '') ? b.curExp : isoDay(Date.now());
    if (new Date(curExp) > new Date(Date.now() + 400 * DAY)) curExp = isoDay(Date.now());
    shop = { shop: shopName, exp: curExp, months: renewMonths(env, null), amount: renewAmount(env, null), scan: String(env.DEFAULT_SCAN || '0') === '1', scanCap: Number(env.DEFAULT_SCAN_CAP) || 0 };
    await putShop(env, key, shop);
  }

  const amount = renewAmount(env, shop);
  if (amount <= 0) throw httpErr('renewal price is not set (RENEW_AMOUNT)', 500);
  const months = renewMonths(env, shop);

  const merchantOrderId = 'PB' + key.replace(/[^A-Za-z0-9]/g, '').slice(0, 10) + Date.now().toString(36);
  await env.LICENCES.put('order:' + merchantOrderId, JSON.stringify({ key, id: licId, shop: shopName, amount, months, state: 'PENDING', issued: false, ts: Date.now() }), { expirationTtl: 3 * 86400 });

  const redirectUrl = await cashfreeCreateLink(env, {
    linkId: merchantOrderId,
    amount,
    returnUrl: returnUrl + (returnUrl.indexOf('?') < 0 ? '?' : '&') + 'pbpay=' + merchantOrderId,
    note: 'Pharmacy Bill renewal - ' + shopName,
  });

  return json({ redirectUrl, merchantOrderId, amount }, 200, cors);
}

/* -------------------------------------------------------------- renew/status */
async function renewStatus(request, env, cors) {
  need(env);
  const b = await request.json();
  checkAppToken(env, b);
  const moid = String(b.merchantOrderId || '').trim();
  if (!moid) throw httpErr('merchantOrderId is required', 400);
  const order = await env.LICENCES.get('order:' + moid, 'json');
  if (!order) throw httpErr('unknown order', 404);

  // Already issued? hand the licence straight back.
  if (order.issued) {
    const lic = await env.LICENCES.get('lic:' + order.key, 'json');
    return json({ state: 'COMPLETED', licence: lic ? lic.code : '', exp: lic ? lic.exp : '' }, 200, cors);
  }

  const state = await cashfreeLinkStatus(env, moid);
  if (state !== 'COMPLETED') return json({ state }, 200, cors);

  const lic = await issueForOrder(env, moid, order);
  return json({ state: 'COMPLETED', licence: lic.code, exp: lic.exp }, 200, cors);
}

/* Create the licence for a paid order (idempotent). */
async function issueForOrder(env, moid, order) {
  const shop = (await getShop(env, order.key)) || { shop: order.shop, exp: isoDay(Date.now()), months: order.months, scan: false, scanCap: 0 };
  const base = new Date(shop.exp) > new Date() ? shop.exp : isoDay(Date.now());   // extend from later of expiry / today
  const newExp = addMonthsISO(base, order.months || shop.months);
  const lic = await mintLicence(env, shop.shop || order.shop, newExp, { id: order.id, plan: shop.plan, scan: shop.scan, scanCap: shop.scanCap });

  shop.exp = newExp;
  await putShop(env, order.key, shop);
  await env.LICENCES.put('lic:' + order.key, JSON.stringify({ code: lic.code, exp: newExp }));
  order.state = 'COMPLETED'; order.issued = true;
  await env.LICENCES.put('order:' + moid, JSON.stringify(order), { expirationTtl: 7 * 86400 });
  return lic;
}

/* ----------------------------------------------------------------- licence */
async function licenceGet(url, env, cors) {
  need(env);
  if (env.APP_TOKEN && url.searchParams.get('token') !== env.APP_TOKEN) throw httpErr('unauthorized', 401);
  const key = normName(url.searchParams.get('shop') || '');
  if (!key) throw httpErr('shop is required', 400);
  const lic = await env.LICENCES.get('lic:' + key, 'json');
  return json({ licence: lic ? lic.code : '', exp: lic ? lic.exp : '' }, 200, cors);
}

/* ------------------------------------------------------------ Cashfree (PG) */
/* Cashfree Payment Links. No OAuth — the client id/secret are sent as headers.
   Base defaults to production; set CF_ENV="sandbox" while testing.
   Docs: https://www.cashfree.com/docs/api-reference/payments/latest/payment-links */
function cfBase(env) { return (env.CF_ENV === 'sandbox') ? 'https://sandbox.cashfree.com/pg' : 'https://api.cashfree.com/pg'; }
function cfHeaders(env) {
  if (!env.CF_CLIENT_ID || !env.CF_CLIENT_SECRET) throw httpErr('Cashfree credentials are not set', 500);
  return {
    'content-type': 'application/json',
    'x-client-id': env.CF_CLIENT_ID,
    'x-client-secret': env.CF_CLIENT_SECRET,
    'x-api-version': String(env.CF_API_VERSION || '2022-09-01'),
  };
}

async function cashfreeCreateLink(env, { linkId, amount, returnUrl, note }) {
  const payload = {
    link_id: linkId,
    link_amount: Number(amount),
    link_currency: 'INR',
    link_purpose: note || 'Pharmacy Bill renewal',
    customer_details: { customer_phone: String(env.CF_DEFAULT_PHONE || '9999999999') },
    link_notify: { send_sms: false, send_email: false },
    link_auto_reminders: false,
    link_meta: { return_url: returnUrl },
    link_expiry_time: new Date(Date.now() + 30 * 60000).toISOString(),   // 30 minutes
  };
  const r = await fetch(cfBase(env) + '/links', { method: 'POST', headers: cfHeaders(env), body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.link_url) throw httpErr('Cashfree could not start the payment' + (j.message ? ': ' + j.message : ''), 502);
  return j.link_url;
}

async function cashfreeLinkStatus(env, linkId) {
  const r = await fetch(cfBase(env) + '/links/' + encodeURIComponent(linkId), { method: 'GET', headers: cfHeaders(env) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw httpErr('could not check payment' + (j.message ? ': ' + j.message : ''), 502);
  const s = String(j.link_status || '').toUpperCase();     // ACTIVE | PAID | EXPIRED | CANCELLED
  if (s === 'PAID') return 'COMPLETED';
  if (s === 'EXPIRED' || s === 'CANCELLED') return 'FAILED';
  return 'PENDING';
}

/* Optional webhook. Cashfree signs each webhook: x-webhook-signature =
   base64(HMAC-SHA256(secretKey, x-webhook-timestamp + rawBody)). On a paid
   link we pre-mint the licence so the app can just fetch it. */
async function cashfreeWebhook(request, env, cors) {
  need(env);
  const raw = await request.text();
  const ts = request.headers.get('x-webhook-timestamp') || '';
  const sig = request.headers.get('x-webhook-signature') || '';
  if (env.CF_CLIENT_SECRET && sig) {
    const want = await hmacSha256B64(env.CF_CLIENT_SECRET, ts + raw);
    if (want !== sig) return json({ ok: false }, 401, cors);
  }
  let body = {}; try { body = JSON.parse(raw); } catch (e) {}
  const d = body.data || body;
  const linkId = (d.link && d.link.link_id) || (d.order && d.order.order_tags && d.order.order_tags.link_id) || d.link_id || '';
  const status = String((d.link && d.link.link_status) || d.link_status || (d.payment && d.payment.payment_status) || '').toUpperCase();
  if (linkId && (status === 'PAID' || status === 'SUCCESS')) {
    const order = await env.LICENCES.get('order:' + linkId, 'json');
    if (order && !order.issued) await issueForOrder(env, linkId, order);
  }
  return json({ ok: true }, 200, cors);
}
async function hmacSha256B64(secret, msg) {
  const key = await crypto.subtle.importKey('raw', te.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, te.encode(msg));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}

/* --------------------------------------------------------------------- http */
function corsHeaders(env, origin) {
  const allow = env.ALLOWED_ORIGIN || '*';
  return {
    'Access-Control-Allow-Origin': allow === '*' ? '*' : (origin === allow ? origin : allow),
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type, x-admin-token',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}
function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...cors } });
}
