/* ============================================================
   Whatcha HQ — distributor stock (Distributors & Exports)

   Cases left = what the distributor has been sent (or last counted)
   minus every store order filled through them, per flavor.
   Stock entries live on the distributor record (inventory_log), so no
   database change is needed. The balance is recalculated from the
   orders each time, so imports, edits and undos stay correct.

     received — a shipment to the distributor: adds cases
     count    — their on-hand count at the END of that day: replaces the
                balance; orders dated that day or earlier are already in it
   ============================================================ */
(function () {
  if (typeof App === "undefined" || typeof DB === "undefined") return;
  const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
  const fc = (n) => r2(n).toLocaleString("en-US", { maximumFractionDigits: 2 });
  const short = (name) => String(name || "—").replace(/^Spiked /, "");
  const localToday = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  const localDay = (iso) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  // A report can be dated past the day it arrived (a full-year filter ends Dec 31).
  // Those sales had already happened, so they count as of the import day.
  const soldBy = (o) => { const date = o.date || ""; if (!o.import_at) return date; const got = localDay(o.import_at); return date > got ? got : date; };
  const RANK = { received: 0, order: 1, count: 2 }; // same-day order of events

  // Walk every shipment, count and order in date order, keeping a running balance.
  DB.inventory = function (distId) {
    const d = this.distributor(distId);
    const log = (d && d.inventory_log) || [];
    const orders = this.pricedOrders().filter((o) => o.distributor_id === distId);

    const ids = new Set(this.products().filter((p) => p.active !== false).map((p) => p.id));
    log.forEach((e) => Object.keys(e.cases || {}).forEach((id) => ids.add(id)));
    orders.forEach((o) => (o.items || []).forEach((i) => ids.add(i.product_id)));
    const products = [...ids].map((id) => ({ id, name: short((this.product(id) || {}).name) }));

    const events = log.map((e) => ({ kind: e.type, date: e.date, at: e.at || "", entry: e }))
      .concat(orders.map((o) => ({ kind: "order", date: soldBy(o), at: o.created_at || "", order: o })))
      .sort((a, b) => a.date.localeCompare(b.date) || RANK[a.kind] - RANK[b.kind] || a.at.localeCompare(b.at));

    const st = new Map(products.map((p) => [p.id, { tracked: false, left: 0, received: 0, sold: 0 }]));
    events.forEach((ev) => {
      ev.change = {};
      if (ev.kind === "order") {
        (ev.order.items || []).forEach((i) => {
          const s = st.get(i.product_id), n = Number(i.cases) || 0;
          s.sold += n; s.left -= n; ev.change[i.product_id] = r2((ev.change[i.product_id] || 0) - n);
        });
      } else {
        Object.entries(ev.entry.cases || {}).forEach(([id, v]) => {
          const s = st.get(id), n = Number(v) || 0;
          if (ev.kind === "count") { s.left = n; } else { s.left += n; s.received += n; }
          s.tracked = true; ev.change[id] = n;
        });
      }
      ev.balance = {};
      st.forEach((s, id) => { ev.balance[id] = r2(s.left); });
    });

    // A flavor's balance only means something from its first count onward, or
    // — if shipments came first — across the whole history.
    const firstAnchor = new Map();
    events.forEach((ev, n) => { if (ev.kind !== "order") Object.keys(ev.change).forEach((id) => { if (!firstAnchor.has(id)) firstAnchor.set(id, { n, kind: ev.kind }); }); });
    events.forEach((ev, n) => products.forEach((p) => {
      const a = firstAnchor.get(p.id);
      if (!a || (a.kind === "count" && n < a.n)) ev.balance[p.id] = null;
    }));

    const totals = products.map((p) => { const s = st.get(p.id); return { ...p, tracked: s.tracked, left: r2(s.left), received: r2(s.received), sold: r2(s.sold) }; });
    return { products, totals, events, hasEntries: log.length > 0 };
  };

  /* ---------- the block shown on each distributor ---------- */
  App.stockBlock = function (distId) {
    const inv = DB.inventory(distId);
    const tiles = inv.totals.map((t) => {
      const value = t.tracked ? `<span class="stock__n ${t.left < 0 ? "is-neg" : ""}">${fc(t.left)}</span> <span class="stock__u">cases left</span>` : `<span class="stock__n is-none">—</span> <span class="stock__u">no stock entered</span>`;
      const sub = t.tracked && t.left < 0 ? "More sold than recorded. Add the missing shipment or a new count." : `${fc(t.sold)} sold to stores${t.received ? ` · ${fc(t.received)} sent to them` : ""}`;
      return `<div class="stock__tile"><div class="kpi__label">${esc(t.name)}</div><div>${value}</div><div class="stock__sub ${t.tracked && t.left < 0 ? "is-neg" : ""}">${esc(sub)}</div></div>`;
    }).join("");
    return `<div class="stock">
      <div class="stock__tiles">${tiles}</div>
      <div class="btn-row">
        <button class="btn btn--ghost btn--sm" onclick="App.stockModal('${distId}','received')">＋ Shipment to them</button>
        <button class="btn btn--ghost btn--sm" onclick="App.stockModal('${distId}','count')">Set current count</button>
        ${inv.events.length ? `<button class="btn btn--ghost btn--sm" onclick="App.stockHistory('${distId}')">Stock history</button>` : ""}
      </div>
    </div>`;
  };

  App.stockModal = function (distId, type) {
    const d = DB.distributor(distId);
    if (!d) return;
    const products = DB.inventory(distId).products;
    const isCount = type === "count";
    this.modal({
      title: `${isCount ? "Current count" : "Shipment"} — ${d.name}`,
      bodyHTML: `
        <p class="muted" style="margin-top:0">${isCount ? "How many cases they have on hand at the end of this day. Orders dated that day or earlier are treated as already taken out; later orders come off this number." : "Cases you sent them. They're added to their stock."}</p>
        <div class="field"><label>Date</label><input type="date" id="stk-date" value="${localToday()}" max="${localToday()}"></div>
        <div class="field--row">${products.map((p) => `<div class="field"><label>${esc(p.name)} (cases)</label><input type="number" min="0" step="any" inputmode="decimal" class="stk-qty" data-id="${esc(p.id)}" placeholder="${isCount ? "leave blank to skip" : "0"}"></div>`).join("")}</div>
        <div class="field"><label>Note <span class="muted" style="font-weight:normal">· optional</span></label><input id="stk-note" placeholder="${isCount ? "e.g. confirmed by phone" : "e.g. invoice number"}"></div>`,
      saveLabel: isCount ? "Save count" : "Add shipment",
      onSave: () => {
        const date = $("#stk-date").value;
        if (!date || date > localToday()) { this.toast("Pick a date, today or earlier", "err"); return false; }
        const cases = {};
        let bad = false;
        $$(".stk-qty").forEach((i) => {
          if (i.validity.badInput) bad = true;
          if (i.value === "") return;
          const n = Number(i.value);
          if (!isFinite(n) || n < 0) bad = true; else if (isCount || n > 0) cases[i.dataset.id] = r2(n);
        });
        if (bad) { this.toast("Cases must be zero or more", "err"); return false; }
        if (!Object.keys(cases).length) { this.toast("Enter the number of cases", "err"); return false; }
        const entry = { id: uid("stk"), type, date, cases, note: $("#stk-note").value.trim(), at: new Date().toISOString() };
        DB.update("distributors", distId, { inventory_log: [...(DB.distributor(distId).inventory_log || []), entry] });
        this.toast(isCount ? "Count saved" : "Shipment added");
        this.renderDistributors(); return true;
      },
    });
  };

  // Every shipment, count and store order, with the balance left after each.
  const describe = (ev) => {
    if (ev.kind === "order") {
      const o = ev.order;
      return { type: o.ytd_baseline ? "Sales to date" : o.adjustment ? "Report correction" : "Store order", who: o.store_name };
    }
    return { type: ev.kind === "count" ? "Count" : "Shipment", who: ev.entry.note || "" };
  };
  const changeText = (ev, id) => {
    const v = ev.change[id];
    if (v === undefined) return "";
    if (ev.kind === "count") return "= " + fc(v);
    return (v > 0 ? "+" : "") + fc(v);
  };

  App.stockHistory = function (distId) {
    const d = DB.distributor(distId);
    if (!d) return;
    const inv = DB.inventory(distId);
    const rows = inv.events.slice().reverse();
    const shown = rows.slice(0, 300);
    this.modal({
      title: `Stock history — ${d.name}`, wide: true, cancelLabel: "Close",
      bodyHTML: `
        <p class="muted" style="margin-top:0">Newest first. Each flavor shows the change, then the cases left after it.</p>
        <div class="table-wrap"><table class="data stock-tbl"><thead><tr><th class="no-sort">Date</th><th class="no-sort">What</th>${inv.products.map((p) => `<th class="no-sort num">${esc(p.name)}</th>`).join("")}<th class="no-sort"></th></tr></thead>
        <tbody>${shown.map((ev) => {
          const x = describe(ev);
          return `<tr><td class="mono">${fmtDate(ev.date)}</td><td><b>${x.type}</b>${x.who ? `<div class="muted" style="font-size:12px">${esc(x.who)}</div>` : ""}</td>${inv.products.map((p) => { const b = ev.balance[p.id]; return `<td class="num"><div class="muted" style="font-size:12px">${changeText(ev, p.id)}</div><b class="${b < 0 ? "stock-neg" : ""}">${b === null ? "—" : fc(b)}</b></td>`; }).join("")}<td>${ev.entry ? `<button class="btn btn--ghost btn--sm" data-del="${esc(ev.entry.id)}">Remove</button>` : ""}</td></tr>`;
        }).join("")}</tbody></table></div>
        ${rows.length > shown.length ? `<p class="muted" style="font-size:12px">Showing the latest ${shown.length} of ${rows.length}. The CSV has all of them.</p>` : ""}`,
      extraFoot: `<button class="btn btn--ghost" id="stk-csv" style="margin-right:auto">⬇ Download CSV</button>`,
      onOpen: () => {
        $("#stk-csv").onclick = () => App.stockCsv(distId);
        $$("[data-del]").forEach((b) => b.onclick = () => {
          if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "Confirm remove"; return; }
          DB.update("distributors", distId, { inventory_log: (DB.distributor(distId).inventory_log || []).filter((e) => e.id !== b.dataset.del) });
          App.toast("Entry removed");
          App.renderDistributors(); App.stockHistory(distId);
        });
      },
    });
  };

  App.stockCsv = function (distId) {
    const d = DB.distributor(distId), inv = DB.inventory(distId);
    const safe = (s) => (/^[=+\-@]/.test(s || "") ? "'" + s : s || "");
    const header = ["Date", "Type", "Store / Note"].concat(...inv.products.map((p) => [p.name + " change", p.name + " left"]));
    const rows = inv.events.map((ev) => { const x = describe(ev); return [ev.date, x.type, safe(x.who)].concat(...inv.products.map((p) => [ev.change[p.id] === undefined ? "" : ev.kind === "count" ? "set " + ev.change[p.id] : ev.change[p.id], ev.balance[p.id] === null ? "" : ev.balance[p.id]])); });
    this.saveFile(`whatcha_stock_${d.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}_${localToday()}.csv`, this.csvRows(header, rows), "text/csv");
  };
})();
