/* Barcode scanning for quick billing.
   Uses the browser's built-in BarcodeDetector (works on Android Chrome).
   The barcode -> medicine-name map is saved per device in settings
   (key 'barcodes'), so it is included in the backup file too. */
'use strict';

function barcodeSupported() {
  return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.isSecureContext && 'BarcodeDetector' in window);
}

/* Open the camera and return { code } for the first barcode read,
   null if the user cancels, or { error } if it cannot run. */
function scanBarcode() {
  return new Promise(async resolve => {
    if (!('BarcodeDetector' in window)) return resolve({ error: 'nosupport' });
    if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.isSecureContext)) return resolve({ error: 'camera' });
    let det;
    try {
      let fmts = await BarcodeDetector.getSupportedFormats();
      fmts = (fmts || []).filter(f => f && f !== 'unknown');
      det = new BarcodeDetector(fmts.length ? { formats: fmts } : undefined);
    } catch (e) { return resolve({ error: 'nosupport' }); }

    const ov = document.createElement('div');
    ov.className = 'scanov';
    ov.innerHTML = `
      <div class="scstage"><video id="bcVid" playsinline autoplay muted></video><div class="scframe bcframe"></div></div>
      <div class="schint">Point the back camera at the barcode on the strip or box</div>
      <div class="scbar"><button class="scbtn ghost" id="bcCancel">Cancel</button></div>`;
    document.body.appendChild(ov);
    let stream = null, done = false, timer = 0;
    const stop = () => { if (timer) clearTimeout(timer); if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; } };
    const close = v => { if (done) return; done = true; stop(); ov.remove(); resolve(v); };
    const vid = ov.querySelector('#bcVid');
    ov.querySelector('#bcCancel').onclick = () => close(null);

    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    } catch (e) { ov.remove(); return resolve({ error: 'camera' }); }
    vid.srcObject = stream;
    try { await vid.play(); } catch (e) {}

    const tick = async () => {
      if (done) return;
      try {
        if (vid.readyState >= 2 && vid.videoWidth) {
          const codes = await det.detect(vid);
          if (codes && codes.length) {
            const v = String(codes[0].rawValue || '').trim();
            if (v) { try { navigator.vibrate && navigator.vibrate(60); } catch (e) {} return close({ code: v }); }
          }
        }
      } catch (e) { /* ignore a frame that fails to decode, keep scanning */ }
      timer = setTimeout(tick, 220);
    };
    timer = setTimeout(tick, 400);
  });
}

/* barcode -> medicine-name map (saved per device, also in the backup file) */
function bcMap() { const m = DB.getSetting('barcodes', {}); return m && typeof m === 'object' ? m : {}; }
async function bcLink(code, name) { const m = bcMap(); m[String(code)] = name; await DB.setSetting('barcodes', m); }
function bcLookup(code) { return bcMap()[String(code)] || ''; }

window.Barcode = { scan: scanBarcode, supported: barcodeSupported, lookup: bcLookup, link: bcLink, map: bcMap };
