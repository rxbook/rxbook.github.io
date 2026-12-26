/* Pharmacy Bill: screens. Each screen copies a tab of PHARMACY_BILL.xlsm. */
'use strict';

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => '₹' + (+n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = n => { n = +n || 0; return n ? (Math.round(n * 100) / 100).toLocaleString('en-IN') : ''; };
const qty0 = n => (Math.round((+n || 0) * 100) / 100).toLocaleString('en-IN');
const N = DB.num;
const APP_VERSION = 'pb-v86';   // keep equal to VERSION in sw.js
const SYNC_SQL = `create table if not exists records (
  shop text not null, store text not null, uid text not null,
  up int8 not null, del int2 not null default 0, data jsonb,
  primary key (shop, store, uid)
);
alter table records enable row level security;
create policy "shop access" on records for all to anon using (true) with check (true);`;

function toast(msg, ms) { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('on'), ms || 2600); }
/* Background-error safety net: if an async job fails silently, tell the user kindly instead of leaving them guessing (throttled, ignores harmless cancels). */
let _lastErrToast = 0;
function reportBgError(src, err) {
  try {
    console.error(src || 'error', err);
    const msg = String((err && (err.message || err.reason || err)) || '');
    if (/abort|cancel|notallowed|the operation was|quota|load failed|networkerror|failed to fetch/i.test(msg)) return;  // benign/expected
    const now = Date.now();
    if (now - _lastErrToast < 5000) return;   // don't spam
    _lastErrToast = now;
    if (document.getElementById('toast')) toast('Something did not finish. Your data is safe — please try again.', 3600);
  } catch (e) {}
}
window.addEventListener('unhandledrejection', e => reportBgError('unhandledrejection', e && e.reason));
function modal(html, wide) { $('modalBox').className = 'modal-box' + (wide ? ' wide' : ''); $('modalBox').innerHTML = html; $('modal').classList.add('on'); }
function closeModal() { $('modal').classList.remove('on'); $('modalBox').innerHTML = ''; }
$('modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('modal').classList.contains('on')) closeModal(); });
function ask(title, text, okLabel, danger) {
  return new Promise(res => {
    modal(`<h3>${esc(title)}</h3><p style="margin:0 0 16px;white-space:pre-line">${esc(text)}</p>
      <div class="row-flex" style="justify-content:flex-end"><button class="btn" id="askNo">Cancel</button><button class="btn ${danger ? 'bad' : 'pri'}" id="askYes">${esc(okLabel || 'OK')}</button></div>`);
    $('askNo').onclick = () => { closeModal(); res(false); };
    $('askYes').onclick = () => { closeModal(); res(true); };
  });
}
function pickFile(accept, multiple, capture) {
  return new Promise(res => {
    const old = $('pickFile'), f = old.cloneNode(); old.replaceWith(f);
    f.accept = accept || ''; f.multiple = !!multiple; if (capture) f.setAttribute('capture', 'environment'); else f.removeAttribute('capture');
    f.onchange = () => res([...f.files]); f.click();
  });
}
function download(name, blob) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }

/* ---------------- navigation ---------------- */
const NAV = [
  ['grp', 'Overview'], ['dashboard', 'Dashboard', '◧'],
  ['grp', 'Bills'], ['scan', 'Scan bills', '📷'], ['bill', 'Purchase Entry', '✎'], ['ledger', 'Distributor ledger', '▤'], ['purchases', 'Purchase Details', '📑'], ['parties', 'Party Details', '🏢'],
  ['grp', 'Sales'], ['sale', 'Sales Invoice', '🧮'], ['sales', 'Sales', '🧾'], ['saleitems', 'Sale Items', '☰'], ['h1report', 'H1 Register', '💊'], ['profit', 'Profit report', '💰'],
  ['grp', 'Credit'], ['credit', 'Credit Book', '📒'],
  ['grp', 'GST filing'], ['gst', 'GSTR-1', '%'], ['gstr3b', 'GSTR-3B', '∑'], ['itc', 'ITC / 2B match', '🔗'],
  ['grp', 'Stock'], ['stock', 'Stocks', '📦'], ['reorder', 'Reorder / Order', '🛒'], ['medicine', 'Medicine Search', '🔍'], ['expiry', 'Expiry Search', '⏳'], ['expreturn', 'Expiry returns', '↩️'],
  ['grp', 'Setup'], ['compare', 'Compare AI', '🆚'], ['settings', 'Settings & data', '⚙'],
];
/* Does this shop's PLAN include bill scanning? "Scan bills" stays visible to EVERY shop, but a
   standard ₹2400 shop sees a locked "upgrade to scanning" screen instead of the scanning tools. */
function scanOK() { return !!(window.License && License.scanPlan && License.scanPlan()); }
function renderNav() {
  const cur = route().page, waiting = DB.D.inbox.filter(x => x.status === 'ready').length;
  $('nav').innerHTML = NAV.filter(n => n[0] !== 'compare').map(n => n[0] === 'grp' ? `<div class="grp">${n[1]}</div>` :
    `<a href="#/${n[0]}" class="${cur === n[0] ? 'on' : ''}"><span class="ic">${n[2]}</span>${n[1]}${n[0] === 'scan' && waiting ? `<span class="cnt">${waiting}</span>` : ''}</a>`).join('');
  $('shopName').textContent = DB.getSetting('shopName', '') || 'RxBook';
  updateSyncDot();
  $('dataInfo').textContent = (DB.D.purchases.length ? DB.D.purchases.length.toLocaleString('en-IN') + ' bill lines · ' + DB.bills().length.toLocaleString('en-IN') + ' bills · ' : '') + 'app ' + APP_VERSION;
}
function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const [page, qs] = h.split('?');
  return { page: page || 'dashboard', q: new URLSearchParams(qs || '') };
}
const go = (p, q) => { location.hash = '#/' + p + (q ? '?' + new URLSearchParams(q) : ''); };
function setTop(title, actions) { $('pageTitle').textContent = title; $('topActions').innerHTML = actions || ''; document.title = title + ' · RxBook'; }
const PAGES = {};
let LIMIT = {};
function render() {
  const r = route();
  closeSide();
  (PAGES[r.page] || PAGES.dashboard)(r.q);
  renderNav();
  $('licBar').innerHTML = License.licenseBanner();
}
window.addEventListener('hashchange', () => { LIMIT = {}; render(); window.scrollTo(0, 0); });
function closeSide() { $('side').classList.remove('on'); $('scrim').classList.remove('on'); }
$('menuBtn').onclick = () => { $('side').classList.add('on'); $('scrim').classList.add('on'); };
$('scrim').onclick = closeSide;
$('fab').onclick = () => scanBillNow();
$('themeBtn').onclick = () => cycleTheme();

/* table helper with "Show more" so 20,000 rows stay fast */
function table(id, cols, rows, opt) {
  opt = opt || {};
  const lim = LIMIT[id] || opt.limit || 200, shown = rows.slice(0, lim);
  const th = cols.map(c => `<th class="${c.n ? 'n' : ''}">${c.h}</th>`).join('');
  const tb = shown.map((r, i) => `<tr class="${opt.click ? 'click ' : ''}${opt.rowClass ? opt.rowClass(r) : ''}" ${opt.click ? `data-i="${i}"` : ''}>${cols.map(c => `<td class="${c.n ? 'n' : ''}">${c.f(r)}</td>`).join('')}</tr>`).join('');
  const ft = opt.foot ? `<tfoot><tr>${opt.foot.map((x, i) => `<td class="${cols[i] && cols[i].n ? 'n' : ''}">${x == null ? '' : x}</td>`).join('')}</tr></tfoot>` : '';
  const more = rows.length > lim ? `<div class="more"><button class="btn" data-more="${id}">Show more (${(rows.length - lim).toLocaleString('en-IN')} left)</button></div>` : '';
  return `<div class="tw" id="tw-${id}"><table class="t"><thead><tr>${th}</tr></thead><tbody>${tb || `<tr><td colspan="${cols.length}" class="empty">${opt.empty || 'Nothing to show.'}</td></tr>`}</tbody>${rows.length ? ft : ''}</table></div>${more}`;
}
function wireTable(id, rows, onClick, rerender) {
  const w = $('tw-' + id); if (!w) return;
  if (onClick) w.querySelector('tbody').addEventListener('click', e => { const tr = e.target.closest('tr[data-i]'); if (tr && !e.target.closest('button,a,input')) onClick(rows[+tr.dataset.i]); });
  const m = document.querySelector(`[data-more="${id}"]`);
  if (m) m.onclick = () => { LIMIT[id] = (LIMIT[id] || 200) + 500; rerender(); };
}

/* ================= DASHBOARD ================= */
PAGES.dashboard = () => {
  setTop('Dashboard', `<button class="btn pri" onclick="go('sale')">🧮 <span class="lbl">New sale</span></button><button class="btn" onclick="scanBillNow()">📷 <span class="lbl">Scan bill</span></button><button class="btn" onclick="go('bill')">✎ <span class="lbl">New bill</span></button>`);
  if (!DB.D.purchases.length) {
    $('page').innerHTML = `<div class="card" style="max-width:720px"><h2>Welcome 👋</h2>
      <p>Start by importing your existing Excel workbook (<b>PHARMACY_BILL.xlsm</b>). All distributors, bills, stock and adjustments are copied into this app. The file stays on this device.</p>
      <div class="row-flex"><button class="btn pri" id="dImp">⬆ Import Excel workbook</button><button class="btn" onclick="go('settings')">Settings</button></div>
      <p class="muted small" style="margin-top:14px">${scanOK() ? 'Then upload or scan your bills — they are read and filled in automatically.' : 'Then record your purchase bills in <b>Purchase Entry</b>.'}</p></div>`;
    $('dImp').onclick = importExcelFlow; return;
  }
  const st = DB.stock().rows, now = new Date(), ym = now.getFullYear() * 100 + now.getMonth() + 1;
  const inStock = st.filter(s => s.rem > 0), val = DB.r2x(inStock.reduce((a, s) => a + s.value, 0));
  const purchVal = DB.r2x(DB.D.purchases.reduce((a, l) => a + N(l.net), 0));
  const soldVal = DB.r2x(st.reduce((a, s) => a + (s.sold > 0 ? s.sold * s.unit : 0), 0));
  const adjVal = DB.r2x(st.reduce((a, s) => a + (s.add - s.red) * s.unit, 0));
  const addM = (k, m) => { let y = Math.floor(k / 100), mo = k % 100 + m; while (mo > 12) { mo -= 12; y++; } return y * 100 + mo; };
  const soon = inStock.filter(s => s.exp && s.exp >= ym && s.exp <= addM(ym, 3)), expired = inStock.filter(s => s.exp && s.exp < ym);
  const neg = st.filter(s => s.rem < 0);
  const mStart = DB.todayISO().slice(0, 8) + '01', bm = DB.bills().filter(b => (b.date || '') >= mStart);
  const ready = DB.D.inbox.filter(x => x.status === 'ready').length;
  const td = DB.todayISO(), salesT = DB.D.sales.filter(x => x.date === td), salesM = DB.D.sales.filter(x => (x.date || '') >= mStart);
  const expRows = [...expired, ...soon].sort((a, b) => a.exp - b.exp);
  const byDist = {}; bm.forEach(b => byDist[b.distributor] = (byDist[b.distributor] || 0) + b.total);
  const top = Object.entries(byDist).sort((a, b) => b[1] - a[1]).slice(0, 6), mx = top.length ? top[0][1] : 1;
  // --- Dashboard analytics: day-wise + monthly, for sales & purchases ---
  const isoD = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const bills = DB.bills();
  const salesByDay = {}, purchByDay = {};
  DB.D.sales.forEach(x => { if (x.date) salesByDay[x.date] = (salesByDay[x.date] || 0) + N(x.total); });
  bills.forEach(b => { if (b.date) purchByDay[b.date] = (purchByDay[b.date] || 0) + N(b.total); });
  const dayArr = src => { const a = []; for (let i = 13; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i), k = isoD(d); a.push({ lbl: d.getDate(), v: src[k] || 0, title: DB.showDate(k) }); } return a; };
  const sDay = dayArr(salesByDay), pDay = dayArr(purchByDay);
  const salesByMonth = {}, purchByMonth = {};
  DB.D.sales.forEach(x => { if (x.date) { const m = x.date.slice(0, 7); salesByMonth[m] = (salesByMonth[m] || 0) + N(x.total); } });
  bills.forEach(b => { if (b.date) { const m = b.date.slice(0, 7); purchByMonth[m] = (purchByMonth[m] || 0) + N(b.total); } });
  const monArr = src => { const a = []; for (let i = 7; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1), k = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); a.push({ lbl: d.toLocaleString('en-US', { month: 'short' }), v: src[k] || 0, title: d.toLocaleString('en-US', { month: 'short', year: 'numeric' }) }); } return a; };
  const sMon = monArr(salesByMonth), pMon = monArr(purchByMonth);
  const sumV = a => a.reduce((x, t) => x + t.v, 0), peakV = a => Math.max(1, ...a.map(t => t.v));
  const kfmt = v => { if (!v) return ''; if (v >= 1e7) return (v / 1e7).toFixed(1).replace(/\.0$/, '') + 'Cr'; if (v >= 1e5) return (v / 1e5).toFixed(1).replace(/\.0$/, '') + 'L'; if (v >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k'; return String(Math.round(v)); };
  const vbars = (arr, max) => `<div class="sales-chart">${arr.map(t => `<div class="sc-col" title="${esc(t.title + ': ' + money(t.v))}"><div class="sc-val">${esc(kfmt(t.v))}</div><div class="sc-bar" style="height:${t.v ? Math.max(3, 76 * t.v / max).toFixed(1) : 0}%"></div><div class="sc-lbl">${esc(String(t.lbl))}</div></div>`).join('')}</div>`;
  const chartCard = (title, link, arr) => { const tot = sumV(arr); return `<div class="card"><h2>${title}${link || ''}</h2>${tot ? vbars(arr, peakV(arr)) + `<div class="row-flex small muted" style="justify-content:space-between;margin-top:8px"><span>Total <b>${money(tot)}</b></span></div>` : '<div class="empty">No data in this period yet.</div>'}</div>`; };
  const medBy = {}; DB.D.saleItems.forEach(x => { if ((x.date || '') >= mStart) { const k = DB.normKey(x.item); if (!k) return; (medBy[k] || (medBy[k] = { name: x.item, net: 0 })).net += N(x.net); } });
  const topMeds = Object.values(medBy).sort((a, b) => b.net - a.net).slice(0, 6), medMax = topMeds.length ? topMeds[0].net : 1;
  $('page').innerHTML = `
    ${ready ? `<div class="note ok">📥 ${ready} bill${ready > 1 ? 's are' : ' is'} read and waiting for your check. <a href="#/scan">Review now</a></div>` : ''}
    ${(() => { const c = (window.Credit && Credit.custDueSummary) ? Credit.custDueSummary() : null; return c && c.total > 0.5 ? `<div class="note ${c.overdue ? 'warn' : ''}">📒 ${money(c.total)} due from ${c.count} customer${c.count > 1 ? 's' : ''}${c.overdue ? ` · <b>${c.overdue} overdue</b>` : ''}. <a href="#/credit?t=cust">Open Credit Book</a></div>` : ''; })()}
    <div class="kpis">
      <div class="kpi"><span>Stock value</span><b>${money(val)}</b><small>${inStock.length.toLocaleString('en-IN')} batches in stock</small></div>
      <div class="kpi"><span>Sales today</span><b>${money(salesT.reduce((a, x) => a + N(x.total), 0))}</b><small>${salesT.length} invoice(s) · month ${money(salesM.reduce((a, x) => a + N(x.total), 0))}</small></div>
      <div class="kpi"><span>Purchases this month</span><b>${money(bm.reduce((a, b) => a + b.total, 0))}</b><small>${bm.length} bills</small></div>
      <div class="kpi ${soon.length ? 'warn' : ''}"><span>Expiring in 3 months</span><b>${soon.length}</b><small>${money(soon.reduce((a, s) => a + s.value, 0))} of stock</small></div>
      <div class="kpi ${expired.length ? 'bad' : ''}"><span>Already expired, in stock</span><b>${expired.length}</b><small>${money(expired.reduce((a, s) => a + s.value, 0))}</small></div>
      ${neg.length ? `<div class="kpi bad"><span>Negative stock</span><b>${neg.length}</b><small>sold more than purchased</small></div>` : ''}
    </div>
    <div class="note" style="margin-top:-6px">Stock value <b>${money(val)}</b> = Purchases ${money(purchVal)} − Sold ${money(soldVal)}${adjVal ? (adjVal > 0 ? ' + ' : ' − ') + 'Stock adjustments ' + money(Math.abs(adjVal)) : ''}${neg.length ? ' · negative stock not counted' : ''}</div>
    <div class="grid2">
      <div class="card"><h2>Latest bills <a class="sub" href="#/purchases">All bills →</a></h2>${table('dbl', [
        { h: 'Date', f: b => esc(DB.showDate(b.date)) }, { h: 'Distributor', f: b => esc(b.distributor) }, { h: 'Invoice', f: b => esc(b.invoiceNo) }, { h: 'Value', n: 1, f: b => money(b.total) }],
        DB.bills().slice(0, 8), { click: 1, limit: 8 })}</div>
      <div class="card"><h2>Purchases this month — by distributor</h2>${top.length ? top.map(([d, v]) => `<div style="margin-bottom:10px"><div class="row-flex small"><span class="grow">${esc(d)}</span><b>${money(v)}</b></div><div class="bar-h"><i style="width:${(100 * v / mx).toFixed(1)}%"></i></div></div>`).join('') : '<div class="empty">No bills this month yet.</div>'}</div>
    </div>
    <div class="grid2">
      ${chartCard('Sales — last 14 days', ' <a class="sub" href="#/sales">All sales →</a>', sDay)}
      ${chartCard('Purchases — last 14 days', ' <a class="sub" href="#/purchases">All bills →</a>', pDay)}
    </div>
    <div class="grid2">
      ${chartCard('Sales — by month', '', sMon)}
      ${chartCard('Purchases — by month', '', pMon)}
    </div>
    <div class="card"><h2>Top-selling medicines <span class="sub">this month</span></h2>${topMeds.length ? topMeds.map(m => `<div style="margin-bottom:10px"><div class="row-flex small"><span class="grow">${esc(m.name)}</span><b>${money(m.net)}</b></div><div class="bar-h"><i style="width:${(100 * m.net / medMax).toFixed(1)}%"></i></div></div>`).join('') : '<div class="empty">No sales this month yet.</div>'}</div>
    <div class="card"><h2>Expiring soon (in stock) <a class="sub" href="#/expiry">Expiry Search →</a></h2>${table('dexp', [
      { h: 'Medicine', f: s => esc(s.name) }, { h: 'Batch', f: s => esc(s.batch) }, { h: 'Expiry', f: s => `<span class="pill ${s.exp < ym ? 'bad' : 'warn'}">${DB.expShow(s.exp)}</span>` },
      { h: 'In stock', n: 1, f: s => qty(s.rem) }, { h: 'Value', n: 1, f: s => money(s.value) }],
      expRows, { limit: 10, empty: 'Nothing expires in the next 3 months.' })}</div>`;
  wireTable('dbl', DB.bills().slice(0, 8), b => showBill(b.key));
  wireTable('dexp', expRows, null, () => PAGES.dashboard());
};

/* ================= SCAN BILLS (inbox) ================= */
let READING = false;
/* neutral name shown to shops — the reading engine is never revealed */
function aiName() { return 'the bill reader'; }
/* True when bills can actually be read now. In managed (central) mode the shop
   must also have scanning switched on in its signed licence; in direct-key mode
   a key is enough. */
function scanReady() {
  if (!AI.anyAIKey()) return false;
  if (AI.managed()) return !!(window.License && License.canScan && License.canScan());
  return true;
}
/* The note to show when scanning can't run — tells an un-entitled shop apart
   from one where reading simply isn't set up. */
function scanBlockedMsg() {
  if (AI.managed() && AI.anyAIKey() && !(window.License && License.canScan && License.canScan()))
    return 'Automatic bill reading is not included in this shop’s plan. You can still upload or type bills in. To switch on reading, contact your provider.';
  return 'Automatic reading is not switched on yet. You can still upload or scan bills and type them in; they will be read automatically once it is enabled.';
}
PAGES.scan = () => {
  if (!scanOK()) {   // standard (non-scan) plan: the whole scanning feature is locked
    setTop('Scan bills', '');
    $('page').innerHTML = `<div class="card" style="max-width:520px;margin:18px auto;text-align:center">
      <div style="font-size:42px">📷</div>
      <h2 style="margin:6px 0">Bill scanning is a premium feature</h2>
      <p class="muted">Reading bills automatically — upload a PDF, pull from a Google Drive folder, or snap a photo and it types the whole bill for you — is part of the <b>scanning plan</b>.</p>
      <p class="muted small">Your shop is on the standard plan. You can still record bills yourself in <a href="#/bill">Purchase Entry</a>.</p>
      <div style="margin-top:14px"><button class="btn pri" onclick="License.renewDialog({upgrade:1})">✨ Upgrade to scanning</button></div>
    </div>`;
    return;
  }
  setTop('Scan bills', `<button class="btn" id="readAll">✨ <span class="lbl">Read all new</span></button>`);
  const hasKey = scanReady(), prov = AI.activeProvider(), hasDrive = !!(DB.getSetting('driveClientId') && DB.getSetting('driveFolder'));
  const q = DB.D.inbox.slice().sort((a, b) => (b.added || 0) - (a.added || 0));
  const st = x => ({ new: '<span class="pill">New</span>', reading: '<span class="pill info"><span class="spin"></span> Reading…</span>', ready: '<span class="pill ok">Ready to check</span>',
    saved: '<span class="pill">Saved</span>', error: '<span class="pill bad">Error</span>', skipped: '<span class="pill">Skipped</span>' }[x.status] || '');
  $('page').innerHTML = `
    ${hasKey ? '' : `<div class="note warn">${scanBlockedMsg()}</div>`}
    <div class="sources">
      <div class="src" id="sDrive"><div class="big">🗂️</div><b>Google Drive folder</b><span class="muted small">${hasDrive ? 'Check the bills folder for new images' : 'Connect a folder in Settings'}</span></div>
      <div class="src" id="sUp"><div class="big">⬆</div><b>Upload images / PDF</b><span class="muted small">One file per bill, or pages of one bill</span></div>
      <div class="src" id="sCam"><div class="big">📷</div><b>Scan bill (camera)</b><span class="muted small">Reads it and files under the distributor</span></div>
    </div>
    <div class="card queue"><h2>Bills <span class="sub">${q.filter(x => x.status === 'ready').length} ready · ${q.filter(x => x.status === 'new' || x.status === 'error').length} to read</span></h2>
      ${q.length ? q.slice(0, LIMIT.q || 60).map(x => `<div class="qi" data-id="${esc(x.fileId)}">
        <div class="thumb" data-thumb="${esc(x.imageId || '')}">${x.mime === 'application/pdf' ? '📄' : '🧾'}</div>
        <div class="meta"><b>${esc(x.result ? (x.result.distributorMatch ? x.result.distributorMatch.name : x.result.distributorRaw || x.name) : x.name)}</b>
          <span class="muted small">${x.result ? 'Invoice ' + esc(x.result.invoiceNo || '?') + ' · ' + x.result.lines.length + ' items · ' + money(x.result.lines.reduce((a, l) => a + N(l.net), 0)) + ' · ' : ''}${esc(x.source === 'drive' ? 'Drive' : 'Uploaded')} · ${new Date(x.added || Date.now()).toLocaleDateString('en-IN')}</span>
          ${x.error ? `<div class="small neg">${esc(x.error)}</div>` : ''}</div>
        <div class="row-flex">${st(x)}
          ${x.status === 'ready' ? `<button class="btn sm pri" data-act="review">Check &amp; save</button>` : ''}
          ${['new', 'error'].includes(x.status) ? `<button class="btn sm" data-act="read">✨ Read</button><button class="btn sm" data-act="manual">Type it</button>` : ''}
          <button class="btn sm" data-act="menu" title="More">⋯</button></div></div>`).join('') : '<div class="empty">No bills yet. Add bill photos from Google Drive, upload them, or take a photo.</div>'}
    </div>
    <p class="muted small">Nothing is saved to stock until you press <b>Save bill</b>.</p>`;
  document.querySelectorAll('[data-thumb]').forEach(async el => { const id = el.dataset.thumb; if (!id) return; const im = await DB.getImage(id); if (im && /^image\//.test(im.blob.type)) el.outerHTML = `<img class="thumb" src="${URL.createObjectURL(im.blob)}" alt="">`; });
  $('sDrive').onclick = () => hasDrive ? checkDrive(true) : go('settings', { s: 'drive' });
  $('sUp').onclick = () => addUploads(false);
  $('sCam').onclick = () => scanBillNow();
  $('readAll').onclick = readAllNew;
  document.querySelectorAll('.qi [data-act]').forEach(b => b.onclick = () => queueAction(b.closest('.qi').dataset.id, b.dataset.act));
  if (hasDrive && !PAGES.scan._checked) { PAGES.scan._checked = true; checkDrive(false); }
};
/* One-tap: open the camera, read the bill with Gemini, and jump straight to the
   review filed under the matched distributor. */
async function scanBillNow() {
  if (!scanOK()) { toast('Bill scanning is part of the scanning plan. Open Scan bills to upgrade.', 4000); return go('scan'); }
  if (!License.guardWrite()) return;
  let blob = null;
  if (window.Scanner && Scanner.available()) {
    const r = await Scanner.open();              // in-app scanner (live preview, guide, enhance)
    if (r === null) return;                       // cancelled
    if (r && !r.error) blob = r;                   // got a photo
  }
  if (!blob) { const files = await pickFile('image/*', false, true); if (!files.length) return; blob = files[0]; }   // fallback: device camera
  const id = 'up-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  const img = await DB.putImage(id, blob, blob.name || 'Bill photo');
  const entry = { fileId: id, name: blob.name || 'Bill photo', source: 'upload', mime: blob.type || 'image/jpeg', imageId: img, pages: [img], status: 'new', added: Date.now() };
  await DB.putMany('inbox', [entry]);
  if (!scanReady()) { toast('Photo saved. ' + (AI.managed() && AI.anyAIKey() ? 'Automatic reading is not included in this shop’s plan — open it from Scan bills and type it in.' : 'Automatic reading is not switched on yet — open it from Scan bills and type it in.'), 5000); return go('scan'); }
  modal('<h3><span class="spin"></span> Reading the bill…</h3><p class="muted small">' + esc(aiName()) + ' is reading every line and matching the distributor. This takes a few seconds.</p>');
  let r; try { r = await readOne(entry); } catch (e) { r = { status: 'error', error: e.message }; }
  closeModal();
  if (r && r.status === 'ready') return go('bill', { inbox: id });      // review → Save files it under the distributor
  toast((r && r.error) || 'Could not read the bill. Try a clearer, flat, well-lit photo.', 6000);
  go('scan');
}
async function addUploads(camera) {
  const files = await pickFile('image/*,application/pdf', !camera, camera);
  if (!files.length) return;
  let asOne = false;
  if (files.length > 1) asOne = await ask('Several files', files.length + ' files selected.\n\nAre they pages of ONE bill? (Cancel = each file is a separate bill)', 'Yes, one bill');
  const groups = asOne ? [files] : files.map(f => [f]);
  const rows = [];
  for (const g of groups) {
    const id = 'up-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    const ids = [];
    for (let i = 0; i < g.length; i++) { ids.push(await DB.putImage(id + (i ? '-p' + i : ''), g[i], g[i].name)); }
    rows.push({ fileId: id, name: g.map(f => f.name).join(' + '), source: 'upload', mime: g[0].type, imageId: ids[0], pages: ids, status: 'new', added: Date.now() });
  }
  await DB.putMany('inbox', rows);
  render();
  if (scanReady() && await ask('Read now?', 'Read ' + rows.length + ' bill' + (rows.length > 1 ? 's' : '') + ' with ' + aiName() + ' now?', 'Read now')) readAllNew();
}
async function checkDrive(interactive) {
  try {
    if (interactive) toast('Checking Google Drive…');
    const files = await AI.driveList();
    const known = new Set(DB.D.inbox.map(x => x.fileId));
    const fresh = files.filter(f => !known.has(f.id)).map(f => ({ fileId: f.id, name: f.name, source: 'drive', mime: f.mimeType, status: 'new', added: Date.parse(f.createdTime) || Date.now() }));
    if (fresh.length) { await DB.putMany('inbox', fresh); toast(fresh.length + ' new bill' + (fresh.length > 1 ? 's' : '') + ' found in Drive'); render();
      if (DB.getSetting('autoRead') && scanReady()) readAllNew(); }
    else if (interactive) toast('No new bills in the Drive folder');
  } catch (e) { if (interactive) toast(e.message, 5000); }
}
async function blobsFor(x) {
  if (x.source === 'drive' && !x.imageId) {
    const b = await AI.driveFile(x.fileId);
    const blob = b.type ? b : new Blob([b], { type: x.mime });
    x.imageId = await DB.putImage(x.fileId, blob, x.name); x.pages = [x.imageId];
    await DB.putMany('inbox', [x]);
  }
  const out = [];
  for (const id of x.pages || [x.imageId]) { const im = await DB.getImage(id); if (im) out.push(im.blob); }
  if (!out.length) throw new Error('The bill image is missing.');
  return out;
}
async function readOne(x) {
  if (!scanReady()) { toast(AI.managed() && AI.anyAIKey() ? 'Automatic reading is not included in this shop’s plan — use “Type it”.' : 'Automatic reading is not switched on yet — use “Type it”.'); return x; }
  x.status = 'reading'; x.error = ''; await DB.putMany('inbox', [x]); if (route().page === 'scan') render();
  try {
    x.result = await AI.readAuto(await blobsFor(x));
    x.status = x.result.lines.length ? 'ready' : 'error';
    if (!x.result.lines.length) x.error = 'No medicine lines found. Try a clearer photo, or type it.';
  } catch (e) { x.status = 'error'; x.error = e.message; }
  await DB.putMany('inbox', [x]);
  if (route().page === 'scan') render(); else renderNav();
  return x;
}
async function readAllNew() {
  if (READING) return toast('Already reading…');
  if (!scanReady()) { return toast(AI.managed() && AI.anyAIKey() ? 'Automatic reading is not included in this shop’s plan' : 'Automatic reading is not switched on yet'); }
  const list = DB.D.inbox.filter(x => x.status === 'new' || x.status === 'error');
  if (!list.length) return toast('No new bills to read');
  READING = true;
  try {
    for (let i = 0; i < list.length; i++) {
      toast('Reading bill ' + (i + 1) + ' of ' + list.length + '…', 60000);
      const r = await readOne(list[i]);
      if (r.status === 'error' && /limit/i.test(r.error)) break;
      if (i < list.length - 1) await new Promise(r => setTimeout(r, 4500));   // free tier: stay under the per-minute limit
    }
  } finally { READING = false; toast('Done reading'); }
}
async function queueAction(id, act) {
  const x = DB.D.inbox.find(i => i.fileId === id); if (!x) return;
  if (act === 'read') { if (!scanReady()) { return toast(AI.managed() && AI.anyAIKey() ? 'Automatic reading is not included in this shop’s plan — use “Type it”.' : 'Automatic reading is not switched on yet — use “Type it”.'); } return readOne(x); }
  if (act === 'review' || act === 'manual') { try { if (act === 'manual') await blobsFor(x); } catch (e) { return toast(e.message); } return go('bill', { inbox: id }); }
  if (act === 'menu') {
    modal(`<h3>${esc(x.name)} <button class="btn sm x" onclick="closeModal()">✕</button></h3><div class="row-flex">
      ${x.imageId ? '<button class="btn" id="qView">View image</button>' : ''}
      ${x.status !== 'saved' ? '<button class="btn" id="qRe">✨ Read again</button><button class="btn" id="qSkip">Skip (not a bill)</button>' : ''}
      ${x.status === 'skipped' ? '<button class="btn" id="qUn">Move back to new</button>' : ''}
      <button class="btn bad" id="qDel">Remove from list</button></div>
      <p class="muted small">Removing only clears it from this list. A Drive file stays in Drive${x.source === 'drive' ? ' and will not be picked up again' : ''}.</p>`);
    if ($('qView')) $('qView').onclick = async () => { const im = await DB.getImage(x.imageId); if (im) window.open(URL.createObjectURL(im.blob), '_blank'); };
    if ($('qRe')) $('qRe').onclick = () => { closeModal(); readOne(x); };
    if ($('qSkip')) $('qSkip').onclick = async () => { x.status = 'skipped'; await DB.putMany('inbox', [x]); closeModal(); render(); };
    if ($('qUn')) $('qUn').onclick = async () => { x.status = 'new'; await DB.putMany('inbox', [x]); closeModal(); render(); };
    $('qDel').onclick = async () => {
      if (x.source === 'drive') { x.status = 'skipped'; x.hidden = true; await DB.putMany('inbox', [x]); }
      else { await DB.delMany('inbox', [x.fileId]); for (const p of x.pages || []) if (!DB.D.purchases.some(l => l.imageId === p)) await DB.delImage(p); }
      closeModal(); render();
    };
  }
}

/* ================= BILL ENTRY ================= */
const COLS = [['item', 'Item Name', 'wide'], ['mfg', 'Mfg', 'half'], ['hsn', 'HSN Code', 'half'], ['batch', 'Batch No', 'half'], ['exp', 'Exp Date', ''], ['qty', 'Quantity', '', 1],
  ['free', 'Free Qty', '', 1], ['mrp', 'MRP', '', 1], ['rate', 'Rate', '', 1], ['disc', 'Disc %', '', 1], ['cgst', 'CGST %', '', 1], ['sgst', 'SGST %', '', 1]];
const COLW = { item: 230, mfg: 90, hsn: 96, batch: 110, exp: 64, qty: 60, free: 56, mrp: 76, rate: 76, disc: 56, cgst: 58, sgst: 58 };
let BE = null;
const blankLine = () => ({ item: '', mfg: '', hsn: '', batch: '', exp: '', qty: '', free: '', mrp: '', rate: '', disc: '', cgst: '', sgst: '', igst: '', net: 0 });
function saveDraft() { clearTimeout(saveDraft._h); saveDraft._h = setTimeout(() => DB.setSetting('billDraft', BE), 600); }

PAGES.bill = async q => {
  const inboxId = q.get('inbox'), editKey = q.get('edit');
  if (inboxId) {
    const x = DB.D.inbox.find(i => i.fileId === inboxId);
    if (!x) return go('scan');
    const r = x.result || { lines: [] };
    const m = r.distributorMatch;
    const scanParty = { gstin: r.gstin || '', address: r.address || '', phone: r.phone || '', licence: r.licence || '' };
    BE = { distributor: m ? m.name : (r.distributorRaw || '').toUpperCase(), distMatch: m, distRaw: r.distributorRaw, scanParty, newParty: m ? null : (r.distributorRaw ? scanParty : null),
      invoiceNo: r.invoiceNo || '', billDate: r.billDate || DB.todayISO(), billTotal: r.billTotal || 0, lines: r.lines.length ? r.lines.map(l => ({ ...l })) : [blankLine()],
      inboxId, imageId: x.imageId, pages: x.pages || [x.imageId], fromAI: !!x.result };
  } else if (editKey) {
    const b = DB.bills().find(b => b.key === editKey);
    if (!b) return go('purchases');
    BE = { distributor: b.distributor, invoiceNo: b.invoiceNo, billDate: b.date || DB.todayISO(), lines: b.lines.map(l => ({ ...l })), editKey, editIds: b.lines.map(l => l.id),
      imageId: b.lines.find(l => l.imageId) ? b.lines.find(l => l.imageId).imageId : null };
    BE.pages = BE.imageId ? [BE.imageId] : [];
  } else if (!BE || BE.inboxId || BE.editKey) {
    BE = DB.getSetting('billDraft', null);
    if (!BE || BE.inboxId || BE.editKey) BE = { distributor: '', invoiceNo: '', billDate: DB.todayISO(), lines: [blankLine()], pages: [] };
  }
  drawBill();
};

function drawBill() {
  setTop(BE.editKey ? 'Edit bill' : 'Purchase Entry', `${BE.pages && BE.pages.filter(Boolean).length ? `<button class="btn" id="beImgT">🧾 <span class="lbl">${BE.hideImg ? 'Show' : 'Hide'} bill</span></button>` : ''}<button class="btn" id="beClear">Clear</button><button class="btn pri" id="beSave">💾 Save bill</button>`);
  const hasImg = BE.pages && BE.pages.filter(Boolean).length && !BE.hideImg;
  const names = DB.D.parties.map(p => p.name).sort();
  let notes = '';
  if (BE.fromAI) {
    const qfix = BE.lines.filter(l => l.autofix === 'qty').length, gfix = BE.lines.filter(l => l.autofix === 'gst').length;
    notes += `<div class="note">✨ Read from the bill and checked against it. Each line shows <b>✓</b> when its Rate × Qty matches the printed amount, or <b>⚠</b> when it doesn't — fix the ⚠ lines against the image on the right, then press <b>Save bill</b>.</div>`;
    if (qfix) notes += `<div class="note ok">✓ Corrected the <b>Quantity</b> on ${qfix} line(s) that was read with a wrong decimal (e.g. 50 → 5) so it matches the printed amount. Please confirm against the bill.</div>`;
    if (gfix) notes += `<div class="note ok">✓ Adjusted the GST slab on ${gfix} line(s) so they tally with the printed amount.</div>`;
  }
  if (BE.distMatch && BE.distMatch.guess) notes += `<div class="note warn">Distributor matched by a similar name: bill says “${esc(BE.distRaw)}”. Check it is right.</div>`;
  if (BE.newParty && !DB.D.parties.some(p => DB.normKey(p.name) === DB.normKey(BE.distributor))) notes += `<div class="note warn">“${esc(BE.distributor)}” is a new distributor. It will be added to Party Details when you save${BE.newParty.gstin ? ' (GSTIN ' + esc(BE.newParty.gstin) + ')' : ''}.</div>`;
  // Inter-state supplier → the tax is IGST. Show it so the user isn't surprised the GST head changes on save.
  {
    const shopSt = String(DB.getSetting('shopGstin', '') || '').replace(/\s/g, '').slice(0, 2);
    const dp = DB.D.parties.find(p => DB.normKey(p.name) === DB.normKey(BE.distributor));
    const dSt = String((dp && dp.gstin) || (BE.newParty && BE.newParty.gstin) || (BE.scanParty && BE.scanParty.gstin) || '').toUpperCase().slice(0, 2);
    if (/^\d{2}$/.test(shopSt) && /^\d{2}$/.test(dSt) && shopSt !== dSt) notes += `<div class="note">🌐 Inter-state supplier (state ${esc(dSt)} ≠ your ${esc(shopSt)}). This bill's tax will be recorded as <b>IGST</b> for your returns. The total and net stay the same.</div>`;
  }
  $('page').innerHTML = `${notes}
  <div class="be ${hasImg ? '' : 'noimg'}">
    <div>
      <div class="card"><div class="fields">
        <div><label class="l">Distributor Name *</label><input class="f" id="beDist" list="distList" value="${esc(BE.distributor)}" autocomplete="off" placeholder="Type or choose"><datalist id="distList">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist></div>
        <div><label class="l">Invoice No *</label><input class="f" id="beInv" value="${esc(BE.invoiceNo)}" autocomplete="off"></div>
        <div><label class="l">Bill Date *</label><input class="f" type="date" id="beDate" value="${esc(BE.billDate)}"></div>
      </div><div id="beDup" class="small neg" style="margin-top:6px"></div></div>
      <div class="card" style="padding:10px">
        <div id="beVerify" hidden></div>
        <div class="tw lines-w"><table class="t lines"><thead><tr><th>Sr</th>${COLS.map(c => `<th class="${c[3] ? 'n' : ''}" style="min-width:${COLW[c[0]] || 64}px">${c[1]}</th>`).join('')}<th class="n" style="min-width:96px">Net Amount</th><th></th></tr></thead>
        <tbody id="beBody"></tbody></table></div>
        <datalist id="itemList">${DB.itemNames().map(n => `<option value="${esc(n)}">`).join('')}</datalist>
        <div class="row-flex" style="margin-top:10px"><button class="btn sm" id="beAdd">+ Add line</button><span class="grow"></span></div>
        <div class="totbar" id="beTot"></div>
      </div>
    </div>
    ${hasImg ? `<div class="imgpane"><div class="bar"><b>Bill image</b><span class="grow"></span><button class="btn sm" data-z="-1">−</button><button class="btn sm" data-z="1">+</button><button class="btn sm" id="beOpen">Open</button></div><div class="view" id="beImg"></div></div>` : ''}
  </div>`;
  drawLines();
  if (hasImg) showImages();
  $('beDist').oninput = e => { BE.distributor = e.target.value.toUpperCase(); dupCheck(); saveDraft(); };
  $('beDist').onchange = e => { e.target.value = BE.distributor = DB.normKey(e.target.value); dupCheck(); saveDraft(); };
  $('beInv').oninput = e => { BE.invoiceNo = e.target.value.trim(); dupCheck(); saveDraft(); };
  $('beDate').onchange = e => { BE.billDate = e.target.value; saveDraft(); };
  $('beAdd').onclick = () => { BE.lines.push(blankLine()); drawLines(); const r = $('beBody').querySelectorAll('tr.ln'); r[r.length - 1].querySelector('input').focus(); };
  $('beSave').onclick = saveBill;
  if ($('beImgT')) $('beImgT').onclick = () => { BE.hideImg = !BE.hideImg; drawBill(); };
  $('beClear').onclick = async () => { if (await ask('Clear bill', 'Clear this bill entry? Nothing is saved.', 'Clear', true)) { BE = { distributor: '', invoiceNo: '', billDate: DB.todayISO(), lines: [blankLine()], pages: [] }; DB.setSetting('billDraft', null); go('bill'); drawBill(); } };
  dupCheck();
}
let ZOOM = 1;
async function showImages() {
  const v = $('beImg'); v.innerHTML = '';
  for (const id of BE.pages.filter(Boolean)) {
    const im = await DB.getImage(id); if (!im) continue;
    const u = URL.createObjectURL(im.blob);
    v.insertAdjacentHTML('beforeend', im.blob.type === 'application/pdf' ? `<iframe src="${u}"></iframe>` : `<img src="${u}" alt="Bill" style="width:${ZOOM * 100}%">`);
  }
  document.querySelectorAll('[data-z]').forEach(b => b.onclick = () => { ZOOM = Math.max(1, Math.min(4, ZOOM + (+b.dataset.z) * .5)); v.querySelectorAll('img').forEach(i => i.style.width = ZOOM * 100 + '%'); });
  $('beOpen').onclick = () => { const i = v.querySelector('img,iframe'); if (i) window.open(i.src, '_blank'); };
}
/* Verify a scanned line against the amount printed on the bill.
   'ok'  = Qty×Rate×Disc×GST reproduces the printed amount — trustworthy.
   'off' = it does not; we back-solve the Rate that WOULD reconcile so the user can
           check that one cell against the image. We never change it silently.
   'na'  = nothing to check (manual line, or no printed amount / qty / rate). */
function verifyLine(l) {
  const amt = N(l.billAmount), q = N(l.qty), rate = N(l.rate), f = (1 - N(l.disc) / 100) * (1 + (N(l.cgst) + N(l.sgst)) / 100);
  if (!(amt > 0) || !(q > 0) || !(rate > 0)) return { st: 'na' };
  const computed = DB.r2x(q * rate * f);
  if (Math.abs(computed - amt) <= Math.max(1, amt * 0.015)) return { st: 'ok', amt };
  // Which cell is wrong? A clean x10/x100 off usually means a Quantity decimal was misread (5.0 -> 50).
  let fix = null;
  for (const k of [0.1, 0.01, 10, 100]) {
    const q2 = DB.r2(q * k);
    if (q2 >= 0.1 && Math.abs(q2 * rate * f - amt) <= Math.max(1, amt * 0.015)) { fix = { field: 'qty', val: q2 }; break; }
  }
  if (!fix && q * f > 0) fix = { field: 'rate', val: DB.r2(amt / (q * f)) };
  return { st: 'off', amt, computed, fix };
}
function vBadge(l) {
  const st = (l.item ? verifyLine(l) : { st: 'na' }).st;
  return st === 'ok' ? '<span class="vbadge ok" title="Matches the amount printed on the bill">✓</span>'
    : st === 'off' ? '<span class="vbadge bad" title="Does not match the printed amount — check Rate/Qty">⚠</span>' : '';
}
function lineIssues(l) {
  const out = [];
  if (l.suggest && l.suggest !== l.item) out.push(`Stock has “${esc(l.suggest)}”. <button data-sug="1">Use that name</button>`);
  const vf = verifyLine(l);
  if (vf.st === 'off') {
    let m = `Line math = ${money(vf.computed)} but the bill prints <b>${money(vf.amt)}</b> (kept at the printed amount).`;
    const fx = vf.fix;
    if (fx && fx.field === 'qty' && Math.abs(fx.val - N(l.qty)) > 0.001) m += ` Looks like the <b>Quantity</b> was read with a wrong decimal — on the bill it should be <b>${qty0(fx.val)}</b>: <button data-setqty="${fx.val}">Set Qty ${qty0(fx.val)}</button>`;
    else if (fx && fx.field === 'rate' && Math.abs(fx.val - N(l.rate)) > 0.01) m += ` Check the <b>Rate</b> or <b>Qty</b> cell. If the bill shows Rate <b>₹${fx.val.toFixed(2)}</b>: <button data-setrate="${fx.val}">Set Rate ₹${fx.val.toFixed(2)}</button>`;
    else m += ` Check the <b>Rate</b> or <b>Qty</b> cell against the image.`;
    out.push(m);
  }
  if (l.item && N(l.mrp) && N(l.rate) && N(l.rate) > N(l.mrp)) out.push('Rate is higher than MRP — check these cells.');
  return out;
}
/* HTML for one bill line (row + its hint row). Also stamps l.h1 for saving/reports. */
function lineRowHtml(l, i) {
  const iss = l.item ? lineIssues(l) : [];
  const h1 = l.item ? (window.H1 && H1.detect(l.item)) : null;
  l.h1 = !!h1;
  const hint = [
    iss.length ? '⚠ ' + iss.join(' · ') : '',
    h1 ? `<span class="h1note">⚠ <b>Schedule H1 drug</b> — sell only on a prescription you keep, and record it in the H1 register.</span> <button class="h1btn" data-h1off="${i}">Mark not H1</button>` : '',
  ].filter(Boolean).join('<br>');
  return `<tr class="ln ${iss.length ? 'flag' : ''} ${h1 ? 'h1row' : ''}" data-i="${i}"><td class="sr">${i + 1}</td>${COLS.map(c => {
    const miss = l.item && ((c[0] === 'batch' || c[0] === 'exp') && !String(l[c[0]] || '').trim() || (c[0] === 'mrp' && !N(l.mrp)) || (c[0] === 'qty' && !N(l.qty) && !N(l.free)));
    const h1tag = c[0] === 'item' && l.item ? (h1 ? ' <span class="h1pill" title="Schedule H1 drug">H1</span>' : ` <button class="h1add" data-h1on="${i}" title="Mark this as a Schedule H1 drug">+H1</button>`) : '';
    return `<td class="${c[2]}" data-l="${c[1]}"><input data-k="${c[0]}" class="${c[3] ? 'num' : ''} ${miss ? 'missing' : ''}" ${c[3] ? 'inputmode="decimal"' : ''} ${c[0] === 'item' ? 'list="itemList"' : ''} value="${esc(l[c[0]] === 0 && c[0] !== 'qty' ? '' : l[c[0]])}" autocomplete="off">${h1tag}</td>`;
  }).join('')}<td class="netc half" data-l="Net Amount">${vBadge(l)}${money(l.net)}</td><td data-l=""><button class="btn sm" data-del="${i}" title="Delete line">✕</button></td></tr>` +
    (hint ? `<tr class="hint"><td colspan="${COLS.length + 3}"><div class="linehint">${hint}</div></td></tr>` : '');
}
function drawLines() {
  $('beBody').innerHTML = BE.lines.map((l, i) => lineRowHtml(l, i)).join('');
  const body = $('beBody');
  body.querySelectorAll('input').forEach(inp => {
    inp.oninput = () => lineInput(inp, false);
    inp.onchange = () => lineInput(inp, true);
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); const all = [...body.querySelectorAll('input')], k = all.indexOf(inp); if (k === all.length - 1) { BE.lines.push(blankLine()); drawLines(); body.querySelectorAll('tr.ln')[BE.lines.length - 1].querySelector('input').focus(); } else all[k + 1].focus(); } };
  });
  body.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { BE.lines.splice(+b.dataset.del, 1); if (!BE.lines.length) BE.lines.push(blankLine()); drawLines(); saveDraft(); });
  wireHints();
  drawTotals();
}
function lineInput(inp, done) {
  const tr = inp.closest('tr'), i = +tr.dataset.i, l = BE.lines[i], k = inp.dataset.k;
  let v = inp.value;
  if (['item', 'batch', 'mfg'].includes(k)) v = v.toUpperCase();
  l[k] = v;
  if (done) {
    if (k === 'cgst' && String(l.sgst).trim() === '') l.sgst = l.cgst;          // same as the Excel sheet: CGST fills SGST
    if (k === 'item') { l.item = DB.normKey(v); delete l.suggest; autoFill(l); }
    if (k === 'exp') l.exp = DB.expNorm(v);
  }
  l.net = DB.calcNet(l);
  updateRow(i, done ? null : inp);
  drawTotals();
  saveDraft();
}
/* refresh one line in place (values filled by the app, Net Amount, warnings) without moving the cursor */
function updateRow(i, typing) {
  const tr = $('beBody').querySelector(`tr.ln[data-i="${i}"]`); if (!tr) return;
  const l = BE.lines[i];
  tr.querySelectorAll('input[data-k]').forEach(inp => {
    const k = inp.dataset.k, want = l[k] === 0 && k !== 'qty' ? '' : String(l[k] == null ? '' : l[k]);
    if (inp !== typing && inp.value !== want) inp.value = want;
    const miss = l.item && ((k === 'batch' || k === 'exp') && !String(l[k] || '').trim() || (k === 'mrp' && !N(l.mrp)) || (k === 'qty' && !N(l.qty) && !N(l.free)));
    inp.classList.toggle('missing', !!miss);
  });
  tr.querySelector('.netc').innerHTML = vBadge(l) + money(l.net);
  const iss = l.item ? lineIssues(l) : [];
  const h1 = l.item ? (window.H1 && H1.detect(l.item)) : null; l.h1 = !!h1;
  tr.classList.toggle('flag', iss.length > 0);
  tr.classList.toggle('h1row', !!h1);
  const itemTd = tr.querySelector('td[data-l="Item Name"]');
  if (itemTd) { const old = itemTd.querySelector('.h1pill,.h1add'); if (old) old.remove();
    if (l.item) itemTd.insertAdjacentHTML('beforeend', h1 ? ' <span class="h1pill" title="Schedule H1 drug">H1</span>' : ` <button class="h1add" data-h1on="${i}" title="Mark this as a Schedule H1 drug">+H1</button>`); }
  const hint = [iss.length ? '⚠ ' + iss.join(' · ') : '', h1 ? `<span class="h1note">⚠ <b>Schedule H1 drug</b> — sell only on a prescription you keep, and record it in the H1 register.</span> <button class="h1btn" data-h1off="${i}">Mark not H1</button>` : ''].filter(Boolean).join('<br>');
  const nx = tr.nextElementSibling, hasHint = nx && nx.classList.contains('hint');
  if (hint) {
    const html = `<td colspan="${COLS.length + 3}"><div class="linehint">${hint}</div></td>`;
    if (hasHint) nx.innerHTML = html; else tr.insertAdjacentHTML('afterend', `<tr class="hint">${html}</tr>`);
    wireHints();
  } else if (hasHint) nx.remove();
}
function wireHints() {
  $('beBody').querySelectorAll('[data-sug]').forEach(b => b.onclick = () => { const tr = b.closest('tr').previousElementSibling, i = +tr.dataset.i, l = BE.lines[i]; l.item = l.suggest; delete l.suggest; autoFill(l); updateRow(i); drawTotals(); saveDraft(); });
  $('beBody').querySelectorAll('[data-setrate]').forEach(b => b.onclick = () => { const tr = b.closest('tr').previousElementSibling, i = +tr.dataset.i, l = BE.lines[i]; l.rate = +b.dataset.setrate; l.net = DB.calcNet(l); updateRow(i); drawTotals(); saveDraft(); });
  $('beBody').querySelectorAll('[data-setqty]').forEach(b => b.onclick = () => { const tr = b.closest('tr').previousElementSibling, i = +tr.dataset.i, l = BE.lines[i]; l.qty = +b.dataset.setqty; l.net = DB.calcNet(l); updateRow(i); drawTotals(); saveDraft(); });
  $('beBody').querySelectorAll('[data-h1on]').forEach(b => b.onclick = async () => { const i = +b.dataset.h1on; if (!BE.lines[i] || !BE.lines[i].item) return; await H1.setMark(BE.lines[i].item, true); updateRow(i); saveDraft(); });
  $('beBody').querySelectorAll('[data-h1off]').forEach(b => b.onclick = async () => { const i = +b.dataset.h1off; await H1.setMark(BE.lines[i].item, false); updateRow(i); saveDraft(); });
}
/* fills Mfg, HSN, CGST, SGST, MRP from an older bill of the same item (only empty cells), like the Excel sheet */
function autoFill(l) {
  const info = DB.itemInfo().get(DB.normKey(l.item)); if (!info) return;
  if (!String(l.mfg).trim()) l.mfg = info.mfg || '';
  if (!String(l.hsn).trim()) l.hsn = info.hsn || '';
  if (String(l.cgst).trim() === '') l.cgst = info.cgst == null ? '' : info.cgst;
  if (String(l.sgst).trim() === '') l.sgst = info.sgst == null ? '' : info.sgst;
  if (!N(l.mrp) && info.mrp) l.mrp = info.mrp;
  l.net = DB.calcNet(l);
}
function drawTotals() {
  const ls = BE.lines.filter(l => String(l.item).trim());
  const net = DB.r2(ls.reduce((a, l) => a + N(l.net), 0));
  const tot = BE.billTotal ? Math.abs(BE.billTotal - net) <= Math.max(2, net * 0.01) ? `<span class="pill ok">Matches bill total ${money(BE.billTotal)}</span>` : `<span class="pill warn">Bill total says ${money(BE.billTotal)} (difference ${money(BE.billTotal - net)})</span>` : '';
  $('beTot').innerHTML = `${tot}<span class="muted">${ls.length} item${ls.length === 1 ? '' : 's'}</span><span>Qty <b>${qty0(ls.reduce((a, l) => a + N(l.qty), 0))}</b></span><span>Free <b>${qty0(ls.reduce((a, l) => a + N(l.free), 0))}</b></span><span>Total <b>${money(net)}</b></span>`;
  const vel = $('beVerify');
  if (vel) {
    const chk = BE.fromAI ? ls.map(verifyLine) : [], can = chk.filter(v => v.st !== 'na').length, off = chk.filter(v => v.st === 'off').length;
    if (!BE.fromAI || !can) vel.hidden = true;
    else {
      vel.hidden = false;
      vel.className = 'vsum ' + (off ? 'warn' : 'ok');
      vel.innerHTML = off
        ? `⚠ <b>${off}</b> of ${can} line${can === 1 ? '' : 's'} don’t match the amount printed on the bill. They carry a ⚠ — check the <b>Rate</b> or <b>Qty</b> cell against the image (tap the line’s hint for the quick fix).`
        : `✓ All <b>${can}</b> line${can === 1 ? '' : 's'} match the amounts printed on the bill.`;
    }
  }
}
function dupCheck() {
  const el = $('beDup'); if (!el) return;
  const k = DB.normKey(BE.distributor) + '|' + DB.normKey(BE.invoiceNo);
  const b = BE.invoiceNo && DB.bills().find(b => b.key === k && b.key !== BE.editKey);
  el.innerHTML = b ? `Invoice ${esc(BE.invoiceNo)} of ${esc(BE.distributor)} is already saved (${esc(DB.showDate(b.date))}, ${money(b.total)}). <a href="#" id="seeDup">See it</a>` : '';
  if (b) $('seeDup').onclick = e => { e.preventDefault(); showBill(b.key); };
}
async function saveBill() {
  if (!License.guardWrite()) return;
  const dist = DB.normKey(BE.distributor), inv = String(BE.invoiceNo || '').trim();
  if (!dist) { toast('Choose the distributor first'); return $('beDist').focus(); }
  if (!inv) { toast('Type the Invoice No'); return $('beInv').focus(); }
  if (!BE.billDate) { toast('Type the Bill Date'); return $('beDate').focus(); }
  const ls = BE.lines.filter(l => String(l.item).trim());
  if (!ls.length) return toast('Type at least one item');
  for (let i = 0; i < BE.lines.length; i++) {
    const l = BE.lines[i]; if (!String(l.item).trim()) continue;
    if (N(l.qty) <= 0 && N(l.free) <= 0) { toast('Line ' + (i + 1) + ': type the Quantity'); return focusCell(i, 'qty'); }
    if (N(l.mrp) <= 0) { toast('Line ' + (i + 1) + ': type the MRP (needed for the sales invoice)'); return focusCell(i, 'mrp'); }
  }
  const miss = BE.lines.map((l, i) => String(l.item).trim() && (!String(l.batch).trim() || !String(l.exp).trim()) ? i + 1 : 0).filter(Boolean);
  if (miss.length && !await ask('Missing batch or expiry', 'Line(s) ' + miss.join(', ') + ' have no Batch No or Exp Date.\nSave anyway?', 'Save anyway')) return;
  const k = dist + '|' + DB.normKey(inv);
  if (DB.bills().some(b => b.key === k && b.key !== BE.editKey) && !await ask('Invoice already saved', 'Invoice ' + inv + ' is already saved for ' + dist + '.\nAdd these lines again?', 'Add again', true)) return;

  const sp = BE.scanParty || BE.newParty || {};
  const existingParty = DB.D.parties.find(p => DB.normKey(p.name) === dist);
  if (!existingParty) {
    await DB.putMany('parties', [{ name: dist, address: sp.address || '', gstin: (sp.gstin || '').toUpperCase(), pan: DB.panOf(sp.gstin), phone: sp.phone || '', licence: sp.licence || '' }]);
  } else if (BE.fromAI) {
    // scanned bill: fill in any detail the distributor is missing, especially GSTIN (so future scans auto-match by GSTIN)
    let ch = false;
    if (!existingParty.gstin && sp.gstin) { existingParty.gstin = sp.gstin.toUpperCase(); existingParty.pan = DB.panOf(sp.gstin); ch = true; }
    for (const f of ['address', 'phone', 'licence']) if (!existingParty[f] && sp[f]) { existingParty[f] = sp[f]; ch = true; }
    if (ch) await DB.putMany('parties', [existingParty]);
  }
  if (BE.editIds && BE.editIds.length) await DB.delMany('purchases', BE.editIds);
  // Inter-state? Compare the distributor's GSTIN state code with the shop's. If
  // they differ, the bill's tax is IGST, not CGST+SGST — reclassify so GSTR-3B
  // and ITC/2B show it under the right head. Same state (or unknown) stays intra.
  const shopState = String(DB.getSetting('shopGstin', '') || '').replace(/\s/g, '').slice(0, 2);
  const distGstin = String((sp.gstin) || (existingParty && existingParty.gstin) || '').toUpperCase();
  const distState = distGstin.slice(0, 2);
  const interState = /^\d{2}$/.test(shopState) && /^\d{2}$/.test(distState) && shopState !== distState;
  const rows = ls.map(l => {
    const c = N(l.cgst), s = N(l.sgst), i = N(l.igst), totalGst = c + s + i;
    const cgst = interState ? 0 : (i && !c && !s ? i / 2 : c);     // if a line only had IGST but bill is intra, split it
    const sgst = interState ? 0 : (i && !c && !s ? i / 2 : s);
    const igst = interState ? (totalGst || 0) : 0;
    const lineForNet = { ...l, cgst, sgst, igst };
    return {
      billDate: BE.billDate, invoiceNo: inv, distributor: dist, item: DB.normKey(l.item), mfg: String(l.mfg || '').toUpperCase().trim(), hsn: String(l.hsn || '').trim(),
      batch: String(l.batch || '').toUpperCase().trim(), exp: DB.expNorm(l.exp), qty: N(l.qty), free: N(l.free), mrp: N(l.mrp), rate: N(l.rate), disc: N(l.disc),
      cgst, sgst, igst, net: (N(l.net) || DB.calcNet(lineForNet)), h1: !!(window.H1 && H1.isH1(l.item)), imageId: (BE.pages && BE.pages[0]) || null, source: BE.fromAI ? 'ai' : 'manual', savedAt: new Date().toISOString(),
    };
  });
  await DB.putMany('purchases', rows);
  if (!DB.getSetting('keepImages', true)) { for (const id of (BE.pages || [])) if (id) await DB.delImage(id); }
  if (BE.inboxId) { const x = DB.D.inbox.find(i => i.fileId === BE.inboxId); if (x) { x.status = 'saved'; x.invoiceNo = inv; await DB.putMany('inbox', [x]); } }
  const next = BE.inboxId ? DB.D.inbox.find(x => x.status === 'ready') : null;
  BE = null; await DB.setSetting('billDraft', null);
  toast('Bill saved: ' + rows.length + ' item(s) of invoice ' + inv);
  if (next && await ask('Bill saved', 'Next bill is ready to check. Open it?', 'Open next')) return go('bill', { inbox: next.fileId });
  go('purchases');
}
function focusCell(i, k) { const el = $('beBody').querySelector(`tr[data-i="${i}"] input[data-k="${k}"]`); if (el) { el.focus(); el.scrollIntoView({ block: 'center' }); } }

/* ---------- one bill (popup) ---------- */
async function showBill(key) {
  const b = DB.bills().find(b => b.key === key); if (!b) return;
  modal(`<h3>${esc(b.distributor)} · ${esc(b.invoiceNo)} <button class="btn sm x" onclick="closeModal()">✕</button></h3>
    <div class="row-flex small muted" style="margin-bottom:10px"><span>Bill date ${esc(DB.showDate(b.date))}</span><span>${b.lines.length} items</span><span>Total <b style="color:var(--ink)">${money(b.total)}</b></span></div>
    ${table('bl', [{ h: 'Item Name', f: l => esc(l.item) }, { h: 'Mfg', f: l => esc(l.mfg) }, { h: 'Batch', f: l => esc(l.batch) }, { h: 'Exp', f: l => esc(l.exp) }, { h: 'Qty', n: 1, f: l => qty(l.qty) }, { h: 'Free', n: 1, f: l => qty(l.free) },
      { h: 'MRP', n: 1, f: l => N(l.mrp).toFixed(2) }, { h: 'Rate', n: 1, f: l => N(l.rate).toFixed(2) }, { h: 'Disc%', n: 1, f: l => qty(l.disc) }, { h: 'GST%', n: 1, f: l => qty(N(l.cgst) + N(l.sgst)) }, { h: 'Net', n: 1, f: l => money(l.net) }], b.lines, { limit: 500 })}
    <div class="row-flex" style="margin-top:14px">${b.image || b.lines.some(l => l.imageId) ? '<button class="btn" id="bImg">🧾 Bill image</button>' : ''}<span class="grow"></span>
      <button class="btn bad" id="bDel">Delete bill</button><button class="btn pri" id="bEdit">✎ Edit</button></div>`, true);
  $('bEdit').onclick = () => { closeModal(); go('bill', { edit: key }); };
  $('bDel').onclick = async () => { if (!License.guardWrite()) return; if (await ask('Delete bill', 'Delete invoice ' + b.invoiceNo + ' of ' + b.distributor + ' (' + b.lines.length + ' lines, ' + money(b.total) + ')?\nStock will be reduced.', 'Delete', true)) { await DB.delMany('purchases', b.lines.map(l => l.id)); toast('Bill deleted'); render(); } };
  if ($('bImg')) $('bImg').onclick = async () => { const id = (b.lines.find(l => l.imageId) || {}).imageId; const im = await DB.getImage(id); if (im) window.open(URL.createObjectURL(im.blob), '_blank'); else toast('Image not on this device'); };
}

/* ================= DISTRIBUTOR LEDGER (one sheet per distributor) ================= */
PAGES.ledger = q => {
  const parties = DB.partyStats().filter(p => p.bills);
  const sel = q.get('d') || (parties[0] && parties[0].name) || '';
  setTop('Distributor ledger', `<button class="btn" id="lgXls">⬇ <span class="lbl">Excel</span></button>`);
  const ls = DB.D.purchases.filter(l => DB.normKey(l.distributor) === DB.normKey(sel));
  const s = (q.get('s') || '');
  const rows = ls.filter(l => DB.matchWords(l.item + ' ' + l.invoiceNo + ' ' + l.batch, s)).sort((a, b) => (b.billDate || '').localeCompare(a.billDate || '') || String(a.invoiceNo).localeCompare(String(b.invoiceNo)));
  const p = parties.find(p => p.name === sel) || {};
  $('page').innerHTML = `<div class="card"><div class="fields">
      <div><label class="l">Distributor</label><select class="f" id="lgD">${parties.map(p => `<option ${p.name === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
      <div><label class="l">Search item, invoice or batch</label><input class="f" id="lgS" value="${esc(s)}" placeholder="e.g. dolo"></div></div>
      <div class="row-flex small muted" style="margin-top:10px"><span>${p.bills || 0} bills</span><span>Total purchase <b style="color:var(--ink)">${money(p.total)}</b></span>${p.gstin ? '<span>GSTIN ' + esc(p.gstin) + '</span>' : ''}</div></div>
    ${table('lg', [{ h: 'Bill Date', f: l => esc(DB.showDate(l.billDate)) }, { h: 'Invoice No', f: l => esc(l.invoiceNo) }, { h: 'Item Name', f: l => esc(l.item) }, { h: 'Mfg', f: l => esc(l.mfg) }, { h: 'HSN', f: l => esc(l.hsn) },
      { h: 'Batch No', f: l => esc(l.batch) }, { h: 'Exp', f: l => esc(l.exp) }, { h: 'Qty', n: 1, f: l => qty(l.qty) }, { h: 'Free', n: 1, f: l => qty(l.free) }, { h: 'MRP', n: 1, f: l => N(l.mrp).toFixed(2) },
      { h: 'Rate', n: 1, f: l => N(l.rate).toFixed(2) }, { h: 'Disc', n: 1, f: l => qty(l.disc) }, { h: 'CGST', n: 1, f: l => qty(l.cgst) }, { h: 'SGST', n: 1, f: l => qty(l.sgst) }, { h: 'Net Amount', n: 1, f: l => money(l.net) }],
      rows, { click: 1, foot: ['TOTAL', rows.length + ' lines', '', '', '', '', '', qty0(rows.reduce((a, l) => a + N(l.qty), 0)), qty0(rows.reduce((a, l) => a + N(l.free), 0)), '', '', '', '', '', money(rows.reduce((a, l) => a + N(l.net), 0))], empty: 'No lines.' })}`;
  $('lgD').onchange = e => go('ledger', { d: e.target.value });
  $('lgS').oninput = debounce(e => { history.replaceState(null, '', '#/ledger?' + new URLSearchParams({ d: sel, s: e.target.value })); LIMIT = {}; PAGES.ledger(route().q); $('lgS').focus(); $('lgS').setSelectionRange(99, 99); }, 250);
  $('lgXls').onclick = () => Importer.exportWorkbook();
  wireTable('lg', rows, l => showBill(DB.normKey(l.distributor) + '|' + DB.normKey(l.invoiceNo)), () => PAGES.ledger(route().q));
};
function debounce(f, ms) { let h; return e => { clearTimeout(h); h = setTimeout(() => f(e), ms); }; }

/* ================= PURCHASE DETAILS ================= */
PAGES.purchases = q => {
  const from = q.get('from') || '', to = q.get('to') || '', s = q.get('s') || '';
  setTop('Purchase Details', `<button class="btn pri" onclick="go('bill')">✎ <span class="lbl">New bill</span></button>`);
  const rows = DB.bills().filter(b => (!from || (b.date || '') >= from) && (!to || (b.date || '') <= to) && DB.matchWords(b.distributor + ' ' + b.invoiceNo, s));
  const total = rows.reduce((a, b) => a + b.total, 0);
  $('page').innerHTML = `<div class="card"><div class="fields">
      <div><label class="l">From date</label><input class="f" type="date" id="pF" value="${esc(from)}"></div><div><label class="l">To date</label><input class="f" type="date" id="pT" value="${esc(to)}"></div>
      <div><label class="l">Distributor or invoice</label><input class="f" id="pS" value="${esc(s)}"></div></div>
      <div class="chips" style="margin-top:10px">${[['This month', 0], ['Last month', 1], ['This year', 'y'], ['All', 'a']].map(([t, v]) => `<button class="chip" data-p="${v}">${t}</button>`).join('')}</div></div>
    <div class="note">${rows.length.toLocaleString('en-IN')} bill${rows.length === 1 ? '' : 's'}${from || to ? ' from ' + (DB.showDate(from) || 'start') + ' to ' + (DB.showDate(to) || 'today') : ''} · total ${money(total)}</div>
    ${table('pu', [{ h: 'Invoice Date', f: b => esc(DB.showDate(b.date)) }, { h: 'Distributor Name', f: b => esc(b.distributor) }, { h: 'Invoice No', f: b => esc(b.invoiceNo) }, { h: 'Items', n: 1, f: b => b.lines.length },
      { h: 'Total Bill Value', n: 1, f: b => money(b.total) }, { h: '', f: b => b.lines.some(l => l.source === 'ai') ? '<span class="pill info">✨ Auto</span>' : '' }], rows,
      { click: 1, foot: ['TOTAL', rows.length + ' bills', '', rows.reduce((a, b) => a + b.lines.length, 0), money(total), ''], empty: 'No bills in this period.' })}`;
  const upd = () => go('purchases', Object.fromEntries(Object.entries({ from: $('pF').value, to: $('pT').value, s: $('pS').value }).filter(x => x[1])));
  $('pF').onchange = upd; $('pT').onchange = upd; $('pS').onchange = upd;
  document.querySelectorAll('[data-p]').forEach(c => c.onclick = () => {
    const d = new Date(), y = d.getFullYear(), m = d.getMonth(), iso = x => DB.toISO(x), v = c.dataset.p;
    if (v === 'a') return go('purchases');
    if (v === 'y') return go('purchases', { from: y + '-01-01', to: iso(d) });
    const a = new Date(y, m - +v, 1), b = +v ? new Date(y, m, 0) : d;
    go('purchases', { from: iso(a), to: iso(b) });
  });
  wireTable('pu', rows, b => showBill(b.key), () => PAGES.purchases(route().q));
};

/* ================= PARTY DETAILS ================= */
PAGES.parties = q => {
  const s = q.get('s') || '';
  setTop('Party Details', `<button class="btn" id="ptMerge">⚮ <span class="lbl">Merge duplicates</span></button><button class="btn pri" id="ptNew">+ <span class="lbl">Add distributor</span></button>`);
  const rows = DB.partyStats().filter(p => DB.matchWords(p.name + ' ' + (p.gstin || '') + ' ' + (p.address || ''), s));
  $('page').innerHTML = `<div class="card"><label class="l">Search</label><input class="f" id="ptS" value="${esc(s)}" placeholder="Name, GSTIN or address"></div>
    ${table('pt', [{ h: 'Sr', f: p => rows.indexOf(p) + 1 }, { h: 'Distributor Name', f: p => esc(p.name) + (p.missing ? ' <span class="pill warn">details missing</span>' : '') }, { h: 'Address', f: p => esc(p.address) },
      { h: 'GSTIN', f: p => p.gstin ? esc(p.gstin) + (DB.gstinOK(p.gstin) ? '' : ' <span class="pill bad">check</span>') : '' }, { h: 'PAN', f: p => esc(p.pan || DB.panOf(p.gstin)) }, { h: 'Phone No', f: p => esc(p.phone) },
      { h: 'Licence No', f: p => esc(p.licence) }, { h: 'Bills', n: 1, f: p => p.bills }, { h: 'Total Purchase', n: 1, f: p => money(p.total) }], rows,
      { click: 1, foot: ['', rows.length + ' distributors', '', '', '', '', '', rows.reduce((a, p) => a + p.bills, 0), money(rows.reduce((a, p) => a + p.total, 0))] })}`;
  $('ptS').oninput = debounce(e => { history.replaceState(null, '', '#/parties?s=' + encodeURIComponent(e.target.value)); PAGES.parties(route().q); $('ptS').focus(); $('ptS').setSelectionRange(99, 99); }, 250);
  $('ptNew').onclick = () => partyForm(null);
  const dups = duplicateGroups();
  const mb = $('ptMerge'); if (mb) { mb.innerHTML = '⚮ <span class="lbl">Merge duplicates</span>' + (dups.length ? ' <span class="pill warn" style="margin-left:4px">' + dups.length + '</span>' : ''); mb.onclick = () => mergeDialog(); }
  wireTable('pt', rows, p => partyForm(p), () => PAGES.parties(route().q));
};
/* ---- merge duplicate distributors (same shop under different name spellings) ---- */
/* a loose key so "G.R. MEDICAL STORES", "GR MEDICAL STORE", "M/S G R MEDICAL STORES" group together */
function squashName(name) {
  return DB.normKey(name).replace(/\bM\s*\/?\s*S\b/g, '').replace(/[^A-Z0-9]/g, '').replace(/S$/, '');
}
/* groups of distributors that look like the same one: first by GSTIN, then by squashed name */
function duplicateGroups() {
  const parties = DB.partyStats();
  const groups = [], seen = new Set();
  const add = (arr, reason) => { if (arr.length > 1) { const key = arr.map(p => DB.normKey(p.name)).sort().join('|'); if (!seen.has(key)) { seen.add(key); groups.push({ members: arr, reason }); } } };
  const byG = {}; parties.forEach(p => { const g = (p.gstin || '').toUpperCase().replace(/\s/g, ''); if (g) (byG[g] = byG[g] || []).push(p); });
  Object.values(byG).forEach(a => add(a, 'same GSTIN'));
  const byN = {}; parties.forEach(p => { const k = squashName(p.name); if (k) (byN[k] = byN[k] || []).push(p); });
  Object.values(byN).forEach(a => add(a, 'similar name'));
  return groups;
}
/* move every bill of the merged names onto the kept name, fill blank details, delete the extras */
async function mergeDistributors(keepName, mergeNames) {
  const keepK = DB.normKey(keepName);
  const others = [...new Set(mergeNames.map(DB.normKey))].filter(k => k !== keepK);
  if (!others.length) return 0;
  const changed = DB.D.purchases.filter(l => others.includes(DB.normKey(l.distributor)));
  changed.forEach(l => l.distributor = keepName);
  if (changed.length) await DB.putMany('purchases', changed);
  const keep = DB.D.parties.find(q => DB.normKey(q.name) === keepK);
  if (keep) { let ch = false; for (const k of others) { const o = DB.D.parties.find(q => DB.normKey(q.name) === k); if (o) for (const f of ['address', 'gstin', 'pan', 'phone', 'licence']) if (!keep[f] && o[f]) { keep[f] = o[f]; ch = true; } } if (ch) await DB.putMany('parties', [keep]); }
  const delKeys = DB.D.parties.filter(q => others.includes(DB.normKey(q.name))).map(q => q.name);
  if (delKeys.length) await DB.delMany('parties', delKeys);
  return changed.length;
}
function mergeDialog() {
  if (!License.guardWrite()) return;
  const groups = duplicateGroups();
  const body = groups.length ? groups.map((g, gi) => {
    const def = g.members.slice().sort((a, b) => (b.gstin ? 1 : 0) - (a.gstin ? 1 : 0) || b.bills - a.bills)[0];
    return `<div class="card" style="margin-bottom:10px"><div class="small muted" style="margin-bottom:6px">Looks like one distributor (${esc(g.reason)}). Choose the name to keep:</div>
      ${g.members.map(m => `<label class="row-flex" style="padding:4px 0"><input type="radio" name="g${gi}" value="${esc(m.name)}" ${m.name === def.name ? 'checked' : ''}>
        <span class="grow"><b>${esc(m.name)}</b> <span class="muted small">${m.bills} bill(s) · ${money(m.total)}${m.gstin ? ' · ' + esc(m.gstin) : ''}</span></span></label>`).join('')}
      <div class="row-flex" style="margin-top:6px;justify-content:flex-end"><button class="btn sm pri" data-merge="${gi}">Merge these ${g.members.length}</button></div></div>`;
  }).join('') : '<div class="empty">No likely duplicates found automatically.</div>';
  const names = DB.partyStats().map(p => p.name);
  modal(`<h3>Merge duplicate distributors <button class="btn sm x" onclick="closeModal()">✕</button></h3>
    <p class="small muted">Merging moves all bills onto the kept distributor and removes the extra names. Stock is not affected. This cannot be undone, so download a backup first if unsure.</p>
    ${body}
    <div class="card"><div class="small muted" style="margin-bottom:6px">Or merge any two by hand:</div>
      <div class="fields"><div><label class="l">Keep this one</label><input class="f" id="mKeep" list="mNames" placeholder="Distributor to keep"></div>
        <div><label class="l">Merge this into it</label><input class="f" id="mFrom" list="mNames" placeholder="Duplicate to remove"></div></div>
      <datalist id="mNames">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
      <div class="row-flex" style="margin-top:8px;justify-content:flex-end"><button class="btn pri" id="mManual">Merge</button></div></div>`, true);
  document.querySelectorAll('[data-merge]').forEach(b => b.onclick = async () => {
    const gi = +b.dataset.merge, keep = document.querySelector('input[name="g' + gi + '"]:checked').value;
    const mem = groups[gi].members.map(m => m.name);
    const n = await mergeDistributors(keep, mem);
    toast('Merged into ' + keep + ' (' + n + ' bill line(s) moved)'); closeModal(); render(); setTimeout(mergeDialog, 100);
  });
  $('mManual').onclick = async () => {
    const keep = DB.normKey($('mKeep').value), from = DB.normKey($('mFrom').value);
    const kp = DB.D.parties.find(p => DB.normKey(p.name) === keep), fp = DB.D.parties.find(p => DB.normKey(p.name) === from);
    if (!kp || !fp) return toast('Pick two existing distributor names');
    if (keep === from) return toast('Pick two different distributors');
    if (!await ask('Merge', 'Move all bills of “' + fp.name + '” into “' + kp.name + '” and remove “' + fp.name + '”?', 'Merge', true)) return;
    const n = await mergeDistributors(kp.name, [kp.name, fp.name]);
    toast('Merged (' + n + ' bill line(s) moved)'); closeModal(); render();
  };
}
function partyForm(p) {
  const x = p || { name: '', address: '', gstin: '', phone: '', licence: '' };
  modal(`<h3>${p ? 'Edit distributor' : 'Add distributor'} <button class="btn sm x" onclick="closeModal()">✕</button></h3>
    <div class="fields">
      <div><label class="l">Distributor Name *</label><input class="f" id="fN" value="${esc(x.name)}">${p && p.bills ? '<div class="small muted" style="margin-top:3px">Renaming moves all ' + p.bills + ' bill(s) to the new name.</div>' : ''}</div>
      <div><label class="l">GSTIN *</label><input class="f" id="fG" value="${esc(x.gstin)}" maxlength="15" style="text-transform:uppercase"></div>
      <div style="grid-column:1/-1"><label class="l">Address *</label><input class="f" id="fA" value="${esc(x.address)}"></div>
      <div><label class="l">Phone No</label><input class="f" id="fP" value="${esc(x.phone)}" inputmode="tel"></div>
      <div><label class="l">Licence No</label><input class="f" id="fL" value="${esc(x.licence)}"></div>
    </div><div id="fMsg" class="small" style="margin:10px 0"></div>
    ${p ? `<div class="small muted">${p.bills} bills · total purchase ${money(p.total)}${p.last ? ' · last bill ' + esc(DB.showDate(p.last)) : ''}</div>` : ''}
    <div class="row-flex" style="margin-top:14px">${p && p.bills ? `<button class="btn" onclick="closeModal();go('ledger',{d:'${esc(p.name).replace(/'/g, "\\'")}'})">▤ Ledger</button>` : ''}${p && !p.bills && !p.missing ? '<button class="btn bad" id="fDel">Delete</button>' : ''}<span class="grow"></span><button class="btn" onclick="closeModal()">Cancel</button><button class="btn pri" id="fSave">Save</button></div>`);
  $('fG').oninput = () => { const g = $('fG').value.toUpperCase().trim(); $('fMsg').innerHTML = g.length === 15 ? DB.gstinOK(g) ? '<span class="pos">GSTIN looks valid · PAN ' + DB.panOf(g) + '</span>' : '<span class="neg">GSTIN format is not valid</span>' : ''; };
  $('fG').oninput();
  $('fSave').onclick = async () => {
    if (!License.guardWrite()) return;
    const name = DB.normKey($('fN').value), g = $('fG').value.toUpperCase().trim(), a = $('fA').value.trim();
    if (!name) return $('fMsg').innerHTML = '<span class="neg">Type the distributor name</span>';
    if (!a) return $('fMsg').innerHTML = '<span class="neg">Type the address</span>';
    if (!g) return $('fMsg').innerHTML = '<span class="neg">Type the GSTIN</span>';
    if (!DB.gstinOK(g) && !await ask('GSTIN looks wrong', g + ' is not a valid GSTIN format. Save anyway?', 'Save')) return;
    const other = DB.D.parties.find(q => q.gstin === g && DB.normKey(q.name) !== DB.normKey(p ? p.name : name));
    if (other) {
      const merge = await ask('Same GSTIN', 'GSTIN ' + g + ' already belongs to “' + other.name + '”.\n\nMerge this distributor into “' + other.name + '” (move its bills and remove the duplicate)?\n\nCancel = keep them separate anyway.', 'Merge into ' + other.name);
      if (merge) { if (p && DB.normKey(p.name) !== DB.normKey(name)) { /* renaming into other */ } const n = await mergeDistributors(other.name, [other.name, (p ? p.name : name)]); closeModal(); toast('Merged into ' + other.name + ' (' + n + ' bill line(s) moved)'); render(); return; }
    }
    const party = { name, address: a, gstin: g, pan: DB.panOf(g), phone: $('fP').value.trim(), licence: $('fL').value.trim() };
    const renaming = p && DB.normKey(p.name) !== DB.normKey(name);
    if (!p && DB.D.parties.some(q => DB.normKey(q.name) === name)) return $('fMsg').innerHTML = '<span class="neg">This distributor already exists</span>';
    if (renaming) {
      const collide = DB.D.parties.find(q => DB.normKey(q.name) === DB.normKey(name));
      if (collide) {
        if (!await ask('Name already exists', 'A distributor named “' + collide.name + '” already exists.\n\nMerge “' + p.name + '” into it (move its bills)?', 'Merge', true)) return;
        await mergeDistributors(collide.name, [collide.name, p.name]);
        closeModal(); toast('Merged into ' + collide.name); render(); return;
      }
      // move every bill to the new name, then move the party record
      const changed = DB.D.purchases.filter(l => DB.normKey(l.distributor) === DB.normKey(p.name));
      changed.forEach(l => l.distributor = name);
      if (changed.length) await DB.putMany('purchases', changed);
      await DB.delMany('parties', [p.name]);
      await DB.putMany('parties', [party]);
      closeModal(); toast('Renamed to ' + name + (changed.length ? ' (' + changed.length + ' bill line(s) moved)' : '')); render(); return;
    }
    await DB.putMany('parties', [party]);
    closeModal(); toast('Saved'); render();
  };
  if ($('fDel')) $('fDel').onclick = async () => { if (!License.guardWrite()) return; if (await ask('Delete', 'Delete ' + p.name + '?', 'Delete', true)) { await DB.delMany('parties', [p.name]); closeModal(); render(); } };
}

/* ================= STOCKS ================= */
PAGES.stock = q => {
  const s = q.get('s') || '', f = q.get('f') || 'all';
  setTop('Stocks', `<button class="btn" id="stUndo">↶ <span class="lbl">Undo last adjust</span></button><button class="btn" id="stLog">Adjust log</button>`);
  const { rows: all, unmatched } = DB.stock();
  const rows = all.filter(r => DB.matchWords(r.name + ' ' + r.batch, s) && (f === 'all' || (f === 'in' && r.rem > 0) || (f === 'out' && r.rem === 0) || (f === 'neg' && r.rem < 0)));
  const sum = k => rows.reduce((a, r) => a + r[k], 0), val = DB.r2x(sum('value'));
  $('page').innerHTML = `<div class="card"><div class="fields"><div><label class="l">Search medicine (all words, e.g. “dolo 650”)</label><input class="f" id="stS" value="${esc(s)}" placeholder="Medicine or batch"></div></div>
      <div class="chips" style="margin-top:10px">${[['all', 'All'], ['in', 'In stock'], ['out', 'Finished'], ['neg', 'Negative']].map(([k, t]) => `<button class="chip ${f === k ? 'on' : ''}" data-f="${k}">${t}</button>`).join('')}</div></div>
    <div class="note">Showing ${rows.length.toLocaleString('en-IN')} of ${all.length.toLocaleString('en-IN')} batch(es). Stock value: <b>${money(val)}</b>. Tap a line to add or reduce stock.</div>
    ${unmatched ? `<div class="note warn">${unmatched} sale line(s) do not match a purchased medicine + batch.</div>` : ''}
    ${table('st', [{ h: 'Product Name', f: r => esc(r.name) }, { h: 'Batch No', f: r => esc(r.batch) }, { h: 'Exp', f: r => r.exp ? DB.expShow(r.exp) : '' }, { h: 'Purchased', n: 1, f: r => qty(r.pur) }, { h: 'Free', n: 1, f: r => qty(r.free) },
      { h: 'Total Qty', n: 1, f: r => qty(r.total) }, { h: 'Sold Qty', n: 1, f: r => qty(r.sold) }, { h: 'Add Stock', n: 1, f: r => qty(r.add) }, { h: 'Reduce Stock', n: 1, f: r => qty(r.red) },
      { h: 'Remaining', n: 1, f: r => `<b>${qty(r.rem) || (r.rem === 0 ? '0' : '')}</b>` }, { h: 'Total Value', n: 1, f: r => r.value ? money(r.value) : '' }], rows,
      { click: 1, rowClass: r => r.rem < 0 ? 'neg-row' : '', foot: ['TOTAL', rows.length + ' batches', '', qty0(sum('pur')), qty0(sum('free')), qty0(sum('total')), qty0(sum('sold')), qty0(sum('add')), qty0(sum('red')), qty0(sum('rem')), money(val)] })}`;
  $('stS').oninput = debounce(e => { history.replaceState(null, '', '#/stock?' + new URLSearchParams({ s: e.target.value, f })); LIMIT = {}; PAGES.stock(route().q); $('stS').focus(); $('stS').setSelectionRange(99, 99); }, 250);
  document.querySelectorAll('[data-f]').forEach(c => c.onclick = () => go('stock', { s, f: c.dataset.f }));
  $('stUndo').onclick = undoAdjust;
  $('stLog').onclick = adjustLog;
  wireTable('st', rows, adjustForm, () => PAGES.stock(route().q));
};
function adjustForm(r) {
  modal(`<h3>Adjust stock <button class="btn sm x" onclick="closeModal()">✕</button></h3>
    <p style="margin:0 0 12px"><b>${esc(r.name)}</b> · batch ${esc(r.batch)} · now <b>${qty0(r.rem)}</b> in stock</p>
    <div class="fields"><div><label class="l">Add stock</label><input class="f" id="aA" inputmode="decimal"></div><div><label class="l">Reduce stock</label><input class="f" id="aR" inputmode="decimal"></div>
    <div style="grid-column:1/-1"><label class="l">Reason</label><select class="f" id="aW"><option>Stock count correction</option><option>Damaged / broken</option><option>Expired - returned to distributor</option><option>Expired - destroyed</option><option>Opening stock</option><option>Other</option></select></div></div>
    <div class="row-flex" style="margin-top:14px"><span class="grow"></span><button class="btn" onclick="closeModal()">Cancel</button><button class="btn pri" id="aS">Save</button></div>`);
  $('aS').onclick = async () => {
    if (!License.guardWrite()) return;
    const a = N($('aA').value), d = N($('aR').value);
    if (!a && !d) return toast('Type a quantity to add or reduce');
    const now = new Date();
    await DB.putMany('adjust', [{ date: DB.todayISO(), item: r.name, batch: r.batch === '-' ? '' : r.batch, add: a, reduce: d, reason: $('aW').value, enteredOn: now.toLocaleString('en-IN') }]);
    closeModal(); toast('Stock adjusted'); render();
  };
}
async function undoAdjust() {
  if (!License.guardWrite()) return;
  const last = DB.D.adjust.slice().sort((a, b) => (a.id || 0) - (b.id || 0)).pop();
  if (!last) return toast('No adjustment to undo');
  if (!await ask('Undo last adjustment', `${last.item} (${last.batch || '-'}): ${last.add ? '+' + last.add : ''}${last.reduce ? ' −' + last.reduce : ''}\n${last.reason}, entered ${last.enteredOn}`, 'Undo')) return;
  const { id, ...rest } = last;
  await DB.putMany('adjustUndone', [{ ...rest, undoneOn: new Date().toLocaleString('en-IN') }]);
  await DB.delMany('adjust', [id]);
  toast('Undone'); render();
}
function adjustLog() {
  const a = DB.D.adjust.slice().reverse(), u = DB.D.adjustUndone.slice().reverse();
  const cols = [{ h: 'Date', f: x => esc(DB.showDate(x.date)) }, { h: 'Medicine', f: x => esc(x.item) }, { h: 'Batch', f: x => esc(x.batch) }, { h: 'Add', n: 1, f: x => qty(x.add) }, { h: 'Reduce', n: 1, f: x => qty(x.reduce) }, { h: 'Reason', f: x => esc(x.reason) }, { h: 'Entered On', f: x => esc(x.enteredOn) }];
  modal(`<h3>Stock adjustments <button class="btn sm x" onclick="closeModal()">✕</button></h3>${table('al', cols, a, { empty: 'No adjustments.' })}
    <h3 style="margin-top:18px">Undone</h3>${table('au', [...cols, { h: 'Undone On', f: x => esc(x.undoneOn) }], u, { empty: 'Nothing undone.' })}`, true);
}

/* ================= MEDICINE SEARCH ================= */
PAGES.medicine = q => {
  const s = q.get('s') || '';
  setTop('Medicine Search');
  const rows = s.trim() ? DB.D.purchases.filter(l => DB.matchWords(l.item, s)).sort((a, b) => a.item.localeCompare(b.item) || (b.billDate || '').localeCompare(a.billDate || '')) : [];
  const st = s.trim() ? DB.stock().rows.filter(r => DB.matchWords(r.name, s) && r.rem !== 0) : [];
  $('page').innerHTML = `<div class="card"><label class="l">Medicine name</label><input class="f" id="mS" value="${esc(s)}" placeholder="Type a medicine, e.g. pantakind" list="itemList2" autocomplete="off"><datalist id="itemList2">${DB.itemNames().map(n => `<option value="${esc(n)}">`).join('')}</datalist></div>
    ${s.trim() ? `${st.length ? `<div class="card"><h2>In stock now <span class="sub">${st.length} batch(es)</span></h2>${table('ms2', [{ h: 'Medicine', f: r => esc(r.name) }, { h: 'Batch', f: r => esc(r.batch) }, { h: 'Exp', f: r => DB.expShow(r.exp) }, { h: 'MRP', n: 1, f: r => r.mrp ? r.mrp.toFixed(2) : '' }, { h: 'Remaining', n: 1, f: r => `<b class="${r.rem < 0 ? 'neg' : ''}">${qty0(r.rem)}</b>` }], st, { limit: 50 })}</div>` : ''}
      <div class="card"><h2>Purchase history <span class="sub">${rows.length} line(s)</span></h2>${table('ms', [{ h: 'Distributor Name', f: l => esc(l.distributor) }, { h: 'Medicine Name', f: l => esc(l.item) }, { h: 'Invoice No', f: l => esc(l.invoiceNo) },
        { h: 'Invoice Date', f: l => esc(DB.showDate(l.billDate)) }, { h: 'Batch No', f: l => esc(l.batch) }, { h: 'Quantity', n: 1, f: l => qty(l.qty) }, { h: 'Free Qty', n: 1, f: l => qty(l.free) }, { h: 'Rate', n: 1, f: l => N(l.rate).toFixed(2) }, { h: 'Expiry Date', f: l => esc(l.exp) }],
        rows, { click: 1, foot: ['TOTAL', '', '', '', '', qty0(rows.reduce((a, l) => a + N(l.qty), 0)), qty0(rows.reduce((a, l) => a + N(l.free), 0)), '', ''], empty: 'No purchase found.' })}</div>` : '<div class="empty">Type a medicine name to see who supplied it, at what rate, and the batches in stock.</div>'}`;
  $('mS').oninput = debounce(e => { history.replaceState(null, '', '#/medicine?s=' + encodeURIComponent(e.target.value)); LIMIT = {}; PAGES.medicine(route().q); $('mS').focus(); $('mS').setSelectionRange(99, 99); }, 300);
  wireTable('ms', rows, l => showBill(DB.normKey(l.distributor) + '|' + DB.normKey(l.invoiceNo)), () => PAGES.medicine(route().q));
};

/* ================= EXPIRY SEARCH ================= */
PAGES.expiry = q => {
  const t1 = q.get('from') || '', t2 = q.get('to') || '', onlyStock = q.get('st') !== '0';
  let a = DB.expKey(t1 || t2), b = DB.expKey(t2 || t1); if (a > b) [a, b] = [b, a];
  const d = new Date(), ym = d.getFullYear() * 100 + d.getMonth() + 1;
  const addM = (k, m) => { let y = Math.floor(k / 100), mo = k % 100 + m; while (mo > 12) { mo -= 12; y++; } while (mo < 1) { mo += 12; y--; } return y * 100 + mo; };
  let rows = [];
  if (a) {
    // same medicine + same expiry = 1 line (like the Excel sheet); "In stock" from batch-wise stock
    const m = new Map(), stk = new Map(DB.stock().rows.map(r => [r.key, r]));
    for (const l of DB.D.purchases) {
      const k = DB.expKey(l.exp); if (!k || k < a || k > b) continue;
      const key = DB.normKey(l.item) + '|' + k;
      let x = m.get(key); if (!x) { x = { name: DB.normKey(l.item), k, q: 0, f: 0, batches: new Set(), rem: 0, val: 0 }; m.set(key, x); }
      x.q += N(l.qty); x.f += N(l.free); x.batches.add(DB.batchKey(l.batch));
    }
    for (const x of m.values()) for (const bt of x.batches) { const s = stk.get(x.name + '|' + bt); if (s && s.rem > 0) { x.rem += s.rem; x.val += s.value; } }
    rows = [...m.values()].filter(x => !onlyStock || x.rem > 0).sort((p, q) => p.k - q.k || p.name.localeCompare(q.name));
  }
  const show = k => DB.expShow(k);
  setTop('Expiry Search', rows.length ? `<button class="btn" id="exPdf">⬇ <span class="lbl">Save as PDF</span></button><button class="btn" id="exPrint">🖨 <span class="lbl">Print</span></button>` : '');
  const EXP = { rows, a, b, onlyStock, ym };
  $('page').innerHTML = `<div class="card"><div class="fields"><div><label class="l">FROM (MM/YY)</label><input class="f" id="eF" value="${esc(t1)}" placeholder="e.g. 12/26"></div><div><label class="l">TO (MM/YY)</label><input class="f" id="eT" value="${esc(t2)}" placeholder="e.g. 03/27"></div></div>
    <div class="chips" style="margin-top:10px"><button class="chip" data-r="exp">Already expired</button><button class="chip" data-r="0">This month</button><button class="chip" data-r="3">Next 3 months</button><button class="chip" data-r="6">Next 6 months</button>
    <label class="chip"><input type="checkbox" id="eSt" ${onlyStock ? 'checked' : ''}> Only medicines still in stock</label></div></div>
    ${a ? `<div class="note ${rows.length ? 'warn' : 'ok'}">${rows.length ? rows.length + ' medicine line(s) expire in ' + show(a) + (b !== a ? ' to ' + show(b) : '') + ' · stock value ' + money(rows.reduce((s, x) => s + x.val, 0)) : 'No medicine found with expiry ' + show(a) + (b !== a ? ' to ' + show(b) : '')}</div>
    ${table('ex', [{ h: 'Medicine Name', f: x => esc(x.name) }, { h: 'Quantity', n: 1, f: x => qty(x.q) }, { h: 'Free Qty', n: 1, f: x => qty(x.f) }, { h: 'Total Qty', n: 1, f: x => qty0(x.q + x.f) },
      { h: 'In stock now', n: 1, f: x => `<b>${qty0(x.rem)}</b>` }, { h: 'Stock value', n: 1, f: x => x.val ? money(x.val) : '' }, { h: 'Expiry Date', f: x => `<span class="pill ${x.k < ym ? 'bad' : 'warn'}">${show(x.k)}</span>` }], rows,
      { foot: ['TOTAL', qty0(rows.reduce((s, x) => s + x.q, 0)), qty0(rows.reduce((s, x) => s + x.f, 0)), qty0(rows.reduce((s, x) => s + x.q + x.f, 0)), qty0(rows.reduce((s, x) => s + x.rem, 0)), money(rows.reduce((s, x) => s + x.val, 0)), ''] })}`
    : '<div class="empty">Type month/year like 12/26 or 03-27, or tap a quick range.</div>'}`;
  const upd = () => go('expiry', { from: $('eF').value.trim(), to: $('eT').value.trim(), st: $('eSt').checked ? '1' : '0' });
  $('eF').onchange = upd; $('eT').onchange = upd; $('eSt').onchange = upd;
  document.querySelectorAll('[data-r]').forEach(c => c.onclick = () => {
    const r = c.dataset.r;
    if (r === 'exp') return go('expiry', { from: '1/20', to: show(addM(ym, -1)), st: $('eSt').checked ? '1' : '0' });
    go('expiry', { from: show(ym), to: show(addM(ym, +r)), st: $('eSt').checked ? '1' : '0' });
  });
  if ($('exPrint')) $('exPrint').onclick = () => expiryReport(EXP, false);
  if ($('exPdf')) $('exPdf').onclick = () => expiryReport(EXP, true);
  wireTable('ex', rows, null, () => PAGES.expiry(route().q));
};
/* Printable / Save-as-PDF report of the current expiry results (browser print dialog offers Save as PDF) */
function expiryReport(E, pdf) {
  const show = k => DB.expShow(k);
  const title = 'Expiry report ' + show(E.a) + (E.b !== E.a ? ' to ' + show(E.b) : '') + (E.onlyStock ? ' (in stock)' : '');
  const totQ = E.rows.reduce((x, r) => x + r.q, 0), totF = E.rows.reduce((x, r) => x + r.f, 0), totR = E.rows.reduce((x, r) => x + r.rem, 0), totV = E.rows.reduce((x, r) => x + r.val, 0);
  const body = `<h1>${esc(DB.getSetting('shopName', '') || 'Pharmacy')}</h1><h2>${esc(title)}</h2>
    <div class="meta">Printed ${new Date().toLocaleString('en-IN')} · ${E.rows.length} medicine line(s)${E.onlyStock ? '' : ' (all purchases, not only current stock)'}</div>
    <table><thead><tr><th>#</th><th>Medicine Name</th><th class="n">Quantity</th><th class="n">Free</th><th class="n">Total</th><th class="n">In stock</th><th class="n">Stock value</th><th>Expiry</th></tr></thead><tbody>
    ${E.rows.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.name)}</td><td class="n">${qty0(r.q)}</td><td class="n">${r.f ? qty0(r.f) : ''}</td><td class="n">${qty0(r.q + r.f)}</td><td class="n">${qty0(r.rem)}</td><td class="n">${r.val ? money(r.val) : ''}</td><td class="${r.k < E.ym ? 'bad' : 'warn'}">${show(r.k)}</td></tr>`).join('')}
    </tbody><tfoot><tr><td></td><td>TOTAL</td><td class="n">${qty0(totQ)}</td><td class="n">${qty0(totF)}</td><td class="n">${qty0(totQ + totF)}</td><td class="n">${qty0(totR)}</td><td class="n">${money(totV)}</td><td></td></tr></tfoot></table>`;
  const css = `@page{size:A4;margin:12mm}body{font:12px Arial,sans-serif;color:#000;margin:0}h1{font-size:16px;margin:0}h2{font-size:13px;margin:4px 0;font-weight:600}.meta{color:#555;font-size:11px;margin-bottom:10px}
    table{width:100%;border-collapse:collapse}th,td{border:1px solid #999;padding:4px 6px;font-size:11px;text-align:left}th{background:#eee}td.n,th.n{text-align:right}tfoot td{font-weight:bold;background:#f3f3f3}td.bad{color:#b00;font-weight:bold}td.warn{color:#a15c00}`;
  const w = window.open('', '_blank');
  if (!w) return toast('Allow pop-ups to ' + (pdf ? 'save the PDF' : 'print'));
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${css}</style></head><body>${body}<script>setTimeout(()=>{print()},350)<\/script></body></html>`);
  w.document.close();
  if (pdf) toast('In the dialog, choose “Save as PDF” as the printer');
}

/* ================= SCHEDULE H1 REGISTER ================= */
function h1MonthRange(which) {
  const d = new Date(), y = d.getFullYear(), m = d.getMonth();
  const iso = (yy, mm, dd) => `${yy}-${String(mm + 1).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  const last = (yy, mm) => new Date(yy, mm + 1, 0).getDate();
  if (which === 'this') return [iso(y, m, 1), iso(y, m, last(y, m))];
  if (which === 'last') { const pm = m === 0 ? 11 : m - 1, py = m === 0 ? y - 1 : y; return [iso(py, pm, 1), iso(py, pm, last(py, pm))]; }
  if (which === '3') { let sm = m - 2, sy = y; while (sm < 0) { sm += 12; sy--; } return [iso(sy, sm, 1), iso(y, m, last(y, m))]; }
  if (which === 'fy') { const fy = m >= 3 ? y : y - 1; return [iso(fy, 3, 1), iso(fy + 1, 2, 31)]; }   // Apr–Mar
  return ['', ''];
}
PAGES.h1report = q => {
  const mode = q.get('mode') === 'purchase' ? 'purchase' : 'sale';
  let from = q.get('from') || '', to = q.get('to') || '', s = q.get('s') || '';
  if (!from && !to && !q.has('all')) [from, to] = h1MonthRange('this');
  const inRange = dt => (!from || (dt || '') >= from) && (!to || (dt || '') <= to);
  const isH1 = n => window.H1 && H1.isH1(n);
  let rows = [];
  if (mode === 'sale') {
    const hdr = new Map(DB.D.sales.map(x => [String(x.invoiceNo || '').trim(), x]));
    rows = DB.D.saleItems.filter(x => x.item && isH1(x.item) && inRange(x.date)).map(x => {
      const h = hdr.get(String(x.invoiceNo || '').trim()) || {};
      return { date: x.date, item: DB.normKey(x.item), batch: x.batch === '-' ? '' : x.batch, qty: N(x.qtyPacks), net: N(x.net), inv: x.invoiceNo, patient: h.patient || '', doctor: h.doctor || '', drReg: h.drReg || '' };
    });
  } else {
    rows = DB.D.purchases.filter(l => l.item && isH1(l.item) && inRange(l.billDate)).map(l => ({
      date: l.billDate, item: DB.normKey(l.item), batch: String(l.batch || '').trim(), exp: l.exp, qty: N(l.qty), free: N(l.free), net: N(l.net), inv: l.invoiceNo, party: l.distributor }));
  }
  if (s) rows = rows.filter(r => DB.matchWords([r.item, r.batch, r.inv, r.patient, r.doctor, r.party].filter(Boolean).join(' '), s));
  rows.sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.item.localeCompare(b.item));
  const totQ = rows.reduce((x, r) => x + r.qty, 0), totV = rows.reduce((x, r) => x + N(r.net), 0);
  const REP = { mode, from, to, rows, totQ, totV };
  const dShow = iso => iso ? DB.showDate(iso) : '';
  setTop('H1 Register', rows.length ? `<button class="btn" id="hPdf">⬇ <span class="lbl">Save as PDF</span></button><button class="btn" id="hPrint">🖨 <span class="lbl">Print</span></button>` : '');
  const cols = mode === 'sale'
    ? [{ h: 'Date', f: r => dShow(r.date) }, { h: 'Drug (H1)', f: r => esc(r.item) }, { h: 'Batch', f: r => esc(r.batch) }, { h: 'Qty', n: 1, f: r => qty0(r.qty) },
       { h: 'Patient', f: r => esc(r.patient) }, { h: 'Doctor', f: r => esc(r.doctor) + (r.drReg ? ' <span class="muted">(' + esc(r.drReg) + ')</span>' : '') }, { h: 'Invoice', f: r => esc(r.inv) }]
    : [{ h: 'Date', f: r => dShow(r.date) }, { h: 'Drug (H1)', f: r => esc(r.item) }, { h: 'Batch', f: r => esc(r.batch) }, { h: 'Exp', f: r => esc(DB.expShow(DB.expKey(r.exp)) || r.exp || '') }, { h: 'Qty', n: 1, f: r => qty0(r.qty) }, { h: 'Free', n: 1, f: r => r.free ? qty0(r.free) : '' }, { h: 'Distributor', f: r => esc(r.party) }, { h: 'Invoice', f: r => esc(r.inv) }];
  const foot = mode === 'sale' ? ['TOTAL', '', '', qty0(totQ), '', '', ''] : ['TOTAL', '', '', '', qty0(totQ), qty0(rows.reduce((x, r) => x + (r.free || 0), 0)), '', ''];
  $('page').innerHTML = `
    <div class="card"><div class="chips">
      <button class="chip ${mode === 'sale' ? 'on' : ''}" data-mode="sale">Sales (dispensing register)</button>
      <button class="chip ${mode === 'purchase' ? 'on' : ''}" data-mode="purchase">Purchases (stock received)</button>
    </div>
    <div class="fields" style="margin-top:10px"><div><label class="l">From</label><input class="f" type="date" id="hF" value="${esc(from)}"></div><div><label class="l">To</label><input class="f" type="date" id="hT" value="${esc(to)}"></div>
      <div style="grid-column:1/-1"><label class="l">Search drug / patient / batch</label><input class="f" id="hS" value="${esc(s)}" autocomplete="off" placeholder="type to filter"></div></div>
    <div class="chips" style="margin-top:10px"><button class="chip" data-q="this">This month</button><button class="chip" data-q="last">Last month</button><button class="chip" data-q="3">Last 3 months</button><button class="chip" data-q="fy">This financial year</button><button class="chip" data-q="all">All</button></div></div>
    <div class="note ${rows.length ? (mode === 'sale' ? 'warn' : '') : 'ok'}">${rows.length ? `${rows.length} H1 ${mode === 'sale' ? 'sale' : 'purchase'} line(s)${from || to ? ' · ' + dShow(from) + ' to ' + dShow(to) : ''} · total qty ${qty0(totQ)}${mode === 'purchase' && totV ? ' · ' + money(totV) : ''}` : `No Schedule H1 ${mode === 'sale' ? 'sales' : 'purchases'} found in this range.`}
      ${mode === 'sale' ? ' <span class="muted small">Keep the prescriptions and this register for 3 years.</span>' : ''}</div>
    ${table('h1r', cols, rows, { foot: rows.length ? foot : null, empty: 'Nothing to show.' })}
    <div class="card"><details><summary><b>💊 Edit the Schedule H1 drug list</b></summary>
      <p class="small" style="margin:8px 0 0">When a product name matches this list, the bill shows a red <b>H1</b> mark. This is a <b>starter list for convenience, not legal advice</b> — verify it against the current Schedule H1 and edit it to match what you stock. On a bill line you can also tap <b>+H1</b> / <b>Mark not H1</b> for one product.</p>
      <div class="row-flex" style="margin:10px 0"><input class="f grow" id="h1Add" placeholder="Add a drug or brand, e.g. CEFUROXIME" autocomplete="off"><button class="btn pri" id="h1AddBtn">Add</button></div>
      <div id="h1Chips" class="h1chips"></div></details></div>`;
  const upd = () => go('h1report', { mode, from: $('hF').value, to: $('hT').value, s: $('hS').value.trim(), ...(from || to ? {} : { all: '1' }) });
  $('hF').onchange = () => go('h1report', { mode, from: $('hF').value, to: $('hT').value, s });
  $('hT').onchange = () => go('h1report', { mode, from: $('hF').value, to: $('hT').value, s });
  $('hS').oninput = debounce(e => { history.replaceState(null, '', '#/h1report?' + new URLSearchParams({ mode, from, to, s: e.target.value, ...(from || to ? {} : { all: '1' }) })); PAGES.h1report(route().q); $('hS').focus(); $('hS').setSelectionRange(99, 99); }, 250);
  document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => go('h1report', { mode: b.dataset.mode, from, to, s, ...(from || to ? {} : { all: '1' }) }));
  document.querySelectorAll('[data-q]').forEach(b => b.onclick = () => { const w = b.dataset.q; if (w === 'all') return go('h1report', { mode, s, all: '1' }); const [f2, t2] = h1MonthRange(w); go('h1report', { mode, from: f2, to: t2, s }); });
  if ($('hPrint')) $('hPrint').onclick = () => h1Report(REP, false);
  if ($('hPdf')) $('hPdf').onclick = () => h1Report(REP, true);
  if ($('h1Chips')) {
    const drawH1 = () => {
      const words = (window.H1 ? H1.wordList() : []).slice().sort();
      $('h1Chips').innerHTML = words.length ? words.map(w => `<span class="h1chip">${esc(w)} <button data-h1del="${esc(w)}" title="Remove">✕</button></span>`).join('') : '<span class="muted small">List is empty — add the drugs you want flagged.</span>';
      $('h1Chips').querySelectorAll('[data-h1del]').forEach(b => b.onclick = async () => { await H1.removeWord(b.dataset.h1del); drawH1(); });
    };
    drawH1();
    const addH1 = async () => { const v = $('h1Add').value.trim(); if (!v) return; await H1.addWord(v); $('h1Add').value = ''; drawH1(); toast('Added to the H1 list'); };
    $('h1AddBtn').onclick = addH1;
    $('h1Add').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); addH1(); } };
  }
  wireTable('h1r', rows, null, () => PAGES.h1report(route().q));
};
/* Printable / Save-as-PDF Schedule H1 register (browser print dialog offers Save as PDF) */
function h1Report(R, pdf) {
  const dShow = iso => iso ? DB.showDate(iso) : '';
  const title = 'Schedule H1 register — ' + (R.mode === 'sale' ? 'sales (dispensing)' : 'purchases') + (R.from || R.to ? '  ' + dShow(R.from) + ' to ' + dShow(R.to) : '  (all dates)');
  const head = R.mode === 'sale'
    ? '<th>#</th><th>Date</th><th>Drug (H1)</th><th>Batch</th><th class="n">Qty</th><th>Patient</th><th>Doctor (Reg. No.)</th><th>Invoice</th>'
    : '<th>#</th><th>Date</th><th>Drug (H1)</th><th>Batch</th><th>Exp</th><th class="n">Qty</th><th class="n">Free</th><th>Distributor</th><th>Invoice</th>';
  const body = R.rows.map((r, i) => R.mode === 'sale'
    ? `<tr><td>${i + 1}</td><td>${dShow(r.date)}</td><td>${esc(r.item)}</td><td>${esc(r.batch)}</td><td class="n">${qty0(r.qty)}</td><td>${esc(r.patient)}</td><td>${esc(r.doctor)}${r.drReg ? ' (' + esc(r.drReg) + ')' : ''}</td><td>${esc(r.inv)}</td></tr>`
    : `<tr><td>${i + 1}</td><td>${dShow(r.date)}</td><td>${esc(r.item)}</td><td>${esc(r.batch)}</td><td>${esc(DB.expShow(DB.expKey(r.exp)) || r.exp || '')}</td><td class="n">${qty0(r.qty)}</td><td class="n">${r.free ? qty0(r.free) : ''}</td><td>${esc(r.party)}</td><td>${esc(r.inv)}</td></tr>`).join('');
  const cells = R.mode === 'sale' ? 8 : 9;
  const html = `<h1>${esc(DB.getSetting('shopName', '') || 'Pharmacy')}</h1>
    <div class="sub">${esc([DB.getSetting('shopAddress', ''), DB.getSetting('shopLic1', '') && 'DL ' + DB.getSetting('shopLic1', '')].filter(Boolean).join(' · '))}</div>
    <h2>${esc(title)}</h2>
    <div class="meta">Printed ${new Date().toLocaleString('en-IN')} · ${R.rows.length} line(s) · total qty ${qty0(R.totQ)}</div>
    <table><thead><tr>${head}</tr></thead><tbody>${body}</tbody>
      <tfoot><tr><td colspan="${R.mode === 'sale' ? 4 : 5}">TOTAL</td><td class="n">${qty0(R.totQ)}</td><td colspan="${R.mode === 'sale' ? 3 : cells - 6}"></td></tr></tfoot></table>
    <p class="foot">Schedule H1 drugs: dispensed only against a prescription, which is retained. This register and the prescriptions are kept for three years. Verify the H1 drug list against the current Drugs &amp; Cosmetics Rules.</p>`;
  const css = `@page{size:A4 landscape;margin:12mm}body{font:12px Arial,sans-serif;color:#000;margin:0}h1{font-size:16px;margin:0}.sub{color:#444;font-size:11px}h2{font-size:13px;margin:6px 0 2px;font-weight:600}.meta{color:#555;font-size:11px;margin-bottom:10px}
    table{width:100%;border-collapse:collapse}th,td{border:1px solid #999;padding:4px 6px;font-size:11px;text-align:left}th{background:#eee}td.n,th.n{text-align:right}tfoot td{font-weight:bold;background:#f3f3f3}.foot{margin-top:10px;color:#555;font-size:10px}`;
  const w = window.open('', '_blank');
  if (!w) return toast('Allow pop-ups to ' + (pdf ? 'save the PDF' : 'print'));
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${css}</style></head><body>${html}<script>setTimeout(()=>{print()},350)<\/script></body></html>`);
  w.document.close();
  if (pdf) toast('In the dialog, choose “Save as PDF” as the printer');
}

/* ================= SETTINGS ================= */
/* ---------- Backup reminder (shown at most once a day when a backup is overdue) ---------- */
function backupReminder() {
  if (typeof Backup === 'undefined' || !Backup.dueForReminder()) return;
  Backup.markNagged();
  const s = Backup.status();
  const last = s.lastBackupDays === Infinity ? 'never' : (Math.floor(s.lastBackupDays) <= 0 ? 'today' : Math.floor(s.lastBackupDays) + ' days ago');
  modal(`<h3>⚠️ Please back up your data</h3>
    <p>Your last backup was <b>${last}</b>. If this phone is lost, broken, reset, or the app is deleted, your bills and stock could be <b>lost forever</b>.</p>
    <p class="muted small">It takes one tap. Keep the file safe, or turn on Google Drive backup so it saves by itself.</p>
    <div class="row-flex" style="margin-top:14px;flex-wrap:wrap;gap:8px"><button class="btn" onclick="closeModal()">Later</button><span class="grow"></span>
      ${s.driveOn ? '' : '<button class="btn" id="brDrive">☁ Set up Drive backup</button>'}
      <button class="btn pri" id="brNow">💾 Back up now</button></div>`);
  $('brNow').onclick = async () => { try { await Backup.localDownload(); toast('Backup saved to your phone ✓', 3500); } catch (e) { toast('Backup failed: ' + (e.message || ''), 5000); } closeModal(); };
  if ($('brDrive')) $('brDrive').onclick = () => { closeModal(); go('settings', { s: 'backup' }); };
}

/* ---------- Opening stock import (simple Excel/CSV from any software) ---------- */
function openingStockFlow() {
  if (!License.guardWrite()) return;
  const os = Importer.openingSummary();
  modal(`<h3>📥 Opening stock <button class="btn sm x" onclick="closeModal()">✕</button></h3>
    <p class="small muted" style="margin-top:0">Bring the shop's current stock in from a simple file. Columns: <b>Medicine, Batch, Expiry, Qty, MRP, Rate, GST%</b>. Export it from the old software, or type it into the template.</p>
    <ol class="small muted" style="margin:6px 0 10px 18px;padding:0;line-height:1.9">
      <li>Download the blank template.</li><li>Fill it (export or type).</li><li>Upload it and check, then add.</li></ol>
    <div class="row-flex" style="gap:10px;flex-wrap:wrap">
      <button class="btn" id="osTpl">⬇ Download blank template</button>
      <button class="btn pri" id="osUp">⬆ Upload filled Excel / CSV</button></div>
    ${os.n ? `<p class="note" style="margin-top:12px">Already added: <b>${os.n}</b> opening line(s) · ${money(os.value)}
      <button class="btn sm bad" id="osDel" style="margin-left:8px">Remove all</button></p>` : ''}`);
  $('osTpl').onclick = () => { try { download('RxBook-opening-stock-template.csv', new Blob([Importer.openingTemplate()], { type: 'text/csv' })); toast('Template downloaded — fill it, then Upload.', 4000); } catch (e) { toast((e && e.message) || 'Could not download', 5000); } };
  $('osUp').onclick = async () => {
    const files = await pickFile('.xlsx,.xls,.csv,.txt'); const f = files && files[0]; if (!f) return;
    modal('<h3>Reading ' + esc(f.name) + '…</h3><p class="muted">One moment.</p>');
    let rows;
    try { rows = await Importer.readStockFile(f); } catch (e) { closeModal(); return toast((e && e.message) || 'Could not read the file', 6000); }
    if (!rows.length) { closeModal(); return toast('No stock rows found. Please use the template columns.', 6000); }
    openingPreview(rows);
  };
  if ($('osDel')) $('osDel').onclick = async () => { if (!await ask('Remove opening stock', 'Remove all opening-stock lines you imported? Stock will reduce by that amount.', 'Remove all', true)) return; const n = await Importer.removeOpeningStock(); closeModal(); toast('Removed ' + n + ' opening-stock line(s)'); render(); };
}
function openingPreview(rows) {
  const total = DB.r2x(rows.reduce((a, o) => a + DB.num(o.qty) * DB.num(o.rate), 0));
  const body = rows.slice(0, 300).map(o => `<tr><td>${esc(o.item)}</td><td>${esc(o.batch || '-')}</td><td>${esc(o.exp || '')}</td><td class="n">${qty0(o.qty)}</td><td class="n">${(+o.mrp || 0).toFixed(2)}</td><td class="n">${(+o.rate || 0).toFixed(2)}</td><td class="n">${qty(o.gst)}</td></tr>`).join('');
  modal(`<h3>Check &amp; add opening stock <button class="btn sm x" onclick="closeModal()">✕</button></h3>
    <div class="note ok">✅ ${rows.length} medicine(s) found · total stock value ${money(total)}</div>
    <label class="l" style="margin-top:8px">Opening date</label><input class="f" type="date" id="osDate" value="${DB.todayISO()}" style="max-width:200px">
    <div class="tw" style="margin-top:10px;max-height:44vh;overflow:auto"><table class="t"><thead><tr><th>Medicine</th><th>Batch</th><th>Exp</th><th class="n">Qty</th><th class="n">MRP</th><th class="n">Rate</th><th class="n">GST%</th></tr></thead><tbody>${body}</tbody></table></div>
    ${rows.length > 300 ? `<p class="small muted">Showing first 300; all ${rows.length} will be added.</p>` : ''}
    <p class="small muted" style="margin-top:8px">Added as opening stock — <b>not</b> counted in GST ITC, but GST stays correct when you sell.</p>
    <div class="row-flex" style="margin-top:12px"><span class="grow"></span><button class="btn" onclick="closeModal()">Cancel</button><button class="btn pri" id="osGo">✅ Add to stock (${rows.length})</button></div>`, true);
  $('osGo').onclick = async () => {
    if (!License.guardWrite()) return;
    $('osGo').disabled = true;
    const n = await Importer.applyOpeningStock(rows, $('osDate').value || DB.todayISO());
    closeModal(); toast('Added ' + n + ' opening-stock line(s). Stock updated.', 5000); go('dashboard'); render();
  };
}
function manageBarcodes() {
  const entries = Object.entries(window.Barcode ? Barcode.map() : {});
  modal(`<h3>Linked barcodes <button class="btn sm x" onclick="closeModal()">✕</button></h3>
    ${entries.length ? `<p class="small muted" style="margin-top:0">Tap Remove to unlink a wrong match — the next scan will ask you to link it again.</p>
    <div class="tw" style="max-height:55vh"><table class="t"><thead><tr><th>Barcode</th><th>Medicine</th><th></th></tr></thead><tbody id="bcList">${entries.map(([code, name]) => `<tr><td class="small">${esc(code)}</td><td>${esc(name)}</td><td class="n"><button class="btn sm bad" data-del="${esc(code)}">Remove</button></td></tr>`).join('')}</tbody></table></div>
    <div class="row-flex" style="justify-content:flex-end;margin-top:12px"><button class="btn bad" id="bcClrAll">Remove all</button></div>`
    : '<p class="muted">No barcodes linked yet. On the Sales Invoice screen, tap 📷 Scan barcode to link a product.</p>'}`, true);
  const list = $('bcList');
  if (list) list.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => { const map = Barcode.map(); delete map[b.dataset.del]; await DB.setSetting('barcodes', map); toast('Removed'); closeModal(); manageBarcodes(); });
  if ($('bcClrAll')) $('bcClrAll').onclick = async () => { if (await ask('Remove all', 'Remove all linked barcodes? You can link them again by scanning.', 'Remove all', true)) { await DB.setSetting('barcodes', {}); toast('All barcode links removed'); closeModal(); if (route().page === 'settings') PAGES.settings(route().q); } };
}
PAGES.settings = q => {
  setTop('Settings & data');
  const g = k => esc(DB.getSetting(k, '') || '');
  const L = LIC.info, dl = LIC.daysLeft();
  const onTrial = window.License && License.onTrial && License.onTrial();
  const trialLeft = onTrial ? License.trialDaysLeft() : 0;
  const licStatus = onTrial ? `<span class="pill ${trialLeft <= 3 ? 'warn' : 'ok'}">Free trial · ${trialLeft} day${trialLeft === 1 ? '' : 's'} left</span>`
    : LIC.readOnly ? `<span class="pill bad">Expired ${esc(DB.showDate(L.exp))}</span>`
    : L ? `<span class="pill ${dl <= 15 ? 'warn' : 'ok'}">${dl} day${dl === 1 ? '' : 's'} left · ends ${esc(DB.showDate(L.exp))}</span>` : '';
  // Bill reading (AI): shown only in direct-key mode. If the owner runs a private
  // reader service (AI_PROXY_URL set), reading is handled there and no key UI is shown.
  const aiCards = AI.managed() ? '' : `
  <div class="card" id="sec-ai"><h2>🤖 Bill reading (AI)</h2>
    <p class="small" style="margin-top:0">Reading a bill photo into stock needs an AI key. Choose which reader to use — the key is stored <b>only on this device</b>.</p>
    <label class="l">Reader</label>
    <select class="f" id="sProvider">
      <option value="">Automatic (use the key you added)</option>
      <option value="claude">Anthropic Claude (most accurate)</option>
      <option value="gemini">Google Gemini (free tier)</option>
      <option value="openai">OpenAI GPT</option>
    </select>
    <p class="small muted" id="sProvNow" style="margin:8px 0 0"></p>
    <div style="border-top:1px solid var(--line);margin-top:14px;padding-top:12px">
      <b>Anthropic Claude</b> <span class="pill ok">recommended</span>
      <p class="small muted" style="margin:4px 0 8px">Get a key at <a href="https://console.anthropic.com" target="_blank" rel="noopener">console.anthropic.com</a> → API keys (starts with <code>sk-ant-</code>). Claude is paid (no free tier) — add a little credit under <b>Billing</b>.</p>
      <div class="fields">
        <div style="grid-column:1/-1"><label class="l">Claude API key</label><input class="f" id="sClaudeKey" value="${g('claudeKey')}" placeholder="sk-ant-..." autocomplete="off" spellcheck="false"></div>
        <div><label class="l">Model</label><input class="f" id="sClaudeModel" value="${g('claudeModel')}" placeholder="${esc(AI.CLAUDE_DEFAULT_MODEL)}" autocomplete="off" spellcheck="false"></div>
      </div>
      <p class="small muted" style="margin:6px 0 0">Leave the model blank to use <b>${esc(AI.CLAUDE_DEFAULT_MODEL)}</b> (accurate on dense bills). Cheapest: <code>claude-haiku-5-5</code>. Hardest bills: <code>claude-opus-5-6</code>.</p>
      <div class="row-flex" style="margin-top:12px"><button class="btn pri" id="sClaudeSave">Save</button><button class="btn" id="sClaudeTest">Test key</button><span id="sClaudeMsg" class="small"></span></div>
    </div>
    <details class="small" style="margin-top:14px"><summary><b>Other readers (Gemini free / OpenAI)</b></summary>
      <div style="margin-top:10px">
        <b>Google Gemini</b> <span class="pill ok">free tier</span>
        <p class="small muted" style="margin:4px 0 8px">Free key at <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a>.</p>
        <div class="fields"><div style="grid-column:1/-1"><label class="l">Gemini API key</label><input class="f" id="sKey" value="${g('geminiKey')}" placeholder="AIza..." autocomplete="off" spellcheck="false"></div>
          <div><label class="l">Model</label><input class="f" id="sModel" value="${g('geminiModel')}" placeholder="${esc(AI.GEMINI_DEFAULT_MODEL)}" autocomplete="off" spellcheck="false"></div></div>
        <div class="row-flex" style="margin-top:12px"><button class="btn pri" id="sKeySave">Save</button><button class="btn" id="sKeyTest">Test key</button><span id="sKeyMsg" class="small"></span></div>
      </div>
      <div style="margin-top:14px;border-top:1px solid var(--line);padding-top:12px">
        <b>OpenAI GPT</b>
        <div class="fields"><div style="grid-column:1/-1"><label class="l">OpenAI API key</label><input class="f" id="sOpenaiKey" value="${g('openaiKey')}" placeholder="sk-..." autocomplete="off" spellcheck="false"></div>
          <div><label class="l">Model</label><input class="f" id="sOpenaiModel" value="${g('openaiModel')}" placeholder="${esc(AI.OPENAI_DEFAULT_MODEL)}" autocomplete="off" spellcheck="false"></div></div>
        <div class="row-flex" style="margin-top:12px"><button class="btn pri" id="sAiSave">Save</button><span id="sAiMsg" class="small"></span></div>
      </div>
    </details>
  </div>`;
  $('page').innerHTML = `
  <div class="card"><h2>🔐 Licence &amp; security</h2>
    <div class="row-flex" style="margin-bottom:10px"><div class="grow"><b>${esc(L ? L.shop : (onTrial ? 'Free trial' : ''))}</b> ${licStatus}<div class="muted small">${onTrial ? 'All features unlocked during the trial. Pay a plan to keep using the app after it ends.' : (L && L.plan ? 'Plan: ' + esc(L.plan) + ' · ' : '') + (L && L.activatedAt ? 'Activated ' + esc(L.activatedAt.slice(0, 10)) : '')}</div></div>
      <button class="btn pri" id="sRenew">${onTrial ? 'See plans &amp; renew' : 'Enter renewal code'}</button></div>
    <div style="border-top:1px solid var(--line);padding-top:10px">
      <label class="l">App password (locks the app on this device each time it opens)</label>
      <div class="row-flex">${License.hasPassword() ? '<span class="pill ok">Password is on</span><button class="btn" id="sPwChange">Change</button><button class="btn bad" id="sPwOff">Remove</button>' : '<button class="btn pri" id="sPwSet">Set a password</button>'}</div>
      <p class="muted small" style="margin-top:8px">The password locks the screen so no one else can open the app or see the data on this device. It does not hide the program code itself.</p>
    </div></div>
  ${aiCards}
  <div class="card" id="sec-drive"><h2>🗂️ Google Drive bills folder</h2>
    <p class="small" style="margin-top:0">Put bill photos (from your phone or scanner) in one Drive folder. The app lists new files there and reads them.</p>
    <details class="small"><summary><b>One-time setup (about 10 minutes)</b></summary><ol class="steps">
      <li>Open <a href="https://console.cloud.google.com/" target="_blank" rel="noopener">console.cloud.google.com</a> → create a project (any name).</li>
      <li><b>APIs &amp; Services → Library</b> → enable <b>Google Drive API</b>.</li>
      <li><b>OAuth consent screen</b> → External → app name “Pharmacy Bill” → add your Gmail as a <b>Test user</b>.</li>
      <li><b>Credentials → Create credentials → OAuth client ID</b> → type <b>Web application</b> → under <i>Authorised JavaScript origins</i> add <code>${esc(location.origin)}</code>.</li>
      <li>Copy the <b>Client ID</b> (ends with .apps.googleusercontent.com) and paste it below.</li>
      <li>Open your bills folder in Drive and copy its link from the address bar.</li></ol></details>
    <div class="fields" style="margin-top:10px"><div><label class="l">OAuth Client ID</label><input class="f" id="sCid" value="${g('driveClientId')}" placeholder="....apps.googleusercontent.com"></div>
      <div><label class="l">Bills folder link</label><input class="f" id="sFolder" value="${g('driveFolder')}" placeholder="https://drive.google.com/drive/folders/..."></div></div>
    <label class="row-flex small" style="margin-top:10px"><input type="checkbox" id="sAuto" ${DB.getSetting('autoRead') ? 'checked' : ''}> Read new bills automatically when they are found</label>
    <div class="row-flex" style="margin-top:12px"><button class="btn pri" id="sDrSave">Save</button><button class="btn" id="sDrTest">Connect &amp; test</button><span id="sDrMsg" class="small"></span></div></div>

  <div class="card" id="sec-sync"><h2>🔄 Live sync (phone &amp; PC show the same data)</h2>
    <p class="small" style="margin-top:0">Keep every device of this shop in sync through a free Supabase account. Set it up once on one device, then paste the same three boxes on your other devices.</p>
    <details class="small"><summary><b>One-time setup (about 10 minutes)</b></summary><ol class="steps">
      <li>Go to <a href="https://supabase.com" target="_blank" rel="noopener">supabase.com</a> → sign up (free) → <b>New project</b>. Pick any name and a database password (save it). Wait for it to finish.</li>
      <li>Open <b>Project Settings → API</b>. Copy the <b>Project URL</b> and the <b>anon public</b> key into the boxes below.</li>
      <li>Open <b>SQL Editor → New query</b>, paste the code below, press <b>Run</b>:
        <div class="out" style="white-space:pre-wrap;background:var(--panel2);border:1px solid var(--line);border-radius:8px;padding:8px;font-family:ui-monospace,monospace;font-size:11.5px;margin:6px 0" id="sqlBox">${esc(SYNC_SQL)}</div>
        <button class="btn sm" id="sqlCopy">Copy SQL</button></li>
      <li>Press <b>Make a Shop ID</b> below (once), then <b>Connect</b>.</li>
      <li>On your other devices: open this app, come to Settings, and paste the <b>same</b> Project URL, anon key and Shop ID, then Connect.</li></ol></details>
    <div class="fields" style="margin-top:10px">
      <div style="grid-column:1/-1"><label class="l">Project URL</label><input class="f" id="syUrl" value="${g('syncUrl')}" placeholder="https://xxxx.supabase.co"></div>
      <div style="grid-column:1/-1"><label class="l">anon public key</label><input class="f" id="syKey" value="${g('syncKey')}" placeholder="eyJ..."></div>
      <div style="grid-column:1/-1"><label class="l">Shop ID (same on all devices of this shop)</label><div class="row-flex"><input class="f grow" id="syShop" value="${g('syncShop')}" placeholder="shop_..."><button class="btn" id="syMake">Make a Shop ID</button></div></div>
    </div>
    <div class="row-flex" style="margin-top:12px"><button class="btn pri" id="syConnect">Connect</button><button class="btn" id="syRepair">↻ Repair sync</button><button class="btn" id="syDisc">Disconnect</button><span id="syMsg" class="small"></span></div>
    <p class="muted small">If two devices show different data, press <b>Repair sync</b> on both — it re-checks every record and makes them match.</p>
    <p class="muted small">The Shop ID is the key to your data — keep it private, like a password. Anyone with all three boxes can see this shop's data.</p></div>
  <div class="card" id="sec-counter"><h2>🧾 This device's counter code</h2>
    <p class="small" style="margin-top:0">Give <b>each device a different code</b> (e.g. counter 1 = <b>C1</b>, counter 2 = <b>C2</b>). Then every device makes its own invoice numbers — <code>C1-0001</code>, <code>C2-0001</code> — so two counters billing at the same moment never clash. All invoices still gather into one Sales list for the shop. <b>Leave blank</b> to keep plain <code>INV-0001</code> numbering (fine if this shop uses only one device).</p>
    <div class="fields"><div><label class="l">Counter code (this device only)</label><input class="f" id="sCounter" value="${esc(DB.getSetting('counterCode', ''))}" placeholder="e.g. C1" maxlength="6" autocomplete="off" style="text-transform:uppercase"></div>
      <div><label class="l">Next invoice on this device</label><input class="f" id="sCounterPreview" value="${esc(Sales.nextInvoiceNo())}" readonly></div></div>
    <div class="row-flex" style="margin-top:12px"><button class="btn pri" id="sCounterSave">Save</button><span id="sCounterMsg" class="small muted"></span></div></div>
  <div class="card"><h2>🏪 Shop (printed on the sales invoice)</h2><div class="fields"><div><label class="l">Pharmacy name</label><input class="f" id="sShop" value="${g('shopName')}"></div>
    <div><label class="l">Address</label><input class="f" id="sAddr" value="${g('shopAddress')}"></div><div><label class="l">Phone</label><input class="f" id="sPhone" value="${g('shopPhone')}"></div>
    <div><label class="l">Email</label><input class="f" id="sEmail" value="${g('shopEmail')}"></div><div><label class="l">GSTIN</label><input class="f" id="sGstin" value="${g('shopGstin')}"></div>
    <div><label class="l">Licence No 1</label><input class="f" id="sLic1" value="${g('shopLic1')}"></div><div><label class="l">Licence No 2</label><input class="f" id="sLic2" value="${g('shopLic2')}"></div>
    <div><label class="l">Printed By</label><input class="f" id="sPby" value="${esc(DB.getSetting('printedBy', 'ADMIN'))}"></div><div><label class="l">Signature line</label><input class="f" id="sSign" value="${esc(DB.getSetting('signText', 'For Sig of Qualified Person'))}"></div>
    <div><label class="l">GST place of supply</label><input class="f" id="sPos" value="${esc(DB.getSetting('placeOfSupply', '19-West Bengal'))}"></div>
    <div><label class="l">0% GST sales count as</label><select class="f" id="sZero"><option value="NIL">Nil rated</option><option value="EXEMPT">Exempted</option></select></div>
    <div><label class="l">Theme</label><select class="f" id="sTheme"><option value="">Same as device</option><option value="light">Light</option><option value="dark">Dark</option></select></div>
    <div style="grid-column:1/-1"><label class="l">Terms &amp; Conditions (one per line)</label><textarea class="f" id="sTerms" rows="4">${esc(DB.getSetting('terms', Sales.DEFAULT_TERMS))}</textarea></div></div>
    <div class="row-flex" style="margin-top:12px"><button class="btn pri" id="sShopSave">Save</button></div></div>

  <div class="card"><h2>💾 Data</h2>
    <p class="small muted" style="margin-top:0">${DB.D.purchases.length.toLocaleString('en-IN')} bill lines · ${DB.D.parties.length} distributors · ${DB.D.sales.length} sales invoices (${DB.D.saleItems.length} lines) · ${DB.D.adjust.length} stock adjustments. Data is stored on this device. Download a backup regularly.</p>
    <div class="row-flex"><button class="btn pri" id="sImp">⬆ Import Excel workbook (.xlsm)</button><button class="btn" id="sExp">⬇ Export to Excel</button>
      <button class="btn" id="sCsv">📱 View as Sheet (CSV)</button>
      <button class="btn" id="sBak">⬇ Download backup</button><button class="btn" id="sRes">⬆ Restore backup</button><button class="btn bad" id="sWipe">Delete all data</button></div>
    <p class="small muted" style="margin-top:6px">📱 <b>View as Sheet</b> makes a CSV file that opens in the free Google Sheets app on any phone — no Excel or computer needed.</p>
    <div id="impHist" class="small muted" style="margin-top:8px"></div>
    <p class="small muted">Use the backup file to move your data between the shop PC and your phone.</p>
    <div style="border-top:1px solid var(--line);margin-top:12px;padding-top:12px">
      <label class="row-flex small"><input type="checkbox" id="sKeepImg"> Keep the scanned bill photo on this device (so you can open the original bill later)</label>
      <div class="row-flex" style="margin-top:10px"><span id="sStorage" class="small muted">Checking storage…</span><span class="grow"></span><button class="btn" id="sClearImg">Clear bill photos</button></div>
      <p class="small muted" style="margin-top:6px">Turning this off keeps only the bill <b>data</b> (medicines, prices, batches) and uses almost no space. Clearing photos never deletes any bill data.</p>
    </div></div>
  <div class="card" id="sec-backup"><h2>💾 Backup safety</h2>
    <p class="small muted" id="bkStatus" style="margin-top:0">Checking…</p>
    <div class="row-flex" style="flex-wrap:wrap;gap:8px">
      <button class="btn pri" id="bkNow">💾 Back up to phone</button>
      <button class="btn" id="bkDriveMain">☁ Google Drive backup</button>
      <button class="btn" id="bkDriveRestore">⬇ Restore from Drive</button>
    </div>
    <div class="row-flex" style="margin-top:8px"><button class="btn sm" id="bkDriveOff" style="display:none">Turn off Drive backup</button></div>
    <p class="small muted" id="bkDriveMsg" style="margin-top:8px"></p>
    <p class="small muted">Google Drive backup uses the same Google Client ID as the Drive bills folder (below). The backup stays in <b>your own Drive</b> and updates by itself whenever the phone is online — so even a lost or reset phone can be recovered.</p>
  </div>
  <div class="card"><h2>📥 Opening stock</h2>
    <p class="small muted" style="margin-top:0">Bring a shop's <b>current stock</b> in from a simple Excel/CSV file — works with <b>any other software</b> (export the stock list), or just type it into the template. Added as <b>opening stock</b> with the right GST for selling; it is <b>not</b> counted as a GST purchase (no wrong ITC).</p>
    <div class="row-flex"><button class="btn pri" id="sOpenStock">📥 Opening stock import</button><span id="sOpenInfo" class="small muted"></span></div>
  </div>
  <div class="card"><h2>📷 Barcode billing</h2>
    <p class="small muted" style="margin-top:0">On the <b>Sales Invoice</b> screen, tap <b>📷 Scan barcode</b> to add a medicine by scanning the barcode on its strip or box. The first time you scan a product you link it to a medicine once; after that, scanning adds it automatically. Works best in Chrome on an Android phone.</p>
    <div class="row-flex" style="gap:8px;flex-wrap:wrap"><span class="small" id="bcCount"></span><span class="grow"></span><button class="btn" id="bcManage">Manage linked barcodes</button></div>
  </div>`;
  $('sTheme').value = DB.getSetting('theme', '') || '';
  { const m = (window.Barcode ? Barcode.map() : {}), n = Object.keys(m).length; const el = $('bcCount'); if (el) el.innerHTML = n ? '<b>' + n + '</b> barcode' + (n > 1 ? 's' : '') + ' linked to medicines on this device.' : 'No barcodes linked yet.'; }
  if ($('bcManage')) $('bcManage').onclick = () => manageBarcodes();
  if ($('sOpenStock')) {
    const os = Importer.openingSummary();
    if ($('sOpenInfo')) $('sOpenInfo').innerHTML = os.n ? 'Now: <b>' + os.n + '</b> opening line(s) · ' + money(os.value) : '';
    $('sOpenStock').onclick = () => openingStockFlow();
  }
  if ($('bkNow') && typeof Backup !== 'undefined') {
    const dtxt = d => d === Infinity ? 'never' : (Math.floor(d) <= 0 ? 'today' : Math.floor(d) + ' day(s) ago');
    const refreshBk = () => {
      const s = Backup.status();
      $('bkStatus').innerHTML = 'Last backup: <b>' + dtxt(s.lastBackupDays) + '</b>. Google Drive backup is ' +
        (s.driveOn ? '<b class="pos">ON</b> (last ' + dtxt(s.lastDriveDays) + ')' : '<b>off</b>') + '.';
      $('bkDriveMain').textContent = s.driveOn ? '☁ Back up to Drive now' : '☁ Turn on Google Drive backup';
      $('bkDriveOff').style.display = s.driveOn ? '' : 'none';
      $('bkDriveRestore').style.display = s.hasClientId ? '' : 'none';
    };
    refreshBk();
    $('bkNow').onclick = async () => { try { await Backup.localDownload(); toast('Backup saved to your phone ✓'); } catch (e) { toast('Backup failed', 4000); } refreshBk(); };
    $('bkDriveMain').onclick = async () => {
      const s = Backup.status();
      if (!s.hasClientId) { if (await ask('Google Client ID needed', 'Google Drive backup needs your Google Client ID — the same one as the Drive bills folder. Set it up now?', 'Open Drive settings')) go('settings', { s: 'drive' }); return; }
      if (s.driveOn) { $('bkDriveMsg').textContent = 'Backing up to Google Drive…'; try { await Backup.driveUpload(true); toast('Backed up to Google Drive ✓'); $('bkDriveMsg').textContent = ''; } catch (e) { toast(e.message || 'Drive backup failed', 6000); $('bkDriveMsg').textContent = ''; } refreshBk(); return; }
      $('bkDriveMsg').textContent = 'Connecting to Google Drive…';
      try { await Backup.connect(); toast('Google Drive backup turned on ✓', 4000); } catch (e) { toast(e.message || 'Could not connect', 6000); }
      $('bkDriveMsg').textContent = ''; refreshBk();
    };
    $('bkDriveOff').onclick = async () => { if (await ask('Turn off Drive backup', 'Stop backing up to Google Drive? Your existing Drive backup is kept, but it will not update any more.', 'Turn off')) { await Backup.turnOff(); toast('Drive backup turned off'); refreshBk(); } };
    $('bkDriveRestore').onclick = async () => {
      try {
        $('bkDriveMsg').textContent = 'Fetching backup from Google Drive…';
        const obj = await Backup.driveFetchBackup();
        $('bkDriveMsg').textContent = '';
        if (!await ask('Restore from Drive', 'Replace ALL data on this device with the Google Drive backup from ' + String(obj.at || '?').slice(0, 10) + '?', 'Restore', true)) return;
        await DB.importBackup(obj); await Backup.markLocal(); toast('Restored from Google Drive ✓'); render();
      } catch (e) { $('bkDriveMsg').textContent = ''; toast(e.message || 'Restore failed', 6000); }
    };
  }
  $('sRenew').onclick = () => (onTrial && License.plansDialog) ? License.plansDialog() : License.renewDialog();
  if ($('sAiSave')) $('sAiSave').onclick = async () => { for (const [k, id] of [['openaiKey', 'sOpenaiKey'], ['openaiModel', 'sOpenaiModel']]) await DB.setSetting(k, $(id).value.trim()); $('sAiMsg').innerHTML = '<span class="pos">Saved</span>'; };
  if ($('sProvider')) {
    const provNow = () => { const p = AI.PROVIDERS.find(p => p.id === AI.activeProvider()); if ($('sProvNow')) $('sProvNow').innerHTML = 'Bills are read with <b>' + esc(p ? p.name : 'the AI') + '</b>' + (AI.activeProvider() === 'claude' ? '' : (DB.getSetting('claudeKey', '') ? '' : ' — add a Claude key below for the most accurate reading.')); };
    $('sProvider').value = DB.getSetting('aiProvider', '') || '';
    $('sProvider').onchange = async () => { await DB.setSetting('aiProvider', $('sProvider').value); provNow(); toast('Reader set'); };
    provNow();
  }
  if ($('sClaudeSave')) $('sClaudeSave').onclick = async () => { await DB.setSetting('claudeKey', $('sClaudeKey').value.trim()); await DB.setSetting('claudeModel', $('sClaudeModel').value.trim()); if ($('sProvNow') && $('sProvider')) { $('sProvider').dispatchEvent(new Event('change')); } $('sClaudeMsg').innerHTML = '<span class="pos">Saved</span>'; };
  if ($('sClaudeTest')) $('sClaudeTest').onclick = async () => {
    await DB.setSetting('claudeKey', $('sClaudeKey').value.trim()); await DB.setSetting('claudeModel', $('sClaudeModel').value.trim());
    const key = $('sClaudeKey').value.trim(), model = $('sClaudeModel').value.trim() || AI.CLAUDE_DEFAULT_MODEL;
    if (!key) return $('sClaudeMsg').innerHTML = '<span class="neg">Paste your Claude key first.</span>';
    $('sClaudeMsg').innerHTML = '<span class="spin"></span> Testing…';
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }, body: JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }) });
      if (r.ok) { $('sClaudeMsg').innerHTML = '<span class="pos">✔ Key works. Set the Reader above to Claude (or Automatic).</span>'; }
      else { let m = ''; try { m = (await r.json()).error.message; } catch (e) {} $('sClaudeMsg').innerHTML = '<span class="neg">✖ ' + esc(AI.claudeErr(r.status, m)) + '</span>'; }
    } catch (e) { $('sClaudeMsg').innerHTML = '<span class="neg">✖ ' + esc(e.message) + '</span>'; }
  };
  if ($('sqlCopy')) $('sqlCopy').onclick = () => { navigator.clipboard.writeText(SYNC_SQL).then(() => toast('SQL copied')); };
  $('syMake').onclick = () => { $('syShop').value = 'shop_' + Array.from(crypto.getRandomValues(new Uint8Array(18))).map(b => b.toString(36)).join('').slice(0, 24); };
  $('syConnect').onclick = async () => {
    let url = $('syUrl').value.trim(); const key = $('syKey').value.trim(), shop = $('syShop').value.trim();
    if (!url || !key || !shop) return $('syMsg').innerHTML = '<span class="neg">Fill all three boxes (or press Make a Shop ID).</span>';
    url = (Sync.normUrl ? Sync.normUrl(url) : url); if ($('syUrl')) $('syUrl').value = url;   // force https:// so it can't fail as "Failed to fetch"
    $('syMsg').innerHTML = '<span class="spin"></span> Checking…';
    try {
      await Sync.test(url, key, shop);
      await DB.setSetting('syncUrl', url); await DB.setSetting('syncKey', key); await DB.setSetting('syncShop', shop);
      $('syMsg').innerHTML = '<span class="pos">Connected. Syncing…</span>';
      await Sync.start(() => { if (!['bill', 'sale'].includes(route().page)) render(); else renderNav(); });
      toast('Live sync is on'); updateSyncDot();
    } catch (e) { $('syMsg').innerHTML = '<span class="neg">' + esc(e.message) + '</span>'; }
  };
  $('syRepair').onclick = async () => {
    if (!Sync.enabled()) return toast('Connect sync first');
    $('syMsg').innerHTML = '<span class="spin"></span> Repairing… (re-checking every record)';
    try { const r = await Sync.repair(); $('syMsg').innerHTML = '<span class="pos">Done. Both devices now match.' + (r && r.removed ? ' Removed ' + r.removed + ' duplicate(s).' : '') + '</span>'; toast('Sync repaired' + (r ? ' · ' + r.pushed + ' sent' + (r.removed ? ', ' + r.removed + ' duplicate(s) removed' : '') : '')); renderNav(); }
    catch (e) { $('syMsg').innerHTML = '<span class="neg">' + esc(e.message) + '</span>'; }
  };
  $('syDisc').onclick = async () => {
    if (!await ask('Disconnect sync', 'Stop syncing on this device? The data stays here, but changes will no longer travel to or from other devices until you connect again.', 'Disconnect')) return;
    Sync.stop(); await DB.setSetting('syncUrl', ''); await DB.setSetting('syncKey', ''); await DB.setSetting('syncShop', '');
    toast('Sync disconnected'); render();
  };
  if ($('sPwSet')) $('sPwSet').onclick = () => passwordDialog(false);
  if ($('sPwChange')) $('sPwChange').onclick = () => passwordDialog(true);
  if ($('sPwOff')) $('sPwOff').onclick = async () => { if (await ask('Remove password', 'Remove the app password? The app will open without asking.', 'Remove', true)) { await License.setPassword(''); toast('Password removed'); render(); } };
  $('sZero').value = DB.getSetting('zeroGstAs', 'NIL') || 'NIL';
  (function(){ const imp = DB.getSetting('imports', []); const el = $('impHist'); if (!el) return;
    el.innerHTML = imp.length ? '📄 Imported files (duplicates are skipped): ' + imp.map(i => esc(i.name)).join(', ') + ' <a href="#" id="impClr">Allow re-import</a>' : 'No Excel files imported yet. Importing adds to your data; the same file is skipped.';
    const c = $('impClr'); if (c) c.onclick = async e => { e.preventDefault(); if (await ask('Allow re-import', 'Forget the list of imported files? You will then be able to import any of them again (which may add duplicate lines).', 'Allow re-import')) { await DB.setSetting('imports', []); toast('Import history cleared'); PAGES.settings(route().q); } };
  })();
  if ($('sKeepImg')) {
    $('sKeepImg').checked = DB.getSetting('keepImages', true);
    $('sKeepImg').onchange = async () => { await DB.setSetting('keepImages', $('sKeepImg').checked); toast('Saved'); };
    const showStorage = async () => {
      const im = await DB.imagesInfo(); let line = im.count + ' bill photo(s), ' + (im.bytes / 1048576).toFixed(1) + ' MB on this device';
      if (navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate(); if (e.usage) line += ' · app total ' + (e.usage / 1048576).toFixed(1) + ' MB'; }
      if ($('sStorage')) $('sStorage').textContent = line;
    };
    showStorage();
    $('sClearImg').onclick = async () => { const im = await DB.imagesInfo(); if (!im.count) return toast('No bill photos stored'); if (await ask('Clear bill photos', 'Delete ' + im.count + ' stored bill photo(s) (' + (im.bytes / 1048576).toFixed(1) + ' MB)?\nAll bill DATA stays. Only the original pictures are removed.', 'Clear photos', true)) { await DB.clearImages(); toast('Bill photos cleared'); showStorage(); } };
  }
  if (q.get('s')) setTimeout(() => { const el = $('sec-' + q.get('s')); if (el) el.scrollIntoView({ behavior: 'smooth' }); }, 50);
  if ($('sKeySave')) $('sKeySave').onclick = async () => { await DB.setSetting('geminiKey', $('sKey').value.trim()); await DB.setSetting('geminiModel', $('sModel').value.trim()); toast('Saved'); };
  if ($('sKeyTest')) $('sKeyTest').onclick = async () => {
    await DB.setSetting('geminiKey', $('sKey').value.trim()); await DB.setSetting('geminiModel', $('sModel').value.trim());
    $('sKeyMsg').innerHTML = '<span class="spin"></span> Testing…';
    try {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent($('sModel').value.trim() || AI.GEMINI_DEFAULT_MODEL), { headers: { 'x-goog-api-key': $('sKey').value.trim() } });
      $('sKeyMsg').innerHTML = r.ok ? '<span class="pos">✔ Key works. Bills can be read.</span>' : '<span class="neg">✖ ' + esc(((await r.json()).error || {}).message || r.status) + '</span>';
    } catch (e) { $('sKeyMsg').innerHTML = '<span class="neg">✖ No internet connection</span>'; }
  };
  const saveDrive = async () => { await DB.setSetting('driveClientId', $('sCid').value.trim()); await DB.setSetting('driveFolder', $('sFolder').value.trim()); await DB.setSetting('autoRead', $('sAuto').checked); };
  $('sDrSave').onclick = async () => { await saveDrive(); toast('Saved'); };
  $('sDrTest').onclick = async () => {
    await saveDrive(); $('sDrMsg').innerHTML = '<span class="spin"></span> Connecting…';
    try { const f = await AI.driveList(); $('sDrMsg').innerHTML = '<span class="pos">✔ Connected. ' + f.length + ' bill file(s) in the folder.</span>'; PAGES.scan._checked = false; }
    catch (e) { $('sDrMsg').innerHTML = '<span class="neg">✖ ' + esc(e.message) + '</span>'; }
  };
  $('sShopSave').onclick = async () => {
    for (const [k, id] of [['shopName', 'sShop'], ['shopAddress', 'sAddr'], ['shopPhone', 'sPhone'], ['shopEmail', 'sEmail'], ['shopGstin', 'sGstin'], ['shopLic1', 'sLic1'], ['shopLic2', 'sLic2'],
      ['printedBy', 'sPby'], ['signText', 'sSign'], ['placeOfSupply', 'sPos'], ['zeroGstAs', 'sZero'], ['terms', 'sTerms']]) await DB.setSetting(k, $(id).value.trim());
    await DB.setSetting('theme', $('sTheme').value); applyTheme(); renderNav(); toast('Saved'); };
  if ($('sCounter')) {
    const refreshPrev = () => { const v = $('sCounter').value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); $('sCounter').value = v; };
    $('sCounter').oninput = refreshPrev;
    $('sCounterSave').onclick = async () => {
      const code = $('sCounter').value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      await DB.setSetting('counterCode', code);
      $('sCounter').value = code;
      if ($('sCounterPreview')) $('sCounterPreview').value = Sales.nextInvoiceNo();
      $('sCounterMsg').textContent = code ? 'Saved — this device now bills ' + Sales.nextInvoiceNo() + ' onward.' : 'Saved — plain INV numbering.';
      toast('Counter code saved');
    };
  }
  $('sImp').onclick = importExcelFlow;
  $('sExp').onclick = () => Importer.exportWorkbook().catch(e => toast(e.message));
  $('sCsv').onclick = () => {
    modal(`<h3>📱 View as Sheet (CSV) <button class="btn sm x" onclick="closeModal()">✕</button></h3>
      <p class="small muted">Pick what to download. The file opens in the free <b>Google Sheets</b> app on any phone — no Excel or computer needed.</p>
      <div class="row-flex" style="flex-direction:column;gap:8px;align-items:stretch">
        <button class="btn pri" id="csvStock">📦 Current Stock</button>
        <button class="btn pri" id="csvSales">🧾 Sales</button></div>`);
    $('csvStock').onclick = () => { try { download('RxBook-stock-' + DB.todayISO() + '.csv', new Blob([Importer.stockCsv()], { type: 'text/csv' })); closeModal(); toast('Stock sheet downloaded'); } catch (e) { toast(e.message, 5000); } };
    $('csvSales').onclick = () => { try { download('RxBook-sales-' + DB.todayISO() + '.csv', new Blob([Importer.salesCsv()], { type: 'text/csv' })); closeModal(); toast('Sales sheet downloaded'); } catch (e) { toast(e.message, 5000); } };
  };
  $('sBak').onclick = async () => { if (typeof Backup !== 'undefined') { await Backup.localDownload(); toast('Backup downloaded ✓'); } else { download('rxbook-backup-' + DB.todayISO() + '.json', new Blob([JSON.stringify(await DB.exportBackup())], { type: 'application/json' })); } };
  $('sRes').onclick = async () => {
    if (!License.guardWrite()) return;
    const [f] = await pickFile('.json,application/json'); if (!f) return;
    try { const obj = JSON.parse(await f.text()); if (!await ask('Restore backup', 'Replace ALL data on this device with the backup from ' + (obj.at || '?').slice(0, 10) + '?', 'Restore', true)) return; await DB.importBackup(obj); toast('Backup restored'); render(); }
    catch (e) { toast(e.message, 5000); }
  };
  $('sWipe').onclick = async () => { if (!License.guardWrite()) return; if (await ask('Delete all data', 'Delete ALL bills, distributors, stock and sales on this device? Download a backup first.', 'Delete everything', true)) { await DB.clearStores(['parties', 'purchases', 'sales', 'saleItems', 'adjust', 'adjustUndone', 'inbox']); toast('All data deleted'); render(); } };
};
async function importExcelFlow() {
  if (!License.guardWrite()) return;
  const [f] = await pickFile('.xlsm,.xlsx,.xls'); if (!f) return;
  modal('<h3><span class="spin"></span> Reading ' + esc(f.name) + '…</h3><p class="muted small" id="impMsg">This can take a few seconds.</p>');
  try {
    // same file before? (match by exact contents, so a renamed copy is still caught)
    const buf = await f.arrayBuffer();
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(b => b.toString(16).padStart(2, '0')).join('');
    const imports = DB.getSetting('imports', []);
    const dup = imports.find(i => i.hash === hash);
    if (dup) { closeModal(); return toast('This file was already imported on ' + dup.at.slice(0, 10) + ' — skipped so nothing is duplicated.', 6000); }

    const x = await Importer.importWorkbook(f, m => { const e = $('impMsg'); if (e) e.textContent = m; });
    const val = x.purchases.reduce((a, l) => a + l.net, 0);
    closeModal();
    const cur = DB.D.purchases.length;
    if (!await ask('Import workbook', `Found ${x.report.sheets} distributor sheets with ${x.purchases.length.toLocaleString('en-IN')} bill lines (${money(val)}), ${x.parties.length} distributors, ${x.saleItems.length} sale lines and ${x.adjust.length} stock adjustments.\n\n${cur ? 'These will be ADDED to your current ' + cur.toLocaleString('en-IN') + ' bill lines. Lines already in the app are skipped, so nothing is duplicated.' : 'This will load the data into the app.'}`, cur ? 'Add to my data' : 'Import')) return;
    modal('<h3><span class="spin"></span> Saving…</h3>');
    const rep = await Importer.applyImport(x);
    imports.push({ name: f.name, size: f.size, hash, at: new Date().toISOString(), added: rep.purchases, skipped: rep.pSkip });
    await DB.setSetting('imports', imports);
    closeModal();
    toast('Added ' + rep.purchases.toLocaleString('en-IN') + ' new bill lines' + (rep.pSkip ? ', skipped ' + rep.pSkip.toLocaleString('en-IN') + ' already present' : '') + (rep.parties ? ' · ' + rep.parties + ' new distributors' : ''), 6000);
    go('dashboard'); render();
  } catch (e) { closeModal(); toast((e && e.message) ? e.message : 'Import failed. Please check the file and try again.', 6000); console.error(e); }
}
function updateSyncDot() {
  const el = $('syncDot'); if (!el) return;
  if (typeof Sync === 'undefined') { el.innerHTML = ''; return; }
  const s = Sync.state, on = Sync.enabled();
  const map = { off: ['', 'Not connected'], connecting: ['#f5b454', 'Connecting…'], ok: ['#2fbf71', 'Synced' + (s.pending ? ' · ' + s.pending + ' to send' : '')], error: ['#ff5c5c', 'Sync error'], offline: ['#93a3ab', 'Offline — will catch up'] };
  const [c, t] = on ? (map[s.state] || map.connecting) : map.off;
  el.innerHTML = on ? `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${c};margin-right:6px"></span>${t}` : '';
}
function passwordDialog(change) {
  modal(`<h3>${change ? 'Change' : 'Set'} app password <button class="btn sm x" onclick="closeModal()">✕</button></h3>
    ${change ? '<label class="l">Current password</label><input class="f" type="password" id="pwOld" autocomplete="off"><div style="height:8px"></div>' : ''}
    <label class="l">New password</label><input class="f" type="password" id="pwNew" autocomplete="off">
    <label class="l" style="margin-top:8px">Repeat new password</label><input class="f" type="password" id="pwNew2" autocomplete="off">
    <div id="pwMsg" class="small neg" style="margin:8px 0;min-height:18px"></div>
    <div class="row-flex" style="justify-content:flex-end"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn pri" id="pwSave">Save</button></div>
    <p class="muted small">If it is forgotten, your provider's reset code clears it, or restore a backup on a fresh install. Keep a backup.</p>`);
  $('pwSave').onclick = async () => {
    if (change && !await License.checkPassword($('pwOld').value)) return $('pwMsg').textContent = 'Current password is wrong.';
    const a = $('pwNew').value, b = $('pwNew2').value;
    if (a.length < 4) return $('pwMsg').textContent = 'Use at least 4 characters.';
    if (a !== b) return $('pwMsg').textContent = 'The two passwords do not match.';
    await License.setPassword(a); closeModal(); toast('Password saved'); render();
  };
}
/* Show a refresh banner when a newer version has been deployed to the same link */
let _updateShown = false;
async function checkForUpdate() {
  if (_updateShown || !location.protocol.startsWith('http')) return;
  try {
    const r = await fetch('sw.js?_=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return;
    const m = (await r.text()).match(/const VERSION = '([^']+)'/);
    if (m && m[1] && m[1] !== APP_VERSION) showUpdateBar();
  } catch (e) {}
}
function showUpdateBar() {
  _updateShown = true;
  const el = $('updateBar');
  el.innerHTML = '<div><b>New version available</b><small>Refresh to get the latest</small></div><button id="updNow">Refresh</button><button class="x" id="updLater" aria-label="Later">✕</button>';
  el.classList.add('on');
  $('updNow').onclick = async () => {
    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) { await reg.update(); if (reg.waiting) reg.waiting.postMessage('SKIP_WAITING'); }
      }
    } catch (e) {}
    setTimeout(() => location.reload(), 1200);   // controllerchange usually reloads first; this is the fallback
  };
  $('updLater').onclick = () => el.classList.remove('on');
}
function applyTheme() { const t = DB.getSetting('theme', ''); if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; updateThemeBtn(); }
function updateThemeBtn() { const b = $('themeBtn'); if (!b) return; const t = DB.getSetting('theme', ''); const icon = t === 'dark' ? '☀️' : t === 'light' ? '🌙' : '🌗'; const tip = t === 'dark' ? 'Night mode — tap for day' : t === 'light' ? 'Day mode — tap for night' : 'Auto (follows device) — tap to change'; b.textContent = icon; b.title = tip; b.setAttribute('aria-label', tip); }
async function cycleTheme() { const order = ['', 'light', 'dark']; const cur = DB.getSetting('theme', ''); const next = order[(order.indexOf(cur) + 1) % order.length]; await DB.setSetting('theme', next); applyTheme(); const s = $('sTheme'); if (s) s.value = next; toast(next === 'dark' ? '🌙 Night mode' : next === 'light' ? '☀️ Day mode' : '🌗 Auto theme'); }

/* ================= start ================= */
(async () => {
  try { await DB.loadAll(); }
  catch (e) {
    if (window.__recover) return window.__recover('This browser blocked local storage, so the app cannot open here. Use normal Chrome or Edge (not a private/incognito window), then tap Reload.');
    try { $('page').innerHTML = '<div class="note bad">This browser blocked local storage. Open it in Chrome or Edge (not a private window).</div>'; } catch (e2) {}
    return;
  }
  try {
    applyTheme();
    try { const gm = DB.getSetting('geminiModel', ''); if (gm && AI.GEMINI_RETIRED && AI.GEMINI_RETIRED.includes(gm)) await DB.setSetting('geminiModel', AI.GEMINI_DEFAULT_MODEL); } catch (e) {}
    try { if (DB.getSetting('geminiModel', '') === 'gemini-3.5-flash-lite') await DB.setSetting('geminiModel', AI.GEMINI_DEFAULT_MODEL); } catch (e) {}   // move off the weakest model (reads bills poorly)
    try { const stuck = DB.D.inbox.filter(x => x.status === 'reading'); if (stuck.length) { stuck.forEach(x => { x.status = 'new'; x.error = ''; }); await DB.putMany('inbox', stuck); } } catch (e) {}
    if (typeof License !== 'undefined') await License.licenseStart();
    render();
    if (typeof Sync !== 'undefined') { Sync.onStatus(updateSyncDot); if (Sync.enabled()) Sync.start(() => { if (!['bill', 'sale'].includes(route().page)) render(); else renderNav(); }); }
    if (typeof Backup !== 'undefined') { Backup.autoMaybe(); if (Backup.dueForReminder() && !Backup.naggedToday()) setTimeout(backupReminder, 1800); }
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      // when a new version takes control, reload once so the fresh app shows (not on first install)
      if (navigator.serviceWorker.controller) {
        let _swReloaded = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => { if (_swReloaded) return; _swReloaded = true; location.reload(); });
      }
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
    }
    setTimeout(checkForUpdate, 8000);                                   // soon after opening
    setInterval(checkForUpdate, 20 * 60 * 1000);                        // every 20 min while open
    document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForUpdate(); });   // when reopened
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});   // ask the browser not to clear the data
  } catch (e) {
    console.error('startup error', e);
    if (window.__recover) window.__recover('Something went wrong while opening. Your bills and stock are safe. Tap Reload, or “Reload fresh” to load the newest version.');
  }
})();
