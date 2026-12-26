/* Sales: Sales Invoice, Sales (one row per invoice), Sale Items (product wise), print, GST (GSTR-1 summaries).
   Same rules as the workbook macros (Sales Invoice, InvoicePrint and GST sheets). */
'use strict';

/* ---------- rules copied from the workbook ---------- */
const effPacks = (strip, loose, pack) => N(strip) + (N(pack) > 0 ? N(loose) / N(pack) : 0);
const lineQty = l => effPacks(l.strip, N(l.loose) + N(l.free), l.pack);   // what leaves the stock (free pieces too)
const billQty = l => effPacks(l.strip, l.loose, l.pack);                  // what is charged (free pieces are not)
/* Net = (strip + loose/pack) x MRP x (1 - Disc%/100), rounded to the paisa. MRP already includes GST. */
const saleNet = l => DB.r2x(billQty(l) * N(l.mrp) * (1 - N(l.disc) / 100));
const gstIn = (net, g) => DB.r2x(N(net) * N(g) / (100 + N(g)));             // GST inside an MRP amount
function saleTotals(lines) {
  let total = 0, net = 0, gst = 0;
  for (const l of lines) {
    const q = billQty(l); if (!(q > 0)) continue;
    const n = saleNet(l);
    total += DB.r2x(q * N(l.mrp)); net += n; gst += gstIn(n, l.gst);
  }
  return { total: DB.r2x(total), gst: DB.r2x(gst), disc: DB.r2x(total - net), net: DB.r2x(net) };
}
const invKey = s => String(s || '').toUpperCase().trim();
/* This device's own invoice series prefix. Each device/counter can set its own
   code (e.g. C1, C2) in Settings so numbers never clash across devices, even
   with live sync. Empty code keeps the original "INV-" series. Device-local
   (a setting, not synced), so every counter keeps its own running number. */
function invPrefix() {
  const c = String(DB.getSetting('counterCode', '') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  return c ? c + '-' : 'INV-';
}
function nextInvoiceNo() {
  const pre = invPrefix();
  let mx = 0;
  for (const x of [...DB.D.saleItems, ...DB.D.sales]) {
    const s = invKey(x.invoiceNo);
    if (s.startsWith(pre)) { const n = s.slice(pre.length); if (/^\d+$/.test(n)) mx = Math.max(mx, +n); }
  }
  return pre + String(mx + 1).padStart(4, '0');
}
/* Packs in stock for a medicine + batch. The invoice being modified gives its own lines back first. */
function available(item, batch, editInv) {
  const k = DB.normKey(item) + '|' + DB.batchKey(batch);
  const s = DB.stock().rows.find(r => r.key === k);
  let a = s ? s.rem : 0;
  if (editInv) for (const x of DB.D.saleItems) if (invKey(x.invoiceNo) === invKey(editInv) && DB.normKey(x.item) + '|' + DB.batchKey(x.batch) === k) a += N(x.qtyPacks);
  return a;
}
/* Pack size used last time this medicine was sold (saves typing) */
function lastPack(item) {
  const k = DB.normKey(item);
  for (let i = DB.D.saleItems.length - 1; i >= 0; i--) { const x = DB.D.saleItems[i]; if (DB.normKey(x.item) === k && N(x.pack) > 0) return N(x.pack); }
  const m = String(item).match(/\b(\d{1,3})\s*'?S\b|\b1\s*X\s*(\d{1,3})\b|\b(\d{1,3})\s*TAB/i);
  return m ? +(m[1] || m[2] || m[3]) : '';
}

/* ---------- numbers in words (Indian system), as on the printed bill ---------- */
function rupeesInWords(amt) {
  amt = DB.r2x(amt);
  let r = Math.floor(amt), p = Math.round((amt - r) * 100);
  if (p >= 100) { r++; p = 0; }
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const u100 = n => n < 20 ? ones[n] : tens[Math.floor(n / 10)] + (n % 10 ? ' ' + ones[n % 10] : '');
  const words = n => {
    let s = '';
    if (n >= 1e7) { s += words(Math.floor(n / 1e7)) + ' Crore '; n %= 1e7; }
    if (n >= 1e5) { s += u100(Math.floor(n / 1e5)) + ' Lakh '; n %= 1e5; }
    if (n >= 1e3) { s += u100(Math.floor(n / 1e3)) + ' Thousand '; n %= 1e3; }
    if (n >= 100) { s += u100(Math.floor(n / 100)) + ' Hundred '; n %= 100; }
    if (n > 0) s += u100(n);
    return s.trim();
  };
  return (r ? 'Rupees ' + words(r) : 'Rupees Zero') + (p > 0 ? ' and ' + words(p) + ' Paise' : '') + ' Only.';
}

/* ================= SALES INVOICE ================= */
let SI = null;
const blankSale = () => ({ item: '', mfg: '', hsn: '', batch: '', exp: '', mrp: '', pack: '', strip: '', loose: '', free: '', gst: '', disc: '' });
function newSale() { return { patient: '', address: '', doctor: '', drReg: '', invoiceNo: nextInvoiceNo(), date: DB.todayISO(), lines: [blankSale()] }; }
function saveSaleDraft() { clearTimeout(saveSaleDraft._h); saveSaleDraft._h = setTimeout(() => DB.setSetting('saleDraft', SI), 600); }

PAGES.sale = q => {
  const edit = q.get('edit');
  if (edit) {
    const h = DB.D.sales.find(s => invKey(s.invoiceNo) === invKey(edit));
    const ls = DB.D.saleItems.filter(x => invKey(x.invoiceNo) === invKey(edit));
    if (!h && !ls.length) return go('sales');
    SI = { editInv: edit, patient: h ? h.patient : (ls[0] || {}).patient || '', address: h ? h.address : '', doctor: h ? h.doctor : '', drReg: h ? h.drReg : '',
      invoiceNo: edit, date: (h && h.date) || (ls[0] || {}).date || DB.todayISO(),
      lines: ls.map(x => ({ item: x.item, mfg: x.mfg, hsn: x.hsn, batch: x.batch, exp: x.exp, mrp: x.mrp, pack: x.pack || '', strip: x.strip || (!x.pack && !x.loose ? x.qtyPacks : ''),
        loose: x.loose || '', free: x.freePcs || '', gst: x.gst, disc: x.disc || '' })) };
    if (!SI.lines.length) SI.lines.push(blankSale());
  } else if (!SI || SI.editInv) {
    SI = DB.getSetting('saleDraft', null);
    if (!SI || SI.editInv) SI = newSale();
    if (!SI.lines.some(l => l.item)) SI.invoiceNo = nextInvoiceNo();
  }
  drawSale();
};

const SCOLS = [['item', 'Product Name', 'wide', 0, 230], ['mfg', 'MFG', 'half', 0, 80], ['hsn', 'HSN Code', 'half', 0, 90], ['batch', 'Batch No', 'half', 0, 100], ['exp', 'Exp', '', 0, 56],
  ['mrp', 'MRP', '', 1, 74], ['pack', 'Pack', '', 1, 52], ['strip', 'Strip Qty', '', 1, 62], ['loose', 'Loose (pcs)', '', 1, 70], ['free', 'Free (pcs)', '', 1, 64], ['gst', 'GST %', '', 1, 52], ['disc', 'Disc %', '', 1, 56]];
function drawSale() {
  setTop(SI.editInv ? 'Modify ' + SI.editInv : 'Sales Invoice', `<button class="btn" id="siClear">Clear</button><button class="btn pri" id="siSave">💾 <span class="lbl">Save</span></button><button class="btn pri" id="siSavePrint">🖨 <span class="lbl">Save &amp; print</span></button>`);
  $('page').innerHTML = `${SI.editInv ? `<div class="note warn">Modifying ${esc(SI.editInv)}. Saving replaces the old invoice; stock is corrected automatically.</div>` : ''}
    <div class="card"><div class="fields">
      <div><label class="l">Patient Name *</label><input class="f" id="siP" value="${esc(SI.patient)}" list="patList" autocomplete="off"><datalist id="patList">${[...new Set(DB.D.sales.map(s => s.patient).filter(Boolean))].sort().map(n => `<option value="${esc(n)}">`).join('')}</datalist></div>
      <div><label class="l">Address</label><input class="f" id="siA" value="${esc(SI.address)}"></div>
      <div><label class="l" id="siDLbl">Doctor Name</label><input class="f" id="siD" value="${esc(SI.doctor)}" list="docList" autocomplete="off"><datalist id="docList">${[...new Set(DB.D.sales.map(s => s.doctor).filter(Boolean))].sort().map(n => `<option value="${esc(n)}">`).join('')}</datalist></div>
      <div><label class="l">Dr. Register No</label><input class="f" id="siR" value="${esc(SI.drReg)}"></div>
      <div><label class="l">Invoice No</label><input class="f" id="siN" value="${esc(SI.invoiceNo)}" ${SI.editInv ? 'readonly' : ''}></div>
      <div><label class="l">Invoice Date</label><input class="f" type="date" id="siT" value="${esc(SI.date)}"></div>
    </div></div>
    <div class="note warn" id="siH1note" style="display:none">⚠ This sale includes a <b>Schedule H1 drug</b>. Enter the prescribing <b>Doctor Name</b> (and Dr. Register No.) before saving, and keep the prescription for the H1 register.</div>
    <div class="card" style="padding:10px">
      <div class="tw lines-w"><table class="t lines"><thead><tr><th>Sr</th>${SCOLS.map(c => `<th class="${c[3] ? 'n' : ''}" style="min-width:${c[4]}px">${c[1]}</th>`).join('')}<th class="n" style="min-width:90px">Net Amount</th><th></th></tr></thead><tbody id="siBody"></tbody></table></div>
      <div class="row-flex" style="margin-top:10px;gap:8px;flex-wrap:wrap"><button class="btn sm" id="siAdd">+ Add product</button><button class="btn sm" id="siScan">📷 Scan barcode</button><span class="muted small">Type 2+ letters of a medicine and pick the batch — or tap Scan barcode. Pack, then Strip Qty and/or Loose pieces.</span></div>
      <div id="siTot" style="display:flex;justify-content:flex-end;margin-top:12px"></div>
    </div>`;
  drawSaleLines();
  const bind = (id, k) => $(id).oninput = e => { SI[k] = e.target.value; saveSaleDraft(); };
  bind('siP', 'patient'); bind('siA', 'address'); bind('siD', 'doctor'); bind('siR', 'drReg'); bind('siN', 'invoiceNo');
  $('siD').addEventListener('input', updateSaleH1);
  $('siP').onchange = e => { // a returning patient: fill address and doctor from the last invoice
    const last = DB.D.sales.filter(s => DB.normKey(s.patient) === DB.normKey(e.target.value)).sort((a, b) => (b.date || '').localeCompare(a.date || ''))[0];
    if (last) { if (!SI.address) SI.address = $('siA').value = last.address || ''; if (!SI.doctor) SI.doctor = $('siD').value = last.doctor || ''; if (!SI.drReg) SI.drReg = $('siR').value = last.drReg || ''; }
    saveSaleDraft();
  };
  $('siT').onchange = e => { SI.date = e.target.value; saveSaleDraft(); };
  $('siAdd').onclick = () => { SI.lines.push(blankSale()); drawSaleLines(); const r = $('siBody').querySelectorAll('tr.ln'); r[r.length - 1].querySelector('input').focus(); };
  $('siScan').onclick = scanToBill;
  $('siSave').onclick = () => saveSale(false);
  $('siSavePrint').onclick = () => saveSale(true);
  $('siClear').onclick = async () => { if (await ask('Clear invoice', 'Clear this invoice? Nothing is saved.', 'Clear', true)) { SI = newSale(); DB.setSetting('saleDraft', null); go('sale'); drawSale(); } };
}
function drawSaleLines() {
  $('siBody').innerHTML = SI.lines.map((l, i) => `<tr class="ln" data-i="${i}"><td class="sr">${i + 1}</td>${SCOLS.map(c =>
    `<td class="${c[2]}" data-l="${c[1]}"><input data-k="${c[0]}" class="${c[3] ? 'num' : ''}" ${c[3] ? 'inputmode="decimal"' : ''} value="${esc(l[c[0]])}" autocomplete="off" ${c[0] !== 'item' && c[0] !== 'pack' && c[0] !== 'strip' && c[0] !== 'loose' && c[0] !== 'free' && c[0] !== 'disc' ? 'tabindex="-1"' : ''} ${c[0] === 'item' ? 'placeholder="Type medicine…"' : ''}></td>`).join('')}
    <td class="netc half" data-l="Net Amount">${l.item ? money(saleNet(l)) : ''}</td><td data-l=""><button class="btn sm" data-del="${i}" title="Remove">✕</button></td></tr>`).join('');
  const body = $('siBody');
  body.querySelectorAll('input').forEach(inp => {
    const tr = inp.closest('tr'), i = +tr.dataset.i, k = inp.dataset.k;
    inp.oninput = () => { SI.lines[i][k] = k === 'item' || k === 'batch' ? inp.value.toUpperCase() : inp.value; refreshSaleRow(i, inp); saveSaleDraft(); };
    inp.onchange = () => { if (k === 'item') pickBatch(i, inp.value); else if (['pack', 'strip', 'loose', 'free'].includes(k)) checkQty(i, k); else if (k === 'disc') { const d = N(inp.value); if (d < 0 || d > 100) { toast('Discount must be between 0 and 100 (percent)'); SI.lines[i].disc = inp.value = ''; refreshSaleRow(i); } } };
    inp.onkeydown = e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (k === 'item') return pickBatch(i, inp.value);
      const order = ['pack', 'strip', 'loose', 'free', 'disc'], at = order.indexOf(k);
      if (at >= 0 && at < order.length - 1) return focusSale(i, order[at + 1]);
      if (i === SI.lines.length - 1) { SI.lines.push(blankSale()); drawSaleLines(); }
      focusSale(i + 1, 'item');
    };
  });
  body.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { SI.lines.splice(+b.dataset.del, 1); if (!SI.lines.length) SI.lines.push(blankSale()); drawSaleLines(); saveSaleDraft(); });
  drawSaleTotals();
}
function focusSale(i, k) { const el = $('siBody').querySelector(`tr[data-i="${i}"] input[data-k="${k}"]`); if (el) { el.focus(); el.select && el.select(); } }
function refreshSaleRow(i, typing) {
  const tr = $('siBody').querySelector(`tr.ln[data-i="${i}"]`); if (!tr) return;
  const l = SI.lines[i];
  tr.querySelectorAll('input[data-k]').forEach(inp => { const v = String(l[inp.dataset.k] == null ? '' : l[inp.dataset.k]); if (inp !== typing && inp.value !== v) inp.value = v; });
  tr.querySelector('.netc').textContent = l.item && l.batch ? money(saleNet(l)) : '';
  drawSaleTotals();
}
function drawSaleTotals() {
  const t = saleTotals(SI.lines.filter(l => l.item));
  $('siTot').innerHTML = `<table class="t" style="width:auto;min-width:260px"><tbody>
    <tr><td>Total Amount</td><td class="n">${money(t.total)}</td></tr><tr><td>GST Amount</td><td class="n">${money(t.gst)}</td></tr>
    <tr><td>Discount Amount</td><td class="n">${money(t.disc)}</td></tr><tr><td><b>NET AMOUNT</b></td><td class="n"><b style="font-size:17px">${money(t.net)}</b></td></tr></tbody></table>`;
  updateSaleH1();
}
/* Does this invoice contain any Schedule H1 drug? If so the Doctor Name is required. */
function saleHasH1() { return !!(window.H1 && SI.lines.some(l => l.item && H1.isH1(l.item))); }
function updateSaleH1() {
  const on = saleHasH1();
  if ($('siH1note')) $('siH1note').style.display = on ? '' : 'none';
  if ($('siDLbl')) $('siDLbl').innerHTML = 'Doctor Name' + (on ? ' <span class="req">*</span>' : '');
  if ($('siD')) $('siD').classList.toggle('needreq', on && !String(SI.doctor || '').trim());
}
/* type medicine -> list of batches with stock (soonest expiry first) -> row filled */
function pickBatch(i, txt) {
  txt = String(txt || '').trim();
  const l = SI.lines[i];
  if (!txt) { SI.lines[i] = blankSale(); refreshSaleRow(i); return; }
  if (l.batch && DB.normKey(l.item) === DB.normKey(txt)) return focusSale(i, 'pack');
  if (txt.length < 2) { toast('Type at least 2 letters of the product name'); return; }
  const used = k => SI.lines.reduce((a, x, j) => j !== i && x.item && DB.normKey(x.item) + '|' + DB.batchKey(x.batch) === k ? a + lineQty(x) : a, 0);
  const opts = DB.stock().rows.filter(r => DB.matchWords(r.name, txt)).map(r => ({ ...r, av: available(r.name, r.batch === '-' ? '' : r.batch, SI.editInv) - used(r.key) }))
    .filter(r => r.av > 0.0001).sort((a, b) => a.name.localeCompare(b.name) || (a.exp || 9e9) - (b.exp || 9e9));
  if (!opts.length) { toast('No product with available stock found for “' + txt + '”'); return; }
  if (opts.length > 400) { toast(opts.length + ' batches match. Type more letters.'); return; }
  const ym = new Date().getFullYear() * 100 + new Date().getMonth() + 1;
  modal(`<h3>Select medicine <button class="btn sm x" onclick="closeModal()">✕</button></h3>
    <input class="f" id="pkQ" value="${esc(txt)}" autocomplete="off" style="margin-bottom:10px">
    <div class="tw" style="max-height:60vh"><table class="t"><thead><tr><th>Medicine</th><th>Batch</th><th>Exp</th><th class="n">MRP</th><th class="n">Stock</th></tr></thead><tbody id="pkB"></tbody></table></div>
    <p class="muted small">↑ ↓ to move, Enter to select. Soonest expiry is listed first for each medicine.</p>`, true);
  let sel = 0, shown = opts;
  const draw = () => {
    $('pkB').innerHTML = shown.slice(0, 300).map((r, k) => `<tr class="click" data-k="${k}" style="${k === sel ? 'outline:2px solid var(--pri);outline-offset:-2px' : ''}"><td>${esc(r.name)}</td><td>${esc(r.batch)}</td>
      <td>${r.exp ? `<span class="pill ${r.exp < ym ? 'bad' : r.exp <= ym + 3 ? 'warn' : ''}">${DB.expShow(r.exp)}</span>` : ''}</td><td class="n">${r.mrp ? r.mrp.toFixed(2) : ''}</td><td class="n"><b>${qty0(r.av)}</b></td></tr>`).join('') || '<tr><td colspan="5" class="empty">No match</td></tr>';
    $('pkB').querySelectorAll('tr[data-k]').forEach(tr => tr.onclick = () => choose(shown[+tr.dataset.k]));
  };
  const choose = r => {
    if (!r) return;
    if (r.exp && r.exp < ym) toast('Warning: this batch expired in ' + DB.expShow(r.exp), 4000);
    closeModal();
    Object.assign(SI.lines[i], { item: r.name, mfg: r.mfg || '', hsn: r.hsn || '', batch: r.batch === '-' ? '' : r.batch, exp: r.exp ? DB.expShow(r.exp) : '', mrp: r.mrp || '', gst: r.gst, pack: lastPack(r.name), strip: '', loose: '', free: '', disc: '' });
    refreshSaleRow(i); saveSaleDraft(); focusSale(i, 'pack');
  };
  draw();
  const qi = $('pkQ'); qi.focus(); qi.select();
  qi.oninput = () => { shown = opts.filter(r => DB.matchWords(r.name + ' ' + r.batch, qi.value)); sel = 0; draw(); };
  qi.onkeydown = e => {
    if (e.key === 'ArrowDown') { sel = Math.min(sel + 1, shown.length - 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(sel - 1, 0); draw(); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(shown[sel]); }
  };
}
/* Ask which medicine a newly-seen barcode belongs to; returns the chosen name or null */
function linkBarcode(code) {
  return new Promise(resolve => {
    const names = (DB.itemNames ? DB.itemNames() : [...new Set(DB.stock().rows.map(r => r.name))]).filter(Boolean).sort();
    modal(`<h3>New barcode <button class="btn sm x" onclick="closeModal()">✕</button></h3>
      <p class="muted small">This barcode <b>${esc(code)}</b> is not linked yet. Type the medicine name to link it — after this, scanning the same barcode adds the medicine automatically.</p>
      <label class="l">Medicine name</label>
      <input class="f" id="bcName" list="bcNameList" autocomplete="off" placeholder="Start typing the medicine name…" style="margin-top:4px">
      <datalist id="bcNameList">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
      <div class="row-flex" style="justify-content:flex-end;gap:8px;margin-top:14px"><button class="btn" id="bcCancel2">Cancel</button><button class="btn pri" id="bcSave">Link &amp; add</button></div>`, true);
    const inp = $('bcName'); if (inp) inp.focus();
    let settled = false;
    const finish = v => { if (settled) return; settled = true; closeModal(); resolve(v); };
    $('bcCancel2').onclick = () => finish(null);
    $('bcSave').onclick = () => { const n = (inp.value || '').trim(); if (!n) { toast('Type the medicine name first'); inp.focus(); return; } finish(n.toUpperCase()); };
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('bcSave').click(); } };
  });
}
/* Scan a barcode with the camera and add the matching medicine to the invoice */
async function scanToBill() {
  if (!window.Barcode || !Barcode.supported()) {
    toast('Barcode scanning needs the camera. It works best in Chrome on an Android phone. You can still type the medicine name to add it.', 6000);
    return;
  }
  const r = await Barcode.scan();
  if (!r) return; // cancelled
  if (r.error) {
    toast(r.error === 'camera'
      ? 'Could not open the camera. Allow camera permission for this site, then try again.'
      : 'This browser cannot scan barcodes. Use Chrome on Android, or type the medicine name to add it.', 6000);
    return;
  }
  let name = Barcode.lookup(r.code);
  if (!name) {
    name = await linkBarcode(r.code);
    if (!name) return;
    try { await Barcode.link(r.code, name); toast('Barcode linked to ' + name); } catch (e) {}
  }
  let i = SI.lines.findIndex(l => !String(l.item).trim());
  if (i < 0) { SI.lines.push(blankSale()); i = SI.lines.length - 1; drawSaleLines(); }
  pickBatch(i, name);
}
function checkQty(i, k) {
  const l = SI.lines[i];
  for (const f of ['pack', 'strip', 'loose', 'free']) if (N(l[f]) < 0 || (l[f] !== '' && isNaN(+l[f]))) { toast('Quantity must be a positive number'); l[f] = ''; refreshSaleRow(i); return focusSale(i, f); }
  if (!l.item) { toast('Select the batch first: type the product name and press Enter'); return; }
  if ((N(l.loose) > 0 || N(l.free) > 0) && !(N(l.pack) > 0)) { toast('Enter the Pack size first (for example 15) to sell loose or free pieces'); return focusSale(i, 'pack'); }
  const k2 = DB.normKey(l.item) + '|' + DB.batchKey(l.batch);
  const others = SI.lines.reduce((a, x, j) => j !== i && x.item && DB.normKey(x.item) + '|' + DB.batchKey(x.batch) === k2 ? a + lineQty(x) : a, 0);
  const av = available(l.item, l.batch, SI.editInv) - others;
  if (lineQty(l) > av + 0.0001) {
    toast('Only ' + qty0(av) + ' pack(s) in stock' + (N(l.pack) > 0 ? ' (about ' + Math.round(av * N(l.pack)) + ' pieces)' : '') + ' for ' + l.item + ' (batch ' + (l.batch || '-') + ')', 5000);
    l[k] = ''; refreshSaleRow(i); return focusSale(i, k);
  }
  refreshSaleRow(i);
}
async function saveSale(print) {
  if (!License.guardWrite()) return;
  const pn = String(SI.patient || '').trim();
  if (!pn) { toast('Enter the patient name first'); return $('siP').focus(); }
  const ls = SI.lines.filter(l => String(l.item).trim());
  if (!ls.length) return toast('There is nothing to save. Add at least one product.');
  if (saleHasH1() && !String(SI.doctor || '').trim()) {
    toast("This sale has a Schedule H1 drug — enter the prescribing Doctor's name first.", 5000);
    const d = $('siD'); if (d) { d.classList.add('needreq'); d.focus(); } return;
  }
  const need = new Map();
  for (let i = 0; i < SI.lines.length; i++) {
    const l = SI.lines[i]; if (!String(l.item).trim()) continue;
    if (!(lineQty(l) > 0)) { toast('Line ' + (i + 1) + ' (' + l.item + '): enter the quantity first'); return focusSale(i, 'strip'); }
    const k = DB.normKey(l.item) + '|' + DB.batchKey(l.batch);
    need.set(k, (need.get(k) || { q: 0, l })); need.get(k).q += lineQty(l);
  }
  for (const [, x] of need) {
    const av = available(x.l.item, x.l.batch, SI.editInv);
    if (x.q > av + 0.0001) return toast('Not enough stock for ' + x.l.item + ' (batch ' + (x.l.batch || '-') + '). Available ' + qty0(av) + ', invoice needs ' + qty0(x.q) + '.', 6000);
  }
  let inv = SI.editInv || String(SI.invoiceNo || '').trim();
  if (!SI.editInv && (!inv || DB.D.sales.some(s => invKey(s.invoiceNo) === invKey(inv)) || DB.D.saleItems.some(s => invKey(s.invoiceNo) === invKey(inv)))) inv = nextInvoiceNo();
  if (SI.editInv) {
    await DB.delMany('saleItems', DB.D.saleItems.filter(x => invKey(x.invoiceNo) === invKey(inv)).map(x => x.id));
  }
  const date = SI.date || DB.todayISO();
  const rows = ls.map(l => ({
    date, item: DB.normKey(l.item), qtyPacks: lineQty(l), batch: String(l.batch || '').toUpperCase().trim() || '-', invoiceNo: inv, mrp: N(l.mrp), disc: N(l.disc), net: saleNet(l),
    pack: N(l.pack), strip: N(l.strip), loose: N(l.loose), exp: l.exp || '', gst: N(l.gst), patient: pn, mfg: l.mfg || '', hsn: String(l.hsn || ''), freePcs: N(l.free),
  }));
  await DB.putMany('saleItems', rows);
  const t = saleTotals(ls);
  await DB.putMany('sales', [{ patient: pn, invoiceNo: inv, date, total: t.net, address: SI.address || '', doctor: SI.doctor || '', drReg: SI.drReg || '' }]);
  const wasEdit = !!SI.editInv;
  SI = newSale(); await DB.setSetting('saleDraft', null);
  toast('Invoice ' + inv + (wasEdit ? ' modified' : ' saved') + ' for ' + pn + ' (' + rows.length + ' line(s)). Stock updated.', 4000);
  if (print) printInvoice(inv);
  if (wasEdit) go('sales'); else { go('sale'); drawSale(); }
}

/* ================= PRINT (CASH MEMO / PRESCRIPTION REGISTER) ================= */
function invoiceHTML(inv) {
  const h = DB.D.sales.find(s => invKey(s.invoiceNo) === invKey(inv)) || {};
  const ls = DB.D.saleItems.filter(x => invKey(x.invoiceNo) === invKey(inv));
  const S = k => esc(DB.getSetting(k, '') || '');
  let tTotal = 0, tNet = 0, tGst = 0;
  const rows = ls.map((x, i) => {
    let st = N(x.strip); const pk = N(x.pack), lo = N(x.loose), fr = N(x.freePcs);
    if (!pk && !st && !lo) st = N(x.qtyPacks);            // old records
    const gross = DB.r2x((pk > 0 ? st + lo / pk : st) * N(x.mrp));
    tTotal += gross; tNet += N(x.net); tGst += gstIn(x.net, x.gst);
    const loose = [lo > 0 ? lo + ' piece' : '', fr > 0 ? '+' + fr + ' free' : ''].filter(Boolean).join(' ');
    return `<tr><td>${i + 1}</td><td class="l">${esc(x.item)}</td><td>${esc(x.mfg)}</td><td>${pk || ''}</td><td>${esc(x.batch)}</td><td>${esc(x.exp)}</td><td>${esc(x.hsn)}</td><td>${st || ''}</td><td>${loose}</td>
      <td class="r">${N(x.mrp).toFixed(2)}</td><td>${N(x.disc) ? N(x.disc) + '%' : ''}</td><td>${N(x.gst) / 2}</td><td>${N(x.gst) / 2}</td><td class="r">${gross.toFixed(2)}</td></tr>`;
  });
  for (let i = ls.length; i < 8; i++) rows.push('<tr class="blank">' + '<td></td>'.repeat(14) + '</tr>');
  const d = h.date || (ls[0] || {}).date || '';
  const dt = d ? d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(2, 4) : '';
  const terms = (DB.getSetting('terms', DEFAULT_TERMS) || '').split('\n').filter(Boolean);
  const shop = S('shopName') || 'Pharmacy';
  return `<div class="memo"><div class="c top">CASH MEMO/PRESCRIPTION REGISTER</div>
  <div class="box"><div class="hd"><div class="shop"><b class="big">${shop}</b><div>${S('shopAddress')}</div><div>${S('shopPhone') ? 'Phone: ' + S('shopPhone') : ''}</div><div>${S('shopEmail') ? 'EMAIL: ' + S('shopEmail') : ''}</div></div>
    <div class="pt"><div><span>Patient :</span><b>${esc(h.patient || (ls[0] || {}).patient)}</b></div><div><span>PT.Address</span>${esc(h.address)}</div><div><span>Phone No.</span></div><div><span>ReferBy :</span>${esc(h.doctor)}</div><div><span>Dr. Reg. No. :</span>${esc(h.drReg)}</div></div></div>
  <div class="hd2"><div><div>GSTIN: ${S('shopGstin')}</div><div>Licence No. : ${S('shopLic1')}</div><div>Licence No. : ${S('shopLic2')}</div></div><div class="c chem">CHEMISTS<br>&amp;<br>DRUGIST</div>
    <div class="inv"><div><b>INVOICE NO :</b> <b>${esc(inv)}</b></div><div><b>Printed By :</b> <b>${S('printedBy') || 'ADMIN'}</b></div><div><b>TIME :</b> ${new Date().toTimeString().slice(0, 5)}</div></div><div class="dt">Date : ${dt}<br>Mobile</div></div>
  <table class="it"><thead><tr><th>SN.</th><th>PRODUCT NAME</th><th>MFG</th><th>PACK</th><th>BATCH</th><th>EXPIRY</th><th>HSN</th><th>QTY</th><th>LOOSE QTY</th><th>MRP</th><th>SHD</th><th>CGST</th><th>SGST</th><th>AMOUNT</th></tr></thead><tbody>${rows.join('')}</tbody></table>
  <div class="ft"><div class="terms"><b>Terms &amp; Conditions</b>${terms.map(t => `<div>${esc(t)}</div>`).join('')}<div class="for">For ${shop}</div></div>
    <table class="sum"><tr><td>TOTAL</td><td>${DB.r2x(tTotal).toFixed(2)}</td></tr><tr><td>DISC</td><td>${DB.r2x(tTotal - tNet).toFixed(2)}</td></tr><tr><td>CGST</td><td>${DB.r2x(tGst / 2).toFixed(2)}</td></tr>
      <tr><td>SGST</td><td>${DB.r2x(tGst / 2).toFixed(2)}</td></tr><tr><td>OTH. ADJ</td><td>0.00</td></tr><tr><td><b>NET AMT</b></td><td><b>${DB.r2x(tNet).toFixed(2)}</b></td></tr></table></div>
  <div class="words"><span>${rupeesInWords(DB.r2x(tNet))}</span><span>${S('signText') || 'For Sig of Qualified Person'}</span></div></div></div>`;
}
const DEFAULT_TERMS = '* WEDNESDAY CLOSED*\nTake medicine as per Doctor\'s advice\nPlease check your medicine before leaving the shop\nPlease bring our Bill while return of our medicine';
const PRINT_CSS = `@page{size:A4;margin:10mm}body{font:11px Arial,sans-serif;color:#000;margin:0}.memo{max-width:190mm;margin:0 auto}.c{text-align:center}.top{font-size:12px;margin-bottom:3px}
.box{border:1px solid #000}.hd{display:flex;border-bottom:1px solid #000}.shop{flex:1;padding:6px 8px;line-height:1.5}.big{font-size:15px}.pt{flex:1;padding:6px 8px;line-height:1.6}.pt span{display:inline-block;width:92px}
.hd2{display:flex;border-bottom:1px solid #000;align-items:center}.hd2>div{padding:5px 8px;line-height:1.6}.hd2>div:first-child{flex:1.2}.chem{flex:.8;font-weight:bold}.inv{flex:1.2;border-left:1px solid #000}.dt{flex:.8}
.it{width:100%;border-collapse:collapse}.it th,.it td{border:1px solid #000;padding:3px 4px;text-align:center;font-size:10.5px}.it th{font-size:10px}.it td.l{text-align:left}.it td.r{text-align:right}.it tr.blank td{height:16px;border-top:0;border-bottom:0}
.it{border-left:0;border-right:0}.it th:first-child,.it td:first-child{border-left:0}.it th:last-child,.it td:last-child{border-right:0}
.ft{display:flex;border-top:1px solid #000}.terms{flex:1;padding:6px 8px;line-height:1.6;position:relative}.for{position:absolute;right:12px;bottom:6px}.sum{border-collapse:collapse;min-width:190px}.sum td{padding:2px 8px;text-align:right}.sum td:first-child{width:90px}
.words{display:flex;justify-content:space-between;border-top:1px solid #000;padding:6px 8px}`;
/* ---- Thermal receipt (58mm / 80mm) ---- */
const THERMAL_CSS = w => `@page{size:${w}mm auto;margin:2mm}*{margin:0;padding:0;box-sizing:border-box}
body{width:${w - 4}mm;font:${w <= 58 ? '10.5px' : '12px'}/1.4 'Courier New',monospace;color:#000}
.c{text-align:center}.sm{font-size:${w <= 58 ? '9.5px' : '11px'}}.big{font-size:${w <= 58 ? '13px' : '15px'};font-weight:bold;line-height:1.25}
.row{display:flex;justify-content:space-between;gap:6px}.row span:last-child{white-space:nowrap}
hr{border:0;border-top:1px dashed #000;margin:3px 0}.it{margin:2px 0}.nm{font-weight:bold;word-break:break-word}`;
function thermalHTML(inv, w) {
  const h = DB.D.sales.find(s => invKey(s.invoiceNo) === invKey(inv)) || {};
  const ls = DB.D.saleItems.filter(x => invKey(x.invoiceNo) === invKey(inv));
  const S = k => esc(DB.getSetting(k, '') || '');
  let tTotal = 0, tNet = 0, tGst = 0;
  const items = ls.map((x, i) => {
    let st = N(x.strip); const pk = N(x.pack), lo = N(x.loose), fr = N(x.freePcs);
    if (!pk && !st && !lo) st = N(x.qtyPacks);
    const gross = DB.r2x((pk > 0 ? st + lo / pk : st) * N(x.mrp));
    tTotal += gross; tNet += N(x.net); tGst += gstIn(x.net, x.gst);
    const qd = [st ? st : '', lo ? '+' + lo + 'pc' : '', fr ? '+' + fr + 'F' : ''].filter(Boolean).join(' ') || '1';
    return `<div class="it"><div class="nm">${i + 1}. ${esc(x.item)}</div><div class="row"><span>${qd} x ${N(x.mrp).toFixed(2)}${N(x.disc) ? ' -' + N(x.disc) + '%' : ''}</span><span>${gross.toFixed(2)}</span></div></div>`;
  }).join('');
  const d = h.date || (ls[0] || {}).date || '', dt = d ? d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(2, 4) : '';
  const terms = (DB.getSetting('terms', DEFAULT_TERMS) || '').split('\n').filter(Boolean);
  const shop = S('shopName') || 'Pharmacy', disc = DB.r2x(tTotal - tNet);
  return `<div class="c big">${shop}</div>
    ${S('shopAddress') ? `<div class="c sm">${S('shopAddress')}</div>` : ''}
    ${S('shopPhone') ? `<div class="c sm">Ph: ${S('shopPhone')}</div>` : ''}
    ${S('shopGstin') ? `<div class="c sm">GSTIN: ${S('shopGstin')}</div>` : ''}
    ${S('shopLic1') ? `<div class="c sm">DL: ${S('shopLic1')}${S('shopLic2') ? ', ' + S('shopLic2') : ''}</div>` : ''}
    <hr><div class="row sm"><span>Bill: ${esc(inv)}</span><span>${dt}</span></div>
    <div class="sm">Patient: ${esc(h.patient || (ls[0] || {}).patient || '-')}</div>
    ${h.doctor ? `<div class="sm">Dr: ${esc(h.doctor)}</div>` : ''}
    <hr>${items}<hr>
    <div class="row"><span>TOTAL</span><span>${DB.r2x(tTotal).toFixed(2)}</span></div>
    ${disc ? `<div class="row"><span>DISCOUNT</span><span>-${disc.toFixed(2)}</span></div>` : ''}
    <div class="row"><span>GST (incl)</span><span>${DB.r2x(tGst).toFixed(2)}</span></div>
    <div class="row big"><span>NET</span><span>Rs. ${DB.r2x(tNet).toFixed(2)}</span></div>
    <hr><div class="sm">${esc(rupeesInWords(DB.r2x(tNet)))}</div>
    ${terms.length ? `<hr><div class="sm">${terms.map(t => esc(t)).join('<br>')}</div>` : ''}
    <hr><div class="c sm">Thank you! Visit again</div>`;
}
/* reliable print on phones: render into a hidden iframe and print that (no pop-up needed) */
function doPrint(title, css, body) {
  const old = document.getElementById('printFrame'); if (old) old.remove();
  const f = document.createElement('iframe'); f.id = 'printFrame'; f._done = false;
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0';
  const run = () => { if (f._done) return; f._done = true; try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { toast('Could not open the print screen'); } setTimeout(() => { try { f.remove(); } catch (e) {} }, 2000); };
  f.onload = () => setTimeout(run, 350);
  document.body.appendChild(f);
  const d = f.contentWindow.document;
  d.open(); d.write('<!doctype html><html><head><meta charset="utf-8"><title>' + esc(title) + '</title><style>' + css + '</style></head><body>' + body + '</body></html>'); d.close();
  setTimeout(run, 900);   // fallback if onload does not fire for a written document
}
function printInvoiceFormat(inv, pf) {
  if (pf === '58' || pf === '80') doPrint(inv, THERMAL_CSS(pf === '58' ? 58 : 80), thermalHTML(inv, pf === '58' ? 58 : 80));
  else doPrint(inv, PRINT_CSS, invoiceHTML(inv));
}
function printInvoice(inv) {
  modal(`<h3>🖨 Print bill — ${esc(inv)} <button class="btn sm x" onclick="closeModal()">✕</button></h3>
    <p class="muted small" style="margin-top:0">Choose the paper. <b>A4</b> prints on a normal printer (or save as PDF). <b>Thermal</b> is for a 2-inch (58mm) or 3-inch (80mm) receipt printer.</p>
    <div class="row-flex" style="flex-direction:column;gap:10px;align-items:stretch">
      <button class="btn pri" data-pf="a4">🖨 A4 full invoice</button>
      <button class="btn" data-pf="80">🧾 Thermal 80mm (3 inch)</button>
      <button class="btn" data-pf="58">🧾 Thermal 58mm (2 inch)</button>
    </div>
    <p class="muted small" style="margin-top:10px">For a Bluetooth thermal printer, install its print-service app once — it then appears on the print screen.</p>`);
  document.querySelectorAll('[data-pf]').forEach(b => b.onclick = () => { const pf = b.dataset.pf; DB.setSetting('printFormat', pf); closeModal(); printInvoiceFormat(inv, pf); });
}
function viewInvoice(inv) {
  const h = DB.D.sales.find(s => invKey(s.invoiceNo) === invKey(inv)) || {};
  modal(`<h3>${esc(inv)} · ${esc(h.patient || '')} <button class="btn sm x" onclick="closeModal()">✕</button></h3>
    <div style="background:#fff;color:#000;padding:10px;border-radius:10px;overflow:auto"><style>${PRINT_CSS.replace(/@page[^}]*}/, '').replace(/body\{[^}]*}/, '')}</style>${invoiceHTML(inv)}</div>
    <div class="row-flex" style="margin-top:14px"><button class="btn bad" id="ivDel">Delete</button><span class="grow"></span>${h.return ? '' : '<button class="btn" id="ivRet">↩ Return</button>'}<button class="btn" id="ivWa">💬 WhatsApp</button><button class="btn" id="ivMod">✎ Modify</button><button class="btn pri" id="ivPr">🖨 Print</button></div>`, true);
  $('ivPr').onclick = () => printInvoice(inv);
  $('ivWa').onclick = () => whatsappInvoice(inv);
  if ($('ivRet')) $('ivRet').onclick = () => returnInvoice(inv);
  $('ivMod').onclick = () => { closeModal(); go('sale', { edit: inv }); };
  $('ivDel').onclick = async () => {
    if (!License.guardWrite()) return;
    const ls = DB.D.saleItems.filter(x => invKey(x.invoiceNo) === invKey(inv));
    if (!await ask('Delete invoice', 'Delete invoice ' + inv + ' of ' + (h.patient || '') + '?\nStock of its products will be restored. This cannot be undone.', 'Delete', true)) return;
    await DB.delMany('saleItems', ls.map(x => x.id));
    await DB.delMany('sales', DB.D.sales.filter(s => invKey(s.invoiceNo) === invKey(inv)).map(s => s.invoiceNo));
    closeModal(); toast('Invoice ' + inv + ' deleted (' + ls.length + ' product line(s) removed)'); render();
  };
}

/* ================= SALES RETURN / REFUND =================
   A return is stored as a negative sale + negative sale items, linked to the
   original invoice. Stock goes back up on its own (sold decreases), and every
   sales report reduces by the refund — no special cases anywhere else. */
function returnInvoice(inv) {
  if (!License.guardWrite()) return;
  const h = DB.D.sales.find(s => invKey(s.invoiceNo) === invKey(inv)) || {};
  const orig = DB.D.saleItems.filter(x => invKey(x.invoiceNo) === invKey(inv) && N(x.qtyPacks) > 0);
  if (!orig.length) return toast('This invoice has no products to return.');
  const retDone = {};
  DB.D.saleItems.filter(x => x.return && invKey(x.origInv) === invKey(inv)).forEach(x => {
    const k = DB.normKey(x.item) + '|' + DB.batchKey(x.batch);
    retDone[k] = (retDone[k] || 0) + (-N(x.qtyPacks));
  });
  const lines = orig.map(l => {
    const k = DB.normKey(l.item) + '|' + DB.batchKey(l.batch);
    return { l, can: DB.r2x(N(l.qtyPacks) - (retDone[k] || 0)) };
  }).filter(x => x.can > 0.0001);
  if (!lines.length) return toast('All products of this invoice have already been returned.');
  const rowsHtml = lines.map((x, i) => `<tr><td class="l">${esc(x.l.item)}</td><td>${esc(x.l.batch)}</td><td class="n">${qty0(x.can)}</td>
    <td class="n"><input class="f" type="number" min="0" max="${x.can}" step="any" id="rq${i}" value="0" style="width:74px;text-align:right" inputmode="decimal"></td></tr>`).join('');
  modal(`<h3>Return / refund — ${esc(inv)} <button class="btn sm x" onclick="closeModal()">✕</button></h3>
    <p class="muted small">Enter how many packs the customer is returning. Stock goes back and the refund is recorded. Returns are capped to what was sold.</p>
    <div class="tw"><table class="t"><thead><tr><th class="l">Medicine</th><th>Batch</th><th class="n">Returnable</th><th class="n">Return qty</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>
    <div id="retMsg" class="small" style="margin-top:8px;min-height:18px"></div>
    <div class="row-flex" style="margin-top:12px"><span class="grow"></span><button class="btn" onclick="closeModal()">Cancel</button><button class="btn pri" id="retGo">↩ Save return</button></div>`, true);
  const refundOf = i => { const x = lines[i], q = Math.min(N($('rq' + i).value), x.can); return (q > 0 && N(x.l.qtyPacks) > 0) ? N(x.l.net) * q / N(x.l.qtyPacks) : 0; };
  const calc = () => { let amt = 0; lines.forEach((x, i) => amt += refundOf(i)); $('retMsg').innerHTML = amt > 0 ? 'Refund total: <b>' + money(DB.r2x(amt)) + '</b>' : ''; };
  lines.forEach((x, i) => $('rq' + i).oninput = calc);
  $('retGo').onclick = async () => {
    if (!License.guardWrite()) return;
    const today = DB.todayISO();
    const retInv = 'RET-' + inv + '-' + (DB.D.sales.filter(s => s.return && invKey(s.origInv) === invKey(inv)).length + 1);
    const rows = []; let refund = 0;
    lines.forEach((x, i) => {
      const q = DB.r2x(Math.min(N($('rq' + i).value), x.can));
      if (!(q > 0)) return;
      const net = DB.r2x((N(x.l.qtyPacks) > 0 ? N(x.l.net) / N(x.l.qtyPacks) : 0) * q);
      refund += net;
      rows.push({ date: today, item: x.l.item, qtyPacks: -q, batch: x.l.batch, invoiceNo: retInv, mrp: N(x.l.mrp), disc: N(x.l.disc), net: -net,
        pack: N(x.l.pack), strip: -q, loose: 0, exp: x.l.exp || '', gst: N(x.l.gst), patient: h.patient || '', mfg: x.l.mfg || '', hsn: String(x.l.hsn || ''), freePcs: 0, return: true, origInv: inv });
    });
    if (!rows.length) return toast('Enter a return quantity for at least one product.');
    await DB.putMany('saleItems', rows);
    await DB.putMany('sales', [{ patient: h.patient || '', invoiceNo: retInv, date: today, total: -DB.r2x(refund), address: h.address || '', doctor: h.doctor || '', drReg: h.drReg || '', return: true, origInv: inv }]);
    closeModal(); toast('Return saved for ' + inv + ' — stock restored, refund ' + money(DB.r2x(refund)) + ' recorded.', 5000); render();
  };
}

/* ================= WHATSAPP THE BILL =================
   Opens WhatsApp with a ready-to-send text of the invoice. The customer's
   number is remembered per patient for next time. India (+91) is assumed. */
function waBillText(inv, h, ls) {
  const shop = DB.getSetting('shopName', '') || 'Our Pharmacy';
  const d = h.date || '', dt = d ? d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4) : '';
  const lines = ls.map((x, i) => {
    const q = N(x.strip) || N(x.qtyPacks) || N(x.pack) || 0;
    return (i + 1) + '. ' + x.item + (q ? ' x' + qty0(Math.abs(q)) : '') + ' = ' + money(N(x.net));
  }).join('\n');
  const ph = DB.getSetting('shopPhone', '');
  return shop + (ph ? '\n' + ph : '') + '\n' + (h.return ? 'RETURN NOTE' : 'Bill') + ': ' + inv + '   Date: ' + dt +
    '\nPatient: ' + (h.patient || '') + '\n\n' + lines + '\n\nTotal: ' + money(N(h.total)) + '\nThank you!';
}
function whatsappInvoice(inv) {
  const h = DB.D.sales.find(s => invKey(s.invoiceNo) === invKey(inv)) || {};
  const ls = DB.D.saleItems.filter(x => invKey(x.invoiceNo) === invKey(inv));
  const phones = DB.getSetting('patientPhones', {}) || {};
  const pk = DB.normKey(h.patient || '');
  modal(`<h3>Send bill on WhatsApp <button class="btn sm x" onclick="closeModal()">✕</button></h3>
    <label class="l">Customer WhatsApp number</label>
    <input class="f" id="waNum" inputmode="numeric" placeholder="10-digit mobile" value="${esc(phones[pk] || '')}" autocomplete="off">
    <p class="muted small" style="margin-top:6px">India (+91) is added automatically. The bill opens in WhatsApp ready to send.</p>
    <div class="row-flex" style="margin-top:12px"><span class="grow"></span><button class="btn" onclick="closeModal()">Cancel</button><button class="btn pri" id="waGo">💬 Open WhatsApp</button></div>`);
  $('waNum').focus();
  $('waGo').onclick = async () => {
    let num = String($('waNum').value || '').replace(/\D/g, '');
    if (num.length < 10) return toast('Enter a valid mobile number (at least 10 digits).');
    if (pk) { phones[pk] = num.slice(-10); try { await DB.setSetting('patientPhones', phones); } catch (e) {} }
    if (num.length === 10) num = '91' + num;
    const text = waBillText(inv, h, ls);
    closeModal();
    window.open('https://wa.me/' + num + '?text=' + encodeURIComponent(text), '_blank');
  };
}

/* ================= SALES (one row per invoice) ================= */
function periodCard(from, to, s, page, label) {
  return `<div class="card"><div class="fields"><div><label class="l">From date</label><input class="f" type="date" id="pF" value="${esc(from)}"></div><div><label class="l">To date</label><input class="f" type="date" id="pT" value="${esc(to)}"></div>
    ${label ? `<div><label class="l">${label}</label><input class="f" id="pS" value="${esc(s)}"></div>` : ''}</div>
    <div class="chips" style="margin-top:10px"><button class="chip" data-p="t">Today</button><button class="chip" data-p="0">This month</button><button class="chip" data-p="1">Last month</button><button class="chip" data-p="a">All</button></div></div>`;
}
function wirePeriod(page, extra) {
  const upd = () => go(page, Object.fromEntries(Object.entries({ from: $('pF').value, to: $('pT').value, s: $('pS') ? $('pS').value : '', ...(extra || {}) }).filter(x => x[1])));
  $('pF').onchange = upd; $('pT').onchange = upd; if ($('pS')) $('pS').onchange = upd;
  document.querySelectorAll('[data-p]').forEach(c => c.onclick = () => {
    const d = new Date(), y = d.getFullYear(), m = d.getMonth(), v = c.dataset.p, iso = DB.toISO;
    if (v === 'a') return go(page, extra);
    if (v === 't') return go(page, { from: iso(d), to: iso(d), ...(extra || {}) });
    go(page, { from: iso(new Date(y, m - +v, 1)), to: iso(+v ? new Date(y, m, 0) : d), ...(extra || {}) });
  });
}
PAGES.sales = q => {
  const from = q.get('from') || '', to = q.get('to') || '', s = q.get('s') || '';
  setTop('Sales', `<button class="btn pri" onclick="go('sale')">＋ <span class="lbl">New invoice</span></button>`);
  const cnt = {}; DB.D.saleItems.forEach(x => cnt[invKey(x.invoiceNo)] = (cnt[invKey(x.invoiceNo)] || 0) + 1);
  const rows = DB.D.sales.filter(x => (!from || (x.date || '') >= from) && (!to || (x.date || '') <= to) && DB.matchWords(x.patient + ' ' + x.invoiceNo + ' ' + (x.doctor || ''), s))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || invKey(b.invoiceNo).localeCompare(invKey(a.invoiceNo)));
  const tot = rows.reduce((a, x) => a + N(x.total), 0);
  $('page').innerHTML = periodCard(from, to, s, 'sales', 'Patient, invoice or doctor') +
    `<div class="note">${rows.length} invoice(s) · total ${money(tot)}. Tap an invoice to view, print, modify or delete it.</div>` +
    table('sl', [{ h: 'Patient Name', f: x => esc(x.patient) }, { h: 'Invoice No', f: x => esc(x.invoiceNo) + (x.return ? ' <span class="muted">(return)</span>' : '') }, { h: 'Invoice Date', f: x => esc(DB.showDate(x.date)) }, { h: 'Items', n: 1, f: x => cnt[invKey(x.invoiceNo)] || 0 },
      { h: 'Total Invoice Amount', n: 1, f: x => money(x.total) }, { h: 'Patient Address', f: x => esc(x.address) }, { h: 'Doctor Name', f: x => esc(x.doctor) }, { h: 'Dr. Register No', f: x => esc(x.drReg) }],
      rows, { click: 1, foot: ['TOTAL', rows.length + ' invoices', '', '', money(tot), '', '', ''], empty: 'No sales in this period.' });
  wirePeriod('sales');
  wireTable('sl', rows, x => viewInvoice(x.invoiceNo), () => PAGES.sales(route().q));
};

/* ================= SALE ITEMS (product wise) ================= */
PAGES.saleitems = q => {
  const from = q.get('from') || '', to = q.get('to') || '', s = q.get('s') || '';
  setTop('Sale Items', `<button class="btn" onclick="go('topsell')">🏆 <span class="lbl">Best Selling Medicine</span></button>`);
  const rows = DB.D.saleItems.filter(x => (!from || (x.date || '') >= from) && (!to || (x.date || '') <= to) && DB.matchWords(x.item + ' ' + x.batch + ' ' + x.invoiceNo + ' ' + x.patient, s))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.id || 0) - (a.id || 0));
  const sum = k => rows.reduce((a, x) => a + N(x[k]), 0);
  $('page').innerHTML = periodCard(from, to, s, 'saleitems', 'Medicine, batch, invoice or patient') +
    table('si', [{ h: 'Date', f: x => esc(DB.showDate(x.date)) }, { h: 'Medicine Name', f: x => esc(x.item) }, { h: 'Qty Sold (packs)', n: 1, f: x => qty(DB.r2(x.qtyPacks)) }, { h: 'Batch No', f: x => esc(x.batch) },
      { h: 'Invoice No', f: x => esc(x.invoiceNo) }, { h: 'MRP', n: 1, f: x => N(x.mrp).toFixed(2) }, { h: 'Disc %', n: 1, f: x => qty(x.disc) }, { h: 'Net Amount', n: 1, f: x => money(x.net) }, { h: 'Pack', n: 1, f: x => qty(x.pack) },
      { h: 'Strip', n: 1, f: x => qty(x.strip) }, { h: 'Loose', n: 1, f: x => qty(x.loose) }, { h: 'Free (pcs)', n: 1, f: x => qty(x.freePcs) }, { h: 'Exp', f: x => esc(x.exp) }, { h: 'GST %', n: 1, f: x => qty(x.gst) },
      { h: 'Patient Name', f: x => esc(x.patient) }, { h: 'MFG', f: x => esc(x.mfg) }, { h: 'HSN', f: x => esc(x.hsn) }],
      rows, { click: 1, foot: ['TOTAL', rows.length + ' lines', qty0(sum('qtyPacks')), '', '', '', '', money(sum('net')), '', '', '', '', '', '', '', '', ''], empty: 'No sale lines in this period.' });
  wirePeriod('saleitems');
  wireTable('si', rows, x => viewInvoice(x.invoiceNo), () => PAGES.saleitems(route().q));
};

/* ================= GST (GSTR-1 summaries) =================
   Net Amount in sales INCLUDES GST: taxable = net / (1 + GST%/100), tax = net - taxable (half CGST, half SGST). */
PAGES.gst = q => {
  const d = new Date(), y = d.getFullYear(), m = d.getMonth();
  const from = q.get('from') || DB.toISO(new Date(y, m - 1, 1)), to = q.get('to') || DB.toISO(new Date(y, m, 0)), tab = q.get('t') || 'b2cs';
  setTop('GSTR-1', `<button class="btn" id="gJson">⬇ <span class="lbl">Portal JSON</span></button><button class="btn" id="gXls">⬇ <span class="lbl">Excel</span></button>`);
  const items = DB.D.saleItems.filter(x => x.item && (x.date || '') >= from && (x.date || '') <= to);
  const pos = DB.getSetting('placeOfSupply', '19-West Bengal') || '19-West Bengal';
  const R = n => DB.r2x(n);
  let title = '', cols = [], rows = [], foot = null, msg = '', sheet = [];
  if (tab === 'b2cs') {
    const rates = new Map(); items.forEach(x => { const g = N(x.gst); if (g > 0) rates.set(g, (rates.get(g) || 0) + N(x.net) / (1 + g / 100)); });
    rows = [...rates.entries()].sort((a, b) => a[0] - b[0]).map(([g, v]) => ({ type: 'OE', pos, rate: g, val: R(v) }));
    title = 'Summary For B2CS(7)';
    cols = [{ h: 'Type', f: r => r.type }, { h: 'Place of Supply', f: r => esc(r.pos) }, { h: 'Applicable %Tax', f: () => '' }, { h: 'Rate', n: 1, f: r => r.rate }, { h: 'Taxable Value', n: 1, f: r => r.val.toFixed(2) }, { h: 'Cess Amount', n: 1, f: () => '0.00' }, { h: 'E-Commerce GSTIN', f: () => '' }];
    foot = ['TOTAL', '', '', '', R(rows.reduce((a, r) => a + r.val, 0)).toFixed(2), '0.00', ''];
    sheet = [cols.map(c => c.h), ...rows.map(r => [r.type, r.pos, '', r.rate, r.val, 0, ''])];
  } else if (tab === 'nil') {
    const zero = R(items.filter(x => N(x.gst) === 0).reduce((a, x) => a + N(x.net), 0));
    const asEx = DB.getSetting('zeroGstAs', 'NIL') === 'EXEMPT', nil = asEx ? 0 : zero, ex = asEx ? zero : 0;
    title = 'Summary For Nil rated, exempted and non GST outward supplies (8)';
    rows = [['Inter-State supplies to registered persons', 0, 0, 0], ['Intra-State supplies to registered persons', 0, 0, 0], ['Inter-State supplies to unregistered persons', 0, 0, 0], ['Intra-State supplies to unregistered persons', nil, ex, 0]];
    cols = [{ h: 'Description', f: r => r[0] }, { h: 'Nil Rated Supplies', n: 1, f: r => r[1].toFixed(2) }, { h: 'Exempted (other than nil rated/non GST supply)', n: 1, f: r => r[2].toFixed(2) }, { h: 'Non-GST supplies', n: 1, f: r => r[3].toFixed(2) }];
    foot = ['TOTAL', nil.toFixed(2), ex.toFixed(2), '0.00'];
    sheet = [cols.map(c => c.h), ...rows];
  } else if (tab === 'hsn') {
    const g = new Map(); let noHsn = 0;
    items.forEach(x => {
      let h = String(x.hsn || '').trim(); if (!h) { h = '(no HSN)'; noHsn++; }
      const k = h + '|' + N(x.gst); const a = g.get(k) || { hsn: h, rate: N(x.gst), qty: 0, val: 0, tx: 0 };
      a.qty += N(x.qtyPacks); a.val += N(x.net); a.tx += N(x.net) / (1 + N(x.gst) / 100); g.set(k, a);
    });
    rows = [...g.values()].sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rate - b.rate).map(a => { const val = R(a.val), tx = R(a.tx), half = R((val - tx) / 2); return { ...a, val, tx, c: half, s: half }; });
    title = 'Summary For HSN(12)';
    cols = [{ h: 'HSN', f: r => esc(r.hsn) }, { h: 'Description', f: r => esc(r.hsn) }, { h: 'UQC', f: () => 'OTH-OTHERS' }, { h: 'Total Quantity', n: 1, f: r => qty0(r.qty) }, { h: 'Total Value', n: 1, f: r => r.val.toFixed(2) }, { h: 'Rate', n: 1, f: r => r.rate },
      { h: 'Taxable Value', n: 1, f: r => r.tx.toFixed(2) }, { h: 'Integrated Tax Amount', n: 1, f: () => '0.00' }, { h: 'Central Tax Amount', n: 1, f: r => r.c.toFixed(2) }, { h: 'State/UT Tax Amount', n: 1, f: r => r.s.toFixed(2) }, { h: 'Cess Amount', n: 1, f: () => '0.00' }];
    const t = k => R(rows.reduce((a, r) => a + r[k], 0)).toFixed(2);
    foot = [new Set(rows.map(r => r.hsn)).size + ' HSN', '', '', '', t('val'), '', t('tx'), '0.00', t('c'), t('s'), '0.00'];
    if (noHsn) msg = noHsn + ' sold line(s) have no HSN code, shown as “(no HSN)”. Add HSN in Purchase Entry for the next bills.';
    sheet = [cols.map(c => c.h), ...rows.map(r => [r.hsn, r.hsn, 'OTH-OTHERS', DB.r2(r.qty), r.val, r.rate, r.tx, 0, r.c, r.s, 0])];
  } else {
    const ser = new Map(), seen = new Set();
    DB.D.sales.filter(x => (x.date || '') >= from && (x.date || '') <= to).forEach(x => {
      const inv = String(x.invoiceNo || '').trim(), K = invKey(inv); if (!inv || seen.has(K)) return; seen.add(K);
      const m2 = inv.match(/^(.*?)(\d*)$/), pre = m2[1].toUpperCase(), num = m2[2] ? +m2[2] : 0;
      const a = ser.get(pre) || { min: num, max: num, n: 0, minT: inv, maxT: inv };
      if (num < a.min) { a.min = num; a.minT = inv; } if (num > a.max) { a.max = num; a.maxT = inv; } a.n++; ser.set(pre, a);
    });
    rows = [...ser.entries()].sort().map(([, a]) => { const tot = a.max - a.min + 1; return { from: a.minT, to: a.maxT, tot, canc: Math.max(0, tot - a.n) }; });
    title = 'Summary of documents issued during the tax period (13)';
    cols = [{ h: 'Nature of Document', f: () => 'Invoices for outward supply' }, { h: 'Sr.No. From', f: r => esc(r.from) }, { h: 'Sr.No. To', f: r => esc(r.to) }, { h: 'Total Number', n: 1, f: r => r.tot }, { h: 'Cancelled', n: 1, f: r => r.canc }];
    const cn = rows.reduce((a, r) => a + r.canc, 0);
    foot = ['TOTAL', '', '', rows.reduce((a, r) => a + r.tot, 0), cn];
    if (cn) msg = cn + ' invoice number(s) are missing in the series (deleted), counted as Cancelled.';
    sheet = [cols.map(c => c.h), ...rows.map(r => ['Invoices for outward supply', r.from, r.to, r.tot, r.canc])];
  }
  const tabs = [['b2cs', '1. B2CS (7)'], ['nil', '2. Nil / Exempted (8)'], ['hsn', '3. HSN (12)'], ['docs', '4. Documents (13)']];
  $('page').innerHTML = gstNav('gst') + `<div class="card"><div class="fields"><div><label class="l">FROM date</label><input class="f" type="date" id="pF" value="${esc(from)}"></div><div><label class="l">TO date</label><input class="f" type="date" id="pT" value="${esc(to)}"></div></div>
    <div class="chips" style="margin-top:10px"><button class="chip" data-p="0">This month</button><button class="chip" data-p="1">Last month</button></div></div>
    <div class="chips" style="margin-bottom:12px">${tabs.map(([k, t]) => `<button class="chip ${tab === k ? 'on' : ''}" data-t="${k}">${t}</button>`).join('')}</div>
    <div class="note">${esc(title)} · ${DB.showDate(from)} to ${DB.showDate(to)} · ${items.length} sold line(s)${tab === 'docs' ? '' : ''}</div>
    ${msg ? `<div class="note warn">${esc(msg)}</div>` : ''}
    ${table('gs', cols, rows, { foot, empty: tab === 'docs' ? 'No invoices in this period.' : 'No sales found in this period.' })}
    <p class="muted small">Sales prices include GST: taxable value = net ÷ (1 + GST%), tax split half CGST, half SGST. Place of supply: ${esc(pos)} (change in Settings). Check the figures before filing.</p>`;
  const keep = { t: tab };
  $('pF').onchange = $('pT').onchange = () => go('gst', { from: $('pF').value, to: $('pT').value, t: tab });
  document.querySelectorAll('[data-p]').forEach(c => c.onclick = () => { const v = +c.dataset.p; go('gst', { from: DB.toISO(new Date(y, m - v, 1)), to: DB.toISO(v ? new Date(y, m, 0) : d), ...keep }); });
  document.querySelectorAll('[data-t]').forEach(c => c.onclick = () => go('gst', { from, to, t: c.dataset.t }));
  $('gXls').onclick = async () => {
    await Importer.loadXLSX();
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[title], ['From ' + DB.showDate(from) + ' to ' + DB.showDate(to)], [], ...sheet]), tab.toUpperCase());
    XLSX.writeFile(wb, 'GST_' + tab + '_' + from + '_' + to + '.xlsx');
  };
  $('gJson').onclick = () => {
    const gstin = (DB.getSetting('shopGstin', '') || '').toUpperCase().replace(/\s/g, '');
    if (!/^[0-9A-Z]{15}$/.test(gstin)) return toast('Set your 15-digit GSTIN in Settings → Shop first.', 6000);
    const posCode = (String(pos).match(/\d{2}/) || ['19'])[0];
    const fp = from.slice(5, 7) + from.slice(0, 4);               // MMYYYY from the FROM date
    if (from.slice(0, 7) !== to.slice(0, 7)) toast('Tip: pick a single month before exporting the JSON.', 5000);
    const R = n => DB.r2x(n);
    const all = DB.D.saleItems.filter(x => x.item && (x.date || '') >= from && (x.date || '') <= to);
    // B2CS (rate-wise, intra-state)
    const rm = new Map(); all.forEach(x => { const g = N(x.gst); if (g > 0) rm.set(g, (rm.get(g) || 0) + N(x.net) / (1 + g / 100)); });
    const b2cs = [...rm.entries()].sort((a, b) => a[0] - b[0]).map(([g, tx]) => { const txval = R(tx), tax = R(txval * g / 100); return { sply_ty: 'INTRA', rt: g, typ: 'OE', pos: posCode, txval, camt: R(tax / 2), samt: R(tax / 2), csamt: 0 }; });
    // Nil / exempted (intra B2C)
    const zero = R(all.filter(x => N(x.gst) === 0).reduce((a, x) => a + N(x.net), 0));
    const asEx = DB.getSetting('zeroGstAs', 'NIL') === 'EXEMPT';
    const nil = { inv: [{ sply_ty: 'INTRB2C', nil_amt: asEx ? 0 : zero, expt_amt: asEx ? zero : 0, ngsup_amt: 0 }] };
    // HSN (12)
    const hm = new Map(); all.forEach(x => { const h = String(x.hsn || '').trim() || '00000000'; const g = N(x.gst); const k = h + '|' + g; const a = hm.get(k) || { hsn_sc: h, rt: g, qty: 0, val: 0, txval: 0 }; a.qty += N(x.qtyPacks); a.val += N(x.net); a.txval += N(x.net) / (1 + g / 100); hm.set(k, a); });
    let hn = 0; const hsn = { data: [...hm.values()].map(a => { hn++; const val = R(a.val), txval = R(a.txval), tax = R(val - txval); return { num: hn, hsn_sc: a.hsn_sc, desc: 'OTHERS', uqc: 'OTH', qty: DB.r2(a.qty), val, rt: a.rt, txval, iamt: 0, camt: R(tax / 2), samt: R(tax / 2), csamt: 0 }; }) };
    // Documents issued (13) — one sub-series per invoice prefix (C1-, C2-, INV-)
    const ser = new Map(), seen = new Set();
    DB.D.sales.filter(x => (x.date || '') >= from && (x.date || '') <= to).forEach(x => { const inv = String(x.invoiceNo || '').trim(), K = invKey(inv); if (!inv || seen.has(K)) return; seen.add(K); const m2 = inv.match(/^(.*?)(\d*)$/), pre = m2[1].toUpperCase(), n2 = m2[2] ? +m2[2] : 0; const a = ser.get(pre) || { min: n2, max: n2, n: 0, minT: inv, maxT: inv }; if (n2 < a.min) { a.min = n2; a.minT = inv; } if (n2 > a.max) { a.max = n2; a.maxT = inv; } a.n++; ser.set(pre, a); });
    let dn = 0; const docs = [...ser.values()].map(a => { dn++; const tot = a.max - a.min + 1; return { num: dn, from: a.minT, to: a.maxT, totnum: tot, cancel: Math.max(0, tot - a.n), net_issue: a.n }; });
    const out = { gstin, fp, b2cs, nil, hsn, doc_issue: { doc_det: [{ doc_num: 1, docs }] } };
    download('GSTR1_' + gstin + '_' + fp + '.json', new Blob([JSON.stringify(out)], { type: 'application/json' }));
    toast('GSTR-1 JSON saved. In the free GST Offline Tool: Open → Import this file → verify → generate JSON → upload on the portal.', 8000);
  };
};
/* shared sub-nav across the GST filing pages */
function gstNav(active) {
  return `<div class="chips" style="margin-bottom:12px">${[['gst', 'GSTR-1'], ['gstr3b', 'GSTR-3B'], ['itc', 'ITC / 2B match']].map(([k, t]) => `<button class="chip ${active === k ? 'on' : ''}" onclick="go('${k}')">${t}</button>`).join('')}</div>`;
}
/* period range from the query, defaulting to last full month */
function gstPeriod(q) {
  const d = new Date(), y = d.getFullYear(), m = d.getMonth();
  return { d, y, m, from: q.get('from') || DB.toISO(new Date(y, m - 1, 1)), to: q.get('to') || DB.toISO(new Date(y, m, 0)) };
}
function gstPeriodCard(from, to, page) {
  return `<div class="card"><div class="fields"><div><label class="l">FROM date</label><input class="f" type="date" id="pF" value="${esc(from)}"></div><div><label class="l">TO date</label><input class="f" type="date" id="pT" value="${esc(to)}"></div></div>
    <div class="chips" style="margin-top:10px"><button class="chip" data-p="0">This month</button><button class="chip" data-p="1">Last month</button></div></div>`;
}
function wireGstPeriod(page, from, to) {
  const { y, m, d } = gstPeriod(new URLSearchParams());
  $('pF').onchange = $('pT').onchange = () => go(page, { from: $('pF').value, to: $('pT').value });
  document.querySelectorAll('[data-p]').forEach(c => c.onclick = () => { const v = +c.dataset.p; go(page, { from: DB.toISO(new Date(y, m - v, 1)), to: DB.toISO(v ? new Date(y, m, 0) : d) }); });
}

/* ===================== GSTR-3B (tax payable summary) =====================
   Output tax (sales) − Input tax credit (purchases) = net tax to pay.
   Intra-state model: the app records CGST+SGST (no IGST column), and both
   sales 'net' and purchase 'net' INCLUDE GST, so taxable = net ÷ (1+rate%). */
PAGES.gstr3b = q => {
  const { from, to } = gstPeriod(q);
  setTop('GSTR-3B', `<button class="btn" id="g3Xls">⬇ <span class="lbl">Excel</span></button>`);
  const R = n => DB.r2x(n);
  const si = DB.D.saleItems.filter(x => x.item && (x.date || '') >= from && (x.date || '') <= to);
  let oTx = 0, oC = 0, oS = 0, oNilEx = 0;
  si.forEach(x => { const g = N(x.gst), net = N(x.net); if (g > 0) { const tx = net / (1 + g / 100); oTx += tx; oC += (net - tx) / 2; oS += (net - tx) / 2; } else oNilEx += net; });
  const pu = DB.D.purchases.filter(l => l.item && !l.opening && (l.billDate || '') >= from && (l.billDate || '') <= to);
  let iTx = 0, iC = 0, iS = 0, iI = 0;
  pu.forEach(l => { const ig = N(l.igst), g = N(l.cgst) + N(l.sgst) + ig, net = N(l.net); if (g > 0) { const tx = net / (1 + g / 100), tax = net - tx; iTx += tx; if (ig > 0) iI += tax; else { iC += tax / 2; iS += tax / 2; } } });
  oTx = R(oTx); oC = R(oC); oS = R(oS); oNilEx = R(oNilEx); iTx = R(iTx); iC = R(iC); iS = R(iS); iI = R(iI);
  const outTot = R(oC + oS), itcTot = R(iC + iS + iI);               // output IGST is 0 for a retail (intra) shop
  const payTot = R(Math.max(0, outTot - itcTot)), carryTot = R(Math.max(0, itcTot - outTot));
  const money2 = n => DB.r2x(n).toFixed(2);
  $('page').innerHTML = gstNav('gstr3b') + gstPeriodCard(from, to, 'gstr3b') +
    `<div class="note">GSTR-3B · ${DB.showDate(from)} to ${DB.showDate(to)} · ${si.length} sold line(s), ${pu.length} purchase line(s)</div>
    <div class="card"><h2>3.1 Outward supplies (tax you collected)</h2>
      ${table('g3o', [{ h: 'Nature of supply', f: r => r[0] }, { h: 'Taxable value', n: 1, f: r => r[1] }, { h: 'IGST', n: 1, f: r => r[2] }, { h: 'CGST', n: 1, f: r => r[3] }, { h: 'SGST', n: 1, f: r => r[4] }],
        [['(a) Taxable outward supplies', money2(oTx), '0.00', money2(oC), money2(oS)], ['(c) Nil-rated / exempted', money2(oNilEx), '0.00', '0.00', '0.00']], {})}</div>
    <div class="card"><h2>4. Eligible ITC (tax you paid on purchases)</h2>
      ${table('g3i', [{ h: 'Details', f: r => r[0] }, { h: 'Taxable value', n: 1, f: r => r[1] }, { h: 'IGST', n: 1, f: r => r[2] }, { h: 'CGST', n: 1, f: r => r[3] }, { h: 'SGST', n: 1, f: r => r[4] }],
        [['(A)(5) All other ITC (as per your purchase books)', money2(iTx), money2(iI), money2(iC), money2(iS)]], {})}
      <p class="muted small">IGST here is input credit on inter-state purchases. You can claim only what also appears in your GSTR-2B — check the <b>ITC / 2B match</b> tab before filing.</p></div>
    <div class="card"><h2>Tax payable this period = Output − ITC</h2>
      ${table('g3p', [{ h: 'Head', f: r => r[0] }, { h: 'Output tax', n: 1, f: r => r[1] }, { h: 'ITC (credit)', n: 1, f: r => r[2] }],
        [['IGST', '0.00', money2(iI)], ['CGST', money2(oC), money2(iC)], ['SGST', money2(oS), money2(iS)]],
        { foot: ['TOTAL', money2(outTot), money2(itcTot)] })}
      <p class="note ${payTot > 0 ? 'warn' : 'ok'}" style="font-size:15px"><b>Net tax to pay in cash: ₹${money2(payTot)}</b></p>
      ${carryTot > 0 ? `<p class="note ok">Your ITC (₹${money2(itcTot)}) is more than the tax due (₹${money2(outTot)}). About ₹${money2(carryTot)} credit carries forward to next month.</p>` : ''}
      <p class="muted small">Net cash is Output − total ITC (IGST credit offsets CGST/SGST; the portal does the exact head-wise set-off). Sales are treated as intra-state (CGST+SGST) — standard for a retail shop. Always verify before filing; you are responsible for the return.</p></div>`;
  wireGstPeriod('gstr3b', from, to);
  $('g3Xls').onclick = async () => {
    await Importer.loadXLSX();
    const wb = XLSX.utils.book_new();
    const aoa = [['GSTR-3B summary'], ['From ' + DB.showDate(from) + ' to ' + DB.showDate(to)], [],
      ['3.1 Outward supplies', 'Taxable', 'IGST', 'CGST', 'SGST'],
      ['(a) Taxable outward', oTx, 0, oC, oS], ['(c) Nil/exempted', oNilEx, 0, 0, 0], [],
      ['4. Eligible ITC (books)', 'Taxable', 'IGST', 'CGST', 'SGST'],
      ['(A)(5) All other ITC', iTx, iI, iC, iS], [],
      ['Tax payable', 'Output', 'ITC'],
      ['IGST', 0, iI], ['CGST', oC, iC], ['SGST', oS, iS], ['TOTAL output', outTot], ['TOTAL ITC', itcTot], ['Net cash payable', payTot], ['Credit carried forward', carryTot]];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'GSTR-3B');
    XLSX.writeFile(wb, 'GSTR3B_' + from + '_' + to + '.xlsx');
  };
};

/* ===================== ITC / GSTR-2B match =====================
   Import the GSTR-2B JSON the owner downloads from the GST portal, then match it
   against purchase bills. You can claim ITC only for bills that also appear in
   2B (i.e. the supplier actually filed). */
const invN = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function parse2B(obj) {
  const out = [];
  const root = (obj && obj.data) ? obj.data : (obj || {});
  const dd = root.docdata || root || {};
  const b2b = dd.b2b || root.b2b || [];
  for (const sup of b2b) {
    const gstin = String(sup.ctin || sup.gstin || '').toUpperCase();
    const trdnm = sup.trdnm || sup.trade_name || '';
    for (const iv of (sup.inv || sup.invoices || [])) {
      let igst = 0, cgst = 0, sgst = 0, cess = 0, txval = 0;
      for (const it of (iv.itms || [])) { const d = it.itm_det || it; igst += N(d.igst); cgst += N(d.cgst); sgst += N(d.sgst); cess += N(d.cess); txval += N(d.txval); }
      out.push({ gstin, trdnm, inum: String(iv.inum || ''), dt: iv.dt || '', val: N(iv.val), txval: DB.r2x(txval), igst: DB.r2x(igst), cgst: DB.r2x(cgst), sgst: DB.r2x(sgst), cess: DB.r2x(cess), itc: String(iv.itcavl || 'Y').toUpperCase() !== 'N' });
    }
  }
  return out;
}
PAGES.itc = q => {
  const { from, to } = gstPeriod(q);
  const fp = from.slice(5, 7) + from.slice(0, 4);
  setTop('ITC / 2B match');
  const m2 = n => DB.r2x(n).toFixed(2);
  const gstinOf = {}; DB.D.parties.forEach(p => { gstinOf[DB.normKey(p.name)] = String(p.gstin || '').toUpperCase(); });
  // purchase bills in the period, grouped by supplier + invoice
  const pu = DB.D.purchases.filter(l => l.item && !l.opening && (l.billDate || '') >= from && (l.billDate || '') <= to);
  const books = new Map();
  pu.forEach(l => { const ig = N(l.igst), g = N(l.cgst) + N(l.sgst) + ig, net = N(l.net), tx = g > 0 ? net / (1 + g / 100) : net, tax = net - tx;
    const key = l.distributor + '|' + invN(l.invoiceNo);
    const b = books.get(key) || { distributor: l.distributor, gstin: gstinOf[l.distributor] || '', invoiceNo: l.invoiceNo, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    b.taxable += tx; if (ig > 0) b.igst += tax; else { b.cgst += tax / 2; b.sgst += tax / 2; } books.set(key, b); });
  const twoB = DB.getSetting('gstr2b_' + fp, []) || [];
  const byKey = new Map(); twoB.forEach(r => byKey.set(r.gstin + '|' + invN(r.inum), r));
  const tax = o => DB.r2x(N(o.cgst) + N(o.sgst) + N(o.igst));
  let bookC = 0, bookS = 0, bookI = 0, eligC = 0, eligS = 0, eligI = 0, heldC = 0, heldS = 0, heldI = 0;
  const matched = [], missB = []; const used = new Set();
  for (const b of books.values()) {
    bookC += b.cgst; bookS += b.sgst; bookI += b.igst;
    const r = byKey.get(b.gstin + '|' + invN(b.invoiceNo));
    if (r) { used.add(b.gstin + '|' + invN(b.invoiceNo)); matched.push({ b, r }); if (r.itc) { eligC += r.cgst; eligS += r.sgst; eligI += r.igst; } else { heldC += r.cgst; heldS += r.sgst; heldI += r.igst; } }
    else { missB.push(b); heldC += b.cgst; heldS += b.sgst; heldI += b.igst; }
  }
  const missInBooks = twoB.filter(r => !used.has(r.gstin + '|' + invN(r.inum)));
  const imported = twoB.length;
  const cardImport = `<div class="card"><h2>GSTR-2B for ${fp}</h2>
    <p class="small" style="margin-top:0">Download <b>GSTR-2B → JSON</b> for this month from the GST portal, then import it here to see which purchase bills you can claim ITC on.</p>
    <div class="row-flex"><button class="btn pri" id="itcImp">⬆ Import GSTR-2B JSON</button>${imported ? `<button class="btn" id="itcClr">Remove imported 2B</button>` : ''}<span class="small muted">${imported ? imported + ' supplier invoice(s) imported' : 'Nothing imported yet'}</span></div></div>`;
  const summary = `<div class="card"><h2>ITC summary · ${DB.showDate(from)} to ${DB.showDate(to)}</h2>
    ${table('itSum', [{ h: 'Head', f: r => r[0] }, { h: 'ITC in your books', n: 1, f: r => r[1] }, { h: 'Eligible (in 2B)', n: 1, f: r => r[2] }, { h: 'Not yet available', n: 1, f: r => r[3] }],
      [['IGST', m2(bookI), m2(eligI), m2(heldI)], ['CGST', m2(bookC), m2(eligC), m2(heldC)], ['SGST', m2(bookS), m2(eligS), m2(heldS)]],
      { foot: ['TOTAL', m2(bookI + bookC + bookS), m2(eligI + eligC + eligS), m2(heldI + heldC + heldS)] })}
    <p class="muted small">Claim the <b>Eligible (in 2B)</b> amount in GSTR-3B box 4. "Not yet available" is ITC your supplier hasn't filed — don't claim it this month.</p></div>`;
  const tMatched = `<div class="card"><h2>✅ Matched — safe to claim <span class="sub">${matched.length}</span></h2>
    ${matched.length ? table('itM', [{ h: 'Supplier', f: x => esc(x.b.distributor) }, { h: 'Invoice', f: x => esc(x.b.invoiceNo) }, { h: 'Books tax', n: 1, f: x => m2(tax(x.b)) }, { h: '2B tax', n: 1, f: x => m2(tax(x.r)) }, { h: 'ITC', f: x => x.r.itc ? '✅' : '⛔ blocked' }], matched, {}) : '<div class="empty">No matches yet — import GSTR-2B above.</div>'}</div>`;
  const tMissB = `<div class="card"><h2>⚠ In your books, not in 2B <span class="sub">${missB.length}</span></h2>
    <p class="small muted" style="margin-top:0">Supplier hasn't filed these yet (or GSTIN/invoice differs). Don't claim ITC until they appear in 2B; follow up with the supplier.</p>
    ${missB.length ? table('itB', [{ h: 'Supplier', f: b => esc(b.distributor) }, { h: 'GSTIN', f: b => esc(b.gstin || '—') }, { h: 'Invoice', f: b => esc(b.invoiceNo) }, { h: 'Tax', n: 1, f: b => m2(tax(b)) }], missB, {}) : '<div class="empty">Nothing — every purchase is in 2B.</div>'}</div>`;
  const tMissBooks = `<div class="card"><h2>📥 In 2B, not in your books <span class="sub">${missInBooks.length}</span></h2>
    <p class="small muted" style="margin-top:0">Suppliers filed these but you haven't entered the bill. Enter them in Purchase Entry so stock and ITC are complete.</p>
    ${missInBooks.length ? table('itK', [{ h: 'Supplier', f: r => esc(r.trdnm || r.gstin) }, { h: 'GSTIN', f: r => esc(r.gstin) }, { h: 'Invoice', f: r => esc(r.inum) }, { h: 'Date', f: r => esc(r.dt) }, { h: 'Tax', n: 1, f: r => m2(tax(r)) }], missInBooks, {}) : '<div class="empty">Nothing — 2B has nothing extra.</div>'}</div>`;
  $('page').innerHTML = gstNav('itc') + gstPeriodCard(from, to, 'itc') + cardImport + summary + tMatched + tMissB + tMissBooks;
  wireGstPeriod('itc', from, to);
  $('itcImp').onclick = async () => {
    const files = await pickFile('.json,application/json'); const f = files && files[0]; if (!f) return;
    try {
      const obj = JSON.parse(await f.text());
      const arr = parse2B(obj);
      if (!arr.length) return toast('No supplier invoices found. Make sure it is the GSTR-2B JSON downloaded from the portal.', 7000);
      await DB.setSetting('gstr2b_' + fp, arr);
      toast('Imported ' + arr.length + ' supplier invoice(s) from GSTR-2B for ' + fp + '.');
      go('itc', { from, to });
    } catch (e) { toast('Could not read that file: ' + e.message, 7000); }
  };
  if ($('itcClr')) $('itcClr').onclick = async () => { await DB.setSetting('gstr2b_' + fp, []); toast('Removed imported 2B for ' + fp); go('itc', { from, to }); };
};

window.Sales = { saleNet, saleTotals, lineQty, billQty, nextInvoiceNo, rupeesInWords, printInvoice, viewInvoice, DEFAULT_TERMS };
