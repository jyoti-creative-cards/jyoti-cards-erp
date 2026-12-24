// @slice 00-state
/** Stock — inventory, vendor order receipts */
const Stock = (() => {
  let ctx = {};
  let products = [];
  let viewMode = "grid";
  let wizardStep = 1;
  let wizardMode = null;
  let receiptSubmitBusy = false; // guard against double-click firing two receive/bill requests
  let wizardVendorId = null;
  let placedOrder = null;
  let wizardLines = [];
  let billFile = null;
  let billFileKey = null;
  let pendingDebitNotes = [];
  let receiptMeta = { billNumber: "", orderReceiptNumber: "", additionalCharges: "", totalBilledAmount: "", billingPct: "", gstPct: "", notes: "", eventDate: "", overallUpliftPct: "" };
  let wizardReceiptId = null; // selected pending-bill receipt (bill_received mode)
  let wizardPendingBillList = null; // { vendor_id, vendor_label, receipts } from /stock/vendor-order/{id}/received
  let billingTerms = null; // vendor's typed billing terms, loaded with the chosen receipt
  let billPreview = null; // { expected_bill_total, expected_extra_cash, suggested_debit_notes } from /bill-preview
// @slice 01-localToday
  function localToday() {
    const n = new Date();
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
  }
  let enteredFromAddStock = false;
  let receivePrefill = null;
  let offlineProductSearch = "";
  let offlineVendorSearch = "";
  let offlineVendorsCache = [];
  let wizardProducts = [];
  let offlineQtyPopupId = null; // legacy; product pick now uses inline qty
  let focusQtyProductId = null;
  let editReceiptId = null;
  let editReceiptType = null; // vendor_receive | vendor_bill | offline_vendor | vendor_order
  let editAddPickerOpen = false;
  let editAddSearch = "";
  const STOCK_COLS = [
    { key: "our_product_id", label: "Product ID", get: p => p.our_product_id },
    { key: "vendor", label: "Vendor", get: p => p.vendor_label || "" },
    { key: "qty", label: "On Hand", get: p => String(p.quantity_on_hand), numeric: true },
    { key: "price", label: "Sell Price", get: p => p.selling_price || "" },
  ];
  function init(context) { ctx = context; TableUtils.register("stock", () => {}); }
  function fmtPrice(val) {
    if (val == null || val === "") return "—";
    const n = Number(val);
    if (Number.isNaN(n)) return ctx.esc(String(val));
    const prefix = n < 0 ? "-₹" : "₹";
    return prefix + Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }
  function dnPayableEffect(dn) {
    if (dn._payable_effect != null) return Number(dn._payable_effect) || 0;
    if (dn.payable_effect != null) return Number(dn.payable_effect) || 0;
    const amt = Number(dn._amount ?? dn.amount) || 0;
    return dn.note_type === "item" ? -amt : amt;
  }
  function thumb(_url) {
    return `<div class="vo-thumb vo-thumb-empty">—</div>`;
  }
  let partyHoldFilter = "all";
  let partyHoldRows = [];

  function partyHoldParts(row) {
    const reserved = (Number(row.unconfirmed) || 0) + (Number(row.to_bill) || 0);
    const billed = Number(row.billed_not_dispatched) || 0;
    return { reserved, billed };
  }

  function setPartyHoldFilter(kind) {
    partyHoldFilter = kind === "billed" || kind === "reserved" ? kind : "all";
    const host = document.getElementById("party-hold-block");
    if (host) host.outerHTML = reservedByPartyTable(partyHoldRows);
  }

  function reservedByPartyTable(rows) {
    partyHoldRows = rows || [];
    if (!partyHoldRows.length) return "";
    const shown = partyHoldRows.filter(r => {
      const parts = partyHoldParts(r);
      if (partyHoldFilter === "reserved") return parts.reserved > 0;
      if (partyHoldFilter === "billed") return parts.billed > 0;
      return parts.reserved > 0 || parts.billed > 0;
    });
    const chip = (id, label) => `<button type="button" class="btn btn-sm ${partyHoldFilter === id ? "btn-primary" : "btn-secondary"}" onclick="Stock.setPartyHoldFilter('${id}')">${label}</button>`;
    const body = shown.length ? shown.map(r => {
      const parts = partyHoldParts(r);
      const billId = Number(r.bill_id) || 0;
      const bucket = Number(r.unconfirmed) > 0 ? "received" : "open";
      const orderBtn = parts.reserved > 0
        ? `<button type="button" class="btn btn-ghost btn-sm" onclick="Stock.openCustomerHold(${Number(r.customer_id) || 0}, '${bucket}')">Open order</button>`
        : "";
      const billBtn = billId
        ? `<button type="button" class="btn btn-ghost btn-sm" onclick="Stock.openVoucher('customer_bill', ${billId})">Open bill</button>`
        : "";
      return `<tr>
        <td><strong>${ctx.esc(r.customer_name || "—")}</strong></td>
        <td>${ctx.esc(r.city_name || "—")}</td>
        <td>${parts.reserved}</td>
        <td>${parts.billed}</td>
        <td style="white-space:nowrap;">${orderBtn} ${billBtn}</td>
      </tr>`;
    }).join("") : `<tr><td colspan="5" style="color:var(--muted);">Nothing in this filter</td></tr>`;
    return `<div class="detail-section" id="party-hold-block">
        <h4>Who has this item</h4>
        <p style="color:var(--muted);font-size:12px;margin:0 0 8px;">Reserved is not billed yet. Billed is already invoiced. Open order or Open bill shows the full document.</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin:0 0 10px;">
          ${chip("all", "All")}
          ${chip("reserved", "Reserved")}
          ${chip("billed", "Billed")}
        </div>
        <table class="data history-table"><thead><tr>
          <th>Party</th><th>City</th><th>Reserved</th><th>Billed</th><th></th>
        </tr></thead><tbody>${body}</tbody></table>
      </div>`;
  }

  function openCustomerHold(customerId, bucket) {
    if (!customerId) return;
    if (typeof App !== "undefined" && App.closeDetail) App.closeDetail();
    if (typeof App !== "undefined" && App.showView) App.showView("selling");
    if (typeof CustomerOrders !== "undefined" && CustomerOrders.openDetail) {
      CustomerOrders.openDetail(customerId, bucket || "open");
    }
  }
  async function load() {
    if (typeof Products !== "undefined" && Products.refreshHub) await Products.refreshHub();
  }
  function setViewMode() { /* legacy no-op — Products hub owns view */ }
  function render() { /* legacy no-op */ }
  function renderGrid() { /* legacy — Products hub owns list */ }
  function renderTable() { /* legacy — Products hub owns list */ }
  async function openDetail(id) {
    if (typeof Products !== "undefined" && Products.openProductDetail) {
      return Products.openProductDetail(id, "stock");
    }
    ctx.showLoading?.();
    try {
      const p = await ctx.api(`/stock/products/${id}`, {}, 0);
      const altRows = (p.alternatives || []).length
        ? `<div class="alt-chip-row">${(p.alternatives || []).map(a => {
            const img = (a.image_urls && a.image_urls[0]) || "";
            const place = [a.vendor_name, a.vendor_city].filter(Boolean).join(" · ");
            return `<button type="button" class="alt-chip">
              <span class="alt-chip-empty"></span>
              <span class="alt-chip-body">
                <strong>${ctx.esc(a.our_product_id)}</strong>
                <span>${ctx.esc(place || "—")}</span>
                <span>${fmtPrice(a.buying_price)}${a.selling_price ? ` / ${fmtPrice(a.selling_price)}` : ""}</span>
              </span>
            </button>`;
          }).join("")}</div>`
        : `<p style="color:var(--muted);font-size:13px;margin:0;">No alternatives</p>`;
      const ledgerRows = ledgerTableHtml(p.ledger);
      const img = (p.image_urls && p.image_urls[0]) || "";
      const realSell = p.selling_price != null && p.selling_price !== ""
        && Number(p.selling_price) !== Number(p.buying_price);
      const sellHtml = realSell
        ? `<div class="stock-price-row"><strong>${fmtPrice(p.selling_price)}</strong>
            ${ctx.isAdmin?.() ? `<button class="btn btn-secondary btn-sm" onclick="Stock.setSellingPrice(${p.catalog_product_id}, '${ctx.esc(String(p.selling_price))}')">Set</button>` : ""}</div>`
        : `<div class="stock-price-row"><span class="prod-price-missing">Not set</span>
            ${ctx.isAdmin?.() ? `<button class="btn btn-primary btn-sm" onclick="Stock.setSellingPrice(${p.catalog_product_id}, '')">Set sell price</button>` : ""}</div>`;
      const statusBadge = p.stock_status === "in_stock" ? "badge-green"
        : p.stock_status === "low_stock" ? "badge-amber"
        : p.stock_status === "negative_stock" ? "badge-red" : "badge-gray";
      ctx.openDetail(p.our_product_id, `
        <div style="display:flex;gap:16px;margin-bottom:20px;align-items:flex-start;">
          ${img ? `<img src="${ctx.esc(img)}" class="stock-detail-img" onclick="Products.enlargeImage(decodeURIComponent('${encodeURIComponent(img)}'))" style="cursor:zoom-in;" />` : ""}
          <div>
            <div style="font-size:13px;color:var(--muted);">${ctx.esc(p.vendor_label)}${p.year_group ? ` · ${ctx.esc(p.year_group)}` : ""}</div>
            <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <span class="badge badge-blue">On hand: ${p.quantity_on_hand}</span>
              <span class="badge ${statusBadge}">${ctx.esc((p.stock_status || "").replace(/_/g, " "))}</span>
              <span class="badge badge-gray" title="Vendor inbound goods not yet received — not a customer reservation">Pending order (vendor inbound): ${p.quantity_pending}</span>
              ${ctx.isAdmin?.() ? `<button class="btn btn-secondary btn-sm" onclick="Stock.adjustStock(${p.catalog_product_id}, ${p.quantity_on_hand})">Adjust stock</button>` : ""}
            </div>
          </div>
        </div>
        <div class="stock-price-panel">
          <div class="stock-price-block">
            <span class="stock-price-label">Sell price</span>
            ${sellHtml}
          </div>
          <div class="stock-price-block">
            <span class="stock-price-label">Buy price</span>
            <strong>${fmtPrice(p.buying_price)}</strong>
          </div>
          <div class="stock-price-block">
            <span class="stock-price-label">Low stock threshold</span>
            <div class="stock-price-row">
              <strong>${p.low_stock_threshold ?? 5}</strong>
              ${ctx.canWrite?.("stock") || ctx.canWrite?.("catalog")
                ? `<button class="btn btn-threshold" onclick="Stock.editThreshold(${p.catalog_product_id}, ${p.low_stock_threshold ?? 5})">Set threshold</button>`
                : ""}
            </div>
          </div>
        </div>
        <div class="review-grid" style="margin:16px 0 20px;">
          ${ctx.reviewRow("Vendor product ID", p.vendor_product_id || "—")}
          ${ctx.reviewRow("Year group", p.year_group || "—")}
          ${ctx.reviewRow("Category", p.category || "—")}
        </div>
        <div style="margin-bottom:16px;"><strong style="font-size:13px;">Alternatives</strong><div style="margin-top:8px;">${altRows}</div></div>
        ${reservedByPartyTable(p.reserved_by_party)}
        <div class="detail-section">
          <h4>Stock Ledger</h4>
          <p style="font-size:12px;color:var(--muted);margin:0 0 8px;">Click a row to open that bill.</p>
          ${ledgerRows}
        </div>`,
        `${(ctx.canWrite?.("catalog") || ctx.isAdmin?.()) ? `<button type="button" class="btn btn-secondary btn-sm" onclick="event.stopPropagation();Catalog.openEdit(${p.catalog_product_id}, 'stock')">Edit</button>` : ""}
         <button class="btn btn-secondary btn-sm" onclick="Catalog.openDetail(${p.catalog_product_id})">Catalog view</button>
         <button class="btn btn-primary" style="flex:1;" onclick="App.closeDetail()">Close</button>`,
        "lg"
      );
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }
  function openAddWizard() {
    wizardStep = 1; wizardMode = null; wizardVendorId = null; placedOrder = null;
    wizardLines = []; billFile = null; billFileKey = null; pendingDebitNotes = [];
    offlineVendorsCache = []; wizardProducts = []; // always fetch fresh on open
    enteredFromAddStock = true;
    receiptMeta = { billNumber: "", orderReceiptNumber: "", additionalCharges: "", totalBilledAmount: "", billingPct: "", gstPct: "", notes: "", eventDate: localToday() };
    document.getElementById("stock-wizard")?.classList.remove("hidden");
    renderWizard();
  }
  function closeWizard() {
    document.getElementById("stock-wizard")?.classList.add("hidden");
    document.querySelector("#stock-wizard .modal-header h3").textContent = "Add Stock";
    document.querySelector("#stock-wizard .stock-wiz-modal")?.classList.remove("stock-wiz-wide");
    offlineQtyPopupId = null;
    editReceiptId = null;
    editReceiptType = null;
    editAddPickerOpen = false;
    editAddSearch = "";
  }
  async function openReceiveForVendor(vendorId, prefill) {
    wizardStep = vendorId ? 2 : 1;
    wizardMode = "receive_goods";
    wizardVendorId = vendorId || null;
    placedOrder = null;
    wizardLines = [];
    billFile = null;
    billFileKey = null;
    pendingDebitNotes = [];
    offlineVendorSearch = "";
    offlineVendorsCache = [];
    receivePrefill = prefill || null;
    enteredFromAddStock = false;
    receiptMeta = { billNumber: "", orderReceiptNumber: "", additionalCharges: "", totalBilledAmount: "", billingPct: "", gstPct: "", notes: "", eventDate: localToday() };
    document.getElementById("stock-wizard")?.classList.remove("hidden");
    document.querySelector("#stock-wizard .modal-header h3").textContent = "Receive Goods";
    await renderWizard();
  }
  async function openBillForVendor(vendorId, prefill) {
    wizardStep = vendorId ? 2 : 1;
    wizardMode = "bill_received";
    wizardVendorId = vendorId || null;
    placedOrder = null;
    wizardLines = [];
    billFile = null;
    billFileKey = null;
    pendingDebitNotes = [];
    offlineVendorSearch = "";
    offlineVendorsCache = [];
    receivePrefill = prefill || null;
    enteredFromAddStock = false;
    wizardReceiptId = null;
    wizardPendingBillList = null;
    billingTerms = null;
    billPreview = null;
    receiptMeta = { billNumber: "", orderReceiptNumber: "", additionalCharges: "", totalBilledAmount: "", billingPct: "", gstPct: "", notes: "", eventDate: localToday(), overallUpliftPct: "" };
    document.getElementById("stock-wizard")?.classList.remove("hidden");
    document.querySelector("#stock-wizard .modal-header h3").textContent = "Bill Order";
    await renderWizard();
  }
  async function openOfflineWizard(vendorId) {
    wizardStep = vendorId ? 2 : 1;
    wizardMode = "offline_vendor";
    wizardVendorId = vendorId || null;
    placedOrder = vendorId ? { vendor_id: vendorId, vendor_label: "Receive without order" } : null;
    wizardProducts = [];
    wizardLines = [];
    offlineProductSearch = "";
    offlineVendorSearch = "";
    offlineVendorsCache = [];
    billFile = null;
    billFileKey = null;
    pendingDebitNotes = [];
    receiptMeta = { billNumber: "", orderReceiptNumber: "", additionalCharges: "", totalBilledAmount: "", billingPct: "", gstPct: "", notes: "", eventDate: localToday() };
    document.getElementById("stock-wizard")?.classList.remove("hidden");
    document.querySelector("#stock-wizard .modal-header h3").textContent = "Receive without order";
    if (vendorId) {
      try {
        const v = await ctx.api(`/vendors/${vendorId}`, {}, 60000);
        placedOrder = { vendor_id: vendorId, vendor_label: v.city_name ? `${v.business_name} — ${v.city_name}` : v.business_name };
      } catch (_) {}
    }
    await renderWizard();
  }
  function openOfflineForVendor(vendorId) { return openOfflineWizard(vendorId); }
  function billedRateInputValue(l) {
    // billed_rate is null when the underlying buying_price is hidden (no
    // costs.read) and the biller hasn't typed one in yet — don't fall back to
    // Number(l.buying_price) here, since that's the masked "—" string and
    // renders as a bogus "NaN".
    if (l.billed_rate != null && Number.isFinite(Number(l.billed_rate))) return Number(l.billed_rate).toFixed(2);
    if (Number.isFinite(Number(l.buying_price))) return Number(l.buying_price).toFixed(2);
    return "";
  }
  function billedAmountInputValue(l) {
    if (l.billed_amount != null && Number.isFinite(Number(l.billed_amount))) return Number(l.billed_amount).toFixed(2);
    return "";
  }
  function productIdLabel(p) {
    const our = p?.our_product_id || "";
    const year = p?.year_group ? ` [${p.year_group}]` : "";
    const vid = p?.vendor_product_id;
    const base = vid ? `${our}${year} / (${vid})` : `${our}${year}`;
    return base;
  }
  function filterOfflineProducts() {
    const q = offlineProductSearch.trim().toLowerCase();
    if (!q) return wizardProducts;
    const scored = [];
    for (const p of wizardProducts) {
      const id = String(p.our_product_id || "").toLowerCase();
      const vid = String(p.vendor_product_id || "").toLowerCase();
      const cat = String(p.category || "").toLowerCase();
      let score = 0;
      if (id === q || vid === q) score = 100;
      else if (id.startsWith(q) || vid.startsWith(q)) score = 80;
      else if (id.includes(q) || vid.includes(q)) score = 40;
      else if (cat.startsWith(q)) score = 30;
      else if (cat.includes(q)) score = 10;
      else continue;
      scored.push({ p, score, id });
    }
    scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return scored.map(x => x.p);
  }
  function onOfflineProductSearch(val) {
    const prev = document.getElementById("stock-offline-product-search");
    const start = prev?.selectionStart;
    offlineProductSearch = val || "";
    Promise.resolve(renderWizard()).then(() => {
      const inp = document.getElementById("stock-offline-product-search");
      if (!inp) return;
      inp.focus();
      if (typeof start === "number") {
        try { inp.setSelectionRange(start, start); } catch (_) {}
      }
    });
  }
  function pickMode(mode) {
    if (mode === "manual") {
      wizardMode = "offline_vendor";
      wizardStep = 1;
      wizardVendorId = null;
      placedOrder = null;
      wizardProducts = [];
      wizardLines = [];
      offlineProductSearch = "";
      billFile = null;
      billFileKey = null;
      pendingDebitNotes = [];
      receiptMeta = { billNumber: "", orderReceiptNumber: "", additionalCharges: "", totalBilledAmount: "", billingPct: "", gstPct: "", notes: "", eventDate: localToday() };
      document.querySelector("#stock-wizard .modal-header h3").textContent = "Receive without order";
      renderWizard();
      return;
    }
    if (mode === "vendor_order") {
      wizardMode = "receive_goods";
      wizardStep = 1;
      wizardVendorId = null;
      placedOrder = null;
      wizardLines = [];
      billFile = null;
      billFileKey = null;
      pendingDebitNotes = [];
      enteredFromAddStock = true;
      receiptMeta = { billNumber: "", orderReceiptNumber: "", additionalCharges: "", totalBilledAmount: "", billingPct: "", gstPct: "", notes: "", eventDate: localToday() };
      document.querySelector("#stock-wizard .modal-header h3").textContent = "Receive Goods";
      renderWizard();
      return;
    }
    wizardMode = mode; wizardStep = 2; renderWizard();
  }
  function setStockWizardChrome(title, sub) {
    const t = document.getElementById("stock-wizard-title");
    const s = document.getElementById("stock-wizard-sub");
    if (t) t.textContent = title;
    if (s) s.textContent = sub;
  }
  function dnDisplayLabel(dn) {
    const dirLabels = {
      short: "Short delivery",
      extra: "Extra goods",
      over: "Bill overcharged",
      under: "Bill undercharged",
    };
    const dir = dn.direction || dn._direction;
    const dirLabel = dn._direction_label || dirLabels[dir] || "";
    // Value-type notes can be tied to one line (rate/amount mismatch on that item) or to
    // the whole bill (total mismatch, no product) — show the item when we have one, same
    // as item-type (qty mismatch) notes already do, instead of a bare "₹X" figure.
    const itemLabel = dn._label || (dn.our_product_id || dn.catalog_product_id ? productIdLabel(dn) : "");
    if (dirLabel) {
      if (dn.note_type === "item") return `${dirLabel}: ${itemLabel} × ${Math.abs(dn.quantity || 0)}`;
      const amt = fmtPrice(Math.abs(Number(dn.amount) || Number(dn._amount) || 0));
      return itemLabel ? `${dirLabel}: ${itemLabel} — ${amt}` : `${dirLabel}: ${amt}`;
    }
    if (dn.note_type === "item") return `${itemLabel} × ${dn.quantity}`;
    return itemLabel ? `Value adjustment: ${itemLabel}` : "Value adjustment";
  }
  /** Lines eligible for debit notes: received or billed > 0 */
  function billableLines() {
    return wizardLines.filter(l => (l.quantity_received || 0) > 0 || (l.quantity_billed || 0) > 0);
  }
  function wizardQtySum(field) {
    return wizardLines.reduce((s, l) => s + (Number(l[field]) || 0), 0);
  }
  function lineQtySum(lines, field) {
    return (lines || []).reduce((s, l) => s + (Number(l[field]) || 0), 0);
  }
  function refreshQtyFooter() {
    const billed = document.getElementById("stock-tfoot-billed");
    if (billed) billed.textContent = String(wizardQtySum("quantity_billed"));
    const recv = document.getElementById("stock-tfoot-received");
    if (recv) recv.textContent = String(wizardQtySum("quantity_received"));
    const pending = document.getElementById("stock-tfoot-pending");
    if (pending) pending.textContent = String(wizardQtySum("quantity_ordered"));
    const amt = document.getElementById("stock-tfoot-amount");
    if (amt) amt.textContent = fmtPrice(wizardQtySum("billed_amount"));
    const upliftAmt = document.getElementById("stock-uplift-amount");
    if (upliftAmt) upliftAmt.textContent = fmtPrice(increasedGoodsAmount());
  }
  function receivedLines() {
    return wizardLines.filter(l => (l.quantity_received || 0) > 0);
  }
  function renderVendorBillingTermsCard() {
    if (!billingTerms) return "";
    const t = billingTerms;
    const isSplit = Number(t.billing_pct) < 100;
    const rows = [];
    rows.push(`<tr><td>Billing</td><td>${Number(t.billing_pct)}% of item value${isSplit ? " (split billing)" : ""}</td></tr>`);
    if (Number(t.discount_pct) > 0) rows.push(`<tr><td>Discount</td><td>${Number(t.discount_pct)}%</td></tr>`);
    if (Number(t.additional_charge) > 0) rows.push(`<tr><td>${ctx.esc(t.additional_charge_label || "Additional charge")}</td><td>+${fmtPrice(t.additional_charge)}</td></tr>`);
    rows.push(`<tr><td>GST</td><td>${t.gst_included ? `${Number(t.gst_rate_pct)}% included` : "Not included"}</td></tr>`);
    return `
      <div class="stock-bill-card" style="margin-bottom:12px;background:#f0f9ff;border:1px solid #bae6fd;">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">
          <span style="font-weight:600;font-size:14px;">Vendor billing terms</span>
        </div>
        ${t.billing_notes ? `<p style="font-size:13px;color:var(--muted);margin:0 0 8px;">${ctx.esc(t.billing_notes)}</p>` : ""}
        <table class="data" style="font-size:13px;margin:0;width:100%;"><tbody>${rows.join("")}</tbody></table>
      </div>`;
  }
  async function selectPendingReceipt(receiptId) {
    wizardReceiptId = receiptId;
    ctx.showLoading?.();
    try {
      const detail = await ctx.api(`/stock/receipts/${receiptId}/for-bill`, {}, 0);
      billingTerms = detail.billing_terms || null;
      placedOrder = detail;
      wizardLines = (detail.lines || []).map(l => {
        // buying_price is the masked "—" placeholder (see cost_visibility.hide_cost)
        // for staff without costs.read — Number("—")||0 used to silently seed a real,
        // submittable billed_amount of 0 for real goods received (the backend only
        // falls back to its own real buying_price when the client sends null, not an
        // explicit 0). Leave both null so the input renders blank and the biller must
        // type the vendor's paper rate/amount manually.
        const priceKnown = Number.isFinite(Number(l.buying_price));
        return {
          catalog_product_id: l.catalog_product_id,
          our_product_id: l.our_product_id,
          vendor_product_id: l.vendor_product_id || "",
          year_group: l.year_group || "",
          quantity_received: l.quantity_received,
          quantity_billed: l.quantity_received,
          billed_amount: priceKnown ? (Number(l.quantity_received) || 0) * Number(l.buying_price) : null,
          billed_rate: priceKnown ? l.buying_price : null,
          _priceHidden: !priceKnown,
          buying_price: l.buying_price,
          unit: l.unit,
          image_urls: l.image_urls || [],
        };
      });
      receiptMeta.totalBilledAmount = detail.expected_bill_amount || "";
      receiptMeta.billingPct = billingTerms ? String(Number(billingTerms.billing_pct)) : "";
      receiptMeta.gstPct = billingTerms ? String(Number(billingTerms.gst_rate_pct)) : "";
      receiptMeta.overallUpliftPct = detail.overall_uplift_pct ? String(Number(detail.overall_uplift_pct)) : "";
      billPreview = null;
      pendingDebitNotes = [];
    } catch (e) {
      ctx.toast(e.message, "error");
      wizardReceiptId = null;
    } finally { ctx.hideLoading?.(); }
    await renderWizard();
  }
  function changePendingReceipt() {
    wizardReceiptId = null;
    wizardLines = [];
    billingTerms = null;
    billPreview = null;
    pendingDebitNotes = [];
    renderWizard();
  }
  function billingPctOverridePayload() {
    const pct = parseFloat(receiptMeta.billingPct);
    return (pct > 0 && pct <= 100) ? { billing_pct_override: pct } : {};
  }
  function gstPctOverridePayload() {
    const pct = parseFloat(receiptMeta.gstPct);
    return (pct >= 0 && pct <= 100) ? { gst_rate_pct_override: pct } : {};
  }
  function overallUpliftPayload() {
    const raw = String(receiptMeta.overallUpliftPct ?? "").trim();
    if (raw === "") return { overall_uplift_pct: 0 };
    const pct = parseFloat(raw);
    return (Number.isFinite(pct) && pct >= 0) ? { overall_uplift_pct: pct } : { overall_uplift_pct: 0 };
  }
  function goodsTotalAmount() {
    return wizardLines.reduce((s, l) => {
      const priceKnown = Number.isFinite(Number(l.buying_price));
      if (!priceKnown) return s + (Number(l.billed_amount) || 0);
      return s + (Number(l.quantity_received) || 0) * Number(l.buying_price);
    }, 0);
  }
  function increasedGoodsAmount() {
    const goods = goodsTotalAmount();
    const pct = parseFloat(receiptMeta.overallUpliftPct);
    if (!Number.isFinite(pct) || pct <= 0) return goods;
    return goods * (1 + pct / 100);
  }
  function renderOverallUpliftCard() {
    const goods = goodsTotalAmount();
    const increased = increasedGoodsAmount();
    const pct = String(receiptMeta.overallUpliftPct ?? "");
    return `
      <div class="stock-bill-card" style="margin-bottom:12px;">
        <label class="label">Increase overall amount by
          <input type="number" min="0" step="0.01" class="input" id="stock-overall-uplift" value="${ctx.esc(pct)}" style="width:90px;display:inline-block;margin:0 6px;" oninput="Stock.setOverallUplift(this.value)" />
          %
        </label>
        <p style="margin:8px 0 0;font-size:13px;">Increased amount: <strong id="stock-uplift-amount">${fmtPrice(increased)}</strong>
          <span style="color:var(--muted);"> (goods ${fmtPrice(goods)})</span></p>
      </div>`;
  }
  async function refreshBillPreview() {
    const total = parseFloat(receiptMeta.totalBilledAmount) || 0;
    try {
      const preview = await ctx.api(`/stock/receipts/${wizardReceiptId}/bill-preview`, {
        method: "POST",
        body: JSON.stringify({
          total_billed_amount: total,
          lines: wizardLines.map(l => ({
            catalog_product_id: l.catalog_product_id,
            quantity_billed: l.quantity_billed || 0,
            billed_amount: l.billed_amount != null ? l.billed_amount : null,
          })),
          ...billingPctOverridePayload(),
          ...gstPctOverridePayload(),
          ...overallUpliftPayload(),
        }),
      }, 0);
      billPreview = preview;
      pendingDebitNotes = pendingDebitNotes.filter(dn => !dn._auto_suggested);
      for (const s of preview.suggested_debit_notes || []) {
        const amt = Number(s.amount) || 0;
        pendingDebitNotes.push({
          note_type: s.note_type,
          direction: s.direction,
          catalog_product_id: s.catalog_product_id,
          quantity: null,
          amount: amt,
          notes: s.notes,
          source: "auto",
          _auto_suggested: true,
          _label: s.our_product_id ? productIdLabel(s) : null,
          _amount: amt,
          _payable_effect: s.direction === "over" ? -amt : amt,
        });
      }
    } catch (e) { ctx.toast(e.message, "error"); }
  }
// @slice 02-renderWizard
  async function renderWizard() {
    const stepsEl = document.getElementById("stock-wizard-steps");
    const bodyEl = document.getElementById("stock-wizard-body");
    const footerEl = document.getElementById("stock-wizard-footer");
    if (!stepsEl || !bodyEl || !footerEl) return;
    const labels = wizardMode === "edit_receipt"
      ? ["Edit bill"]
      : wizardMode === "offline_vendor"
      ? ["Vendor", "Products", "Receipt", "Review"]
      : wizardMode === "receive_goods"
      ? ["Vendor", "Receive", "Review"]
      : wizardMode === "bill_received"
      ? ["Vendor", "Bill", "Debit Note", "Review"]
      : ["Source"];
    stepsEl.innerHTML = labels.map((lbl, i) => {
      const n = i + 1;
      const cls = n === wizardStep ? "step active" : n < wizardStep ? "step done" : "step";
      return `<div class="${cls}"><span class="step-num">${n < wizardStep ? "✓" : n}</span><span class="step-label">${lbl}</span></div>`;
    }).join("");
    if (wizardMode === "edit_receipt") {
      // "offline_vendor" (received w/o a placed order) is unbilled, same as
      // "vendor_receive" — submitReceipt() below already treats them the same
      // way; this used to fall through to the bill-editing form/labels instead
      // of the plain receive-quantities one, demanding a bill number/amount for
      // a receipt that was never billed.
      const isRecvEdit = editReceiptType === "vendor_receive" || editReceiptType === "offline_vendor" || editReceiptType === "vendor_order";
      const isBillEdit = editReceiptType === "vendor_bill";
      setStockWizardChrome(
        isRecvEdit ? "Edit Receive" : "Edit Vendor Bill",
        `${ctx.esc(placedOrder?.display_name || (receiptMeta.orderReceiptNumber ? `Receipt ${receiptMeta.orderReceiptNumber}` : `Receipt #${editReceiptId}`))} — ${ctx.esc(placedOrder?.vendor_label || "")}`
      );
      const totals = calcReviewTotals(isBillEdit ? wizardLines.filter(l => (l.quantity_billed || 0) > 0) : billableLines());
      if (isRecvEdit) {
        if (editAddPickerOpen && !wizardProducts.length) {
          try { wizardProducts = await ctx.api(`/vendor-orders/vendor/${wizardVendorId}/products`, {}, 60000); }
          catch (e) { ctx.toast(e.message, "error"); }
        }
        const pickedIds = new Set(wizardLines.map(l => l.catalog_product_id));
        const q = editAddSearch.trim().toLowerCase();
        const pickerList = wizardProducts.filter(p => {
          if (pickedIds.has(p.id)) return false;
          if (!q) return true;
          return String(p.our_product_id || "").toLowerCase().includes(q)
            || String(p.vendor_product_id || "").toLowerCase().includes(q);
        }).slice(0, 30);
        bodyEl.innerHTML = `
          <div class="vo-wiz-step-head">
            <h4>Edit received quantities</h4>
            <p>Stock and open pending update on save. Cannot go below already-billed qty. Add, remove or edit any line. Old PDF removed; history kept.</p>
          </div>
          <div class="stock-receive-table-wrap">
            <table class="data stock-receive-table"><thead><tr>
              <th>Product</th><th>Received</th><th></th>
            </tr></thead><tbody>
              ${wizardLines.map((l, i) => `<tr>
                <td><strong>${ctx.esc(productIdLabel(l))}</strong></td>
                <td><input type="number" min="0" class="input stock-qty-input" value="${l.quantity_received || ""}" onchange="Stock.setLine(${i},'quantity_received',this.value)" /></td>
                <td><button type="button" class="btn btn-secondary btn-sm" title="Remove item" onclick="Stock.removeEditLine(${i})">✕</button></td>
              </tr>`).join("")}
              ${!wizardLines.length ? `<tr><td colspan="3" style="color:var(--muted);">No items — add one below.</td></tr>` : ""}
            </tbody></table>
          </div>
          ${editAddPickerOpen ? `
            <div class="stock-bill-card" style="margin-top:12px;">
              <h4>Add product</h4>
              <input class="input" placeholder="Search product ID, vendor ID…" value="${ctx.esc(editAddSearch)}" oninput="Stock.onEditAddSearch(this.value)" autofocus />
              <div class="vo-wiz-products" style="max-height:220px;overflow-y:auto;margin-top:10px;">
                ${pickerList.length ? pickerList.map(p => {
                  const img = (p.image_urls && p.image_urls[0]) || "";
                  return `<div class="vo-wiz-product" onclick="Stock.addEditLine(${p.id})">
                    <div class="vo-wiz-product-main">
                      ${thumb(img)}
                      <div class="vo-wiz-product-info">
                        <strong>${ctx.esc(productIdLabel(p))}</strong>
                        <span class="vo-wiz-product-sub">${fmtPrice(p.buying_price)}</span>
                      </div>
                    </div>
                    <button type="button" class="btn btn-secondary btn-sm">+ Add</button>
                  </div>`;
                }).join("") : `<p style="color:var(--muted);font-size:13px;">${wizardProducts.length ? "No matches." : "Loading…"}</p>`}
              </div>
              <button type="button" class="btn btn-secondary btn-sm" style="margin-top:10px;" onclick="Stock.toggleEditAddPicker(false)">Close</button>
            </div>
          ` : `<button type="button" class="btn btn-secondary" style="margin-top:12px;" onclick="Stock.toggleEditAddPicker(true)">+ Add product</button>`}
          <div class="stock-bill-card" style="margin-top:16px;">
            <h4>Order receipt</h4>
            <div class="stock-bill-grid">
              <div><label class="label">Order receipt number *</label>
                <input class="input" id="stock-order-receipt-number" value="${ctx.esc(receiptMeta.orderReceiptNumber || "")}" required /></div>
              <div><label class="label">Replace file</label>
                <input type="file" class="input" accept=".pdf,image/*" onchange="Stock.setBillFile(this.files[0])" />
                ${billFile ? `<span class="stock-file-name">${ctx.esc(billFile.name)}</span>` : (billFileKey ? `<span class="stock-file-name">Current file kept</span>` : "")}
              </div>
              <div style="grid-column:1/-1;"><label class="label">Note</label>
                <input class="input" id="stock-receive-notes" value="${ctx.esc(receiptMeta.notes || "")}" /></div>
            </div>
          </div>`;
        footerEl.innerHTML = `
          <button class="btn btn-danger" onclick="Stock.voidReceipt(${editReceiptId}, ${wizardVendorId || 0})">Void receipt</button>
          <button class="btn btn-secondary" onclick="Stock.closeWizard()">Cancel</button>
          <button class="btn btn-primary btn-lg" onclick="Stock.submitReceipt()">Save changes</button>`;
        return;
      }
      bodyEl.innerHTML = `
        <div class="vo-wiz-step-head">
          <h4>Edit ${isBillEdit ? "billed qty & bill" : "quantities & bill"}</h4>
          <p>${isBillEdit ? "AP, debit notes and unbilled received update on save." : "Stock, AP and debit notes update when you save."} Old PDF removed; history kept.</p>
        </div>
        <div class="stock-receive-table-wrap">
          <table class="data stock-receive-table"><thead><tr>
            <th>Product</th>${isBillEdit ? "" : "<th>Received</th>"}<th>Billed</th>${isBillEdit ? "<th>Rate billed</th><th>Amount billed</th>" : ""}
          </tr></thead><tbody>
            ${wizardLines.map((l, i) => `<tr>
              <td><strong>${ctx.esc(productIdLabel(l))}</strong></td>
              ${isBillEdit ? "" : `<td><input type="number" min="0" class="input stock-qty-input" value="${l.quantity_received || ""}" onchange="Stock.setLine(${i},'quantity_received',this.value)" /></td>`}
              <td><input type="number" min="0" class="input stock-qty-input stock-billed-input" value="${l.quantity_billed || ""}" onchange="Stock.setLine(${i},'quantity_billed',this.value)" /></td>
              ${isBillEdit ? `<td><input type="number" min="0" step="0.01" class="input stock-qty-input stock-rate-input" value="${billedRateInputValue(l)}" placeholder="${l._priceHidden ? "Enter rate" : ""}" onchange="Stock.setLineRate(${i},this.value)" title="${l._priceHidden ? "Cost hidden — type the vendor's paper rate" : "Defaults to our catalog rate — edit if the vendor's paper bill states a different rate"}" /></td>` : ""}
              ${isBillEdit ? `<td><input type="number" min="0" step="0.01" class="input stock-qty-input stock-amount-input" value="${billedAmountInputValue(l)}" placeholder="${l._priceHidden ? "Enter amount" : ""}" onchange="Stock.setLineAmount(${i},this.value)" title="${l._priceHidden ? "Cost hidden — type the vendor's paper amount" : "Defaults to qty x our rate — edit if the vendor's paper bill states a different rate/amount"}" /></td>` : ""}
            </tr>`).join("")}
          </tbody>
          ${isBillEdit ? `<tfoot><tr class="stock-qty-tfoot">
            <td>Total</td>
            <td style="text-align:right;" id="stock-tfoot-billed">${wizardQtySum("quantity_billed")}</td>
            <td></td>
            <td style="text-align:right;" id="stock-tfoot-amount">${fmtPrice(wizardQtySum("billed_amount"))}</td>
          </tr></tfoot>` : ""}
          </table>
        </div>
        ${isBillEdit ? renderVendorBillingTermsCard() : ""}
        <div class="stock-bill-card" style="margin-top:16px;">
          <h4>Vendor bill</h4>
          <div class="stock-bill-grid">
            <div><label class="label">Bill number</label><input class="input" id="stock-bill-number" value="${ctx.esc(receiptMeta.billNumber)}" /></div>
            <div class="stock-bill-total"><label class="label">Total bill amount *</label>
              <input type="number" min="0" step="0.01" class="input" id="stock-total-billed" value="${ctx.esc(receiptMeta.totalBilledAmount)}" required /></div>
            ${isBillEdit ? `<div><label class="label">Billing % (this bill only)</label>
              <input type="number" min="0.01" max="100" step="0.01" class="input" id="stock-billing-pct" value="${ctx.esc(receiptMeta.billingPct)}" title="Override the vendor's usual billing % for this bill only — vendor profile stays unchanged" /></div>` : ""}
            ${isBillEdit && billingTerms?.gst_included ? `<div><label class="label">GST % (this bill only)</label>
              <input type="number" min="0" max="100" step="0.01" class="input" id="stock-gst-pct" value="${ctx.esc(receiptMeta.gstPct)}" title="Override the vendor's usual GST % for this bill only — vendor profile stays unchanged" /></div>` : ""}
            <div><label class="label">Replace bill file</label>
              <input type="file" class="input" accept=".pdf,image/*" onchange="Stock.setBillFile(this.files[0])" />
              ${billFile ? `<span class="stock-file-name">${ctx.esc(billFile.name)}</span>` : (billFileKey ? `<span class="stock-file-name">Current file kept</span>` : "")}
            </div>
          </div>
        </div>
        <div style="margin-top:16px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <strong>Debit notes</strong>
            <button type="button" class="btn btn-secondary btn-sm" onclick="Stock.openDebitNote()">+ Add / replace set</button>
          </div>
          ${pendingDebitNotes.length
            ? `<table class="data" style="font-size:13px;"><thead><tr><th>Note</th><th>Effect</th><th></th></tr></thead><tbody>
                ${pendingDebitNotes.map((dn, i) => `<tr>
                  <td>${ctx.esc(dnDisplayLabel(dn))}${dn.notes ? ` — ${ctx.esc(dn.notes)}` : ""}</td>
                  <td>${fmtPrice(dnPayableEffect(dn))}</td>
                  <td style="white-space:nowrap;">
                    <button type="button" class="btn btn-ghost btn-sm" onclick="Stock.editPendingDebitNote(${i})">Edit</button>
                    <button type="button" class="btn btn-ghost btn-sm" onclick="Stock.removeDebitNote(${i})">Remove</button>
                  </td>
                </tr>`).join("")}
              </tbody></table>`
            : `<p class="vo-muted" style="margin:0;">No debit notes on this bill.</p>`}
          <p class="vo-muted" style="margin:8px 0 0;font-size:12px;">Saving replaces all debit notes with the list above (AP updates automatically).</p>
        </div>
        <div class="review-block" style="margin-top:16px;">
          ${ctx.reviewRow("Bill amount", fmtPrice(totals.billAmount))}
          ${totals.dnAdj ? ctx.reviewRow("Debit note adj.", fmtPrice(totals.dnAdj)) : ""}
          ${ctx.reviewRow("Net payable", fmtPrice(totals.netPayable))}
        </div>`;
      footerEl.innerHTML = `
        <button class="btn btn-secondary" onclick="Stock.closeWizard()">Cancel</button>
        <button class="btn btn-primary btn-lg" onclick="Stock.submitReceipt()">Save changes</button>`;
      return;
    }
    if (wizardStep === 1 && (wizardMode === "receive_goods" || wizardMode === "bill_received")) {
      const isRecv = wizardMode === "receive_goods";
      setStockWizardChrome(isRecv ? "Receive Goods" : "Bill Order", "Step 1 — select vendor");
      if (!offlineVendorsCache.length) {
        try { offlineVendorsCache = (await ctx.api("/catalog/vendors", {}, 0) || []).map(v => ({ ...v, alias: v.alias || "" })); } catch (_) {
          try { offlineVendorsCache = (await ctx.api("/vendors", {}, 0) || []).map(v => ({ ...v, alias: v.alias || "" })); } catch (e2) {
            offlineVendorsCache = [];
            ctx.toast(e2.message, "error");
          }
        }
      }
      const active = offlineVendorsCache.filter(v => v.is_active !== false && !v.deleted_at);
      const q = offlineVendorSearch.trim();
      const filtered = OrdersUI.filterAndRankParties(active, offlineVendorSearch);
      bodyEl.innerHTML = `
        <div class="vo-wiz-step-head">
          <h4>Select vendor</h4>
          <p>${isRecv ? "We’ll load placed lines yet to receive." : "We’ll load received lines yet to bill."}</p>
        </div>
        <div class="vo-wiz-search-wrap">
          <span class="vo-wiz-search-icon" aria-hidden="true">⌕</span>
          <input id="stock-receive-vendor-search" class="input vo-wiz-search" type="search" placeholder="Search vendor name, alias, city, or phone…" value="${ctx.esc(offlineVendorSearch)}" oninput="Stock.onOfflineVendorSearch(this.value)" autocomplete="off" />
        </div>
        <div class="vo-wiz-vendor-list">
          ${filtered.length ? filtered.map(v => {
            const selected = wizardVendorId === v.id;
            const alias = (v.alias || "").trim();
            return `<button type="button" class="vo-wiz-vendor-card${selected ? " selected" : ""}" onclick="Stock.pickVendor(${v.id})">
              <span class="vo-wiz-vendor-letter">${ctx.esc((v.business_name || "?").slice(0, 1).toUpperCase())}</span>
              <span class="vo-wiz-vendor-meta">
                <strong>${v.vendor_number ? `<span style="color:var(--muted);font-weight:600;margin-right:4px;">#${v.vendor_number}</span>` : ""}${ctx.esc(v.business_name || "Vendor")}</strong>
                ${alias ? `<span>${ctx.esc(alias)}</span>` : ""}
                <span>${ctx.esc(v.city_name || "No city")}</span>
              </span>
              <span class="vo-wiz-vendor-check">${selected ? "✓" : ""}</span>
            </button>`;
          }).join("") : HubUI.emptyState({ title: q ? "No matches" : "No vendors found", sub: q ? `No vendors match “${offlineVendorSearch}”.` : "Add vendors under People first." })}
        </div>`;
      footerEl.innerHTML = `
        <button class="btn btn-secondary" onclick="Stock.closeWizard()">Cancel</button>
        <button class="btn btn-primary" ${wizardVendorId ? "" : "disabled"} onclick="Stock.wizardNext()">${isRecv ? "Next: Receive →" : "Next: Bill →"}</button>`;
      setTimeout(() => {
        const inp = document.getElementById("stock-receive-vendor-search");
        if (!inp || document.activeElement === inp) return;
        inp.focus();
        const n = (offlineVendorSearch || "").length;
        try { inp.setSelectionRange(n, n); } catch (_) {}
      }, 30);
      return;
    }
    if (wizardStep === 1) {
      if (wizardMode === "offline_vendor") {
        setStockWizardChrome("Receive without order", "Step 1 — choose the vendor");
        if (!offlineVendorsCache.length) {
          try { offlineVendorsCache = (await ctx.api("/vendors", {}, 0) || []).map(v => ({ ...v, alias: v.alias || "" })); } catch (_) { offlineVendorsCache = []; }
        }
        const q = offlineVendorSearch.trim();
        const active = offlineVendorsCache.filter(v => v.is_active !== false && !v.deleted_at);
        const filtered = OrdersUI.filterAndRankParties(active, offlineVendorSearch);
        bodyEl.innerHTML = `
          <div class="vo-wiz-step-head">
            <h4>Select vendor</h4>
            <p>Goods already in godown — no prior place order. Stock now, bill later from Received.</p>
          </div>
          <div class="vo-wiz-search-wrap">
            <span class="vo-wiz-search-icon" aria-hidden="true">⌕</span>
            <input id="stock-offline-vendor-search" class="input vo-wiz-search" type="search" placeholder="Search vendor name, alias, city, or phone…" value="${ctx.esc(offlineVendorSearch)}" oninput="Stock.onOfflineVendorSearch(this.value)" autocomplete="off" />
          </div>
          <div class="vo-wiz-vendor-list">
            ${filtered.length ? filtered.map(v => {
              const selected = wizardVendorId === v.id;
              const lbl = v.city_name ? `${v.business_name} — ${v.city_name}` : v.business_name;
              const alias = (v.alias || "").trim();
              return `<button type="button" class="vo-wiz-vendor-card${selected ? " selected" : ""}" onclick="Stock.pickVendor(${v.id})">
                <span class="vo-wiz-vendor-letter">${ctx.esc((v.business_name || "?").slice(0, 1).toUpperCase())}</span>
                <span class="vo-wiz-vendor-meta">
                  <strong>${v.vendor_number ? `<span style="color:var(--muted);font-weight:600;margin-right:4px;">#${v.vendor_number}</span>` : ""}${ctx.esc(v.business_name || "Vendor")}</strong>
                  ${alias ? `<span>${ctx.esc(alias)}</span>` : ""}
                  <span>${ctx.esc(v.city_name || "No city")}</span>
                </span>
                <span class="vo-wiz-vendor-check">${selected ? "✓" : ""}</span>
              </button>`;
            }).join("") : HubUI.emptyState({ title: q ? "No matches" : "No vendors found", sub: q ? `No vendors match “${offlineVendorSearch}”.` : "Add vendors under People first." })}
          </div>`;
        footerEl.innerHTML = `
          <button class="btn btn-secondary" onclick="Stock.closeWizard()">Cancel</button>
          <button class="btn btn-primary" ${wizardVendorId ? "" : "disabled"} onclick="Stock.wizardNext()">Next: Products →</button>`;
        setTimeout(() => {
          const inp = document.getElementById("stock-offline-vendor-search");
          if (!inp || document.activeElement === inp) return;
          inp.focus();
          const n = (offlineVendorSearch || "").length;
          try { inp.setSelectionRange(n, n); } catch (_) {}
        }, 30);
        return;
      }
      setStockWizardChrome("Add Stock", "How did these goods arrive?");
      bodyEl.innerHTML = `
        <div class="vo-wiz-step-head">
          <h4>Choose source</h4>
          <p>Pick the path that matches how you got the stock.</p>
        </div>
        <div class="stock-source-grid">
          <button type="button" class="create-order-card" onclick="Stock.pickMode('vendor_order')">
            <span class="create-order-letter">P</span>
            <span class="create-order-card-body">
              <strong>Against placed order</strong>
              <span>Receive goods for an order you already placed with a vendor</span>
            </span>
            <span class="create-order-arrow">→</span>
          </button>
          <button type="button" class="create-order-card create-order-card-alt" onclick="Stock.pickMode('manual')">
            <span class="create-order-letter alt">R</span>
            <span class="create-order-card-body">
              <strong>Receive without order</strong>
              <span>Ad-hoc goods in godown — stock now, bill later from Received</span>
            </span>
            <span class="create-order-arrow">→</span>
          </button>
        </div>`;
      footerEl.innerHTML = `<button class="btn btn-secondary" onclick="Stock.closeWizard()">Cancel</button>`;
      return;
    }
    if (wizardStep === 2 && wizardMode === "offline_vendor") {
      if (!wizardProducts.length) {
        ctx.showLoading?.();
        try { wizardProducts = await ctx.api(`/vendor-orders/vendor/${wizardVendorId}/products`, {}, 0); }
        catch (e) { ctx.toast(e.message, "error"); wizardStep = 1; return renderWizard(); }
        finally { ctx.hideLoading?.(); }
      }
      document.querySelector("#stock-wizard .stock-wiz-modal")?.classList.remove("stock-wiz-wide");
      offlineQtyPopupId = null;
      const shown = filterOfflineProducts();
      const list = shown;
      const cartHtml = wizardLines.length ? `
        <div class="vo-wiz-cart">
          <div class="vo-wiz-cart-head">
            <strong>Receiving now</strong>
            <span>${wizardLines.length} product${wizardLines.length === 1 ? "" : "s"} · ${wizardLines.reduce((s, l) => s + (l.quantity_received || 0), 0)} qty</span>
          </div>
          <div class="vo-wiz-cart-chips">
            ${wizardLines.map(l => {
              const p = wizardProducts.find(x => x.id === l.catalog_product_id);
              return `<span class="vo-wiz-cart-chip">
                <span>${ctx.esc(p ? productIdLabel(p) : l.our_product_id)} × ${l.quantity_received || 0}</span>
                <button type="button" title="Remove" onclick="Stock.toggleOfflineProduct(${l.catalog_product_id}, false)">×</button>
              </span>`;
            }).join("")}
          </div>
        </div>` : "";
      setStockWizardChrome("Receive without order", "Step 2 — search, tick products, set qty");
      const emptyCatalog = !wizardProducts.length;
      bodyEl.innerHTML = `
        <div class="vo-wiz-step-head vo-wiz-step-head-row">
          <div>
            <h4>Products from ${ctx.esc(placedOrder?.vendor_label || "vendor")}</h4>
            <p>${emptyCatalog ? "This vendor has no products in catalog." : `${wizardProducts.length} product${wizardProducts.length === 1 ? "" : "s"} available — same picker as place order.`}</p>
          </div>
          <div class="vo-wiz-count-pill">${wizardLines.length} selected</div>
        </div>
        ${cartHtml}
        <div class="vo-wiz-search-wrap">
          <span class="vo-wiz-search-icon" aria-hidden="true">⌕</span>
          <input id="stock-offline-product-search" class="input vo-wiz-search" type="search" placeholder="Search product ID, vendor ID, category…" value="${ctx.esc(offlineProductSearch)}" oninput="Stock.onOfflineProductSearch(this.value)" onkeydown="Stock.onOfflineSearchKey(event)" onfocus="this.select()" autocomplete="off" />
          ${offlineProductSearch ? `<button type="button" class="vo-wiz-search-clear" onclick="Stock.onOfflineProductSearch('')">×</button>` : ""}
        </div>
        <div class="vo-wiz-product-meta">
          <span>Showing ${list.length} of ${wizardProducts.length}${offlineProductSearch ? " (search + selected)" : ""}</span>
        </div>
        <div class="vo-wiz-products">
          ${emptyCatalog ? HubUI.emptyState({ title: "No products yet", sub: "Add catalog products for this vendor first." })
            : list.length ? list.map(p => {
              const line = wizardLines.find(l => l.catalog_product_id === p.id);
              const qty = line ? (line.quantity_received || 1) : 1;
              const checked = !!line;
              const img = (p.image_urls && p.image_urls[0]) || "";
              return `<div class="vo-wiz-product ${checked ? "selected" : ""}" onclick="Stock.pickOfflineProduct(${p.id})">
                <div class="vo-wiz-product-main">
                  <input type="checkbox" ${checked ? "checked" : ""} onclick="event.stopPropagation();Stock.toggleOfflineProduct(${p.id}, this.checked)" />
                  ${thumb(img)}
                  <div class="vo-wiz-product-info">
                    <strong>${ctx.esc(productIdLabel(p))}</strong>
                    <span class="vo-wiz-product-sub">${p.category ? ctx.esc(p.category) : "Product"}</span>
                    <span class="vo-wiz-product-price">${fmtPrice(p.buying_price)}</span>
                  </div>
                </div>
                <div class="vo-wiz-qty" onclick="event.stopPropagation()">
                  <label>Qty</label>
                  <div class="vo-wiz-qty-controls">
                    <button type="button" class="vo-wiz-qty-btn" ${checked ? "" : "disabled"} onclick="Stock.bumpOfflineQty(${p.id}, -1)">−</button>
                    <input type="number" min="1" class="input vo-wiz-qty-input" data-qty-for="${p.id}" value="${qty}" ${checked ? "" : "disabled"} onchange="Stock.setOfflineLine(${p.id},'quantity_received',this.value)" onkeydown="Stock.onOfflineQtyKey(event)" onclick="event.stopPropagation()" />
                    <button type="button" class="vo-wiz-qty-btn" ${checked ? "" : "disabled"} onclick="Stock.bumpOfflineQty(${p.id}, 1)">+</button>
                  </div>
                </div>
              </div>`;
            }).join("") : HubUI.emptyState({
              title: "No matches",
              sub: `No products match “${offlineProductSearch}”.`,
              ctaHtml: `<button type="button" class="btn btn-secondary" onclick="Stock.onOfflineProductSearch('')">Clear search</button>`,
            })}
        </div>`;
      footerEl.innerHTML = `
        <button class="btn btn-secondary" onclick="Stock.wizardBack()">← Back</button>
        <div class="vo-wiz-footer-mid">${wizardLines.length ? `${wizardLines.length} item${wizardLines.length === 1 ? "" : "s"} selected` : "Select at least one product"}</div>
        <button class="btn btn-primary" ${wizardLines.some(l => (l.quantity_received || 0) > 0) ? "" : "disabled"} onclick="Stock.wizardNext()">Next: Receipt →</button>`;
      setTimeout(() => focusPendingQty("stock-offline-product-search"), 30);
      return;
    }
    if (wizardStep === 3 && wizardMode === "offline_vendor") {
      document.querySelector("#stock-wizard .stock-wiz-modal")?.classList.remove("stock-wiz-wide");
      offlineQtyPopupId = null;
      setStockWizardChrome("Receive without order", "Step 3 — order receipt details");
      bodyEl.innerHTML = `
        <div class="vo-wiz-step-head">
          <h4>${ctx.esc(placedOrder?.vendor_label || "Receive without order")}</h4>
          <p>${wizardLines.length} product${wizardLines.length === 1 ? "" : "s"} selected · enter receipt details next.</p>
        </div>
        <div class="table-wrap" style="max-height:28vh;overflow-y:auto;margin-bottom:16px;">
          <table class="data" style="font-size:13px;"><thead><tr><th>Product</th><th>Received</th></tr></thead><tbody>
            ${wizardLines.map(l => {
              const p = wizardProducts.find(x => x.id === l.catalog_product_id);
              return `<tr><td>${ctx.esc(p ? productIdLabel(p) : l.our_product_id)}</td><td>${l.quantity_received || 0}</td></tr>`;
            }).join("")}
          </tbody><tfoot><tr class="stock-qty-tfoot"><td>Total quantity</td><td>${lineQtySum(wizardLines, "quantity_received")}</td></tr></tfoot></table>
        </div>
        <div class="stock-bill-card">
          <h4>Order receipt</h4>
          <div class="stock-bill-grid">
            <div><label class="label">Order receipt number *</label>
              <input class="input" id="stock-order-receipt-number" value="${ctx.esc(receiptMeta.orderReceiptNumber || "")}" placeholder="Challan / delivery note #" required /></div>
            <div><label class="label">Receive date</label>
              <input type="date" class="input" id="stock-event-date" value="${ctx.esc(receiptMeta.eventDate || localToday())}" /></div>
            <div><label class="label">Upload receipt (optional)</label>
              <input type="file" class="input" accept=".pdf,image/*" onchange="Stock.setBillFile(this.files[0])" />
              ${billFile ? `<span class="stock-file-name">${ctx.esc(billFile.name)}</span>` : ""}
            </div>
            <div style="grid-column:1/-1;"><label class="label">Note</label>
              <input class="input" id="stock-receive-notes" value="${ctx.esc(receiptMeta.notes || "")}" placeholder="Optional note" /></div>
          </div>
        </div>`;
      footerEl.innerHTML = `
        <button class="btn btn-secondary" onclick="Stock.wizardBack()">← Back</button>
        <button class="btn btn-primary" onclick="Stock.wizardNext()">Review →</button>`;
      setTimeout(() => document.getElementById("stock-order-receipt-number")?.focus(), 30);
      return;
    }
    if (wizardStep === 2 && wizardMode === "receive_goods") {
      if (!placedOrder) {
        bodyEl.innerHTML = HubUI.emptyState({ title: "Loading…", sub: "Loading placed order…" });
        footerEl.innerHTML = `<button class="btn btn-secondary" onclick="Stock.wizardBack()">← Back</button>`;
        ctx.showLoading?.();
        try {
          placedOrder = await ctx.api(`/stock/vendor-order/${wizardVendorId}/placed`, {}, 0);
          wizardLines = (placedOrder.lines || []).map(l => ({
            catalog_product_id: l.catalog_product_id,
            our_product_id: l.our_product_id,
            vendor_product_id: l.vendor_product_id || "",
            category: l.category || "",
            quantity_ordered: l.quantity_remaining,
            buying_price: l.buying_price != null && l.buying_price !== ""
              ? l.buying_price
              : null,
            unit: l.unit,
            image_urls: l.image_urls,
            quantity_received: 0,
            quantity_billed: 0,
          }));
          if (receivePrefill?.catalog_product_id) {
            const qty = Math.max(1, parseInt(String(receivePrefill.quantity || receivePrefill.pending_qty || 1), 10) || 1);
            const match = wizardLines.find(l => l.catalog_product_id === receivePrefill.catalog_product_id);
            if (match) {
              match.quantity_received = Math.min(qty, match.quantity_ordered || qty);
              wizardLines = [match];
            }
            receivePrefill = null;
          }
        } catch (e) { ctx.toast(e.message, "error"); wizardStep = 1; return renderWizard(); }
        finally { ctx.hideLoading?.(); }
      }
      if (!wizardLines.length) {
        setStockWizardChrome("Receive Goods", "Nothing pending");
        bodyEl.innerHTML = HubUI.emptyState({ title: "Nothing to receive", sub: "No placed lines yet to receive for this vendor." });
        footerEl.innerHTML = `<button class="btn btn-secondary" onclick="Stock.wizardBack()">← Back</button>`;
        return;
      }
      setStockWizardChrome("Receive Goods", "Step 2 — enter received quantities");
      bodyEl.innerHTML = `
        <div class="vo-wiz-step-head">
          <h4>${ctx.esc(placedOrder.vendor_label)}</h4>
          <p>Enter qty received. Order receipt number is required. File/note optional. Bill later from Received.</p>
        </div>
        <div class="stock-receive-table-wrap">
          <table class="data stock-receive-table"><thead><tr>
            <th></th><th>Product</th><th>Category</th><th>Pending</th><th>Price</th><th>Received</th>
          </tr></thead><tbody>
            ${wizardLines.map((l, i) => {
              const img = (l.image_urls && l.image_urls[0]) || "";
              return `<tr>
                <td>${thumb(img)}</td>
                <td><strong>${ctx.esc(productIdLabel(l))}</strong></td>
                <td>${ctx.esc(l.category || "—")}</td>
                <td>${l.quantity_ordered}</td>
                <td>${fmtPrice(l.buying_price)}</td>
                <td><input type="number" min="0" class="input stock-qty-input" value="${l.quantity_received || ""}" onchange="Stock.setLine(${i},'quantity_received',this.value)" /></td>
              </tr>`;
            }).join("")}
          </tbody>
          <tfoot><tr class="stock-qty-tfoot">
            <td colspan="3">Total qty</td>
            <td>${wizardQtySum("quantity_ordered")}</td>
            <td></td>
            <td id="stock-tfoot-received">${wizardQtySum("quantity_received")}</td>
          </tr></tfoot></table>
        </div>
        <div class="stock-bill-card" style="margin-top:16px;">
          <h4>Order receipt</h4>
          <div class="stock-bill-grid">
            <div><label class="label">Order receipt number *</label>
              <input class="input" id="stock-order-receipt-number" value="${ctx.esc(receiptMeta.orderReceiptNumber || "")}" placeholder="Challan / delivery note #" required /></div>
            <div><label class="label">Receive date</label>
              <input type="date" class="input" id="stock-event-date" value="${ctx.esc(receiptMeta.eventDate || localToday())}" /></div>
            <div><label class="label">Upload receipt (optional)</label>
              <input type="file" class="input" accept=".pdf,image/*" onchange="Stock.setBillFile(this.files[0])" />
              ${billFile ? `<span class="stock-file-name">${ctx.esc(billFile.name)}</span>` : ""}
            </div>
            <div style="grid-column:1/-1;"><label class="label">Note</label>
              <input class="input" id="stock-receive-notes" value="${ctx.esc(receiptMeta.notes || "")}" placeholder="Optional note" /></div>
          </div>
        </div>`;
      footerEl.innerHTML = `
        <button class="btn btn-secondary" onclick="Stock.wizardBack()">← Back</button>
        <button class="btn btn-primary" onclick="Stock.wizardNext()">Review →</button>`;
      return;
    }
    if (wizardStep === 2 && wizardMode === "bill_received" && !wizardReceiptId) {
      if (!wizardPendingBillList) {
        bodyEl.innerHTML = HubUI.emptyState({ title: "Loading…", sub: "Loading pending receipts…" });
        footerEl.innerHTML = `<button class="btn btn-secondary" onclick="Stock.wizardBack()">← Back</button>`;
        ctx.showLoading?.();
        try { wizardPendingBillList = await ctx.api(`/stock/vendor-order/${wizardVendorId}/received`, {}, 0); }
        catch (e) { ctx.toast(e.message, "error"); wizardStep = 1; return renderWizard(); }
        finally { ctx.hideLoading?.(); }
      }
      const receipts = wizardPendingBillList.receipts || [];
      setStockWizardChrome("Bill Order", "Step 2 — pick a receipt to bill");
      if (!receipts.length) {
        bodyEl.innerHTML = HubUI.emptyState({ title: "Nothing to bill", sub: "No pending receipts for this vendor." });
        footerEl.innerHTML = `<button class="btn btn-secondary" onclick="Stock.wizardBack()">← Back</button>`;
        return;
      }
      bodyEl.innerHTML = `
        <div class="vo-wiz-step-head">
          <h4>${ctx.esc(wizardPendingBillList.vendor_label)}${wizardPendingBillList.vendor_alias ? ` <span style="color:var(--muted);font-weight:500;">(${ctx.esc(wizardPendingBillList.vendor_alias)})</span>` : ""}</h4>
          <p>${receipts.length} receipt${receipts.length === 1 ? "" : "s"} pending bill. One bill per receipt.</p>
        </div>
        <div class="vo-wiz-vendor-list">
          ${receipts.map(r => `
            <button type="button" class="vo-wiz-vendor-card" onclick="Stock.selectPendingReceipt(${r.receipt_id})">
              <span class="vo-wiz-vendor-letter">#${r.receipt_id}</span>
              <span class="vo-wiz-vendor-meta">
                <strong>${ctx.esc(r.display_name || r.order_receipt_number || `Receipt #${r.receipt_id}`)}</strong>
                <span>${ctx.fmtDate?.(r.display_date || r.value_date || r.created_at) || "—"} · ${r.line_count} line${r.line_count === 1 ? "" : "s"} · ${r.total_quantity} qty</span>
              </span>
              <span class="vo-wiz-vendor-meta" style="text-align:right;">
                <strong>${r.expected_bill_amount != null ? fmtPrice(r.expected_bill_amount) : "—"}</strong>
                ${r.expected_extra_cash ? `<span>+ ${fmtPrice(r.expected_extra_cash)} extra cash</span>` : ""}
              </span>
            </button>`).join("")}
        </div>`;
      footerEl.innerHTML = `<button class="btn btn-secondary" onclick="Stock.wizardBack()">← Back</button>`;
      return;
    }
    if (wizardStep === 2 && wizardMode === "bill_received" && wizardReceiptId) {
      if (!wizardLines.length) {
        setStockWizardChrome("Bill Order", "Nothing to bill");
        bodyEl.innerHTML = HubUI.emptyState({ title: "Nothing to bill", sub: "This receipt has no lines." });
        footerEl.innerHTML = `<button class="btn btn-secondary" onclick="Stock.changePendingReceipt()">← Choose different receipt</button>`;
        return;
      }
      setStockWizardChrome("Bill Order", "Step 2 — enter billed quantities & bill total");
      bodyEl.innerHTML = `
        <div class="vo-wiz-step-head">
          <h4>${ctx.esc(placedOrder.vendor_label)}${placedOrder.vendor_alias ? ` <span style="color:var(--muted);font-weight:500;">(${ctx.esc(placedOrder.vendor_alias)})</span>` : ""} — receipt #${placedOrder.receipt_id}${placedOrder.order_receipt_number ? ` (${ctx.esc(placedOrder.order_receipt_number)})` : ""}</h4>
          <p>Billed qty defaults to received — edit if the vendor's bill differs. Total bill amount defaults to the calculated expectation — edit to match the paper invoice.</p>
        </div>
        <div class="stock-receive-table-wrap">
          <table class="data stock-receive-table"><thead><tr>
            <th></th><th>Product</th><th style="text-align:right;">Received</th><th style="text-align:right;">Price</th><th style="text-align:right;">Billed qty</th><th style="text-align:right;">Rate billed</th><th style="text-align:right;">Amount billed</th>
          </tr></thead><tbody>
            ${wizardLines.map((l, i) => {
              const img = (l.image_urls && l.image_urls[0]) || "";
              const diff = (l.quantity_billed || 0) - (l.quantity_received || 0);
              const diffBadge = diff !== 0
                ? `<span class="badge ${diff > 0 ? "badge-amber" : "badge-blue"}" style="font-size:10px;margin-left:4px;">${diff > 0 ? "+" : ""}${diff}</span>`
                : "";
              return `<tr>
                <td>${thumb(img)}</td>
                <td><strong>${ctx.esc(productIdLabel(l))}</strong>${diffBadge}</td>
                <td style="text-align:right;color:var(--muted);">${l.quantity_received || 0}</td>
                <td style="text-align:right;white-space:nowrap;">${fmtPrice(l.buying_price)}${l._priceHidden ? "" : ` <button type="button" class="btn btn-ghost btn-sm" onclick="Stock.openRateEdit(${i})">Edit</button>`}</td>
                <td style="text-align:right;"><input type="number" min="0" class="input stock-qty-input stock-billed-input" value="${l.quantity_billed ?? ""}" onchange="Stock.setLine(${i},'quantity_billed',this.value)" /></td>
                <td style="text-align:right;"><input type="number" min="0" step="0.01" class="input stock-qty-input stock-rate-input" value="${billedRateInputValue(l)}" placeholder="${l._priceHidden ? "Enter rate" : ""}" onchange="Stock.setLineRate(${i},this.value)" title="${l._priceHidden ? "Cost hidden — type the vendor's paper rate" : "Defaults to our catalog rate — edit if the vendor's paper bill states a different rate"}" /></td>
                <td style="text-align:right;"><input type="number" min="0" step="0.01" class="input stock-qty-input stock-amount-input" value="${billedAmountInputValue(l)}" placeholder="${l._priceHidden ? "Enter amount" : ""}" onchange="Stock.setLineAmount(${i},this.value)" title="${l._priceHidden ? "Cost hidden — type the vendor's paper amount" : "Defaults to qty x our rate — edit if the vendor's paper bill states a different rate/amount for this line"}" /></td>
              </tr>`;
            }).join("")}
          </tbody>
          <tfoot><tr class="stock-qty-tfoot">
            <td></td>
            <td>Total qty / amount</td>
            <td style="text-align:right;" id="stock-tfoot-received">${wizardQtySum("quantity_received")}</td>
            <td></td>
            <td style="text-align:right;" id="stock-tfoot-billed">${wizardQtySum("quantity_billed")}</td>
            <td></td>
            <td style="text-align:right;" id="stock-tfoot-amount">${fmtPrice(wizardQtySum("billed_amount"))}</td>
          </tr></tfoot></table>
        </div>
        ${renderOverallUpliftCard()}
        ${renderVendorBillingTermsCard()}
        <div class="stock-bill-card">
          <h4>Vendor bill</h4>
          <div class="stock-bill-grid">
            <div><label class="label">Bill number</label><input class="input" id="stock-bill-number" value="${ctx.esc(receiptMeta.billNumber)}" placeholder="Vendor bill #" /></div>
            <div><label class="label">Bill date</label>
              <input type="date" class="input" id="stock-event-date" value="${ctx.esc(receiptMeta.eventDate || localToday())}" /></div>
            <div class="stock-bill-total"><label class="label">Total bill amount *</label>
              <input type="number" min="0" step="0.01" class="input" id="stock-total-billed" value="${ctx.esc(receiptMeta.totalBilledAmount)}" placeholder="₹ total on vendor bill" required /></div>
            <div><label class="label">Billing % (this bill only)</label>
              <input type="number" min="0.01" max="100" step="0.01" class="input" id="stock-billing-pct" value="${ctx.esc(receiptMeta.billingPct)}" title="Override the vendor's usual billing % for this bill only — vendor profile stays unchanged" /></div>
            ${billingTerms?.gst_included ? `<div><label class="label">GST % (this bill only)</label>
              <input type="number" min="0" max="100" step="0.01" class="input" id="stock-gst-pct" value="${ctx.esc(receiptMeta.gstPct)}" title="Override the vendor's usual GST % for this bill only — vendor profile stays unchanged" /></div>` : ""}
            <div><label class="label">Upload bill</label>
              <input type="file" class="input" accept=".pdf,image/*" onchange="Stock.setBillFile(this.files[0])" />
              ${billFile ? `<span class="stock-file-name">${ctx.esc(billFile.name)}</span>` : ""}
            </div>
            <div style="grid-column:1/-1;"><label class="label">Note</label>
              <input class="input" id="stock-receive-notes" value="${ctx.esc(receiptMeta.notes || "")}" placeholder="Optional note" /></div>
          </div>
        </div>`;
      footerEl.innerHTML = `
        <button class="btn btn-secondary" onclick="Stock.changePendingReceipt()">← Choose different receipt</button>
        <button class="btn btn-primary" onclick="Stock.wizardNext()">Debit Notes →</button>`;
      return;
    }
    if ((wizardStep === 3 && wizardMode === "receive_goods")
      || (wizardStep === 4 && wizardMode === "offline_vendor")) {
      document.querySelector("#stock-wizard .stock-wiz-modal")?.classList.remove("stock-wiz-wide");
      saveReceiptMeta();
      const active = receivedLines();
      const vendorLabel = placedOrder?.vendor_label
        || (wizardMode === "offline_vendor" ? "Receive without order" : "");
      setStockWizardChrome("Review & Submit", wizardMode === "offline_vendor"
        ? "Confirm receive — stock now, bill later"
        : "Confirm goods received");
      bodyEl.innerHTML = `
        <div class="vo-wiz-step-head">
          <h4>${ctx.esc(vendorLabel)}</h4>
          <p>Stock will increase. No AP yet — bill from Received when ready.</p>
        </div>
        <div class="review-block" style="margin-bottom:12px;">
          ${ctx.reviewRow("Order receipt #", receiptMeta.orderReceiptNumber || "—")}
          ${ctx.reviewRow("Receive date", receiptMeta.eventDate || localToday())}
          ${receiptMeta.notes ? ctx.reviewRow("Note", receiptMeta.notes) : ""}
        </div>
        <table class="data" style="font-size:13px;"><thead><tr><th>Product</th><th>Received</th></tr></thead><tbody>
          ${active.map(l => {
            const p = wizardProducts.find(x => x.id === l.catalog_product_id);
            const id = p ? productIdLabel(p) : (l.our_product_id || l.catalog_product_id);
            return `<tr><td>${ctx.esc(id)}</td><td>${l.quantity_received || 0}</td></tr>`;
          }).join("")}
        </tbody><tfoot><tr class="stock-qty-tfoot"><td>Total quantity</td><td>${lineQtySum(active, "quantity_received")}</td></tr></tfoot></table>
        ${billFile ? `<p class="vo-muted">Receipt file: ${ctx.esc(billFile.name)}</p>` : ""}`;
      footerEl.innerHTML = `
        <button class="btn btn-secondary" onclick="Stock.wizardBack()">← Back</button>
        <button class="btn btn-primary btn-lg" onclick="Stock.submitReceipt()">Confirm receive</button>`;
      return;
    }
    if (wizardStep === 3 && wizardMode === "bill_received") {
      setStockWizardChrome("Debit Notes", "Auto-suggested based on billed vs received");
      if (!billPreview) await refreshBillPreview();
      renderDebitNoteStep(bodyEl, footerEl);
      return;
    }
    if (wizardStep === 4 && wizardMode === "bill_received") {
      setStockWizardChrome("Review & Submit", "Confirm bill");
      renderReviewStep(bodyEl, footerEl);
      return;
    }
  }
// @slice 03-saveReceiptMeta
  function saveReceiptMeta() {
    // Only overwrite fields when their inputs exist — review step has none,
    // so a blanket read was wiping total bill amount before submit.
    const billEl = document.getElementById("stock-bill-number");
    if (billEl) receiptMeta.billNumber = (billEl.value || "").trim();
    const totalEl = document.getElementById("stock-total-billed");
    if (totalEl && totalEl.tagName === "INPUT") receiptMeta.totalBilledAmount = totalEl.value || "";
    const pctEl = document.getElementById("stock-billing-pct");
    if (pctEl) receiptMeta.billingPct = pctEl.value || "";
    const gstPctEl = document.getElementById("stock-gst-pct");
    if (gstPctEl) receiptMeta.gstPct = gstPctEl.value || "";
    const upliftEl = document.getElementById("stock-overall-uplift");
    if (upliftEl) receiptMeta.overallUpliftPct = upliftEl.value || "";
    const ornEl = document.getElementById("stock-order-receipt-number");
    if (ornEl) receiptMeta.orderReceiptNumber = (ornEl.value || "").trim();
    const notesEl = document.getElementById("stock-receive-notes");
    if (notesEl) receiptMeta.notes = (notesEl.value || "").trim();
    const dateEl = document.getElementById("stock-event-date");
    if (dateEl) receiptMeta.eventDate = (dateEl.value || "").trim() || localToday();
  }
  function calcReviewTotals(active) {
    const billAmount = parseFloat(receiptMeta.totalBilledAmount) || 0;
    const dnAdj = pendingDebitNotes.reduce((s, dn) => s + dnPayableEffect(dn), 0);
    const netPayable = billAmount + dnAdj;
    return { billAmount, charges: 0, dnAdj, netPayable };
  }
  function renderDebitNoteStep(bodyEl, footerEl) {
    const billable = billableLines();
    const dnRows = pendingDebitNotes.map((dn, i) => {
      const amt = dnPayableEffect(dn);
      const payLess = amt < 0;
      const comment = dn.notes ? `<div class="dn-row-note">${ctx.esc(dn.notes)}</div>` : "";
      const autoTag = dn._auto_suggested
        ? `<span class="badge badge-blue" style="font-size:10px;margin-left:6px;">auto</span>`
        : "";
      return `<tr>
        <td>
          <strong>${ctx.esc(dnDisplayLabel(dn))}</strong>${autoTag}
          ${comment}
        </td>
        <td><span class="dn-effect-pill ${payLess ? "is-less" : "is-more"}">${payLess ? "Pay less" : "Pay more"} ${fmtPrice(Math.abs(amt))}</span></td>
        <td style="white-space:nowrap;">
          <button class="btn btn-ghost btn-sm" onclick="Stock.editPendingDebitNote(${i})">Edit</button>
          <button class="btn btn-ghost btn-sm" onclick="Stock.removeDebitNote(${i})">✕</button>
        </td>
      </tr>`;
    }).join("");
    const billDisplayAmt = parseFloat(receiptMeta.totalBilledAmount) || 0;
    bodyEl.innerHTML = `
      <div class="vo-wiz-step-head vo-wiz-step-head-row">
        <div>
          <h4>Debit notes</h4>
          <p>Auto-suggested when billed qty ≠ received qty. Edit or remove, or add more.</p>
        </div>
        <button class="btn btn-primary btn-sm" onclick="Stock.openDebitNote()" ${billable.length ? "" : "disabled"}>+ Add</button>
      </div>
      ${!billable.length ? HubUI.emptyState({ title: "No lines yet", sub: "Go back and enter quantities first." }) : ""}
      ${pendingDebitNotes.length
        ? `<div class="stock-dn-table-wrap"><table class="data"><thead><tr><th>Note</th><th>Payable effect</th><th></th></tr></thead><tbody>${dnRows}</tbody></table></div>`
        : HubUI.emptyState({ title: "No debit notes", sub: "All billed quantities match received." })}
      <div class="stock-dn-summary">
        ${ctx.reviewRow("Lines on bill", String(billable.length))}
        ${ctx.reviewRow("Bill document total", fmtPrice(billDisplayAmt))}
      </div>`;
    footerEl.innerHTML = `
      <button class="btn btn-secondary" onclick="Stock.wizardBack()">← Back</button>
      <button class="btn btn-primary" onclick="Stock.wizardNext()">Review →</button>`;
  }
  function renderReviewStep(bodyEl, footerEl) {
    const active = billableLines();
    const dnAdj = pendingDebitNotes.reduce((s, dn) => s + dnPayableEffect(dn), 0);
    const dnRows = pendingDebitNotes.map((dn) => {
      const amt = dnPayableEffect(dn);
      const payLess = amt < 0;
      const comment = dn.notes ? ` — ${ctx.esc(dn.notes)}` : "";
      const autoTag = dn._auto_suggested ? ` <span class="badge badge-blue" style="font-size:10px;">auto</span>` : "";
      return `<tr>
        <td>${ctx.esc(dnDisplayLabel(dn))}${autoTag}${comment}</td>
        <td><span class="dn-effect-pill ${payLess ? "is-less" : "is-more"}">${payLess ? "Pay less" : "Pay more"} ${fmtPrice(Math.abs(amt))}</span></td>
      </tr>`;
    }).join("");
    const billAmt = parseFloat(receiptMeta.totalBilledAmount) || 0;
    const extraCash = billPreview?.expected_extra_cash ? Number(billPreview.expected_extra_cash) : 0;
    const billNum = receiptMeta.billNumber || "—";
    const apSection = `
      <h4 style="margin:0 0 8px;font-size:15px;">AP entries (accounts payable)</h4>
      <div class="stock-dn-table-wrap" style="margin-bottom:16px;">
        <table class="data" style="font-size:13px;"><thead><tr><th>Entry</th><th>Amount</th></tr></thead><tbody>
          <tr>
            <td>Entry 1 — bill ${ctx.esc(billNum)} document total</td>
            <td style="font-weight:600;">${fmtPrice(billAmt)}</td>
          </tr>
          ${extraCash > 0 ? `<tr>
            <td>Entry 2 — extra cash (half-price balance, no GST${billingTerms?.cash_discount_equals_gst ? " — less GST discount" : ""})</td>
            <td style="font-weight:600;">${fmtPrice(extraCash)}</td>
          </tr>
          <tr style="border-top:2px solid var(--border);">
            <td style="font-weight:700;color:var(--primary);">Total AP (before debit notes)</td>
            <td style="font-weight:700;color:var(--primary);">${fmtPrice(billAmt + extraCash)}</td>
          </tr>` : ""}
          ${dnAdj ? `<tr>
            <td>Debit note adjustment</td>
            <td style="font-weight:600;">${fmtPrice(dnAdj)}</td>
          </tr>
          <tr style="border-top:2px solid var(--border);">
            <td style="font-weight:700;color:var(--primary);">Net payable</td>
            <td style="font-weight:700;color:var(--primary);">${fmtPrice(billAmt + extraCash + dnAdj)}</td>
          </tr>` : ""}
        </tbody></table>
      </div>`;
    bodyEl.innerHTML = `
      <div class="vo-wiz-review-hero">
        <span class="vo-wiz-review-label">Billing from</span>
        <strong>${ctx.esc(placedOrder?.vendor_label || "—")}</strong>
        <span class="vo-wiz-review-stats">${active.length} line${active.length === 1 ? "" : "s"}</span>
      </div>
      <div class="review-block" style="margin-bottom:16px;">
        ${ctx.reviewRow("Bill number", receiptMeta.billNumber || "—")}
        ${ctx.reviewRow("Bill date", receiptMeta.eventDate || localToday())}
      </div>
      <div class="stock-dn-table-wrap" style="margin-bottom:16px;">
        <table class="data"><thead><tr>
          <th>Product</th><th style="text-align:right;">Received</th><th style="text-align:right;">Billed</th><th style="text-align:right;">Diff</th>
        </tr></thead><tbody>
          ${active.map(l => {
            const diff = (l.quantity_billed || 0) - (l.quantity_received || 0);
            const diffCell = diff !== 0
              ? `<span class="badge ${diff > 0 ? "badge-amber" : "badge-blue"}" style="font-size:10px;">${diff > 0 ? "+" : ""}${diff}</span>`
              : `<span style="color:var(--muted);">—</span>`;
            return `<tr>
              <td><strong>${ctx.esc(productIdLabel(l))}</strong>${!(l.quantity_received || 0) && (l.quantity_billed || 0) ? ` <span class="badge badge-amber" style="font-size:10px;">Billed only</span>` : ""}</td>
              <td style="text-align:right;">${l.quantity_received || 0}</td>
              <td style="text-align:right;">${l.quantity_billed || 0}</td>
              <td style="text-align:right;">${diffCell}</td>
            </tr>`;
          }).join("")}
        </tbody><tfoot><tr class="stock-qty-tfoot">
          <td>Total quantity</td>
          <td style="text-align:right;">${lineQtySum(active, "quantity_received")}</td>
          <td style="text-align:right;">${lineQtySum(active, "quantity_billed")}</td>
          <td></td>
        </tr></tfoot></table>
      </div>
      ${apSection}
      ${pendingDebitNotes.length
        ? `<h4 style="margin:0 0 8px;font-size:15px;">Debit notes</h4>
           <div class="stock-dn-table-wrap"><table class="data"><thead><tr><th>Note</th><th>Effect</th></tr></thead><tbody>${dnRows}</tbody></table></div>`
        : ""}`;
    footerEl.innerHTML = `
      <button class="btn btn-secondary" onclick="Stock.wizardBack()">← Back</button>
      <button class="btn btn-primary btn-lg" onclick="Stock.submitReceipt()">Submit Bill</button>`;
  }
  function openDebitNote() {
    const active = billableLines();
    if (!active.length) return ctx.toast("Enter received or billed quantities first", "error");
    DebitNotes.openCreate({
      vendorId: wizardVendorId,
      receiptId: null,
      receivingLines: active.map(l => ({
        catalog_product_id: l.catalog_product_id,
        our_product_id: l.our_product_id,
        vendor_product_id: l.vendor_product_id,
        buying_price: l.buying_price || placedOrder?.lines?.find(x => x.catalog_product_id === l.catalog_product_id)?.buying_price,
        quantity_received: l.quantity_received || 0,
        quantity_billed: l.quantity_billed || 0,
      })),
      onDone: (payload) => {
        if (!payload) return;
        const line = active.find(l => l.catalog_product_id === payload.catalog_product_id);
        const price = Number(line?.buying_price || 0);
        const amt = payload.note_type === "item" ? price * payload.quantity : Number(payload.amount) || 0;
        pendingDebitNotes.push({
          ...payload,
          direction: payload.direction,
          _direction: payload.direction,
          _direction_label: payload._direction_label,
          _label: productIdLabel(line),
          _amount: Math.abs(amt),
          _payable_effect: payload.note_type === "item" ? -amt : amt,
        });
        renderWizard();
      },
    });
  }
  function removeDebitNote(idx) {
    pendingDebitNotes.splice(idx, 1);
    renderWizard();
  }
  function editPendingDebitNote(idx) {
    const active = billableLines();
    const existing = pendingDebitNotes[idx];
    if (!existing) return;
    DebitNotes.openCreate({
      vendorId: wizardVendorId,
      receiptId: null,
      receivingLines: active.map(l => ({
        catalog_product_id: l.catalog_product_id,
        our_product_id: l.our_product_id,
        vendor_product_id: l.vendor_product_id,
        buying_price: l.buying_price || placedOrder?.lines?.find(x => x.catalog_product_id === l.catalog_product_id)?.buying_price,
        quantity_received: l.quantity_received || 0,
        quantity_billed: l.quantity_billed || 0,
      })),
      prefill: existing,
      editIndex: idx,
      onDone: (payload, i) => {
        if (!payload) return;
        const line = active.find(l => l.catalog_product_id === payload.catalog_product_id);
        const price = Number(line?.buying_price || 0);
        const amt = payload.note_type === "item" ? price * payload.quantity : Number(payload.amount) || 0;
        // Full replace (not merge) — drops _auto_suggested/source:"auto" so a hand-edited
        // suggestion survives the next bill-preview refresh instead of being wiped and re-added.
        pendingDebitNotes[i] = {
          ...payload,
          direction: payload.direction,
          _direction: payload.direction,
          _direction_label: payload._direction_label,
          _label: (line ? productIdLabel(line) : null) || existing._label,
          _amount: Math.abs(amt),
          _payable_effect: payload.note_type === "item" ? -amt : amt,
        };
        renderWizard();
      },
    });
  }
  function openOfflineQtyPopup(productId) {
    offlineQtyPopupId = productId;
    renderWizard();
  }
  function closeOfflineQtyPopup() {
    offlineQtyPopupId = null;
    renderWizard();
  }
  function confirmOfflineQty() {
    const productId = offlineQtyPopupId;
    if (productId == null) return;
    const raw = document.getElementById("stock-offline-qty-input")?.value;
    const qty = Math.max(1, parseInt(String(raw || "1"), 10) || 1);
    const prod = wizardProducts.find(p => p.id === productId);
    let line = wizardLines.find(l => l.catalog_product_id === productId);
    if (!line) {
      line = {
        catalog_product_id: productId,
        our_product_id: prod?.our_product_id || "",
        vendor_product_id: prod?.vendor_product_id || "",
        buying_price: prod?.buying_price,
        image_urls: prod?.image_urls,
        quantity_received: qty,
        quantity_billed: 0,
      };
      wizardLines.push(line);
    } else {
      line.quantity_received = qty;
    }
    offlineQtyPopupId = null;
    renderWizard();
  }
  function removeOfflineLine(productId) {
    wizardLines = wizardLines.filter(l => l.catalog_product_id !== productId);
    if (offlineQtyPopupId === productId) offlineQtyPopupId = null;
    renderWizard();
  }
  function bumpOfflineQty(productId, delta) {
    const line = wizardLines.find(l => l.catalog_product_id === productId);
    if (!line) return;
    line.quantity_received = Math.max(1, (parseInt(String(line.quantity_received || 1), 10) || 1) + delta);
    renderWizard();
  }
  function toggleOfflineProduct(productId, checked) {
    if (!checked) {
      removeOfflineLine(productId);
      return;
    }
    const prod = wizardProducts.find(p => p.id === productId);
    if (!prod) return;
    let line = wizardLines.find(l => l.catalog_product_id === productId);
    if (!line) {
      wizardLines.push({
        catalog_product_id: productId,
        our_product_id: prod.our_product_id || "",
        vendor_product_id: prod.vendor_product_id || "",
        buying_price: prod.buying_price,
        image_urls: prod.image_urls,
        quantity_received: 1,
        quantity_billed: 0,
      });
    }
    focusQtyProductId = productId;
    renderWizard();
  }
  function pickOfflineProduct(productId) {
    if (wizardLines.some(l => l.catalog_product_id === productId)) {
      const el = document.querySelector(`#stock-wizard [data-qty-for="${productId}"]`);
      if (el) { el.disabled = false; el.focus(); el.select(); }
      return;
    }
    toggleOfflineProduct(productId, true);
  }
  function onOfflineSearchKey(e) {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const list = filterOfflineProducts();
    if (!list.length) return;
    pickOfflineProduct(list[0].id);
  }
  function onOfflineQtyKey(e) {
    if (e.key !== "Enter") return;
    e.preventDefault();
    offlineProductSearch = "";
    focusQtyProductId = null;
    renderWizard();
  }
  function focusPendingQty(searchId) {
    if (focusQtyProductId != null) {
      const id = focusQtyProductId;
      focusQtyProductId = null;
      const el = document.querySelector(`[data-qty-for="${id}"]`);
      if (el) { el.disabled = false; el.focus(); el.select(); return; }
    }
    const inp = document.getElementById(searchId);
    if (inp && document.activeElement !== inp) inp.focus();
  }
  function onOfflineVendorSearch(val) {
    const prev = document.getElementById("stock-offline-vendor-search")
      || document.getElementById("stock-receive-vendor-search");
    const start = prev?.selectionStart;
    offlineVendorSearch = val || "";
    Promise.resolve(renderWizard()).then(() => {
      const inp = document.getElementById("stock-offline-vendor-search")
        || document.getElementById("stock-receive-vendor-search");
      if (!inp) return;
      inp.focus();
      const pos = typeof start === "number" ? start : (offlineVendorSearch || "").length;
      try { inp.setSelectionRange(pos, pos); } catch (_) {}
    });
  }
  function setOfflineLine(productId, field, raw) {
    const line = wizardLines.find(l => l.catalog_product_id === productId);
    if (!line) return;
    const n = Math.max(1, parseInt(String(raw || "1"), 10) || 1);
    line[field] = n;
  }
  function pickVendor(id) {
    wizardVendorId = id || null;
    placedOrder = null;
    wizardLines = [];
    wizardProducts = [];
    if (wizardMode === "bill_received") {
      wizardReceiptId = null;
      wizardPendingBillList = null;
      billingTerms = null;
      billPreview = null;
    }
    if (wizardMode === "offline_vendor" && wizardVendorId) {
      const v = offlineVendorsCache.find(x => x.id === wizardVendorId);
      const lbl = v
        ? (v.city_name ? `${v.business_name} — ${v.city_name}` : v.business_name)
        : "Receive without order";
      placedOrder = { vendor_id: wizardVendorId, vendor_label: lbl };
    }
    if (document.querySelector(".vo-wiz-vendor-list")) {
      renderWizard();
      return;
    }
    const nextBtn = document.querySelector("#stock-wizard-footer .btn-primary");
    if (nextBtn) nextBtn.disabled = !wizardVendorId;
  }
  function setLine(idx, field, raw) {
    if (!wizardLines[idx]) return;
    wizardLines[idx][field] = Math.max(0, parseInt(String(raw || "0"), 10) || 0);
    if (field === "quantity_received" && wizardMode !== "receive_goods" && wizardMode !== "offline_vendor") {
      wizardLines[idx].quantity_billed = wizardLines[idx].quantity_received;
      const row = document.querySelectorAll(".stock-receive-table tbody tr")[idx];
      const billedEl = row?.querySelector(".stock-billed-input");
      if (billedEl) billedEl.value = wizardLines[idx].quantity_billed || "";
    }
    if (field === "quantity_billed" && !wizardLines[idx]._amountDirty) {
      // If neither a manual rate nor the underlying buying_price is known (hidden
      // cost), leave billed_amount as null instead of coercing to a submittable 0 —
      // the biller must type the vendor's paper rate/amount manually.
      if (wizardLines[idx]._priceHidden && wizardLines[idx].billed_rate == null) {
        wizardLines[idx].billed_amount = null;
      } else {
        const rate = Number(wizardLines[idx].billed_rate ?? wizardLines[idx].buying_price) || 0;
        const amt = (Number(wizardLines[idx].quantity_billed) || 0) * rate;
        wizardLines[idx].billed_amount = amt;
        const row = document.querySelectorAll(".stock-receive-table tbody tr")[idx];
        const amtEl = row?.querySelector(".stock-amount-input");
        if (amtEl) amtEl.value = amt ? amt.toFixed(2) : "";
      }
    }
    refreshQtyFooter();
  }
  // Rate billed — defaults to our catalog rate but the vendor's paper bill can
  // state a different rate; editing it recomputes amount = qty x rate. Amount
  // stays independently editable (setLineAmount) for whole-total mismatches.
  function setLineRate(idx, raw) {
    if (!wizardLines[idx]) return;
    const v = parseFloat(raw);
    const rate = Number.isFinite(v) && v >= 0 ? v : (Number(wizardLines[idx].buying_price) || 0);
    wizardLines[idx].billed_rate = rate;
    wizardLines[idx]._amountDirty = false;
    const amt = (Number(wizardLines[idx].quantity_billed) || 0) * rate;
    wizardLines[idx].billed_amount = amt;
    const row = document.querySelectorAll(".stock-receive-table tbody tr")[idx];
    const amtEl = row?.querySelector(".stock-amount-input");
    if (amtEl) amtEl.value = amt ? amt.toFixed(2) : "";
    refreshQtyFooter();
  }
  function setLineAmount(idx, raw) {
    if (!wizardLines[idx]) return;
    const v = parseFloat(raw);
    wizardLines[idx].billed_amount = Number.isFinite(v) && v >= 0 ? v : 0;
    wizardLines[idx]._amountDirty = true;
    // Keep the rate field in sync so it doesn't show a stale, inconsistent value.
    const qty = Number(wizardLines[idx].quantity_billed) || 0;
    if (qty > 0) {
      wizardLines[idx].billed_rate = wizardLines[idx].billed_amount / qty;
      const row = document.querySelectorAll(".stock-receive-table tbody tr")[idx];
      const rateEl = row?.querySelector(".stock-rate-input");
      if (rateEl) rateEl.value = wizardLines[idx].billed_rate ? wizardLines[idx].billed_rate.toFixed(2) : "";
    }
    refreshQtyFooter();
  }
  function removeEditLine(idx) {
    if (!wizardLines[idx]) return;
    if ((wizardLines[idx].quantity_billed || 0) > 0) {
      return ctx.toast("Already billed on this line — reduce billed qty on the bill first", "error");
    }
    wizardLines.splice(idx, 1);
    renderWizard();
  }
  function toggleEditAddPicker(open) {
    editAddPickerOpen = !!open;
    if (!open) editAddSearch = "";
    renderWizard();
  }
  function onEditAddSearch(val) {
    editAddSearch = val || "";
    renderWizard();
  }
  function addEditLine(catalogProductId) {
    const p = wizardProducts.find(x => x.id === catalogProductId);
    if (!p) return;
    if (wizardLines.some(l => l.catalog_product_id === catalogProductId)) return;
    wizardLines.push({
      catalog_product_id: p.id,
      our_product_id: p.our_product_id,
      vendor_product_id: p.vendor_product_id || "",
      buying_price: p.buying_price,
      quantity_received: 1,
      quantity_billed: 0,
      image_urls: p.image_urls || [],
    });
    editAddPickerOpen = false;
    editAddSearch = "";
    renderWizard();
  }
  function setBillFile(file) { billFile = file || null; billFileKey = null; }
  function wizardBack() {
    if (wizardStep > 1) {
      wizardStep--;
      offlineQtyPopupId = null;
      // Keep entered lines/qtys when going back — only drop product cache on vendor step
      if (wizardMode === "offline_vendor" && wizardStep === 1) {
        wizardProducts = [];
        document.querySelector("#stock-wizard .stock-wiz-modal")?.classList.remove("stock-wiz-wide");
      }
      renderWizard();
    } else if ((wizardMode === "receive_goods" || wizardMode === "bill_received") && enteredFromAddStock) {
      wizardMode = null; wizardStep = 1;
      renderWizard();
    } else if (wizardMode === "receive_goods" || wizardMode === "bill_received") {
      closeWizard();
    } else if (wizardMode !== "offline_vendor") {
      wizardStep = 1; wizardMode = null; renderWizard();
    }
  }
// @slice 04-wizardNext
  async function wizardNext() {
    if (wizardMode === "offline_vendor") {
      if (wizardStep === 1 && !wizardVendorId) return;
      if (wizardStep === 2) {
        offlineQtyPopupId = null;
        if (!wizardLines.some(l => (l.quantity_received || 0) > 0)) {
          return ctx.toast("Add at least one product with quantity", "error");
        }
      }
      if (wizardStep === 3) {
        saveReceiptMeta();
        if (!receiptMeta.orderReceiptNumber) {
          return ctx.toast("Enter order receipt number", "error");
        }
      }
      wizardStep++;
      await renderWizard();
      return;
    }
    if (wizardMode === "receive_goods") {
      if (wizardStep === 1 && !wizardVendorId) return;
      if (wizardStep === 2) {
        saveReceiptMeta();
        if (!wizardLines.some(l => (l.quantity_received || 0) > 0)) {
          return ctx.toast("Enter quantity received on at least one row", "error");
        }
        if (!receiptMeta.orderReceiptNumber) {
          return ctx.toast("Enter order receipt number", "error");
        }
      }
      wizardStep++;
      await renderWizard();
      return;
    }
    if (wizardMode === "bill_received") {
      if (wizardStep === 1 && !wizardVendorId) return;
      if (wizardStep === 2) {
        if (!wizardReceiptId) return; // still picking a receipt
        if (!wizardLines.some(l => (l.quantity_billed || 0) > 0)) {
          return ctx.toast("Enter billed quantity on at least one row", "error");
        }
        saveReceiptMeta();
        const total = parseFloat(receiptMeta.totalBilledAmount);
        if (!receiptMeta.totalBilledAmount || Number.isNaN(total) || total < 0) {
          return ctx.toast("Enter total bill amount", "error");
        }
        ctx.showLoading?.();
        try { await refreshBillPreview(); } finally { ctx.hideLoading?.(); }
      }
      wizardStep++;
      await renderWizard();
      return;
    }
    if (wizardStep === 2 && !wizardVendorId) return;
    wizardStep++;
    await renderWizard();
  }
  async function uploadBill() {
    const billNum = receiptMeta.billNumber || (document.getElementById("stock-bill-number")?.value || "").trim() || "receive";
    if (!billFile) return null;
    const fd = new FormData();
    fd.append("vendor_id", String(wizardVendorId));
    fd.append("bill_number", billNum);
    fd.append("file", billFile);
    const API = ctx.apiBase ? ctx.apiBase() : "http://127.0.0.1:8003/api/v1";
    const h = {};
    if (sessionStorage.getItem("jc_auth_mode") === "admin") {
      h["X-Admin-Key"] = sessionStorage.getItem("jc_admin_key") || "";
    } else {
      h["Authorization"] = `Bearer ${sessionStorage.getItem("jc_staff_token") || ""}`;
    }
    const res = await fetch(`${API}/stock/upload-bill`, { method: "POST", headers: h, body: fd });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(typeof err.detail === "string" ? err.detail : "Bill upload failed");
    }
    const data = await res.json();
    return data.key;
  }
  async function submitReceipt() {
    if (receiptSubmitBusy) return; // double-click/double-submit guard — was creating duplicate receipts
    receiptSubmitBusy = true;
    try {
      await _submitReceiptInner();
    } finally {
      receiptSubmitBusy = false;
    }
  }
  async function _submitReceiptInner() {
    saveReceiptMeta();
    const isEdit = wizardMode === "edit_receipt" && editReceiptId;
    const isOffline = wizardMode === "offline_vendor";
    const isReceive = wizardMode === "receive_goods" || isOffline
      || (isEdit && (editReceiptType === "vendor_receive" || editReceiptType === "offline_vendor" || editReceiptType === "vendor_order"));
    const isBill = wizardMode === "bill_received" || (isEdit && editReceiptType === "vendor_bill");
    const isNewBill = isBill && !isEdit;
    const active = isReceive
      ? receivedLines()
      : (isBill ? wizardLines.filter(l => (l.quantity_billed || 0) > 0) : billableLines());
    if (!active.length) return ctx.toast(isReceive ? "Enter received quantities" : "Enter received or billed quantities", "error");
    if (isBill && active.some(l => l._priceHidden && l.billed_amount == null)) {
      return ctx.toast("Cost is hidden for you on some lines — enter Rate billed / Amount billed manually before saving", "error");
    }
    const endpoint = isEdit
      ? `/stock/receipts/${editReceiptId}`
      : isOffline
        ? "/stock/receipts/offline-vendor"
        : isReceive
          ? "/stock/receipts/vendor-receive"
          : `/stock/receipts/${wizardReceiptId}/bill`;
    const savedVendorId = wizardVendorId;
    const savedLabel = placedOrder?.vendor_label || "";
    const savedMode = wizardMode;
    const savedNotes = receiptMeta.notes || "";
    const savedBillNum = receiptMeta.billNumber || "";
    const savedOrderReceipt = receiptMeta.orderReceiptNumber || "";
    const savedDns = [...pendingDebitNotes];
    const savedExtraCash = billPreview?.expected_extra_cash ? Number(billPreview.expected_extra_cash) : 0;
    ctx.showLoading?.();
    try {
      let key = billFileKey;
      if (billFile) key = await uploadBill();
      const billNum = receiptMeta.billNumber || null;
      const totalBilled = receiptMeta.totalBilledAmount ? parseFloat(receiptMeta.totalBilledAmount) : null;
      if (!isReceive && (totalBilled == null || totalBilled < 0)) return ctx.toast("Enter total bill amount", "error");
      if (isReceive && !receiptMeta.orderReceiptNumber) {
        return ctx.toast("Enter order receipt number", "error");
      }
      const eventDate = receiptMeta.eventDate || localToday();
      const debitNotesPayload = pendingDebitNotes.map(dn => ({
        note_type: dn.note_type,
        direction: dn.direction || dn._direction || null,
        catalog_product_id: dn.catalog_product_id,
        quantity: dn.quantity,
        amount: dn.amount,
        notes: dn.notes || null,
      }));
      const payload = isReceive
        ? {
            vendor_id: wizardVendorId,
            order_receipt_number: receiptMeta.orderReceiptNumber,
            bill_file_key: key,
            notes: receiptMeta.notes || null,
            received_on: eventDate,
            lines: active.map(l => ({
              catalog_product_id: l.catalog_product_id,
              quantity_received: l.quantity_received || 0,
              quantity_billed: 0,
              billed_amount: 0,
            })),
          }
        : isNewBill
        ? {
            total_billed_amount: totalBilled,
            lines: active.map(l => ({
              catalog_product_id: l.catalog_product_id,
              quantity_billed: l.quantity_billed || 0,
              billed_amount: l.billed_amount != null ? l.billed_amount : null,
            })),
            bill_number: billNum,
            bill_file_key: key,
            bill_date: eventDate,
            notes: receiptMeta.notes || null,
            debit_notes: debitNotesPayload,
            ...billingPctOverridePayload(),
            ...gstPctOverridePayload(),
            ...overallUpliftPayload(),
          }
        : {
            vendor_id: wizardVendorId,
            bill_number: billNum,
            bill_file_key: key,
            notes: receiptMeta.notes || null,
            additional_charges: null,
            total_billed_amount: totalBilled,
            bill_date: eventDate,
            lines: active.map(l => ({
              catalog_product_id: l.catalog_product_id,
              quantity_received: l.quantity_received || l.quantity_billed || 0,
              quantity_billed: l.quantity_billed || 0,
              billed_amount: l.billed_amount != null ? l.billed_amount : null,
            })),
            debit_notes: debitNotesPayload,
            ...(isBill ? billingPctOverridePayload() : {}),
            ...(isBill ? gstPctOverridePayload() : {}),
          };
      const res = await ctx.api(endpoint, {
        method: isEdit ? "PATCH" : "POST",
        body: JSON.stringify(payload),
      });
      ctx.invalidateCache?.("/stock");
      ctx.invalidateCache?.("/vendor-orders");
      ctx.invalidateCache?.("/accounts-payable");
      const rid = res.receipt_id || editReceiptId;
      closeWizard();
      if (isEdit) {
        ctx.toast(isReceive ? "Receive updated" : "Bill updated", "success");
        if (rid) await openReceiptDetail(rid);
        if (typeof VendorOrders !== "undefined" && VendorOrders.refreshIfOpen) VendorOrders.refreshIfOpen(savedVendorId);
        await load();
        return;
      }
      if (isReceive) {
        const lineHtml = `<table class="data" style="font-size:13px;margin-top:12px;"><thead><tr><th>Product</th><th>Received</th></tr></thead><tbody>
          ${active.map(l => `<tr><td>${ctx.esc(productIdLabel(l))}</td><td>${l.quantity_received || 0}</td></tr>`).join("")}
        </tbody><tfoot><tr class="stock-qty-tfoot"><td>Total quantity</td><td>${lineQtySum(active, "quantity_received")}</td></tr></tfoot></table>`;
        const nextHint = savedMode === "offline_vendor"
          ? "In <strong>Received</strong> (unbilled). Next: Bill when vendor invoice arrives."
          : "Stock updated. Next: Bill when vendor invoice arrives.";
        const waiting = res.waiting || [];
        const waitingHtml = waiting.length ? `
          <div style="margin:0 0 14px;padding:12px;border:2px solid #d97706;border-radius:12px;background:#fffbeb;">
            <strong>Parties were waiting for this stock</strong>
            <p style="margin:6px 0 10px;font-size:13px;color:#92400e;">The item was out. Their order is ready for the next step.</p>
            ${waiting.map(w => `<div style="display:flex;gap:8px;align-items:center;justify-content:space-between;margin:0 0 8px;flex-wrap:wrap;">
              <span><strong>${ctx.esc(w.customer_name)}</strong>${w.city ? " · " + ctx.esc(w.city) : ""} · ${ctx.esc(w.our_product_id)} × ${w.quantity}</span>
              ${w.next === "dispatch"
                ? `<button type="button" class="btn btn-primary btn-sm" onclick="App.closeDetail(); App.showView('selling'); CustomerOrders.openDetail(${w.customer_id}, 'billed')">Dispatch now</button>`
                : `<button type="button" class="btn btn-primary btn-sm" onclick="App.closeDetail(); App.billCustomer(${w.customer_id})">Bill now</button>`}
            </div>`).join("")}
          </div>` : "";
        ctx.openDetail?.("Goods received", `
          <div class="doc-success-banner">
            <strong>Goods in stock</strong>
            <span>Receipt #${rid} · no AP yet</span>
          </div>
          ${waitingHtml}
          <p style="margin:0 0 12px;font-size:14px;color:var(--muted);">${nextHint}</p>
          <div class="review-block" style="margin-bottom:12px;">
            ${ctx.reviewRow("Vendor", savedLabel || "—")}
            ${ctx.reviewRow("Order receipt #", savedOrderReceipt || "—")}
            ${savedNotes ? ctx.reviewRow("Note", savedNotes) : ""}
          </div>
          ${lineHtml}`,
          `${ctx.canWrite?.("vendor_orders") !== false ? `<button class="btn btn-primary" style="flex:1;" onclick="App.closeDetail(); Stock.openBillForVendor(${savedVendorId})">Bill next →</button>` : ""}
           <button class="btn btn-secondary" style="flex:1;" onclick="App.closeDetail(); if(typeof VendorOrders!=='undefined'){App.showView('buying');VendorOrders.setHubMode('past');VendorOrders.setBucket('received');VendorOrders.openDetail(0,'received',${savedVendorId});}">View Received</button>`, "md");
        ctx.toast("Goods received", "success");
        if (typeof VendorOrders !== "undefined" && VendorOrders.refreshIfOpen) VendorOrders.refreshIfOpen(savedVendorId);
        await load();
        return;
      }
      const totals = calcReviewTotals(active);
      if (savedExtraCash > 0) totals.netPayable += savedExtraCash;
      let docUrl = res.document_url;
      if (!docUrl && rid) {
        try {
          const doc = await ctx.api(`/stock/receipts/${rid}/document`, {}, 0);
          docUrl = doc.document_url;
        } catch (_) {}
      }
      const dnHtml = savedDns.length
        ? `<table class="data" style="font-size:13px;margin-top:12px;"><thead><tr><th>Debit Note</th><th>Effect</th></tr></thead><tbody>
            ${savedDns.map(dn => {
              const effect = dnPayableEffect(dn);
              const payLess = effect < 0;
              const cmt = dn.notes ? ` — ${ctx.esc(dn.notes)}` : "";
              return `<tr><td>${ctx.esc(dnDisplayLabel(dn))}${cmt}</td><td>${payLess ? "Pay less" : "Pay more"} ${fmtPrice(Math.abs(effect))}</td></tr>`;
            }).join("")}
          </tbody></table>` : "";
      const lineHtml = `<table class="data" style="font-size:13px;margin-top:12px;"><thead><tr><th>Product</th><th>Received</th><th>Billed</th></tr></thead><tbody>
        ${active.map(l => `<tr><td>${ctx.esc(productIdLabel(l))}</td><td>${l.quantity_received || 0}</td><td>${l.quantity_billed || 0}</td></tr>`).join("")}
      </tbody><tfoot><tr class="stock-qty-tfoot"><td>Total quantity</td><td>${lineQtySum(active, "quantity_received")}</td><td>${lineQtySum(active, "quantity_billed")}</td></tr></tfoot></table>`;
      const pdfBtns = docUrl
        ? `<div class="doc-actions">
            <button class="btn btn-primary" onclick="Stock.openReceiptPdf('${docUrl}', true)">Print</button>
            <button class="btn btn-secondary" onclick="Stock.openReceiptPdf('${docUrl}', false)">Save PDF</button>
            <button class="btn btn-secondary" onclick="Stock.openReceiptPdf('${docUrl}', false)">View PDF</button>
          </div>`
        : `<div class="doc-actions">
            <button class="btn btn-primary" onclick="Stock.fetchReceiptPdf(${rid}, true)">Get PDF &amp; Print</button>
            <button class="btn btn-secondary" onclick="Stock.fetchReceiptPdf(${rid}, false)">Get PDF</button>
          </div>
          <p class="doc-actions-hint">Receipt #${rid} is saved. Tap Get PDF if the file was still generating.</p>`;
      ctx.openDetail?.("Bill saved", `
        <div class="doc-success-banner">
          <strong>Bill saved</strong>
          <span>Receipt #${rid}${savedBillNum ? ` · Bill ${ctx.esc(savedBillNum)}` : ""}</span>
        </div>
        <div class="review-block" style="margin-bottom:12px;">
          ${ctx.reviewRow("Vendor", savedLabel || "—")}
          ${ctx.reviewRow("Bill number", savedBillNum || "—")}
          ${ctx.reviewRow("Bill amount", fmtPrice(totals.billAmount))}
          ${savedExtraCash > 0 ? ctx.reviewRow("Extra cash", fmtPrice(savedExtraCash)) : ""}
          ${totals.dnAdj ? ctx.reviewRow("Debit note adj.", fmtPrice(totals.dnAdj)) : ""}
          ${ctx.reviewRow("Net payable", fmtPrice(totals.netPayable))}
        </div>
        ${lineHtml}
        ${dnHtml}
        ${pdfBtns}`,
        `<button class="btn btn-primary" style="flex:1;" onclick="App.closeDetail(); if(typeof VendorOrders!=='undefined'){ App.showView('buying'); VendorOrders.setBucket('received'); }">Done</button>`, "md");
      ctx.toast(savedMode === "offline_vendor" ? "Offline order created" : "Bill created", "success");
      if (typeof VendorOrders !== "undefined" && VendorOrders.refreshIfOpen) {
        await VendorOrders.refreshIfOpen(savedVendorId);
      }
      await load();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }
  function openReceiptPdf(url, print) {
    if (!url) return ctx.toast("PDF not ready", "error");
    const w = window.open(url, "_blank");
    if (print && w) {
      try { w.focus(); setTimeout(() => { try { w.print(); } catch (_) {} }, 600); } catch (_) {}
    }
  }
  async function fetchReceiptPdf(receiptId, print) {
    if (!receiptId) return;
    ctx.showLoading?.();
    try {
      const doc = await ctx.api(`/stock/receipts/${receiptId}/document`, {}, 0);
      if (!doc?.document_url) throw new Error("PDF not available yet");
      openReceiptPdf(doc.document_url, print);
    } catch (e) { ctx.toast(e.message || "PDF not available", "error"); }
    finally { ctx.hideLoading?.(); }
  }
  let stockLedgerKind = "all";
  let stockHideVoids = true;
  let stockLedgerRows = [];

  function stockMoveBucket(e) {
    const t = String(e.entry_type || "").toLowerCase();
    const ref = String(e.reference_type || "").toLowerCase();
    const notes = String(e.notes || "").toLowerCase();
    if (t.includes("void") || t.includes("restore") || notes.includes("cancelled") || notes.includes("voided")) return "void";
    if (ref === "stock_receipt" || t === "received") return "purchase";
    if (ref === "customer_placement" || ref === "customer_bill" || ref === "customer_return"
        || t === "reserved" || t === "sold" || t === "customer_order" || t === "customer_return") return "sales";
    return "other";
  }

  function visibleStockRows(rows) {
    let list = rows || [];
    if (stockHideVoids) {
      const voided = new Set();
      for (const e of list) {
        if (stockMoveBucket(e) === "void" && e.reference_id) voided.add(`${e.reference_type}:${e.reference_id}`);
      }
      list = list.filter(e => {
        if (stockMoveBucket(e) === "void") return false;
        if (e.reference_id && voided.has(`${e.reference_type}:${e.reference_id}`)) return false;
        return true;
      });
    }
    if (stockLedgerKind === "purchase" || stockLedgerKind === "sales" || stockLedgerKind === "other") {
      list = list.filter(e => stockMoveBucket(e) === stockLedgerKind);
    }
    if (stockLedgerKind === "billed" || stockLedgerKind === "reserved") {
      list = list.filter(e => stockHoldLabel(e) === stockLedgerKind);
    }
    list = [...list].sort((a, b) => {
      const da = ledgerDay(a);
      const db = ledgerDay(b);
      if (da !== db) return da < db ? -1 : 1;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
    return list;
  }

  function stockHoldLabel(e) {
    const t = String(e.entry_type || "").toLowerCase();
    const isOrder = t === "reserved" || t === "customer_order" || t === "sold";
    if (!isOrder) return "";
    if (e.bill_number || e.voucher_kind === "customer_bill" || t === "sold") return "billed";
    return "reserved";
  }

  function ledgerDay(e) {
    const raw = e?.display_date || e?.created_at || "";
    const m = String(raw).match(/(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : "";
  }

  function stockPieceTotals(rows) {
    let purchase = 0;
    let sales = 0;
    let other = 0;
    for (const e of rows || []) {
      const qty = Number(e.quantity_delta) || 0;
      const bucket = stockMoveBucket(e);
      if (bucket === "purchase") purchase += qty;
      else if (bucket === "sales") sales += -qty;
      else if (bucket === "other") other += qty;
    }
    return { purchase, sales, other };
  }

  function setLedgerKind(kind) {
    stockLedgerKind = kind || "all";
    repaintStockLedger();
  }

  function setHideStockVoids(on) {
    stockHideVoids = !!on;
    repaintStockLedger();
  }

  function repaintStockLedger() {
    const host = document.getElementById("stock-ledger-block");
    if (!host) return;
    host.outerHTML = ledgerTableHtml(stockLedgerRows);
  }

  function ledgerTableHtml(rows) {
    stockLedgerRows = rows || [];
    const savedKind = stockLedgerKind;
    stockLedgerKind = "all";
    const totals = stockPieceTotals(visibleStockRows(stockLedgerRows));
    stockLedgerKind = savedKind;
    const shown = visibleStockRows(stockLedgerRows).slice().sort((a, b) => {
      const da = String(a.display_date || a.created_at || "").slice(0, 10);
      const db = String(b.display_date || b.created_at || "").slice(0, 10);
      if (da !== db) return db.localeCompare(da);
      return Number(b.id || 0) - Number(a.id || 0);
    });
    const chip = (id, label) => `<button type="button" class="btn btn-sm ${stockLedgerKind === id ? "btn-primary" : "btn-secondary"}" onclick="Stock.setLedgerKind('${id}')">${label}</button>`;
    const body = shown.length ? shown.map(e => {
      const when = ctx.fmtDay?.(e.display_date || e.created_at) || "—";
      const qty = `${e.quantity_delta > 0 ? "+" : ""}${e.quantity_delta}`;
      const kind = e.voucher_kind || "";
      const vid = Number(e.voucher_id) || 0;
      const click = kind && vid
        ? `Stock.openVoucher('${kind}', ${vid})`
        : (e.reference_type === "customer_placement"
          ? `Stock.toastNoBill()`
          : `Stock.openLedgerDetail(${e.id})`);
      return `<tr class="clickable" onclick="${click}">
        <td style="font-size:12px;">${when}</td>
        <td>${ctx.esc(e.party || "—")}</td>
        <td>${qty}</td>
        <td><strong>${ctx.esc(e.bill_number || "—")}</strong></td>
        <td>${e.balance_after}</td>
        <td><span class="badge ${stockHoldLabel(e) === "billed" ? "badge-green" : stockHoldLabel(e) === "reserved" ? "badge-amber" : "badge-blue"}">${ctx.esc(stockHoldLabel(e) || e.entry_type || "")}</span></td>
      </tr>`;
    }).join("") : `<tr><td colspan="6" style="color:var(--muted);">No movements for this filter</td></tr>`;
    return `<div id="stock-ledger-block">
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:0 0 10px;">
        ${chip("all", "All")}
        ${chip("billed", "Billed")}
        ${chip("reserved", "Reserved")}
        ${chip("purchase", "Purchase only")}
        ${chip("sales", "Sale only")}
        ${chip("other", "Other")}
        <label style="display:inline-flex;gap:6px;align-items:center;margin-left:4px;font-size:13px;">
          <input type="checkbox" ${stockHideVoids ? "checked" : ""} onchange="Stock.setHideStockVoids(this.checked)" />
          Hide void entries
        </label>
      </div>
      <p style="margin:0 0 8px;font-size:13px;"><strong>Purchase total ${totals.purchase}</strong> · <strong>Sale total ${totals.sales}</strong>${totals.other ? ` · <strong>Other ${totals.other}</strong>` : ""}</p>
      <div class="table-wrap"><table class="data history-table"><thead><tr>
        <th>Date</th><th>Party</th><th>Qty</th><th>Bill</th><th>Balance</th><th>Type</th>
      </tr></thead><tbody>${body}</tbody></table></div>
    </div>`;
  }
  function toastNoBill() {
    ctx.toast("No bill yet for this item and party", "error");
  }
  function openVoucher(kind, id) {
    if (!id) return;
    if (kind === "customer_bill") { BillSeries?.openBill?.(id); return; }
    if (kind === "stock_receipt") { openReceiptDetail(id); return; }
    if (kind === "customer_return") { Returns?.openReturn?.(id); return; }
    openLedgerDetail(id);
  }
  async function openLedgerDetail(ledgerId) {
    ctx.showLoading?.();
    try {
      const d = await ctx.api(`/stock/ledger/${ledgerId}`, {}, 0);
      renderReceiptDetail("Stock movement", d.entry_type, d.quantity_delta, d.balance_after, d.display_date || d.created_at, d.notes, d.receipt);
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }
  async function openReceiptDetail(receiptId) {
    ctx.showLoading?.();
    try {
      const receipt = await ctx.api(`/stock/receipts/${receiptId}`, {}, 0);
      renderReceiptDetail("Stock receipt", "receipt", null, null, receipt.display_date || receipt.value_date || receipt.created_at, null, receipt);
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }
  async function openEditReceipt(receiptId) {
    ctx.showLoading?.();
    try {
      const receipt = await ctx.api(`/stock/receipts/${receiptId}`, {}, 0);
      editReceiptId = receipt.id;
      // One-to-one model: receipt_type stays "vendor_receive" for life; bill_status
      // (not receipt_type) tells us whether this is now a bill to edit.
      editReceiptType = receipt.bill_status === "billed" ? "vendor_bill" : (receipt.receipt_type || "vendor_order");
      wizardMode = "edit_receipt";
      wizardStep = 1;
      wizardVendorId = receipt.vendor_id;
      wizardProducts = [];
      editAddPickerOpen = false;
      editAddSearch = "";
      wizardLines = (receipt.lines || []).map(l => {
        // buying_price is masked ("—") for staff without costs.read, but
        // billed_amount (a historical fact, not a "cost") never is — re-deriving
        // billed_amount from qty*buying_price used to overwrite an already-correct
        // recorded amount with 0 the moment a masked-price line was re-edited.
        // Prefer the already-recorded real billed_amount; only fall back to null
        // (forcing manual entry) when there's neither a visible price nor an
        // existing recorded amount to preserve (e.g. a brand-new masked-price line
        // added during this edit).
        const priceKnown = Number.isFinite(Number(l.buying_price));
        const existingAmt = Number(l.billed_amount);
        const hasExistingAmt = Number.isFinite(existingAmt) && existingAmt > 0;
        const qty = Number(l.quantity_billed) || 0;
        return {
          catalog_product_id: l.catalog_product_id,
          our_product_id: l.our_product_id,
          vendor_product_id: l.vendor_product_id || "",
          year_group: l.year_group || "",
          buying_price: l.buying_price,
          quantity_received: l.quantity_received || 0,
          quantity_billed: qty,
          billed_amount: priceKnown ? qty * Number(l.buying_price) : (hasExistingAmt ? existingAmt : null),
          billed_rate: priceKnown ? l.buying_price : (hasExistingAmt && qty > 0 ? existingAmt / qty : null),
          _priceHidden: !priceKnown && !hasExistingAmt,
        };
      });
      billFile = null;
      billFileKey = receipt.bill_file_key || null;
      pendingDebitNotes = (receipt.debit_notes || []).map(dn => ({
        note_type: dn.note_type,
        direction: dn.direction,
        catalog_product_id: dn.catalog_product_id,
        our_product_id: dn.our_product_id,
        vendor_product_id: dn.vendor_product_id,
        quantity: dn.quantity,
        amount: dn.amount,
        notes: dn.notes,
        _payable_effect: dn.payable_effect,
      }));
      receiptMeta = {
        billNumber: receipt.bill_number || "",
        orderReceiptNumber: receipt.order_receipt_number || "",
        additionalCharges: receipt.additional_charges || "",
        totalBilledAmount: receipt.total_billed_amount || receipt.bill_amount || "",
        billingPct: receipt.billing_pct_applied || "",
        gstPct: receipt.gst_rate_pct_applied || "",
        notes: receipt.notes || "",
      };
      try {
        const v = await ctx.api(`/vendors/${receipt.vendor_id}`, {}, 60000);
        placedOrder = {
          vendor_id: receipt.vendor_id,
          vendor_label: v.city_name ? `${v.business_name} — ${v.city_name}` : v.business_name,
        };
        billingTerms = {
          billing_pct: v.billing_pct, additional_charge: v.additional_charge,
          additional_charge_label: v.additional_charge_label, discount_pct: v.discount_pct,
          gst_included: v.gst_included, gst_rate_pct: v.gst_rate_pct, billing_notes: v.billing_notes,
        };
        if (!receiptMeta.billingPct) receiptMeta.billingPct = String(Number(v.billing_pct));
        if (!receiptMeta.gstPct) receiptMeta.gstPct = String(Number(v.gst_rate_pct));
      } catch (_) {
        placedOrder = { vendor_id: receipt.vendor_id, vendor_label: `Vendor #${receipt.vendor_id}` };
      }
      document.getElementById("stock-wizard")?.classList.remove("hidden");
      document.querySelector("#stock-wizard .modal-header h3").textContent =
        (editReceiptType === "vendor_receive" || editReceiptType === "offline_vendor" || editReceiptType === "vendor_order") ? "Edit Receive" : "Edit Vendor Bill";
      await renderWizard();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }
  function renderReceiptDetail(title, entryType, qtyDelta, balanceAfter, when, notes, receipt) {
    const voidedBanner = receipt?.deleted_at
      ? `<div style="background:var(--danger-bg,#fee2e2);color:var(--danger);border-radius:8px;padding:10px 12px;margin-bottom:12px;font-size:13px;">
          <strong>Voided</strong>${receipt.deleted_reason ? ` — ${ctx.esc(receipt.deleted_reason)}` : ""}. Restore it from the recycle bin to edit or bill again.
        </div>`
      : "";
    const meta = [
      entryType ? ctx.reviewRow("Type", entryType) : "",
      qtyDelta != null ? ctx.reviewRow("Quantity", (qtyDelta > 0 ? "+" : "") + qtyDelta) : "",
      balanceAfter != null ? ctx.reviewRow("Balance after", balanceAfter) : "",
      ctx.reviewRow("Date", ctx.fmtDay(entryType === "receipt" ? (receipt?.display_date || when) : when)),
      notes ? ctx.reviewRow("Notes", notes) : "",
      receipt?.display_name ? ctx.reviewRow("Label", receipt.display_name) : "",
      receipt?.order_receipt_number ? ctx.reviewRow("Order receipt #", receipt.order_receipt_number) : "",
      receipt?.bill_number ? ctx.reviewRow("Bill number", receipt.bill_number) : "",
      receipt?.bill_amount ? ctx.reviewRow("Bill amount", fmtPrice(receipt.bill_amount)) : "",
      receipt?.debit_note_total ? ctx.reviewRow("Debit note adj.", fmtPrice(receipt.debit_note_total)) : "",
      receipt?.net_payable ? ctx.reviewRow("Net payable", fmtPrice(receipt.net_payable)) : "",
      receipt?.received_by_name && ctx.isAdmin?.() ? ctx.reviewRow("Received by", receipt.received_by_name) : "",
    ].join("");
    let table = "";
    let extra = "";
    if (receipt?.lines?.length) {
      const showAmt = receipt.lines.some(l => l.billed_amount && Number(l.billed_amount) !== 0);
      const lineRows = receipt.lines.map(l =>
        `<tr><td>${ctx.esc(productIdLabel(l))}</td><td>${l.quantity_received}</td><td>${l.quantity_billed || 0}</td>${showAmt ? `<td>${l.billed_amount ? fmtPrice(l.billed_amount) : "—"}</td>` : ""}</tr>`
      ).join("");
      table = `<table class="data" style="font-size:13px;"><thead><tr><th>Product</th><th>Received</th><th>Billed Qty</th>${showAmt ? "<th>Billed Amt</th>" : ""}</tr></thead><tbody>${lineRows}</tbody></table>`;
    }
    if (receipt?.debit_notes?.length) {
      extra += `<div style="margin-top:12px;"><strong style="font-size:13px;">Debit notes</strong>
        <table class="data" style="font-size:13px;margin-top:6px;"><thead><tr><th>Note</th><th>Effect</th></tr></thead><tbody>
        ${receipt.debit_notes.map(dn => {
          const item = dn.our_product_id || dn.catalog_product_id ? ctx.esc(productIdLabel(dn)) : "";
          const label = dn.note_type === "item"
            ? `${item} × ${dn.quantity} (${ctx.esc(dn.direction || "")})`
            : item
              ? `${item} — ₹${ctx.esc(dn.amount)} (${ctx.esc(dn.direction || "")})`
              : `Value ₹${ctx.esc(dn.amount)} (${ctx.esc(dn.direction || "")})`;
          return `<tr><td>${label}${dn.notes ? ` — ${ctx.esc(dn.notes)}` : ""}</td><td>${fmtPrice(dn.payable_effect)}</td></tr>`;
        }).join("")}
        </tbody></table></div>`;
    }
    if (receipt?.bill_file_url) {
      extra += `<p style="margin-top:8px;"><a href="${ctx.esc(receipt.bill_file_url)}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">View bill file</a></p>`;
    }
    if (receipt?.change_history?.length && ctx.changeHistoryTable) {
      extra += `<div style="margin-top:16px;">${ctx.changeHistoryTable(receipt.change_history)}</div>`;
    }
    const canWrite = ctx.canWrite?.("stock") !== false;
    const isVoided = !!receipt?.deleted_at;
    const editLabel = receipt?.receipt_type === "vendor_receive" ? "Edit receive" : "Edit bill";
    const footer = `
      ${canWrite && receipt?.id && !isVoided ? `<button class="btn btn-primary" onclick="Stock.openEditReceipt(${receipt.id})">${editLabel}</button>` : ""}
      ${ctx.isAdmin?.() && receipt?.id && !isVoided ? `<button class="btn btn-danger" onclick="Stock.voidReceipt(${receipt.id}, ${receipt.vendor_id || "null"})">Void</button>` : ""}
      ${ctx.detailFooterChild()}`;
    ctx.openDetail(title, voidedBanner + ctx.ledgerDetailCard("Receipt details", meta, table, extra), footer, "md", { push: true });
  }
// @slice 05-voidReceipt
  function voidReceipt(receiptId, vendorId) {
    // Styled confirm (details table + optional-reason textarea) instead of a bare
    // native prompt() — matches every other void/cancel/close action in the buying
    // flow (VendorOrders.cancelPlacement/closeBilledPlacement/etc.) while keeping the
    // reason genuinely optional, matching the backend's void contract.
    const rows = [["Receipt", `#${receiptId}`]];
    OrderMenus.openConfirm({
      title: "Void receipt",
      message: "Stock and AP will be reversed — moves to recycle bin, can be restored.",
      detailsHtml: `<table class="data" style="font-size:13px;margin:0;"><tbody>
        ${rows.map(([k, v]) => `<tr><td style="color:var(--muted);width:40%;">${ctx.esc(k)}</td><td><strong>${v}</strong></td></tr>`).join("")}
      </tbody></table>`,
      confirmLabel: "Void",
      danger: true,
      optionalReason: true,
      reasonLabel: "Void reason (optional)",
      ctx,
      onConfirm: async (reason) => {
        await ctx.api(`/stock/receipts/${receiptId}/void`, { method: "POST", body: JSON.stringify({ reason: reason || null }) });
        ctx.invalidateCache?.("/stock");
        ctx.invalidateCache?.("/vendor-orders");
        ctx.invalidateCache?.("/accounts-payable");
        closeWizard();
        ctx.closeDetail?.();
        ctx.toast("Voided — moved to recycle bin", "success");
        if (typeof VendorOrders !== "undefined" && VendorOrders.refreshIfOpen) VendorOrders.refreshIfOpen(vendorId);
        await load();
      },
    });
  }
  async function editThreshold(catalogProductId, current) {
    const raw = prompt("Low stock threshold (qty below this = low stock):", String(current ?? 5));
    if (raw == null) return;
    const val = Math.max(0, parseInt(raw, 10) || 0);
    ctx.showLoading?.();
    try {
      await ctx.api(`/stock/products/${catalogProductId}/threshold`, {
        method: "PATCH",
        body: JSON.stringify({ low_stock_threshold: val }),
      });
      ctx.invalidateCache?.("/stock");
      ctx.toast("Threshold updated", "success");
      if (typeof Products !== "undefined" && Products.openProductDetail) {
        await Products.openProductDetail(catalogProductId, "stock");
        Products.refreshHub?.();
      } else {
        openDetail(catalogProductId);
      }
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }
  function adjustStock(catalogProductId, currentQty) {
    // Single modal with both fields — was a 2-prompt() chain (qty, then reason),
    // which felt disjointed and lost the qty context on the second popup.
    document.getElementById("modal-title").textContent = "Adjust stock";
    document.getElementById("modal-body").innerHTML = `
      <p class="vo-muted" style="margin:0 0 10px;">Current on hand: <strong>${currentQty ?? 0}</strong></p>
      <label class="label">Quantity change (e.g. 5 to add, -3 to remove)</label>
      <input class="input" id="stock-adj-delta" type="number" step="1" style="width:100%;margin-bottom:10px;" />
      <label class="label">Reason (required)</label>
      <textarea class="input" id="stock-adj-reason" rows="3" style="width:100%;"></textarea>`;
    document.getElementById("modal-footer").innerHTML = `
      <button class="btn btn-secondary" onclick="App.closeModal()">Cancel</button>
      <button class="btn btn-primary" id="stock-adj-ok">Save</button>`;
    document.getElementById("stock-adj-ok").onclick = async () => {
      const delta = parseInt(String(document.getElementById("stock-adj-delta").value || "").trim(), 10);
      if (!Number.isFinite(delta) || delta === 0) return ctx.toast("Enter a non-zero whole number", "error");
      const reasonTrimmed = (document.getElementById("stock-adj-reason").value || "").trim();
      if (!reasonTrimmed) return ctx.toast("Reason is required", "error");
      App.closeModal();
      ctx.showLoading?.();
      try {
        await ctx.api(`/stock/products/${catalogProductId}/adjust`, {
          method: "POST",
          body: JSON.stringify({ quantity_delta: delta, reason: reasonTrimmed }),
        });
        ctx.invalidateCache?.("/stock");
        ctx.toast(`Stock ${delta > 0 ? "increased" : "decreased"} by ${Math.abs(delta)}`, "success");
        if (typeof Products !== "undefined" && Products.openProductDetail) {
          await Products.openProductDetail(catalogProductId, "stock");
          Products.refreshHub?.();
        } else {
          openDetail(catalogProductId);
        }
      } catch (e) { ctx.toast(e.message, "error"); }
      finally { ctx.hideLoading?.(); }
    };
    document.getElementById("modal").classList.remove("hidden");
  }
  async function setSellingPrice(catalogProductId, current) {
    const raw = prompt("Selling price (₹). Leave blank to clear:", current == null ? "" : String(current));
    if (raw == null) return;
    const trimmed = String(raw).trim();
    let selling_price = null;
    if (trimmed !== "") {
      const n = parseFloat(trimmed);
      if (Number.isNaN(n) || n < 0) return ctx.toast("Enter a valid price", "error");
      selling_price = n;
    }
    ctx.showLoading?.();
    try {
      await ctx.api(`/stock/products/${catalogProductId}/selling-price`, {
        method: "PATCH",
        body: JSON.stringify({ selling_price }),
      });
      ctx.invalidateCache?.("/stock");
      ctx.invalidateCache?.("/catalog");
      ctx.toast("Sell price updated", "success");
      if (typeof Products !== "undefined" && Products.openProductDetail) {
        await Products.openProductDetail(catalogProductId, "stock");
        Products.refreshHub?.();
      } else {
        openDetail(catalogProductId);
      }
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }
  function rateChangeLabel(oldRate, newRate) {
    const oldN = Number(oldRate);
    const newN = Number(newRate);
    if (!Number.isFinite(oldN) || oldN === 0 || !Number.isFinite(newN)) return "";
    const pct = ((newN - oldN) / oldN) * 100;
    const abs = Math.abs(pct).toFixed(2);
    if (pct > 0) return `${abs}% increase`;
    if (pct < 0) return `${abs}% decrease`;
    return "0.00% change";
  }
  function openRateEdit(idx) {
    const line = wizardLines[idx];
    if (!line || line._priceHidden) return;
    const oldRate = Number(line.buying_price);
    document.getElementById("modal-title").textContent = "Edit purchase rate";
    document.getElementById("modal-body").innerHTML = `
      <p style="margin:0 0 10px;">Old rate: <strong>${fmtPrice(oldRate)}</strong></p>
      <label class="label">New rate</label>
      <input type="number" min="0.01" step="0.01" class="input" id="stock-rate-edit-new" data-old-rate="${Number.isFinite(oldRate) ? oldRate : ""}" value="${Number.isFinite(oldRate) ? oldRate : ""}" oninput="Stock.onRateEditInput()" />
      <p id="stock-rate-edit-pct" style="margin:10px 0 0;font-size:13px;color:var(--muted);">${rateChangeLabel(oldRate, oldRate)}</p>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px;">
        <button type="button" class="btn btn-secondary" onclick="Stock.closeRateEdit()">Cancel</button>
        <button type="button" class="btn btn-primary" onclick="Stock.confirmRateEdit(${idx})">OK</button>
      </div>`;
    document.getElementById("modal").classList.remove("hidden");
    document.getElementById("stock-rate-edit-new")?.focus();
  }
  function closeRateEdit() {
    document.getElementById("modal")?.classList.add("hidden");
  }
  function onRateEditInput() {
    const input = document.getElementById("stock-rate-edit-new");
    const oldRate = Number(input?.dataset?.oldRate);
    const newRate = parseFloat(input?.value);
    const el = document.getElementById("stock-rate-edit-pct");
    if (el) el.textContent = rateChangeLabel(oldRate, newRate) || "Enter a new rate";
  }
  async function confirmRateEdit(idx) {
    const line = wizardLines[idx];
    if (!line) return;
    const raw = document.getElementById("stock-rate-edit-new")?.value;
    const next = parseFloat(raw);
    if (!Number.isFinite(next) || next <= 0) {
      return ctx.toast("Enter a purchase rate greater than zero", "error");
    }
    const oldRate = Number(line.buying_price);
    ctx.showLoading?.();
    try {
      await ctx.api(`/stock/products/${line.catalog_product_id}/buying-price`, {
        method: "PATCH",
        body: JSON.stringify({ buying_price: next }),
      });
      const followedOld = !line._amountDirty && Number(line.billed_rate) === oldRate;
      line.buying_price = next;
      if (followedOld || line.billed_rate == null) {
        line.billed_rate = next;
        line.billed_amount = (Number(line.quantity_billed) || 0) * next;
        line._amountDirty = false;
      }
      closeRateEdit();
      ctx.invalidateCache?.("/catalog");
      ctx.invalidateCache?.("/stock");
      await refreshExpectedBillTotal();
      await renderWizard();
      ctx.toast("Purchase rate saved", "success");
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }
  async function setOverallUplift(raw) {
    const trimmed = String(raw ?? "").trim();
    if (trimmed !== "") {
      const pct = parseFloat(trimmed);
      if (!Number.isFinite(pct) || pct < 0) {
        ctx.toast("Overall percent cannot be negative", "error");
        return;
      }
    }
    receiptMeta.overallUpliftPct = trimmed;
    const amtEl = document.getElementById("stock-uplift-amount");
    if (amtEl) amtEl.textContent = fmtPrice(increasedGoodsAmount());
    if (!wizardReceiptId) return;
    try {
      await ctx.api(`/stock/receipts/${wizardReceiptId}/uplift`, {
        method: "PATCH",
        body: JSON.stringify({ overall_uplift_pct: trimmed === "" ? 0 : parseFloat(trimmed) }),
      });
      await refreshExpectedBillTotal();
    } catch (e) { ctx.toast(e.message, "error"); }
  }
  async function refreshExpectedBillTotal() {
    if (!wizardReceiptId) return;
    saveReceiptMeta();
    try {
      await refreshBillPreview();
      if (billPreview?.expected_bill_total) {
        receiptMeta.totalBilledAmount = billPreview.expected_bill_total;
        const totalEl = document.getElementById("stock-total-billed");
        if (totalEl) totalEl.value = receiptMeta.totalBilledAmount;
      }
    } catch (_) {}
  }
// @slice 06-public
  return {
    init, load, setViewMode, render, openDetail, openLedgerDetail, openReceiptDetail, openVoucher, toastNoBill, ledgerTableHtml,
    setLedgerKind, setHideStockVoids, setPartyHoldFilter,
    openAddWizard, openReceiveForVendor, openBillForVendor, openOfflineWizard, openOfflineForVendor, closeWizard, pickMode, pickVendor, setLine, setLineAmount, setLineRate, setBillFile,
    toggleOfflineProduct, pickOfflineProduct, onOfflineSearchKey, onOfflineQtyKey, setOfflineLine, onOfflineProductSearch, onOfflineVendorSearch,
    openOfflineQtyPopup, closeOfflineQtyPopup, confirmOfflineQty, removeOfflineLine, bumpOfflineQty,
    wizardBack, wizardNext, submitReceipt, openDebitNote, removeDebitNote, editThreshold, setSellingPrice, adjustStock,
    openReceiptPdf, fetchReceiptPdf, openEditReceipt, selectPendingReceipt, changePendingReceipt,
    openRateEdit, closeRateEdit, confirmRateEdit, onRateEditInput, setOverallUplift,
    voidReceipt, editPendingDebitNote,
    removeEditLine, toggleEditAddPicker, onEditAddSearch, addEditLine,
    reservedByPartyTable, openCustomerHold,
  };
})();
