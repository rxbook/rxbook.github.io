/* Reports: Reorder/Order list, Expiry returns, and Best-selling medicines.
   All built from data already in the app (stock, purchases, sales). */
'use strict';
(function () {
  const daysAgoISO = n => { const d = new Date(); d.setDate(d.getDate() - n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const getp = (q, k) => q ? (typeof q.get === 'function' ? q.get(k) : q[k]) : null;
  const addM = (k, m) => { let y = Math.floor(k / 100), mo = k % 100 + m; while (mo > 12) { mo -= 12; y++; } while (mo < 1) { mo += 12; y--; } return y * 100 + mo; };
  const waText = t => window.open('https://wa.me/?text=' + encodeURIComponent(t), '_blank');
  function copyText(t, el) { (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => { if (el) { const o = el.textContent; el.textContent = '✓ Copied'; setTimeout(() => el.textContent = o, 1500); } }).catch(() => toast('Could not copy')); }

  /* latest distributor for each medicine and each medicine+batch (from purchase bills) */
  function lastDistributor() {
    const byItem = new Map(), byBatch = new Map(), iD = new Map(), bD = new Map();
    for (const l of DB.D.purchases) {
      if (!l.item) continue;
      const it = DB.normKey(l.item), d = l.billDate || '';
      if (l.distributor && d >= (iD.get(it) || '')) { iD.set(it, d); byItem.set(it, l.distributor); }
      const bk = it + '|' + DB.batchKey(l.batch);
      if (d >= (bD.get(bk) || '')) { bD.set(bk, d); byBatch.set(bk, { dist: l.distributor || '', inv: l.invoiceNo || '', date: l.billDate || '' }); }
    }
    return { byItem, byBatch };
  }

  /* ===================== REORDER / ORDER LIST ===================== */
  function reorderData(thresholdDays, coverDays) {
    const stk = DB.stock().rows, remBy = new Map(), names = new Set();
    stk.forEach(r => { names.add(r.name); if (r.rem > 0) remBy.set(r.name, (remBy.get(r.name) || 0) + r.rem); });
    const cut = daysAgoISO(30), sold = new Map();
    DB.D.saleItems.forEach(s => { if (!s.item) return; const q = N(s.qtyPacks); if (q > 0 && (s.date || '') >= cut) { const k = DB.normKey(s.item); sold.set(k, (sold.get(k) || 0) + q); } });
    const dist = lastDistributor().byItem, rows = [];
    names.forEach(name => {
      const s30 = sold.get(name) || 0; if (s30 <= 0) return;      // only medicines that actually sell
      const rem = remBy.get(name) || 0, perDay = s30 / 30, daysLeft = perDay > 0 ? rem / perDay : 999;
      if (daysLeft >= thresholdDays) return;                      // still enough stock
      rows.push({ name, rem: DB.r2x(rem), sold30: DB.r2x(s30), daysLeft: Math.round(daysLeft), order: Math.max(1, Math.ceil(perDay * coverDays - rem)), dist: dist.get(name) || '' });
    });
    return rows.sort((a, b) => a.daysLeft - b.daysLeft || b.sold30 - a.sold30);
  }
  function orderText(rows) {
    const shop = DB.getSetting('shopName', '') || 'My Pharmacy', byD = new Map();
    rows.forEach(r => { const d = r.dist || '(distributor?)'; if (!byD.has(d)) byD.set(d, []); byD.get(d).push(r); });
    let t = shop + ' — Purchase order (' + DB.showDate(DB.todayISO()) + ')\n';
    byD.forEach((list, d) => { t += '\n*' + d + '*\n'; list.forEach((r, i) => t += (i + 1) + '. ' + r.name + ' — ' + qty0(r.order) + ' pack(s)\n'); });
    return t;
  }
  PAGES.reorder = q => {
    const thr = DB.num(DB.getSetting('reorderDays', 15)) || 15, cover = 30;
    const all = reorderData(thr, cover);
    const dists = [...new Set(all.map(r => r.dist).filter(Boolean))].sort();
    const dsel = getp(q, 'd') || '';
    const rows = dsel ? all.filter(r => (r.dist || '') === dsel) : all;
    setTop('Reorder / Order list', '');
    $('page').innerHTML = `
      <div class="card"><div class="row-flex" style="gap:10px;align-items:center;flex-wrap:wrap">
        <label class="l" style="margin:0">Alert when stock is under</label>
        <input class="f" id="roDays" type="number" value="${thr}" style="width:70px"><span class="muted small">days of sales</span>
        <span class="grow"></span>
        <select class="f" id="roDist" style="width:auto"><option value="">All distributors</option>${dists.map(d => `<option value="${esc(d)}" ${d === dsel ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select>
      </div></div>
      <div class="note ${rows.length ? 'warn' : 'ok'}">${rows.length ? '🛒 ' + rows.length + ' medicine(s) are running low — order soon.' : '✅ Nothing is running low right now (based on the last 30 days of sales).'}</div>
      ${rows.length ? `<div class="row-flex" style="gap:8px;margin-bottom:10px"><button class="btn pri" id="roWa">💬 Send order on WhatsApp</button><button class="btn" id="roCopy">📋 Copy list</button></div>
      <div class="card"><div class="tw"><table class="t"><thead><tr><th class="l">Medicine</th><th class="n">In stock</th><th class="n">Sold (30d)</th><th class="n">Days left</th><th class="n">Order</th><th class="l">Distributor</th></tr></thead>
      <tbody>${rows.map(r => `<tr><td class="l">${esc(r.name)}</td><td class="n">${qty0(r.rem)}</td><td class="n">${qty0(r.sold30)}</td>
        <td class="n"><span class="pill ${r.daysLeft <= 3 ? 'bad' : 'warn'}">${r.daysLeft}d</span></td><td class="n"><b>${qty0(r.order)}</b></td><td class="l">${esc(r.dist || '—')}</td></tr>`).join('')}</tbody></table></div></div>
      <p class="muted small">"Order" is a suggestion = about ${cover} days of stock, based on recent sales. Adjust quantities before sending.</p>` : ''}`;
    $('roDays').onchange = async e => { await DB.setSetting('reorderDays', DB.num(e.target.value) || 15); go('reorder', dsel ? { d: dsel } : {}); };
    $('roDist').onchange = e => go('reorder', e.target.value ? { d: e.target.value } : {});
    if ($('roWa')) $('roWa').onclick = () => waText(orderText(rows));
    if ($('roCopy')) $('roCopy').onclick = () => copyText(orderText(rows), $('roCopy'));
  };

  /* ===================== EXPIRY RETURNS ===================== */
  function expReturnData(months) {
    const d = new Date(), ym = d.getFullYear() * 100 + d.getMonth() + 1, limit = addM(ym, months);
    const dist = lastDistributor().byBatch;
    const rows = DB.stock().rows.filter(r => r.rem > 0 && r.exp > 0 && r.exp <= limit).map(r => {
      const bi = dist.get(r.name + '|' + DB.batchKey(r.batch)) || {};
      return { name: r.name, batch: r.batch, exp: r.exp, rem: DB.r2x(r.rem), value: DB.r2x(r.value), expired: r.exp < ym, dist: bi.dist || '', inv: bi.inv || '', billDate: bi.date || '' };
    }).sort((a, b) => a.exp - b.exp || a.name.localeCompare(b.name));
    return { rows, ym };
  }
  function returnText(rows) {
    const shop = DB.getSetting('shopName', '') || 'My Pharmacy', byD = new Map();
    rows.forEach(r => { const d = r.dist || '(distributor?)'; if (!byD.has(d)) byD.set(d, []); byD.get(d).push(r); });
    let t = shop + ' — Expiry return / claim (' + DB.showDate(DB.todayISO()) + ')\n';
    byD.forEach((list, d) => { t += '\n*' + d + '*\n'; list.forEach((r, i) => t += (i + 1) + '. ' + r.name + ' (B:' + r.batch + ', Inv ' + (r.inv || '-') + (r.billDate ? ' dt ' + DB.showDate(r.billDate) : '') + ', Exp ' + DB.expShow(r.exp) + ') — ' + qty0(r.rem) + ' pack(s)\n'); });
    return t;
  }
  PAGES.expreturn = q => {
    const months = DB.num(getp(q, 'm')) || 3;
    const dsel = getp(q, 'd') || '';
    const { rows: all } = expReturnData(months);
    const dists = [...new Set(all.map(r => r.dist).filter(Boolean))].sort();
    const rows = dsel ? all.filter(r => (r.dist || '') === dsel) : all;
    const totVal = DB.r2x(rows.reduce((a, r) => a + r.value, 0)), expiredN = rows.filter(r => r.expired).length;
    setTop('Expiry returns', '');
    $('page').innerHTML = `
      <div class="card"><div class="row-flex" style="gap:8px;align-items:center;flex-wrap:wrap">
        <span class="muted small">Show expiring within</span>
        ${[3, 6, 12].map(m => `<a href="#/expreturn?m=${m}${dsel ? '&d=' + encodeURIComponent(dsel) : ''}" class="btn ${m === months ? 'pri' : ''}">${m} months</a>`).join('')}
        <span class="grow"></span>
        <select class="f" id="erDist" style="width:auto"><option value="">All distributors</option>${dists.map(d => `<option value="${esc(d)}" ${d === dsel ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select>
      </div></div>
      <div class="note ${rows.length ? 'warn' : 'ok'}">${rows.length ? '⏳ ' + rows.length + ' batch(es) in stock expiring within ' + months + ' months · value <b>' + money(totVal) + '</b>' + (expiredN ? ' · ' + expiredN + ' already expired' : '') + '. Return these to the distributor to claim credit.' : '✅ Nothing expiring within ' + months + ' months.'}</div>
      ${rows.length ? `<div class="row-flex" style="gap:8px;margin-bottom:10px"><button class="btn pri" id="erWa">💬 Send return list (WhatsApp)</button><button class="btn" id="erCopy">📋 Copy list</button></div>
      <div class="card"><div class="tw"><table class="t"><thead><tr><th class="l">Medicine</th><th>Batch</th><th>Invoice no</th><th>Invoice date</th><th class="n">In stock</th><th class="n">Value</th><th>Expiry</th><th class="l">Distributor</th></tr></thead>
      <tbody>${rows.map(r => `<tr><td class="l">${esc(r.name)}</td><td>${esc(r.batch)}</td><td>${esc(r.inv || '—')}</td><td>${r.billDate ? DB.showDate(r.billDate) : '—'}</td><td class="n">${qty0(r.rem)}</td><td class="n">${money(r.value)}</td>
        <td><span class="pill ${r.expired ? 'bad' : 'warn'}">${DB.expShow(r.exp)}</span></td><td class="l">${esc(r.dist || '—')}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td class="l"><b>TOTAL</b></td><td></td><td></td><td></td><td></td><td class="n"><b>${money(totVal)}</b></td><td></td><td></td></tr></tfoot></table></div></div>` : ''}`;
    $('erDist').onchange = e => go('expreturn', Object.assign({ m: months }, e.target.value ? { d: e.target.value } : {}));
    if ($('erWa')) $('erWa').onclick = () => waText(returnText(rows));
    if ($('erCopy')) $('erCopy').onclick = () => copyText(returnText(rows), $('erCopy'));
  };

  /* ===================== BEST-SELLING MEDICINES ===================== */
  function topSellers(period) {
    const d = new Date(); let from = '', to = '';
    if (period === '7') from = daysAgoISO(6);
    else if (period === 'month') from = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-01';
    else if (period === 'last') { const lm = new Date(d.getFullYear(), d.getMonth() - 1, 1); from = lm.getFullYear() + '-' + String(lm.getMonth() + 1).padStart(2, '0') + '-01'; to = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-01'; }
    const m = new Map();
    DB.D.saleItems.forEach(s => { if (!s.item) return; const dt = s.date || ''; if (from && dt < from) return; if (to && dt >= to) return; const k = DB.normKey(s.item); const r = m.get(k) || { name: s.item, qty: 0, sales: 0 }; r.qty += N(s.qtyPacks); r.sales += N(s.net); if (s.item) r.name = s.item; m.set(k, r); });
    return [...m.values()].map(r => ({ ...r, qty: DB.r2x(r.qty), sales: DB.r2x(r.sales) })).filter(r => r.qty > 0).sort((a, b) => b.qty - a.qty);
  }
  PAGES.topsell = q => {
    const period = getp(q, 'p') || 'month';
    const labels = { '7': 'Last 7 days', month: 'This month', last: 'Last month', all: 'All time' };
    const rows = topSellers(period), show = rows.slice(0, 50);
    const maxQ = Math.max(1, ...show.map(r => r.qty));
    setTop('Best Selling Medicine', `<button class="btn" onclick="go('saleitems')">← <span class="lbl">Sale Items</span></button>`);
    $('page').innerHTML = `
      <div class="row-flex" style="gap:8px;margin-bottom:12px;flex-wrap:wrap">
        ${Object.keys(labels).map(k => `<a href="#/topsell?p=${k}" class="btn ${k === period ? 'pri' : ''}">${labels[k]}</a>`).join('')}
      </div>
      <div class="card"><h2>Top medicines <span class="sub">${labels[period]}</span></h2>
      ${show.length ? `<div class="tw"><table class="t"><thead><tr><th class="n">#</th><th class="l">Medicine</th><th class="n">Qty sold</th><th class="n">Sales ₹</th><th class="l" style="width:30%">Share</th></tr></thead>
      <tbody>${show.map((r, i) => `<tr><td class="n">${i + 1}</td><td class="l">${esc(r.name)}</td><td class="n"><b>${qty0(r.qty)}</b></td><td class="n">${money(r.sales)}</td>
        <td class="l"><div style="background:var(--pri,#0a7);height:10px;border-radius:5px;width:${Math.round(r.qty / maxQ * 100)}%;min-width:3px"></div></td></tr>`).join('')}</tbody></table></div>
      ${rows.length > 50 ? `<p class="muted small">Showing top 50 of ${rows.length}.</p>` : ''}` : `<div class="empty">No sales in this period.</div>`}
      </div>
      <p class="muted small">Ranked by quantity sold. Use this to keep your fast-movers always in stock.</p>`;
  };

  window.Reports = { reorderData, expReturnData, topSellers };
})();
