  function isTodayMode() {
    return hubMode === "queue" || hubMode === "needs_action" || hubMode === "today";
  }

  function selectedListDay() {
    return document.getElementById("co-print-day")?.value || "";
  }

  function dayParam() {
    const picked = selectedListDay();
    if (picked && !(isTodayMode() && picked === localToday())) return picked;
    return isTodayMode() ? "today" : "all";
  }

  function ensurePrintDay() {
    const input = document.getElementById("co-print-day");
    if (input && !input.value && isTodayMode()) input.value = localToday();
  }

  function setPrintDay(value) {
    const input = document.getElementById("co-print-day");
    if (input) input.value = value || "";
    hubExpandedCustomerId = null;
    hubExpandCache = {};
    syncHubChrome();
    if (isDispatchBucket()) loadDispatch();
    else loadList();
  }

  function isDispatchBucket() {
    return currentBucket === "dispatch" || currentBucket === "picked";
  }

  /** Jump to Dispatch stage (keeps Today/Past date scope). */
  function goToDispatch() {
    closeSlidePanel();
    currentBucket = "dispatch";
    dispatchStatus = "pending";
    hubSearch = "";
    hubExpandedCustomerId = null;
    hubExpandCache = {};
    syncHubChrome();
    loadDispatch();
    App.updateGlobalBack?.();
  }

  function customerActionOf(o) {
    return (o.total_quantity || 0) > 0 ? "to_bill" : "other";
  }

  let offlineStep = 1;
  let offlineCustomerId = null;
  let offlineCustomerName = "";
  let offlineCustomerSearch = "";
  let offlineLines = [];
  let offlineSearchQuery = "";
  let focusQtyProductId = null;
  let offlineSearchResults = [];
  let offlineSearchPending = false;
  let offlineProductTimer = null;
  let offlineCustomerTimer = null;
  let offlinePicked = null;
  let billEditSearchPending = false;
  let billEditTimer = null;
  let offlineNotes = "";
  let offlinePlacedOn = "";
  let offlinePreview = null;
  let offlineBusy = false;
  let offlineConfirmDuplicate = false;
  let offlineCustomers = [];
  let offlineEditPlacementId = null;
  let offlineSelectedDetail = null; // full customer detail with outstanding/credit
  let billDate = "";

  function localToday() {
    const n = new Date();
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
  }

  function billEditableToday(createdAt) {
    if (ctx.isAdmin?.()) return true;
    if (!createdAt) return false;
    const created = new Date(createdAt);
    if (Number.isNaN(created.getTime())) return false;
    const day = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    return day.format(created) === day.format(new Date());
  }

  function init(context) {
    ctx = context;
    ensurePrintDay();
  }

  function syncHubChrome() {
    const chips = document.getElementById("co-bucket-bar");
    const actionHost = document.getElementById("co-action-chips");
    const today = isTodayMode();
    const dispatch = isDispatchBucket();
    chips?.classList.remove("hidden");
    OrdersUI.syncModeButtons("#co-hub-mode", today ? "queue" : "past");
    OrdersUI.syncStageChips("#co-bucket-bar", currentBucket);
    if (actionHost) {
      actionHost.innerHTML = "";
      actionHost.classList.add("hidden");
    }
    const title = document.getElementById("co-list-title");
    const hint = document.getElementById("co-list-hint");
    if (title) {
      const stage = BUCKET_LABELS[currentBucket] || "Orders";
      const picked = selectedListDay();
      const specific = picked && picked !== localToday();
      if (dispatch) {
        title.textContent = specific
          ? `${ctx.fmtDay?.(picked) || picked} · ${stage}`
          : (today ? `Today · ${stage}` : stage);
        if (hint) hint.textContent = BUCKET_HINTS[currentBucket] || "";
      } else if (specific) {
        title.textContent = `${ctx.fmtDay?.(picked) || picked} · ${stage}`;
        if (hint) hint.textContent = "";
      } else {
        const showToday = today && !NOT_DAY_SCOPED_BUCKETS.includes(currentBucket);
        title.textContent = showToday ? `Today · ${stage}` : stage;
        if (hint) hint.textContent = today ? (BUCKET_HINTS[currentBucket] || "") : "";
      }
    }
    const searchSlot = document.getElementById("co-hub-search-slot");
    if (searchSlot) {
      const agentOpts = [
        `<option value="">All agents</option>`,
        ...dispatchAgents.map(a =>
          `<option value="${a.id}" ${String(dispatchAgentId) === String(a.id) ? "selected" : ""}>${ctx.esc(a.name)}</option>`
        ),
      ].join("");
      searchSlot.innerHTML = dispatch
        ? `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;width:100%;">
            ${createdByFilterHtml(dispatchParcels)}
            <select class="input" style="max-width:200px;" onchange="CustomerOrders.setDispatchAgent(this.value)">
              ${agentOpts}
            </select>
            ${HubUI.searchBar({
              id: "co-hub-search",
              value: hubSearch,
              placeholder: "Search customer, bill…",
              oninput: "CustomerOrders.setHubSearch(this.value)",
            })}
          </div>`
        : `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;width:100%;">
            ${createdByFilterHtml(orders)}
            ${HubUI.searchBar({
              id: "co-hub-search",
              value: hubSearch,
              placeholder: currentBucket === "open" ? "Customer, item, vendor item, category…" : currentBucket === "billed" ? "Search customer, bill no…" : "Search customer…",
              oninput: "CustomerOrders.setHubSearch(this.value)",
            })}
            ${currentBucket === "open" ? `<input class="input" style="width:110px;" inputmode="decimal" placeholder="Min price" value="${ctx.esc(hubPriceMin)}" oninput="CustomerOrders.setHubPrice('min', this.value)" />
            <input class="input" style="width:110px;" inputmode="decimal" placeholder="Max price" value="${ctx.esc(hubPriceMax)}" oninput="CustomerOrders.setHubPrice('max', this.value)" />` : ""}
            <div class="ord-mode-toggle" style="flex:0 0 auto;" role="tablist" aria-label="Sort order">
              <button type="button" class="ord-mode-btn${hubSort === "latest" ? " active" : ""}" onclick="CustomerOrders.setHubSort('latest')">Latest first</button>
              <button type="button" class="ord-mode-btn${hubSort === "oldest" ? " active" : ""}" onclick="CustomerOrders.setHubSort('oldest')">Oldest first</button>
            </div>
          </div>`;
    }
  }

  function goCollectPayment(customerId) {
    const cid = customerId || detailCustomerId;
    if (!cid) return;
    App.closeDetail?.();
    App.showView("money");
    Finance.openCustomerAr?.(cid, { settle: true });
  }

  function updateDetailPrimary() {
    // No-op: action buttons are now embedded in renderDetail() body content
  }

  function updateActionButtons(view) {
    if (view === "detail") updateDetailPrimary();
  }

  function setHubMode(mode) {
    // Legacy: setHubMode('dispatch') → Dispatch stage
    if (mode === "dispatch") {
      goToDispatch();
      return;
    }
    if (mode === "browse" || mode === "past") hubMode = "past";
    else hubMode = "queue";
    const printDay = document.getElementById("co-print-day");
    if (printDay) printDay.value = hubMode === "past" ? "" : localToday();
    if (!PAST_BUCKETS.includes(currentBucket)) currentBucket = "open";
    hubExpandedCustomerId = null;
    hubExpandCache = {};
    hubSearch = "";
    syncHubChrome();
    loadList();
  }

  function setDispatchStatus(status) {
    dispatchStatus = ["pending", "picked", "all"].includes(status) ? status : "pending";
    loadDispatch();
  }

  function setDispatchAgent(id) {
    dispatchAgentId = id ? String(id) : "";
    loadDispatch();
  }

  function setQueueFilter() {
    /* removed — Today/Past share stage chips */
  }

  function setHubSearch(val) {
    hubSearch = val || "";
    hubExpandedCustomerId = null;
    if (isDispatchBucket()) renderDispatchList();
    else renderList();
  }

  function setHubPrice(which, val) {
    if (which === "max") hubPriceMax = val || "";
    else hubPriceMin = val || "";
    renderList();
  }

  function priceInRange(prices) {
    const min = hubPriceMin === "" ? null : Number(hubPriceMin);
    const max = hubPriceMax === "" ? null : Number(hubPriceMax);
    const hasMin = min != null && Number.isFinite(min);
    const hasMax = max != null && Number.isFinite(max);
    if (!hasMin && !hasMax) return true;
    return (prices || []).some(p => {
      const n = Number(p);
      if (!Number.isFinite(n)) return false;
      if (hasMin && n < min) return false;
      if (hasMax && n > max) return false;
      return true;
    });
  }

  function hubTime(o) {
    const raw = o.sort_at || o.updated_at || o.display_date || 0;
    const t = new Date(raw).getTime();
    return Number.isFinite(t) ? t : 0;
  }

  function sortHubOrders(list) {
    const dir = hubSort === "oldest" ? 1 : -1;
    return [...(list || [])].sort((a, b) => {
      const ta = hubTime(a);
      const tb = hubTime(b);
      if (ta !== tb) return (ta - tb) * dir;
      const ia = Number(a.id) || Number(a.customer_id) || 0;
      const ib = Number(b.id) || Number(b.customer_id) || 0;
      return (ia - ib) * dir;
    });
  }

  function linePriceOk(price) {
    return priceInRange([price]);
  }

  function confirmedOrderMatches(order, tokens, hasPrice) {
    const party = `${order.customer_name || ""} ${order.city_name || ""} ${order.party_number ?? ""}`.toLowerCase();
    const partyHit = tokens.length > 0 && tokens.every(t => party.includes(String(t).toLowerCase()));
    const lines = Array.isArray(order.search_lines) && order.search_lines.length
      ? order.search_lines
      : String(order.search_text || "").split("||").filter(Boolean).map(text => ({ text, price: "" }));
    const lineHit = lines.some(ln => {
      const text = String(ln.text || "").toLowerCase();
      const textOk = !tokens.length || tokens.every(t => text.includes(String(t).toLowerCase()));
      return textOk && (!hasPrice || linePriceOk(ln.price));
    });
    if (partyHit && hasPrice) return lines.some(ln => linePriceOk(ln.price));
    if (partyHit) return true;
    return lineHit;
  }

  function creatorNames(row) {
    const raw = row && row.created_by;
    const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    return list.map(x => String(x || "").trim()).filter(Boolean);
  }

  function rowMatchesCreators(row) {
    if (!createdByPick.length) return true;
    const names = creatorNames(row).map(n => n.toLowerCase());
    return createdByPick.some(picked => names.includes(picked.toLowerCase()));
  }

  function toggleCreatedBy(name, on) {
    const key = String(name || "").trim();
    if (!key) return;
    if (on) {
      if (!createdByPick.some(n => n.toLowerCase() === key.toLowerCase())) createdByPick.push(key);
    } else {
      createdByPick = createdByPick.filter(n => n.toLowerCase() !== key.toLowerCase());
    }
    if (isDispatchBucket()) renderDispatchList();
    else renderList();
  }

  function createdByFilterHtml(rows) {
    const names = [];
    const seen = new Set();
    for (const row of rows || []) {
      for (const name of creatorNames(row)) {
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        names.push(name);
      }
    }
    for (const name of createdByPick) {
      if (!seen.has(name.toLowerCase())) names.push(name);
    }
    if (!seen.has("customer") && !createdByPick.some(n => n.toLowerCase() === "customer")) {
      names.push("Customer");
    }
    names.sort((a, b) => a.localeCompare(b));
    if (!names.length && !createdByPick.length) return "";
    const summary = createdByPick.length ? createdByPick.join(", ") : "Created by";
    const boxes = names.map(name => {
      const on = createdByPick.some(n => n.toLowerCase() === name.toLowerCase());
      return `<label style="display:flex;gap:8px;align-items:center;padding:4px 0;"><input type="checkbox" ${on ? "checked" : ""} onchange="CustomerOrders.toggleCreatedBy(this.value, this.checked)" value="${ctx.esc(name)}" /> ${ctx.esc(name)}</label>`;
    }).join("");
    return `<details style="position:relative;">
      <summary class="btn btn-secondary btn-sm" style="list-style:none;cursor:pointer;">${ctx.esc(summary)}</summary>
      <div style="position:absolute;z-index:20;background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:8px 12px;min-width:180px;box-shadow:0 8px 24px rgba(15,23,42,.12);">${boxes}</div>
    </details>`;
  }

  function filterHubOrders(list) {
    let rows = (list || []).filter(rowMatchesCreators);
    const tokens = hubSearch.trim() ? OrdersUI.partySearchTokens(hubSearch) : [];
    const hasPrice = currentBucket === "open" && (hubPriceMin !== "" || hubPriceMax !== "");
    if (currentBucket === "open" && (tokens.length || hasPrice)) {
      return sortHubOrders(rows.filter(o => confirmedOrderMatches(o, tokens, hasPrice)));
    }
    if (!hubSearch.trim()) {
      return sortHubOrders(rows);
    }
    // Hub rows only have customer_name — still token-match; rank by name starts-with
    const ranked = OrdersUI.filterAndRankParties(
      rows.map(o => ({
        ...o,
        business_name: o.customer_name || o.business_name || "",
      })),
      hubSearch,
    );
    if (currentBucket !== "billed") return sortHubOrders(ranked);
    const seen = new Set(ranked.map(o => o.customer_id));
    const billHits = rows.filter(o => {
      if (seen.has(o.customer_id)) return false;
      const bills = o.bills || [];
      return tokens.every(t => bills.some(b => billNumberMatches(b.bill_number, t))
        || (!/^\d+$/.test(t) && String(o.customer_name || "").toLowerCase().includes(t))
        || (!/^\d+$/.test(t) && String(o.city_name || "").toLowerCase().includes(t))
        || (/^\d+$/.test(t) && String(o.party_number ?? "") === t));
    });
    return sortHubOrders([...ranked, ...billHits]);
  }

  function billNumberMatches(billNumber, token) {
    const n = String(billNumber || "").toLowerCase();
    const t = String(token || "").toLowerCase();
    if (!n || !t) return false;
    if (/^\d+$/.test(t)) {
      const tail = n.match(/(\d+)$/);
      return !!(tail && tail[1] === t);
    }
    return n.includes(t);
  }

  function setHubSort(val) {
    hubSort = val === "oldest" ? "oldest" : "latest";
    syncHubChrome();
    if (isDispatchBucket()) renderDispatchList();
    else renderList();
  }

  function addonsUnderHtml(addons, qtyScale) {
    const list = Array.isArray(addons) ? addons : [];
    if (!list.length) return "";
    const scale = Number(qtyScale) > 0 ? Number(qtyScale) : 1;
    return `<div class="co-addons">${list.map(a => {
      const per = Number(a.quantity) || 1;
      const total = per * scale;
      const label = a.name || a.our_product_id || "Add-on";
      const price = Number(a.selling_price);
      const priceBit = price > 0 ? ` · ₹${price} × ${total} = ₹${price * total}` : "";
      return `<div class="co-addon-row">+ ${ctx.esc(a.our_product_id || "")} · ${ctx.esc(label)} × ${total}${priceBit}</div>`;
    }).join("")}</div>`;
  }

  function tileMarkings(o) {
    const fromApi = Array.isArray(o && o.markings) ? o.markings : [];
    const fromBills = (Array.isArray(o && o.bills) ? o.bills : []).map(b => b && b.narration).filter(Boolean);
    const extra = o && o.narration ? [o.narration] : [];
    const all = [];
    const seen = new Set();
    for (const raw of [...fromApi, ...fromBills, ...extra]) {
      String(raw || "").split(" · ").forEach(part => {
        const text = part.trim();
        if (!text) return;
        const key = text.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        all.push(text);
      });
    }
    return all.map(text => markingBanner(text)).join("");
  }

  function markHistoryHtml(rows) {
    if (!rows || !rows.length) return `<p style="margin:12px 0 0;font-size:13px;color:var(--muted);">No history yet.</p>`;
    return `<div style="margin-top:14px;">${rows.map(r => {
      const when = r.created_at ? new Date(r.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "";
      return `<div style="padding:8px 0;border-top:1px solid #e2e8f0;"><div style="font-size:12px;color:var(--muted);">${ctx.esc(r.actor_name || "Staff")}${when ? " · " + ctx.esc(when) : ""}</div><div>${ctx.esc(r.body || "(cleared)")}</div></div>`;
    }).join("")}</div>`;
  }

  async function openTileMark(_kind, customerId, billIds) {
    const cid = Number(customerId);
    const bills = String(billIds || "");
    const billList = bills.split(",").filter(Boolean).map(Number);
    let text = "";
    if (currentBucket === "dispatch" || billList.length === 1) {
      const parcel = (dispatchParcels || []).find(p => String(p.bill_id) === String(billList[0] || bills));
      if (parcel) text = parcel.marking || "";
      if (!text && billList.length === 1) {
        const row = (orders || []).find(o => Number(o.customer_id) === cid);
        const chip = ((row && row.bills) || []).find(b => Number(b.bill_id) === billList[0]);
        text = (chip && chip.narration) || "";
      }
    } else {
      const row = (orders || []).find(o => Number(o.customer_id) === cid);
      text = (row && row.marking) || "";
    }
    const kind = billList.length === 1 ? "bill" : "order";
    const subject = billList.length === 1 ? String(billList[0]) : String(cid);
    let rows = [];
    try { rows = await ctx.api(`/text-events?kind=${kind}&subject=${encodeURIComponent(subject)}`, {}, 0) || []; }
    catch (e) { rows = []; }
    markEdit = {
      kind: "marking",
      customerId: cid,
      billIds: billList.length === 1 ? billList : [],
      text: text || "",
      key: "marking:" + cid + ":" + bills,
    };
    ctx.openDetail?.(
      "Marking",
      `<textarea id="co-mark-box" class="input" rows="5" style="width:100%;background:#fee2e2;border:1px solid #dc2626;font-weight:800;color:#b91c1c;">${ctx.esc(text || "")}</textarea>
      <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;">
        <button type="button" class="btn btn-primary" onclick="CustomerOrders.saveTileMark(false)">Save</button>
        <button type="button" class="btn btn-danger" onclick="CustomerOrders.saveTileMark(true)">Delete</button>
        <button type="button" class="btn btn-secondary" onclick="App.closeDetail?.()">Cancel</button>
      </div>
      ${markHistoryHtml(rows)}`,
      "",
      "sm"
    );
    setTimeout(() => document.getElementById("co-mark-box")?.focus(), 30);
  }

  function cancelTileMark() {
    markEdit = null;
    App.closeDetail?.();
  }

  async function saveTileMark(remove) {
    if (!markEdit) return;
    const text = remove ? "" : (document.getElementById("co-mark-box")?.value || "");
    const target = markEdit;
    App.closeDetail?.();
    ctx.showLoading?.();
    try {
      await ctx.api(`/customer-orders/customer/${target.customerId}/marking`, {
        method: "PATCH",
        body: JSON.stringify({ kind: "marking", text, bill_ids: target.billIds || [] }),
      }, 0);
      markEdit = null;
      ctx.invalidateCache?.("/customer-orders");
      ctx.invalidateCache?.("/freight-agents");
      ctx.toast(remove ? "Marking deleted" : "Marking saved", "success");
      if (currentBucket === "dispatch") await loadDispatch();
      else await loadList(true);
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function onlyMark(text) {
    const parts = String(text || "").split("·").map(part => part.trim()).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : "";
  }

  function markStrip(text, customerId, billIds, label) {
    text = onlyMark(text);
    const bills = billIds || "";
    const box = "display:block;width:calc(100% - 28px);margin:8px 14px;padding:10px 12px;background:#fee2e2;border:1px solid #dc2626;border-radius:8px;font-weight:800;font-size:16px;color:#b91c1c;text-align:left;cursor:pointer;";
    const shown = label || (text ? `Marking: ${text}` : "Add marking");
    if (!text) {
      return `<button type="button" class="btn btn-secondary btn-sm" style="margin:8px 14px;" onclick="event.stopPropagation();CustomerOrders.openTileMark('marking',${customerId},'${bills}')">Add marking</button>`;
    }
    return `<button type="button" style="${box}" onclick="event.stopPropagation();CustomerOrders.openTileMark('marking',${customerId},'${bills}')">${ctx.esc(shown)}</button>`;
  }

  function tileMarkHtml(o) {
    const orderMark = markStrip((o && o.marking) || "", o.customer_id, "");
    const bills = (Array.isArray(o && o.bills) ? o.bills : [])
      .filter(b => b && b.narration && b.bill_id)
      .map(b => markStrip(b.narration, o.customer_id, String(b.bill_id), `Bill ${b.bill_number || b.bill_id}: ${onlyMark(b.narration)}`))
      .join("");
    return orderMark + bills;
  }

  function parcelMarkHtml(p) {
    return markStrip((p && p.marking) || "", p.customer_id, String(p.bill_id || ""));
  }

  function markingBanner(note) {
    const text = String(note || "").trim();
    if (!text) return "";
    const lower = text.toLowerCase();
    if (lower === "order placed by admin (phone)" || lower === "offline order") return "";
    return `<div style="margin-top:6px;padding:8px 10px;background:#fee2e2;border:1px solid #dc2626;border-radius:6px;font-weight:700;font-size:15px;color:#b91c1c;">Marking: ${ctx.esc(text)}</div>`;
  }

  function orderMarkingsBlock(orders) {
    const html = (orders || []).map(order => markingBanner(order && order.customer_notes)).join("");
    if (!html) return "";
    return `<div style="margin:0 0 12px;">${html}</div>`;
  }

  function orderMarkingForProduct(orders, productId) {
    const html = (orders || [])
      .filter(order => (order.lines || []).some(ln => Number(ln.catalog_product_id) === Number(productId)))
      .map(order => markingBanner(order.customer_notes))
      .join("");
    return html;
  }

  function calcNetFromDisc(rate, discPct) {
    const r = Number(rate);
    const d = Number(discPct);
    if (!Number.isFinite(r) || r <= 0) return "";
    if (!Number.isFinite(d) || d <= 0) return String(r);
    const net = r * (1 - Math.min(100, Math.max(0, d)) / 100);
    return (Math.round(net * 100) / 100).toString();
  }

  function calcDiscFromNet(rate, netRate) {
    const r = Number(rate);
    const n = Number(netRate);
    if (!Number.isFinite(r) || r <= 0 || !Number.isFinite(n) || n < 0) return "";
    if (n >= r) return "0";
    const pct = ((r - n) / r) * 100;
    return (Math.round(pct * 100) / 100).toString();
  }

  function fmtPrice(val) {
    if (val == null || val === "") return "—";
    const n = Number(val);
    if (Number.isNaN(n)) return ctx.esc(String(val));
    return "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  function thumb(_url) {
    return `<div class="vo-thumb vo-thumb-empty">—</div>`;
  }

  function setBucket(bucket) {
    // Stage only — do not flip Today/Past
    currentBucket = PAST_BUCKETS.includes(bucket) ? bucket : "open";
    hubExpandedCustomerId = null;
    hubExpandCache = {};
    hubSearch = "";
    syncHubChrome();
    loadList();
  }

