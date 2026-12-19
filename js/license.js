/* License + app lock.
   - The app is activated with a signed code that only the owner (you) can make with the private key.
     The app holds only the PUBLIC key, so a shop cannot forge or extend its own licence.
   - A code carries the shop name and an expiry date. After expiry the app runs READ-ONLY
     (view and print still work; saving new data is blocked) until a renewal code is entered.
   - A daily password locks the screen so no one but the shop can open the app on that device.
   NOTE: this controls access and the renewal period; it does not hide the source code of a web app. */
'use strict';

/* Public verify key (the matching private key is only in your licence generator, never shipped). */
const LICENSE_PUBKEY = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE3zh4+AziY7WOZQRA5ZfLUORoyxGpzPatxoKCEO6yvlKuL9zzfK3sdSm8CDaCksuZ8+Zp3hMbnrK3uWaD6hE6sA==';
const GRACE_DAYS = 0;        // extra days after expiry before read-only (0 = lock down on the day)

/* Online renewal (pay to renew). Leave RENEW_API empty to keep renewals code-only.
   After you deploy license-service, put its URL here (see license-service/README.md). */
const RENEW_API = '';        // e.g. 'https://pharmacy-bill-licence.<you>.workers.dev'
const RENEW_TOKEN = '';      // optional; must equal the worker's APP_TOKEN if you set one
function renewApiOn() { return /^https:\/\//.test(RENEW_API); }

/* Optional: direct "Pay to my Google Pay / UPI" button (no gateway, no fee).
   A direct UPI payment CANNOT be auto-confirmed, so after paying the shop still
   needs a renewal code from you — use this only as a cheaper fallback.
   Leave UPI_VPA empty to hide this button. */
// ↓↓↓ When your separate account is ready, put its UPI id here and publish.
// Until you replace REPLACE-ME@upi the button stays OFF, so shops see nothing.
const UPI_VPA = 'deypralay369-2@okicici';   // your separate-account Google Pay / UPI id
const UPI_NAME = 'RxBook';   // name shown in the shop's UPI app when they pay you
const UPI_PRICE = 2400;             // renewal price (₹) for a normal shop (scanning OFF)
const UPI_PRICE_SCAN = 3600;        // renewal price (₹) for a shop with bill scanning ON
function upiOn() { return /@/.test(UPI_VPA) && !/REPLACE-?ME/i.test(UPI_VPA); }
/* charge more if this shop's licence has scanning on */
function upiAmount() { return (LIC.info && LIC.info.scan) ? UPI_PRICE_SCAN : UPI_PRICE; }
/* note shown in your UPI app when a shop pays — tells you the shop and the purpose */
function upiNote() { return 'RxBook renewal ' + (LIC.info ? LIC.info.shop : ''); }
function upiUpgradeNote() { return 'RxBook UPGRADE to scanning ' + (LIC.info ? LIC.info.shop : ''); }
/* the upi:// payment link (opens a UPI app on a phone; also encoded into the QR).
   amount/note are optional overrides so the same code can build an upgrade payment. */
function upiLink(amount, note) {
  const enc = encodeURIComponent;
  const am = (amount != null) ? amount : upiAmount();
  let link = 'upi://pay?pa=' + enc(UPI_VPA) + '&pn=' + enc(UPI_NAME || 'RxBook') + '&cu=INR&tn=' + enc(note || upiNote());
  if (am > 0) link += '&am=' + Number(am).toFixed(2);   // UPI wants a 2-decimal amount, e.g. 10.00
  return link;
}
function payDirectUpi(amount, note) { if (upiOn()) location.href = upiLink(amount, note); }   // phone: opens the UPI app
/* a scannable QR image (GIF data URL) of the payment link, for laptops */
function upiQrDataUrl(amount, note) {
  try { const q = (typeof qrcode !== 'undefined') ? qrcode : (window.qrcode); const qr = q(0, 'M'); qr.addData(upiLink(amount, note)); qr.make(); return qr.createDataURL(6, 2); }
  catch (e) { return ''; }
}

const b64uToBytes = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
const bytesToB64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const td = new TextDecoder(), te = new TextEncoder();
let _vk;
async function verifyKey() { return _vk || (_vk = await crypto.subtle.importKey('spki', b64uToBytes(LICENSE_PUBKEY.replace(/\+/g, '-').replace(/\//g, '_')), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])); }

/* code = base64url(payloadJSON) . base64url(signature) */
async function parseCode(code) {
  const parts = String(code || '').trim().replace(/\s+/g, '').split('.');
  if (parts.length !== 2) throw new Error('This licence code is not complete. Copy the whole code.');
  let payload;
  try { payload = JSON.parse(td.decode(b64uToBytes(parts[0]))); } catch (e) { throw new Error('This licence code is not valid.'); }
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await verifyKey(), b64uToBytes(parts[1]), te.encode(JSON.stringify(payload)));
  if (!ok) throw new Error('This licence code is not genuine (signature does not match). Ask for a correct code.');
  if (!payload.exp || !/^\d{4}-\d{2}-\d{2}$/.test(payload.exp)) throw new Error('This licence code has no valid expiry date.');
  return payload;   // {shop, exp, iss, id, plan?}
}

const LIC = {
  info: null,        // {shop, exp, iss, id, activatedAt}
  readOnly: false,
  today() { return DB.todayISO(); },
  daysLeft() { if (!this.info) return 0; return Math.ceil((new Date(this.info.exp + 'T23:59:59') - new Date(this.today() + 'T00:00:00')) / 86400000); },
  expired() { return this.daysLeft() < -GRACE_DAYS; },
  /* clock-tamper guard: remember the latest date seen; if the device clock jumps back, don't trust it */
  tampered() { const seen = DB.getSetting('lic_seen', ''); return seen && this.today() < seen; },
};

/* Does this shop's licence include bill scanning? (The Worker also verifies this server-side.) */
function canScan() { return !!(LIC.info && LIC.info.scan) && !LIC.readOnly && !LIC.tampered(); }
/* Is bill scanning part of this shop's PLAN? (used to show/hide the scanning features in the UI;
   true even if the licence is currently expired/read-only — a scan shop still "owns" the feature) */
function scanPlan() { return !!(LIC.info && LIC.info.scan); }
/* The signed licence code, sent to the reader service so it can verify the scan entitlement. */
function scanToken() { return (LIC.info && LIC.info.code) || ''; }

async function activate(code, { renew } = {}) {
  const p = await parseCode(code);
  if (renew && LIC.info && DB.normKey(p.shop) !== DB.normKey(LIC.info.shop))
    throw new Error('This code is for “' + p.shop + '”, not for this shop (' + LIC.info.shop + ').');
  if (LIC.expired() === false && LIC.info && !renew && DB.normKey(p.shop) !== DB.normKey(LIC.info.shop) && DB.D.purchases.length)
    throw new Error('This device already belongs to “' + LIC.info.shop + '”.');
  const info = { shop: p.shop, exp: p.exp, iss: p.iss || '', id: p.id || '', plan: p.plan || '', scan: !!p.scan, scanCap: Number(p.scanCap) || 0, activatedAt: new Date().toISOString(), code };
  await DB.setSetting('license', info);
  LIC.info = info;
  if (p.shop && !DB.getSetting('shopName')) await DB.setSetting('shopName', p.shop);
  return info;
}

/* ---------- password (daily lock) ---------- */
async function pbkdf2(pw, saltB64) {
  const salt = saltB64 ? b64uToBytes(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', te.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 120000, hash: 'SHA-256' }, key, 256);
  return { salt: bytesToB64u(salt), hash: bytesToB64u(bits) };
}
async function setPassword(pw) { await DB.setSetting('lockHash', pw ? await pbkdf2(pw) : null); }
/* Master reset: a signed code (purpose:"reset") from the provider clears the app password for THIS shop. */
async function resetPasswordWithCode(code) {
  const p = await parseCode(code);
  if (p.purpose !== 'reset') throw new Error('This is not a password-reset code.');
  if (LIC.info && DB.normKey(p.shop) !== DB.normKey(LIC.info.shop)) throw new Error('This reset code is for “' + p.shop + '”, not for this shop.');
  if (p.exp < DB.todayISO()) throw new Error('This reset code has expired. Ask for a fresh one.');
  await DB.setSetting('lockHash', null);
  return p;
}
async function checkPassword(pw) { const h = DB.getSetting('lockHash', null); if (!h) return true; const r = await pbkdf2(pw, h.salt); return r.hash === h.hash; }
const hasPassword = () => !!DB.getSetting('lockHash', null);

/* ---------- full-screen gates ---------- */
function gateHTML(inner) {
  return `<div id="gate" style="position:fixed;inset:0;z-index:200;display:grid;place-items:center;padding:20px;background:radial-gradient(120% 90% at 50% 0%,var(--pri-soft),var(--bg))">
    <div class="card" style="max-width:420px;width:100%;box-shadow:0 20px 60px #0003">
      <div style="text-align:center;margin-bottom:14px"><div style="width:52px;height:52px;border-radius:14px;background:var(--pri);color:var(--pri-ink);display:grid;place-items:center;font-size:26px;margin:0 auto 8px">℞</div>
      <b style="font-size:17px">${esc(DB.getSetting('shopName', '') || 'RxBook')}</b></div>${inner}</div></div>`;
}
function showGate(inner) { document.querySelector('.app').style.display = 'none'; $('fab').style.display = 'none'; const o = document.createElement('div'); o.innerHTML = gateHTML(inner); document.body.appendChild(o.firstElementChild); }
function closeGate() { const g = $('gate'); if (g) g.remove(); document.querySelector('.app').style.display = ''; const f = $('fab'); if (f) f.style.display = ''; }

function activationGate() {
  return new Promise(res => {
    showGate(`<h2 style="text-align:center;margin:0 0 4px">Activate this app</h2><p class="muted small" style="text-align:center;margin-bottom:14px">Enter the licence code given by your provider.</p>
      <label class="l">Licence code</label><textarea class="f" id="gCode" rows="3" placeholder="Paste the code here" autocomplete="off"></textarea>
      <div id="gMsg" class="small" style="margin:8px 0;min-height:18px"></div>
      <button class="btn pri" id="gGo" style="width:100%">Activate</button>
      <p class="muted small" style="margin-top:12px;text-align:center">No code yet? Contact your provider to get one.</p>`);
    $('gGo').onclick = async () => {
      $('gMsg').innerHTML = '<span class="spin"></span> Checking…';
      try { const i = await activate($('gCode').value); $('gMsg').innerHTML = '<span class="pos">Activated for ' + esc(i.shop) + '.</span>'; setTimeout(() => { closeGate(); res(); }, 500); }
      catch (e) { $('gMsg').innerHTML = '<span class="neg">' + esc(e.message) + '</span>'; }
    };
    $('gCode').onkeydown = e => { if (e.key === 'Enter' && e.ctrlKey) $('gGo').click(); };
  });
}
function lockGate() {
  return new Promise(res => {
    showGate(`<h2 style="text-align:center;margin:0 0 14px">Enter password</h2>
      <input class="f" type="password" id="gPw" placeholder="App password" autocomplete="current-password">
      <div id="gMsg" class="small neg" style="margin:8px 0;min-height:18px"></div>
      <button class="btn pri" id="gGo" style="width:100%">Unlock</button>
      <p class="muted small" style="margin-top:12px;text-align:center"><a href="#" id="gForgot">Forgot password?</a></p>`);
    const go2 = async () => { if (await checkPassword($('gPw').value)) { closeGate(); res(); } else { $('gMsg').textContent = 'Wrong password.'; $('gPw').select(); } };
    $('gGo').onclick = go2; $('gPw').onkeydown = e => { if (e.key === 'Enter') go2(); };
    $('gForgot').onclick = e => {
      e.preventDefault();
      $('gate').querySelector('.card').innerHTML = `<h2 style="text-align:center;margin:0 0 4px">Reset password</h2>
        <p class="muted small" style="text-align:center;margin-bottom:12px">Ask your provider for a password-reset code for<br><b>${esc(LIC.info ? LIC.info.shop : '')}</b>, then paste it here.</p>
        <textarea class="f" id="gReset" rows="3" placeholder="Paste the reset code" autocomplete="off"></textarea>
        <div id="gMsg2" class="small" style="margin:8px 0;min-height:18px"></div>
        <button class="btn pri" id="gResetGo" style="width:100%">Clear password</button>
        <p class="muted small" style="margin-top:12px;text-align:center"><a href="#" onclick="location.reload();return false">Back</a></p>`;
      $('gResetGo').onclick = async () => {
        $('gMsg2').innerHTML = '<span class="spin"></span> Checking…';
        try { await resetPasswordWithCode($('gReset').value); $('gMsg2').innerHTML = '<span class="pos">Password cleared. Opening…</span>'; setTimeout(() => { closeGate(); res(); }, 700); }
        catch (err) { $('gMsg2').innerHTML = '<span class="neg">' + esc(err.message) + '</span>'; }
      };
      $('gReset').focus();
    };
    $('gPw').focus();
  });
}

/* read-only banner + guard used by every save action */
function licenseBanner() {
  const d = LIC.daysLeft();
  if (LIC.readOnly) {
    const canPay = renewApiOn() || upiOn();
    const payBtn = canPay ? ` <button class="btn pri sm" onclick="renewDialog()" style="margin-left:6px">💳 Pay to renew</button>` : '';
    const codeLink = canPay ? '' : ` <a href="#" onclick="renewDialog();return false">Enter renewal code</a>.`;
    return `<div class="note bad" style="margin:0 0 14px">🔒 Licence expired on ${esc(DB.showDate(LIC.info.exp))} — the app is <b>read-only</b>. You can view and print, but not save new bills, sales or stock changes.${codeLink}${payBtn}</div>`;
  }
  if (LIC.info && d <= 15) return `<div class="note warn" style="margin:0 0 14px">⏳ Licence ends in <b>${d} day${d === 1 ? '' : 's'}</b> (${esc(DB.showDate(LIC.info.exp))}). <a href="#" onclick="renewDialog();return false">Renew now</a>.</div>`;
  return '';
}
function guardWrite() {
  if (!LIC.readOnly) return true;
  toast('Licence expired — the app is read-only until renewed'); renewDialog(); return false;
}
function renewDialog(opts) {
  opts = opts || {};
  // "upgrade" mode (opened from the locked Scan page): show ONLY the ₹3600 scanning payment.
  const upgradeMode = !!opts.upgrade && upiOn() && LIC.info && !LIC.info.scan;
  const pay = (!upgradeMode && renewApiOn())
    ? `<button class="btn pri" id="rnPay" style="width:100%;margin-bottom:6px">💳 Pay online to renew</button>
       <p class="muted small" style="text-align:center;margin:0 0 10px">Pay with <b>Google Pay</b>, PhonePe, Paytm (any UPI) or card — the app activates itself once the payment is confirmed.</p>`
    : '';
  const upi = (!upgradeMode && upiOn())
    ? `<div style="text-align:center;border:1px solid var(--line);border-radius:12px;padding:12px;margin-bottom:10px">
         <b>Pay ₹${upiAmount()} by UPI</b>
         <div class="muted small" style="margin:2px 0 8px">${(LIC.info && LIC.info.scan) ? 'Scanning plan' : 'Standard plan'}</div>
         <img id="rnQr" alt="UPI QR code" style="width:180px;height:180px;image-rendering:pixelated;background:#fff;border-radius:8px;padding:6px;box-sizing:border-box">
         <div class="small" style="margin:8px 0 2px">📱 On a phone: tap the button below.<br>💻 On a computer: scan this QR with Google Pay / any UPI app.</div>
         <div class="small" style="margin:6px 0">UPI ID: <b id="rnVpa">${esc(UPI_VPA)}</b> <button class="btn sm" id="rnCopyVpa" type="button">Copy</button></div>
         <button class="btn pri sm" id="rnUpi" type="button">Open UPI app on this phone</button>
         <p class="muted small" style="margin:8px 0 0">After paying, tell your provider — they'll send your renewal code.</p>
       </div>`
    : '';
  // Upgrade to bill scanning — offered to shops that do NOT already have scanning.
  const showUpgrade = upiOn() && LIC.info && !LIC.info.scan;
  const upBlock = `<div style="text-align:center;margin-top:10px">
           <div class="muted small" style="margin:0 0 8px">Pay ₹${UPI_PRICE_SCAN} for a 1-year plan <b>with bill scanning</b>. Scanning turns on after your provider sends you the new code.</div>
           <img id="upQr" alt="UPI QR code" style="width:180px;height:180px;image-rendering:pixelated;background:#fff;border-radius:8px;padding:6px;box-sizing:border-box">
           <div class="small" style="margin:8px 0 2px">📱 On a phone: tap the button below.<br>💻 On a computer: scan this QR with Google Pay / any UPI app.</div>
           <div class="small" style="margin:6px 0">UPI ID: <b>${esc(UPI_VPA)}</b> <button class="btn sm" id="upCopyVpa" type="button">Copy</button></div>
           <button class="btn pri sm" id="upUpi" type="button">Open UPI app on this phone</button>
           <p class="muted small" style="margin:8px 0 0">After paying, tell your provider you upgraded — they'll send a scanning code to paste below.</p>
         </div>`;
  const upgrade = !showUpgrade ? ''
    : upgradeMode
      ? `<div style="border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin-bottom:10px"><b>✨ Upgrade to bill scanning — ₹${UPI_PRICE_SCAN}/year</b>${upBlock}</div>`
      : `<details style="border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin-bottom:10px">
         <summary style="cursor:pointer;font-weight:600">✨ Want automatic bill scanning? Upgrade for ₹${UPI_PRICE_SCAN}</summary>${upBlock}</details>`;
  const divider = (pay || upi || upgrade) ? `<div class="row-flex" style="align-items:center;gap:8px;margin:4px 0 10px"><hr style="flex:1;border:none;border-top:1px solid var(--line)"><span class="muted small">or</span><hr style="flex:1;border:none;border-top:1px solid var(--line)"></div>` : '';
  modal(`<h3>${upgradeMode ? 'Upgrade to scanning' : 'Renew licence'} <button class="btn sm x" onclick="closeModal()">✕</button></h3>
    <p class="small muted">Shop: <b>${esc(LIC.info ? LIC.info.shop : '')}</b>${LIC.info ? ' · current expiry ' + esc(DB.showDate(LIC.info.exp)) : ''}.</p>
    ${pay}${upi}${upgrade}${divider}
    <label class="l">${(pay || upi || upgrade) ? 'Have a renewal code?' : 'Renewal code'}</label><textarea class="f" id="rnCode" rows="3" autocomplete="off" placeholder="Paste the renewal code from your provider"></textarea>
    <div id="rnMsg" class="small" style="margin:8px 0;min-height:18px"></div>
    <div class="row-flex" style="justify-content:flex-end"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn pri" id="rnGo">Apply code</button></div>`);
  if (renewApiOn() && $('rnPay')) $('rnPay').onclick = () => payToRenew($('rnMsg'));
  if (upiOn()) {
    const up = $('rnUpi'); if (up) up.onclick = () => payDirectUpi();
    const qimg = $('rnQr'); if (qimg) { const u = upiQrDataUrl(); if (u) qimg.src = u; else qimg.style.display = 'none'; }
    const cvp = $('rnCopyVpa'); if (cvp) cvp.onclick = () => { try { navigator.clipboard.writeText(UPI_VPA); toast('UPI ID copied'); } catch (e) { toast(UPI_VPA); } };
  }
  if (showUpgrade) {
    const upBtn = $('upUpi'); if (upBtn) upBtn.onclick = () => payDirectUpi(UPI_PRICE_SCAN, upiUpgradeNote());
    const upImg = $('upQr'); if (upImg) { const u = upiQrDataUrl(UPI_PRICE_SCAN, upiUpgradeNote()); if (u) upImg.src = u; else upImg.style.display = 'none'; }
    const upc = $('upCopyVpa'); if (upc) upc.onclick = () => { try { navigator.clipboard.writeText(UPI_VPA); toast('UPI ID copied'); } catch (e) { toast(UPI_VPA); } };
  }
  $('rnGo').onclick = async () => {
    $('rnMsg').innerHTML = '<span class="spin"></span> Checking…';
    try {
      const i = await activate($('rnCode').value, { renew: true });
      $('rnMsg').innerHTML = '<span class="pos">Renewed until ' + esc(DB.showDate(i.exp)) + '.</span>';
      setTimeout(() => { closeModal(); location.reload(); }, 800);
    } catch (e) { $('rnMsg').innerHTML = '<span class="neg">' + esc(e.message) + '</span>'; }
  };
}

/* ---------- online renewal (pay, then auto-activate) ---------- */
/* Start a payment for THIS shop and send the shop to the payment page. */
async function payToRenew(msgEl) {
  if (!renewApiOn()) return;
  if (!LIC.info || !LIC.info.shop) { toast('Activate the app first'); return; }
  if (msgEl) msgEl.innerHTML = '<span class="spin"></span> Opening payment…';
  try {
    const returnUrl = location.origin + location.pathname;
    const r = await fetch(RENEW_API.replace(/\/+$/, '') + '/renew/start', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ shop: LIC.info.shop, id: LIC.info.id || '', curExp: LIC.info.exp || '', returnUrl, token: RENEW_TOKEN }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.redirectUrl) throw new Error(j.error || 'could not start the payment');
    try { localStorage.setItem('pb_pendingPay', j.merchantOrderId); } catch (e) {}
    location.href = j.redirectUrl;                 // go to PhonePe
  } catch (e) {
    if (msgEl) msgEl.innerHTML = '<span class="neg">' + esc(e.message) + '</span>';
    else toast(e.message);
  }
}

/* On app open: if we just came back from paying (or a payment is pending),
   check it and activate the new licence automatically. Returns true if renewed. */
async function confirmPendingPayment() {
  if (!renewApiOn()) return false;
  const q = new URLSearchParams(location.search);
  let moid = q.get('pbpay') || '';
  if (!moid) { try { moid = localStorage.getItem('pb_pendingPay') || ''; } catch (e) {} }
  if (!moid) return false;

  const clean = () => { try { localStorage.removeItem('pb_pendingPay'); } catch (e) {} if (q.get('pbpay')) history.replaceState(null, '', location.origin + location.pathname); };
  const base = RENEW_API.replace(/\/+$/, '');
  showGate(`<h2 style="text-align:center;margin:0 0 6px">Confirming payment…</h2>
    <p class="muted small" style="text-align:center"><span class="spin"></span> Please wait a moment.</p>`);

  for (let i = 0; i < 8; i++) {
    try {
      const r = await fetch(base + '/renew/status', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ merchantOrderId: moid, token: RENEW_TOKEN }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.state === 'COMPLETED' && j.licence) {
        await activate(j.licence, { renew: true });
        clean();
        const g = $('gate'); if (g) g.querySelector('.card').innerHTML = `<h2 style="text-align:center;margin:0 0 6px">✅ Payment received</h2><p class="muted small" style="text-align:center">Renewed until <b>${esc(DB.showDate(DB.getSetting('license', {}).exp || ''))}</b>. Opening…</p>`;
        setTimeout(() => location.reload(), 1200);
        return true;
      }
      if (r.ok && j.state === 'FAILED') break;
    } catch (e) {}
    await new Promise(res => setTimeout(res, 2500));
  }
  // not confirmed yet: leave it pending and let the shop in (still read-only if expired)
  closeGate();
  toast('Payment not confirmed yet. If you paid, reopen the app in a minute.');
  return false;
}

/* called by app start before render() */
async function licenseStart() {
  LIC.info = DB.getSetting('license', null);
  if (!LIC.info) await activationGate();          // first run: must activate
  LIC.info = DB.getSetting('license', null);
  // returning from an online payment? confirm it and auto-activate (may reload)
  if (LIC.info) await confirmPendingPayment();
  LIC.info = DB.getSetting('license', null);
  // clock-tamper or past expiry -> read-only
  LIC.readOnly = LIC.expired() || LIC.tampered();
  const seen = DB.getSetting('lic_seen', '');
  if (!seen || LIC.today() > seen) await DB.setSetting('lic_seen', LIC.today());
  if (hasPassword()) await lockGate();
}

window.LIC = LIC;
window.License = { activate, parseCode, setPassword, checkPassword, hasPassword, resetPasswordWithCode, canScan, scanPlan, scanToken, licenseStart, licenseBanner, guardWrite, renewDialog, payToRenew, payDirectUpi, confirmPendingPayment, renewApiOn, upiOn, upiAmount, LICENSE_PUBKEY };
window.renewDialog = renewDialog;
