/* Profit report: Gross profit = Sales − Cost of goods sold (at purchase price).
   Cost per pack comes from stock() (purchase Net ÷ packs bought, GST included), matched
   by medicine+batch, falling back to the medicine's average purchase cost when the exact
   batch isn't found. Returns carry negative qty and net, so they reduce profit on their own.
   This is GROSS profit — it does NOT subtract shop expenses (rent, salary, electricity). */
'use strict';
(function () {
  function costMaps() {
    const st = DB.stock().rows, byBatch = new Map(), byItem = new Map();
    st.forEach(r => {
      if (r.unit > 0) byBatch.set(r.key, r.unit);
      const it = byItem.get(r.name) || { cost: 0, packs: 0 };
      it.cost += r.cost; it.packs += (r.pur + r.free);
      byItem.set(r.name, it);
    });
    const itemUnit = new Map();
    byItem.forEach((v, k) => itemUnit.set(k, v.packs > 0 ? v.cost / v.packs : 0));
    return { byBatch, itemUnit };
  }
  function unitCost(maps, item, batch) {
    const k = DB.normKey(item) + '|' + DB.batchKey(batch);
    if (maps.byBatch.has(k)) return maps.byBatch.get(k);
    return maps.itemUnit.get(DB.normKey(item)) || 0;
  }

  function report(ym, maps) {
    maps = maps || costMaps();
    const inPeriod = d => !ym || (d || '').slice(0, 7) === ym;
    let sales = 0, cost = 0, unknownPacks = 0; const unknownItems = new Set(), byMed = new Map();
    DB.D.saleItems.forEach(s => {
      if (!s.item || !inPeriod(s.date)) return;
      const qty = N(s.qtyPacks), rev = N(s.net), u = unitCost(maps, s.item, s.batch), c = u * qty;
      sales += rev; cost += c;
      if (!(u > 0) && qty > 0) { unknownPacks += qty; unknownItems.add(DB.normKey(s.item)); }
      const key = DB.normKey(s.item), row = byMed.get(key) || { name: s.item, qty: 0, sales: 0, cost: 0, hasCost: false };
      row.qty += qty; row.sales += rev; row.cost += c; if (u > 0) row.hasCost = true; if (s.item) row.name = s.item;
      byMed.set(key, row);
    });
    const meds = [...byMed.values()].map(r => ({ ...r, qty: DB.r2x(r.qty), sales: DB.r2x(r.sales), cost: DB.r2x(r.cost), profit: DB.r2x(r.sales - r.cost), margin: r.sales > 0 ? DB.r2x((r.sales - r.cost) / r.sales * 100) : 0 })).sort((a, b) => b.profit - a.profit);
    return { sales: DB.r2x(sales), cost: DB.r2x(cost), profit: DB.r2x(sales - cost), margin: sales > 0 ? DB.r2x((sales - cost) / sales * 100) : 0, meds, unknownPacks: DB.r2x(unknownPacks), unknownItems: unknownItems.size };
  }

  function trend(n) {
    const maps = costMaps(), now = new Date(), arr = [];
    for (let i = n - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const ym = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
      const r = report(ym, maps);
      arr.push({ ym, label: d.toLocaleDateString('en-IN', { month: 'short' }), profit: r.profit, sales: r.sales });
    }
    return arr;
  }

  PAGES.profit = q => {
    const get = k => q ? (typeof q.get === 'function' ? q.get(k) : q[k]) : null;
    const now = new Date(), curYM = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
    const ym = get('m') === 'all' ? '' : (get('m') || curYM);
    setTop('Profit report', '');
    if (!DB.D.purchases.length && !DB.D.saleItems.length) {
      $('page').innerHTML = `<div class="empty">No sales or purchases yet. Record some bills first, then your profit will show here.</div>`;
      return;
    }
    const maps = costMaps(), rep = report(ym, maps), tr = trend(6);
    const maxP = Math.max(1, ...tr.map(t => Math.abs(t.profit)));
    const label = ym ? new Date(ym + '-01').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) : 'All time';
    $('page').innerHTML = `
      <div class="card"><div class="row-flex" style="gap:10px;align-items:center;flex-wrap:wrap">
        <label class="l" style="margin:0">Month</label>
        <input class="f" id="pfMonth" type="month" value="${esc(ym || curYM)}" style="width:auto">
        <a href="#/profit?m=all" class="btn ${ym ? '' : 'pri'}">All time</a>
        <span class="grow"></span><span class="muted small">${esc(label)}</span>
      </div></div>

      <div class="kpis">
        <div class="kpi"><span>Sales (revenue)</span><b>${money(rep.sales)}</b><small>what customers paid</small></div>
        <div class="kpi"><span>Cost of goods sold</span><b>${money(rep.cost)}</b><small>purchase price of what sold</small></div>
        <div class="kpi ${rep.profit >= 0 ? 'ok' : 'bad'}"><span>Gross profit</span><b class="${rep.profit >= 0 ? 'pos' : 'neg'}">${money(rep.profit)}</b><small>Sales − cost</small></div>
        <div class="kpi"><span>Margin</span><b>${rep.margin}%</b><small>profit ÷ sales</small></div>
      </div>
      <div class="note">Gross profit <b>${money(rep.profit)}</b> = Sales ${money(rep.sales)} − Cost of goods ${money(rep.cost)}. This does <b>not</b> subtract shop expenses like rent, salary or electricity — your take-home is lower.</div>
      ${rep.unknownItems ? `<div class="note warn">⚠️ ${rep.unknownItems} medicine(s) sold have no purchase cost on record (${qty0(rep.unknownPacks)} pack(s)) — their cost is counted as ₹0, so real profit is a bit lower. Record their purchase bills to fix this.</div>` : ''}

      <div class="card"><h2>Last 6 months</h2>
        <div class="row-flex" style="align-items:flex-end;gap:6px;height:130px;margin-top:8px">
          ${tr.map(t => { const h = Math.round(Math.abs(t.profit) / maxP * 100); return `<div style="flex:1;text-align:center;display:flex;flex-direction:column;justify-content:flex-end;height:100%">
            <div class="small ${t.profit < 0 ? 'neg' : 'muted'}" style="margin-bottom:3px;font-size:10px">${t.profit >= 1000 ? '₹' + Math.round(t.profit / 1000) + 'k' : money(t.profit)}</div>
            <div style="background:${t.profit < 0 ? 'var(--bad,#c0392b)' : 'var(--pri,#0a7)'};height:${Math.max(2, h)}%;border-radius:4px 4px 0 0;opacity:${t.ym === ym ? 1 : .55}"></div>
            <div class="muted small" style="margin-top:4px;font-size:11px">${t.label}</div></div>`; }).join('')}
        </div></div>

      <div class="card"><h2>Profit by medicine <span class="sub">${rep.meds.length}</span></h2>
        <div class="tw"><table class="t"><thead><tr><th class="l">Medicine</th><th class="n">Qty</th><th class="n">Sales</th><th class="n">Cost</th><th class="n">Profit</th><th class="n">Margin</th></tr></thead>
        <tbody>${rep.meds.length ? rep.meds.slice(0, 50).map(r => `<tr><td class="l">${esc(r.name)}${r.hasCost ? '' : ' <span class="muted small">(no cost)</span>'}</td>
          <td class="n">${qty0(r.qty)}</td><td class="n">${money(r.sales)}</td><td class="n">${money(r.cost)}</td>
          <td class="n ${r.profit >= 0 ? 'pos' : 'neg'}">${money(r.profit)}</td><td class="n">${r.margin}%</td></tr>`).join('')
        : '<tr><td colspan="6" class="muted" style="padding:8px">No sales in this period.</td></tr>'}</tbody></table></div>
        ${rep.meds.length > 50 ? `<p class="muted small">Showing top 50 by profit.</p>` : ''}
      </div>
      <p class="muted small">Tip: a negative profit on a medicine usually means it was sold at or below purchase price, or its purchase bill isn't recorded yet.</p>`;
    $('pfMonth').onchange = e => { if (e.target.value) go('profit', { m: e.target.value }); };
  };

  window.Profit = { report, trend, costMaps };
})();
