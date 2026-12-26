/* Credit Book (Khata): customer & distributor dues.
   Entries live in the 'khata' store: {id, side:'cust'|'dist', party, phone, kind:'take'|'pay', amount, date, note, at}
   - take = taken on credit (customer) / a distributor bill  -> adds to due
   - pay  = money received (customer) / money paid (distributor) -> reduces due
   Due per party = sum(take) - sum(pay). Customers get a due alert; distributors do not.
   Kept on this device and included in backups (not live-synced in this version). */
'use strict';
(function () {
  const daysBetween = (a, b) => (!a || !b) ? 0 : Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  const wa = n => { n = String(n || '').replace(/\D/g, ''); if (n.length === 10) n = '91' + n; return n.length >= 11 ? n : ''; };

  function groups(side) {
    const m = new Map();
    for (const e of DB.D.khata) {
      if (e.side !== side) continue;
      const k = DB.normKey(e.party || ''); if (!k) continue;
      let p = m.get(k);
      if (!p) { p = { key: k, name: e.party || '', phone: '', take: 0, pay: 0, last: 0, firstTake: null, entries: [] }; m.set(k, p); }
      p.entries.push(e);
      if (e.phone) p.phone = e.phone;
      if ((e.at || 0) >= p.last) { p.last = e.at || 0; p.name = e.party || p.name; }
      if (e.kind === 'pay') p.pay += DB.num(e.amount);
      else { p.take += DB.num(e.amount); if (!p.firstTake || (e.date || '') < p.firstTake) p.firstTake = e.date || ''; }
    }
    const arr = [...m.values()];
    arr.forEach(p => { p.take = DB.r2x(p.take); p.pay = DB.r2x(p.pay); p.due = DB.r2x(p.take - p.pay); p.entries.sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.at || 0) - (b.at || 0)); });
    return arr;
  }

  function custDueSummary() {
    const g = groups('cust').filter(p => p.due > 0.5);
    const total = DB.r2x(g.reduce((a, p) => a + p.due, 0));
    const days = DB.num(DB.getSetting('dueAlertDays', 15)) || 15, today = DB.todayISO();
    const overdue = g.filter(p => p.firstTake && daysBetween(p.firstTake, today) >= days);
    return { count: g.length, total, overdue: overdue.length, days };
  }

  function nameSuggest(side) {
    const set = new Set();
    DB.D.khata.forEach(e => { if (e.side === side && e.party) set.add(e.party); });
    if (side === 'dist') DB.D.parties.forEach(p => set.add(p.name));
    else DB.D.sales.forEach(s => { if (s.patient) set.add(s.patient); });
    return [...set].filter(Boolean).sort();
  }

  function remind(p) {
    const ph = wa(p.phone); if (!ph) return toast('Add the customer\'s phone number first');
    const shop = DB.getSetting('shopName', '') || 'our pharmacy';
    const msg = 'Namaste ' + p.name + ', a gentle reminder from ' + shop + '. Your pending due is ' + money(p.due) + '. Kindly clear it at your convenience. Thank you.';
    window.open('https://wa.me/' + ph + '?text=' + encodeURIComponent(msg), '_blank');
  }

  function entryDialog(side, pre) {
    pre = pre || {};
    if (window.License && License.guardWrite && !License.guardWrite()) return;
    const isCust = side === 'cust';
    const names = nameSuggest(side);
    const payFirst = pre.kind === 'pay';
    modal(`<h3>${isCust ? '👤 Customer' : '🚚 Distributor'} entry <button class="btn sm x" onclick="closeModal()">✕</button></h3>
      <label class="l">${isCust ? 'Customer name' : 'Distributor name'}</label>
      <input class="f" id="ckName" list="ckNames" value="${esc(pre.name || '')}" placeholder="Name" autocomplete="off">
      <datalist id="ckNames">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
      ${isCust ? `<label class="l" style="margin-top:8px">Phone (for WhatsApp reminder)</label><input class="f" id="ckPhone" value="${esc(pre.phone || '')}" placeholder="10-digit mobile" inputmode="numeric" autocomplete="off">` : ''}
      <div class="row-flex" style="gap:8px;margin-top:12px">
        <button class="btn ${payFirst ? '' : 'pri'} grow" id="ckKTake">${isCust ? 'Took (credit) +' : 'New bill (due) +'}</button>
        <button class="btn ${payFirst ? 'pri' : ''} grow" id="ckKPay">Paid −</button>
      </div>
      <div class="fields" style="margin-top:12px"><div><label class="l">Amount ₹</label><input class="f" id="ckAmt" type="number" inputmode="decimal" placeholder="0" value="${pre.amount ? esc(pre.amount) : ''}"></div>
        <div><label class="l">Date</label><input class="f" id="ckDate" type="date" value="${DB.todayISO()}"></div></div>
      <label class="l" style="margin-top:8px">Note (optional)</label><input class="f" id="ckNote" placeholder="e.g. part payment, invoice no.">
      <div class="row-flex" style="margin-top:14px"><span class="grow"></span><button class="btn pri" id="ckSave">Save</button><span id="ckMsg" class="small"></span></div>`);
    let kind = payFirst ? 'pay' : 'take';
    const setK = k => { kind = k; $('ckKTake').classList.toggle('pri', k === 'take'); $('ckKPay').classList.toggle('pri', k === 'pay'); };
    $('ckKTake').onclick = () => setK('take'); $('ckKPay').onclick = () => setK('pay');
    $('ckSave').onclick = async () => {
      const name = $('ckName').value.trim(), amt = DB.num($('ckAmt').value);
      if (!name) return $('ckMsg').innerHTML = '<span class="neg">Enter a name</span>';
      if (!(amt > 0)) return $('ckMsg').innerHTML = '<span class="neg">Enter an amount</span>';
      const entry = { side, party: name, phone: isCust ? $('ckPhone').value.trim() : '', kind, amount: DB.r2x(amt), date: $('ckDate').value || DB.todayISO(), note: $('ckNote').value.trim(), at: Date.now() };
      await DB.putMany('khata', [entry]);
      closeModal(); toast('Saved'); render();
    };
    setTimeout(() => $('ckName') && $('ckName').focus(), 50);
  }

  function partyDialog(side, key) {
    const p = groups(side).find(x => x.key === key); if (!p) return;
    const isCust = side === 'cust';
    const rows = p.entries.slice().reverse().map(e => `<tr style="border-top:1px solid var(--line)">
      <td style="padding:5px 4px">${DB.showDate(e.date)}</td>
      <td style="padding:5px 4px">${e.kind === 'pay' ? '<span class="pos">Paid</span>' : (isCust ? 'Took' : 'Bill')}</td>
      <td style="padding:5px 4px;text-align:right">${money(DB.num(e.amount))}</td>
      <td style="padding:5px 4px" class="muted small">${esc(e.note || '')}</td>
      <td style="padding:5px 4px;text-align:right"><button class="btn sm" data-del="${e.id}">✕</button></td></tr>`).join('');
    modal(`<h3>${esc(p.name || '—')} <button class="btn sm x" onclick="closeModal()">✕</button></h3>
      ${p.phone ? `<div class="muted small" style="margin-top:-6px">${esc(p.phone)}</div>` : ''}
      <div class="row-flex" style="gap:18px;margin:12px 0"><div class="small muted">Took<br><b style="font-size:16px" class="hl">${money(p.take)}</b></div>
        <div class="small muted">Paid<br><b style="font-size:16px">${money(p.pay)}</b></div>
        <div class="small muted">Due<br><b style="font-size:18px" class="${p.due > 0.5 ? (isCust ? 'neg' : '') : 'pos'}">${money(p.due)}</b></div></div>
      <div class="row-flex" style="flex-wrap:wrap;gap:8px">
        <button class="btn pri" id="ckTake">${isCust ? '＋ Took' : '＋ New bill'}</button>
        <button class="btn" id="ckPay">＋ Paid</button>
        ${isCust && p.due > 0.5 ? `<button class="btn" id="ckRemind">💬 Remind</button>` : ''}
        ${isCust && wa(p.phone) ? `<button class="btn" id="ckCall">📞 Call</button>` : ''}
      </div>
      <div style="max-height:42vh;overflow:auto;margin-top:14px"><table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr><th style="text-align:left;padding:4px">Date</th><th style="text-align:left;padding:4px">Type</th><th style="text-align:right;padding:4px">Amount</th><th style="text-align:left;padding:4px">Note</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="muted" style="padding:8px">No entries yet</td></tr>'}</tbody></table></div>`, true);
    $('ckTake').onclick = () => entryDialog(side, { name: p.name, phone: p.phone, kind: 'take' });
    $('ckPay').onclick = () => entryDialog(side, { name: p.name, phone: p.phone, kind: 'pay' });
    if ($('ckRemind')) $('ckRemind').onclick = () => remind(p);
    if ($('ckCall')) $('ckCall').onclick = () => { location.href = 'tel:' + p.phone; };
    document.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
      if (window.License && License.guardWrite && !License.guardWrite()) return;
      if (await ask('Delete entry', 'Remove this one entry? The due will be recalculated.', 'Delete', true)) { await DB.delMany('khata', [DB.num(b.dataset.del)]); closeModal(); render(); }
    });
  }

  PAGES.credit = q => {
    const get = k => q ? (typeof q.get === 'function' ? q.get(k) : q[k]) : null;   // router sends URLSearchParams; internal calls send a plain object
    const side = get('t') === 'dist' ? 'dist' : 'cust', isCust = side === 'cust';
    setTop('Credit Book', `<button class="btn pri" id="ckNew">＋ <span class="lbl">New entry</span></button>`);
    const search = (get('s') || '').trim();
    const list = groups(side);
    const owe = list.filter(p => p.due > 0.5);
    const show = (search ? list.filter(p => DB.normKey(p.name).includes(DB.normKey(search))) : list.filter(p => Math.abs(p.due) > 0.5)).sort((a, b) => b.due - a.due);
    const totalDue = DB.r2x(owe.reduce((a, p) => a + p.due, 0));
    const days = DB.num(DB.getSetting('dueAlertDays', 15)) || 15, today = DB.todayISO();
    $('page').innerHTML = `
      <div class="row-flex" style="gap:8px;margin-bottom:12px">
        <a href="#/credit?t=cust" class="btn ${isCust ? 'pri' : ''} grow" style="text-align:center">👤 Customers</a>
        <a href="#/credit?t=dist" class="btn ${isCust ? '' : 'pri'} grow" style="text-align:center">🚚 Distributors</a>
      </div>
      <div class="card"><div class="row-flex" style="justify-content:space-between;align-items:center">
        <div><div class="muted small">${isCust ? 'Total due from customers' : 'Total you owe distributors'}</div>
          <div style="font-size:24px;font-weight:700" class="${totalDue > 0.5 ? (isCust ? 'neg' : '') : 'pos'}">${money(totalDue)}</div></div>
        <div style="text-align:right"><div class="muted small">${isCust ? 'Customers' : 'Distributors'} with due</div><div style="font-size:18px;font-weight:600">${owe.length}</div></div>
      </div>${isCust && custDueSummary().overdue ? `<div class="note warn" style="margin-top:10px">⏰ ${custDueSummary().overdue} customer(s) have due older than ${days} days. Tap a name to send a reminder.</div>` : ''}</div>
      <input class="f" id="ckSearch" placeholder="Search name…" value="${esc(search)}" style="margin-bottom:10px" autocomplete="off">
      <div class="card"><h2>${isCust ? 'Customers' : 'Distributors'} <span class="sub">${show.length}</span></h2>
      ${show.length ? show.map(p => {
        const over = isCust && p.due > 0.5 && p.firstTake && daysBetween(p.firstTake, today) >= days;
        return `<div class="qi ckrow" data-k="${esc(p.key)}" style="cursor:pointer">
          <div class="meta"><b>${esc(p.name || '—')}</b>${p.phone ? ` <span class="muted small">${esc(p.phone)}</span>` : ''}
            <span class="muted small">Took ${money(p.take)} · Paid ${money(p.pay)}${over ? ' · <span class="neg">overdue</span>' : ''}</span></div>
          <div style="font-weight:700;text-align:right"><span class="${p.due > 0.5 ? (isCust ? 'neg' : '') : 'pos'}">${money(p.due)}</span></div></div>`;
      }).join('') : `<div class="empty">No ${isCust ? 'customer' : 'distributor'} dues yet. Tap “New entry”.</div>`}
      </div>
      <p class="muted small">Due = Took − Paid. ${isCust ? 'Tap a customer to add an entry, send a WhatsApp reminder, or call.' : 'Tap a distributor to record a bill or a payment.'}</p>`;
    $('ckNew').onclick = () => entryDialog(side);
    $('ckSearch').oninput = debounce(e => { const v = e.target.value; history.replaceState(null, '', '#/credit?' + new URLSearchParams({ t: side, s: v })); PAGES.credit({ t: side, s: v }); const el = $('ckSearch'); el.focus(); el.setSelectionRange(99, 99); }, 250);
    document.querySelectorAll('.ckrow').forEach(r => r.onclick = () => partyDialog(side, r.dataset.k));
  };

  window.Credit = { groups, custDueSummary, nameSuggest, entryDialog, partyDialog, remind, daysBetween, wa };
})();
