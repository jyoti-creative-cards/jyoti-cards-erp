// @slice 00-state
/** Finance — money hub (Due / Collect / Pay / Freight / …) */
const Finance = (() => {
  let ctx = {};
  let vendors = [];
  let customers = [];
  let needsActionLoadFailed = false;
  let expenses = [];
  let overview = null;
  let currentVendor = null;
  let currentCustomer = null;
  let apDetail = null;
  let arDetail = null;
  let apTab = "statement";
  let arTab = "statement";
  let arLedgerNewest = true;
  let arExpandAll = true;
  let arFromDate = "";
  let arToDate = "";
  let arDetailGen = 0;
  let arLineCache = { bills: {}, returns: {} };
  let expandedBillId = null;
  let freightAgents = [];
  let transportRows = [];
  let transportTotal = "0";
  let freightAgentId = null;
  let freightLedger = [];
  let routeCollections = [];
  let routeDetail = null;
  let routeCustomerDetail = null;
  let activeChip = "due";
  let hubMode = "needs_action";
  let browseSection = "ap";
  let reportTab = "revenue";
  let hubSearch = "";
  let showSettled = false;
  let realEntriesOnly = true;
  let includeAgentEntries = false;
  let expenseFilters = { from_date: "", to_date: "", category: "" };
  let journals = [];
  let journalHits = { from: [], to: [], line: [] };
  let journalTimer = null;
  let journalForm = null;
  let settleFile = null;
  let freightSettleFile = null;
  let freightPayMode = "settle"; // settle | advance | adjust | edit
  let freightEditId = null;
  let paymentModes = [];
  let chipCounts = { due: 0, ar: 0, ap: 0, freight: 0 };
  let dues = null; // from GET /finance/dues — single money API

  const CHART_LABELS = {
    revenue: "Cash in",
    expenses: "Expenses",
    ap_paid: "Paid vendors",
    cost: "Cash out",
    profit: "Net cash",
    net_cash: "Net cash",
  };

  const CHIP_SUB = {
    due: "Who needs money action",
    ar: "Money to collect from customers",
    ap: "Money to pay vendors",
    freight: "Freight agent dues",
    transport: "Transport company charges",
    expenses: "Rent, salary, misc",
    journal: "Move stock or record sample catalogues",
    routes: "Collect by route",
    reports: "Quick cash snapshot — full books under More → Reports",
  };

// @slice 01-init
  function init(context) { ctx = context; }

  function fmtPrice(val) {
    if (val == null || val === "") return "—";
    const n = Number(val);
    if (Number.isNaN(n)) return ctx.esc(String(val));
    const prefix = n < 0 ? "-₹" : "₹";
    return prefix + Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  let bookBalances = null;
  const BALANCE_RED = "color:#b91c1c;font-weight:800;font-size:13px;";

  function rememberBalances(data) {
    bookBalances = data ? Object.assign(data, { failed: false }) : { failed: true };
  }

  async function loadBookBalances() {
    try {
      rememberBalances(await ctx.api("/payment-modes/balances", {}, 0));
    } catch (e) {
      bookBalances = { failed: true };
    }
  }

  function accountBalanceText(modeId) {
    if (!modeId) return "";
    if (!bookBalances || bookBalances.failed) return "Balance could not be loaded";
    const row = (bookBalances.accounts || []).find(a => String(a.id) === String(modeId));
    return `Balance ${fmtPrice(row ? row.balance : "0")}`;
  }

  function subBalanceText(subId) {
    if (!subId) return "";
    if (!bookBalances || bookBalances.failed) return "Balance could not be loaded";
    const row = (bookBalances.categories || []).find(c => String(c.subhead_id) === String(subId));
    return `Balance ${fmtPrice(row ? row.balance : "0")}`;
  }

  function paintBookBalance(elId, text) {
    const el = document.getElementById(elId);
    if (!el) return;
    el.textContent = text;
    el.style.display = text ? "" : "none";
  }

  function paintPickedBalance(selectId, lineId) {
    paintBookBalance(lineId, accountBalanceText(document.getElementById(selectId)?.value || ""));
  }

  let paidFromChoices = null;

  function parsePaidFrom(value) {
    const raw = String(value || "");
    const cut = raw.indexOf(":");
    if (cut <= 0) return null;
    const kind = raw.slice(0, cut);
    const id = parseInt(raw.slice(cut + 1), 10);
    if (!["account", "customer", "vendor"].includes(kind) || !id) return null;
    return { kind, id };
  }

  function paidFromBucket(kind) {
    if (kind === "account") return "accounts";
    if (kind === "customer") return "customers";
    return "vendors";
  }

  function paidFromRow(value) {
    const parsed = parsePaidFrom(value);
    if (!parsed || !paidFromChoices) return null;
    return (paidFromChoices[paidFromBucket(parsed.kind)] || []).find(item => String(item.id) === String(parsed.id)) || null;
  }

  function paidFromName(value) {
    return paidFromRow(value)?.name || "";
  }

  function paidFromBalanceFromValue(value) {
    if (!parsePaidFrom(value)) return "";
    if (!paidFromChoices || paidFromChoices.failed) return "Balance could not be loaded";
    const row = paidFromRow(value);
    if (!row || row.balance == null || row.balance === "") return "Balance could not be loaded";
    return `Balance ${fmtPrice(row.balance)}`;
  }

  function paintPaidFromBalance(selectId, lineId) {
    const sel = document.getElementById(selectId);
    const value = sel?.value || "";
    if (!value) {
      paintBookBalance(lineId, "");
      return;
    }
    paintBookBalance(lineId, paidFromBalanceFromValue(value));
  }

  function filterPaidFrom(selectId, query) {
    const q = String(query || "").trim().toLowerCase();
    const sel = document.getElementById(selectId);
    if (!sel) return;
    for (const opt of sel.options) {
      if (!opt.value) {
        opt.hidden = false;
        continue;
      }
      opt.hidden = !!(q && !opt.textContent.toLowerCase().includes(q));
    }
  }

  function paidFromOption(kind, row, selected) {
    const value = `${kind}:${row.id}`;
    return `<option value="${value}" data-balance="${ctx.esc(String(row.balance))}"${selected === value ? " selected" : ""}>${ctx.esc(row.name)}</option>`;
  }

  function paidFromSelectHtml(selectId, lineId, excludeVendorId, selected) {
    if (!paidFromChoices || paidFromChoices.failed) {
      return `<p style="color:var(--danger);margin:0 0 12px;">Balance could not be loaded.</p>`;
    }
    const accounts = paidFromChoices.accounts || [];
    const customers = paidFromChoices.customers || [];
    const vendors = (paidFromChoices.vendors || []).filter(row => String(row.id) !== String(excludeVendorId || ""));
    const groups = [
      ["Accounts", "account", accounts],
      ["Customers", "customer", customers],
      ["Vendors", "vendor", vendors],
    ].filter(([, , rows]) => rows.length);
    if (!groups.length) return `<p style="font-size:13px;color:var(--muted);margin:0 0 12px;">Nothing to pay from yet.</p>`;
    return `<label class="label">Paid from</label>
      <input class="input" placeholder="Find account, customer, or vendor" style="margin-bottom:8px;" oninput="Finance.filterPaidFrom('${selectId}', this.value)" />
      <select class="input" id="${selectId}" style="margin-bottom:4px;width:100%;" onchange="Finance.paintPaidFromBalance('${selectId}','${lineId}')">
        <option value="">— Select —</option>
        ${groups.map(([label, kind, rows]) => `<optgroup label="${ctx.esc(label)}">${rows.map(row => paidFromOption(kind, row, selected)).join("")}</optgroup>`).join("")}
      </select>
      <p id="${lineId}" style="${BALANCE_RED}display:none;margin:0 0 12px;"></p>`;
  }

  async function loadPaidFromChoices() {
    try {
      paidFromChoices = await ctx.api("/payment-modes/paid-from", {}, 0) || { accounts: [], customers: [], vendors: [] };
      paidFromChoices.failed = false;
    } catch (e) {
      paidFromChoices = { failed: true, accounts: [], customers: [], vendors: [] };
      ctx.toast(e.message, "error");
    }
  }

  function paintSingleExpenseBalance() {
    paintBookBalance("exp-source-bal", accountBalanceText(document.getElementById("exp-source")?.value || ""));
    paintBookBalance("exp-sub-bal", subBalanceText(document.getElementById("exp-sub")?.value || ""));
  }

  function fmtPriceShort(val) {
    if (val == null || val === "") return "—";
    const n = Number(val);
    if (Number.isNaN(n)) return "—";
    const prefix = n < 0 ? "-₹" : "₹";
    return prefix + Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  const COLLECT_DATE_KEY = "jc_collect_date_lock";

  function collectDateState() {
    try {
      const raw = sessionStorage.getItem(COLLECT_DATE_KEY);
      if (!raw) return { locked: false, date: "" };
      const parsed = JSON.parse(raw);
      return { locked: !!parsed.locked, date: String(parsed.date || "") };
    } catch (_) {
      return { locked: false, date: "" };
    }
  }

  function saveCollectDateState(locked, date) {
    if (locked && date) sessionStorage.setItem(COLLECT_DATE_KEY, JSON.stringify({ locked: true, date }));
    else sessionStorage.removeItem(COLLECT_DATE_KEY);
  }

  function collectDateHtml(inputId) {
    const state = collectDateState();
    const locked = state.locked && !!state.date;
    const value = locked ? state.date : localToday();
    return `<div style="margin:0 0 14px;padding:10px 12px;border:2px solid #f59e0b;background:#fffbeb;border-radius:8px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
        <label class="label" style="margin:0;">Collection date</label>
        <label style="display:flex;align-items:center;gap:6px;font-size:13px;font-weight:700;cursor:pointer;">
          <input type="checkbox" id="${inputId}-lock" ${locked ? "checked" : ""} onchange="Finance.toggleCollectDateLock('${inputId}')" />
          Lock
        </label>
      </div>
      <input type="date" class="input" id="${inputId}" value="${ctx.esc(value)}" required oninput="Finance.onCollectDateInput('${inputId}')" onchange="Finance.onCollectDateInput('${inputId}')" />
      <p id="${inputId}-hint" style="margin:6px 0 0;font-size:12px;color:#92400e;">${locked ? "Locked. Every next payment keeps this date." : "Lock it to keep this date for the next payments."}</p>
    </div>`;
  }

  function toggleCollectDateLock(inputId) {
    const lock = document.getElementById(`${inputId}-lock`);
    const date = (document.getElementById(inputId)?.value || "").trim();
    if (lock?.checked && !date) {
      lock.checked = false;
      return ctx.toast("Pick a date, then lock it", "error");
    }
    saveCollectDateState(!!lock?.checked, date);
    const hint = document.getElementById(`${inputId}-hint`);
    if (hint) hint.textContent = lock?.checked
      ? "Locked. Every next payment keeps this date."
      : "Lock it to keep this date for the next payments.";
  }

  function onCollectDateInput(inputId) {
    const lock = document.getElementById(`${inputId}-lock`);
    const date = (document.getElementById(inputId)?.value || "").trim();
    if (lock?.checked) saveCollectDateState(true, date);
  }

  function rememberCollectDate(inputId) {
    const lock = document.getElementById(`${inputId}-lock`);
    const date = (document.getElementById(inputId)?.value || "").trim();
    if (lock?.checked && date) saveCollectDateState(true, date);
  }

  function localToday() {
    const n = new Date();
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
  }

  let saveBusy = false; // guard expense/payment PATCH double-click

  function fmtDocDate(d) {
    if (!d) return "—";
    if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) return ctx.fmtDay?.(d) || d;
    return ctx.fmtDate?.(d) || new Date(d).toLocaleString();
  }

  function docDateIso(d) {
    if (!d) return "";
    if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}/.test(d)) return d.slice(0, 10);
    const dt = new Date(d);
    if (Number.isNaN(dt.getTime())) return "";
    return dt.toISOString().slice(0, 10);
  }

  function matchSearch(label) {
    const q = hubSearch.trim().toLowerCase();
    if (!q) return true;
    return String(label || "").toLowerCase().includes(q);
  }

  /** Same fields as Vendors/Customers list search (name, alias, person, phone, city). */
  function matchParty(row, labelKey) {
    const tokens = OrdersUI.partySearchTokens(hubSearch);
    if (!tokens.length) return true;
    const party = {
      business_name: row?.business_name || row?.[labelKey] || "",
      city_name: row?.city_name || "",
      person_name: row?.person_name || "",
      alias: row?.alias || "",
      phone: row?.phone || "",
      secondary_phone: row?.secondary_phone || "",
      customer_label: row?.customer_label || "",
      vendor_label: row?.vendor_label || "",
    };
    return OrdersUI.partySearchRank(party, tokens) != null;
  }

  function rankParties(list, labelKey) {
    return OrdersUI.filterAndRankParties(
      (list || []).map(row => ({
        ...row,
        business_name: row.business_name || row[labelKey] || "",
      })),
      hubSearch,
    );
  }

  function barPct(part, whole) {
    const a = Math.max(0, Number(part) || 0);
    const b = Math.max(a, Number(whole) || 0);
    if (b <= 0) return 0;
    return Math.min(100, Math.round((a / b) * 100));
  }

  function hideAllPanels() {
    ["ap", "ar", "expenses", "journal", "freight", "transport", "routes", "reports"].forEach(k => {
      document.getElementById(`finance-panel-${k}`)?.classList.add("hidden");
    });
    document.getElementById("finance-freight-detail")?.classList.add("hidden");
    document.getElementById("finance-routes-detail")?.classList.add("hidden");
  }

  function refreshChipCounts() {
    const apN = vendors.filter(v => Number(v.outstanding) > 0).length;
    const arN = customers.filter(c => Number(c.outstanding) > 0).length;
    const frN = freightAgents.filter(a => Number(a.balance_due) > 0).length;
    chipCounts = { due: apN + arN + frN, ar: arN, ap: apN, freight: frN };
  }

  function renderHubChrome() {
    const prevSearch = document.getElementById("finance-hub-search");
    const caret = prevSearch && document.activeElement === prevSearch
      ? { start: prevSearch.selectionStart, end: prevSearch.selectionEnd }
      : null;

    const sub = document.getElementById("finance-hub-sub");
    if (sub) sub.textContent = CHIP_SUB[activeChip] || "Collect, pay, and track cash";

    const scopedArAp = !ctx.isAdmin?.() && (ctx.can?.("ar.read") || ctx.can?.("ap.read"));
    const allChips = [
      { id: "due", label: "To do", count: chipCounts.due || undefined },
      { id: "ar", label: "To collect", count: chipCounts.ar || undefined },
      { id: "ap", label: "To pay", count: chipCounts.ap || undefined },
      { id: "freight", label: "Freight", count: chipCounts.freight || undefined },
      { id: "transport", label: "Transport" },
      { id: "expenses", label: "Other spend" },
      { id: "journal", label: "Journal" },
      { id: "routes", label: "Routes" },
      { id: "reports", label: "Cash snapshot" },
    ];
    const items = scopedArAp
      ? allChips.filter(i =>
        (i.id === "ar" && ctx.can?.("ar.read")) || (i.id === "ap" && ctx.can?.("ap.read")))
      : allChips.filter(i => i.id !== "journal" || ctx.isAdmin?.());
    OrdersUI.actionChips({
      hostId: "finance-action-chips",
      active: activeChip,
      onclickFn: "Finance.setChip",
      items,
    });

    const needs = document.getElementById("finance-needs");
    if (needs) needs.classList.toggle("hidden", activeChip !== "due" && !multiExp && !vendorPay);

    const slot = document.getElementById("finance-search-slot");
    if (slot) {
      const ph = activeChip === "due" ? "Search parties…"
        : activeChip === "ap" ? "Search vendors…"
          : activeChip === "ar" ? "Search customers…"
            : activeChip === "freight" ? "Search agents…"
              : activeChip === "transport" ? "Search party or bill…"
              : activeChip === "routes" ? "Search routes…"
                : "Search…";
      const showSearch = ["due", "ap", "ar", "freight", "transport", "routes"].includes(activeChip);
      slot.innerHTML = showSearch
        ? OrdersUI.searchBar({
          id: "finance-hub-search",
          value: hubSearch,
          placeholder: ph,
          oninput: "Finance.setHubSearch(this.value)",
        })
        : "";
      slot.classList.toggle("hidden", !showSearch);
      if (caret && showSearch) {
        const el = document.getElementById("finance-hub-search");
        if (el) {
          el.focus();
          try { el.setSelectionRange(caret.start, caret.end); } catch (_) { /* ignore */ }
        }
      }
    }
  }

  let keepVendorPay = false;
  let keepMultiExp = false;

  function showHub() {
    if (!keepVendorPay) vendorPay = null;
    if (!keepMultiExp) multiExp = null;
    if (!ctx.isAdmin?.()) {
      if (ctx.can?.("ar.read") || ctx.can?.("ap.read")) { showArApHub(); return; }
      if (ctx.can?.("finance.write")) { showQuickEntry(); return; }
      ctx.toast?.("Finance is admin only", "error");
      ctx.showView?.("today");
      return;
    }
    document.getElementById("finance-hub")?.classList.remove("hidden");
    document.getElementById("finance-ap-detail")?.classList.add("hidden");
    document.getElementById("finance-ar-detail")?.classList.add("hidden");
    document.getElementById("finance-freight-detail")?.classList.add("hidden");
    document.getElementById("finance-routes-detail")?.classList.add("hidden");
    currentVendor = null;
    currentCustomer = null;
    apDetail = null;
    arDetail = null;
    freightAgentId = null;
    routeDetail = null;
    routeCustomerDetail = null;
    loadDuesSilent();
    loadOverviewSilent();
    setChip(activeChip || "due", true);
    App.updateGlobalBack?.();
  }

  /** Entry-only view for accountant-role staff — no totals, no reports, no ledgers. */
  function showQuickEntry() {
    document.getElementById("finance-hub")?.classList.remove("hidden");
    document.getElementById("finance-ap-detail")?.classList.add("hidden");
    document.getElementById("finance-ar-detail")?.classList.add("hidden");
    document.getElementById("finance-freight-detail")?.classList.add("hidden");
    document.getElementById("finance-routes-detail")?.classList.add("hidden");
    hideAllPanels();
    const sub = document.getElementById("finance-hub-sub");
    if (sub) sub.textContent = "Record entries — figures & reports are owner-only";
    const strip = document.getElementById("finance-hub-strip");
    if (strip) strip.innerHTML = "";
    const chips = document.getElementById("finance-action-chips");
    if (chips) chips.innerHTML = "";
    const search = document.getElementById("finance-search-slot");
    if (search) search.innerHTML = "";
    const needs = document.getElementById("finance-needs");
    if (needs) needs.innerHTML = `
      <div class="card" style="padding:20px;max-width:440px;display:grid;gap:10px;">
        <h3 style="margin:0 0 4px;">Quick entry</h3>
        <p style="margin:0 0 10px;font-size:13px;color:var(--muted);">Record a transaction below. Running balances, dues, and reports aren't shown here — check with the owner if unsure of an amount.</p>
        <button class="btn btn-primary" onclick="Finance.quickVendorPayment()">Record vendor payment</button>
        <button class="btn btn-primary" onclick="Finance.quickCustomerPayment()">Record customer payment</button>
        <button class="btn btn-primary" onclick="Finance.quickAddExpense()">+ Add expense</button>
        <button class="btn btn-primary" onclick="Finance.quickMultipleExpenses()">Multiple expenses</button>
      </div>`;
    App.updateGlobalBack?.();
  }

  /** AR/AP-scoped view — full ledgers, outstanding & payments for AR/AP only. No P&L, revenue, freight or reports. */
  function showArApHub() {
    document.getElementById("finance-hub")?.classList.remove("hidden");
    document.getElementById("finance-ap-detail")?.classList.add("hidden");
    document.getElementById("finance-ar-detail")?.classList.add("hidden");
    document.getElementById("finance-freight-detail")?.classList.add("hidden");
    document.getElementById("finance-routes-detail")?.classList.add("hidden");
    currentVendor = null;
    currentCustomer = null;
    apDetail = null;
    arDetail = null;
    const strip = document.getElementById("finance-hub-strip");
    if (strip) strip.innerHTML = "";
    const startChip = ctx.can?.("ar.read") ? "ar" : "ap";
    setChip(startChip, true);
    App.updateGlobalBack?.();
  }

  function partyWithCity(row) {
    if (!row) return "—";
    const name = row.business_name || "";
    const city = row.city_name || "";
    if (name && city && !String(name).includes(city)) return `${name} — ${city}`;
    return name || "—";
  }

  function openQuickEntry() {
    ctx.openDetail?.("Quick entry", `
      <div style="display:grid;gap:10px;">
        <p style="margin:0 0 4px;font-size:13px;color:var(--muted);">Record a payment or an expense without opening the party first.</p>
        <button class="btn btn-primary" onclick="App.closeDetail();Finance.quickVendorPayment()">Record vendor payment</button>
        <button class="btn btn-primary" onclick="App.closeDetail();Finance.quickCustomerPayment()">Record customer payment</button>
        <button class="btn btn-primary" onclick="App.closeDetail();Finance.quickAddExpense()">+ Add expense</button>
        <button class="btn btn-primary" onclick="App.closeDetail();Finance.quickMultipleExpenses()">Multiple expenses</button>
      </div>`,
      `<button class="btn btn-secondary" style="flex:1;" onclick="App.closeDetail()">Close</button>`,
      "sm");
  }

  async function _pickQuickParty(resource, noun) {
    const q = prompt(`Search ${noun} by name or phone:`);
    if (q == null || !q.trim()) return null;
    let rows;
    try {
      // /quick-search (not the full /vendors or /customers list) — the documented
      // finance.write-only "entry-only accountant" role has no vendors.read/
      // customers.read, and the full list endpoints both leak outstanding-balance/
      // cost fields that role is explicitly meant not to see. quick-search accepts
      // finance.write alone and returns only id/business_name/city_name.
      rows = await ctx.api(`/${resource}/quick-search?q=${encodeURIComponent(q.trim())}`, {}, 0);
    } catch (e) { ctx.toast(e.message, "error"); return null; }
    if (resource === "customers") {
      let agents = [];
      try {
        agents = await ctx.api(`/commission-agents/quick-search?q=${encodeURIComponent(q.trim())}`, {}, 0) || [];
      } catch (_) { agents = []; }
      const agentRows = agents.map(a => ({ id: a.id, business_name: a.name, city_name: "", kind: "agent" }));
      const partyRows = (rows || []).map(r => ({ ...r, kind: "customer" }));
      if (agentRows.length === 1) return agentRows[0];
      rows = agentRows.concat(partyRows);
    }
    if (!rows || !rows.length) { ctx.toast("No match found", "error"); return null; }
    if (rows.length === 1) return rows[0];
    const listing = rows.slice(0, 8).map((r, i) => `${i + 1}. ${r.business_name}${r.kind === "agent" ? " — Agent" : ""}${r.city_name ? " — " + r.city_name : ""}`).join("\n");
    const pick = prompt(`Multiple matches — enter the number:\n${listing}`);
    const idx = parseInt(String(pick || "").trim(), 10) - 1;
    if (!Number.isFinite(idx) || idx < 0 || idx >= rows.length) return null;
    return rows[idx];
  }

  async function postPayment(path, body) {
    try {
      return await ctx.api(path, { method: "POST", body: JSON.stringify(body) });
    } catch (e) {
      if (!(e.status === 409 && e.detail && e.detail.matches)) throw e;
      const lines = e.detail.matches.map(m => `₹${m.total} · ${m.mode || "—"} · ${m.date || ""}`).join("\n");
      if (!window.confirm(`This could be a duplicate payment.\nSame party, same amount, same date.\n\n${lines}\n\nSave it anyway?`)) {
        const cancel = new Error("Not saved");
        cancel.cancelled = true;
        throw cancel;
      }
      return ctx.api(path, { method: "POST", body: JSON.stringify({ ...body, confirm_duplicate: true }) });
    }
  }

  let vendorPay = null;
  let vendorPayHits = [];
  let vendorPayTimer = null;

  function showVendorPayScreen() {
    ctx.closeDetail?.();
    ctx.showView?.("money");
    document.getElementById("finance-hub")?.classList.remove("hidden");
    document.getElementById("finance-ap-detail")?.classList.add("hidden");
    document.getElementById("finance-ar-detail")?.classList.add("hidden");
    hideAllPanels();
  }

  function readVendorPayFields() {
    return {
      date: document.getElementById("vp-date")?.value || "",
      amount: document.getElementById("vp-amount")?.value || "",
      modeId: document.getElementById("vp-mode")?.value || "",
      ref: document.getElementById("vp-ref")?.value || "",
      note: document.getElementById("vp-note")?.value || "",
    };
  }

  function renderVendorPayForm() {
    const host = document.getElementById("finance-needs");
    if (!host || !vendorPay) return;
    host.classList.remove("hidden");
    const picked = vendorPay.vendor;
    const vendorBlock = picked
      ? `<div class="review-block" style="margin-bottom:12px;">${ctx.reviewRow("Vendor", partyWithCity(picked))}</div>
         <button type="button" class="btn btn-secondary" style="margin-bottom:12px;" onclick="Finance.clearVendorPay()">Change vendor</button>`
      : `<label class="label">Vendor</label>
         <input id="vp-q" class="input" placeholder="Name or phone" oninput="Finance.onVendorPaySearch(this.value)" style="margin-bottom:8px;" />
         <div id="vp-hits"></div>`;
    const modeBlock = paidFromSelectHtml("vp-mode", "vp-bal", picked?.id, vendorPay.modeId);
    host.innerHTML = `
      <div class="card" style="padding:20px;max-width:480px;">
        <h3 style="margin:0 0 12px;">Record vendor payment</h3>
        ${vendorBlock}
        <label class="label">Date</label>
        <input type="date" class="input" id="vp-date" value="${ctx.esc(vendorPay.date)}" style="margin-bottom:12px;" />
        <label class="label">Amount (₹)</label>
        <input type="number" step="0.01" class="input" id="vp-amount" value="${ctx.esc(vendorPay.amount)}" style="margin-bottom:12px;" />
        ${modeBlock}
        <label class="label">Reference</label>
        <input class="input" id="vp-ref" value="${ctx.esc(vendorPay.ref)}" placeholder="Cheque no. / UTR / slip no." style="margin-bottom:12px;" />
        <label class="label">Note (optional)</label>
        <input class="input" id="vp-note" value="${ctx.esc(vendorPay.note)}" style="margin-bottom:16px;" />
        <button type="button" class="btn btn-primary" onclick="Finance.reviewVendorPay()">Review</button>
      </div>`;
    host.scrollIntoView?.({ block: "start" });
    paintPaidFromBalance("vp-mode", "vp-bal");
  }

  async function quickVendorPayment() {
    keepVendorPay = true;
    showVendorPayScreen();
    keepVendorPay = false;
    vendorPay = { vendor: null, date: todayIstInput(), amount: "", modeId: "", ref: "", note: "", modeName: "" };
    vendorPayHits = [];
    await loadPaidFromChoices();
    renderVendorPayForm();
  }

  function clearVendorPay() {
    if (!vendorPay) return;
    Object.assign(vendorPay, readVendorPayFields());
    vendorPay.vendor = null;
    renderVendorPayForm();
  }

  function onVendorPaySearch(val) {
    const box = document.getElementById("vp-hits");
    if (!box) return;
    const q = String(val || "").trim();
    clearTimeout(vendorPayTimer);
    if (!q) { box.innerHTML = ""; vendorPayHits = []; return; }
    vendorPayTimer = setTimeout(async () => {
      try {
        const rows = await ctx.api(`/vendors/quick-search?q=${encodeURIComponent(q)}`, {}, 0) || [];
        if ((document.getElementById("vp-q")?.value || "").trim() !== q) return;
        vendorPayHits = rows.slice(0, 8);
        box.innerHTML = vendorPayHits.map(r =>
          `<button type="button" class="btn btn-secondary" style="display:block;width:100%;text-align:left;margin-top:6px;" onclick="Finance.pickVendorPay(${r.id})">${ctx.esc(partyWithCity(r))}</button>`
        ).join("") || `<p style="color:var(--muted);">No match</p>`;
      } catch (e) { box.innerHTML = `<p style="color:var(--danger);">${ctx.esc(e.message)}</p>`; }
    }, 250);
  }

  function pickVendorPay(id) {
    const hit = vendorPayHits.find(r => Number(r.id) === Number(id));
    if (!hit || !vendorPay) return;
    Object.assign(vendorPay, readVendorPayFields());
    const pickedFrom = parsePaidFrom(vendorPay.modeId);
    if (pickedFrom && pickedFrom.kind === "vendor" && Number(pickedFrom.id) === Number(hit.id)) vendorPay.modeId = "";
    vendorPay.vendor = hit;
    renderVendorPayForm();
  }

  function reviewVendorPay() {
    if (!vendorPay) return;
    if (paidFromChoices?.failed) return ctx.toast("Balance could not be loaded", "error");
    const fields = readVendorPayFields();
    Object.assign(vendorPay, fields);
    if (!vendorPay.vendor) return ctx.toast("Select a vendor", "error");
    if (!fields.date) return ctx.toast("Pick the date", "error");
    const amount = Number(fields.amount);
    if (!Number.isFinite(amount) || amount <= 0) return ctx.toast("Enter a valid amount", "error");
    if (!parsePaidFrom(fields.modeId)) return ctx.toast("Choose paid from", "error");
    if (!String(fields.ref || "").trim()) return ctx.toast("Reference required", "error");
    vendorPay.modeName = paidFromName(fields.modeId);
    vendorPay.amountNumber = amount;
    const host = document.getElementById("finance-needs");
    if (!host) return;
    host.innerHTML = `
      <div class="card" style="padding:20px;max-width:480px;">
        <h3 style="margin:0 0 12px;">Check payment</h3>
        <div class="review-block">
          ${ctx.reviewRow("Vendor", partyWithCity(vendorPay.vendor))}
          ${ctx.reviewRow("Date", fmtDocDate(fields.date))}
          ${ctx.reviewRow("Amount", fmtPrice(amount))}
          ${ctx.reviewRow("Paid from", vendorPay.modeName || "—")}
          ${paidFromBalanceFromValue(vendorPay.modeId) ? `<p style="${BALANCE_RED}margin:4px 0;">${ctx.esc(paidFromBalanceFromValue(vendorPay.modeId))}</p>` : ""}
          ${ctx.reviewRow("Reference", fields.ref.trim())}
          ${ctx.reviewRow("Note", fields.note.trim() || "—")}
        </div>
        <div style="display:flex;gap:8px;margin-top:16px;">
          <button type="button" class="btn btn-secondary" style="flex:1;" onclick="Finance.backVendorPay()">Back</button>
          <button type="button" class="btn btn-primary" style="flex:1;" onclick="Finance.submitVendorPay()">Submit</button>
        </div>
      </div>`;
  }

  function backVendorPay() {
    renderVendorPayForm();
  }

  async function submitVendorPay() {
    const pay = vendorPay;
    if (!pay?.vendor) return;
    const ref = String(pay.ref || "").trim();
    const comment = String(pay.note || "").trim();
    const picked = parsePaidFrom(pay.modeId);
    if (!picked) return ctx.toast("Choose paid from", "error");
    const payload = {
      payment_ref: ref,
      paid_from_kind: picked.kind,
      paid_from_id: picked.id,
      amount: pay.amountNumber,
      value_date: pay.date || undefined,
      comment: comment || undefined,
    };
    if (picked.kind === "account") payload.payment_mode_id = picked.id;
    ctx.showLoading?.();
    try {
      const res = await postPayment(`/accounts-payable/vendor/${pay.vendor.id}/record-payment`, payload);
      ctx.toast(res.message || "Payment recorded", "success");
      showPaymentDone({
        title: "Paid",
        party: partyWithCity(pay.vendor),
        amount: pay.amountNumber,
        receipt: ref || (res.id ? `#${res.id}` : ""),
        comment,
        mode: res.payment_mode || pay.modeName,
        modeLabel: "Paid from",
        againFn: "Finance.quickVendorPayment()",
      });
    } catch (e) { if (!e.cancelled) ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  let quickPayCustomer = null;
  let quickPayModes = [];

  async function quickCustomerPayment() {
    const customer = await _pickQuickParty("customers", "customer");
    if (!customer) return;
    quickPayCustomer = customer;
    let paymentModesLoadFailed = false;
    try {
      quickPayModes = await ctx.api("/payment-modes?active_only=true", {}, 0) || [];
      await loadBookBalances();
    } catch (e) {
      quickPayModes = [];
      paymentModesLoadFailed = true;
      ctx.toast(e.message, "error");
    }
    const modeOpts = paymentModesLoadFailed
      ? `<p style="font-size:13px;color:var(--danger);margin:0 0 12px;">Couldn't load payment modes. You can still collect; you'll be asked for a mode if one is required.</p>`
      : quickPayModes.length
      ? `<label class="label">Payment mode</label>
        <select class="input" id="quick-pay-mode" style="margin-bottom:4px;width:100%;" onchange="Finance.paintPickedBalance('quick-pay-mode','quick-pay-bal')">
          <option value="">— Select mode —</option>
          ${quickPayModes.map(m => `<option value="${m.id}">${ctx.esc(m.name)}</option>`).join("")}
        </select>
        <p id="quick-pay-bal" style="${BALANCE_RED}display:none;margin:0 0 12px;"></p>`
      : "";
    document.getElementById("quick-pay-body").innerHTML = `
      <div class="review-block" style="margin-bottom:16px;">
        ${ctx.reviewRow(customer.kind === "agent" ? "Agent" : "Party", customer.kind === "agent" ? `${customer.business_name} · Agent` : partyWithCity(customer))}
      </div>
      ${collectDateHtml("quick-pay-date")}
      ${modeOpts}
      <label class="label">Amount (₹)</label>
      <input type="number" step="0.01" class="input" id="quick-pay-amount" placeholder="Enter amount" style="margin-bottom:8px;" />
      <p style="font-size:12px;color:var(--muted);margin:0 0 12px;">More than they owe, or a payment when nothing is due, is saved as credit.</p>
      <label class="label">Payment reference (optional)</label>
      <input class="input" id="quick-pay-ref" style="margin-bottom:12px;" placeholder="UTR, cheque #…" />
      <label class="label">Comment (optional)</label>
      <input class="input" id="quick-pay-comment" />`;
    document.getElementById("quick-pay-modal")?.classList.remove("hidden");
  }

  function closeQuickPay() {
    document.getElementById("quick-pay-modal")?.classList.add("hidden");
    quickPayCustomer = null;
  }

  async function submitQuickPay() {
    const customer = quickPayCustomer;
    if (!customer) return;
    const amount = parseFloat(document.getElementById("quick-pay-amount")?.value || "0");
    const valueDate = (document.getElementById("quick-pay-date")?.value || "").trim();
    const ref = (document.getElementById("quick-pay-ref")?.value || "").trim();
    const comment = (document.getElementById("quick-pay-comment")?.value || "").trim();
    const modeRaw = document.getElementById("quick-pay-mode")?.value || "";
    const paymentModeId = modeRaw ? parseInt(modeRaw, 10) : null;
    if (quickPayModes.length && !paymentModeId) return ctx.toast("Select the account", "error");
    if (!amount || amount <= 0) return ctx.toast("Enter a valid amount", "error");
    if (!valueDate) return ctx.toast("Enter collection date", "error");
    rememberCollectDate("quick-pay-date");
    ctx.showLoading?.();
    try {
      if (customer.kind === "agent") {
        const note = [ref, comment].filter(Boolean).join(" · ");
        await ctx.api(`/commission-agents/${customer.id}/payments`, {
          method: "POST",
          body: JSON.stringify({
            amount: String(amount),
            note: note || null,
            paid_on: valueDate,
            payment_mode_id: paymentModeId,
          }),
        });
        closeQuickPay();
        ctx.toast("Payment recorded on the agent", "success");
        showPaymentDone({
          title: "Collected",
          party: `${customer.business_name} · Agent`,
          amount,
          valueDate,
          receipt: ref,
          comment,
          mode: quickPayModes.find(m => m.id === paymentModeId)?.name || "Agent",
          againFn: "Finance.quickCustomerPayment()",
        });
        return;
      }
      const res = await postPayment(`/accounts-receivable/customer/${customer.id}/record-payment`, {
        payment_ref: ref || undefined,
        payment_mode_id: paymentModeId || undefined,
        amount,
        comment: comment || undefined,
        value_date: valueDate,
      });
      closeQuickPay();
      ctx.toast(res.message || "Payment recorded", "success");
      const modeName = quickPayModes.find(m => m.id === paymentModeId)?.name || res.payment_mode || "";
      showPaymentDone({
        title: "Collected",
        party: partyWithCity(customer),
        amount,
        valueDate,
        receipt: ref || (res.id ? `#${res.id}` : res.payment_ref || ""),
        comment,
        mode: modeName,
        againFn: "Finance.quickCustomerPayment()",
      });
    } catch (e) { if (!e.cancelled) ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function quickAddExpense() {
    openExpenseForm();
  }

  /* —— Multiple expenses (one date, one paid-from, a subcategory on each row) —— */
  let multiExp = null;
  let multiExpSeq = 0;
  let multiExpSubOverlay = null;
  let multiExpHeadOverlay = null;
  let expNewHeadPosting = false;
  let expNewSubPosting = false;

  function multiExpToday() {
    // Calendar day in India, not the UTC day.
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date());
  }

  function multiExpNewLine() {
    return { id: ++multiExpSeq, subId: "", amount: "", note: "" };
  }

  function multiExpNewSet() {
    return { id: ++multiExpSeq, sourceId: "", lines: [multiExpNewLine()] };
  }

  function multiExpHost() {
    const host = document.getElementById("finance-needs");
    if (host) host.classList.remove("hidden");
    return host;
  }

  function multiExpIsKept(l) {
    return String(l.amount || "").trim() !== "";
  }

  function multiExpLineTouched(l) {
    return !!l.subId || String(l.amount || "").trim() !== "" || String(l.note || "").trim() !== "";
  }

  function multiExpSetUntouched(s) {
    if (s.sourceId) return false;
    return s.lines.every(l => !multiExpLineTouched(l));
  }

  function multiExpSyncForm() {
    if (!multiExp || multiExp.stage !== "form") return;
    const date = document.getElementById("es-date");
    if (date) multiExp.date = date.value || "";
    multiExp.sets.forEach(s => {
      const src = document.getElementById(`es-src-${s.id}`);
      if (src) s.sourceId = src.value;
      s.lines.forEach(l => {
        const sub = document.getElementById(`el-sub-${l.id}`);
        const amt = document.getElementById(`el-amt-${l.id}`);
        const note = document.getElementById(`el-note-${l.id}`);
        if (sub) {
          const exact = multiExpSubByLabel(sub.value);
          if (exact) l.subId = String(exact.id);
          else if (multiExpNorm(sub.value) !== multiExpNorm(multiExpSubLabel(l.subId))) l.subId = "";
        }
        if (amt) l.amount = amt.value;
        if (note) l.note = note.value;
      });
    });
  }

  function multiExpNorm(v) {
    return String(v || "").trim().toLowerCase();
  }

  function multiExpApplyHeads(heads) {
    if (!multiExp) return;
    multiExp.heads = (Array.isArray(heads) ? heads : []).map(h => ({ id: h.id, name: h.name }));
    const subs = [];
    (Array.isArray(heads) ? heads : []).forEach(h => (h.subheads || []).forEach(s => {
      subs.push({ id: s.id, name: s.name, headId: h.id, headName: h.name });
    }));
    subs.sort((a, b) => `${a.name} — ${a.headName}`.localeCompare(`${b.name} — ${b.headName}`));
    multiExp.subs = subs;
  }

  async function multiExpReloadHeads() {
    const heads = await ctx.api("/expenses/heads", {}, 0);
    multiExpApplyHeads(Array.isArray(heads) ? heads : []);
  }

  function multiExpHeadOptions(selectedId) {
    return `<option value="">— Main category —</option>` + multiExp.heads.map(h =>
      `<option value="${h.id}"${String(selectedId) === String(h.id) ? " selected" : ""}>${ctx.esc(h.name)}</option>`).join("");
  }

  function multiExpSubMatches(headId, name) {
    const q = multiExpNorm(name);
    return multiExp.subs.filter(s => String(s.headId) === String(headId) && (!q || multiExpNorm(s.name).includes(q)));
  }

  function multiExpExactHead(name) {
    const q = multiExpNorm(name);
    return multiExp.heads.find(h => multiExpNorm(h.name) === q) || null;
  }

  function multiExpExactSub(headId, name) {
    const q = multiExpNorm(name);
    return multiExp.subs.find(s => String(s.headId) === String(headId) && multiExpNorm(s.name) === q) || null;
  }

  function multiExpTargetLine(s) {
    return s.lines.find(l => !l.subId) || s.lines[s.lines.length - 1] || null;
  }

  function closeCreateHead() {
    if (!multiExpHeadOverlay) return;
    multiExpHeadOverlay.remove();
    multiExpHeadOverlay = null;
  }

  function closeAddSubcategory() {
    if (!multiExpSubOverlay) return;
    multiExpSubOverlay.remove();
    multiExpSubOverlay = null;
  }

  function multiExpSourceName(id) {
    return multiExp.sources.find(s => String(s.id) === String(id))?.name || "";
  }

  function multiExpSub(id) {
    return multiExp.subs.find(s => String(s.id) === String(id)) || null;
  }

  function multiExpSubLabel(id) {
    const sub = multiExpSub(id);
    return sub ? `${sub.name} — ${sub.headName}` : "";
  }

  function multiExpSubName(id) {
    return multiExpSub(id)?.name || "";
  }

  function multiExpHeadName(id) {
    return multiExpSub(id)?.headName || "";
  }

  function multiExpAmountPaise(v) {
    const n = Number(String(v == null ? "" : v).trim());
    return Number.isFinite(n) ? Math.round(n * 100) : 0;
  }

  function multiExpLinePaiseForTotal(l) {
    const amt = document.getElementById(`el-amt-${l.id}`);
    return multiExpAmountPaise(amt ? amt.value : l.amount);
  }

  function multiExpTotalPaise(lines) {
    return lines.reduce((t, l) => t + multiExpAmountPaise(l.amount), 0);
  }

  let multiExpSuggestAt = 0;

  function multiExpSubByLabel(text) {
    const q = multiExpNorm(text);
    if (!q || !multiExp) return null;
    return multiExp.subs.find(s => multiExpNorm(`${s.name} — ${s.headName}`) === q) || null;
  }

  function multiExpSubHits(line, typed) {
    const selected = line?.subId && multiExpNorm(typed) === multiExpNorm(multiExpSubLabel(line.subId));
    const q = selected ? "" : multiExpNorm(typed);
    if (!q) return multiExp.subs.slice();
    return multiExp.subs.filter(s => {
      const label = multiExpNorm(`${s.name} — ${s.headName}`);
      return multiExpNorm(s.name).includes(q) || multiExpNorm(s.headName).includes(q) || label.includes(q);
    });
  }

  function multiExpLineHtml(s, l, showLabels) {
    const enter = `onkeydown="if(event.key==='Enter'){event.preventDefault();Finance.enterExpenseLine(${s.id},${l.id});}"`;
    const label = (text) => showLabels ? `<label class="label">${text}</label>` : "";
    return `
      <div>
        <div style="display:grid;grid-template-columns:minmax(0,1.5fr) 120px minmax(0,1fr) auto;gap:8px;align-items:end;">
          <div>
            ${label("Subcategory")}
            <div style="position:relative;">
              <input class="input" id="el-sub-${l.id}" style="width:100%;" autocomplete="off" placeholder="Type subcategory" value="${ctx.esc(multiExpSubLabel(l.subId))}" oninput="Finance.onExpenseSubInput(${s.id},${l.id})" onfocus="Finance.onExpenseSubFocus(${s.id},${l.id})" onkeydown="Finance.onExpenseSubKey(event,${s.id},${l.id})" onblur="Finance.onExpenseSubBlur(${l.id})" />
              <div id="el-sub-list-${l.id}" style="display:none;position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:30;background:var(--card-bg,#fff);border:1px solid var(--border,#e2e2e2);border-radius:8px;max-height:220px;overflow:auto;box-shadow:0 8px 24px rgba(15,23,42,.12);"></div>
            </div>
          </div>
          <div>
            ${label("Amount")}
            <input type="number" step="0.01" min="0" class="input" id="el-amt-${l.id}" value="${ctx.esc(l.amount)}" oninput="Finance.paintExpenseSetTotal(${s.id})" ${enter} />
          </div>
          <div>
            ${label("Note")}
            <input class="input" id="el-note-${l.id}" maxlength="255" placeholder="Optional" value="${ctx.esc(l.note)}" ${enter} />
          </div>
          <div style="padding-bottom:1px;"><button type="button" class="btn btn-secondary btn-sm" onclick="Finance.removeExpenseLine(${s.id},${l.id})">Remove</button></div>
        </div>
        <p id="el-sub-bal-${l.id}" style="${BALANCE_RED}display:none;margin:4px 0 0;"></p>
      </div>`;
  }

  function multiExpSetHtml(s) {
    const srcOpts = `<option value="">— Paid from —</option>` + multiExp.sources.map(o =>
      `<option value="${o.id}"${String(s.sourceId) === String(o.id) ? " selected" : ""}>${ctx.esc(o.name)}</option>`).join("");
    return `
      <div style="display:grid;gap:8px;margin-bottom:12px;">
        <label class="label">Paid from</label>
        <select class="input" id="es-src-${s.id}" style="width:100%;" onchange="Finance.paintExpenseSetBalance(${s.id})">${srcOpts}</select>
        <p id="es-src-bal-${s.id}" style="${BALANCE_RED}display:none;margin:0;"></p>
        <div><button type="button" class="btn btn-secondary btn-sm" onclick="Finance.openAddSubcategory(${s.id})">Add subcategory</button></div>
        ${s.lines.map((l, i) => multiExpLineHtml(s, l, i === 0)).join("")}
        <div style="font-weight:600;" id="es-total-${s.id}"></div>
      </div>`;
  }

  function paintExpenseSetTotal(setId) {
    if (!multiExp) return;
    const s = multiExp.sets.find(x => x.id === Number(setId));
    if (!s) return;
    const paise = s.lines.reduce((t, l) => t + multiExpLinePaiseForTotal(l), 0);
    const el = document.getElementById(`es-total-${setId}`);
    if (el) el.textContent = `Total ${fmtPrice(paise / 100)}`;
  }

  function paintExpenseSetBalance(setId) {
    const s = multiExp?.sets.find(x => x.id === Number(setId));
    paintBookBalance(`es-src-bal-${setId}`, accountBalanceText(document.getElementById(`es-src-${setId}`)?.value || ""));
    if (!s) return;
    s.lines.forEach(l => {
      paintBookBalance(`el-sub-bal-${l.id}`, subBalanceText(l.subId || ""));
    });
  }

  function renderMultiExpForm(focusLineId) {
    const host = multiExpHost();
    if (!host || !multiExp) return;
    multiExp.stage = "form";
    host.innerHTML = `
      <div class="card" style="padding:20px;max-width:640px;">
        <h3 style="margin:0 0 12px;">Multiple expenses</h3>
        <label class="label">Date</label>
        <input type="date" class="input" id="es-date" value="${ctx.esc(multiExp.date || "")}" />
        ${multiExp.sets.map(s => multiExpSetHtml(s)).join("")}
        <div style="display:flex;gap:8px;margin-top:16px;">
          <button type="button" class="btn btn-primary" style="flex:1;" onclick="Finance.reviewMultipleExpenses()">Save expense</button>
        </div>
      </div>`;
    multiExp.sets.forEach(s => { paintExpenseSetBalance(s.id); paintExpenseSetTotal(s.id); });
    if (focusLineId) document.getElementById(`el-sub-${focusLineId}`)?.focus();
    else host.scrollIntoView?.({ block: "start" });
  }

  function paintHeadMatches() {
    const box = document.getElementById("exp-new-head-matches");
    const input = document.getElementById("exp-new-head");
    if (!box || !input || !multiExp) return;
    const q = multiExpNorm(input.value);
    const hits = multiExp.heads.filter(h => !q || multiExpNorm(h.name).includes(q));
    box.innerHTML = hits.map(h => `<button type="button" class="btn btn-secondary btn-sm" style="justify-self:start;" onclick="Finance.pickHeadName(${Number(h.id)})">${ctx.esc(h.name)}</button>`).join("");
  }

  function paintSubMatches() {
    const box = document.getElementById("exp-new-sub-matches");
    const input = document.getElementById("exp-new-sub");
    const head = document.getElementById("exp-new-sub-head");
    if (!box || !input || !head || !multiExp) return;
    const hits = head.value ? multiExpSubMatches(head.value, input.value) : [];
    box.innerHTML = hits.map(s => `<button type="button" class="btn btn-secondary btn-sm" style="justify-self:start;" onclick="Finance.pickSubName(${Number(s.id)})">${ctx.esc(s.name)}</button>`).join("");
  }

  function openAddSubcategory(setId) {
    if (!multiExp || multiExp.stage !== "form") return;
    multiExpSyncForm();
    closeCreateHead();
    closeAddSubcategory();
    const s = multiExp.sets.find(x => x.id === Number(setId));
    const line = s && multiExpTargetLine(s);
    if (!s || !line) return;
    const selectedHeadId = multiExpSub(line.subId)?.headId || "";
    multiExpSubOverlay = document.createElement("div");
    multiExpSubOverlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:16px;z-index:3000;";
    multiExpSubOverlay.dataset.setId = String(setId);
    multiExpSubOverlay.dataset.lineId = String(line.id);
    multiExpSubOverlay.innerHTML = `
      <div class="card" style="width:min(100%,560px);padding:20px;display:grid;gap:12px;">
        <h3 style="margin:0;">Add subcategory</h3>
        <div>
          <label class="label">Main category</label>
          <select class="input" id="exp-new-sub-head" style="width:100%;" onchange="Finance.paintSubMatches()">${multiExpHeadOptions(selectedHeadId)}</select>
        </div>
        <div><button type="button" class="btn btn-secondary btn-sm" onclick="Finance.openCreateHead()">Create main category</button></div>
        <div>
          <label class="label">Subcategory name</label>
          <input class="input" id="exp-new-sub" maxlength="120" oninput="Finance.paintSubMatches()" />
        </div>
        <div id="exp-new-sub-matches" style="display:grid;gap:8px;"></div>
        <p id="exp-new-sub-error" style="color:var(--danger);margin:0;min-height:20px;"></p>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button type="button" class="btn btn-secondary" id="exp-new-sub-cancel">Cancel</button>
          <button type="button" class="btn btn-primary" onclick="Finance.saveNewSubcategory()">Save</button>
        </div>
      </div>`;
    document.body.appendChild(multiExpSubOverlay);
    document.getElementById("exp-new-sub-cancel")?.addEventListener("click", closeAddSubcategory);
    paintSubMatches();
    document.getElementById("exp-new-sub")?.focus();
  }

  function openCreateHead() {
    if (!multiExpSubOverlay || !multiExp) return;
    closeCreateHead();
    multiExpHeadOverlay = document.createElement("div");
    multiExpHeadOverlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:16px;z-index:3010;";
    multiExpHeadOverlay.innerHTML = `
      <div class="card" style="width:min(100%,520px);padding:20px;display:grid;gap:12px;">
        <h3 style="margin:0;">Create main category</h3>
        <div>
          <label class="label">Main category name</label>
          <input class="input" id="exp-new-head" maxlength="120" oninput="Finance.paintHeadMatches()" />
        </div>
        <div id="exp-new-head-matches" style="display:grid;gap:8px;"></div>
        <p id="exp-new-head-error" style="color:var(--danger);margin:0;min-height:20px;"></p>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button type="button" class="btn btn-secondary" id="exp-new-head-cancel">Cancel</button>
          <button type="button" class="btn btn-primary" onclick="Finance.saveNewHead()">Save</button>
        </div>
      </div>`;
    document.body.appendChild(multiExpHeadOverlay);
    document.getElementById("exp-new-head-cancel")?.addEventListener("click", closeCreateHead);
    paintHeadMatches();
    document.getElementById("exp-new-head")?.focus();
  }

  function pickHeadName(id) {
    const head = document.getElementById("exp-new-sub-head");
    const err = document.getElementById("exp-new-head-error");
    if (!head || !multiExp) return;
    head.innerHTML = multiExpHeadOptions(id);
    head.value = String(id);
    if (err) err.textContent = "";
    closeCreateHead();
    paintSubMatches();
    document.getElementById("exp-new-sub")?.focus();
  }

  async function saveNewHead() {
    const input = document.getElementById("exp-new-head");
    const err = document.getElementById("exp-new-head-error");
    if (!input || !err || !multiExp || expNewHeadPosting) return;
    const name = String(input.value || "").trim();
    err.textContent = "";
    if (!name) {
      err.textContent = "Enter a name";
      return;
    }
    const existing = multiExpExactHead(name);
    if (existing) {
      pickHeadName(existing.id);
      return;
    }
    expNewHeadPosting = true;
    try {
      const created = await ctx.api("/expenses/heads", { method: "POST", body: JSON.stringify({ name }) });
      await multiExpReloadHeads();
      const head = multiExp.heads.find(h => String(h.id) === String(created?.id)) || multiExpExactHead(name);
      if (!head) throw new Error("Category was not saved");
      pickHeadName(head.id);
    } catch (e) {
      err.textContent = e.message || "Couldn't save main category";
    } finally {
      expNewHeadPosting = false;
    }
  }

  function pickSubName(id) {
    if (!multiExpSubOverlay || !multiExp) return;
    const s = multiExp.sets.find(x => x.id === Number(multiExpSubOverlay.dataset.setId));
    const line = s?.lines.find(l => l.id === Number(multiExpSubOverlay.dataset.lineId));
    if (!line) return;
    line.subId = String(id);
    closeAddSubcategory();
    renderMultiExpForm();
    document.getElementById(`el-amt-${line.id}`)?.focus();
  }

  async function saveNewSubcategory() {
    const head = document.getElementById("exp-new-sub-head");
    const input = document.getElementById("exp-new-sub");
    const err = document.getElementById("exp-new-sub-error");
    if (!multiExpSubOverlay || !head || !input || !err || !multiExp || expNewSubPosting) return;
    const s = multiExp.sets.find(x => x.id === Number(multiExpSubOverlay.dataset.setId));
    const line = s?.lines.find(l => l.id === Number(multiExpSubOverlay.dataset.lineId));
    if (!line) return;
    const headId = String(head.value || "");
    const name = String(input.value || "").trim();
    err.textContent = "";
    if (!headId) {
      err.textContent = "Choose a main category.";
      return;
    }
    if (!name) {
      err.textContent = "Enter a name";
      return;
    }
    const existing = multiExpExactSub(headId, name);
    if (existing) {
      line.subId = String(existing.id);
      closeAddSubcategory();
      renderMultiExpForm();
      document.getElementById(`el-amt-${line.id}`)?.focus();
      return;
    }
    expNewSubPosting = true;
    try {
      const created = await ctx.api(`/expenses/heads/${headId}/subheads`, { method: "POST", body: JSON.stringify({ name }) });
      await multiExpReloadHeads();
      const sub = multiExp.subs.find(x => String(x.id) === String(created?.id)) || multiExpExactSub(headId, name);
      if (!sub) throw new Error("Subcategory was not saved");
      line.subId = String(sub.id);
      closeAddSubcategory();
      renderMultiExpForm();
      document.getElementById(`el-amt-${line.id}`)?.focus();
    } catch (e) {
      err.textContent = e.message || "Couldn't save subcategory";
    } finally {
      expNewSubPosting = false;
    }
  }

  async function quickMultipleExpenses() {
    keepMultiExp = true;
    ctx.closeDetail?.();
    ctx.showView?.("money");
    document.getElementById("finance-hub")?.classList.remove("hidden");
    document.getElementById("finance-ap-detail")?.classList.add("hidden");
    document.getElementById("finance-ar-detail")?.classList.add("hidden");
    hideAllPanels();
    keepMultiExp = false;
    const state = { stage: "loading", date: multiExpToday(), sources: [], heads: [], subs: [], sets: [], checked: [], reviewSets: [], error: "", posting: false };
    multiExp = state;
    const host = multiExpHost();
    let sources;
    let heads;
    ctx.showLoading?.();
    try {
      [sources, heads] = await Promise.all([
        ctx.api("/payment-modes?active_only=true", {}, 0),
        ctx.api("/expenses/heads", {}, 0),
        loadBookBalances(),
      ]);
    } catch (e) {
      if (multiExp !== state) return;
      state.stage = "error";
      if (host) {
        host.innerHTML = `
          <div class="card" style="padding:20px;max-width:480px;">
            <h3 style="margin:0 0 12px;">Multiple expenses</h3>
            <p style="color:var(--danger);margin:0 0 12px;">${ctx.esc(e.message || "Couldn't load accounts and categories")}</p>
            <button type="button" class="btn btn-secondary" onclick="Finance.showHub()">Close</button>
          </div>`;
      }
      ctx.toast?.(e.message, "error");
      return;
    } finally { ctx.hideLoading?.(); }
    if (multiExp !== state) return;
    state.sources = Array.isArray(sources) ? sources : [];
    multiExpApplyHeads(Array.isArray(heads) ? heads : []);
    state.sets = [multiExpNewSet()];
    renderMultiExpForm();
  }

  function addExpenseSet() {
    const s = multiExp?.sets[0];
    if (s) addExpenseLine(s.id);
  }

  function removeExpenseSet() {}

  function addExpenseLine(setId) {
    if (!multiExp || multiExp.stage !== "form") return;
    multiExpSyncForm();
    const s = multiExp.sets.find(x => x.id === Number(setId));
    if (!s) return;
    const line = multiExpNewLine();
    s.lines.push(line);
    renderMultiExpForm(line.id);
  }

  function removeExpenseLine(setId, lineId) {
    if (!multiExp || multiExp.stage !== "form") return;
    multiExpSyncForm();
    const s = multiExp.sets.find(x => x.id === Number(setId));
    if (!s) return;
    s.lines = s.lines.filter(l => l.id !== Number(lineId));
    if (!s.lines.length) s.lines = [multiExpNewLine()];
    renderMultiExpForm();
  }

  function multiExpLine(setId, lineId) {
    const s = multiExp?.sets.find(x => x.id === Number(setId));
    const line = s?.lines.find(l => l.id === Number(lineId));
    return line ? { set: s, line } : null;
  }

  function hideExpenseSubList(lineId) {
    const box = document.getElementById(`el-sub-list-${lineId}`);
    if (box) {
      box.style.display = "none";
      box.innerHTML = "";
    }
  }

  function paintExpenseSubList(setId, lineId) {
    const found = multiExpLine(setId, lineId);
    const input = document.getElementById(`el-sub-${lineId}`);
    const box = document.getElementById(`el-sub-list-${lineId}`);
    if (!found || !input || !box || !multiExp) return;
    const hits = multiExpSubHits(found.line, input.value);
    if (multiExpSuggestAt >= hits.length) multiExpSuggestAt = hits.length ? hits.length - 1 : 0;
    if (!hits.length) {
      box.innerHTML = `<div style="padding:8px 10px;color:var(--muted);font-size:13px;">No match</div>`;
    } else {
      box.innerHTML = hits.map((sub, i) => {
        const on = i === multiExpSuggestAt;
        return `<button type="button" data-sub-hit="${i}" style="display:block;width:100%;text-align:left;padding:8px 10px;border:0;background:${on ? "#eff6ff" : "transparent"};font:inherit;cursor:pointer;" onmousedown="event.preventDefault();Finance.pickExpenseSub(${setId},${lineId},${Number(sub.id)})">${ctx.esc(`${sub.name} — ${sub.headName}`)}</button>`;
      }).join("");
    }
    box.style.display = "block";
    box.querySelector(`[data-sub-hit="${multiExpSuggestAt}"]`)?.scrollIntoView?.({ block: "nearest" });
  }

  function onExpenseSubInput(setId, lineId) {
    const found = multiExpLine(setId, lineId);
    const input = document.getElementById(`el-sub-${lineId}`);
    if (!found || !input || multiExp.stage !== "form") return;
    const exact = multiExpSubByLabel(input.value);
    found.line.subId = exact ? String(exact.id) : "";
    multiExpSuggestAt = 0;
    paintExpenseSubList(setId, lineId);
    paintExpenseSetBalance(setId);
  }

  function onExpenseSubFocus(setId, lineId) {
    if (!multiExp || multiExp.stage !== "form") return;
    const found = multiExpLine(setId, lineId);
    const input = document.getElementById(`el-sub-${lineId}`);
    const hits = found && input ? multiExpSubHits(found.line, input.value) : [];
    const at = hits.findIndex(s => String(s.id) === String(found?.line.subId));
    multiExpSuggestAt = at >= 0 ? at : 0;
    paintExpenseSubList(setId, lineId);
    input?.select();
  }

  function onExpenseSubBlur(lineId) {
    setTimeout(() => hideExpenseSubList(lineId), 0);
  }

  function onExpenseSubKey(event, setId, lineId) {
    const found = multiExpLine(setId, lineId);
    const input = document.getElementById(`el-sub-${lineId}`);
    if (!found || !input || multiExp.stage !== "form") return;
    const hits = multiExpSubHits(found.line, input.value);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!hits.length) return;
      multiExpSuggestAt = Math.min(multiExpSuggestAt + 1, hits.length - 1);
      paintExpenseSubList(setId, lineId);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!hits.length) return;
      multiExpSuggestAt = Math.max(multiExpSuggestAt - 1, 0);
      paintExpenseSubList(setId, lineId);
      return;
    }
    if (event.key === "Escape") {
      hideExpenseSubList(lineId);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (!hits.length) return;
      const idx = multiExpSuggestAt >= 0 && multiExpSuggestAt < hits.length ? multiExpSuggestAt : 0;
      pickExpenseSub(setId, lineId, hits[idx].id);
    }
  }

  function pickExpenseSub(setId, lineId, subId) {
    const found = multiExpLine(setId, lineId);
    if (!found || multiExp.stage !== "form") return;
    found.line.subId = String(subId);
    const input = document.getElementById(`el-sub-${lineId}`);
    if (input) input.value = multiExpSubLabel(subId);
    hideExpenseSubList(lineId);
    paintExpenseSetBalance(setId);
    document.getElementById(`el-amt-${lineId}`)?.focus();
  }

  function enterExpenseLine(setId, lineId) {
    if (!multiExp || multiExp.stage !== "form") return;
    multiExpSyncForm();
    const s = multiExp.sets.find(x => x.id === Number(setId));
    if (!s) return;
    const idx = s.lines.findIndex(l => l.id === Number(lineId));
    if (idx < 0) return;
    if (idx < s.lines.length - 1) {
      document.getElementById(`el-sub-${s.lines[idx + 1].id}`)?.focus();
      return;
    }
    const current = s.lines[idx];
    if (!current.subId && !String(current.amount || "").trim()) return;
    const line = multiExpNewLine();
    s.lines.push(line);
    renderMultiExpForm(line.id);
  }

  function renderMultiExpCheck() {
    const host = multiExpHost();
    if (!host || !multiExp) return;
    multiExp.stage = "check";
    const reviewSets = multiExp.reviewSets || [];
    const grand = reviewSets.reduce((t, s) => t + multiExpTotalPaise(s.lines), 0) / 100;
    const paid = reviewSets[0];
    host.innerHTML = `
      <div class="card" style="padding:20px;max-width:640px;">
        <h3 style="margin:0 0 12px;">Check expenses</h3>
        ${ctx.reviewRow("Date", multiExp.date ? fmtDocDate(multiExp.date) : "—")}
        ${ctx.reviewRow("Paid from", multiExpSourceName(paid?.sourceId) || "—")}
        ${paid && accountBalanceText(paid.sourceId) ? `<p style="${BALANCE_RED}margin:0 0 6px;">${ctx.esc(accountBalanceText(paid.sourceId))}</p>` : ""}
        ${(paid?.lines || []).map(l => `
          <div class="review-block" style="margin-bottom:12px;">
            ${ctx.reviewRow("Subcategory", multiExpSubName(l.subId) || "—")}
            ${ctx.reviewRow("Main category", multiExpHeadName(l.subId) || "—")}
            ${subBalanceText(l.subId) ? `<p style="${BALANCE_RED}margin:0 0 6px;">${ctx.esc(subBalanceText(l.subId))}</p>` : ""}
            ${ctx.reviewRow("Amount", String(l.amount || "").trim() ? fmtPrice(Number(String(l.amount).trim())) : "—")}
            ${ctx.reviewRow("Note", String(l.note || "").trim() || "—")}
          </div>`).join("")}
        ${ctx.reviewRow("Total", fmtPrice(grand))}
        ${multiExp.error ? `<p style="color:var(--danger);margin:12px 0 0;">${ctx.esc(multiExp.error)}</p>` : ""}
        <div style="display:flex;gap:8px;margin-top:16px;">
          <button type="button" class="btn btn-secondary" style="flex:1;" onclick="Finance.backMultipleExpenses()">Back</button>
          <button type="button" class="btn btn-primary" style="flex:1;" onclick="Finance.confirmMultipleExpenses()">Submit</button>
        </div>
      </div>`;
    host.scrollIntoView?.({ block: "start" });
  }

  function reviewMultipleExpenses() {
    if (!multiExp || multiExp.stage !== "form") return;
    multiExpSyncForm();
    if (!multiExp.date) return ctx.toast?.("Pick the date", "error");
    const s = multiExp.sets[0];
    if (!s || multiExpSetUntouched(s)) return ctx.toast?.("Add at least one expense", "error");
    const lines = s.lines.filter(multiExpLineTouched).map(l => ({ ...l }));
    if (!lines.length) return ctx.toast?.("Add at least one expense", "error");
    if (!s.sourceId) return ctx.toast?.("Choose paid from", "error");
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!l.subId) return ctx.toast?.(`Row ${i + 1}: choose a subcategory`, "error");
      const amt = Number(String(l.amount || "").trim());
      if (!Number.isFinite(amt) || amt <= 0) return ctx.toast?.(`Row ${i + 1}: enter an amount`, "error");
    }
    const checked = [{ sourceId: s.sourceId, lines }];
    multiExp.reviewSets = checked;
    multiExp.checked = checked;
    multiExp.error = "";
    renderMultiExpCheck();
  }

  function backMultipleExpenses() {
    if (!multiExp || multiExp.stage !== "check" || multiExp.posting) return;
    multiExp.error = "";
    renderMultiExpForm();
  }

  async function confirmMultipleExpenses() {
    const state = multiExp;
    if (!state || state.stage !== "check" || state.posting) return;
    if (state.error) return;
    state.posting = true;
    const sets = [];
    state.checked.forEach(s => {
      s.lines.forEach(l => {
        const sub = multiExp.subs.find(x => String(x.id) === String(l.subId));
        const line = {
          description: sub ? sub.name : "",
          amount: Number(String(l.amount).trim()),
        };
        const ref = String(l.note || "").trim();
        if (ref) line.reference = ref;
        sets.push({
          expense_date: state.date,
          payment_mode_id: Number(s.sourceId),
          subhead_id: Number(l.subId),
          lines: [line],
        });
      });
    });
    ctx.showLoading?.();
    try {
      await ctx.api("/expenses/batch", {
        method: "POST",
        body: JSON.stringify({ sets }),
      });
    } catch (e) {
      state.posting = false;
      if (multiExp === state) {
        state.error = e.message || "Could not save the expenses";
        renderMultiExpCheck();
      }
      ctx.toast?.(e.message, "error");
      return;
    } finally { ctx.hideLoading?.(); }
    state.posting = false;
    if (multiExp !== state) return;
    state.stage = "done";
    const host = multiExpHost();
    if (!host) return;
    const total = state.checked.reduce((t, s) => t + multiExpTotalPaise(s.lines), 0) / 100;
    const count = state.checked.reduce((t, s) => t + s.lines.length, 0);
    host.innerHTML = `
      <div class="card" style="padding:20px;max-width:480px;">
        <h3 style="margin:0 0 12px;">Expenses saved</h3>
        <div class="review-block">
          ${ctx.reviewRow("Expenses", String(count))}
          ${ctx.reviewRow("Total", fmtPrice(total))}
        </div>
        <div style="display:flex;gap:8px;margin-top:16px;">
          <button type="button" class="btn btn-primary" style="flex:1;" onclick="Finance.showHub()">Done</button>
        </div>
      </div>`;
    ctx.toast?.("Expenses saved", "success");
  }

  function setHubMode(mode) {
    if (mode === "browse") setChip(browseSection === "due" ? "ap" : browseSection || "ap");
    else setChip("due");
  }

  function setChip(id, fromHub) {
    const map = { revenue: "reports", cost: "reports", pnl: "reports", needs_action: "due", browse: "ap" };
    const chip = map[id] || id || "due";
    if (chip !== activeChip) hubSearch = "";
    activeChip = chip;
    if (chip === "due") {
      hubMode = "needs_action";
      browseSection = "ap";
    } else {
      hubMode = "browse";
      browseSection = chip;
    }

    document.getElementById("finance-hub")?.classList.remove("hidden");
    document.getElementById("finance-ap-detail")?.classList.add("hidden");
    document.getElementById("finance-ar-detail")?.classList.add("hidden");
    document.getElementById("finance-freight-detail")?.classList.add("hidden");
    document.getElementById("finance-routes-detail")?.classList.add("hidden");
    hideAllPanels();
    renderHubChrome();

    if (chip === "due") {
      loadNeedsAction();
    } else if (chip === "ap") {
      document.getElementById("finance-panel-ap")?.classList.remove("hidden");
      loadApList();
    } else if (chip === "ar") {
      document.getElementById("finance-panel-ar")?.classList.remove("hidden");
      loadArList();
    } else if (chip === "freight") {
      document.getElementById("finance-panel-freight")?.classList.remove("hidden");
      loadFreightList();
    } else if (chip === "transport") {
      document.getElementById("finance-panel-transport")?.classList.remove("hidden");
      loadTransportBills();
    } else if (chip === "expenses") {
      document.getElementById("finance-panel-expenses")?.classList.remove("hidden");
      loadExpenses();
    } else if (chip === "journal") {
      document.getElementById("finance-panel-journal")?.classList.remove("hidden");
      loadJournals();
    } else if (chip === "routes") {
      document.getElementById("finance-panel-routes")?.classList.remove("hidden");
      loadRouteCollections();
    } else if (chip === "reports") {
      document.getElementById("finance-panel-reports")?.classList.remove("hidden");
      loadOverview().then(() => renderReportsPanel());
    }

    if (!fromHub && chip !== "due") {
      requestAnimationFrame(() => {
        document.querySelector(".fin-browse-panel:not(.hidden)")?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }

  function setHubSearch(val) {
    hubSearch = val || "";
    if (activeChip === "due") renderNeedsAction();
    else if (activeChip === "ap") renderApList();
    else if (activeChip === "ar") renderArList();
    else if (activeChip === "freight") renderFreightList();
    else if (activeChip === "transport") renderTransportBills();
    else if (activeChip === "routes") renderRouteListFiltered();
  }

  function setBrowseSection(id, fromHub) {
    setChip(id, fromHub);
  }

  function showAp() { setChip("ap"); }
  function showAr() { setChip("ar"); }
  function showExpenses() { setChip("expenses"); }
  function showRevenue() { reportTab = "revenue"; setChip("reports"); }
  function showCost() { reportTab = "cost"; setChip("reports"); }
  function showPnl() { reportTab = "pnl"; setChip("reports"); }
  function showFreight() { setChip("freight"); }
  function showRouteCollections() { setChip("routes"); }

// @slice 02-loadDuesSilent
  async function loadDuesSilent() {
    try {
      dues = await ctx.api("/finance/dues", {}, 0);
      if (dues?.ar) {
        chipCounts = {
          due: (dues.ar.count || 0) + (dues.ap.count || 0) + (dues.freight.count || 0),
          ar: dues.ar.count || 0,
          ap: dues.ap.count || 0,
          freight: dues.freight.count || 0,
        };
      }
      renderHubChrome();
      renderHubStrip();
    } catch (_) { /* ignore */ }
  }

  async function loadOverviewSilent() {
    try {
      overview = await ctx.api("/finance/overview", {}, 0);
      if (overview?.dues) dues = overview.dues;
      renderHubStrip();
    } catch (_) { /* ignore */ }
  }

  async function loadOverview() {
    ctx.showLoading?.();
    try {
      overview = await ctx.api("/finance/overview", {}, 0);
      if (overview?.dues) dues = overview.dues;
      renderHubStrip();
      return overview;
    } catch (e) { ctx.toast(e.message, "error"); return null; }
    finally { ctx.hideLoading?.(); }
  }

  function renderHubStrip() {
    const el = document.getElementById("finance-hub-strip");
    if (!el) return;
    if (!dues && !overview) return;
    // Single money API only — never sum raw ledgers in the UI
    const collect = Number(dues?.ar?.total ?? overview?.ar_outstanding) || 0;
    const pay = Number(dues?.ap?.total ?? overview?.ap_outstanding) || 0;
    const freight = Number(dues?.freight?.total ?? overview?.freight_outstanding) || 0;
    const netCash = Number(overview?.cash_pulse?.net_cash ?? overview?.net_cash ?? overview?.profit) || 0;
    const cashIn = Number(overview?.cash_pulse?.cash_in ?? overview?.revenue) || 0;
    const cashOut = Number(overview?.cash_pulse?.cash_out ?? overview?.cost) || 0;
    const maxDue = Math.max(collect, pay, freight, 1);
    const rows = [
      { label: "Collect", value: fmtPriceShort(collect), pct: barPct(collect, maxDue), tone: "in", chip: "ar", sub: "Customer dues" },
      { label: "Pay", value: fmtPriceShort(pay), pct: barPct(pay, maxDue), tone: "out", chip: "ap", sub: "Vendor dues" },
      { label: "Freight", value: fmtPriceShort(freight), pct: barPct(freight, maxDue), tone: "sales", chip: "freight", sub: "Agent dues" },
    ];
    el.innerHTML = `
      <div class="fin-pulse-head">
        <div>
          <span class="fin-pulse-label">Cash pulse · not books P&amp;L</span>
          <strong class="fin-pulse-profit ${netCash >= 0 ? "is-pos" : "is-neg"}">${fmtPriceShort(netCash)} net cash</strong>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" onclick="Finance.setChip('reports')">Pulse →</button>
      </div>
      <div class="home-pulse-bars">
        ${rows.map(r => `
          <button type="button" class="fin-pulse-row" onclick="Finance.setChip('${r.chip}')">
            <div class="home-pulse-meta">
              <span class="home-pulse-label">${r.label}</span>
              <strong class="home-pulse-val">${r.value}</strong>
            </div>
            <div class="home-pulse-track" aria-hidden="true"><span class="home-pulse-fill is-${r.tone}" style="width:${r.pct}%"></span></div>
            <span class="home-pulse-sub">${ctx.esc(r.sub)}</span>
          </button>
        `).join("")}
      </div>
      <div class="home-pulse-foot">
        <span>Cash in ${fmtPriceShort(cashIn)}</span>
        <span>· Cash out ${fmtPriceShort(cashOut)}</span>
      </div>`;
  }

  async function loadNeedsAction() {
    const el = document.getElementById("finance-needs");
    if (!el) return;
    ctx.showLoading?.();
    needsActionLoadFailed = false;
    try {
      const [ap, ar, fr] = await Promise.all([
        ctx.api("/accounts-payable", {}, 0).catch(() => { needsActionLoadFailed = true; return []; }),
        ctx.api("/accounts-receivable", {}, 0).catch(() => { needsActionLoadFailed = true; return []; }),
        ctx.api("/freight-agents", {}, 0).catch(() => { needsActionLoadFailed = true; return []; }),
        loadDuesSilent(),
      ]);
      vendors = Array.isArray(ap) ? ap : [];
      customers = Array.isArray(ar) ? ar : [];
      freightAgents = Array.isArray(fr) ? fr : [];
      if (needsActionLoadFailed) {
        ctx.toast?.("Some dues failed to load — the list below may be incomplete", "error");
      }
      refreshChipCounts();
      renderHubChrome();
      renderHubStrip();
      renderNeedsAction();
    } catch (e) { ctx.toast?.(e.message || "Failed to load", "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function dueRow({ name, amount, openFn, settleFn, cta, settled = false }) {
    const n = Number(amount) || 0;
    if (n < 0) {
      return HubUI.partyCard({
        title: name,
        meta: `<strong>Credit ${fmtPrice(Math.abs(n))}</strong>`,
        pillHtml: HubUI.pill("Credit", "ok"),
        primaryLabel: cta || "Collect",
        primaryOnclick: settleFn,
        moreItems: [{ label: "Open", onclick: openFn }],
        rowOnclick: openFn,
        canWrite: true,
      });
    }
    if (settled) {
      return HubUI.partyCard({
        title: name,
        meta: "Clear",
        pillHtml: HubUI.pill("OK", "muted"),
        primaryLabel: cta || "Pay",
        primaryOnclick: settleFn || openFn,
        rowOnclick: openFn,
        canWrite: true,
      });
    }
    return HubUI.partyCard({
      title: name,
      meta: `<strong>${fmtPrice(amount)}</strong> due`,
      pillHtml: HubUI.pill("Due", "danger"),
      primaryLabel: cta,
      primaryOnclick: settleFn,
      moreItems: [{ label: "Open", onclick: openFn }],
      rowOnclick: openFn,
      canWrite: true,
    });
  }

  function renderNeedsAction() {
    const el = document.getElementById("finance-needs");
    if (!el || vendorPay || multiExp) return;
    const apDue = rankParties(vendors.filter(v => Number(v.outstanding) > 0), "vendor_label");
    const arDue = rankParties(customers.filter(c => Number(c.outstanding) > 0), "customer_label");
    const frDue = freightAgents.filter(a => Number(a.balance_due) > 0 && matchSearch(a.name));
    const total = apDue.length + arDue.length + frDue.length;

    if (!total && needsActionLoadFailed && !hubSearch.trim()) {
      // Don't claim "All clear" when zero is really "some fetches failed" —
      // that reads as a false all-clear and can mask real outstanding dues.
      el.innerHTML = HubUI.emptyState({
        title: "Couldn't load dues",
        sub: "One or more of AP / AR / freight failed to load — this is not a confirmed all-clear.",
        ctaHtml: `<div class="home-clear-actions">
          <button type="button" class="btn btn-secondary btn-sm" onclick="Finance.loadNeedsAction()">Retry</button>
        </div>`,
      });
      return;
    }
    if (!total) {
      el.innerHTML = HubUI.emptyState({
        title: hubSearch.trim() ? "No matches" : "All clear",
        sub: hubSearch.trim()
          ? "Try another name, or open Collect / Pay for full lists."
          : "When customer or vendor dues land, they show here.",
        ctaHtml: `<div class="home-clear-actions">
          <button type="button" class="btn btn-secondary btn-sm" onclick="Finance.setChip('ar')">Collect</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="Finance.setChip('ap')">Pay</button>
        </div>`,
      });
      return;
    }

    const section = (title, count, rows, moreChip) => rows.length
      ? `<section class="fin-needs-section">
          <div class="ui-toolbar fin-needs-head">
            <h3 class="fin-needs-title">${title}</h3>
            <span class="home-count">${count}</span>
            <button type="button" class="btn btn-ghost btn-sm" onclick="Finance.setChip('${moreChip}')">All →</button>
          </div>
          <div class="ord-card-list">${rows}</div>
        </section>`
      : "";

    const arRows = arDue.slice(0, 8).map(c => dueRow({
      name: c.customer_label,
      amount: c.outstanding,
      openFn: `Finance.openCustomerAr(${c.customer_id})`,
      settleFn: `Finance.openCustomerAr(${c.customer_id},{settle:true})`,
      cta: "Collect",
    })).join("");

    const apRows = apDue.slice(0, 8).map(v => dueRow({
      name: v.vendor_label,
      amount: v.outstanding,
      openFn: `Finance.openVendorAp(${v.vendor_id})`,
      settleFn: `Finance.openVendorAp(${v.vendor_id},{settle:true})`,
      cta: "Pay",
    })).join("");

    const frRows = frDue.slice(0, 8).map(a => dueRow({
      name: a.name,
      amount: a.balance_due,
      openFn: `Finance.openFreightAgent(${a.id})`,
      settleFn: `Finance.openFreightAgent(${a.id},{settle:true})`,
      cta: "Settle",
    })).join("");

    el.innerHTML = `
      <p class="fin-needs-intro">${total} part${total === 1 ? "y" : "ies"} need action</p>
      ${section("Collect", arDue.length, arRows, "ar")}
      ${section("Pay", apDue.length, apRows, "ap")}
      ${section("Freight", frDue.length, frRows, "freight")}`;
  }

  /* —— Charts —— */
  function barChart(series, keys, colors) {
    if (!series?.length) return `<div class="fin-empty-chart">No data yet</div>`;
    const vals = series.flatMap(s => keys.map(k => Math.abs(Number(s[k]) || 0)));
    const max = Math.max(...vals, 1);
    const w = 420, h = 160, pad = 28, gap = 8;
    const groupW = (w - pad * 2) / series.length;
    const barW = Math.max(6, (groupW - gap) / keys.length - 2);
    let bars = "";
    series.forEach((s, i) => {
      keys.forEach((k, ki) => {
        const v = Math.abs(Number(s[k]) || 0);
        const bh = (v / max) * (h - pad * 2);
        const x = pad + i * groupW + ki * (barW + 2);
        const y = h - pad - bh;
        const lbl = CHART_LABELS[k] || k;
        bars += `<rect x="${x}" y="${y}" width="${barW}" height="${bh}" fill="${colors[ki]}" rx="2">
          <title>${s.month} ${lbl}: ${fmtPrice(s[k])}</title></rect>`;
      });
      bars += `<text x="${pad + i * groupW + groupW / 2}" y="${h - 8}" text-anchor="middle" class="fin-chart-label">${ctx.esc((s.month || "").slice(5))}</text>`;
    });
    const legend = keys.map((k, i) => `<span class="fin-legend"><i style="background:${colors[i]}"></i>${ctx.esc(CHART_LABELS[k] || k)}</span>`).join("");
    return `<div class="fin-chart">${legend}<svg viewBox="0 0 ${w} ${h}" class="fin-svg">${bars}</svg></div>`;
  }

  function donutChart(parts, colors) {
    const items = (parts || []).map((p, i) => ({
      label: CHART_LABELS[p.label] || p.label || p.category,
      value: Math.abs(Number(p.amount) || 0),
      color: colors[i % colors.length],
    })).filter(p => p.value > 0);
    if (!items.length) return `<div class="fin-empty-chart">No data yet</div>`;
    const total = items.reduce((s, p) => s + p.value, 0) || 1;
    let angle = -Math.PI / 2;
    const cx = 70, cy = 70, r = 52, ir = 30;
    let paths = "";
    items.forEach(p => {
      const sweep = (p.value / total) * Math.PI * 2;
      const x1 = cx + r * Math.cos(angle);
      const y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(angle + sweep);
      const y2 = cy + r * Math.sin(angle + sweep);
      const xi1 = cx + ir * Math.cos(angle + sweep);
      const yi1 = cy + ir * Math.sin(angle + sweep);
      const xi2 = cx + ir * Math.cos(angle);
      const yi2 = cy + ir * Math.sin(angle);
      const large = sweep > Math.PI ? 1 : 0;
      paths += `<path d="M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} L ${xi1} ${yi1} A ${ir} ${ir} 0 ${large} 0 ${xi2} ${yi2} Z" fill="${p.color}">
        <title>${ctx.esc(p.label)}: ${fmtPrice(p.value)}</title></path>`;
      angle += sweep;
    });
    const legend = items.map(p => `<span class="fin-legend"><i style="background:${p.color}"></i>${ctx.esc(p.label)} ${fmtPrice(p.value)}</span>`).join("");
    return `<div class="fin-chart fin-donut">${legend}<svg viewBox="0 0 140 140" class="fin-svg fin-svg-sm">${paths}</svg></div>`;
  }

  function hBarList(rows, labelKey, valueKey) {
    if (!rows?.length) return `<div class="fin-empty-chart">Nothing due</div>`;
    const max = Math.max(...rows.map(r => Math.abs(Number(r[valueKey]) || 0)), 1);
    return `<div class="fin-hbar-list">${rows.map(r => {
      const v = Math.abs(Number(r[valueKey]) || 0);
      const pct = Math.round((v / max) * 100);
      return `<div class="fin-hbar-row">
        <div class="fin-hbar-label">${ctx.esc(r[labelKey])}</div>
        <div class="fin-hbar-track"><div class="fin-hbar-fill" style="width:${pct}%"></div></div>
        <div class="fin-hbar-val">${fmtPrice(r[valueKey])}</div>
      </div>`;
    }).join("")}</div>`;
  }

  function entryDay(row) {
    const raw = row?.display_date || row?.value_date || row?.created_at || "";
    const m = String(raw).match(/(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : "";
  }

  function newestFirst(rows) {
    return [...(rows || [])].sort((a, b) => {
      const da = entryDay(a);
      const db = entryDay(b);
      if (da !== db) return da < db ? 1 : -1;
      const ia = Number(a.id || a.receipt_id) || 0;
      const ib = Number(b.id || b.receipt_id) || 0;
      return ib - ia;
    });
  }

  function oldestFirst(rows) {
    return [...(rows || [])].sort((a, b) => {
      const da = entryDay(a);
      const db = entryDay(b);
      if (da !== db) return da < db ? -1 : 1;
      const ia = Number(a.id || a.receipt_id) || 0;
      const ib = Number(b.id || b.receipt_id) || 0;
      return ia - ib;
    });
  }

  function salesReceiptAmounts(e) {
    if (e.memo) return { sales: e.display_amount || "", receipt: "" };
    const signed = Number(e.signed_amount);
    if (!Number.isFinite(signed) || signed === 0) return { sales: "", receipt: "" };
    if (signed > 0) return { sales: e.signed_amount, receipt: "" };
    const receipt = e.amount != null && e.amount !== "" ? e.amount : String(Math.abs(signed));
    return { sales: "", receipt };
  }

  function moneyAmountCell(value) {
    if (value === "" || value == null) return "";
    return fmtPrice(value);
  }

  function showPaymentDone({ title, party, amount, valueDate, receipt, comment, mode, modeLabel, againFn }) {
    ctx.openDetail?.(title, `
      <div class="review-block">
        ${ctx.reviewRow("Party", party)}
        ${ctx.reviewRow("Amount", fmtPrice(amount))}
        ${valueDate ? ctx.reviewRow("Date", fmtDocDate(valueDate)) : ""}
        ${ctx.reviewRow("Receipt no.", receipt || "—")}
        ${ctx.reviewRow("Comment", comment || "—")}
        ${ctx.reviewRow(modeLabel || "Cash / Bank", mode || "—")}
      </div>`,
      `<button class="btn btn-primary" style="flex:1;" onclick="App.closeDetail();${againFn}">Create another payment</button>
       <button class="btn btn-secondary" style="flex:1;" onclick="App.closeDetail()">Done</button>`,
      "sm");
  }

  function settleSuccess({ title, party, amount, balanceAfter, valueDate, reopenFn, receipt, comment, mode, modeLabel }) {
    ctx.openDetail?.(title, `
      <div class="doc-success-banner">
        <strong>Payment settled</strong>
        <span>${ctx.esc(party)} · ${fmtPrice(amount)}</span>
      </div>
      <div class="review-block">
        ${ctx.reviewRow("Party", party)}
        ${ctx.reviewRow("Amount", fmtPrice(amount))}
        ${valueDate ? ctx.reviewRow("Date", fmtDocDate(valueDate)) : ""}
        ${ctx.reviewRow("Receipt no.", receipt || "—")}
        ${ctx.reviewRow("Comment", comment || "—")}
        ${ctx.reviewRow(modeLabel || "Cash / Bank", mode || "—")}
        ${ctx.reviewRow(Number(balanceAfter) < 0 ? "Credit after" : "Balance after", Number(balanceAfter) < 0 ? fmtPrice(Math.abs(balanceAfter)) : fmtPrice(balanceAfter))}
      </div>`,
      `<button class="btn btn-primary" style="flex:1;" onclick="App.closeDetail();${reopenFn}">Open party</button>
       <button class="btn btn-secondary" style="flex:1;" onclick="App.closeDetail();App.showView('money');Finance.showHub()">Done</button>`,
      "sm");
  }

  /* —— AP —— */
  async function loadApList() {
    if (!ctx.api) return ctx.toast?.("Finance not ready — hard refresh the page", "error");
    ctx.showLoading?.();
    try {
      vendors = await ctx.api("/accounts-payable", {}, 0);
      if (!Array.isArray(vendors)) vendors = [];
      renderApList();
    } catch (e) { ctx.toast?.(e.message || "Failed to load AP", "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function renderApList() {
    const el = document.getElementById("finance-ap-list");
    const sum = document.getElementById("finance-ap-summary");
    if (!el) return;
    refreshChipCounts();
    renderHubChrome();
    let list = rankParties(vendors, "vendor_label");
    if (!showSettled && !hubSearch.trim()) list = list.filter(v => Number(v.outstanding) !== 0);
    const dueVendors = vendors.filter(v => Number(v.outstanding) > 0);
    const barVendors = hubSearch.trim() ? list.filter(v => Number(v.outstanding) > 0) : dueVendors;
    const totalOut = dueVendors.reduce((s, v) => s + (Number(v.outstanding) || 0), 0);
    if (sum) {
      sum.innerHTML = `
        <div class="home-card fin-list-sum">
          <div class="fin-list-sum-top">
            <div>
              <span class="fin-pulse-label">To pay</span>
              <strong class="fin-list-sum-val">${fmtPriceShort(totalOut)}</strong>
              <span class="fin-list-sum-sub">${dueVendors.length} vendor${dueVendors.length === 1 ? "" : "s"}</span>
            </div>
            <label class="fin-filter-chip ${showSettled ? "is-on" : ""}">
              <input type="checkbox" ${showSettled ? "checked" : ""} onchange="Finance.setShowSettled(this.checked)" />
              Show clear
            </label>
          </div>
          ${barVendors.length ? hBarList(barVendors.slice(0, 5), "vendor_label", "outstanding") : ""}
        </div>`;
    }
    if (!list.length) {
      const q = hubSearch.trim();
      el.innerHTML = OrdersUI.emptyState({
        title: q ? "No matches" : (showSettled ? "No vendor accounts" : "No vendors to pay"),
        sub: q
          ? "Try business name, contact, alias, phone, or city."
          : (showSettled ? "Receive stock or set opening to open AP." : "Receive stock from vendors to create bills."),
      });
      return;
    }
    el.innerHTML = `<div class="ord-card-list">${list.map(v => {
      const due = Number(v.outstanding) || 0;
      return dueRow({
        name: v.vendor_label,
        amount: due,
        openFn: `Finance.openVendorAp(${v.vendor_id})`,
        settleFn: `Finance.openVendorAp(${v.vendor_id},{settle:true})`,
        cta: "Pay",
        settled: due <= 0,
      });
    }).join("")}</div>`;
  }

  function setShowSettled(on) {
    showSettled = !!on;
    if (browseSection === "ap") renderApList();
    else if (browseSection === "ar") renderArList();
    else if (browseSection === "freight") renderFreightList();
  }

  async function openVendorAp(vendorId, opts = {}) {
    if (!ctx.isAdmin?.() && !ctx.can?.("ap.read")) return ctx.toast?.("Not permitted", "error");
    ctx.showLoading?.();
    try {
      apDetail = await ctx.api(`/accounts-payable/vendor/${vendorId}`, {}, 0);
      currentVendor = vendorId;
      apTab = "statement";
      expandedBillId = null;
      document.getElementById("finance-hub")?.classList.add("hidden");
      document.getElementById("finance-ap-detail")?.classList.remove("hidden");
      renderApDetail();
      if (opts?.settle) openSettle();
      App.updateGlobalBack?.();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function setApTab(tab) {
    apTab = tab;
    renderApDetail();
  }

  function toggleBill(receiptId) {
    expandedBillId = expandedBillId === receiptId ? null : receiptId;
    renderApDetail();
  }

  function renderApDetail() {
    const hero = document.getElementById("finance-ap-hero");
    const body = document.getElementById("finance-ap-body");
    if (!apDetail || !body) return;
    const outstanding = Number(apDetail.outstanding) || 0;
    if (hero) {
      hero.innerHTML = HubUI.pageHero({
        title: apDetail.vendor_label,
        sub: `Pay vendors · ${outstanding > 0 ? `${fmtPrice(outstanding)} due` : "Clear"}`,
        actionsHtml: `
            ${(ctx.isAdmin?.() || ctx.can?.("ap.write")) ? `<button class="btn btn-primary" onclick="Finance.openSettle()">Pay</button>` : ""}
            <button class="btn btn-secondary" onclick="Finance.shareApStatement()">Print / PDF / WA</button>
            ${ctx.isAdmin?.() ? `<button class="btn btn-secondary" onclick="Finance.setApOpeningBalance()">Set opening</button>` : ""}
            ${typeof Vendors !== "undefined" ? `<button class="btn btn-secondary" onclick="App.showView('people');Vendors.openDetail(${currentVendor})">Open vendor</button>` : ""}`,
      });
    }
    const tabs = `
      <div class="fin-tabs">
        <button type="button" class="fin-tab ${apTab === "statement" ? "is-active" : ""}" onclick="Finance.setApTab('statement')">Statement</button>
        <button type="button" class="fin-tab ${apTab === "ledger" ? "is-active" : ""}" onclick="Finance.setApTab('ledger')">Ledger</button>
        <button type="button" class="fin-tab ${apTab === "payments" ? "is-active" : ""}" onclick="Finance.setApTab('payments')">Payments</button>
      </div>`;
    let content = "";
    if (apTab === "statement") content = renderApStatement();
    else if (apTab === "payments") content = renderApPayments();
    else content = renderApLedgerFlat();

    body.innerHTML = `
      <div class="review-grid" style="margin-bottom:20px;">
        ${ctx.reviewRow("Due", fmtPrice(apDetail.outstanding))}
        ${ctx.reviewRow("Opening", fmtPrice(apDetail.opening_total || "0"))}
        ${ctx.reviewRow("Opening as on", apDetail.opening_as_on)}
        ${ctx.reviewRow("Total bills", fmtPrice(apDetail.bill_total))}
        ${ctx.reviewRow("Bill corrections", fmtPrice(apDetail.debit_note_total))}
        ${ctx.reviewRow("Paid", fmtPrice(apDetail.payment_total))}
      </div>
      <div style="margin-bottom:12px;">${tabs}</div>
      ${realEntriesBar()}
      ${content}`;
  }

// @slice 03-renderApStatement
  function renderApStatement() {
    const rawBills = apDetail.bills || [];
    const chrono = [...rawBills].sort((a, b) => {
      const da = entryDay(a);
      const db = entryDay(b);
      if (da !== db) return da < db ? -1 : 1;
      return (Number(a.receipt_id) || 0) - (Number(b.receipt_id) || 0);
    });
    let run = 0;
    const running = new Map();
    for (const b of chrono) {
      run += Number(b.net_payable ?? b.bill_amount ?? 0) || 0;
      running.set(b.receipt_id, Math.round(run * 100) / 100);
    }
    const bills = newestFirst(rawBills);
    if (!bills.length) return OrdersUI.emptyState({ title: "No bills yet", sub: "Bills appear after you receive/bill vendor stock." });
    return `<div class="fin-stmt">${bills.map(b => {
      const open = expandedBillId === b.receipt_id;
      const dns = newestFirst(b.debit_notes);
      return `<div class="fin-bill-card ${open ? "is-open" : ""}">
        <button type="button" class="fin-bill-head" onclick="Finance.toggleBill(${b.receipt_id})">
          <div>
            <div class="fin-bill-title">${ctx.esc(b.display_name || b.bill_number || `Bill #${b.receipt_id}`)}</div>
            <div class="fin-bill-meta">${fmtDocDate(b.display_date || b.value_date || b.created_at)} · ${dns.length} correction${dns.length === 1 ? "" : "s"}</div>
          </div>
          <div class="fin-bill-amounts">
            <span>Bill ${fmtPrice(b.bill_amount)}</span>
            <span class="fin-muted">DN ${fmtPrice(b.debit_note_total)}</span>
            <strong>Net ${fmtPrice(b.net_payable)}</strong>
            <strong>Bal ${fmtPrice(running.get(b.receipt_id))}</strong>
          </div>
        </button>
        ${open ? `<div class="fin-bill-body">
          ${(b.lines || []).length ? `<table class="data fin-mini"><thead><tr><th>Product</th><th>Recv</th><th>Billed</th></tr></thead><tbody>
            ${b.lines.map(l => `<tr><td>${ctx.esc(l.our_product_id)}</td><td>${l.quantity_received}</td><td>${l.quantity_billed}</td></tr>`).join("")}
          </tbody></table>` : ""}
          ${dns.length ? `<div class="fin-dn-block"><div class="fin-dn-title">Bill corrections</div>
            ${dns.map(d => {
              const effect = Number(d.payable_effect ?? d.amount) || 0;
              const title = d.our_product_id
                ? `${ctx.esc(d.our_product_id)} × ${d.quantity ?? "—"} (${ctx.esc(d.direction || d.note_type || "")})`
                : `Value (${ctx.esc(d.direction || "adj.")})`;
              // Void reverses AP ledger history — admin-only server-side (same trust
              // boundary as every other void/purge). Edit is a routine correction and
              // stays at vendor_orders.write. These used to share one flag, so a
              // vendor_orders.write-but-not-admin staffer saw a live Void button here
              // that always 403'd (debit-notes.js's own voidFromList already splits
              // these correctly — this view just never matched it).
              const canEditDn = ctx.canWrite?.("vendor_orders") || ctx.isAdmin?.();
              const canVoidDn = ctx.isAdmin?.();
              return `<div class="fin-dn-row">
                <div><strong>${title}</strong>${d.notes ? `<div class="fin-dn-note">${ctx.esc(d.notes)}</div>` : ""}
                <div class="fin-muted">${fmtDocDate(d.display_date || d.value_date || d.created_at)}</div>
                ${(canEditDn || canVoidDn) && d.id ? `<div style="margin-top:6px;">
                  ${canEditDn ? `<button type="button" class="btn btn-ghost btn-sm" onclick="Finance.editDebitNote(${b.receipt_id},${d.id})">Edit</button>` : ""}
                  ${canVoidDn ? `<button type="button" class="btn btn-ghost btn-sm" onclick="Finance.voidDebitNote(${b.receipt_id},${d.id})">Void</button>` : ""}
                </div>` : ""}
                </div>
                <strong class="${effect < 0 ? "is-pos" : "is-neg"}">${fmtPrice(effect)}</strong>
              </div>`;
            }).join("")}
          </div>` : `<p class="fin-muted">No debit notes on this bill.</p>`}
          ${(ctx.canWrite?.("vendor_orders") || ctx.isAdmin?.()) ? `<div style="margin-top:12px;">
            <button type="button" class="btn btn-secondary btn-sm" onclick="Finance.addDebitNote(${b.receipt_id})">+ Bill correction</button>
          </div>` : ""}
        </div>` : ""}
      </div>`;
    }).join("")}</div>`;
  }

  async function addDebitNote(receiptId) {
    if (!currentVendor || typeof DebitNotes === "undefined") {
      return ctx.toast?.("Debit notes module failed — hard refresh", "error");
    }
    await DebitNotes.openForReceipt({
      vendorId: currentVendor,
      receiptId,
      receivingLines: [],
      onDone: async () => {
        ctx.invalidateCache?.("/accounts-payable");
        await openVendorAp(currentVendor);
        loadOverviewSilent();
      },
    });
  }

  async function editDebitNote(receiptId, noteId) {
    await addDebitNote(receiptId);
    if (typeof DebitNotes !== "undefined" && DebitNotes.editFromList) {
      DebitNotes.editFromList(noteId);
    }
  }

  async function voidDebitNote(receiptId, noteId) {
    await addDebitNote(receiptId);
    if (typeof DebitNotes !== "undefined" && DebitNotes.voidFromList) {
      await DebitNotes.voidFromList(noteId);
    }
  }

  function renderApLedgerFlat() {
    return `<div class="card table-wrap">
      <table class="data"><thead><tr>
        <th>When</th><th>Type</th><th>Description</th><th>Amount</th><th>Balance</th>
      </tr></thead><tbody>
        ${newestFirst(liveMoneyEntries(apDetail.entries)).map(e => `<tr class="clickable" onclick="Finance.openEntry(${e.id})">
          <td style="font-size:12px;">${fmtDocDate(e.display_date || e.value_date || e.created_at)}</td>
          <td>${ctx.esc(e.entry_type)}${e.status && e.status !== "open" ? ` <span class="badge badge-amber">${ctx.esc(e.status)}</span>` : ""}</td>
          <td>${ctx.esc(e.display_name || e.description)}</td>
          <td>${fmtPrice(e.signed_amount)}</td>
          <td><strong>${fmtPrice(e.running_balance)}</strong></td>
        </tr>`).join("")}
      </tbody></table>
    </div>`;
  }

  function renderApPayments() {
    const pays = newestFirst((apDetail.payments || []).filter(p => !realEntriesOnly || !moneyEntryIsVoid(p)));
    if (!pays.length) return OrdersUI.emptyState({ title: "No payments yet", sub: "Pay above to record a payment." });
    return `<div class="card table-wrap"><table class="data"><thead><tr>
      <th>When</th><th>Reference</th><th>Comment</th><th>Amount</th><th>Balance after</th><th></th>
    </tr></thead><tbody>
      ${pays.map(p => {
        const undone = !!p.reversed;
        return `<tr>
        <td style="font-size:12px;">${fmtDocDate(p.display_date || p.created_at)}</td>
        <td><strong>${ctx.esc(p.display_name || p.payment_ref || "—")}</strong>${undone ? ` <span class="badge badge-amber">Reversed</span>` : ""}</td>
        <td>${ctx.esc(p.payment_comment || "—")}</td>
        <td>${fmtPrice(p.signed_amount)}</td>
        <td>${fmtPrice(p.running_balance_after)}</td>
        <td style="white-space:nowrap;display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;">
          ${p.payment_receipt_url ? `<a href="${ctx.esc(p.payment_receipt_url)}" target="_blank" class="btn btn-secondary btn-sm">Receipt</a>` : ""}
          ${!undone && ctx.can?.("ap.write") ? `<button type="button" class="btn btn-secondary btn-sm" onclick="Finance.editApPayment(${p.id})">Edit</button>` : ""}
          ${!undone && ctx.isAdmin?.() ? `
            <button type="button" class="btn btn-secondary btn-sm" onclick="Finance.undoApPayment(${p.id},'reverse')">Reverse</button>
            <button type="button" class="btn btn-ghost btn-sm" onclick="Finance.undoApPayment(${p.id},'void')">Void</button>
          ` : ""}
        </td>
      </tr>`;
      }).join("")}
    </tbody></table></div>`;
  }

  function openEntry(entryId) {
    const e = (apDetail?.entries || []).find(x => x.id === entryId);
    if (!e) return;
    let extra = "";
    if (e.entry_type === "bill") {
      extra = `${ctx.reviewRow("Bill amount", fmtPrice(e.bill_amount))}
        ${ctx.reviewRow("Debit note adj.", fmtPrice(e.debit_note_total))}
        ${ctx.reviewRow("Net payable", fmtPrice(e.net_payable))}
        ${e.bill_number ? ctx.reviewRow("Bill #", e.bill_number) : ""}`;
      if (e.details?.lines?.length) {
        extra += `<table class="data" style="margin-top:12px;font-size:13px;"><thead><tr><th>Product</th><th>Recv</th><th>Billed</th></tr></thead><tbody>
          ${e.details.lines.map(l => `<tr><td>${ctx.esc(l.our_product_id)}</td><td>${l.quantity_received}</td><td>${l.quantity_billed}</td></tr>`).join("")}
        </tbody></table>`;
      }
      if (e.details?.debit_notes?.length) {
        extra += `<p style="margin-top:12px;font-weight:600;font-size:13px;">Debit notes on this bill</p>
          <table class="data" style="font-size:13px;"><thead><tr><th>Type</th><th>Item</th><th>Note</th><th>Amount</th></tr></thead><tbody>
          ${e.details.debit_notes.map(d => `<tr><td>${ctx.esc(d.note_type)}</td><td>${ctx.esc(d.our_product_id || "—")}</td><td>${ctx.esc(d.notes || "—")}</td><td>${fmtPrice(d.payable_effect ?? d.amount)}</td></tr>`).join("")}
        </tbody></table>`;
      }
    }
    if (e.entry_type === "debit_note" && e.details?.debit_note) {
      const d = e.details.debit_note;
      extra = `${ctx.reviewRow("Type", d.note_type)}${d.our_product_id ? ctx.reviewRow("Product", d.our_product_id) : ""}${d.quantity ? ctx.reviewRow("Qty", d.quantity) : ""}${d.notes ? ctx.reviewRow("Note", d.notes) : ""}${ctx.reviewRow("Payable effect", fmtPrice(d.payable_effect ?? d.amount))}`;
    }
    if (e.entry_type === "payment") {
      extra = `${ctx.reviewRow("Payment ref", e.payment_ref || "—")}${e.payment_comment ? ctx.reviewRow("Comment", e.payment_comment) : ""}`;
      if (e.payment_receipt_url) extra += `<p style="margin-top:8px;"><a href="${ctx.esc(e.payment_receipt_url)}" target="_blank" class="btn btn-secondary btn-sm">View receipt</a></p>`;
    }
    if (e.entry_type === "payment_reversal") {
      extra = `${ctx.reviewRow("Reverses payment #", e.reverses_entry_id || "—")}${e.payment_ref ? ctx.reviewRow("Original ref", e.payment_ref) : ""}`;
    }
    const alreadyReversed = e.entry_type === "payment" && (apDetail?.entries || []).some(
      (x) => x.entry_type === "payment_reversal" && x.reverses_entry_id === e.id
    );
    const undoBtns = (e.entry_type === "payment" && !alreadyReversed && ctx.isAdmin?.())
      ? `<button class="btn btn-secondary" style="flex:1;" onclick="App.closeDetail();Finance.undoApPayment(${e.id},'reverse')">Reverse</button>
         <button class="btn btn-ghost" style="flex:1;" onclick="App.closeDetail();Finance.undoApPayment(${e.id},'void')">Void</button>`
      : "";
    ctx.openDetail(e.description, `
      <div class="review-grid">
        ${ctx.reviewRow("Type", e.entry_type)}
        ${ctx.reviewRow("Amount", fmtPrice(e.signed_amount))}
        ${ctx.reviewRow("Running balance", fmtPrice(e.running_balance))}
        ${ctx.reviewRow("When", fmtDocDate(e.display_date || e.value_date || e.created_at))}
        ${e.status ? ctx.reviewRow("Status", e.status) : ""}
        ${ctx.reviewRow("By", e.created_by_name)}
      </div>${extra}`,
      `${e.entry_type === "payment" && !alreadyReversed && ctx.can?.("ap.write")
        ? `<button class="btn btn-secondary" style="flex:1;" onclick="App.closeDetail();Finance.editApPayment(${e.id})">Edit</button>` : ""}
       ${undoBtns}<button class="btn btn-primary" style="flex:1;" onclick="App.closeDetail()">Close</button>`, "md");
  }

  async function openSettle() {
    if (!apDetail) return;
    if (!ctx.isAdmin?.() && !ctx.can?.("ap.write")) return ctx.toast?.("Not permitted", "error");
    const outstanding = Number(apDetail.outstanding) || 0;
    const title = document.querySelector("#settle-modal h3");
    if (title) title.textContent = "Pay";
    const footerBtn = document.querySelector("#settle-modal .btn-primary");
    if (footerBtn) footerBtn.textContent = "Pay";
    await loadPaidFromChoices();
    const modeOpts = paidFromSelectHtml("settle-mode", "settle-bal", currentVendor, "");
    document.getElementById("settle-body").innerHTML = `
      <div class="review-block" style="margin-bottom:16px;">
        ${ctx.reviewRow("Vendor", apDetail.vendor_label)}
        ${ctx.reviewRow("Due", fmtPrice(outstanding))}
      </div>
      ${modeOpts}
      <label class="label">Payment reference / ID</label>
      <input class="input" id="settle-ref" style="margin-bottom:12px;" placeholder="UTR, cheque #, etc." />
      <label class="label">Payment date</label>
      <input type="date" class="input" id="settle-date" value="${ctx.esc(localToday())}" required style="margin-bottom:12px;" />
      <label class="label">Amount (₹)</label>
      <input type="number" step="0.01" class="input" id="settle-amount" value="" placeholder="Enter amount" style="margin-bottom:8px;" oninput="Finance.onApSettleAmount()" />
      <p id="settle-over-hint" class="hidden" style="font-size:12px;color:var(--muted);margin:0 0 12px;">Extra will sit as credit on this vendor.</p>
      <label class="label">Comment (optional)</label>
      <input class="input" id="settle-comment" style="margin-bottom:12px;" />
      <label class="label">Upload payment receipt (optional)</label>
      <input type="file" class="input" accept=".pdf,image/*" onchange="Finance.setSettleFile(this.files[0])" />
      <span id="settle-file-label" style="font-size:12px;color:var(--muted);"></span>`;
    document.getElementById("settle-modal").classList.remove("hidden");
    settleFile = null;
    paintPaidFromBalance("settle-mode", "settle-bal");
  }

  function onApSettleAmount() {
    const due = Number(apDetail?.outstanding) || 0;
    const amount = parseFloat(document.getElementById("settle-amount")?.value || "0");
    const hint = document.getElementById("settle-over-hint");
    if (hint) hint.classList.toggle("hidden", !(amount > 0 && amount > due));
  }

  function setSettleFile(file) {
    settleFile = file || null;
    const el = document.getElementById("settle-file-label");
    if (el) el.textContent = file ? file.name : "";
  }

  function closeSettle() { document.getElementById("settle-modal")?.classList.add("hidden"); }

  async function submitSettle() {
    if (!currentVendor || !apDetail) return;
    const ref = (document.getElementById("settle-ref")?.value || "").trim();
    const amount = parseFloat(document.getElementById("settle-amount")?.value || "0");
    const comment = (document.getElementById("settle-comment")?.value || "").trim() || null;
    const modeRaw = document.getElementById("settle-mode")?.value || "";
    const picked = parsePaidFrom(modeRaw);
    if (paidFromChoices?.failed) return ctx.toast("Balance could not be loaded", "error");
    if (!picked) return ctx.toast("Choose paid from", "error");
    if (!ref) return ctx.toast("Enter payment reference", "error");
    if (!amount || amount <= 0) return ctx.toast("Enter valid amount", "error");
    const valueDate = (document.getElementById("settle-date")?.value || "").trim();
    if (!valueDate) return ctx.toast("Enter payment date", "error");
    const party = apDetail.vendor_label;
    const vid = currentVendor;
    ctx.showLoading?.();
    try {
      let key = null;
      if (settleFile) {
        const fd = new FormData();
        fd.append("vendor_id", String(currentVendor));
        fd.append("payment_ref", ref);
        fd.append("file", settleFile);
        const API = ctx.apiBase ? ctx.apiBase() : `${location.origin}/api/v1`;
        const h = {};
        if (sessionStorage.getItem("jc_auth_mode") === "admin") h["X-Admin-Key"] = sessionStorage.getItem("jc_admin_key") || "";
        else h["Authorization"] = `Bearer ${sessionStorage.getItem("jc_staff_token") || ""}`;
        const res = await fetch(`${API}/accounts-payable/upload-payment-receipt`, { method: "POST", headers: h, body: fd });
        if (!res.ok) throw new Error("Receipt upload failed");
        key = (await res.json()).key;
      }
      const body = {
        payment_ref: ref,
        amount,
        payment_receipt_key: key,
        comment,
        value_date: valueDate,
        paid_from_kind: picked.kind,
        paid_from_id: picked.id,
      };
      if (picked.kind === "account") body.payment_mode_id = picked.id;
      const saved = await postPayment(`/accounts-payable/vendor/${currentVendor}/settle`, body);
      ctx.invalidateCache?.("/accounts-payable");
      ctx.invalidateCache?.("/finance");
      closeSettle();
      ctx.toast("Paid", "success");
      await openVendorAp(vid);
      const bal = Number(apDetail?.outstanding) || 0;
      const modeName = paidFromName(modeRaw) || saved?.payment_mode || "";
      settleSuccess({
        title: "Paid",
        party,
        amount,
        balanceAfter: bal,
        valueDate,
        receipt: ref || (saved?.id ? `#${saved.id}` : ""),
        comment: comment || "",
        mode: modeName,
        modeLabel: "Paid from",
        reopenFn: `Finance.openVendorAp(${vid})`,
      });
      loadApList();
      loadOverviewSilent();
    } catch (e) { if (!e.cancelled) ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function showApFromVendor(vendorId) {
    if (!ctx.isAdmin?.() && !ctx.can?.("ap.read")) return ctx.toast?.("Not permitted", "error");
    App.closeDetail?.();
    ctx.showView?.("money");
    openVendorAp(vendorId);
  }

  function showArFromCustomer(customerId) {
    if (!ctx.isAdmin?.() && !ctx.can?.("ar.read")) return ctx.toast?.("Not permitted", "error");
    App.closeDetail?.();
    ctx.showView?.("money");
    openCustomerAr(customerId);
  }

  /* —— AR —— */
  async function loadArList() {
    if (!ctx.api) return ctx.toast?.("Finance not ready — hard refresh", "error");
    ctx.showLoading?.();
    try {
      customers = await ctx.api("/accounts-receivable", {}, 0);
      if (!Array.isArray(customers)) customers = [];
      renderArList();
    } catch (e) { ctx.toast?.(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function renderArList() {
    const el = document.getElementById("finance-ar-list");
    const sum = document.getElementById("finance-ar-summary");
    if (!el) return;
    refreshChipCounts();
    renderHubChrome();
    let list = rankParties(customers, "customer_label");
    if (!showSettled && !hubSearch.trim()) list = list.filter(c => Number(c.outstanding) > 0);
    const dueCustomers = customers.filter(c => Number(c.outstanding) > 0);
    const barCustomers = hubSearch.trim() ? list.filter(c => Number(c.outstanding) > 0) : dueCustomers;
    const totalOut = dueCustomers.reduce((s, c) => s + (Number(c.outstanding) || 0), 0);
    if (sum) {
      sum.innerHTML = `
        <div class="home-card fin-list-sum">
          <div class="fin-list-sum-top">
            <div>
              <span class="fin-pulse-label">To collect</span>
              <strong class="fin-list-sum-val">${fmtPriceShort(totalOut)}</strong>
              <span class="fin-list-sum-sub">${dueCustomers.length} customer${dueCustomers.length === 1 ? "" : "s"}</span>
            </div>
            <label class="fin-filter-chip ${showSettled ? "is-on" : ""}">
              <input type="checkbox" ${showSettled ? "checked" : ""} onchange="Finance.setShowSettled(this.checked)" />
              Show clear
            </label>
          </div>
          ${barCustomers.length ? hBarList(barCustomers.slice(0, 5), "customer_label", "outstanding") : ""}
        </div>`;
    }
    if (!list.length) {
      const q = hubSearch.trim();
      el.innerHTML = OrdersUI.emptyState({
        title: q ? "No matches" : (showSettled ? "No customer accounts" : "Nothing to collect"),
        sub: q
          ? "Try business name, contact, alias, phone, or city."
          : (showSettled ? "Create bills or set opening to open AR." : "Process customer orders to create bills."),
      });
      return;
    }
    el.innerHTML = `<div class="ord-card-list">${list.map(c => {
      const due = Number(c.outstanding) || 0;
      return dueRow({
        name: c.customer_label,
        amount: due,
        openFn: `Finance.openCustomerAr(${c.customer_id})`,
        settleFn: `Finance.openCustomerAr(${c.customer_id},{settle:true})`,
        cta: "Collect",
        settled: due <= 0,
      });
    }).join("")}</div>`;
  }

  async function openCustomerAr(customerId, opts = {}) {
    if (!ctx.isAdmin?.() && !ctx.can?.("ar.read")) return ctx.toast?.("Not permitted", "error");
    const sameParty = Number(currentCustomer) === Number(customerId);
    ctx.showLoading?.();
    try {
      arDetail = await ctx.api(`/accounts-receivable/customer/${customerId}`, {}, 0);
      if (opts && (opts.from != null || opts.to != null)) {
        arFromDate = opts.from || "";
        arToDate = opts.to || "";
      } else if (!sameParty) {
        arFromDate = "";
        arToDate = "";
        includeAgentEntries = false;
        arLedgerNewest = true;
      }
      currentCustomer = customerId;
      arTab = opts?.tab === "statement" || opts?.tab === "payments" ? opts.tab : "ledger";
      arExpandAll = true;
      arDetailGen += 1;
      arLineCache = { bills: {}, returns: {} };
      document.getElementById("finance-hub")?.classList.add("hidden");
      document.getElementById("finance-ar-detail")?.classList.remove("hidden");
      renderArDetail();
      ensureArExpandedLines();
      if (opts?.settle) openArSettle();
      App.updateGlobalBack?.();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function setArTab(tab) {
    arTab = tab;
    renderArDetail();
  }

  async function refreshOpenAr() {
    if (!currentCustomer) return;
    await openCustomerAr(currentCustomer, { tab: arTab });
  }

  function renderArDetail() {
    const hero = document.getElementById("finance-ar-hero");
    const body = document.getElementById("finance-ar-body");
    if (!arDetail || !body) return;
    const outstanding = Number(arDetail.outstanding) || 0;
    const dueLine = outstanding > 0
      ? `${fmtPrice(outstanding)} due`
      : outstanding < 0
        ? `Credit ${fmtPrice(Math.abs(outstanding))}`
        : "Clear";
    const phones = [arDetail.phone, arDetail.secondary_phone].map(p => String(p || "").trim()).filter(Boolean);
    if (hero) {
      hero.innerHTML = HubUI.pageHero({
        title: arDetail.customer_label,
        sub: `Collect · ${dueLine}${phones.length ? " · " + phones.join(" · ") : ""}`,
        actionsHtml: `
            ${(ctx.can?.("customer_orders.write") || ctx.isAdmin?.()) ? `<button class="btn btn-primary" onclick="CustomerOrders.openOfflineWizard(${currentCustomer})">Create order</button>` : ""}
            ${(ctx.isAdmin?.() || ctx.can?.("ar.write")) ? `<button class="btn btn-primary" onclick="Finance.openArSettle()">Collect</button>` : ""}
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;">From <input id="ar-ledger-from" class="input" type="date" value="${ctx.esc(arFromDate)}" onchange="Finance.setArFrom(this.value)" style="width:150px;" /></label>
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;">To <input id="ar-ledger-to" class="input" type="date" value="${ctx.esc(arToDate)}" onchange="Finance.setArTo(this.value)" style="width:150px;" /></label>
            <button class="btn btn-secondary" onclick="Finance.printCustomerLedger()">Print</button>
            <button class="btn btn-secondary" onclick="Finance.downloadCustomerLedger()">PDF</button>
            <button class="btn btn-secondary" onclick="Finance.excelCustomerLedger()">Excel</button>
            ${ctx.isAdmin?.() ? `<button class="btn btn-secondary" onclick="Finance.setArOpeningBalance()">Set opening</button>` : ""}
            <button class="btn btn-secondary" onclick="App.openCustomerDetail(${currentCustomer})">Open customer</button>`,
      });
    }
    const tabs = `
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <div class="fin-tabs">
          <button type="button" class="fin-tab ${arTab === "statement" ? "is-active" : ""}" onclick="Finance.setArTab('statement')">Statement</button>
          <button type="button" class="fin-tab ${arTab === "ledger" ? "is-active" : ""}" onclick="Finance.setArTab('ledger')">Ledger</button>
          <button type="button" class="fin-tab ${arTab === "payments" ? "is-active" : ""}" onclick="Finance.setArTab('payments')">Payments</button>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" onclick="Finance.toggleArDetails()">${arExpandAll ? "Hide details" : "View details"}</button>
        <button type="button" class="btn btn-sm ${arLedgerNewest ? "btn-secondary" : "btn-primary"}" onclick="Finance.toggleArLedgerOrder()">${arLedgerNewest ? "Oldest first" : "Newest first"}</button>
      </div>`;
    let content = "";
    if (arTab === "statement") content = renderArStatement();
    else if (arTab === "payments") content = renderArPayments();
    else content = renderArLedgerFlat();
    const creditRows = arDetail.credit_unlimited
      ? ctx.reviewRow("Credit limit", "Unlimited")
      : `${ctx.reviewRow("Credit limit", fmtPrice(arDetail.credit_limit))}
         ${ctx.reviewRow("Credit left", fmtPrice(arDetail.credit_left))}
         ${arDetail.credit_override ? ctx.reviewRow("Override", "Allowed") : ""}`;

    body.innerHTML = `
      <div class="review-grid" style="margin-bottom:20px;">
        ${ctx.reviewRow("Due", fmtPrice(arDetail.outstanding))}
        ${creditRows}
        ${ctx.reviewRow("Opening", fmtPrice(arDetail.opening_total || "0"))}
        ${ctx.reviewRow("Opening as on", arDetail.opening_as_on)}
        ${ctx.reviewRow("Total bills", fmtPrice(arDetail.bill_total))}
        ${ctx.reviewRow("Collected", fmtPrice(arDetail.payment_total))}
        ${ctx.reviewRow("Credit notes", fmtPrice(arDetail.credit_total || 0))}
      </div>
      <div style="margin-bottom:12px;">${tabs}</div>
      ${realEntriesBar("ar")}
      ${content}`;
  }

  function setArFrom(value) {
    arFromDate = String(value || "");
    renderArDetail();
  }

  function setArTo(value) {
    arToDate = String(value || "");
    renderArDetail();
  }

  function entryInArRange(entry) {
    if (!arFromDate && !arToDate) return true;
    const day = entryDay(entry);
    if (!day) return false;
    if (arFromDate && day < arFromDate) return false;
    if (arToDate && day > arToDate) return false;
    return true;
  }

  function ledgerPdfQuery() {
    const parts = [];
    parts.push("order=" + (arLedgerNewest ? "newest" : "oldest"));
    if (arExpandAll) parts.push("details=1");
    if (arFromDate) parts.push("from_date=" + encodeURIComponent(arFromDate));
    if (arToDate) parts.push("to_date=" + encodeURIComponent(arToDate));
    if (includeAgentEntries) parts.push("include_agent=1");
    return parts.length ? `?${parts.join("&")}` : "";
  }

  async function printCustomerLedger() {
    if (!currentCustomer) return;
    ctx.showLoading?.();
    try {
      await DocShare.openPdf(`/share/statements/ar/${currentCustomer}/pdf${ledgerPdfQuery()}`, { print: true, filename: "ledger.pdf" });
    } catch (e) { ctx.toast(e.message || "Could not print the ledger", "error"); }
    finally { ctx.hideLoading?.(); }
  }

  async function downloadCustomerLedger() {
    if (!currentCustomer) return;
    ctx.showLoading?.();
    try {
      await DocShare.openPdf(`/share/statements/ar/${currentCustomer}/pdf${ledgerPdfQuery()}`, { print: false, filename: "ledger.pdf" });
    } catch (e) { ctx.toast(e.message || "Could not download the ledger", "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function excelCustomerLedger() {
    if (!currentCustomer || !arDetail) return ctx.toast("Open a party first", "error");
    const typeLabel = { bill: "Bill", credit_note: "Credit Note", opening_balance: "Opening", payment: "Payment", payment_reversal: "Reversal" };
    const rows = [["Date", "Type", "Particulars", "Sales", "Receipt", "Balance"]];
    for (const e of arLedgerRows()) {
      const cells = salesReceiptAmounts(e);
      rows.push([
        fmtDocDate(e.display_date || e.value_date || e.created_at),
        typeLabel[e.entry_type] || e.entry_type || "",
        e.display_name || e.description || "",
        cells.sales,
        cells.receipt,
        e.running_balance,
      ]);
    }
    const name = String(arDetail.customer_label || "party-ledger").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "party-ledger";
    Xlsx.download(`${name}.xlsx`, rows);
  }

  function shareArStatement() {
    if (!currentCustomer) return;
    DocShare.shareFlow({
      kind: "ar_statement",
      id: currentCustomer,
      filename: `ar_${currentCustomer}.pdf`,
      caption: `Statement — ${arDetail?.customer_label || ""}`,
    });
  }

  function shareApStatement() {
    if (!currentVendor) return;
    DocShare.shareFlow({
      kind: "ap_statement",
      id: currentVendor,
      filename: `ap_${currentVendor}.pdf`,
      caption: `Statement — ${apDetail?.vendor_label || ""}`,
    });
  }

  async function setArOpeningBalance() {
    if (!currentCustomer || !arDetail) return;
    const today = new Date().toISOString().slice(0, 10);
    const cid = currentCustomer;
    ctx.openDetail("Opening", `
      <p style="color:var(--muted);font-size:13px;margin:0 0 16px;">Tally start they owed. Use 0 to clear. Negative = they had a credit as of this date. Not Due (Due = opening + bills − collected).</p>
      <label class="label">Opening (₹)</label>
      <input type="number" step="0.01" class="input" id="ar-ob-amt" value="${ctx.esc(arDetail.opening_total || "0")}" style="margin-bottom:12px;" />
      <label class="label">As on date</label>
      <input type="date" class="input" id="ar-ob-as-on" value="${ctx.esc(arDetail.opening_as_on || today)}" />
    `, `
      <button class="btn btn-secondary" onclick="App.closeDetail()">Cancel</button>
      <button class="btn btn-primary" style="flex:1;" onclick="Finance.saveArOpeningBalance(${cid})">Save</button>
    `, "sm");
  }

  async function saveArOpeningBalance(customerId) {
    const amount = parseFloat(document.getElementById("ar-ob-amt")?.value || "0");
    const asOn = (document.getElementById("ar-ob-as-on")?.value || "").trim();
    // AR opening balance is signed (positive = customer owes us, negative = we owe
    // them a starting credit) — the backend schema/service fully support negative
    // here (unlike AP's opening balance, which is genuinely non-negative-only), so
    // don't floor it at 0.
    if (!Number.isFinite(amount)) return ctx.toast("Enter a valid amount", "error");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOn)) return ctx.toast("Pick a valid date", "error");
    ctx.showLoading?.();
    try {
      await ctx.api(`/accounts-receivable/customer/${customerId}/opening-balance`, {
        method: "POST",
        body: JSON.stringify({ amount, as_on: asOn }),
      });
      ctx.invalidateCache?.("/accounts-receivable");
      ctx.invalidateCache?.("/customers");
      ctx.toast("Opening saved", "success");
      App.closeDetail?.();
      await openCustomerAr(customerId);
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

// @slice 04-setApOpeningBalance
  async function setApOpeningBalance() {
    if (!currentVendor || !apDetail) return;
    const today = new Date().toISOString().slice(0, 10);
    const vid = currentVendor;
    ctx.openDetail("Opening", `
      <p style="color:var(--muted);font-size:13px;margin:0 0 16px;">Tally start you owed this vendor. Use 0 to clear. Not Due (Due = opening + bills − paid).</p>
      <label class="label">Opening (₹)</label>
      <input type="number" step="0.01" min="0" class="input" id="ap-ob-amt" value="${ctx.esc(apDetail.opening_total || "0")}" style="margin-bottom:12px;" />
      <label class="label">As on date</label>
      <input type="date" class="input" id="ap-ob-as-on" value="${ctx.esc(apDetail.opening_as_on || today)}" />
    `, `
      <button class="btn btn-secondary" onclick="App.closeDetail()">Cancel</button>
      <button class="btn btn-primary" style="flex:1;" onclick="Finance.saveApOpeningBalance(${vid})">Save</button>
    `, "sm");
  }

  async function saveApOpeningBalance(vendorId) {
    const amount = parseFloat(document.getElementById("ap-ob-amt")?.value || "0");
    const asOn = (document.getElementById("ap-ob-as-on")?.value || "").trim();
    if (!Number.isFinite(amount) || amount < 0) return ctx.toast("Enter a valid amount", "error");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOn)) return ctx.toast("Pick a valid date", "error");
    ctx.showLoading?.();
    try {
      await ctx.api(`/accounts-payable/vendor/${vendorId}/opening-balance`, {
        method: "POST",
        body: JSON.stringify({ amount, as_on: asOn }),
      });
      ctx.invalidateCache?.("/accounts-payable");
      ctx.invalidateCache?.("/vendors");
      ctx.toast("Opening saved", "success");
      App.closeDetail?.();
      await openVendorAp(vendorId);
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function setRealEntriesOnly(on) {
    realEntriesOnly = !!on;
    renderArDetail?.();
    renderApDetail?.();
  }

  function setIncludeAgentEntries(on) {
    includeAgentEntries = !!on;
    renderArDetail?.();
  }

  function realEntriesBar(kind) {
    const agent = kind === "ar" ? (arDetail?.commission_agent_name || "") : "";
    const agentBox = agent
      ? `<label style="display:inline-flex;gap:6px;align-items:center;margin:0 0 12px 16px;font-size:13px;">
      <input type="checkbox" ${includeAgentEntries ? "checked" : ""} onchange="Finance.setIncludeAgentEntries(this.checked)" />
      Include ${ctx.esc(agent)} entries
    </label>`
      : "";
    return `<label style="display:inline-flex;gap:6px;align-items:center;margin:0 0 12px;font-size:13px;">
      <input type="checkbox" ${realEntriesOnly ? "checked" : ""} onchange="Finance.setRealEntriesOnly(this.checked)" />
      Real entries only
    </label>${agentBox}`;
  }

  function moneyEntryIsVoid(e) {
    const status = String(e.status || "").toLowerCase();
    if (status === "voided" || status === "cancelled") return true;
    const type = String(e.entry_type || "").toLowerCase();
    if (type.includes("reversal")) return true;
    if (e.reversed) return true;
    const title = String(e.display_name || e.description || "").toLowerCase();
    if (title.startsWith("cancelled") || title.startsWith("void")) return true;
    return false;
  }

  function visibleMoneyEntries(entries) {
    let list = entries || [];
    if (!includeAgentEntries) list = list.filter(e => !e.on_agent);
    if (!realEntriesOnly) return list;
    const reversed = new Set();
    for (const e of list) {
      if (e.reverses_entry_id) reversed.add(e.reverses_entry_id);
    }
    return list.filter(e => !moneyEntryIsVoid(e) && !reversed.has(e.id));
  }

  function stampRunningBalance(entries) {
    const chrono = [...(entries || [])].sort((a, b) => {
      const da = entryDay(a);
      const db = entryDay(b);
      if (da !== db) return da < db ? -1 : 1;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
    let run = 0;
    const stamped = new Map();
    for (const e of chrono) {
      if (!e.memo) {
        const signed = Number(e.signed_amount);
        run += Number.isFinite(signed) ? signed : (Number(e.amount) || 0);
      }
      if (e.id != null) stamped.set(e.id, Math.round(run * 100) / 100);
    }
    return (entries || []).map(e => stamped.has(e.id) ? { ...e, running_balance: stamped.get(e.id) } : e);
  }

  function liveMoneyEntries(entries) {
    return stampRunningBalance(visibleMoneyEntries(entries));
  }

  async function pool(items, limit, fn) {
    const queue = items.slice();
    const n = Math.min(limit, queue.length);
    if (!n) return;
    await Promise.all(Array.from({ length: n }, async () => {
      while (queue.length) await fn(queue.shift());
    }));
  }

  async function toggleArDetails() {
    if (!arDetail) return;
    if (arExpandAll) {
      arExpandAll = false;
      arDetailGen += 1;
      renderArDetail();
      return;
    }
    arExpandAll = true;
    arDetailGen += 1;
    renderArDetail();
    await ensureArExpandedLines();
  }

  async function ensureArExpandedLines() {
    if (!arDetail || !arExpandAll) return;
    const gen = arDetailGen;
    const entries = arDetail.entries || [];
    const billIds = [...new Set(entries.map(e => e.bill_id).filter(Boolean))].filter(id => !arLineCache.bills[id]);
    const returnIds = [...new Set(entries.map(e => e.return_id).filter(Boolean))].filter(id => !arLineCache.returns[id]);
    await pool(billIds, 6, async (id) => {
      if (gen !== arDetailGen) return;
      try {
        arLineCache.bills[id] = await ctx.api(`/customer-orders/bills/${id}`, {}, 0);
      } catch {
        arLineCache.bills[id] = { lines: [], error: true };
      }
    });
    await pool(returnIds, 6, async (id) => {
      if (gen !== arDetailGen) return;
      try {
        arLineCache.returns[id] = await ctx.api(`/customer-returns/${id}`, {}, 0);
      } catch {
        arLineCache.returns[id] = { lines: [], error: true };
      }
    });
    if (gen !== arDetailGen || !arExpandAll) return;
    renderArDetail();
  }

  function arExpandedRow(e, colspan) {
    if (!arExpandAll || (!e.bill_id && !e.return_id)) return "";
    const doc = e.bill_id ? arLineCache.bills[e.bill_id] : arLineCache.returns[e.return_id];
    if (!doc) {
      return `<tr><td colspan="${colspan}" style="background:#f8fafc;font-size:12px;color:var(--muted);padding:8px 12px;">Loading lines…</td></tr>`;
    }
    if (doc.error) {
      return `<tr><td colspan="${colspan}" style="font-size:12px;color:var(--danger);padding:8px 12px;">Could not load lines</td></tr>`;
    }
    const lines = doc.lines || [];
    let table = "";
    if (e.bill_id) {
      const body = lines.map(ln => `<tr>
        <td>${ctx.esc(ln.our_product_id)}</td>
        <td>${ln.quantity_shipped}</td>
        <td>${fmtPrice(ln.unit_price)}</td>
        <td>${ln.discount_percent ? ctx.esc(String(ln.discount_percent)) + "%" : "—"}</td>
        <td>${fmtPrice(ln.net_rate)}</td>
        <td>${fmtPrice(ln.line_total)}</td>
      </tr>`).join("") || `<tr><td colspan="6">No lines</td></tr>`;
      const charges = (doc.additional_charges || []).filter(c => Number(c.amount) > 0)
        .map(c => `${ctx.esc(c.name)} ${fmtPrice(c.amount)}`).join(" · ");
      const freight = moneyChargeLabel(doc);
      const extra = [freight, charges, doc.narration ? ctx.esc(doc.narration) : ""].filter(Boolean).join(" · ");
      table = `${extra ? `<div style="font-size:12px;margin-bottom:6px;">${extra}</div>` : ""}
        <table class="data fin-mini"><thead><tr>
          <th>Item</th><th>Qty</th><th>Rate</th><th>Disc</th><th>Net</th><th>Total</th>
        </tr></thead><tbody>${body}</tbody></table>`;
    } else {
      const body = lines.map(ln => `<tr>
        <td>${ctx.esc(ln.our_product_id)}</td>
        <td>${ln.quantity_returned ?? "—"}</td>
        <td>${fmtPrice(ln.sold_unit_price)}</td>
        <td>${fmtPrice(ln.line_calculated)}</td>
      </tr>`).join("") || `<tr><td colspan="4">No lines</td></tr>`;
      table = `<table class="data fin-mini"><thead><tr>
          <th>Item</th><th>Qty</th><th>Rate</th><th>Amount</th>
        </tr></thead><tbody>${body}</tbody></table>`;
    }
    return `<tr><td colspan="${colspan}" style="background:#f8fafc;padding:8px 12px;">${table}</td></tr>`;
  }

  function toggleArLedgerOrder() {
    arLedgerNewest = !arLedgerNewest;
    renderArDetail();
  }

  function arLedgerRows() {
    const rows = liveMoneyEntries(arDetail.entries).filter(entryInArRange);
    return arLedgerNewest ? newestFirst(rows) : oldestFirst(rows);
  }

  function arMoneyTable() {
    const rows = arLedgerRows();
    if (!rows.length) {
      return OrdersUI.emptyState({
        title: arFromDate || arToDate ? "Nothing in these dates" : "No entries yet",
        sub: arFromDate || arToDate ? "Clear From or To to see the whole ledger." : "Bills and receipts appear here in date order.",
      });
    }
    const typeLabel = { bill: "Bill", credit_note: "Credit Note", opening_balance: "Opening", payment: "Payment", payment_reversal: "Reversal" };
    const badgeFor = (type) => (
      type === "credit_note" ? "badge-green"
        : type === "opening_balance" ? "badge-blue"
          : type === "bill" ? "badge-amber"
            : type === "payment_reversal" ? "badge-red"
              : "badge-green"
    );
    return `<div class="card table-wrap"><table class="data"><thead><tr>
      <th>Date</th><th>Type</th><th>Particulars</th><th>Sales</th><th>Receipt</th><th>Balance</th>
    </tr></thead><tbody>
      ${rows.map(e => {
        const cells = salesReceiptAmounts(e);
        return `<tr>
        <td style="font-size:12px;">${fmtDocDate(e.display_date || e.value_date || e.created_at)}</td>
        <td><span class="badge ${badgeFor(e.entry_type)}">${typeLabel[e.entry_type] || ctx.esc(e.entry_type || "")}</span></td>
        <td>${ctx.esc(e.display_name || e.description)}${moneyDocButton(e)}</td>
        <td>${moneyAmountCell(cells.sales)}</td>
        <td>${moneyAmountCell(cells.receipt)}</td>
        <td><strong>${fmtPrice(e.running_balance)}</strong></td>
      </tr>${arExpandedRow(e, 6)}`;
      }).join("")}
    </tbody></table></div>`;
  }

  function renderArStatement() {
    return arMoneyTable();
  }

  function moneyChargeLabel(doc) {
    if (!doc || !(Number(doc.freight_charges) > 0)) return "";
    const mode = doc.transport_mode || (doc.freight_agent_id || doc.freight_agent_name ? "bus" : "transport");
    if (mode === "bus") {
      const agent = doc.freight_agent_name ? ` · ${ctx.esc(doc.freight_agent_name)}` : "";
      return `Freight ${fmtPrice(doc.freight_charges)}${agent}`;
    }
    const receipt = doc.transport_receipt_number ? ` · ${ctx.esc(doc.transport_receipt_number)}` : "";
    return `Transport ${fmtPrice(doc.freight_charges)}${receipt}`;
  }

  function moneyDocButton(e) {
    if (e.return_id) return ` <button type="button" class="btn btn-ghost btn-sm" onclick="event.stopPropagation();Returns.openReturn(${e.return_id})">View</button>`;
    if (e.bill_id) return ` <button type="button" class="btn btn-ghost btn-sm" onclick="event.stopPropagation();Finance.viewCustomerBill(${e.bill_id})">View detail</button> <button type="button" class="btn btn-ghost btn-sm" onclick="event.stopPropagation();App.rememberLedgerReturn('money', ${currentCustomer});CustomerOrders.openEditBill(${e.bill_id})">Edit</button> <button type="button" class="btn btn-ghost btn-sm" onclick="event.stopPropagation();CustomerOrders.cancelBill(${e.bill_id}, true)">Cancel</button> <button type="button" class="btn btn-ghost btn-sm" onclick="event.stopPropagation();CustomerOrders.openBillDoc(${e.bill_id}, false)">Download</button> <button type="button" class="btn btn-ghost btn-sm" onclick="event.stopPropagation();CustomerOrders.printStoredBill(${e.bill_id})">Print</button> <button type="button" class="btn btn-ghost btn-sm" onclick="event.stopPropagation();CustomerOrders.openBillOnWhatsApp(${e.bill_id})">WhatsApp</button>`;
    return "";
  }

  async function viewCustomerBill(billId) {
    try {
      const bill = await ctx.api(`/customer-orders/bills/${billId}`, {}, 0);
      const lines = (bill.lines || []).map(ln => `<tr>
        <td>${ctx.esc(ln.our_product_id)}</td>
        <td>${ln.quantity_shipped}</td>
        <td>${fmtPrice(ln.unit_price)}</td>
        <td>${ln.discount_percent ? ctx.esc(String(ln.discount_percent)) + "%" : "—"}</td>
        <td>${fmtPrice(ln.net_rate)}</td>
        <td>${fmtPrice(ln.line_total)}</td>
      </tr>`).join("");
      const charges = (bill.additional_charges || []).filter(c => Number(c.amount) > 0)
        .map(c => `<div>${ctx.esc(c.name)} ${fmtPrice(c.amount)}</div>`).join("");
      const html = `<div class="card" style="padding:12px;margin-bottom:12px;">
        <div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <div><strong>${ctx.esc(bill.display_name || bill.bill_number || "Bill")}</strong>
            <div style="font-size:13px;color:var(--muted);">${ctx.esc(fmtDocDate(bill.display_date || bill.bill_date || bill.created_at))}${bill.status ? " · " + ctx.esc(bill.status) : ""}</div>
            ${bill.narration ? `<div style="margin-top:4px;color:#b91c1c;font-weight:700;">${ctx.esc(bill.narration)}</div>` : ""}
          </div>
          <div style="text-align:right;"><div style="font-size:12px;color:var(--muted);">Total</div><strong>${fmtPrice(bill.grand_total)}</strong></div>
        </div>
        ${moneyChargeLabel(bill) ? `<div style="margin-top:8px;font-size:13px;">${moneyChargeLabel(bill)}</div>` : ""}
        ${charges ? `<div style="margin-top:4px;font-size:13px;">${charges}</div>` : ""}
      </div>
      <div class="card table-wrap"><table class="data"><thead><tr>
        <th>Item</th><th>Qty</th><th>Rate</th><th>Disc</th><th>Net</th><th>Total</th>
      </tr></thead><tbody>${lines || `<tr><td colspan="6">No lines</td></tr>`}</tbody></table></div>`;
      ctx.openDetail?.(`Bill ${bill.bill_number || billId}`, html, ctx.detailFooterChild ? ctx.detailFooterChild() : `<button class="btn btn-secondary" onclick="App.detailBack()">← Back</button>`, "lg", { push: true });
    } catch (e) { ctx.toast(e.message, "error"); }
  }

  function renderArLedgerFlat() {
    return arMoneyTable();
  }

  function reversedPaymentIds(entries) {
    const ids = new Set();
    for (const e of entries || []) {
      if (e.entry_type === "payment_reversal" && e.reverses_entry_id) ids.add(e.reverses_entry_id);
    }
    return ids;
  }

  function renderArPayments() {
    const entries = liveMoneyEntries(arDetail.entries).filter(entryInArRange);
    const reversed = reversedPaymentIds(arDetail.entries || []);
    const pays = newestFirst(entries.filter(e => e.entry_type === "payment" || e.entry_type === "payment_reversal"));
    if (!pays.length) return OrdersUI.emptyState({ title: "No payments yet", sub: "Collect above. NC, cash, and ICICI stay in their own account." });
    return `<div class="card table-wrap"><table class="data"><thead><tr>
      <th>When</th><th>Account</th><th>Reference</th><th>Comment</th><th>Amount</th><th>Balance</th><th></th>
    </tr></thead><tbody>
      ${pays.map(p => {
        const isRev = p.entry_type === "payment_reversal";
        const undone = reversed.has(p.id);
        return `<tr>
        <td style="font-size:12px;">${fmtDocDate(p.display_date || p.value_date || p.created_at)}</td>
        <td><strong>${ctx.esc(p.payment_mode || "—")}</strong></td>
        <td><strong>${ctx.esc(p.payment_ref || p.display_name || "—")}</strong>
          ${isRev ? ` <span class="badge badge-amber">Reversal</span>` : ""}
          ${undone ? ` <span class="badge badge-amber">Reversed</span>` : ""}
        </td>
        <td>${ctx.esc(p.payment_comment || p.description || "—")}</td>
        <td>${fmtPrice(p.signed_amount)}</td>
        <td>${fmtPrice(p.running_balance)}</td>
        <td style="white-space:nowrap;display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;">
          ${!isRev && !undone && ctx.can?.("ar.write") ? `<button type="button" class="btn btn-secondary btn-sm" onclick="Finance.editArPayment(${p.id})">Edit</button>` : ""}
          ${!isRev && !undone && ctx.isAdmin?.() ? `
            <button type="button" class="btn btn-secondary btn-sm" onclick="Finance.undoArPayment(${p.id},'reverse')">Reverse</button>
            <button type="button" class="btn btn-ghost btn-sm" onclick="Finance.undoArPayment(${p.id},'void')">Void</button>
          ` : ""}
        </td>
      </tr>`;
      }).join("")}
    </tbody></table></div>`;
  }

  async function undoArPayment(entryId, mode, customerId) {
    if (!ctx.isAdmin?.()) return;
    const cid = customerId || currentCustomer;
    if (!cid) return;
    const label = mode === "void" ? "Void" : "Reverse";
    const reason = prompt(`${label} this payment — reason (required):`);
    if (reason == null) return;
    if (!String(reason).trim()) return ctx.toast("Reason required", "error");
    if (!confirm(`${label} payment #${entryId}? Due will go back up.`)) return;
    window.__jcCancelKey = "";
    ctx.showLoading?.();
    try {
      await ctx.api(`/accounts-receivable/payments/${entryId}/${mode}`, {
        method: "POST",
        body: JSON.stringify({ reason: String(reason).trim() }),
      });
      ctx.invalidateCache?.("/accounts-receivable");
      ctx.invalidateCache?.("/finance");
      ctx.toast(`${label}d`, "success");
      App.closeDetail?.();
      ctx.showView?.("money");
      await openCustomerAr(cid);
      loadArList();
      loadOverviewSilent();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  async function undoApPayment(entryId, mode, vendorId) {
    if (!ctx.isAdmin?.()) return;
    const vid = vendorId || currentVendor;
    if (!vid) return;
    const label = mode === "void" ? "Void" : "Reverse";
    const reason = prompt(`${label} this payment — reason (required):`);
    if (reason == null) return;
    if (!String(reason).trim()) return ctx.toast("Reason required", "error");
    if (!confirm(`${label} payment #${entryId}? Due will go back up.`)) return;
    window.__jcCancelKey = "";
    ctx.showLoading?.();
    try {
      await ctx.api(`/accounts-payable/payments/${entryId}/${mode}`, {
        method: "POST",
        body: JSON.stringify({ reason: String(reason).trim() }),
      });
      ctx.invalidateCache?.("/accounts-payable");
      ctx.invalidateCache?.("/finance");
      ctx.toast(`${label}d`, "success");
      App.closeDetail?.();
      ctx.showView?.("money");
      await openVendorAp(vid);
      loadApList();
      loadOverviewSilent();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  async function openArSettle() {
    if (!arDetail) return;
    if (!ctx.isAdmin?.() && !ctx.can?.("ar.write")) return ctx.toast?.("Not permitted", "error");
    const outstanding = Number(arDetail.outstanding) || 0;
    let paymentModesLoadFailed = false;
    try {
      paymentModes = await ctx.api("/payment-modes?active_only=true", {}, 30000) || [];
      await loadBookBalances();
    } catch (e) {
      paymentModes = [];
      paymentModesLoadFailed = true;
      ctx.toast?.(e.message || "Could not load payment modes", "error");
    }
    const modeOpts = paymentModesLoadFailed
      ? `<p style="font-size:13px;color:var(--danger);margin:0 0 12px;">Couldn't load payment modes — <a href="#" onclick="event.preventDefault();Finance.openArSettle()">retry</a>. You can still collect; you'll be asked for a mode if one is required.</p>`
      : paymentModes.length
      ? `<label class="label">Payment mode</label>
        <select class="input" id="ar-settle-mode" style="margin-bottom:4px;width:100%;" onchange="Finance.paintPickedBalance('ar-settle-mode','ar-settle-bal')">
          <option value="">— Select mode —</option>
          ${paymentModes.map(m => `<option value="${m.id}">${ctx.esc(m.name)}</option>`).join("")}
        </select>
        <p id="ar-settle-bal" style="${BALANCE_RED}display:none;margin:0 0 4px;"></p>
        <p style="font-size:12px;color:var(--muted);margin:0 0 12px;">Add modes in Setup → Payment Modes.</p>`
      : `<p style="font-size:13px;color:var(--muted);margin:0 0 12px;">No payment modes yet — <button type="button" class="btn btn-ghost btn-sm" onclick="Finance.closeArSettle();App.showView('setup');App.showSetupTab('paymodes')">add in Setup</button></p>`;
    document.getElementById("ar-settle-body").innerHTML = `
      <div class="review-block" style="margin-bottom:16px;">
        ${ctx.reviewRow("Customer", arDetail.customer_label)}
        ${ctx.reviewRow(outstanding < 0 ? "Credit" : "Due", outstanding < 0 ? fmtPrice(Math.abs(outstanding)) : fmtPrice(outstanding))}
      </div>
      ${collectDateHtml("ar-settle-date")}
      ${modeOpts}
      <label class="label">Amount (₹)</label>
      <input type="number" step="0.01" class="input" id="ar-settle-amount" value="" placeholder="Enter amount" style="margin-bottom:8px;" oninput="Finance.onArSettleAmount()" />
      <p id="ar-settle-over-hint" class="hidden" style="font-size:12px;color:var(--muted);margin:0 0 12px;">Extra will sit as credit on this customer.</p>
      <label class="label">Payment reference (optional)</label>
      <input class="input" id="ar-settle-ref" style="margin-bottom:12px;" placeholder="UTR, cheque #…" />
      <label class="label">Comment (optional)</label>
      <input class="input" id="ar-settle-comment" />`;
    document.getElementById("ar-settle-modal").classList.remove("hidden");
    const title = document.querySelector("#ar-settle-modal h3");
    if (title) title.textContent = "Collect";
    const footerBtn = document.querySelector("#ar-settle-modal .btn-primary");
    if (footerBtn) footerBtn.textContent = "Collect";
  }

  function onArSettleAmount() {
    const due = Number(arDetail?.outstanding) || 0;
    const amount = parseFloat(document.getElementById("ar-settle-amount")?.value || "0");
    const hint = document.getElementById("ar-settle-over-hint");
    if (!hint) return;
    const createsCredit = amount > 0 && (due <= 0 || amount > due);
    hint.classList.toggle("hidden", !createsCredit);
    if (!createsCredit) return;
    hint.textContent = due > 0
      ? "Extra will sit as credit on this customer."
      : "Nothing is due — this amount will sit as credit.";
  }

  function closeArSettle() { document.getElementById("ar-settle-modal")?.classList.add("hidden"); }

  async function submitArSettle() {
    if (!currentCustomer || !arDetail) return;
    const ref = (document.getElementById("ar-settle-ref")?.value || "").trim();
    const amount = parseFloat(document.getElementById("ar-settle-amount")?.value || "0");
    const comment = (document.getElementById("ar-settle-comment")?.value || "").trim() || null;
    const modeRaw = document.getElementById("ar-settle-mode")?.value || "";
    const payment_mode_id = modeRaw ? parseInt(modeRaw, 10) : null;
    if (paymentModes.length && !payment_mode_id) return ctx.toast("Select payment mode", "error");
    if (!amount || amount <= 0) return ctx.toast("Enter valid amount", "error");
    const valueDate = (document.getElementById("ar-settle-date")?.value || "").trim();
    if (!valueDate) return ctx.toast("Enter collection date", "error");
    rememberCollectDate("ar-settle-date");
    const party = arDetail.customer_label;
    const cid = currentCustomer;
    ctx.showLoading?.();
    try {
      const body = { amount, comment, payment_ref: ref || null, value_date: valueDate };
      if (payment_mode_id) body.payment_mode_id = payment_mode_id;
      const saved = await postPayment(`/accounts-receivable/customer/${currentCustomer}/settle`, body);
      ctx.invalidateCache?.("/accounts-receivable");
      ctx.invalidateCache?.("/finance");
      closeArSettle();
      ctx.toast("Collected", "success");
      await openCustomerAr(cid);
      const modeName = paymentModes.find(m => m.id === payment_mode_id)?.name || saved?.payment_mode || "";
      settleSuccess({
        title: "Collected",
        party,
        amount,
        balanceAfter: Number(arDetail?.outstanding) || 0,
        valueDate,
        receipt: ref || (saved?.id ? `#${saved.id}` : saved?.payment_ref || ""),
        comment: comment || saved?.payment_comment || "",
        mode: modeName,
        reopenFn: `Finance.openCustomerAr(${cid})`,
      });
      loadArList();
      loadOverviewSilent();
    } catch (e) { if (!e.cancelled) ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  /* —— Expenses —— */
  function renderExpenseFilters() {
    const el = document.getElementById("finance-expense-filters");
    if (!el) return;
    el.innerHTML = `
      <label class="fin-exp-field"><span>From</span>
        <input type="date" class="input" id="fin-exp-from" value="${ctx.esc(expenseFilters.from_date)}" onchange="Finance.onExpenseFilterChange()" /></label>
      <label class="fin-exp-field"><span>To</span>
        <input type="date" class="input" id="fin-exp-to" value="${ctx.esc(expenseFilters.to_date)}" onchange="Finance.onExpenseFilterChange()" /></label>
      <label class="fin-exp-field"><span>Head</span>
        <select class="input" id="fin-exp-cat" onchange="Finance.onExpenseFilterChange()">
          <option value="">All</option>
          ${expenseCategoryOptions().map(c =>
            `<option value="${ctx.esc(c)}" ${expenseFilters.category === c ? "selected" : ""}>${ctx.esc(c)}</option>`).join("")}
        </select>
      </label>
      <button type="button" class="btn btn-secondary btn-sm" onclick="Finance.clearExpenseFilters()">Clear</button>`;
  }

  function onExpenseFilterChange() {
    expenseFilters.from_date = document.getElementById("fin-exp-from")?.value || "";
    expenseFilters.to_date = document.getElementById("fin-exp-to")?.value || "";
    expenseFilters.category = document.getElementById("fin-exp-cat")?.value || "";
    loadExpenses();
  }

  function clearExpenseFilters() {
    expenseFilters = { from_date: "", to_date: "", category: "" };
    loadExpenses();
  }

  async function loadExpenses() {
    if (!ctx.api) return ctx.toast?.("Finance not ready — hard refresh", "error");
    renderExpenseFilters();
    ctx.showLoading?.();
    try {
      const params = new URLSearchParams();
      if (expenseFilters.from_date) params.set("from_date", expenseFilters.from_date);
      if (expenseFilters.to_date) params.set("to_date", expenseFilters.to_date);
      if (expenseFilters.category) params.set("category", expenseFilters.category);
      const q = params.toString();
      expenses = await ctx.api(`/expenses${q ? `?${q}` : ""}`, {}, 0);
      if (!Array.isArray(expenses)) expenses = [];
      renderExpenses();
    } catch (e) { ctx.toast?.(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function renderExpenses() {
    const el = document.getElementById("finance-expenses-list");
    if (!el) return;
    if (!expenses.length) {
      el.innerHTML = OrdersUI.emptyState({
        title: "No expenses",
        sub: "Add rent, salary, or misc cash outs.",
        ctaHtml: `<button class="btn btn-primary" onclick="Finance.openExpenseForm()">+ Add expense</button>`,
      });
      return;
    }
    el.innerHTML = `<table class="data"><thead><tr>
      <th>Date</th><th>Category</th><th>Paid from</th><th>Description</th><th>Amount</th><th>Ref</th><th></th>
    </tr></thead><tbody>
      ${expenses.map(e => `<tr>
        <td>${fmtDocDate(e.display_date || e.expense_date)}</td>
        <td>${ctx.esc(e.display_name || e.category)}${e.is_cash === false ? ` <span class="badge">Stock</span>` : ""}</td>
        <td>${ctx.esc(e.source_name || "—")}</td>
        <td>${ctx.esc(e.description || "—")}</td>
        <td>${fmtPrice(e.amount)}</td>
        <td>${ctx.esc(e.reference || "—")}</td>
        <td style="white-space:nowrap;display:flex;gap:6px;justify-content:flex-end;">
          ${e.is_cash === false ? `<span class="fin-muted">Void the journal</span>` : `
          ${ctx.can?.("finance.write") ? `<button class="btn btn-secondary btn-sm" onclick="Finance.editExpense(${e.id})">Edit</button>` : ""}
          ${e.freight_agent_id
            ? `<span class="fin-muted">Freight</span>`
            : (ctx.isAdmin?.() ? `<button class="btn btn-ghost btn-sm" onclick="Finance.deleteExpense(${e.id})">Delete</button>` : "")}`}
        </td>
      </tr>`).join("")}
    </tbody></table>`;
  }

  async function deleteExpense(id) {
    if (!confirm("Delete this expense?")) return;
    ctx.showLoading?.();
    try {
      await ctx.api(`/expenses/${id}`, { method: "DELETE" });
      ctx.invalidateCache?.("/expenses");
      ctx.invalidateCache?.("/finance");
      ctx.toast("Expense deleted", "success");
      await loadExpenses();
      loadOverviewSilent();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function editExpense(id) {
    fillExpenseForm(expenses.find(x => x.id === id) || null, id);
  }

  async function saveExpenseEdit(id) {
    if (saveBusy) return;
    const payload = expensePayload();
    if (!payload) return;
    const { expense_date, description, amount, reference, subhead_id, head_id, payment_mode_id } = payload;
    saveBusy = true;
    ctx.showLoading?.();
    try {
      await ctx.api(`/expenses/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ expense_date, description, amount, reference, subhead_id, head_id, payment_mode_id }),
      });
      ctx.invalidateCache?.("/expenses");
      ctx.invalidateCache?.("/finance");
      closeExpenseForm();
      ctx.toast("Expense updated", "success");
      await loadExpenses();
      loadOverviewSilent();
    } catch (err) { ctx.toast(err.message, "error"); }
    finally { saveBusy = false; ctx.hideLoading?.(); }
  }

  function editApPayment(entryId) {
    const e = (apDetail?.payments || []).find(x => x.id === entryId)
      || (apDetail?.entries || []).find(x => x.id === entryId);
    if (!e) return;
    const amt = Math.abs(Number(e.amount || e.signed_amount || 0));
    const day = docDateIso(e.display_date || e.value_date) || localToday();
    ctx.openDetail("Edit payment", `
      <label class="label">Amount (₹)</label>
      <input type="number" step="0.01" min="0.01" class="input" id="pay-edit-amt" value="${ctx.esc(String(amt))}" style="margin-bottom:12px;" />
      <label class="label">Value date</label>
      <input type="date" class="input" id="pay-edit-date" value="${ctx.esc(day)}" style="margin-bottom:12px;" />
      <label class="label">Payment mode</label>
      <input class="input" id="pay-edit-mode" value="${ctx.esc(e.payment_mode || "")}" style="margin-bottom:12px;" />
      <label class="label">Description</label>
      <input class="input" id="pay-edit-desc" value="${ctx.esc(e.description || e.payment_comment || "")}" />
    `, `
      <button class="btn btn-secondary" onclick="App.closeDetail()">Cancel</button>
      <button class="btn btn-primary" style="flex:1;" onclick="Finance.saveApPaymentEdit(${entryId})">Save</button>
    `, "sm");
  }

  async function saveApPaymentEdit(entryId) {
    if (saveBusy) return;
    const amount = parseFloat(document.getElementById("pay-edit-amt")?.value || "0");
    const value_date = document.getElementById("pay-edit-date")?.value || null;
    const payment_mode = (document.getElementById("pay-edit-mode")?.value || "").trim() || null;
    const description = (document.getElementById("pay-edit-desc")?.value || "").trim() || null;
    if (!amount || amount <= 0) return ctx.toast("Enter a valid amount", "error");
    const vid = currentVendor;
    saveBusy = true;
    ctx.showLoading?.();
    try {
      await ctx.api(`/accounts-payable/payments/${entryId}`, {
        method: "PATCH",
        body: JSON.stringify({ amount, value_date, payment_mode, description }),
      });
      ctx.invalidateCache?.("/accounts-payable");
      ctx.invalidateCache?.("/finance");
      ctx.toast("Payment updated", "success");
      App.closeDetail?.();
      if (vid) await openVendorAp(vid);
      loadOverviewSilent();
    } catch (err) { ctx.toast(err.message, "error"); }
    finally { saveBusy = false; ctx.hideLoading?.(); }
  }

  function editArPayment(entryId) {
    const e = (arDetail?.entries || []).find(x => x.id === entryId);
    if (!e || e.entry_type !== "payment") return;
    const amt = Math.abs(Number(e.amount || e.signed_amount || 0));
    const day = docDateIso(e.display_date || e.value_date) || localToday();
    ctx.openDetail("Edit payment", `
      <label class="label">Amount (₹)</label>
      <input type="number" step="0.01" min="0.01" class="input" id="pay-edit-amt" value="${ctx.esc(String(amt))}" style="margin-bottom:12px;" />
      <label class="label">Value date</label>
      <input type="date" class="input" id="pay-edit-date" value="${ctx.esc(day)}" style="margin-bottom:12px;" />
      <label class="label">Payment mode</label>
      <input class="input" id="pay-edit-mode" value="${ctx.esc(e.payment_mode || "")}" style="margin-bottom:12px;" />
      <label class="label">Description</label>
      <input class="input" id="pay-edit-desc" value="${ctx.esc(e.description || e.payment_comment || "")}" />
    `, `
      <button class="btn btn-secondary" onclick="App.closeDetail()">Cancel</button>
      <button class="btn btn-primary" style="flex:1;" onclick="Finance.saveArPaymentEdit(${entryId})">Save</button>
    `, "sm");
  }

  async function saveArPaymentEdit(entryId) {
    if (saveBusy) return;
    const amount = parseFloat(document.getElementById("pay-edit-amt")?.value || "0");
    const value_date = document.getElementById("pay-edit-date")?.value || null;
    const payment_mode = (document.getElementById("pay-edit-mode")?.value || "").trim() || null;
    const description = (document.getElementById("pay-edit-desc")?.value || "").trim() || null;
    if (!amount || amount <= 0) return ctx.toast("Enter a valid amount", "error");
    const cid = currentCustomer;
    saveBusy = true;
    ctx.showLoading?.();
    try {
      await ctx.api(`/accounts-receivable/payments/${entryId}`, {
        method: "PATCH",
        body: JSON.stringify({ amount, value_date, payment_mode, description }),
      });
      ctx.invalidateCache?.("/accounts-receivable");
      ctx.invalidateCache?.("/finance");
      ctx.toast("Payment updated", "success");
      App.closeDetail?.();
      if (cid) await openCustomerAr(cid);
      loadOverviewSilent();
    } catch (err) { ctx.toast(err.message, "error"); }
    finally { saveBusy = false; ctx.hideLoading?.(); }
  }

// @slice 05-openExpenseForm
  let expenseHeadCache = [];
  let expenseSourceCache = [];

  function expenseCategoryOptions() {
    const cats = new Set((expenses || []).map(e => e.category).filter(Boolean));
    if (expenseFilters?.category) cats.add(expenseFilters.category);
    return [...cats].sort((a, b) => a.localeCompare(b));
  }

  function expenseHeadOptions(selectedId) {
    return `<option value="">— Select category —</option>` + expenseHeadCache.map(h =>
      `<option value="${h.id}" ${String(selectedId) === String(h.id) ? "selected" : ""}>${ctx.esc(h.name)}</option>`
    ).join("");
  }

  function expenseSubheadOptions(_headId, selectedId) {
    const rows = [];
    for (const head of expenseHeadCache) {
      for (const sub of head.subheads || []) rows.push({ sub, head });
    }
    rows.sort((a, b) => String(a.sub.name || "").localeCompare(String(b.sub.name || ""), undefined, { sensitivity: "base" }));
    const counts = new Map();
    for (const row of rows) {
      const key = String(row.sub.name || "").toLowerCase();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return `<option value="">— Subcategory —</option>` + rows.map(({ sub, head }) => {
      const dup = (counts.get(String(sub.name || "").toLowerCase()) || 0) > 1;
      const label = `${sub.name} — ${head.name}`;
      return `<option value="${sub.id}" ${String(selectedId) === String(sub.id) ? "selected" : ""}>${ctx.esc(label)}</option>`;
    }).join("");
  }

  function sourceOptions(selectedId) {
    return `<option value="">— Where the money came from —</option>` + expenseSourceCache.map(s =>
      `<option value="${s.id}" ${String(selectedId) === String(s.id) ? "selected" : ""}>${ctx.esc(s.name)}</option>`
    ).join("");
  }

  function sourceManager() {
    return `<div style="margin:0 0 12px;padding:10px;border:1px dashed var(--border);border-radius:10px;">
      <div style="font-size:12px;font-weight:700;margin-bottom:6px;">Sources</div>
      ${expenseSourceCache.map(s => `<div style="display:flex;gap:8px;align-items:center;margin-top:6px;">
        <span style="flex:1;">${ctx.esc(s.name)}</span>
        <button type="button" class="btn btn-ghost btn-sm" onclick="Finance.renameExpenseSource(${s.id})">Rename</button>
        <button type="button" class="btn btn-ghost btn-sm" onclick="Finance.deleteExpenseSource(${s.id})">Delete</button>
      </div>`).join("")}
      <div style="display:flex;gap:8px;margin-top:8px;">
        <input id="exp-source-new" class="input" placeholder="New source" />
        <button type="button" class="btn btn-secondary btn-sm" onclick="Finance.addExpenseSource()">Add</button>
      </div>
    </div>`;
  }

  async function fillExpenseForm(existing, editId) {
    let heads = [];
    let sources = [];
    try { heads = await ctx.api("/expenses/heads", {}, 0) || []; } catch (err) { heads = []; }
    try { sources = await ctx.api("/payment-modes?active_only=true", {}, 0) || []; } catch (err) { sources = []; }
    await loadBookBalances();
    expenseHeadCache = heads;
    expenseSourceCache = sources;
    const cat = (existing?.category || "").toLowerCase();
    let headId = "";
    let subId = "";
    heads.forEach(h => {
      if ((h.name || "").toLowerCase() === cat) headId = `h:${h.id}`;
      (h.subheads || []).forEach(s => {
        if ((s.category || "").toLowerCase() === cat) { headId = h.id; subId = String(s.id); }
      });
    });
    const pickedHead = String(headId).startsWith("h:") ? String(headId).slice(2) : (headId || "");
    const day = existing ? (docDateIso(existing.display_date || existing.expense_date) || localToday()) : localToday();
    document.getElementById("expense-body").innerHTML = `
      <label class="label">Date</label>
      <input type="date" class="input" id="exp-date" value="${ctx.esc(day)}" style="margin-bottom:12px;" />
      <label class="label">Subcategory</label>
      <select class="input" id="exp-sub" style="margin-bottom:4px;" onchange="Finance.showExpenseHead()">${expenseSubheadOptions("", subId)}</select>
      <p id="exp-sub-bal" style="${BALANCE_RED}display:none;margin:0 0 4px;"></p>
      <p id="exp-head-label" style="margin:0 0 8px;font-weight:700;"></p>
      <div style="display:flex;gap:8px;margin-bottom:12px;">
        <button type="button" class="btn btn-secondary btn-sm" onclick="Finance.addExpenseSubhead()">Add subcategory</button>
        <button type="button" class="btn btn-ghost btn-sm" onclick="Finance.renameSelectedSubhead()">Edit subcategory</button>
      </div>
      <label class="label">Paid from</label>
      <select class="input" id="exp-source" style="margin-bottom:4px;" onchange="Finance.paintSingleExpenseBalance()">${sourceOptions(existing?.payment_mode_id || "")}</select>
      <p id="exp-source-bal" style="${BALANCE_RED}display:none;margin:0 0 12px;"></p>
      <label class="label">Description</label>
      <input class="input" id="exp-desc" value="${ctx.esc(existing?.description || "")}" style="margin-bottom:12px;" />
      <label class="label">Amount (₹)</label>
      <input type="number" step="0.01" class="input" id="exp-amount" value="${existing ? ctx.esc(String(existing.amount)) : ""}" style="margin-bottom:12px;" />
      <label class="label">Reference</label>
      <input class="input" id="exp-ref" value="${ctx.esc(existing?.reference || "")}" />`;
    const modal = document.getElementById("expense-modal");
    modal?.classList.remove("hidden");
    const saveBtn = modal?.querySelector(".btn-primary");
    if (saveBtn) {
      saveBtn.textContent = editId ? "Save" : "Save expense";
      saveBtn.setAttribute("onclick", editId ? `Finance.saveExpenseEdit(${editId})` : "Finance.submitExpense()");
    }
    showExpenseHead();
    paintSingleExpenseBalance();
  }

  function showExpenseHead() {
    const subId = document.getElementById("exp-sub")?.value || "";
    const el = document.getElementById("exp-head-label");
    if (!el) return;
    let headName = "";
    for (const head of expenseHeadCache) {
      const sub = (head.subheads || []).find(s => String(s.id) === String(subId));
      if (sub) { headName = head.name || ""; break; }
    }
    el.textContent = headName ? `Category: ${headName}` : "";
    paintSingleExpenseBalance();
  }

  async function addExpenseSource() {
    const name = (document.getElementById("exp-source-new")?.value || "").trim();
    if (!name) return ctx.toast("Type a source name", "error");
    const keep = expenseDraft();
    try {
      await ctx.api("/expenses/sources", { method: "POST", body: JSON.stringify({ name }) });
      ctx.toast("Source saved", "success");
      await fillExpenseForm(keep.existing, keep.editId);
      restoreExpenseDraft(keep);
    } catch (e) { ctx.toast(e.message, "error"); }
  }

  async function renameExpenseSource(id) {
    const current = expenseSourceCache.find(s => s.id === id);
    const name = prompt("Source name:", current?.name || "");
    if (name == null || !name.trim()) return;
    const keep = expenseDraft();
    try {
      await ctx.api(`/expenses/sources/${id}`, { method: "PATCH", body: JSON.stringify({ name: name.trim() }) });
      ctx.toast("Source renamed", "success");
      await fillExpenseForm(keep.existing, keep.editId);
      restoreExpenseDraft(keep);
    } catch (e) { ctx.toast(e.message, "error"); }
  }

  async function deleteExpenseSource(id) {
    if (!confirm("Delete this source?")) return;
    const keep = expenseDraft();
    try {
      await ctx.api(`/expenses/sources/${id}`, { method: "DELETE" });
      ctx.toast("Source deleted", "success");
      await fillExpenseForm(keep.existing, keep.editId);
      restoreExpenseDraft(keep);
    } catch (e) { ctx.toast(e.message, "error"); }
  }

  function openExpenseForm() {
    fillExpenseForm(null, null);
  }

  function onExpenseHeadChange() {
    const headId = document.getElementById("exp-head")?.value || "";
    const sub = document.getElementById("exp-sub");
    if (sub) sub.innerHTML = expenseSubheadOptions(headId, "");
  }

  async function addExpenseHead() {
    const name = prompt("Expense head name:");
    if (name == null || !name.trim()) return;
    const keep = expenseDraft();
    try {
      await ctx.api("/expenses/heads", { method: "POST", body: JSON.stringify({ name: name.trim() }) });
      ctx.toast("Head saved", "success");
      await fillExpenseForm(keep.existing, keep.editId);
      const head = expenseHeadCache.find(h => (h.name || "").toLowerCase() === name.trim().toLowerCase());
      const sel = document.getElementById("exp-head");
      if (head && sel) { sel.value = String(head.id); onExpenseHeadChange(); }
      restoreExpenseDraft(keep);
    } catch (e) { ctx.toast(e.message, "error"); }
  }

  async function renameSelectedSubhead() {
    const subId = document.getElementById("exp-sub")?.value || "";
    if (!subId) return ctx.toast("Pick a subcategory", "error");
    let head = null;
    let sub = null;
    for (const h of expenseHeadCache) {
      const found = (h.subheads || []).find(s => String(s.id) === String(subId));
      if (found) { head = h; sub = found; break; }
    }
    if (!head || !sub) return ctx.toast("Pick a subcategory", "error");
    const name = prompt("Subcategory name:", sub.name || "");
    if (name == null || !name.trim() || name.trim() === sub.name) return;
    const keep = expenseDraft();
    try {
      await ctx.api(`/expenses/heads/${head.id}/subheads/${sub.id}`, { method: "PATCH", body: JSON.stringify({ name: name.trim() }) });
      ctx.toast("Subcategory renamed", "success");
      await fillExpenseForm(keep.existing, keep.editId);
      const box = document.getElementById("exp-sub");
      if (box) box.value = String(sub.id);
      showExpenseHead();
    } catch (e) { ctx.toast(e.message, "error"); }
  }

  async function addExpenseSubhead() {
    const headName = prompt("Category for this subcategory:");
    if (headName == null || !headName.trim()) return;
    const name = prompt("Subcategory name:");
    if (name == null || !name.trim()) return;
    const keep = expenseDraft();
    try {
      let head = expenseHeadCache.find(h => (h.name || "").toLowerCase() === headName.trim().toLowerCase());
      if (!head) {
        await ctx.api("/expenses/heads", { method: "POST", body: JSON.stringify({ name: headName.trim() }) });
        expenseHeadCache = await ctx.api("/expenses/heads", {}, 0) || [];
        head = expenseHeadCache.find(h => (h.name || "").toLowerCase() === headName.trim().toLowerCase());
      }
      if (!head) return ctx.toast("Category was not saved", "error");
      const created = await ctx.api(`/expenses/heads/${head.id}/subheads`, { method: "POST", body: JSON.stringify({ name: name.trim() }) });
      ctx.toast("Subcategory saved", "success");
      keep.existing.subhead_id = created?.id || keep.existing.subhead_id;
      await fillExpenseForm(keep.existing, keep.editId);
      restoreExpenseDraft(keep);
    } catch (e) { ctx.toast(e.message, "error"); }
  }

  function expenseDraft() {
    const editOnclick = document.querySelector("#expense-modal .btn-primary")?.getAttribute("onclick") || "";
    const editMatch = editOnclick.match(/saveExpenseEdit\((\d+)\)/);
    return {
      editId: editMatch ? Number(editMatch[1]) : null,
      existing: {
        expense_date: document.getElementById("exp-date")?.value || "",
        display_date: document.getElementById("exp-date")?.value || "",
        description: document.getElementById("exp-desc")?.value || "",
        amount: document.getElementById("exp-amount")?.value || "",
        reference: document.getElementById("exp-ref")?.value || "",
        source_id: document.getElementById("exp-source")?.value || "",
        category: "",
        subhead_id: document.getElementById("exp-sub")?.value || "",
      },
    };
  }

  function restoreExpenseDraft(keep) {
    const date = document.getElementById("exp-date");
    const desc = document.getElementById("exp-desc");
    const amount = document.getElementById("exp-amount");
    const ref = document.getElementById("exp-ref");
    if (date) date.value = keep.existing.expense_date || date.value;
    if (desc) desc.value = keep.existing.description || "";
    if (amount) amount.value = keep.existing.amount || "";
    if (ref) ref.value = keep.existing.reference || "";
    const source = document.getElementById("exp-source");
    if (source && keep.existing.source_id) source.value = String(keep.existing.source_id);
    const sub = document.getElementById("exp-sub");
    if (sub && keep.existing.subhead_id) sub.value = String(keep.existing.subhead_id);
  }

  function expensePayload() {
    const expense_date = document.getElementById("exp-date")?.value;
    const subId = document.getElementById("exp-sub")?.value || "";
    const description = (document.getElementById("exp-desc")?.value || "").trim() || null;
    const amount = parseFloat(document.getElementById("exp-amount")?.value || "0");
    const reference = (document.getElementById("exp-ref")?.value || "").trim() || null;
    const payment_mode_id = Number(document.getElementById("exp-source")?.value || 0);
    if (!expense_date || !amount || amount <= 0) { ctx.toast("Enter date and amount", "error"); return null; }
    if (!subId) { ctx.toast("Pick a subcategory", "error"); return null; }
    if (!payment_mode_id) { ctx.toast("Pick where the money came from", "error"); return null; }
    return { expense_date, description, amount, reference, payment_mode_id, subhead_id: Number(subId) };
  }

  function closeExpenseForm() { document.getElementById("expense-modal")?.classList.add("hidden"); }

  async function submitExpense() {
    if (saveBusy) return;
    const payload = expensePayload();
    if (!payload) return;
    const { expense_date, description, amount, reference, subhead_id, head_id, payment_mode_id } = payload;
    saveBusy = true;
    ctx.showLoading?.();
    try {
      await ctx.api("/expenses", {
        method: "POST",
        body: JSON.stringify({ expense_date, description, amount, reference, subhead_id, head_id, payment_mode_id }),
      });
      ctx.invalidateCache?.("/expenses");
      ctx.invalidateCache?.("/finance");
      closeExpenseForm();
      ctx.toast("Expense saved", "success");
      loadExpenses();
      loadOverviewSilent();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { saveBusy = false; ctx.hideLoading?.(); }
  }

  /* —— Reports —— */
  function renderReportsPanel() {
    const tabs = document.getElementById("finance-report-tabs");
    const body = document.getElementById("finance-reports-body");
    if (!tabs || !body) return;
    const items = [
      { id: "revenue", label: "Cash in" },
      { id: "cost", label: "Cash out" },
      { id: "pnl", label: "Net cash" },
    ];
    tabs.innerHTML = items.map(t =>
      `<button type="button" class="fin-tab ${reportTab === t.id ? "is-active" : ""}" onclick="Finance.setReportTab('${t.id}')">${t.label}</button>`
    ).join("")
      + `<button type="button" class="btn btn-secondary btn-sm" style="margin-left:auto;" onclick="App.showView('reports')">Full Reports →</button>`;
    tabs.style.display = "flex";
    tabs.style.flexWrap = "wrap";
    tabs.style.alignItems = "center";
    tabs.style.gap = "8px";
    const note = `<p style="margin:0 0 12px;font-size:13px;color:var(--muted);">Cash snapshot only (collections / payments). Books P&amp;L, daybook, ageing → <button type="button" class="btn btn-ghost btn-sm" onclick="App.showView('reports')">More → Reports</button></p>`;
    if (reportTab === "revenue") body.innerHTML = note + renderRevenueHtml();
    else if (reportTab === "cost") body.innerHTML = note + renderCostHtml();
    else body.innerHTML = note + renderPnlHtml();
  }

  function setReportTab(tab) {
    reportTab = tab;
    renderReportsPanel();
  }

  function renderRevenueHtml() {
    if (!overview) return "";
    return `
      <div class="fin-summary-grid">
        <div class="fin-card"><div class="fin-card-title">Cash collected</div><div class="fin-card-value">${fmtPrice(overview.revenue)}</div>
          <div class="fin-card-sub">AR payments received</div></div>
        <div class="fin-card"><div class="fin-card-title">Billed to customers</div><div class="fin-card-value">${fmtPrice(overview.revenue_billed)}</div></div>
        <div class="fin-card"><div class="fin-card-title">Still to collect</div><div class="fin-card-value">${fmtPrice(overview.ar_outstanding)}</div></div>
      </div>
      <div class="fin-summary-grid" style="margin-top:16px;">
        <div class="fin-card fin-card-chart"><div class="fin-card-title">Monthly collections</div>
          ${barChart(overview.month_series, ["revenue"], ["#2563eb"])}
        </div>
        <div class="fin-card fin-card-chart"><div class="fin-card-title">Pending by customer</div>
          ${hBarList(overview.ar_customers || [], "customer_label", "outstanding")}
        </div>
      </div>`;
  }

  function renderCostHtml() {
    if (!overview) return "";
    return `
      <div class="fin-summary-grid">
        <div class="fin-card"><div class="fin-card-title">Total cash out</div><div class="fin-card-value">${fmtPrice(overview.cost)}</div>
          <div class="fin-card-sub">Expenses + vendor payments</div></div>
        <div class="fin-card"><div class="fin-card-title">Expenses</div><div class="fin-card-value">${fmtPrice(overview.expense_total)}</div></div>
        <div class="fin-card"><div class="fin-card-title">Paid to vendors</div><div class="fin-card-value">${fmtPrice(overview.ap_paid)}</div>
          <div class="fin-card-sub">Still to pay ${fmtPrice(overview.ap_outstanding)}</div></div>
      </div>
      <div class="fin-summary-grid" style="margin-top:16px;">
        <div class="fin-card fin-card-chart"><div class="fin-card-title">Cost mix</div>
          ${donutChart(overview.cost_mix, ["#d97706", "#0d9488"])}
        </div>
        <div class="fin-card fin-card-chart"><div class="fin-card-title">Monthly cash out</div>
          ${barChart(overview.month_series, ["expenses", "ap_paid"], ["#d97706", "#0d9488"])}
        </div>
      </div>
      ${(overview.expense_breakdown || []).length ? `<div class="fin-card" style="margin-top:16px;"><div class="fin-card-title">Expenses by category</div>
        ${hBarList(overview.expense_breakdown, "category", "amount")}</div>` : ""}`;
  }

  function renderPnlHtml() {
    if (!overview) return "";
    const netCash = Number(overview.cash_pulse?.net_cash ?? overview.net_cash ?? overview.profit) || 0;
    const books = overview.books_snapshot || {};
    return `
      <div class="fin-summary-grid">
        <div class="fin-card"><div class="fin-card-title">Cash in</div><div class="fin-card-value">${fmtPrice(overview.cash_pulse?.cash_in ?? overview.revenue)}</div>
          <div class="fin-card-sub">Collections only</div></div>
        <div class="fin-card"><div class="fin-card-title">Cash out</div><div class="fin-card-value">${fmtPrice(overview.cash_pulse?.cash_out ?? overview.cost)}</div>
          <div class="fin-card-sub">Expenses + vendor payments</div></div>
        <div class="fin-card"><div class="fin-card-title">Manual losses</div><div class="fin-card-value">${fmtPrice(overview.manual_loss_total)}</div></div>
        <div class="fin-card"><div class="fin-card-title">Net cash</div>
          <div class="fin-card-value ${netCash >= 0 ? "is-pos" : "is-neg"}">${fmtPrice(netCash)}</div>
          <div class="fin-card-sub">Cash pulse — not books P&amp;L</div></div>
      </div>
      <div class="fin-summary-grid" style="margin-top:16px;">
        <div class="fin-card">
          <div class="fin-card-title">Books position</div>
          <div class="fin-card-sub" style="margin-bottom:10px;">Signed ledgers · due</div>
          <div style="display:grid;gap:8px;font-size:13px;">
            <div style="display:flex;justify-content:space-between;"><span>Collect</span><strong>${fmtPrice(books.ar_outstanding ?? overview.ar_outstanding)}</strong></div>
            <div style="display:flex;justify-content:space-between;"><span>Pay</span><strong>${fmtPrice(books.ap_outstanding ?? overview.ap_outstanding)}</strong></div>
            <div style="display:flex;justify-content:space-between;"><span>Freight</span><strong>${fmtPrice(books.freight_outstanding ?? overview.freight_outstanding)}</strong></div>
            <div style="display:flex;justify-content:space-between;"><span>Opening</span><strong>${fmtPrice(books.ar_opening || 0)}</strong></div>
          </div>
        </div>
        <div class="fin-card fin-card-chart"><div class="fin-card-title">Monthly net cash</div>
          ${barChart(overview.month_series, ["revenue", "cost", "profit"], ["#2563eb", "#d97706", "#16a34a"])}
        </div>
        <div class="fin-card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
            <div class="fin-card-title" style="margin:0;">Manual losses</div>
            <button class="btn btn-primary btn-sm" onclick="Finance.openLossForm()">+ Add loss</button>
          </div>
          ${(overview.losses || []).length ? `<table class="data fin-mini"><thead><tr><th>Date</th><th>Note</th><th>Amount</th></tr></thead><tbody>
            ${overview.losses.map(l => `<tr>
              <td>${l.loss_date}</td><td>${ctx.esc(l.description || "—")}</td>
              <td>${fmtPrice(l.amount)} <button class="btn-ghost btn-sm" onclick="Finance.deleteLoss(${l.id})">✕</button></td>
            </tr>`).join("")}
          </tbody></table>` : `<p class="fin-muted">No manual losses yet.</p>`}
        </div>
      </div>`;
  }

  function renderRevenue() { reportTab = "revenue"; renderReportsPanel(); }
  function renderCost() { reportTab = "cost"; renderReportsPanel(); }
  function renderPnl() { reportTab = "pnl"; renderReportsPanel(); }

  function openLossForm() {
    const today = new Date().toISOString().slice(0, 10);
    document.getElementById("loss-body").innerHTML = `
      <label class="label">Date</label>
      <input type="date" class="input" id="loss-date" value="${today}" style="margin-bottom:12px;" />
      <label class="label">Amount (₹)</label>
      <input type="number" step="0.01" class="input" id="loss-amount" style="margin-bottom:12px;" />
      <label class="label">Description</label>
      <input class="input" id="loss-desc" placeholder="Write-off, damage, etc." />`;
    document.getElementById("loss-modal").classList.remove("hidden");
  }

  function closeLossForm() { document.getElementById("loss-modal")?.classList.add("hidden"); }

  async function submitLoss() {
    const loss_date = document.getElementById("loss-date")?.value;
    const amount = parseFloat(document.getElementById("loss-amount")?.value || "0");
    const description = (document.getElementById("loss-desc")?.value || "").trim() || null;
    if (!loss_date || !amount || amount <= 0) return ctx.toast("Enter date and amount", "error");
    ctx.showLoading?.();
    try {
      await ctx.api("/finance/losses", { method: "POST", body: JSON.stringify({ loss_date, amount, description }) });
      closeLossForm();
      ctx.toast("Loss recorded", "success");
      await loadOverview();
      renderReportsPanel();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  async function deleteLoss(id) {
    if (!confirm("Delete this loss entry?")) return;
    ctx.showLoading?.();
    try {
      await ctx.api(`/finance/losses/${id}`, { method: "DELETE" });
      await loadOverview();
      renderReportsPanel();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  /* —— Freight —— */
  async function loadTransportBills() {
    const box = document.getElementById("finance-transport-body");
    if (box) box.innerHTML = `<p style="color:var(--muted);">Loading…</p>`;
    try {
      const data = await ctx.api("/finance/transport-bills", {}, 0);
      transportRows = data.items || [];
      transportTotal = data.total || "0";
    } catch (e) {
      if (box) box.innerHTML = `<p style="color:var(--danger);">${ctx.esc(e.message)}</p>`;
      return;
    }
    renderTransportBills();
  }

  function renderTransportBills() {
    const box = document.getElementById("finance-transport-body");
    if (!box) return;
    const q = hubSearch.trim().toLowerCase();
    const rows = (transportRows || []).filter(row => {
      if (!q) return true;
      return [row.party, row.city, row.bill_number, row.receipt, row.party_number].join(" ").toLowerCase().includes(q);
    });
    box.innerHTML = `
      <div class="ui-hero setup-page-hero fin-panel-head">
        <div>
          <h3 class="setup-page-title fin-panel-title">Transport</h3>
          <p class="setup-page-sub fin-panel-sub">Charges on bills sent by transport. Bus freight stays under Freight.</p>
        </div>
      </div>
      <p style="margin:0 0 12px;">${rows.length} bills · ${fmtPrice(transportTotal || 0)}</p>
      ${rows.length ? `<div class="card table-wrap"><table class="data"><thead><tr>
        <th>Date</th><th>Bill</th><th>Party</th><th>City</th><th>Receipt</th><th>Amount</th>
      </tr></thead><tbody>
        ${rows.map(row => `<tr>
          <td>${ctx.esc(row.bill_date || "")}</td>
          <td><strong>${ctx.esc(row.bill_number || "")}</strong></td>
          <td>${row.party_number ? "#" + row.party_number + " " : ""}${ctx.esc(row.party || "")}</td>
          <td>${ctx.esc(row.city || "")}</td>
          <td>${ctx.esc(row.receipt || "")}</td>
          <td>${fmtPrice(row.amount)}</td>
        </tr>`).join("")}
      </tbody></table></div>` : `<p style="color:var(--muted);">No transport charges.</p>`}`;
  }

  async function loadFreightList() {
    freightAgentId = null;
    document.getElementById("finance-freight-detail")?.classList.add("hidden");
    document.getElementById("finance-panel-freight")?.classList.remove("hidden");
    ctx.showLoading?.();
    try {
      freightAgents = await ctx.api("/freight-agents", {}, 0);
      renderFreightList();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function renderFreightList() {
    const el = document.getElementById("finance-freight-list");
    if (!el) return;
    refreshChipCounts();
    renderHubChrome();
    let list = freightAgents.filter(a => matchSearch(a.name));
    if (!showSettled) list = list.filter(a => Number(a.balance_due) > 0);
    const dueAgents = freightAgents.filter(a => Number(a.balance_due) > 0);
    const totalDue = dueAgents.reduce((s, a) => s + Number(a.balance_due || 0), 0);
    const sum = document.getElementById("finance-freight-summary");
    if (sum) {
      sum.innerHTML = `
        <div class="home-card fin-list-sum">
          <div class="fin-list-sum-top">
            <div>
              <span class="fin-pulse-label">Freight due</span>
              <strong class="fin-list-sum-val">${fmtPriceShort(totalDue)}</strong>
              <span class="fin-list-sum-sub">${dueAgents.length} agent${dueAgents.length === 1 ? "" : "s"}</span>
            </div>
            <label class="fin-filter-chip ${showSettled ? "is-on" : ""}">
              <input type="checkbox" ${showSettled ? "checked" : ""} onchange="Finance.setShowSettled(this.checked)" />
              Show clear
            </label>
          </div>
        </div>`;
    }
    if (!freightAgents.length) {
      el.innerHTML = OrdersUI.emptyState({
        title: "No freight agents",
        sub: "Create agents in Setup. Pick ops under Customer orders → Dispatch; settle here.",
        ctaHtml: `<button class="btn btn-primary" onclick="App.showView('setup');App.showSetupTab('freight')">Open Setup → Freight agents</button>`,
      });
      return;
    }
    if (!list.length) {
      el.innerHTML = OrdersUI.emptyState({ title: "No matches", sub: "Clear search or show clear." });
      return;
    }
    el.innerHTML = `<div class="ord-card-list">${list.map(a => {
      const due = Number(a.balance_due) || 0;
      const adv = Number(a.advance_left) || 0;
      const label = adv > 0 && due <= 0 ? `${a.name} · Adv ${fmtPriceShort(adv)}` : a.name;
      // Settled agents: Advance is next money step (not a dead OK card)
      if (due <= 0) {
        return HubUI.partyCard({
          title: label,
          meta: adv > 0 ? `${fmtPriceShort(adv)} advance left` : "Clear",
          pillHtml: HubUI.pill(adv > 0 ? "Advance" : "OK", "muted"),
          primaryLabel: "Advance",
          primaryOnclick: `Finance.openFreightAgent(${a.id},{advance:true})`,
          moreItems: [{ label: "Open", onclick: `Finance.openFreightAgent(${a.id})` }],
          rowOnclick: `Finance.openFreightAgent(${a.id})`,
          canWrite: true,
        });
      }
      return dueRow({
        name: label,
        amount: due,
        openFn: `Finance.openFreightAgent(${a.id})`,
        settleFn: `Finance.openFreightAgent(${a.id},{settle:true})`,
        cta: "Settle",
        settled: false,
      });
    }).join("")}</div>`;
  }

  async function openFreightAgent(id, opts = {}) {
    freightAgentId = id;
    const agent = freightAgents.find(a => a.id === id) || { id, name: "Freight agent", balance_due: 0 };
    ctx.showLoading?.();
    try {
      const [ledger, agents] = await Promise.all([
        ctx.api(`/freight-agents/${id}/ledger`, {}, 0),
        ctx.api("/freight-agents", {}, 0),
      ]);
      freightLedger = Array.isArray(ledger) ? ledger : [];
      freightAgents = Array.isArray(agents) ? agents : [];
      const a = freightAgents.find(x => x.id === id) || agent;
      document.getElementById("finance-panel-freight")?.classList.add("hidden");
      document.getElementById("finance-hub")?.classList.add("hidden");
      document.getElementById("finance-freight-detail")?.classList.remove("hidden");
      renderFreightDetail(a);
      if (opts?.settle) openFreightSettle();
      else if (opts?.advance) openFreightAdvance();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function renderFreightDetail(agent) {
    const hero = document.getElementById("finance-freight-hero");
    const el = document.getElementById("finance-freight-body");
    if (!el) return;
    const due = Number(agent?.balance_due || 0);
    const adv = Number(agent?.advance_left || 0);
    const bits = [];
    if (due > 0) bits.push(`${fmtPrice(due)} due`);
    if (adv > 0) bits.push(`${fmtPrice(adv)} advance left`);
    if (!bits.length) bits.push("No dues yet");
    const actions = [];
    if (due > 0) actions.push(`<button class="btn btn-primary" onclick="Finance.openFreightSettle()">Settle</button>`);
    actions.push(`<button class="btn btn-secondary" onclick="Finance.openFreightAdvance()">Pay advance</button>`);
    actions.push(`<button class="btn btn-secondary" onclick="Finance.openFreightAdjust()">Adjustment</button>`);
    actions.push(`<button class="btn btn-secondary" onclick="Finance.shareFreightStatement()">Print / PDF</button>`);
    if (hero) {
      hero.innerHTML = HubUI.pageHero({
        title: agent?.name || "Freight agent",
        sub: `Freight pay · ${bits.join(" · ")}`,
        actionsHtml: actions.join(""),
      });
    }
    if (!freightLedger.length) {
      el.innerHTML = HubUI.emptyState({
        title: "No ledger entries yet",
        sub: "Bus freight is added when the bill is saved. Transport charges stay on the customer bill.",
        ctaHtml: `<button class="btn btn-secondary" onclick="App.showView('selling');CustomerOrders.goToDispatch()">Open Dispatch</button>`,
      });
      return;
    }
    el.innerHTML = `
      <div class="card table-wrap">
        <table class="data"><thead><tr>
          <th>Date</th><th>Type</th><th>Party</th><th>Amount</th><th>Ref</th><th></th>
        </tr></thead><tbody>
          ${newestFirst(freightLedger).map(r => {
            const isCharge = r.entry_type === "charge";
            const party = isCharge
              ? (r.party_label || r.notes || "—")
              : (r.head || r.transaction_ref || "—");
            const badge = r.entry_type === "charge" ? "badge-amber"
              : r.entry_type === "advance" ? "badge-blue"
              : r.entry_type === "adjustment" ? "badge-gray" : "badge-green";
            const links = [];
            if (r.entry_type === "settlement" || r.entry_type === "advance" || r.entry_type === "adjustment") {
              links.push(`<button type="button" class="btn btn-secondary btn-sm" onclick="Finance.openFreightEdit(${r.id})">Edit</button>`);
            }
            if (r.has_document) links.push(`<button type="button" class="btn btn-secondary btn-sm" onclick="Finance.printFreightPayment(${r.id})">Print</button>`);
            if (r.payment_receipt_url) links.push(`<a href="${ctx.esc(r.payment_receipt_url)}" target="_blank" class="btn btn-secondary btn-sm">Receipt</a>`);
            return `<tr>
              <td>${fmtDocDate(r.display_date || r.value_date || r.created_at)}</td>
              <td><span class="badge ${badge}">${ctx.esc(r.entry_type)}</span></td>
              <td><strong>${ctx.esc(party)}</strong>${r.bill_number && isCharge ? `<div style="font-size:11px;color:var(--muted);">${ctx.esc(r.bill_number)}</div>` : ""}${r.freight_handler ? `<div style="font-size:13px;font-weight:800;color:#166534;">Person ${ctx.esc(r.freight_handler)}</div>` : ""}</td>
              <td>${fmtPrice(r.amount)}</td>
              <td style="font-size:12px;color:var(--muted);">${ctx.esc(isCharge ? (r.transaction_ref || "—") : (r.notes || "—"))}</td>
              <td style="white-space:nowrap;">${links.join(" ")}</td>
            </tr>`;
          }).join("")}
        </tbody></table>
      </div>`;
  }

  function openFreightSettle() {
    freightPayMode = "settle";
    freightSettleFile = null;
    const agent = freightAgents.find(a => a.id === freightAgentId);
    if (!agent) return;
    const due = Number(agent.balance_due || 0);
    if (!(due > 0)) return ctx.toast("Nothing due — use Pay advance", "error");
    const title = document.querySelector("#freight-settle-modal .modal-header h3");
    if (title) title.textContent = "Settle freight";
    const footerBtn = document.querySelector("#freight-settle-modal .modal-footer .btn-primary");
    if (footerBtn) footerBtn.textContent = "Settle";
    document.getElementById("freight-settle-body").innerHTML = `
      <p style="margin:0 0 12px;color:var(--muted);">Pay ${ctx.esc(agent.name)} against due ${fmtPrice(due)}. Party names print on the voucher.</p>
      <label class="label">Payment date *</label>
      <input type="date" class="input" id="freight-settle-date" value="" style="margin-bottom:12px;" />
      <label class="label">Transaction ID *</label>
      <input class="input" id="freight-settle-ref" style="margin-bottom:12px;" placeholder="UTR, cheque #, etc." />
      <label class="label">Amount (₹) *</label>
      <input type="number" step="0.01" class="input" id="freight-settle-amount" value="" placeholder="Enter amount" style="margin-bottom:12px;" />
      <label class="label">Notes</label>
      <input class="input" id="freight-settle-notes" style="margin-bottom:12px;" />
      <label class="label">Upload receipt (optional)</label>
      <input type="file" class="input" accept=".pdf,image/*" onchange="Finance.setFreightSettleFile(this.files[0])" />`;
    document.getElementById("freight-settle-modal")?.classList.remove("hidden");
  }

  function openFreightAdvance() {
    freightPayMode = "advance";
    freightSettleFile = null;
    const agent = freightAgents.find(a => a.id === freightAgentId);
    if (!agent) return;
    const adv = Number(agent.advance_left || 0);
    const title = document.querySelector("#freight-settle-modal .modal-header h3");
    if (title) title.textContent = "Pay advance";
    const footerBtn = document.querySelector("#freight-settle-modal .modal-footer .btn-primary");
    if (footerBtn) footerBtn.textContent = "Pay advance";
    document.getElementById("freight-settle-body").innerHTML = `
      <p style="margin:0 0 12px;color:var(--muted);">Prepaid to ${ctx.esc(agent.name)}. Future freight charges adjust against this${adv > 0 ? ` (now ${fmtPrice(adv)} left)` : ""}.</p>
      <label class="label">Payment date *</label>
      <input type="date" class="input" id="freight-settle-date" value="" style="margin-bottom:12px;" />
      <label class="label">Transaction ID *</label>
      <input class="input" id="freight-settle-ref" style="margin-bottom:12px;" placeholder="UTR, cheque #, etc." />
      <label class="label">Advance amount (₹) *</label>
      <input type="number" step="0.01" class="input" id="freight-settle-amount" value="" placeholder="e.g. 5000" style="margin-bottom:12px;" />
      <label class="label">Notes</label>
      <input class="input" id="freight-settle-notes" style="margin-bottom:12px;" />
      <label class="label">Upload receipt (optional)</label>
      <input type="file" class="input" accept=".pdf,image/*" onchange="Finance.setFreightSettleFile(this.files[0])" />`;
    document.getElementById("freight-settle-modal")?.classList.remove("hidden");
  }

  function setFreightSettleFile(file) {
    freightSettleFile = file || null;
  }

  function closeFreightSettle() {
    document.getElementById("freight-settle-modal")?.classList.add("hidden");
    freightSettleFile = null;
  }

  function openFreightAdjust() {
    freightPayMode = "adjust";
    freightEditId = null;
    freightSettleFile = null;
    const agent = freightAgents.find(a => a.id === freightAgentId);
    if (!agent) return;
    const title = document.querySelector("#freight-settle-modal .modal-header h3");
    if (title) title.textContent = "Freight adjustment";
    const footerBtn = document.querySelector("#freight-settle-modal .modal-footer .btn-primary");
    if (footerBtn) footerBtn.textContent = "Save adjustment";
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    document.getElementById("freight-settle-body").innerHTML = `
      <p style="margin:0 0 12px;color:var(--muted);">This shows on ${ctx.esc(agent.name)}'s ledger and on Expenses, under the head you type.</p>
      <label class="label">Head *</label>
      <input class="input" id="freight-adjust-head" style="margin-bottom:12px;" placeholder="Short, loading, round off" />
      <label class="label">Effect *</label>
      <select class="input" id="freight-adjust-dir" style="margin-bottom:12px;">
        <option value="owe_more">We owe more</option>
        <option value="owe_less">We owe less</option>
      </select>
      <label class="label">Date *</label>
      <input type="date" class="input" id="freight-settle-date" value="${today}" style="margin-bottom:12px;" />
      <label class="label">Amount (₹) *</label>
      <input type="number" step="0.01" class="input" id="freight-settle-amount" style="margin-bottom:12px;" />
      <label class="label">Notes</label>
      <input class="input" id="freight-settle-notes" />`;
    document.getElementById("freight-settle-modal")?.classList.remove("hidden");
  }

  function openFreightEdit(entryId) {
    const row = (freightLedger || []).find(r => Number(r.id) === Number(entryId));
    if (!row) return;
    freightPayMode = "edit";
    freightEditId = entryId;
    freightSettleFile = null;
    const title = document.querySelector("#freight-settle-modal .modal-header h3");
    if (title) title.textContent = "Edit freight entry";
    const footerBtn = document.querySelector("#freight-settle-modal .modal-footer .btn-primary");
    if (footerBtn) footerBtn.textContent = "Save";
    const day = String(row.value_date || row.display_date || "").slice(0, 10);
    const dir = Number(row.signed_amount) < 0 ? "owe_less" : "owe_more";
    document.getElementById("freight-settle-body").innerHTML = `
      <label class="label">Date *</label>
      <input type="date" class="input" id="freight-settle-date" value="${ctx.esc(day)}" style="margin-bottom:12px;" />
      <label class="label">Amount (₹) *</label>
      <input type="number" step="0.01" class="input" id="freight-settle-amount" value="${ctx.esc(row.amount)}" style="margin-bottom:12px;" />
      ${row.entry_type === "adjustment" ? `<label class="label">Head *</label>
      <input class="input" id="freight-adjust-head" value="${ctx.esc(row.head || "")}" style="margin-bottom:12px;" />
      <label class="label">Effect *</label>
      <select class="input" id="freight-adjust-dir" style="margin-bottom:12px;">
        <option value="owe_more" ${dir === "owe_more" ? "selected" : ""}>We owe more</option>
        <option value="owe_less" ${dir === "owe_less" ? "selected" : ""}>We owe less</option>
      </select>` : `<label class="label">Notes</label>
      <input class="input" id="freight-settle-notes" value="${ctx.esc(row.notes || "")}" />`}
    `;
    document.getElementById("freight-settle-modal")?.classList.remove("hidden");
  }

  function shareFreightStatement() {
    if (!freightAgentId) return;
    const agent = freightAgents.find(a => a.id === freightAgentId);
    DocShare.shareFlow({
      kind: "freight_statement",
      id: freightAgentId,
      filename: `freight_${freightAgentId}.pdf`,
      caption: `Freight — ${agent?.name || ""}`,
    });
  }

  function printFreightPayment(entryId) {
    DocShare.shareFlow({
      kind: "freight_payment",
      id: entryId,
      filename: `freight_pay_${entryId}.pdf`,
      caption: "Freight payment",
    });
  }

  async function submitFreightSettle() {
    if (!freightAgentId && freightPayMode !== "edit") return;
    if (freightPayMode === "adjust") return submitFreightAdjust();
    if (freightPayMode === "edit") return submitFreightEdit();
    const ref = (document.getElementById("freight-settle-ref")?.value || "").trim();
    const amount = parseFloat(document.getElementById("freight-settle-amount")?.value || "0");
    const notes = (document.getElementById("freight-settle-notes")?.value || "").trim() || null;
    const pay_date = document.getElementById("freight-settle-date")?.value || "";
    if (!pay_date) return ctx.toast("Enter the payment date", "error");
    if (!ref) return ctx.toast("Transaction ID required", "error");
    if (!(amount > 0)) return ctx.toast("Enter amount", "error");
    const agent = freightAgents.find(a => a.id === freightAgentId);
    const party = agent?.name || "Freight";
    const fid = freightAgentId;
    const asAdvance = freightPayMode === "advance";
    const path = asAdvance ? "advance" : "settle";
    ctx.showLoading?.();
    try {
      let key = null;
      if (freightSettleFile) {
        const API = (ctx.apiBase?.() || "").replace(/\/$/, "");
        const h = { ...(ctx.headers?.() || {}) };
        delete h["Content-Type"];
        const fd = new FormData();
        fd.append("agent_id", String(fid));
        fd.append("payment_ref", ref);
        fd.append("file", freightSettleFile);
        const res = await fetch(`${API}/freight-agents/upload-payment-receipt`, { method: "POST", headers: h, body: fd });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.detail || "Receipt upload failed");
        }
        const up = await res.json();
        key = up.key;
      }
      const result = await ctx.api(`/freight-agents/${fid}/${path}`, {
        method: "POST",
        body: JSON.stringify({
          amount,
          transaction_ref: ref,
          notes,
          payment_receipt_key: key,
          pay_date,
        }),
      });
      ctx.toast(asAdvance ? "Advance paid" : "Settled", "success");
      closeFreightSettle();
      ctx.invalidateCache?.("/freight-agents");
      freightAgents = await ctx.api("/freight-agents", {}, 0);
      await openFreightAgent(fid);
      const bal = Number(freightAgents.find(a => a.id === fid)?.balance_due || 0);
      const entryId = result?.entry_id;
      settleSuccess({
        title: asAdvance ? "Advance paid" : "Settled",
        party,
        amount,
        balanceAfter: bal,
        reopenFn: `Finance.openFreightAgent(${fid})`,
      });
      if (entryId) {
        setTimeout(() => {
          DocShare.shareFlow({
            kind: "freight_payment",
            id: entryId,
            filename: `freight_pay_${entryId}.pdf`,
            caption: `${asAdvance ? "Advance" : "Freight pay"} — ${party}`,
          });
        }, 200);
      }
      loadOverviewSilent();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  async function submitFreightAdjust() {
    const head = (document.getElementById("freight-adjust-head")?.value || "").trim();
    const amount = parseFloat(document.getElementById("freight-settle-amount")?.value || "0");
    const direction = document.getElementById("freight-adjust-dir")?.value || "owe_more";
    const notes = (document.getElementById("freight-settle-notes")?.value || "").trim() || null;
    const pay_date = document.getElementById("freight-settle-date")?.value || "";
    if (!pay_date) return ctx.toast("Enter the payment date", "error");
    if (!head) return ctx.toast("Enter the head", "error");
    if (!(amount > 0)) return ctx.toast("Enter amount", "error");
    const fid = freightAgentId;
    ctx.showLoading?.();
    try {
      await ctx.api(`/freight-agents/${fid}/adjust`, {
        method: "POST",
        body: JSON.stringify({ head, amount, direction, notes, pay_date }),
      });
      ctx.toast("Adjustment saved", "success");
      closeFreightSettle();
      freightAgents = await ctx.api("/freight-agents", {}, 0);
      await openFreightAgent(fid);
      loadOverviewSilent();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  async function submitFreightEdit() {
    const amount = parseFloat(document.getElementById("freight-settle-amount")?.value || "0");
    const pay_date = document.getElementById("freight-settle-date")?.value || "";
    const notes = document.getElementById("freight-settle-notes") ? ((document.getElementById("freight-settle-notes").value || "").trim() || null) : undefined;
    if (!pay_date) return ctx.toast("Enter the payment date", "error");
    const head = document.getElementById("freight-adjust-head")?.value?.trim() || null;
    const direction = document.getElementById("freight-adjust-dir")?.value || null;
    if (!(amount > 0)) return ctx.toast("Enter amount", "error");
    ctx.showLoading?.();
    try {
      const body = { amount, pay_date };
      if (notes !== undefined) body.notes = notes;
      if (head) body.head = head;
      if (direction) body.direction = direction;
      await ctx.api(`/freight-agents/entries/${freightEditId}`, { method: "PATCH", body: JSON.stringify(body) });
      ctx.toast("Saved", "success");
      const fid = freightAgentId;
      closeFreightSettle();
      freightAgents = await ctx.api("/freight-agents", {}, 0);
      await openFreightAgent(fid);
      loadOverviewSilent();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  /* —— Routes —— */
// @slice 06-loadRouteCollections
  async function loadRouteCollections() {
    const el = document.getElementById("finance-routes-list");
    if (!el) return;
    ctx.showLoading?.();
    try {
      routeCollections = await ctx.api("/finance/route-collections", {}, 0);
      renderRouteListFiltered();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function renderRouteListFiltered() {
    const el = document.getElementById("finance-routes-list");
    if (!el) return;
    const list = (routeCollections || []).filter(r => matchSearch(r.route_name));
    if (!routeCollections.length) {
      el.innerHTML = OrdersUI.emptyState({
        title: "No routes yet",
        sub: "Add routes under Setup.",
        ctaHtml: `<button class="btn btn-secondary" onclick="App.showView('setup');App.showSetupTab('routes')">Open Setup → Routes</button>`,
      });
      return;
    }
    if (!list.length) {
      el.innerHTML = OrdersUI.emptyState({ title: "No matches", sub: "Clear search." });
      return;
    }
    el.innerHTML = list.map(r => `
      <div class="rc-card" onclick="Finance.openRouteCollection(${r.route_id})">
        <div>
          <strong>${ctx.esc(r.route_name)}</strong>
          <div class="rc-meta">${r.city_count} cities · ${r.customer_count} customers · ${r.customers_with_outstanding} with dues</div>
        </div>
        <div class="rc-amt">${fmtPrice(r.total_outstanding)}</div>
      </div>`).join("");
  }

  async function openRouteCollection(routeId) {
    ctx.showLoading?.();
    try {
      routeDetail = await ctx.api(`/finance/route-collections/${routeId}`, {}, 0);
      routeCustomerDetail = null;
      document.getElementById("finance-hub")?.classList.add("hidden");
      document.getElementById("finance-routes-detail")?.classList.remove("hidden");
      const routesHero = document.getElementById("finance-routes-hero");
      if (routesHero) {
        routesHero.innerHTML = HubUI.pageHero({
          title: routeDetail.route_name,
          sub: `Total outstanding ${fmtPrice(routeDetail.total_outstanding)} · ${(routeDetail.cities || []).map(c => c.name).join(", ") || "No cities"}`,
          actionsHtml: `<button class="btn btn-secondary" onclick="Finance.printRouteCollection()">Print / PDF</button>`,
        });
      }
      renderRouteDetail();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function renderRouteDetail() {
    const el = document.getElementById("finance-routes-body");
    if (!el || !routeDetail) return;
    if (routeCustomerDetail) {
      const c = routeCustomerDetail;
      const due = Number(c.outstanding) || 0;
      el.innerHTML = `
        <button class="btn btn-secondary btn-sm" style="margin-bottom:14px;" onclick="Finance.backRouteCustomers()">← Customers</button>
        ${HubUI.pageHero({
          title: c.business_name,
          sub: `${c.person_name || ""}${c.person_name ? " · " : ""}${c.city_name || "—"} · ${c.phone || ""} · Due ${fmtPrice(c.outstanding)}`,
          actionsHtml: due > 0 ? `<button class="btn btn-primary" onclick="Finance.openCustomerAr(${c.customer_id}, {settle:true})">Collect</button>` : "",
        })}
        <div class="review-grid" style="margin-bottom:12px;">
          ${ctx.reviewRow("Due", fmtPrice(c.outstanding))}
          ${ctx.reviewRow("Bills", fmtPrice(c.bill_total))}
          ${ctx.reviewRow("Collected", fmtPrice(c.payment_total))}
        </div>
        ${!(c.ledger || []).length
          ? HubUI.emptyState({ title: "No ledger entries", sub: "Bills and payments for this customer show here." })
          : `<div class="card table-wrap">
          <table class="data"><thead><tr>
            <th>When</th><th>Type</th><th>Detail</th><th>Amount</th><th>Balance</th>
          </tr></thead><tbody>
            ${(c.ledger || []).map(e => `<tr>
              <td style="font-size:12px;">${fmtDocDate(e.display_date || e.value_date || e.created_at)}</td>
              <td><span class="badge ${e.entry_type === "bill" ? "badge-amber" : "badge-green"}">${ctx.esc(e.entry_type)}</span></td>
              <td>${ctx.esc(e.description || "—")}</td>
              <td>${fmtPrice(e.signed_amount || e.amount)}</td>
              <td><strong>${fmtPrice(e.running_balance)}</strong></td>
            </tr>`).join("")}
          </tbody></table>
        </div>`}`;
      return;
    }

    const rows = routeDetail.customers || [];
    el.innerHTML = rows.length ? rows.map(c => `
      <div class="rc-card" onclick="Finance.openRouteCustomer(${routeDetail.route_id}, ${c.customer_id})">
        <div>
          <strong>${ctx.esc(c.business_name)}</strong>
          <div class="rc-meta">${ctx.esc(c.city_name || "—")} · ${ctx.esc(c.phone || "")}${c.person_name ? ` · ${ctx.esc(c.person_name)}` : ""}</div>
        </div>
        <div class="rc-amt">${fmtPrice(c.outstanding)}</div>
      </div>`).join("") : OrdersUI.emptyState({ title: "No outstanding on this route", sub: "" });
  }

  function backRouteCustomers() {
    routeCustomerDetail = null;
    renderRouteDetail();
  }

  async function openRouteCustomer(routeId, customerId) {
    ctx.showLoading?.();
    try {
      routeCustomerDetail = await ctx.api(`/finance/route-collections/${routeId}/customer/${customerId}`, {}, 0);
      renderRouteDetail();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  async function printRouteCollection() {
    if (!routeDetail?.route_id) return;
    ctx.showLoading?.();
    try {
      const key = sessionStorage.getItem("jc_admin_key") || "";
      const saved = localStorage.getItem("jc_api");
      let base = `${location.origin}/api/v1`;
      if (saved) {
        try {
          if (new URL(saved, location.origin).origin === location.origin) base = saved.replace(/\/$/, "");
          else localStorage.removeItem("jc_api");
        } catch (_) { localStorage.removeItem("jc_api"); }
      }
      const res = await fetch(`${base}/finance/route-collections/${routeDetail.route_id}/pdf`, {
        headers: { "X-Admin-Key": key },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "PDF failed");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      ctx.toast("PDF ready — print or share", "success");
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

  function todayIstInput() {
    try {
      return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    } catch (_) {
      return new Date().toISOString().slice(0, 10);
    }
  }

  function blankJournalForm() {
    return {
      kind: "transfer",
      journal_date: todayIstInput(),
      narration: "",
      expense_category: "Sample catalogues",
      from_id: null,
      to_id: null,
      from_label: "",
      to_label: "",
      from_q: "",
      to_q: "",
      quantity: "",
      consume_mode: "items",
      album: "",
      copies: "",
      lines: [],
      line_q: "",
      preview: null,
      busy: false,
    };
  }

  function syncJournalFields() {
    const root = document.getElementById("finance-journal-body");
    if (!root || !journalForm) return;
    const date = root.querySelector("input[type='date']");
    if (date?.value) journalForm.journal_date = date.value;
    const note = root.querySelector("input[placeholder='Why this journal']");
    if (note) journalForm.narration = note.value;
  }

  function journalBody() {
    syncJournalFields();
    const f = journalForm;
    const body = {
      journal_date: f.journal_date,
      kind: f.kind,
      narration: (f.narration || "").trim() || null,
    };
    if (f.kind === "transfer") {
      body.from_product_id = f.from_id;
      body.to_product_id = f.to_id;
      body.quantity = Number(f.quantity) || null;
    } else if (f.kind === "direct_out" || f.kind === "direct_in") {
      body.expense_category = f.kind === "direct_in" ? "stock in" : "direct out";
      body.lines = (f.lines || []).filter(l => Number(l.quantity) > 0).map(l => ({
        catalog_product_id: l.catalog_product_id,
        quantity: Number(l.quantity) || 0,
        rate: l.rate !== "" && l.rate != null ? l.rate : null,
      }));
    } else {
      body.expense_category = (f.expense_category || "Sample catalogues").trim();
      const readyLines = (f.lines || []).filter(l => Number(l.quantity) > 0);
      if (f.consume_mode === "album" && !readyLines.length) {
        body.album = (f.album || "").trim();
        body.copies = Number(f.copies) || null;
      } else {
        body.lines = readyLines.map(l => ({
          catalog_product_id: l.catalog_product_id,
          quantity: Number(l.quantity) || 0,
          rate: l.rate !== "" && l.rate != null ? l.rate : null,
        }));
      }
    }
    return body;
  }

  function journalCategoryText(l) {
    const bits = [];
    if (l?.category) bits.push(`1 ${l.category}`);
    if (l?.second_category) bits.push(`2 ${l.second_category}`);
    if (l?.category_3) bits.push(`3 ${l.category_3}`);
    return bits.length ? bits.map(ctx.esc).join(" · ") : "no category";
  }

  let journalCategories = [];
  let journalLedger = "all";

  function journalKindLabel(kind) {
    if (kind === "transfer") return "Move";
    if (kind === "direct_out") return "Stock out";
    if (kind === "direct_in") return "Stock in";
    return "Samples";
  }

  function setJournalLedger(mode) {
    journalLedger = mode || "all";
    renderJournal();
  }

  function journalsForLedger() {
    const rows = journals || [];
    if (journalLedger === "in") return rows.filter(j => j.kind === "direct_in");
    if (journalLedger === "out") return rows.filter(j => j.kind === "direct_out");
    if (journalLedger === "stock") return rows.filter(j => j.kind === "direct_in" || j.kind === "direct_out");
    return rows;
  }

  async function loadJournals() {
    if (!journalForm) journalForm = blankJournalForm();
    const el = document.getElementById("finance-journal-body");
    if (!el) return;
    renderJournal();
    try {
      journalCategories = await ctx.api("/catalog/categories", {}, 0) || [];
    } catch (_) {
      journalCategories = [];
    }
    try {
      journals = await ctx.api("/stock-journals", {}, 0) || [];
    } catch (e) {
      journals = [];
      ctx.toast(e.message, "error");
    }
    renderJournal();
  }

  function renderJournal() {
    const el = document.getElementById("finance-journal-body");
    if (!el || !journalForm) return;
    const f = journalForm;
    const hitList = (hits, which) => hitButtons(hits, which);
    const transfer = f.kind === "transfer";
    const direct = f.kind === "direct_out";
    const inward = f.kind === "direct_in";
    const stockMove = direct || inward;
    const preview = f.preview;
    el.innerHTML = `
      <div class="card" style="padding:16px;display:grid;gap:12px;margin-bottom:16px;">
        <div style="display:flex;gap:16px;flex-wrap:wrap;">
          <label style="display:flex;gap:6px;align-items:center;"><input type="radio" name="fj-kind" ${transfer ? "checked" : ""} onchange="Finance.setJournalKind('transfer')" /> Move to new item</label>
          <label style="display:flex;gap:6px;align-items:center;"><input type="radio" name="fj-kind" ${f.kind === "consumption" ? "checked" : ""} onchange="Finance.setJournalKind('consumption')" /> Sample catalogues</label>
          <label style="display:flex;gap:6px;align-items:center;"><input type="radio" name="fj-kind" ${direct ? "checked" : ""} onchange="Finance.setJournalKind('direct_out')" /> Stock out</label>
          <label style="display:flex;gap:6px;align-items:center;"><input type="radio" name="fj-kind" ${inward ? "checked" : ""} onchange="Finance.setJournalKind('direct_in')" /> Stock in</label>
        </div>
        <div style="display:flex;gap:12px;flex-wrap:wrap;">
          <label>Date <input class="input" type="date" value="${ctx.esc(f.journal_date)}" onchange="Finance.setJournalField('journal_date', this.value)" /></label>
          <label style="flex:1;min-width:220px;">${stockMove ? "Reason (optional)" : "Note"} <input class="input" style="width:100%;" value="${ctx.esc(f.narration)}" oninput="Finance.setJournalField('narration', this.value)" placeholder="Why this journal" /></label>
        </div>
        ${stockMove ? `
          <p style="margin:0;font-size:13px;color:var(--muted);">${inward ? "Quantity comes into stock. This is not a vendor bill." : "Quantity leaves stock. Use this for damaged goods. Reason is optional."}</p>
          <label>Search item <input class="input" id="fj-line" value="${ctx.esc(f.line_q)}" placeholder="Item number or name" oninput="Finance.searchJournalProduct('line', this.value)" /></label>
          <div id="fj-hits-line" style="display:flex;flex-direction:column;gap:4px;">${hitList(journalHits.line, "line")}</div>
          ${(f.lines || []).map((l, i) => `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <strong>${ctx.esc(l.our_product_id)}</strong>
            <span style="color:var(--muted);font-size:12px;">${journalCategoryText(l)} · stock ${l.on_hand ?? 0}</span>
            <input class="input" style="width:90px;" type="number" min="1" value="${ctx.esc(l.quantity)}" oninput="Finance.setJournalLine(${i}, 'quantity', this.value)" />
            <input class="input" style="width:110px;" placeholder="Rate" value="${ctx.esc(l.rate ?? "")}" oninput="Finance.setJournalLine(${i}, 'rate', this.value)" />
            <button type="button" class="btn btn-ghost btn-sm" onclick="Finance.removeJournalLine(${i})">Remove</button>
          </div>`).join("")}
          ${(f.lines || []).length ? `<p style="margin:0;font-size:13px;"><strong>${journalTotalLine(draftLineTotals(f.lines))}</strong></p>` : ""}
        ` : transfer ? `
          <div style="display:grid;gap:8px;">
            <label>Old item <input class="input" id="fj-from" value="${ctx.esc(f.from_q)}" placeholder="Item number" oninput="Finance.searchJournalProduct('from', this.value)" /></label>
            ${f.from_label ? `<p style="margin:0;font-size:13px;">Selected ${ctx.esc(f.from_label)}</p>` : ""}
            <div id="fj-hits-from" style="display:flex;flex-direction:column;gap:4px;">${hitList(journalHits.from, "from")}</div>
            <label>New item <input class="input" id="fj-to" value="${ctx.esc(f.to_q)}" placeholder="Item number" oninput="Finance.searchJournalProduct('to', this.value)" /></label>
            ${f.to_label ? `<p style="margin:0;font-size:13px;">Selected ${ctx.esc(f.to_label)}</p>` : ""}
            <div id="fj-hits-to" style="display:flex;flex-direction:column;gap:4px;">${hitList(journalHits.to, "to")}</div>
            <label>Quantity <input class="input" type="number" min="1" value="${ctx.esc(f.quantity)}" oninput="Finance.setJournalField('quantity', this.value)" /></label>
          </div>
        ` : `
          <label>Expense category <input class="input" value="${ctx.esc(f.expense_category)}" oninput="Finance.setJournalField('expense_category', this.value)" /></label>
          <div style="display:flex;gap:16px;">
            <label style="display:flex;gap:6px;align-items:center;"><input type="radio" name="fj-mode" ${f.consume_mode === "items" ? "checked" : ""} onchange="Finance.setJournalMode('items')" /> Item wise</label>
            <label style="display:flex;gap:6px;align-items:center;"><input type="radio" name="fj-mode" ${f.consume_mode === "album" ? "checked" : ""} onchange="Finance.setJournalMode('album')" /> Album wise</label>
          </div>
          ${f.consume_mode === "album" ? `
            <label>Category
              <select class="input" onchange="Finance.loadAlbumLines(this.value)">
                <option value="">— Select category —</option>
                ${(journalCategories || []).map(c => `<option value="${ctx.esc(c)}" ${f.album === c ? "selected" : ""}>${ctx.esc(c)}</option>`).join("")}
              </select>
            </label>
            <div style="display:flex;gap:8px;align-items:end;flex-wrap:wrap;">
              <label>Default qty <input class="input" type="number" min="1" value="${ctx.esc(f.copies)}" oninput="Finance.setJournalField('copies', this.value)" /></label>
              <button type="button" class="btn btn-secondary btn-sm" onclick="Finance.applyJournalQtyAll()">Apply to all</button>
            </div>
            <p style="margin:0;font-size:12px;color:var(--muted);">Every item in this album is listed. Change any quantity (some can be 250). Add the same item again if it should be doubled. Apply to all fills every row with the default qty.</p>
            ${(f.lines || []).map((l, i) => `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <strong>${ctx.esc(l.our_product_id)}</strong>
              <span style="color:var(--muted);font-size:12px;">${journalCategoryText(l)} · stock ${l.on_hand ?? 0}</span>
              <input class="input" style="width:90px;" type="number" min="1" value="${ctx.esc(l.quantity)}" oninput="Finance.setJournalLine(${i}, 'quantity', this.value)" />
              <input class="input" style="width:110px;" placeholder="Rate" value="${ctx.esc(l.rate ?? "")}" oninput="Finance.setJournalLine(${i}, 'rate', this.value)" />
              <button type="button" class="btn btn-ghost btn-sm" onclick="Finance.removeJournalLine(${i})">Remove</button>
            </div>`).join("")}
            ${(f.lines || []).length ? `<p style="margin:0;font-size:13px;"><strong>${journalTotalLine(draftLineTotals(f.lines))}</strong></p>` : ""}
            <label>Add extra item <input class="input" id="fj-line" value="${ctx.esc(f.line_q)}" placeholder="Item number or name — same item can be added again" oninput="Finance.searchJournalProduct('line', this.value)" /></label>
            <div id="fj-hits-line" style="display:flex;flex-direction:column;gap:4px;">${hitList(journalHits.line, "line")}</div>
          ` : `
            <label>Search item <input class="input" id="fj-line" value="${ctx.esc(f.line_q)}" placeholder="Item number or name" oninput="Finance.searchJournalProduct('line', this.value)" /></label>
            <p style="margin:0;font-size:12px;color:var(--muted);">Tap a result to add it. Add as many items as you need, then set each quantity. One expense covers all of them.</p>
            <div id="fj-hits-line" style="display:flex;flex-direction:column;gap:4px;">${hitList(journalHits.line, "line")}</div>
            ${(f.lines || []).map((l, i) => `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <strong>${ctx.esc(l.our_product_id)}</strong>
              <span style="color:var(--muted);font-size:12px;">${journalCategoryText(l)} · stock ${l.on_hand ?? 0}</span>
              <input class="input" style="width:90px;" type="number" min="1" value="${ctx.esc(l.quantity)}" oninput="Finance.setJournalLine(${i}, 'quantity', this.value)" />
              <input class="input" style="width:110px;" placeholder="Rate" value="${ctx.esc(l.rate ?? "")}" oninput="Finance.setJournalLine(${i}, 'rate', this.value)" />
              <button type="button" class="btn btn-ghost btn-sm" onclick="Finance.removeJournalLine(${i})">Remove</button>
            </div>`).join("")}
            ${(f.lines || []).length ? `<p style="margin:0;font-size:13px;"><strong>${journalTotalLine(draftLineTotals(f.lines))}</strong></p>` : ""}
          `}
        `}
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary" ${f.busy ? "disabled" : ""} onclick="Finance.previewJournal()">Preview</button>
          <button type="button" class="btn btn-primary" ${f.busy ? "disabled" : ""} onclick="Finance.saveJournal()">Save journal</button>
        </div>
        ${preview ? `
          ${(preview.warnings || []).map(w => `<p style="margin:0;color:#b45309;font-size:13px;">${ctx.esc(w)}</p>`).join("")}
          <p style="margin:0;font-size:13px;">${journalTotalLine(journalTotals(preview))}</p>
          ${(preview.warnings || []).map(w => `<p style="margin:0;font-size:13px;color:#92400e;">${ctx.esc(w)}</p>`).join("")}
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn btn-secondary btn-sm" onclick="Finance.printJournalPreview()">Print</button>
            <button type="button" class="btn btn-secondary btn-sm" onclick="Finance.exportJournalExcel()">Excel</button>
          </div>
          <table class="data"><thead><tr><th>Item</th><th>Qty</th><th>Rate</th><th>Amount</th><th>On hand</th></tr></thead><tbody>
            ${(preview.lines || []).map(l => `<tr>
              <td>${ctx.esc(l.our_product_id)}</td>
              <td>${l.quantity_delta}</td>
              <td>${fmtPrice(l.rate)}</td>
              <td>${fmtPrice(l.amount)}</td>
              <td>${l.on_hand}</td>
            </tr>`).join("")}
            ${journalTotalRow(journalTotals(preview))}
          </tbody></table>
        ` : ""}
      </div>
      <div class="card table-wrap">
        <div style="display:flex;gap:8px;flex-wrap:wrap;padding:12px 12px 0;">
          <button type="button" class="btn btn-sm ${journalLedger === "all" ? "btn-primary" : "btn-secondary"}" onclick="Finance.setJournalLedger('all')">All journals</button>
          <button type="button" class="btn btn-sm ${journalLedger === "in" ? "btn-primary" : "btn-secondary"}" onclick="Finance.setJournalLedger('in')">Stock in</button>
          <button type="button" class="btn btn-sm ${journalLedger === "out" ? "btn-primary" : "btn-secondary"}" onclick="Finance.setJournalLedger('out')">Stock out</button>
          <button type="button" class="btn btn-sm ${journalLedger === "stock" ? "btn-primary" : "btn-secondary"}" onclick="Finance.setJournalLedger('stock')">Stock ledger</button>
        </div>
        ${journalListHtml()}
      </div>`;
  }

  function journalListHtml() {
    if (journalLedger === "stock") return stockLedgerTable();
    const rows = journalsForLedger();
    if (!rows.length) return `<p style="padding:16px;margin:0;color:var(--muted);">No journals yet.</p>`;
    return `<table class="data"><thead><tr><th>Date</th><th>Kind</th><th>Note</th><th>Cost</th><th></th></tr></thead><tbody>
      ${rows.map(j => `<tr>
        <td>${ctx.esc(j.journal_date)}</td>
        <td>${journalKindLabel(j.kind)}${j.voided_at ? " · voided" : ""}</td>
        <td>${ctx.esc(j.narration || "—")}</td>
        <td>${fmtPrice(j.total_cost)}</td>
        <td>${j.voided_at ? "" : `<button class="btn btn-ghost btn-sm" onclick="Finance.voidJournal(${j.id})">Void</button>`}</td>
      </tr>`).join("")}
    </tbody></table>`;
  }

  function stockLedgerTable() {
    const rows = [];
    for (const j of journalsForLedger()) {
      if (j.voided_at) continue;
      for (const ln of j.lines || []) {
        rows.push(`<tr>
          <td>${ctx.esc(j.journal_date)}</td>
          <td>${journalKindLabel(j.kind)}</td>
          <td>${ctx.esc(ln.our_product_id)}</td>
          <td>${ln.quantity_delta}</td>
          <td>${ctx.esc(j.narration || "—")}</td>
          <td><button class="btn btn-ghost btn-sm" onclick="Finance.voidJournal(${j.id})">Void</button></td>
        </tr>`);
      }
    }
    if (!rows.length) return `<p style="padding:16px;margin:0;color:var(--muted);">No stock in or stock out yet.</p>`;
    return `<table class="data"><thead><tr><th>Date</th><th>Kind</th><th>Item</th><th>Qty</th><th>Note</th><th></th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
  }

  function journalPieces(preview) {
    return journalTotals(preview).qty;
  }

  function journalTotals(preview) {
    const lines = preview?.lines || [];
    const qty = lines.reduce((sum, line) => sum + Math.abs(Number(line.quantity_delta) || 0), 0);
    const amount = lines.reduce((sum, line) => sum + (Number(line.amount) || 0), 0);
    return { items: lines.length, qty, amount: amount || Number(preview?.total_cost) || 0 };
  }

  function draftLineTotals(lines) {
    const rows = lines || [];
    const qty = rows.reduce((sum, line) => sum + Math.abs(Number(line.quantity) || 0), 0);
    const amount = rows.reduce((sum, line) => {
      const q = Number(line.quantity) || 0;
      const rate = Number(line.rate);
      return sum + (Number.isFinite(rate) ? q * rate : 0);
    }, 0);
    return { items: rows.length, qty, amount };
  }

  function journalTotalLine(t) {
    return `Total · ${t.items} item(s) · Qty ${t.qty} · Amount ${fmtPrice(t.amount)}`;
  }

  function journalTotalRow(t) {
    return `<tr>
      <td><strong>Total · ${t.items} item(s)</strong></td>
      <td><strong>${t.qty}</strong></td>
      <td></td>
      <td><strong>${fmtPrice(t.amount)}</strong></td>
      <td></td>
    </tr>`;
  }

  function printJournalPreview() {
    const preview = journalForm?.preview;
    if (!preview) return;
    const totals = journalTotals(preview);
    const rows = (preview.lines || []).map(l => `<tr>
      <td>${ctx.esc(l.our_product_id)}</td>
      <td>${ctx.esc(String(l.quantity_delta))}</td>
      <td>${ctx.esc(String(l.rate ?? ""))}</td>
      <td>${ctx.esc(String(l.amount ?? ""))}</td>
      <td>${ctx.esc(String(l.on_hand ?? ""))}</td>
    </tr>`).join("");
    const title = journalKindLabel(journalForm?.kind);
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${ctx.esc(title)}</title>
      <style>body{font-family:sans-serif;font-size:12px;color:#111}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:4px 6px;text-align:left}h1{font-size:16px}</style>
      </head><body>
      <h1>${ctx.esc(title)}</h1>
      <p>${ctx.esc(journalTotalLine(totals))}</p>
      <table><thead><tr><th>Item</th><th>Qty</th><th>Rate</th><th>Amount</th><th>On hand</th></tr></thead>
      <tbody>${rows}${journalTotalRow(totals)}</tbody></table>
      </body></html>`;
    const w = window.open("", "_blank");
    if (!w) return ctx.toast("Allow pop-ups to print", "error");
    w.document.open();
    w.document.write(html);
    w.document.close();
    w.focus();
    let started = false;
    const go = () => {
      if (started) return;
      started = true;
      try { w.print(); } catch (_) {}
    };
    w.addEventListener("load", go);
    setTimeout(go, 200);
  }

  function exportJournalExcel() {
    const preview = journalForm?.preview;
    if (!preview) return;
    const totals = journalTotals(preview);
    const sheet = [
      ["Items", totals.items],
      ["Total qty", totals.qty],
      ["Total amount", totals.amount],
      [],
      ["Item", "Qty", "Rate", "Amount", "On hand"],
      ...(preview.lines || []).map(l => [l.our_product_id, l.quantity_delta, l.rate, l.amount, l.on_hand]),
      [`Total · ${totals.items} item(s)`, totals.qty, "", totals.amount, ""],
    ];
    Xlsx.download(`${journalKindLabel(journalForm?.kind).replace(/\s+/g, "-").toLowerCase()}.xlsx`, sheet);
  }

  function setJournalKind(kind) {
    if (!journalForm) journalForm = blankJournalForm();
    journalForm.kind = kind;
    journalForm.preview = null;
    if (kind === "direct_in") journalLedger = "in";
    else if (kind === "direct_out") journalLedger = "out";
    renderJournal();
  }

  function setJournalMode(mode) {
    if (!journalForm) journalForm = blankJournalForm();
    journalForm.consume_mode = mode;
    journalForm.preview = null;
    if (mode === "album") journalForm.lines = [];
    renderJournal();
  }

  function setJournalField(key, value) {
    if (!journalForm) journalForm = blankJournalForm();
    journalForm[key] = value;
    journalForm.preview = null;
  }

  function applyJournalQtyAll() {
    if (!journalForm) return;
    const qty = Math.max(1, parseInt(journalForm.copies, 10) || 1);
    journalForm.copies = String(qty);
    for (const line of journalForm.lines || []) line.quantity = qty;
    journalForm.preview = null;
    renderJournal();
  }

  async function loadAlbumLines(name) {
    if (!journalForm) journalForm = blankJournalForm();
    const album = (name || "").trim();
    journalForm.album = album;
    journalForm.preview = null;
    journalForm.lines = [];
    journalHits.line = [];
    if (!album) {
      renderJournal();
      return;
    }
    journalForm.busy = true;
    renderJournal();
    try {
      const rows = await ctx.api(`/stock-journals/products?q=${encodeURIComponent(album)}`, {}, 0) || [];
      const qty = Math.max(1, parseInt(journalForm.copies, 10) || 1);
      journalForm.lines = rows.map(p => ({
        catalog_product_id: p.catalog_product_id,
        our_product_id: p.our_product_id,
        category: p.category,
        second_category: p.second_category,
        category_3: p.category_3,
        quantity: qty,
        rate: p.buying_price || "",
        on_hand: p.quantity_on_hand,
      }));
      if (!rows.length) ctx.toast("No items in this album", "error");
    } catch (e) {
      journalForm.lines = [];
      ctx.toast(e.message, "error");
    } finally {
      journalForm.busy = false;
      renderJournal();
    }
  }

  function setJournalLine(i, key, value) {
    if (!journalForm?.lines[i]) return;
    journalForm.lines[i][key] = value;
    journalForm.preview = null;
  }

  function removeJournalLine(i) {
    journalForm.lines.splice(i, 1);
    journalForm.preview = null;
    renderJournal();
  }

  function searchJournalProduct(which, value) {
    if (!journalForm) journalForm = blankJournalForm();
    if (which === "from") journalForm.from_q = value;
    else if (which === "to") journalForm.to_q = value;
    else journalForm.line_q = value;
    clearTimeout(journalTimer);
    const q = (value || "").trim();
    const paintHits = () => {
      const host = document.getElementById(`fj-hits-${which}`);
      if (!host) return;
      host.innerHTML = hitButtons(journalHits[which], which);
    };
    if (q.length < 1) {
      journalHits[which] = [];
      paintHits();
      return;
    }
    journalTimer = setTimeout(async () => {
      try {
        const rows = await ctx.api(`/stock-journals/products?q=${encodeURIComponent(q)}`, {}, 0) || [];
        if ((which === "from" ? journalForm.from_q : which === "to" ? journalForm.to_q : journalForm.line_q).trim() !== q) return;
        journalHits[which] = rows;
      } catch (e) {
        journalHits[which] = [];
        ctx.toast(e.message, "error");
      }
      paintHits();
    }, 200);
  }

  function hitButtons(hits, which) {
    return (hits || []).map(p => `
      <button type="button" class="btn btn-secondary btn-sm" style="justify-content:flex-start;" onclick="Finance.pickJournalProduct('${which}', ${p.catalog_product_id})">
        ${ctx.esc(p.our_product_id)}${p.category ? ` · ${ctx.esc(p.category)}` : ""} · stock ${p.quantity_on_hand ?? 0}${p.buying_price ? ` · buy ${ctx.esc(p.buying_price)}` : ""}
      </button>`).join("");
  }

  function pickJournalProduct(which, id) {
    const p = (journalHits[which] || []).find(x => x.catalog_product_id === id);
    if (!p || !journalForm) return;
    if (which === "from") {
      journalForm.from_id = id;
      journalForm.from_label = p.our_product_id;
      journalForm.from_q = p.our_product_id;
    } else if (which === "to") {
      journalForm.to_id = id;
      journalForm.to_label = p.our_product_id;
      journalForm.to_q = p.our_product_id;
    } else {
      const qty = journalForm.consume_mode === "album"
        ? Math.max(1, parseInt(journalForm.copies, 10) || 1)
        : 1;
      journalForm.lines.push({
        catalog_product_id: id,
        our_product_id: p.our_product_id,
        category: p.category,
        second_category: p.second_category,
        category_3: p.category_3,
        quantity: qty,
        rate: p.buying_price || "",
        on_hand: p.quantity_on_hand,
      });
      journalForm.line_q = "";
    }
    journalHits[which] = [];
    journalForm.preview = null;
    renderJournal();
  }

  async function previewJournal() {
    syncJournalFields();
    journalForm.busy = true;
    renderJournal();
    try {
      journalForm.preview = await ctx.api("/stock-journals/preview", { method: "POST", body: JSON.stringify(journalBody()) }, 0);
    } catch (e) {
      journalForm.preview = null;
      ctx.toast(e.message, "error");
    } finally {
      journalForm.busy = false;
      renderJournal();
    }
  }

  async function saveJournal() {
    syncJournalFields();
    journalForm.busy = true;
    renderJournal();
    ctx.showLoading?.();
    try {
      const saved = await ctx.api("/stock-journals", { method: "POST", body: JSON.stringify(journalBody()) }, 0);
      ctx.toast(saved.kind === "consumption" ? "Sample cost recorded" : saved.kind === "direct_out" ? "Stock out recorded" : saved.kind === "direct_in" ? "Stock in recorded" : "Stock moved", "success");
      journalForm = blankJournalForm();
      journalHits = { from: [], to: [], line: [] };
      ctx.invalidateCache?.("/stock");
      ctx.invalidateCache?.("/expenses");
      await loadJournals();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally {
      if (journalForm) journalForm.busy = false;
      ctx.hideLoading?.();
      renderJournal();
    }
  }

  async function voidJournal(id) {
    if (!ctx.isOwnerAdmin?.()) {
      const passKey = window.prompt("Your cancel key");
      if (!passKey || !passKey.trim()) return ctx.toast("Enter your cancel key", "error");
      window.__jcCancelKey = passKey.trim();
    } else {
      window.__jcCancelKey = "";
    }
    const reason = window.prompt("Reason to void this journal");
    if (!reason || !reason.trim()) return;
    ctx.showLoading?.();
    try {
      await ctx.api(`/stock-journals/${id}/void`, { method: "POST", body: JSON.stringify({ reason: reason.trim() }) }, 0);
      ctx.toast("Journal voided. Stock put back.", "success");
      ctx.invalidateCache?.("/stock");
      ctx.invalidateCache?.("/expenses");
      await loadJournals();
    } catch (e) { ctx.toast(e.message, "error"); }
    finally { ctx.hideLoading?.(); }
  }

// @slice 07-public
  return {
    init, showHub, showQuickEntry, openQuickEntry, showArApHub, quickVendorPayment, onVendorPaySearch, pickVendorPay, clearVendorPay, reviewVendorPay, backVendorPay, submitVendorPay, quickCustomerPayment, closeQuickPay, submitQuickPay, quickAddExpense, quickMultipleExpenses, reviewMultipleExpenses, backMultipleExpenses, confirmMultipleExpenses, addExpenseSet, removeExpenseSet, addExpenseLine, removeExpenseLine, enterExpenseLine, onExpenseSubInput, onExpenseSubFocus, onExpenseSubKey, onExpenseSubBlur, pickExpenseSub, openAddSubcategory, openCreateHead, saveNewHead, saveNewSubcategory, pickHeadName, pickSubName, paintHeadMatches, paintSubMatches, paintExpenseSetBalance, paintExpenseSetTotal, paintPickedBalance, paintPaidFromBalance, filterPaidFrom, paintSingleExpenseBalance, loadNeedsAction,
    setHubMode, setChip, setHubSearch, setBrowseSection, setShowSettled, setReportTab,
    showAp, showAr, showExpenses, showRevenue, showCost, showPnl, showFreight,
    showRouteCollections, openRouteCollection, openRouteCustomer, backRouteCustomers, printRouteCollection,
    showApFromVendor, showArFromCustomer, openVendorAp, openEntry, openSettle, closeSettle, submitSettle, setSettleFile, onApSettleAmount,
    setApTab, toggleBill, addDebitNote, editDebitNote, voidDebitNote,
    openCustomerAr, refreshOpenAr, setArTab, toggleArDetails, openArSettle, closeArSettle, submitArSettle, onArSettleAmount,
    toggleCollectDateLock, onCollectDateInput,
    undoArPayment, undoApPayment, setRealEntriesOnly, setIncludeAgentEntries, viewCustomerBill,
    shareArStatement, setArFrom, setArTo, toggleArLedgerOrder, printCustomerLedger, downloadCustomerLedger, excelCustomerLedger, shareApStatement,
    setArOpeningBalance, setApOpeningBalance, saveArOpeningBalance, saveApOpeningBalance,
    openExpenseForm, onExpenseHeadChange, showExpenseHead, addExpenseHead, addExpenseSubhead, renameSelectedSubhead, addExpenseSource, renameExpenseSource, deleteExpenseSource, editExpense, saveExpenseEdit, closeExpenseForm, submitExpense, deleteExpense, onExpenseFilterChange, clearExpenseFilters,
    setJournalKind, setJournalLedger, setJournalMode, setJournalField, setJournalLine, removeJournalLine, searchJournalProduct,
    loadAlbumLines, applyJournalQtyAll,
    pickJournalProduct, previewJournal, printJournalPreview, exportJournalExcel, saveJournal, voidJournal,
    editApPayment, saveApPaymentEdit, editArPayment, saveArPaymentEdit,
    openLossForm, closeLossForm, submitLoss, deleteLoss,
    openFreightAgent, openFreightSettle, openFreightAdvance, openFreightAdjust, openFreightEdit, closeFreightSettle, submitFreightSettle,
    setFreightSettleFile, shareFreightStatement, printFreightPayment,
  };
})();
