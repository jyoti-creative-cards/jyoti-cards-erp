/** Orders: one list, many open forms, the same saves as a single order. */
const OrderDesk = (() => {
  const L = () => OrderDeskLogic;
  let filter = "new";
  let hideCatalogues = false;
  let dateFrom = "";
  let dateTo = "";
  let raw = [];
  let selected = {};
  let forms = {};
  let saving = false;
  let shared = { ready: false, agents: [], series: [], items: [] };
  let openNoteKeys = {};

  function esc(s) {
    return (typeof HubUI !== "undefined" && HubUI.esc) ? HubUI.esc(s) : String(s ?? "");
  }
  function toast(msg, kind) { App.toast?.(msg, kind || "error"); }
  function api(path, opts) { return App.api(path, opts || {}, 0); }
  function today() {
    const n = new Date();
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
  }
  function listDay() {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  }
  function anyDayEdit() {
    const app = document.getElementById("app");
    if (!app) return false;
    return !(app.classList.contains("order-desk") || app.classList.contains("order-taker") || app.classList.contains("lookup-only") || app.classList.contains("sticker-only"));
  }
  function ownMark(text) {
    const value = String(text || "").replace(/\s+/g, " ").trim();
    const skip = ["order placed by admin (phone)", "offline order", "order placed by admin"];
    return skip.includes(value.toLowerCase()) ? "" : value;
  }
  function money(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "";
    return "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function visibleRows() {
    return (raw || []).filter(row => {
      if (!L().inDateRange(L().orderDay(row), dateFrom, dateTo)) return false;
      if (filter === "confirmed" && hideCatalogues && row.has_catalogue) return false;
      return true;
    });
  }
  function keyOf(row) {
    if (filter === "billed" || filter === "dispatched") return "b" + row.bill_id;
    return "c" + row.customer_id;
  }
  function selectedKeys() {
    return visibleRows().map(keyOf).filter(k => selected[k]);
  }

  async function ensureShared() {
    if (shared.ready) return;
    const [agents, series, items] = await Promise.all([
      api("/freight-agents?names_only=1"),
      api("/bill-series"),
      api("/stock/entry-items"),
    ]);
    shared.agents = agents || [];
    shared.series = (series || []).filter(s => s.is_active && s.current_num < s.end_num);
    shared.items = items || [];
    shared.ready = true;
    try { await api("/bill-series/ensure-next", { method: "POST" }); } catch (_) {}
  }

  function findItem(q) {
    const needle = String(q || "").trim().toLowerCase();
    if (!needle) return [];
    const scored = [];
    for (const p of shared.items || []) {
      const id = String(p.our_product_id || "").toLowerCase();
      const alias = String(p.vendor_product_id || "").toLowerCase();
      const number = id.split(" ")[0];
      let score = 0;
      if (id === needle || number === needle) score = 300;
      else if (alias && alias === needle) score = 100;
      else if (id.startsWith(needle)) score = 80;
      else if (alias && alias.startsWith(needle)) score = 60;
      else if (id.includes(needle) || (alias && alias.includes(needle))) score = 40;
      else continue;
      scored.push({ p, score, id });
    }
    scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return scored.slice(0, 8).map(x => x.p);
  }

  function partyHtml(p) {
    if (!p) return "";
    const num = p.party_number ? "#" + p.party_number + " " : "";
    const name = p.customer_name || p.customer_label || "";
    const city = p.city_name || p.customer_city ? ` · ${esc(p.city_name || p.customer_city)}` : "";
    let badges = "";
    if (p.marker_1) badges += ` <span class="badge badge-blue" style="font-size:11px;">${esc(p.marker_1)}</span>`;
    if (p.marker_2) badges += ` <span class="badge badge-amber" style="font-size:11px;">${esc(p.marker_2)}</span>`;
    if (String(p.payment_type || "").toUpperCase() === "CASH") badges += ` <span class="badge badge-amber" style="font-size:11px;">CASH</span>`;
    const phone = filter === "confirmed" && (p.phone || p.customer_phone) ? ` · ${esc(p.phone || p.customer_phone)}` : "";
    return `<p style="margin:0 0 8px;"><strong>${esc(num)}${esc(name)}${city}${phone}</strong>${badges}</p>`;
  }

  function rowTitle(row) {
    if (filter === "billed" || filter === "dispatched") {
      const city = row.customer_city ? ` · ${esc(row.customer_city)}` : "";
      return `${esc(row.customer_label || "Customer")}${city}`;
    }
    const num = row.party_number ? "#" + row.party_number + " " : "";
    const city = row.city_name ? ` · ${esc(row.city_name)}` : "";
    const phone = filter === "confirmed" && row.customer_phone ? ` · ${esc(row.customer_phone)}` : "";
    return `${esc(num)}${esc(row.customer_name || "")}${city}${phone}`;
  }
  function stageWhen(row) {
    if (filter === "dispatched") return row.picked_at || row.created_at;
    if (filter === "billed") return row.created_at || row.bill_date;
    if (filter === "confirmed") return row.sort_at || row.updated_at || row.display_date;
    return row.display_date || row.sort_at || row.updated_at;
  }
  function rowMeta(row) {
    if (filter === "billed" || filter === "dispatched") {
      const bits = [
        row.bill_number ? `Bill ${row.bill_number}` : "",
        row.transport_mode || "",
        row.freight_agent_name || "",
        row.total_pcs ? `${row.total_pcs} pcs` : "",
      ].filter(Boolean);
      const lines = (row.lines || []).slice(0, 6).map(l => `${l.our_product_id} × ${l.quantity}`).join(" · ");
      const note = row.customer_marking ? `<div style="color:#b91c1c;font-weight:700;">${esc(row.customer_marking)}</div>` : "";
      return `${esc(bits.join(" · "))}${lines ? `<div>${esc(lines)}</div>` : ""}${note}`;
    }
    const bits = [row.total_quantity ? `${row.total_quantity} pcs` : "", row.amount ? money(row.amount) : ""].filter(Boolean);
    let badges = "";
    if (row.marker_1) badges += ` <span class="badge badge-blue" style="font-size:11px;">${esc(row.marker_1)}</span>`;
    if (row.marker_2) badges += ` <span class="badge badge-amber" style="font-size:11px;">${esc(row.marker_2)}</span>`;
    const note = row.customer_marking || row.marking;
    const mark = note ? `<div style="color:#b91c1c;font-weight:700;">${esc(note)}</div>` : "";
    return `${esc(bits.join(" · "))}${badges}${mark}`;
  }

  function addonHtml(key, line, kind) {
    const addons = line.addons || [];
    if (!addons.length) return "";
    const skipped = new Set((line.skip_addon_ids || []).map(Number));
    return addons.map(a => {
      const id = Number(a.addon_product_id);
      const name = a.name || a.our_product_id || "Add-on";
      const off = skipped.has(id);
      const act = kind === "confirm" ? "toggleConfirmAddon" : "toggleBillAddon";
      return `<div class="co-addon-row">${off ? esc(name) + " removed" : "+ " + esc(name)} · <button type="button" class="btn btn-ghost btn-sm" onclick="OrderDesk.${act}('${key}', ${line.catalog_product_id}, ${id})">${off ? "Add" : "Remove"}</button></div>`;
    }).join("");
  }

  function confirmFormHtml(key, f) {
    const lines = (f.lines || []).map((ln, i) => {
      const stock = Number(ln.stock);
      const qty = Number(ln.quantity);
      const short = Number.isFinite(stock) && Number.isFinite(qty) && qty > stock;
      return `<tr style="${short ? "background:#fef2f2;" : ""}">
      <td><strong>${esc(ln.our_product_id)}</strong>${(ln.marking || ln.product_marking) ? ` <span class="marking-flag" style="background:#fee2e2;color:#b91c1c;font-weight:800;">${esc(ln.marking || ln.product_marking)}</span>` : ""}${addonHtml(key, ln, "confirm")}${short ? `<div style="color:#b91c1c;font-weight:800;font-size:12px;">Only ${stock} in stock</div>` : ""}</td>
      <td style="${short ? "color:#b91c1c;font-weight:800;" : ""}">${ln.stock ?? "—"}</td>
      <td>${money(ln.unit_price)}</td>
      <td><input data-field="cqty" data-i="${i}" type="number" class="input" style="width:72px;${short ? "border-color:#dc2626;background:#fff1f2;" : ""}" min="${ln.min_qty || 0}" value="${ln.quantity}"></td>
      <td><button type="button" class="btn btn-ghost btn-sm" onclick="OrderDesk.removeConfirmLine('${key}', ${i})">Remove</button></td>
    </tr>`;
    }).join("");
    const hits = findItem(f.search || "").map(p => {
      const mark = p.marking || p.product_marking || "";
      return `<button type="button" class="btn btn-secondary btn-sm" style="display:block;width:100%;text-align:left;margin-top:4px;" onclick="OrderDesk.addConfirmItem('${key}', ${p.catalog_product_id})">${esc(p.our_product_id)}${p.vendor_product_id ? " · " + esc(p.vendor_product_id) : ""}${mark ? ` <span class="marking-flag" style="background:#fee2e2;color:#b91c1c;font-weight:800;">${esc(mark)}</span>` : ""} · stock ${p.quantity_on_hand ?? 0}</button>`;
    }).join("");
    return `${partyHtml(f.party)}
      ${f.otherCount ? `<p style="margin:0 0 8px;font-size:13px;color:var(--muted);">Other new orders for this party confirm with this one.</p>` : ""}
      <table class="data"><thead><tr><th>Item</th><th>Stock</th><th>Rate</th><th>Qty</th><th></th></tr></thead>
      <tbody>${lines || `<tr><td colspan="5">No items.</td></tr>`}</tbody></table>
      <label class="label">Add item</label>
      <input class="input" data-field="csearch" value="${esc(f.search || "")}" placeholder="Item number" oninput="OrderDesk.setConfirmSearch('${key}', this.value)">
      <div>${hits}</div>
      <label class="label">Date</label>
      <input type="date" class="input" data-field="cdate" value="${esc(f.placedOn || "")}">
      ${(f.customerNotes || []).length ? `<div style="margin:8px 0;padding:8px 10px;background:#fff7ed;border:1px solid #fdba74;border-radius:8px;color:#9a3412;font-weight:700;">Customer: ${esc((f.customerNotes || []).join(" · "))}</div>` : ""}
      <label class="label">Marking</label>
      <textarea class="input" data-field="cmark" data-latest="${esc(f.latestMark || "")}" rows="3" style="background:#fee2e2;border:1px solid #dc2626;font-weight:800;color:#b91c1c;">${esc(f.narration || "")}</textarea>
      <label style="display:flex;align-items:center;gap:6px;margin:6px 0;font-size:13px;"><input type="checkbox" data-field="cshow" ${f.showToCustomer ? "checked" : ""}> Show to customer</label>
      ${f.error ? `<p style="color:#b91c1c;font-weight:700;">${esc(f.error)}</p>` : ""}
      ${f.duplicateHtml || ""}`;
  }

  function billFormHtml(key, f) {
    const ro = (!f.discountEnabled || f.useOverallDiscount) ? "readonly" : "";
    const lines = (f.lines || []).map((ln, i) => {
      const shownNet = f.useOverallDiscount && f.overallDiscount
        ? L().calcNetFromDisc(ln.unit_price, f.overallDiscount)
        : (ln.net_rate || L().calcNetFromDisc(ln.unit_price, ln.discount_percent || 0));
      const shownDisc = f.useOverallDiscount ? (f.overallDiscount || "") : (ln.discount_percent || "");
      const stock = Number(ln.quantity_on_hand);
      const ship = Number(ln.quantity_to_ship);
      const short = Number.isFinite(stock) && Number.isFinite(ship) && ship > stock;
      return `<tr style="${short ? "background:#fef2f2;" : ""}">
        <td><strong>${esc(ln.our_product_id)}</strong>${ln.marking ? ` <span class="marking-flag">${esc(ln.marking)}</span>` : ""}${ln.direct ? ` <span style="font-size:12px;color:var(--muted);">direct</span>` : ""}${addonHtml(key, ln, "bill")}${short ? `<div class="stock-short" style="color:#b91c1c;font-weight:800;font-size:12px;">Only ${stock} in stock</div>` : ""}</td>
        <td style="${short ? "color:#b91c1c;font-weight:800;" : ""}">${ln.quantity_on_hand ?? "—"}</td>
        <td>${money(ln.unit_price)}</td>
        <td><input data-field="bqty" data-i="${i}" data-stock="${ln.quantity_on_hand ?? ""}" type="number" class="input" style="width:72px;${short ? "border-color:#dc2626;background:#fff1f2;" : ""}" min="0" value="${ln.quantity_to_ship ?? ""}" oninput="OrderDesk.paintBillStock(this)"></td>
        <td><input data-field="bdisc" data-i="${i}" type="number" class="input" style="width:72px;" min="0" max="100" step="0.1" ${ro} value="${esc(shownDisc)}"></td>
        <td><input data-field="bnet" data-i="${i}" type="number" class="input" style="width:88px;" min="0" step="0.01" ${ro} value="${esc(shownNet || "")}"></td>
        <td>${(f.editBillId || ln.direct) ? `<button type="button" class="btn btn-ghost btn-sm" onclick="OrderDesk.removeBillLine('${key}', ${i})">Remove</button>` : ""}</td>
      </tr>`;
    }).join("");
    const orders = (!f.editBillId && (f.billableOrders || []).length) ? `
      <label class="label">Orders still to bill</label>
      <p style="margin:0 0 8px;font-size:13px;color:var(--muted);">Already billed orders are not listed. Uncheck a hold if it should not go on this bill.</p>
      ${(f.billableOrders || []).map(order => {
        const on = (f.selectedPlacementIds || []).includes(Number(order.placement_id));
        const bits = (order.lines || []).map(ln => `${ln.our_product_id} × ${ln.quantity}`).join(", ");
        return `<label style="display:block;margin:0 0 6px;"><input type="checkbox" ${on ? "checked" : ""} onchange="OrderDesk.togglePlacement('${key}', ${order.placement_id}, this.checked)"> ${esc(bits)}</label>`;
      }).join("")}` : "";
    const agent = f.commissionAgentName && !f.editBillId ? `<div style="margin:0 0 12px;padding:12px;background:#fef3c7;border:2px solid #d97706;border-radius:12px;">
      <span style="display:block;font-size:12px;font-weight:700;">BILL THIS ON</span>
      <label style="display:block;margin-top:8px;"><input type="radio" name="agent-${key}" ${f.billOnAgent ? "checked" : ""} onchange="OrderDesk.setBillAgent('${key}', true)"> ${esc(f.commissionAgentName)} <span style="font-size:13px;">commission agent · due on the agent</span></label>
      <label style="display:block;margin-top:6px;"><input type="radio" name="agent-${key}" ${f.billOnAgent ? "" : "checked"} onchange="OrderDesk.setBillAgent('${key}', false)"> ${esc(f.party?.customer_name || "Party")} <span style="font-size:13px;">direct order · due on the party</span></label>
    </div>` : "";
    const transport = f.transportMode === "bus" ? `
      <label class="label">Freight agent</label>
      <select class="input" data-field="agent" onchange="OrderDesk.setTransportBit('${key}')">${agentOptions(f.freightAgentId)}</select>
      <label class="label">Freight (₹)</label>
      <input class="input" data-field="freight" value="${esc(f.freightCharges || "")}">`
      : f.transportMode === "transport" ? `
      <label class="label">Transport (₹)</label>
      <input class="input" data-field="freight" value="${esc(f.freightCharges || "")}">
      <label class="label">Receipt number</label>
      <input class="input" data-field="receipt" value="${esc(f.transportReceiptNumber || "")}">`
      : f.transportMode === "self_pickup" ? `<p style="margin:8px 0 0;font-size:13px;color:var(--muted);">Customer picks up.</p>` : "";
    const allSent = `<label style="display:flex;gap:8px;align-items:center;margin-top:8px;font-weight:700;"><input type="checkbox" ${f.catalogsComplete ? "checked" : ""} onchange="OrderDesk.setCatalogsComplete('${key}', this.checked)"> All sent</label>
      <p style="margin:4px 0 0;font-size:12px;color:var(--muted);">Tick this when every catalogue is already with this party. The list stays off on the next bill.</p>`;
    const catalogRows = (f.dueCatalogs || []).map(c => {
      const on = Object.prototype.hasOwnProperty.call(f.pickedCatalogs || {}, String(c.id));
      const price = on ? f.pickedCatalogs[String(c.id)] : "0";
      const again = Number(c.received) > 0 ? ` · already ${c.received}` : "";
      return `<label style="display:flex;gap:8px;align-items:center;margin-top:6px;"><input type="checkbox" ${on ? "checked" : ""} onchange="OrderDesk.toggleCatalog('${key}', ${c.id}, this.checked)"> ${esc(c.name)} · ${c.copies_left} left${again} <input class="input" style="width:90px;" data-cat="${c.id}" value="${esc(price)}" ${on ? "" : "disabled"}></label>`;
    }).join("");
    const catalogs = f.editBillId ? "" : `<div style="margin:12px 0;">
      <label class="label">Add a catalogue</label>
      ${f.hideCatalogList ? "" : catalogRows}
      ${allSent}
    </div>`;
    const charges = (f.additionalCharges || []).map((c, i) => `
      <div style="display:flex;gap:8px;margin-bottom:6px;">
        <input class="input" data-field="cname" data-i="${i}" placeholder="Name" value="${esc(c.name)}">
        <input class="input" data-field="camt" data-i="${i}" placeholder="₹" style="width:110px;" value="${esc(c.amount)}">
      </div>`).join("");
    const series = f.editBillId ? "" : `<label class="label">Bill series</label>
      <select class="input" data-field="series" onchange="OrderDesk.pull('${key}')">${(shared.series || []).map(s => `<option value="${s.id}" ${String(s.id) === String(f.billSeriesId) ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select>
      <p style="margin:6px 0 0;font-size:13px;">Number <strong>${esc(L().nextBillNumber(shared.series, f.billSeriesId, f.numberOffset || 0) || "—")}</strong></p>`;
    const keyBox = f.editBillId ? `<label class="label">Your cancel key</label><input class="input" data-field="cancelkey" type="password" autocomplete="off" placeholder="Your cancel key">` : "";
    const cr = f.credit;
    const credit = !cr ? "" : `<p style="margin:0 0 8px;font-size:13px;">Outstanding ₹${esc(cr.used)} · limit ${cr.track_only ? "not set" : (cr.unlimited ? "Unlimited" : "₹" + esc(cr.credit_limit))}${cr.would_exceed && !cr.track_only && !cr.unlimited ? " · over the limit — you can still bill" : ""}</p>`;
    return `${partyHtml(f.party)}
      ${credit}
      ${String(f.party?.payment_type || "").toUpperCase() === "CASH" ? `<div style="padding:8px 14px;margin-bottom:10px;background:#fef3c7;border:1px solid #fde68a;border-radius:6px;font-size:13px;">⚠ <strong>CASH customer</strong> — collect payment at time of billing.</div>` : ""}
      ${agent}
      ${orders}
      <div style="display:flex;gap:14px;flex-wrap:wrap;align-items:center;margin:8px 0 12px;font-size:14px;">
        <label><input type="radio" name="disc-${key}" ${!f.discountEnabled ? "checked" : ""} onchange="OrderDesk.setDisc('${key}', 'off')"> No discount</label>
        <label><input type="radio" name="disc-${key}" ${f.discountEnabled && !f.useOverallDiscount ? "checked" : ""} onchange="OrderDesk.setDisc('${key}', 'line')"> Per item</label>
        <label><input type="radio" name="disc-${key}" ${f.discountEnabled && f.useOverallDiscount ? "checked" : ""} onchange="OrderDesk.setDisc('${key}', 'overall')"> Overall %</label>
        ${f.discountEnabled && f.useOverallDiscount ? `<input class="input" style="width:80px;" data-field="overall" value="${esc(f.overallDiscount || "")}" placeholder="%">` : ""}
      </div>
      <table class="data"><thead><tr><th>Item</th><th>Stock</th><th>Rate</th><th>Qty</th><th>Disc %</th><th>Net</th><th></th></tr></thead>
      <tbody>${lines || `<tr><td colspan="7">No items. Add a product below.</td></tr>`}</tbody></table>
      <label class="label">Add products</label>
      <input class="input" data-field="bsearch" value="${esc(f.search || "")}" placeholder="Item number, then Enter" autocomplete="off" oninput="OrderDesk.setBillSearch('${key}', this.value)" onkeydown="OrderDesk.addBillSearchEnter('${key}', event)">
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:16px;">
        <div>
          <label class="label">Send by</label>
          <select class="input" data-field="mode" onchange="OrderDesk.setMode('${key}', this.value)">
            <option value="" ${f.transportMode ? "" : "selected"}>—</option>
            <option value="bus" ${f.transportMode === "bus" ? "selected" : ""}>Bus</option>
            <option value="transport" ${f.transportMode === "transport" ? "selected" : ""}>Transport</option>
            <option value="self_pickup" ${f.transportMode === "self_pickup" ? "selected" : ""}>Self-pickup</option>
          </select>
          ${transport}
        </div>
        <div>
          <label class="label">Packing (₹)</label>
          <input class="input" data-field="pack" value="${esc(f.packagingCharges || "")}">
          ${series}
          <label class="label">Bill date</label>
          <input type="date" class="input" data-field="bdate" value="${esc(f.billDate || today())}">
        </div>
      </div>
      <label class="label">Other charges</label>
      ${charges}
      <button type="button" class="btn btn-secondary btn-sm" onclick="OrderDesk.addCharge('${key}')">+ Charge</button>
      ${catalogs}
      <label style="display:flex;gap:8px;align-items:center;margin:12px 0;">
        <input type="checkbox" data-field="gst" ${f.gstEnabled ? "checked" : ""} onchange="OrderDesk.setGst('${key}', this.checked)"> GST
        ${f.gstEnabled ? `<input class="input" style="width:80px;" data-field="gstrate" value="${esc(f.gstRate || "18")}">` : ""}
      </label>
      ${(f.customerNotes || []).length ? `<div style="margin:8px 0;padding:8px 10px;background:#fff7ed;border:1px solid #fdba74;border-radius:8px;color:#9a3412;font-weight:700;">Customer: ${esc((f.customerNotes || []).join(" · "))}</div>` : ""}
      <label class="label">Marking</label>
      <textarea class="input" data-field="bmark" data-latest="${esc(f.latestMark || "")}" rows="3" style="background:#fee2e2;border:1px solid #dc2626;font-weight:800;color:#b91c1c;">${esc(f.narration || "")}</textarea>
      <label style="display:flex;align-items:center;gap:6px;margin:6px 0;font-size:13px;"><input type="checkbox" data-field="bshow" ${f.showToCustomer ? "checked" : ""}> Show to customer</label>
      <p style="margin:4px 0 0;font-size:12px;color:var(--muted);">Ctrl+Z repeats the latest marking.</p>
      ${keyBox}
      ${f.alsoPick ? `<p style="margin:8px 0 0;font-size:13px;color:var(--muted);">Saving also marks this dispatched.</p>` : ""}
      ${f.error ? `<p style="color:#b91c1c;font-weight:700;">${esc(f.error)}</p>` : ""}
      ${f.duplicateHtml || ""}`;
  }

  function deskAgentIsVishnu(id) {
    const hit = (shared.agents || []).find(a => String(a.id) === String(id));
    return !!(hit && String(hit.name || "").toLowerCase().includes("vishnu"));
  }
  function agentOptions(current) {
    return `<option value="">—</option>` + (shared.agents || []).map(a =>
      `<option value="${a.id}" ${String(a.id) === String(current) ? "selected" : ""}>${esc(a.name)}</option>`
    ).join("");
  }

  function dispatchPlainHtml(key, f) {
    const lines = (f.parcel?.lines || []).map(l => `${esc(l.our_product_id)} × ${l.quantity}`).join(" · ");
    const bus = f.parcel?.transport_mode === "bus" ? `
      <label class="label">Freight agent</label>
      <select class="input" data-field="agent">${agentOptions(f.freightAgentId)}</select>
      <label class="label">Freight (₹)</label>
      <input class="input" data-field="freight" value="${esc(f.freightCharges || "")}">` : "";
    return `${partyHtml(f.party)}
      <p style="margin:0 0 8px;">${esc(f.parcel?.bill_number || "")} · ${esc(f.parcel?.transport_mode || "")}</p>
      <div>${lines || "—"}</div>
      ${f.parcel?.marking ? `<p style="color:#b91c1c;font-weight:700;">${esc(f.parcel.marking)}</p>` : ""}
      ${bus}
      ${f.error ? `<p style="color:#b91c1c;font-weight:700;">${esc(f.error)}</p>` : ""}`;
  }

  function formHtml(key) {
    const f = forms[key];
    if (!f || !f.ready) return f && f.error ? `<p style="color:#b91c1c;">${esc(f.error)}</p>` : "";
    if (f.mode === "confirm") return confirmFormHtml(key, f);
    if (f.mode === "bill" || (f.mode === "dispatch" && f.lines)) return billFormHtml(key, f);
    if (f.mode === "dispatch") return dispatchPlainHtml(key, f);
    return "";
  }

  function assignNumbers() {
    const used = {};
    for (const row of visibleRows()) {
      const f = forms[keyOf(row)];
      if (!f || f.editBillId || !f.lines || f.savedBillId) continue;
      const id = String(f.billSeriesId || "");
      f.numberOffset = used[id] || 0;
      used[id] = f.numberOffset + 1;
    }
  }

  function creatorLine(row) {
    const raw = row && row.created_by;
    const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    return list.map(x => String(x || "").trim()).filter(Boolean);
  }

  function onlyMark(text) {
    const parts = String(text || "").split("·").map(part => part.trim()).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : "";
  }

  function noteKey(row) {
    const bucket = filter === "new" ? "received" : filter === "confirmed" ? "open" : filter === "billed" ? "billed" : "picked";
    return `co:${bucket}:${row.customer_id}`;
  }

  function customerNotes(row) {
    const list = Array.isArray(row && row.customer_markings) ? row.customer_markings : [];
    const notes = list.map(n => String(n || "").trim()).filter(Boolean);
    if (!notes.length && row && row.customer_marking) notes.push(String(row.customer_marking).trim());
    return notes;
  }

  function customerNoteHtml(row) {
    const notes = customerNotes(row);
    if (!notes.length) return "";
    const key = keyOf(row);
    const open = !!openNoteKeys[key];
    const more = notes.length > 1
      ? `<button type="button" class="btn btn-ghost btn-sm" style="margin-left:6px;padding:0 6px;" onclick="event.stopPropagation();OrderDesk.toggleNotes('${key}')">${open ? "▴" : "▾"}</button>`
      : "";
    const rest = open ? notes.slice(1).map(n => `<div style="margin-top:4px;">${esc(n)}</div>`).join("") : "";
    return `<div style="margin:8px 14px;padding:10px 12px;background:#fff7ed;border:1px solid #fdba74;border-radius:8px;font-weight:800;font-size:15px;color:#9a3412;" onclick="event.stopPropagation()">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
        <div>Customer: ${esc(notes[0])}${rest}</div>
        ${more}
      </div>
    </div>`;
  }

  function markButton(row) {
    const parcel = filter === "billed" || filter === "dispatched";
    const bills = parcel && row.bill_id ? String(row.bill_id) : "";
    const text = onlyMark(row.marking);
    const who = bills ? `bill:${bills}` : `order:${Number(row.customer_id)}`;
    const open = `event.stopPropagation();CustomerOrders.openTileMark('marking',${Number(row.customer_id)},'${bills}')`;
    const checked = row.marking_show_to_customer ? "checked" : "";
    const box = text
      ? `<label style="display:flex;align-items:center;gap:6px;margin:0 14px 4px;font-size:13px;" onclick="event.stopPropagation()">
          <input type="checkbox" ${checked} onchange="event.stopPropagation();OrderDesk.setShowToCustomer(${Number(row.customer_id)}, '${bills}', this.checked)"> Show to customer
        </label>`
      : "";
    if (!text) {
      return `<button type="button" class="btn btn-secondary btn-sm" style="margin:8px 14px;" onclick="${open}">Add marking</button>`;
    }
    return `<button type="button" data-mark-who="${who}" style="display:block;width:calc(100% - 28px);margin:8px 14px 4px;padding:10px 12px;background:#fee2e2;border:1px solid #dc2626;border-radius:8px;font-weight:800;font-size:16px;color:#b91c1c;text-align:left;cursor:pointer;" onclick="${open}">Marking: ${esc(text)}</button>${box}`;
  }

  function tileHtml(row) {
    const key = keyOf(row);
    const on = !!selected[key];
    const parcel = filter === "billed" || filter === "dispatched";
    const name = parcel ? (row.customer_label || "Customer") : (row.customer_name || "Customer");
    const city = parcel ? (row.customer_city || "") : (row.city_name || "");
    const phone = row.customer_phone || "";
    const when = L().stamp(stageWhen(row));
    const letter = esc(String(name || "?").slice(0, 1).toUpperCase());
    const num = !parcel && row.party_number ? `<span style="color:var(--muted);font-size:11px;font-weight:600;">#${esc(row.party_number)}</span> ` : "";
    const cash = !parcel && String(row.payment_type || "").toUpperCase() === "CASH"
      ? ` <span class="badge badge-amber" style="font-size:9px;padding:1px 4px;">CASH</span>` : "";
    const makers = creatorLine(row);
    const created = makers.length
      ? `<div style="display:block;margin:0;padding:8px 14px;background:#dcfce7;color:#166534;font-weight:800;font-size:16px;line-height:1.3;">Created by ${esc(makers.join(" · "))}</div>`
      : "";
    const meta = parcel
      ? [row.bill_number ? `Bill ${row.bill_number}` : "", row.total_pcs ? `${row.total_pcs} pcs` : ""].filter(Boolean).join(" · ")
      : [row.line_count ? `${row.line_count} lines` : "", row.total_quantity ? `${row.total_quantity} pcs` : ""].filter(Boolean).join(" · ");
    const tick = filter === "dispatched" ? "" : `<label style="display:flex;align-items:center;gap:6px;font-size:13px;"><input type="checkbox" ${on ? "checked" : ""} onchange="OrderDesk.toggle('${key}', this.checked)"> Select</label>`;
    const savedNote = noteKey(row);
    return `<div class="ord-order-card" onclick="OrderDesk.openTile('${key}')">
      <div class="ord-order-card-head">
        <div class="ord-order-card-avatar">${letter}</div>
        <div class="ord-order-card-party">
          <div class="ord-order-card-name">${num}${esc(name)}${cash}</div>
          <div class="ord-order-card-city">${esc([city, phone].filter(Boolean).join(" · "))}</div>
        </div>
        ${when ? `<div class="ord-order-card-time">${esc(when)}</div>` : ""}
      </div>
      ${created}
      ${customerNoteHtml(row)}
      ${markButton(row)}
      <div data-tile-note="${savedNote}" onclick="event.stopPropagation()">
        <button type="button" class="btn btn-secondary btn-sm" style="margin:6px 14px;" onclick="event.stopPropagation();App.editTileNote('${savedNote}')">Add note</button>
      </div>
      <div class="ord-order-card-body">${meta ? `<div class="ord-order-card-stat">${esc(meta)}</div>` : ""}</div>
      ${tick ? `<div class="ord-order-card-foot" onclick="event.stopPropagation()">${tick}</div>` : ""}
    </div>`;
  }

  function openFormsHtml() {
    return visibleRows().map(row => {
      const key = keyOf(row);
      const open = !!selected[key] && forms[key] && (forms[key].ready || forms[key].error);
      if (!open) return "";
      return `<div data-desk="${key}" style="margin:0 0 16px;padding:12px;border:1px solid #e2e8f0;border-radius:12px;background:#fff;">${formHtml(key)}</div>`;
    }).join("");
  }

  function markingFor(customerId, billIds) {
    const bills = String(billIds || "").split(",").filter(Boolean);
    const row = (raw || []).find(r => {
      if (Number(r.customer_id) !== Number(customerId)) return false;
      if (bills.length === 1 && r.bill_id) return String(r.bill_id) === bills[0];
      return !r.bill_id || bills.length !== 1;
    });
    return (row && row.marking) || "";
  }

  function toggleNotes(key) {
    if (openNoteKeys[key]) delete openNoteKeys[key];
    else openNoteKeys[key] = true;
    render();
  }

  async function setShowToCustomer(customerId, billIds, on) {
    const bills = String(billIds || "").split(",").filter(Boolean).map(Number);
    const row = (raw || []).find(r => {
      if (Number(r.customer_id) !== Number(customerId)) return false;
      if (bills.length === 1 && r.bill_id) return Number(r.bill_id) === bills[0];
      return !bills.length;
    });
    try {
      await api(`/customer-orders/customer/${customerId}/marking`, {
        method: "PATCH",
        body: JSON.stringify({
          kind: "marking",
          text: (row && row.marking) || "",
          bill_ids: bills,
          show_to_customer: !!on,
        }),
      });
      if (row) row.marking_show_to_customer = !!on;
      render();
    } catch (e) {
      toast(e.message || "Could not save");
      render();
    }
  }

  function reload() {
    return load().catch(e => toast(e.message || "Could not load orders"));
  }

  function openTile(key) {
    const row = (raw || []).find(r => keyOf(r) === key);
    if (!row || !row.customer_id) return;
    const bucket = filter === "new" ? "received" : filter === "confirmed" ? "open" : "billed";
    CustomerOrders.openDetail?.(row.customer_id, bucket);
  }

  function render() {
    assignNumbers();
    const root = document.getElementById("order-desk-root");
    if (!root) return;
    const rows = visibleRows();
    const buttons = L().buttonsFor(filter);
    const labels = { confirm: "Confirm all", bill: "Bill all", dispatch: "Dispatch all" };
    const hints = {
      new: "Customer orders waiting to be confirmed. Confirm all saves the edits and confirms. Bill all opens the bill. Dispatch all opens the bill and marks it sent after the bill is saved.",
      confirmed: "Confirmed orders, including orders created with New order. Bill all opens the bill form.",
      billed: "Bills not yet marked dispatched. Dispatch all uses the same dispatch edits, then marks them sent.",
      dispatched: "Already dispatched. This is a list only.",
    };
    const bar = buttons.map(b => `<button type="button" class="btn btn-primary" ${saving ? "disabled" : ""} onclick="OrderDesk.act('${b}')">${labels[b]}</button>`).join("");
    const list = rows.map(tileHtml).join("");
    const formsBlock = openFormsHtml();
    root.innerHTML = `
      <div class="ui-toolbar" style="display:flex;gap:8px;flex-wrap:wrap;align-items:end;margin-bottom:12px;">
        <button type="button" class="btn btn-secondary" onclick="OrderDesk.newOrder()">New order</button>
        ${[["new", "New"], ["confirmed", "Confirmed"], ["billed", "Billed"], ["dispatched", "Dispatched"]].map(([id, label]) =>
          `<button type="button" class="btn ${filter === id ? "btn-primary" : "btn-secondary"}" onclick="OrderDesk.setFilter('${id}')">${label}</button>`
        ).join("")}
        <label class="label" style="margin:0;">From <input type="date" class="input" value="${esc(dateFrom)}" onchange="OrderDesk.setFrom(this.value)"></label>
        <label class="label" style="margin:0;">To <input type="date" class="input" value="${esc(dateTo)}" onchange="OrderDesk.setTo(this.value)"></label>
        ${filter === "dispatched" ? "" : `<button type="button" class="btn btn-secondary" onclick="OrderDesk.selectAll()">Select all</button>`}
        ${bar}
      </div>
      ${filter === "confirmed" ? `<label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;margin:0 0 12px;">
        <input type="checkbox" ${hideCatalogues ? "checked" : ""} onchange="OrderDesk.setHideCatalogues(this.checked)" />
        Hide parties with a catalogue in confirmed
      </label>` : ""}
      <p style="margin:0 0 12px;color:var(--muted);font-size:13px;">${hints[filter] || ""}</p>
      ${list ? `<div class="ord-order-grid">${list}</div>` : `<p style="color:var(--muted);">Nothing in this list.</p>`}
      ${formsBlock ? `<div style="margin-top:16px;">${formsBlock}</div>` : ""}`;
    App.paintMarkAuthors?.();
  }

  async function load() {
    const path = filter === "new" ? "/customer-orders?bucket=received&day=all"
      : filter === "confirmed" ? "/customer-orders?bucket=open&day=all"
      : filter === "billed" ? "/freight-agents/parcels?status=pending&day=all"
      : "/freight-agents/parcels?status=picked&day=all";
    raw = await api(path) || [];
    selected = {};
    forms = {};
    render();
    if (filter === "new") App.setNewCount?.(raw.length);
    else App.refreshNewCount?.();
  }

  let keepRange = false;
  function openFresh(next) {
    filter = next || "new";
    dateFrom = "";
    dateTo = "";
    keepRange = true;
  }
  function open() {
    if (!keepRange) {
      const day = listDay();
      dateFrom = day;
      dateTo = day;
    }
    keepRange = false;
    load().catch(e => toast(e.message || "Could not load orders"));
  }
  function setFilter(next) {
    filter = next;
    load().catch(e => toast(e.message || "Could not load orders"));
  }
  function setHideCatalogues(on) {
    hideCatalogues = !!on;
    render();
  }
  function setFrom(v) { dateFrom = v || ""; render(); }
  function setTo(v) { dateTo = v || ""; render(); }
  function toggle(key, on) {
    if (on) selected[key] = true;
    else { delete selected[key]; delete forms[key]; }
    render();
  }
  function selectAll() {
    selected = {};
    for (const row of visibleRows()) selected[keyOf(row)] = true;
    render();
  }
  function newOrder() {
    CustomerOrders.openOfflineWizard?.();
  }

  function pull(key) {
    const root = document.querySelector(`[data-desk="${key}"]`);
    const f = forms[key];
    if (!root || !f) return;
    const val = (sel) => root.querySelector(sel);
    if (f.mode === "confirm") {
      root.querySelectorAll("[data-field=cqty]").forEach(el => {
        const line = f.lines[Number(el.dataset.i)];
        if (!line) return;
        const q = Number(el.value);
        const min = Number(line.min_qty) || 0;
        line.quantity = Number.isFinite(q) ? Math.max(min, q) : min;
      });
      const date = val("[data-field=cdate]");
      const mark = val("[data-field=cmark]");
      if (date) f.placedOn = date.value || f.placedOn;
      if (mark) f.narration = mark.value;
      const show = val("[data-field=cshow]");
      if (show) f.showToCustomer = !!show.checked;
      return;
    }
    if (!f.lines) {
      const agent = val("[data-field=agent]");
      const freight = val("[data-field=freight]");
      if (agent) f.freightAgentId = agent.value;
      if (freight) f.freightCharges = freight.value;
      return;
    }
    root.querySelectorAll("[data-field=bqty]").forEach(el => {
      const line = f.lines[Number(el.dataset.i)];
      if (line) line.quantity_to_ship = el.value;
    });
    root.querySelectorAll("[data-field=bdisc]").forEach(el => {
      const line = f.lines[Number(el.dataset.i)];
      if (!line || el.readOnly) return;
      if (String(el.value) !== String(line.discount_percent ?? "")) line.discSource = "pct";
      line.discount_percent = el.value;
    });
    root.querySelectorAll("[data-field=bnet]").forEach(el => {
      const line = f.lines[Number(el.dataset.i)];
      if (!line || el.readOnly) return;
      if (String(el.value) !== String(line.net_rate ?? "")) line.discSource = "net";
      line.net_rate = el.value;
    });
    const overall = val("[data-field=overall]");
    if (overall) f.overallDiscount = overall.value;
    const mode = val("[data-field=mode]");
    if (mode) f.transportMode = mode.value;
    const agent = val("[data-field=agent]");
    if (agent) {
      f.freightAgentId = agent.value;
      const hit = (shared.agents || []).find(a => String(a.id) === String(agent.value));
      f.freightAgentName = hit ? hit.name : "";
      if (!deskAgentIsVishnu(agent.value)) f.freightHandler = "";
    }
    const who = root.querySelector("[data-field=handler].btn-primary");
    if (who) f.freightHandler = who.textContent.trim();
    const freight = val("[data-field=freight]");
    if (freight) f.freightCharges = freight.value;
    const receipt = val("[data-field=receipt]");
    if (receipt) f.transportReceiptNumber = receipt.value;
    const pack = val("[data-field=pack]");
    if (pack) f.packagingCharges = pack.value;
    const series = val("[data-field=series]");
    if (series) f.billSeriesId = series.value;
    const bdate = val("[data-field=bdate]");
    if (bdate) f.billDate = bdate.value;
    const mark = val("[data-field=bmark]");
    if (mark) f.narration = mark.value;
    const show = val("[data-field=bshow]");
    if (show) f.showToCustomer = !!show.checked;
    const gst = val("[data-field=gst]");
    if (gst) f.gstEnabled = gst.checked;
    const rate = val("[data-field=gstrate]");
    if (rate) f.gstRate = rate.value;
    const keyEl = val("[data-field=cancelkey]");
    if (keyEl) f.cancelKey = keyEl.value;
    root.querySelectorAll("[data-field=cname]").forEach(el => {
      const row = f.additionalCharges[Number(el.dataset.i)];
      if (row) row.name = el.value;
    });
    root.querySelectorAll("[data-field=camt]").forEach(el => {
      const row = f.additionalCharges[Number(el.dataset.i)];
      if (row) row.amount = el.value;
    });
    root.querySelectorAll("[data-cat]").forEach(el => {
      if (!el.disabled) f.pickedCatalogs[el.dataset.cat] = el.value;
    });
  }

  function setConfirmSearch(key, v) { if (forms[key]) { pull(key); forms[key].search = v; render(); } }
  function setBillSearch(key, v) { if (forms[key]) forms[key].search = v; }
  function addBillSearchEnter(key, event) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    pull(key);
    const f = forms[key];
    if (!f) return;
    const q = String(f.search || "").trim().toLowerCase();
    if (!q) return;
    const matches = findItem(q);
    const exact = matches.filter(p => String(p.our_product_id || "").toLowerCase() === q);
    const pick = exact[0] || (matches.length === 1 ? matches[0] : null);
    if (!pick) return toast(matches.length ? "Type the full item number" : "No item", "error");
    addBillItem(key, pick.catalog_product_id);
  }
  function paintBillStock(input) {
    const stock = Number(input.dataset.stock);
    const qty = Number(input.value);
    const short = Number.isFinite(stock) && Number.isFinite(qty) && String(input.value) !== "" && qty > stock;
    const tr = input.closest("tr");
    if (!tr) return;
    tr.style.background = short ? "#fef2f2" : "";
    input.style.borderColor = short ? "#dc2626" : "";
    input.style.background = short ? "#fff1f2" : "";
    const name = tr.cells[0];
    let note = name?.querySelector(".stock-short");
    if (short) {
      if (!note && name) {
        note = document.createElement("div");
        note.className = "stock-short";
        note.style.cssText = "color:#b91c1c;font-weight:800;font-size:12px;";
        name.appendChild(note);
      }
      if (note) note.textContent = `Only ${stock} in stock`;
    } else if (note) note.remove();
    const stockCell = tr.cells[1];
    if (stockCell) {
      stockCell.style.color = short ? "#b91c1c" : "";
      stockCell.style.fontWeight = short ? "800" : "";
    }
  }
  function setCatalogsComplete(key, on) {
    pull(key);
    const f = forms[key];
    if (!f) return;
    f.catalogsComplete = !!on;
    if (!on) f.hideCatalogList = false;
    render();
  }
  function setMode(key, v) { pull(key); if (forms[key]) forms[key].transportMode = v; render(); }
  function setTransportBit(key) { pull(key); render(); }
  function setHandler(key, name) { pull(key); if (forms[key]) forms[key].freightHandler = name; render(); }
  function setDisc(key, mode) {
    pull(key);
    const f = forms[key];
    if (!f) return;
    f.discountEnabled = mode !== "off";
    f.useOverallDiscount = mode === "overall";
    render();
  }
  function setGst(key, on) { pull(key); if (forms[key]) forms[key].gstEnabled = !!on; render(); }
  function setBillAgent(key, on) { pull(key); if (forms[key]) forms[key].billOnAgent = !!on; render(); }
  function addCharge(key) { pull(key); forms[key]?.additionalCharges.push({ name: "", amount: "" }); render(); }
  function toggleCatalog(key, id, on) {
    pull(key);
    const f = forms[key];
    if (!f) return;
    if (on) { if (!Object.prototype.hasOwnProperty.call(f.pickedCatalogs, String(id))) f.pickedCatalogs[String(id)] = "0"; }
    else delete f.pickedCatalogs[String(id)];
    render();
  }
  function togglePlacement(key, id, on) {
    pull(key);
    const f = forms[key];
    if (!f) return;
    const n = Number(id);
    if (on) { if (!f.selectedPlacementIds.includes(n)) f.selectedPlacementIds.push(n); }
    else f.selectedPlacementIds = f.selectedPlacementIds.filter(x => x !== n);
    f.lines = L().applySelectedOrders(f);
    render();
  }
  function toggleSkip(line, addonId) {
    const skipped = new Set((line.skip_addon_ids || []).map(Number));
    const id = Number(addonId);
    if (skipped.has(id)) skipped.delete(id);
    else skipped.add(id);
    line.skip_addon_ids = [...skipped];
  }
  function toggleConfirmAddon(key, cid, addonId) {
    pull(key);
    const line = (forms[key]?.lines || []).find(l => Number(l.catalog_product_id) === Number(cid));
    if (!line) return;
    toggleSkip(line, addonId);
    render();
  }
  function toggleBillAddon(key, cid, addonId) {
    pull(key);
    const line = (forms[key]?.lines || []).find(l => Number(l.catalog_product_id) === Number(cid));
    if (!line) return;
    toggleSkip(line, addonId);
    render();
  }
  function removeConfirmLine(key, i) {
    pull(key);
    const f = forms[key];
    if (!f) return;
    const line = f.lines[i];
    if (line && Number(line.min_qty) > 0) { toast("Billed quantity stays on the order"); return; }
    f.lines.splice(i, 1);
    render();
  }
  function removeBillLine(key, i) { pull(key); forms[key]?.lines.splice(i, 1); render(); }
  function addConfirmItem(key, cid) {
    pull(key);
    const f = forms[key];
    const p = (shared.items || []).find(x => Number(x.catalog_product_id) === Number(cid));
    if (!f || !p) return;
    const existing = f.lines.find(l => Number(l.catalog_product_id) === Number(cid));
    if (existing) existing.quantity = Number(existing.quantity || 0) + 1;
    else f.lines.push({
      catalog_product_id: p.catalog_product_id,
      our_product_id: p.our_product_id,
      marking: p.marking || p.product_marking || "",
      quantity: 1,
      min_qty: 0,
      unit_price: p.selling_price,
      stock: p.quantity_on_hand,
      addons: (p.addons && p.addons.length) ? p.addons : (p.priced_addons || []),
      skip_addon_ids: [],
    });
    f.search = "";
    render();
  }
  function addBillItem(key, cid) {
    pull(key);
    const f = forms[key];
    const p = (shared.items || []).find(x => Number(x.catalog_product_id) === Number(cid));
    if (!f || !p) return;
    if (f.lines.some(l => Number(l.catalog_product_id) === Number(cid) && !l.direct)) {
      toast("That item is already booked — tick that order");
      return;
    }
    const existing = f.lines.find(l => Number(l.catalog_product_id) === Number(cid) && l.direct);
    if (existing) existing.quantity_to_ship = Number(existing.quantity_to_ship || 0) + 1;
    else f.lines.push({
      catalog_product_id: p.catalog_product_id,
      our_product_id: p.our_product_id,
      unit_price: p.selling_price,
      quantity_to_ship: 1,
      quantity_on_hand: p.quantity_on_hand,
      discount_percent: "",
      net_rate: L().calcNetFromDisc(p.selling_price, 0),
      discSource: "",
      addons: (p.addons && p.addons.length) ? p.addons : (p.priced_addons || []),
      skip_addon_ids: [],
      direct: true,
    });
    f.search = "";
    render();
  }

  function pickPlacement(detail) {
    const placements = (detail.placements || []).filter(p => p.status === "received");
    return placements.find(p => (p.lines || []).some(ln => ln.status === "active" && Number(ln.quantity) > Number(ln.quantity_billed || 0)))
      || placements.find(p => (p.lines || []).some(ln => ln.status === "active"))
      || placements[0]
      || null;
  }

  async function openConfirm(key, row) {
    const detail = await api(`/customer-orders/customer/${row.customer_id}?bucket=received`);
    const placement = pickPlacement(detail || {});
    if (!placement) throw new Error("No items in this order");
    const active = (placement.lines || []).filter(ln => ln.status === "active");
    if (!active.length) throw new Error("No items in this order");
    const lines = active.map(ln => {
      const hit = (shared.items || []).find(x => x.catalog_product_id === ln.catalog_product_id);
      const catalog = (hit && (hit.addons || hit.priced_addons)) || [];
      return {
        catalog_product_id: ln.catalog_product_id,
        our_product_id: ln.our_product_id,
        quantity: Number(ln.quantity) || 0,
        min_qty: Number(ln.quantity_billed) || 0,
        unit_price: ln.unit_price,
        stock: ln.stock ?? hit?.quantity_on_hand,
        addons: mergeAddons(ln.addons, catalog),
        skip_addon_ids: [],
      };
    });
    forms[key] = {
      mode: "confirm",
      ready: true,
      customerId: row.customer_id,
      placementId: placement.id,
      lines,
      narration: ownMark(row.marking) || "",
      latestMark: ownMark(row.marking) || "",
      customerNotes: customerNotes(row),
      showToCustomer: !!row.marking_show_to_customer,
      placedOn: String(placement.placed_at || row.display_date || today()).slice(0, 10),
      party: detail,
      otherCount: ((detail.placements || []).filter(p => p.status === "received").length > 1),
      search: "",
      confirmDuplicate: false,
      error: "",
    };
  }

  function mergeAddons(keptRows, catalog) {
    const byId = new Map();
    for (const a of [...(catalog || []), ...(Array.isArray(keptRows) ? keptRows : [])]) {
      if (a && a.addon_product_id != null) byId.set(Number(a.addon_product_id), a);
    }
    return [...byId.values()];
  }

  function freshBill(pctx, alsoPick) {
    const orders = pctx.orders || [];
    const state = {
      mode: alsoPick ? "dispatch" : "bill",
      ready: true,
      alsoPick: !!alsoPick,
      editBillId: null,
      customerId: pctx.customer_id,
      contextLines: pctx.lines || [],
      billableOrders: orders,
      selectedPlacementIds: orders.map(o => Number(o.placement_id)),
      lines: [],
      discountEnabled: false,
      useOverallDiscount: false,
      overallDiscount: "",
      gstEnabled: false,
      gstRate: "18",
      transportMode: "self_pickup",
      transportReceiptNumber: "",
      freightAgentId: "",
      freightHandler: "",
      freightCharges: "",
      packagingCharges: "",
      additionalCharges: [{ name: "", amount: "" }],
      billSeriesId: L().defaultBillSeriesId(shared.series),
      narration: ownMark(pctx.default_narration || pctx.latest_marking) || "",
      latestMark: pctx.latest_marking || "",
      customerNotes: Array.isArray(pctx.customer_markings) ? pctx.customer_markings : (pctx.customer_marking ? [pctx.customer_marking] : []),
      showToCustomer: !!pctx.marking_show_to_customer,
      billDate: today(),
      pickedCatalogs: {},
      dueCatalogs: [],
      catalogsComplete: !!pctx.catalogs_complete,
      hideCatalogList: !!pctx.catalogs_complete,
      commissionAgentId: pctx.commission_agent_id || null,
      commissionAgentName: pctx.commission_agent_name || "",
      billOnAgent: true,
      party: pctx,
      confirmDuplicate: false,
      error: "",
      savedBillId: 0,
      search: "",
    };
    state.lines = L().applySelectedOrders(state);
    state.credit = pctx.credit || null;
    return state;
  }

  async function openBill(key, customerId, alsoPick) {
    const [pctx, catalogs] = await Promise.all([
      api(`/customer-orders/customer/${customerId}/process-context`),
      api(`/our-catalogs/for-customer/${customerId}`).catch(() => []),
    ]);
    const state = freshBill(pctx, alsoPick);
    state.dueCatalogs = catalogs || [];
    if (!state.lines.length) throw new Error("Nothing left to bill");
    forms[key] = state;
  }

  async function confirmCustomer(row, key) {
    const f = forms[key];
    if (f && f.mode === "confirm") {
      pull(key);
      const err = L().offlineError(f);
      if (err) throw new Error(err);
      await api(`/customer-orders/placements/${f.placementId}`, {
        method: "PUT",
        body: JSON.stringify(L().offlineBody(f)),
      });
    }
    const marking = (f && f.mode === "confirm" ? f.narration : row.marking) || "";
    try {
      await api(`/customer-orders/customer/${row.customer_id}/confirm`, {
        method: "POST",
        body: JSON.stringify({ marking }),
      });
    } catch (e) {
      const msg = String(e.message || "").toLowerCase();
      if (!msg.includes("no pending") && !msg.includes("nothing to confirm")) throw e;
    }
  }

  function billFromPayload(bill, party, parcel) {
    const lines = (bill.lines || []).filter(ln => ln.status === "billed").map(l => ({
      catalog_product_id: l.catalog_product_id,
      our_product_id: l.our_product_id,
      unit_price: l.unit_price,
      quantity_to_ship: l.quantity_shipped,
      quantity_on_hand: l.stock ?? "—",
      discount_percent: l.discount_percent || "",
      net_rate: l.net_rate || L().calcNetFromDisc(l.unit_price, l.discount_percent || 0),
      discSource: l.price_entry === "net" ? "net" : (l.discount_percent ? "pct" : ""),
      addons: l.addons || [],
      skip_addon_ids: [],
      bill_line_id: l.id,
    }));
    const hasOverall = bill.discount_percent != null && Number(bill.discount_percent) > 0;
    const hasLine = lines.some(l => l.discount_percent && Number(l.discount_percent) > 0);
    const state = {
      mode: "dispatch",
      ready: true,
      alsoPick: true,
      editBillId: bill.id,
      customerId: bill.customer_id,
      lines,
      discountEnabled: hasOverall || hasLine,
      useOverallDiscount: hasOverall,
      overallDiscount: hasOverall ? String(bill.discount_percent) : "",
      gstEnabled: !!bill.gst_enabled,
      gstRate: bill.gst_rate_percent != null ? String(bill.gst_rate_percent) : "18",
      transportMode: bill.transport_mode || (bill.freight_agent_id ? "bus" : (Number(bill.freight_charges) > 0 ? "transport" : "self_pickup")),
      transportReceiptNumber: bill.transport_receipt_number || "",
      freightAgentId: bill.freight_agent_id != null ? String(bill.freight_agent_id) : "",
      freightHandler: bill.freight_handler || "",
      freightCharges: bill.freight_charges != null ? String(bill.freight_charges) : "",
      packagingCharges: bill.packaging_charges != null ? String(bill.packaging_charges) : "",
      additionalCharges: (bill.additional_charges || []).length
        ? bill.additional_charges.map(c => ({ name: c.name || "", amount: String(c.amount || "") }))
        : [{ name: "", amount: "" }],
      narration: bill.narration || "",
      showToCustomer: !!bill.narration_show_to_customer,
      customerNotes: Array.isArray(bill.customer_markings) ? bill.customer_markings : [],
      billDate: bill.bill_date ? String(bill.bill_date).slice(0, 10) : today(),
      pickedCatalogs: {},
      dueCatalogs: [],
      party,
      parcel,
      confirmDuplicate: false,
      error: "",
      search: "",
      cancelKey: "",
    };
    state.snapshot = JSON.stringify(L().billBody(state));
    return state;
  }

  async function openDispatchParcel(key, row) {
    const editable = L().billEditable(row.created_at, anyDayEdit());
    let party = { customer_name: row.customer_label, city_name: row.customer_city };
    try {
      const c = await api(`/customers/${row.customer_id}`);
      party = {
        customer_name: c.business_name || row.customer_label,
        city_name: c.city_name || row.customer_city,
        party_number: c.party_number,
        marker_1: c.marker_1,
        marker_2: c.marker_2,
        payment_type: c.payment_type,
      };
    } catch (_) {}
    if (!editable) {
      forms[key] = {
        mode: "dispatch",
        ready: true,
        alsoPick: true,
        customerId: row.customer_id,
        parcel: row,
        party,
        freightAgentId: row.freight_agent_id != null ? String(row.freight_agent_id) : "",
        freightCharges: row.freight_charges != null ? String(row.freight_charges) : "",
        snapshotAgent: row.freight_agent_id != null ? String(row.freight_agent_id) : "",
        snapshotFreight: row.freight_charges != null ? String(row.freight_charges) : "",
        error: "",
      };
      return;
    }
    const bill = await api(`/customer-orders/bills/${row.bill_id}`);
    if (bill.cancelled_at) throw new Error("Cannot edit — bill cancelled");
    if ((bill.lines || []).some(ln => ln.status === "closed")) throw new Error("Cannot edit — close was done");
    forms[key] = billFromPayload(bill, party, row);
  }

  async function openForms(kind, keys) {
    await ensureShared();
    let offset = 0;
    for (const key of keys) {
      const row = visibleRows().find(r => keyOf(r) === key);
      if (!row) continue;
      try {
        if (kind === "confirm") await openConfirm(key, row);
        else if (kind === "bill" || (kind === "dispatch" && filter !== "billed")) {
          if (filter === "new") await confirmCustomer(row, key);
          await openBill(key, row.customer_id, kind === "dispatch");
          forms[key].numberOffset = offset;
          offset += 1;
        } else {
          await openDispatchParcel(key, row);
        }
      } catch (e) {
        forms[key] = { ready: false, error: e.message || "Could not open", mode: kind };
      }
    }
    render();
  }

  function duplicateNote(detail) {
    const rows = (detail && detail.matches) || [];
    if (!rows.length) return "";
    const bits = rows.map(m => {
      const same = [];
      if (m.same_items && m.same_items.length) same.push(`same item ${m.same_items.join(", ")}`);
      if (m.same_amount) same.push(`same amount ₹${m.total}`);
      return `<li>${esc(m.bill_number || ("Order #" + (m.placement_id || "")))}: ${esc(same.join(" · "))}</li>`;
    }).join("");
    return `<div style="border:2px solid #b45309;background:#fffbeb;border-radius:12px;padding:12px;margin-top:8px;">
      <strong>This could be a duplicate entry.</strong>
      <ul style="margin:8px 0;">${bits}</ul>
      <p style="margin:0;">Press the button again to proceed with this one.</p>
    </div>`;
  }

  async function saveOne(kind, key, row) {
    const f = forms[key];
    pull(key);
    if (kind === "confirm") {
      const err = L().offlineError(f);
      if (err) throw new Error(err);
      try {
        await api(`/customer-orders/placements/${f.placementId}`, { method: "PUT", body: JSON.stringify(L().offlineBody(f)) });
      } catch (e) {
        if (e.status === 409 && e.detail && e.detail.matches) {
          if (!f.confirmDuplicate) {
            f.confirmDuplicate = true;
            f.duplicateHtml = duplicateNote(e.detail);
            f.error = "";
            const again = new Error("Check the duplicate warning, then press Confirm all again");
            again.held = true;
            throw again;
          }
          f.confirmDuplicate = true;
          await api(`/customer-orders/placements/${f.placementId}`, { method: "PUT", body: JSON.stringify(L().offlineBody(f)) });
        } else throw e;
      }
      await api(`/customer-orders/customer/${f.customerId}/confirm`, {
        method: "POST",
        body: JSON.stringify({ marking: f.narration || "", show_to_customer: !!f.showToCustomer }),
      });
      return;
    }
    if (f.lines) {
      if (f.savedBillId && f.alsoPick) {
        await api(`/freight-agents/parcels/${f.savedBillId}/pick`, { method: "POST", body: "{}" });
        f.picked = true;
        return;
      }
      const err = L().billError(f);
      if (err) throw new Error(err);
      const body = L().billBody(f);
      const opts = { method: f.editBillId ? "PUT" : "POST", body: JSON.stringify(body) };
      if (f.editBillId && f.cancelKey) opts.headers = { "X-Cancel-Key": f.cancelKey };
      const url = f.editBillId
        ? `/customer-orders/bills/${f.editBillId}`
        : `/customer-orders/customer/${f.customerId}/process`;
      if (f.editBillId && f.snapshot && f.snapshot === JSON.stringify(body)) {
        await api(`/freight-agents/parcels/${f.editBillId}/pick`, { method: "POST", body: "{}" });
        f.picked = true;
        return;
      }
      let res;
      try {
        res = await api(url, opts);
      } catch (e) {
        if (e.status === 409 && e.detail && e.detail.matches && !f.confirmDuplicate) {
          f.confirmDuplicate = true;
          f.duplicateHtml = duplicateNote(e.detail);
          const again = new Error("Check the duplicate warning, then press the button again");
          again.held = true;
          throw again;
        }
        throw e;
      }
      if (!f.editBillId) {
        f.savedBillId = res.bill_id;
        const series = shared.series.find(s => String(s.id) === String(f.billSeriesId));
        if (series) series.current_num = Number(series.current_num) + 1;
      }
      if (f.alsoPick) {
        const billId = f.editBillId || res.bill_id;
        await api(`/freight-agents/parcels/${billId}/pick`, { method: "POST", body: "{}" });
        f.picked = true;
      }
      return;
    }
    if (String(f.freightAgentId || "") !== String(f.snapshotAgent || "") || String(f.freightCharges || "") !== String(f.snapshotFreight || "")) {
      const body = { freight_agent_id: Number(f.freightAgentId) };
      if (String(f.freightCharges || "").trim() !== "") body.freight_charges = f.freightCharges;
      await api(`/freight-agents/parcels/${row.bill_id}`, { method: "PATCH", body: JSON.stringify(body) });
    }
    await api(`/freight-agents/parcels/${row.bill_id}/pick`, { method: "POST", body: "{}" });
    f.picked = true;
  }

  async function act(kind) {
    if (saving) return;
    const keys = selectedKeys();
    if (!keys.length) return toast("Select an order");
    const ready = keys.every(k => forms[k] && forms[k].ready && forms[k].mode === kind);
    if (ready && kind === "dispatch") {
      const msg = filter === "billed"
        ? "Mark the selected parcels dispatched? Bus freight is posted to the agent."
        : "Save these bills and mark them dispatched?";
      if (!window.confirm(msg)) return;
    }
    if (!ready) {
      saving = true;
      render();
      try { await openForms(kind, keys); }
      finally { saving = false; render(); }
      return;
    }
    for (const key of keys) pull(key);
    saving = true;
    render();
    const done = [];
    try {
      for (const key of keys) {
        const row = visibleRows().find(r => keyOf(r) === key);
        try {
          await saveOne(kind, key, row);
          done.push(key);
        } catch (e) {
          if (forms[key]) forms[key].error = e.held ? "" : (e.message || "Could not save");
          toast(e.message || "Could not save");
          break;
        }
      }
    } finally {
      saving = false;
    }
    if (done.length === keys.length) {
      toast(kind === "confirm" ? "Orders confirmed" : kind === "bill" ? "Bills saved" : "Dispatched", "success");
      App.invalidateCache?.("/customer-orders");
      App.invalidateCache?.("/stock");
      App.invalidateCache?.("/freight-agents");
      await load().catch(() => render());
      return;
    }
    for (const key of done) {
      delete selected[key];
      delete forms[key];
      raw = raw.filter(r => keyOf(r) !== key);
    }
    render();
  }

  return {
    open, openFresh, reload, setFilter, setHideCatalogues, setFrom, setTo, toggle, selectAll, newOrder, openTile, markingFor, toggleNotes, setShowToCustomer, act, pull,
    setConfirmSearch, setBillSearch, addBillSearchEnter, paintBillStock, setCatalogsComplete, setMode, setTransportBit, setHandler, setDisc, setGst, setBillAgent,
    addCharge, toggleCatalog, togglePlacement, toggleConfirmAddon, toggleBillAddon,
    removeConfirmLine, removeBillLine, addConfirmItem, addBillItem,
  };
})();
