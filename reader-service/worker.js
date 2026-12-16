/* ============================================================================
   Pharmacy Bill — private bill-reader service (Cloudflare Worker)

   This runs on YOUR Cloudflare account and holds the real AI key as a secret.
   The app sends each bill here; this service reads it and returns the result.
   Shops never see the key, the model, or which AI is used.

   Change the key or model in ONE place (here / the Cloudflare dashboard) and
   every shop's app uses the new one immediately — no app update needed.

   It returns the RAW bill JSON as text. Matching each medicine against a shop's
   own stock still happens inside that shop's app, so no shop data is sent here.

   Configure (see reader-service/README.md for exact steps):
     Secrets (wrangler secret put ...):
       AI_KEY         your Claude (or Gemini) API key              [required]
       APP_TOKEN      a shared password the app sends               [recommended]
     Plain variables (wrangler.toml [vars] or the dashboard):
       PROVIDER       "claude" (default) or "gemini"
       MODEL          e.g. "claude-haiku-5-5" (default) / "claude-sonnet-5-5"
       ALLOWED_ORIGIN your app's web address, e.g.
                      "https://shantanubhoumik66-afk.github.io"     [recommended]
       REQUIRE_LICENCE "1" (default) to only read bills for shops whose signed
                      licence has scanning switched on; "0" to allow any shop.
       DEFAULT_SCAN_CAP a daily per-shop bill limit used when the licence sets
                      none (0 = unlimited). Per-shop caps still need the SCANS
                      KV namespace bound (see wrangler.toml).
       LICENSE_PUBKEY (optional) override the built-in public key — testing only.
     KV (optional, for daily caps):
       SCANS          a KV namespace; without it, caps are skipped.
   ============================================================================ */

// Public half of the licence signing key (SPKI, base64). The private half lives
// only in the owner's licence generator and is never shipped. Shops cannot forge
// a licence without it. MUST match LICENSE_PUBKEY in js/license.js.
const LICENSE_PUBKEY = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE3zh4+AziY7WOZQRA5ZfLUORoyxGpzPatxoKCEO6yvlKuL9zzfK3sdSm8CDaCksuZ8+Zp3hMbnrK3uWaD6hE6sA==';

const PROMPT = `You read Indian pharmacy purchase bills (GST tax invoices from medicine distributors / wholesalers).
The layout differs between distributors. Read EVERY product line of the table, top to bottom, including lines that continue on later pages.
Rules:
- Read numbers EXACTLY as printed, digit by digit. Do not invent, round, or adjust any value. If a value is not printed, use 0 for numbers and "" for text.
- Read each column into the RIGHT field. These are different columns — never swap them:
   • mrp = the MRP column (highest price; what the customer pays).
   • rate = the purchase/PTR/Rate column (what the pharmacy pays per pack, BEFORE discount and GST). It is lower than MRP.
   • amount = the last column (the line's net value as printed). Copy it exactly; do NOT recompute it.
- Do NOT make amount equal qty×rate by changing rate or mrp. If your numbers don't multiply out, re-read the digits — keep what is actually printed, even if it doesn't tally.
- qty is the charged quantity; free (scheme, bonus, F.Qty, "+1" in "10+1") is separate.
- QUANTITY — read it digit by digit and keep the decimal point EXACTLY. "5.0", "5.00" and "5" all mean 5 (NOT 50 or 500). "1.0" is 1. Never add or drop a trailing zero: a decimal point before a 0 does not make the number ten times bigger.
- CROSS-CHECK every line: qty x rate x (1 - disc%/100) x (1 + gst%/100) should be close to the printed amount. If your qty makes this about 10 or 100 times the printed amount, you misread a decimal — re-read the quantity (e.g. it is 5, not 50). Only correct the quantity this way; do not change rate or mrp to force a match.
- GST: give gst_percent as the TOTAL rate on this line (0, 5, 12, 18 or 28). If the bill shows CGST% and SGST% separately, add them (6+6=12).
- Expiry: always give M/YY (e.g. "03/27" -> "3/27", "MAR-2027" -> "3/27").
- Ignore subtotal, tax summary, round-off and total rows: they are not items.
- The distributor is the SELLER at the top, not the buyer pharmacy.
Return JSON only.`;

const FIELD_SPEC = `Return ONLY a JSON object with this shape (no markdown):
{"distributor":"seller/distributor name at the top (not the buyer pharmacy)","distributor_gstin":"","invoice_no":"","invoice_date":"DD-MM-YYYY","bill_total":0,
"items":[{"item":"product name with strength & form","mfg":"maker short name","hsn":"digits","batch":"","exp":"M/YY","qty":0,"free":0,"mrp":0,"rate":0,"disc_percent":0,"gst_percent":0,"amount":0}]}
qty = charged packs (free is separate). rate = per pack before discount and before GST. gst_percent = total GST rate (0/5/12/18/28).`;

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(env, origin);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method === 'GET') return json({ ok: true, service: 'pharmacy-bill-reader' }, 200, cors);
    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405, cors);

    // Only allow the app's own web address (if configured).
    if (env.ALLOWED_ORIGIN && origin && origin !== env.ALLOWED_ORIGIN) return json({ error: 'forbidden origin' }, 403, cors);

    let body;
    try { body = await request.json(); } catch (e) { return json({ error: 'bad request' }, 400, cors); }

    // Shared password check (if configured).
    if (env.APP_TOKEN && body.token !== env.APP_TOKEN) return json({ error: 'unauthorized' }, 401, cors);

    const images = Array.isArray(body.images) ? body.images : [];
    if (!images.length) return json({ error: 'no images' }, 400, cors);
    if (!env.AI_KEY) return json({ error: 'reader is not configured (no AI_KEY)' }, 500, cors);

    // Per-shop scan entitlement: verify the shop's signed licence allows scanning.
    // On by default; set REQUIRE_LICENCE="0" to let any shop read bills.
    let payload = null;
    if (String(env.REQUIRE_LICENCE ?? '1') !== '0') {
      payload = await verifyLicence(body.licence || '', env);
      if (!payload) return json({ error: 'scanning is not enabled for this shop' }, 403, cors);

      // Optional daily cap, per shop. Needs the SCANS KV namespace bound.
      const cap = Number(payload.scanCap) || Number(env.DEFAULT_SCAN_CAP) || 0;
      if (cap > 0 && env.SCANS) {
        const shopId = String(payload.id || payload.shop || 'shop');
        const day = new Date().toISOString().slice(0, 10);          // UTC day
        const key = 'scan:' + shopId + ':' + day;
        const used = Number(await env.SCANS.get(key)) || 0;
        if (used >= cap) return json({ error: 'daily scan limit reached for this shop', cap }, 429, cors);
        // reserve this scan before the AI call; expire the counter after ~2 days
        await env.SCANS.put(key, String(used + 1), { expirationTtl: 172800 });
      }
    }

    try {
      const provider = String(env.PROVIDER || 'claude').toLowerCase();
      const text = provider === 'gemini' ? await readGemini(images, env) : await readClaude(images, env);
      return json({ text }, 200, cors);
    } catch (e) {
      return json({ error: e.message || 'reader error' }, e.status || 502, cors);
    }
  },
};

/* Verify a licence code produced by the owner's generator.
   Code = base64url(JSON payload) + "." + base64url(ECDSA P-256/SHA-256 signature).
   Returns the payload object when the signature is valid, scanning is on, and the
   licence has not expired; otherwise null. Mirrors parseCode() in js/license.js. */
async function verifyLicence(code, env) {
  try {
    if (typeof code !== 'string' || code.indexOf('.') < 0) return null;
    const [p, s] = code.split('.');
    const payloadBytes = b64uToBytes(p);
    const sig = b64uToBytes(s);
    const payload = JSON.parse(new TextDecoder().decode(payloadBytes));

    const key = await crypto.subtle.importKey(
      'spki', b64ToBytes(env.LICENSE_PUBKEY || LICENSE_PUBKEY),
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']
    );
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' }, key, sig,
      new TextEncoder().encode(JSON.stringify(payload))
    );
    if (!ok) return null;

    if (!payload.scan) return null;                                  // scanning not licensed
    if (payload.exp) {
      const today = new Date().toISOString().slice(0, 10);
      if (String(payload.exp) < today) return null;                  // expired
    }
    return payload;
  } catch (e) { return null; }
}

function b64ToBytes(b64) {
  const bin = atob(String(b64));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function b64uToBytes(b64u) {
  let b = String(b64u).replace(/-/g, '+').replace(/_/g, '/');
  while (b.length % 4) b += '=';
  return b64ToBytes(b);
}

async function readClaude(images, env) {
  const model = env.MODEL || 'claude-haiku-5-5';
  const content = images.map(im => ({ type: 'image', source: { type: 'base64', media_type: im.mime || 'image/jpeg', data: im.data } }));
  content.push({ type: 'text', text: PROMPT + '\n\n' + FIELD_SPEC + '\nReturn JSON only.' });
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': env.AI_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 4096, messages: [{ role: 'user', content }] }),
  });
  if (!r.ok) throw apiError(r.status, await safeMsg(r));
  const j = await r.json();
  const t = (j.content || []).map(c => c.text || '').join('');
  if (!t) throw Object.assign(new Error('the reader returned nothing'), { status: 502 });
  return t;
}

async function readGemini(images, env) {
  const model = env.MODEL || 'gemini-3.5-flash';
  const parts = images.map(im => ({ inline_data: { mime_type: im.mime || 'image/jpeg', data: im.data } }));
  parts.push({ text: PROMPT + '\n\n' + FIELD_SPEC + '\nReturn JSON only.' });
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': env.AI_KEY },
    body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: 0, responseMimeType: 'application/json' } }),
  });
  if (!r.ok) throw apiError(r.status, await safeMsg(r));
  const j = await r.json();
  const t = (((j.candidates || [])[0] || {}).content || {}).parts;
  const out = Array.isArray(t) ? t.map(p => p.text || '').join('') : '';
  if (!out) throw Object.assign(new Error('the reader returned nothing'), { status: 502 });
  return out;
}

function apiError(status, msg) {
  // pass rate-limit through as 429 so the app can show "busy, try again"; hide other upstream detail
  if (status === 429) return Object.assign(new Error('rate limited'), { status: 429 });
  return Object.assign(new Error('upstream ' + status + (msg ? ': ' + msg : '')), { status: 502 });
}
async function safeMsg(r) { try { return ((await r.json()).error || {}).message || ''; } catch (e) { return ''; } }

function corsHeaders(env, origin) {
  const allow = env.ALLOWED_ORIGIN || '*';
  return {
    'Access-Control-Allow-Origin': allow === '*' ? '*' : (origin === allow ? origin : allow),
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}
function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...cors } });
}
