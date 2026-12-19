/* ============================================================================
   Pharmacy Bill — licence & renewal service (Cloudflare Worker)

   What it does
   ------------
   • Takes an online renewal PAYMENT from a shop (via PhonePe) and, ONLY after the
     payment is confirmed, creates (signs) a fresh licence for that shop and hands
     it back to the app, which activates itself. No manual code needed.
   • This worker holds the PRIVATE signing key as a secret (LICENCE_PRV). The app
     only has the public key, so a shop still cannot forge or extend its own
     licence — the server decides the price and the new expiry date.

   The app (js/license.js) calls:
     POST /renew/start   {shop, id, curExp, returnUrl, token}
         -> {redirectUrl, merchantOrderId}   (app sends the shop to PhonePe)
     POST /renew/status  {merchantOrderId, token}
         -> {state, licence?, exp?}           (after paying; licence = signed code)
     GET  /licence?id=<id>&token=...
         -> {licence?, exp?}                  (backstop fetch, e.g. after webhook)

   You (the owner) call once per shop, to set their price/period (optional —
   if you skip it, defaults from [vars] are used):
     POST /admin/shop    header x-admin-token: <ADMIN_TOKEN>
         {id, shop, exp, months, amount, scan, scanCap}

   PhonePe may also call (optional reliability backstop):
     POST /phonepe/callback   (webhook; marks paid + pre-mints the licence)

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

      // ---- PhonePe: server-to-server payment webhook (optional) ----
      if (path === '/phonepe/callback' && request.method === 'POST') return await phonepeCallback(request, env, cors);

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

  const redirectUrl = await phonepeCreatePayment(env, {
    merchantOrderId,
    amountPaise: Math.round(amount * 100),
    redirectUrl: returnUrl + (returnUrl.indexOf('?') < 0 ? '?' : '&') + 'pbpay=' + merchantOrderId,
    note: 'Pharmacy Bill renewal — ' + shopName,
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

  const state = await phonepeOrderState(env, moid);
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

/* ------------------------------------------------------------ PhonePe (v2) */
/* Standard Checkout v2. Bases default to production; override in [vars] for the
   sandbox. Credentials (client id/secret) are Worker secrets. */
function ppBase(env) { return (env.PHONEPE_ENV === 'sandbox') ? 'https://api-preprod.phonepe.com/apis/pg-sandbox' : 'https://api.phonepe.com/apis/pg'; }
function ppAuthBase(env) { return (env.PHONEPE_ENV === 'sandbox') ? 'https://api-preprod.phonepe.com/apis/pg-sandbox' : 'https://api.phonepe.com/apis/identity-manager'; }

async function phonepeToken(env) {
  // cache the OAuth token in KV until shortly before it expires
  const cached = await env.LICENCES.get('oauth', 'json');
  if (cached && cached.token && cached.exp > Date.now() + 60000) return cached.token;
  if (!env.PHONEPE_CLIENT_ID || !env.PHONEPE_CLIENT_SECRET) throw httpErr('PhonePe credentials are not set', 500);
  const body = new URLSearchParams({
    client_id: env.PHONEPE_CLIENT_ID,
    client_secret: env.PHONEPE_CLIENT_SECRET,
    client_version: String(env.PHONEPE_CLIENT_VERSION || '1'),
    grant_type: 'client_credentials',
  });
  const r = await fetch(ppAuthBase(env) + '/v1/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw httpErr('PhonePe auth failed' + (j.message ? ': ' + j.message : ''), 502);
  const expMs = (Number(j.expires_at) ? Number(j.expires_at) * 1000 : Date.now() + (Number(j.expires_in) || 3000) * 1000);
  await env.LICENCES.put('oauth', JSON.stringify({ token: j.access_token, exp: expMs }), { expirationTtl: 3300 });
  return j.access_token;
}

async function phonepeCreatePayment(env, { merchantOrderId, amountPaise, redirectUrl, note }) {
  const token = await phonepeToken(env);
  const payload = {
    merchantOrderId,
    amount: amountPaise,
    expireAfter: 1200,
    metaInfo: { udf1: merchantOrderId },
    paymentFlow: { type: 'PG_CHECKOUT', message: note || 'Renewal', merchantUrls: { redirectUrl } },
  };
  const r = await fetch(ppBase(env) + '/checkout/v2/pay', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'Authorization': 'O-Bearer ' + token },
    body: JSON.stringify(payload),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.redirectUrl) throw httpErr('PhonePe could not start the payment' + (j.message ? ': ' + j.message : ''), 502);
  return j.redirectUrl;
}

async function phonepeOrderState(env, merchantOrderId) {
  const token = await phonepeToken(env);
  const r = await fetch(ppBase(env) + '/checkout/v2/order/' + encodeURIComponent(merchantOrderId) + '/status', {
    method: 'GET', headers: { 'Authorization': 'O-Bearer ' + token },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw httpErr('could not check payment' + (j.message ? ': ' + j.message : ''), 502);
  return String(j.state || 'PENDING').toUpperCase();   // PENDING | COMPLETED | FAILED
}

/* Optional webhook: PhonePe sends an Authorization header = sha256(user:pass)
   that you set in the PhonePe dashboard and here (PHONEPE_WH_USER/PHONEPE_WH_PASS).
   On a completed payment we pre-mint the licence so the app can just fetch it. */
async function phonepeCallback(request, env, cors) {
  need(env);
  if (env.PHONEPE_WH_USER && env.PHONEPE_WH_PASS) {
    const want = await sha256Hex(env.PHONEPE_WH_USER + ':' + env.PHONEPE_WH_PASS);
    const got = (request.headers.get('Authorization') || '').trim();
    if (got.toLowerCase() !== want.toLowerCase()) return json({ ok: false }, 401, cors);
  }
  const body = await request.json().catch(() => ({}));
  const d = body.payload || body;
  const moid = d.merchantOrderId || (d.metaInfo && d.metaInfo.udf1) || '';
  const state = String(d.state || '').toUpperCase();
  if (moid && (state === 'COMPLETED' || state === 'SUCCESS')) {
    const order = await env.LICENCES.get('order:' + moid, 'json');
    if (order && !order.issued) await issueForOrder(env, moid, order);
  }
  return json({ ok: true }, 200, cors);
}
async function sha256Hex(s) {
  const h = await crypto.subtle.digest('SHA-256', te.encode(s));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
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
