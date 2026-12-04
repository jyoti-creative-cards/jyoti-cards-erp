  async function openCustomerDetail(id, opts = {}) {
    const c = await api(`/customers/${id}`);
    detailMode = "customer"; detailId = id;
    customerLedgerExpanded = null;
    customerLedgerOpenIds = new Set();
    customerLedgerExpandAll = true;
    customerAr = null;
    customerLedger = [];
    let tab = opts.tab || "activity";
    if (tab === "orders" || tab === "money" || tab === "returns") tab = "activity";
    const body = `
      <div class="profile-hero" style="margin:-24px -24px 16px;border-radius:0;">
        <h2>${c.party_number ? `<span style="color:var(--muted);font-size:16px;font-weight:600;margin-right:6px;">#${c.party_number}</span>` : ""}${esc(c.business_name)}${!c.is_active && !c.deleted_at ? ' <span class="badge badge-amber" style="font-size:13px;vertical-align:middle;">Inactive</span>' : ""}${c.deleted_at ? ' <span class="badge badge-red" style="font-size:13px;vertical-align:middle;">Deleted</span>' : ""}</h2>
        <p>${esc(c.person_name || "No contact person")}</p>
        <div class="profile-meta">
          <span class="badge badge-blue">${esc(c.phone)}</span>
          ${c.alias ? `<span class="badge badge-gray">${esc(c.alias)}</span>` : ""}
          ${c.city_name ? `<span class="badge badge-green">${esc(c.city_name)}</span>` : ""}
          ${c.route_name ? `<span class="badge badge-gray">${esc(c.route_name)}</span>` : ""}
          ${c.marker_1 ? `<span class="badge badge-blue">${esc(c.marker_1)}</span>` : ""}
          ${c.marker_2 ? `<span class="badge badge-amber">${esc(c.marker_2)}</span>` : ""}
          ${getOtherNotes(c) ? `<span class="badge badge-green">${esc(getOtherNotes(c))}</span>` : ""}
          ${c.payment_type === "CASH" && ![(c.marker_1||""),(c.marker_2||""),getOtherNotes(c)].join(" ").toUpperCase().includes("CASH") ? `<span class="badge badge-amber">CASH</span>` : ""}
        </div>
        ${(c.outstanding_balance !== null && c.outstanding_balance !== undefined) ? `
        <div class="credit-summary" style="margin-top:12px;display:flex;gap:16px;flex-wrap:wrap;">
          <div class="credit-stat"><span class="credit-label">Outstanding</span><span class="credit-val ${Number(c.outstanding_balance)>0?'text-danger':Number(c.outstanding_balance)<0?'text-success':''}">${fmtPersonMoney(c.outstanding_balance)}</span></div>
          <div class="credit-stat"><span class="credit-label">Credit Limit</span><span class="credit-val">${c.credit_limit !== null && c.credit_limit !== undefined ? "₹" + Number(c.credit_limit).toLocaleString("en-IN") : "₹0"}</span></div>
          <div class="credit-stat"><span class="credit-label">Available</span><span class="credit-val ${Number(c.available_credit)<0?'text-danger':'text-success'}">${fmtPersonMoney(c.available_credit)}</span></div>
        </div>` : ""}
      </div>
      <div class="ord-mode-toggle" role="tablist" style="margin-bottom:16px;">
        <button type="button" class="ord-mode-btn ${tab === "activity" ? "active" : ""}" onclick="App.openCustomerDetail(${c.id},{tab:'activity'})">Activity</button>
        <button type="button" class="ord-mode-btn ${tab === "profile" ? "active" : ""}" onclick="App.openCustomerDetail(${c.id},{tab:'profile'})">Profile</button>
      </div>
      <div id="customer-workspace">
        ${tab === "activity" ? `
          <div id="customer-summary-wrap" class="person-summary"></div>
          <div id="customer-actions-wrap" class="person-actions"></div>
          <div id="customer-ledger-wrap"><p style="color:var(--muted);font-size:13px;">Loading activity…</p></div>
        ` : ""}
        ${tab === "profile" ? `
          <div class="review-grid">
            ${reviewRow("Secondary Phone", c.secondary_phone)}
            ${reviewRow("GST Number", c.gst_number)}
            ${reviewRow("Address", c.address)}
            ${reviewRow("Additional details", c.additional_details)}
            ${reviewRow("Credit Limit", c.credit_limit !== null && c.credit_limit !== undefined ? "₹" + Number(c.credit_limit).toLocaleString("en-IN") : "₹0")}
            ${reviewRow("Available Credit", c.available_credit !== null && c.available_credit !== undefined ? fmtPersonMoney(c.available_credit) : "—")}
            ${reviewRow("Outstanding (AR)", c.outstanding_balance !== null && c.outstanding_balance !== undefined ? fmtPersonMoney(c.outstanding_balance) : "—")}
            ${reviewRow("Credit Override", c.credit_override ? "Allowed" : "Not allowed")}
            ${reviewRow("Opening", c.opening_balance_due ? fmtPersonMoney(c.opening_balance_due) : "—")}
            ${reviewRow("Opening as on", c.opening_balance_as_on || "—")}
            ${reviewRow("Status", c.deleted_at ? "Deleted" : c.is_active ? "Active" : "Inactive")}
            ${reviewRow("Password", "Unique — sent on WhatsApp")}
            ${reviewRow("Created", fmtDate(c.created_at))}
            ${reviewRow("Last Updated", fmtDate(c.updated_at))}
          </div>
          ${changeHistoryTable(c.change_history)}
        ` : ""}
      </div>`;
    const footerBtns = [];
    if (canWrite("customers")) {
      if (c.deleted_at) {
        // In recycle bin → restore only
        footerBtns.push(`<button class="btn btn-primary btn-sm" onclick="App.restoreCustomer(${c.id})">Restore</button>`);
      } else if (!c.is_active) {
        // Inactive → edit + restore to active + delete
        footerBtns.push(`<button class="btn btn-secondary btn-sm" onclick="App.openCustomerEdit(${c.id})">Edit</button>`);
        footerBtns.push(`<button class="btn btn-primary btn-sm" onclick="App.toggleCustomerActive(${c.id}, true)">Make Active</button>`);
        footerBtns.push(`<button class="btn btn-danger btn-sm" onclick="App.deleteCustomer(${c.id})">Delete</button>`);
      } else {
        // Active → mark inactive + delete + edit
        footerBtns.push(`<button class="btn btn-secondary btn-sm" onclick="App.toggleCustomerActive(${c.id}, false)">Mark Inactive</button>`);
        footerBtns.push(`<button class="btn btn-danger btn-sm" onclick="App.deleteCustomer(${c.id})">Delete</button>`);
        footerBtns.push(`<button class="btn btn-secondary btn-sm" onclick="App.openCustomerEdit(${c.id})">Edit</button>`);
        footerBtns.push(`<button class="btn btn-secondary" onclick="App.sendCredentials(${c.id})">Send login</button>`);
      }
    }
    footerBtns.push(`<button class="btn btn-primary" style="flex:1;" onclick="App.closeDetail()">Close</button>`);
    openDetail(c.business_name, body, footerBtns.join(""), "lg");
    if (tab === "activity") await refreshCustomerLedger(id);
  }

  function renderCustomerActions(id, openingDue, openingAsOn) {
    const el = document.getElementById("customer-actions-wrap");
    if (!el) return;
    customerActionMeta = { id, openingDue, openingAsOn };
    const canSell = canWrite("customer_orders");
    const canSeeAr = isAdmin() || can("ar.read");
    const canCollectAr = isAdmin() || can("ar.write");
    const due = canSeeAr && customerAr && Number(customerAr.outstanding) > 0;
    const bits = [];
    // Everyday jobs: phone/offline order + bill + their order list.
    if (canSell) {
      bits.push(`<button class="btn btn-primary btn-sm" onclick="App.createCustomerOrder(${id})">Order</button>`);
      if (!orderTaker()) {
        bits.push(`<button class="btn btn-secondary btn-sm" onclick="App.billCustomer(${id})">Bill</button>`);
        bits.push(`<button class="btn btn-secondary btn-sm" onclick="App.openSelling(${id})">Orders</button>`);
      }
    }
    if (canSeeAr) {
      bits.push(`<button class="btn btn-secondary btn-sm" onclick="App.showCustomerMoneyLedger(${id})">Ledger</button>`);
    }
    bits.push(`<button type="button" class="btn btn-secondary btn-sm" onclick="App.setCustomerLedgerDetails(${customerLedgerExpandAll ? "false" : "true"})">${customerLedgerExpandAll ? "Hide details" : "View details"}</button>`);
    if (due && canCollectAr) {
      bits.push(`<button class="btn btn-secondary btn-sm" onclick="App.collectCustomer(${id})">Collect</button>`);
    }
    const more = [];
    if (canSell && !orderTaker()) {
      more.push(`<button type="button" onclick="App.closeDetail();App.showView('returns');Returns.openCreate?.(${id})">Return</button>`);
    }
    if (canCollectAr && !due) more.push(`<button type="button" onclick="App.collectCustomer(${id})">Collect</button>`);
    if (canSeeAr) more.push(`<button type="button" onclick="App.openCustomerMoney(${id})">Money statement</button>`);
    if (isAdmin()) {
      more.push(`<button type="button" onclick="App.setCustomerOpeningBalance(${id}, '${esc(openingDue || "")}', '${esc(openingAsOn || "")}')">Opening</button>`);
    }
    if (more.length) {
      bits.push(`<details class="person-more"><summary>More</summary><div class="person-more-menu">${more.join("")}</div></details>`);
    }
    el.innerHTML = bits.join("") || "";
  }

  async function refreshCustomerLedger(id) {
    const wrap = document.getElementById("customer-ledger-wrap");
    const sumWrap = document.getElementById("customer-summary-wrap");
    try {
      const [ledgerRes, ar, cust] = await Promise.all([
        api(`/customers/${id}/ledger`, {}, 0),
        (isAdmin() || can("ar.read")) ? api(`/accounts-receivable/customer/${id}`, {}, 0).catch(() => null) : Promise.resolve(null),
        api(`/customers/${id}`, {}, 0).catch(() => null),
      ]);
      customerLedger = ledgerRes.items || [];
      partyAgentName = ledgerRes.commission_agent_name || "";
      customerAr = ar;
      if (sumWrap) {
        if (ar) {
          sumWrap.innerHTML = `<div class="person-summary-grid">
            <div><span class="person-summary-label">Due</span><strong>${fmtPersonMoney(ar.outstanding)}</strong></div>
            <div><span class="person-summary-label">Opening</span><strong>${fmtPersonMoney(ar.opening_total || "0")}</strong></div>
            <div><span class="person-summary-label">Bills</span><strong>${fmtPersonMoney(ar.bill_total)}</strong></div>
            <div><span class="person-summary-label">Collected</span><strong>${fmtPersonMoney(ar.payment_total)}</strong></div>
          </div>`;
        } else if (cust && cust.outstanding_balance != null && cust.outstanding_balance !== "") {
          sumWrap.innerHTML = `<div class="person-summary-grid">
            <div><span class="person-summary-label">Due</span><strong>${fmtPersonMoney(cust.outstanding_balance)}</strong></div>
          </div>`;
        } else {
          sumWrap.innerHTML = "";
        }
      }
      renderCustomerActions(id, cust?.opening_balance_due, cust?.opening_balance_as_on);
      if (wrap) wrap.innerHTML = renderCustomerStatement(id, { showExpand: false });
    } catch (e) {
      if (wrap) wrap.innerHTML = `<p style="color:var(--danger);font-size:13px;">${esc(e.message)}</p>`;
    }
  }

  async function showCustomerMoneyLedger(id) {
    const wrap = document.getElementById("customer-ledger-wrap");
    if (!wrap) return;
    wrap.innerHTML = `<p style="color:var(--muted);font-size:13px;">Loading ledger…</p>`;
    try {
      const ar = await api(`/accounts-receivable/customer/${id}`, {}, 0);
      const rows = (ar?.entries || []).slice().sort((a, b) => String(b.display_date || b.created_at || "").localeCompare(String(a.display_date || a.created_at || "")));
      if (!rows.length) {
        wrap.innerHTML = `<p style="color:var(--muted);font-size:13px;">No bills or payments yet.</p>`;
        return;
      }
      wrap.innerHTML = `<div class="card table-wrap"><table class="data"><thead><tr>
        <th>When</th><th>What</th><th>Detail</th><th>Amount</th><th>Balance</th><th></th>
      </tr></thead><tbody>
        ${rows.map(e => {
          const kind = { bill: "Bill", credit_note: "Credit", opening_balance: "Opening", payment: "Payment", payment_reversal: "Reversal" }[e.entry_type] || e.entry_type;
          const view = e.bill_id ? `<button type="button" class="btn btn-ghost btn-sm" onclick="Finance.viewCustomerBill(${e.bill_id})">View detail</button>` : "";
          return `<tr>
            <td style="font-size:12px;">${fmtDay(e.display_date || e.value_date || e.created_at)}</td>
            <td>${esc(kind)}</td>
            <td>${esc(e.display_name || e.description || "")}</td>
            <td>${fmtPersonMoney(e.signed_amount)}</td>
            <td><strong>${fmtPersonMoney(e.running_balance)}</strong></td>
            <td>${view}</td>
          </tr>`;
        }).join("")}
      </tbody></table></div>`;
    } catch (e) {
      wrap.innerHTML = `<p style="color:var(--danger);font-size:13px;">${esc(e.message)}</p>`;
    }
  }

  function setCustomerRealOnly(on) {
    customerRealOnly = !!on;
    repaintLedgers();
  }

  function setIncludeAgentEntries(on) {
    includeAgentEntries = !!on;
    repaintLedgers();
  }

  function isAgentLedgerEntry(e) {
    return !!((e && e.details && e.details.commission_agent_name) || "");
  }

  function agentLedgerName() {
    if (partyAgentName) return partyAgentName;
    const hit = (customerLedger || []).find(isAgentLedgerEntry);
    return (hit && hit.details.commission_agent_name) || "";
  }

  function withoutAgentEntries(items) {
    if (includeAgentEntries) return items;
    return items.filter(e => !isAgentLedgerEntry(e));
  }

  function customerRealBar() {
    const agent = agentLedgerName();
    const hidden = (customerLedger || []).filter(isAgentLedgerEntry).length;
    const agentBox = agent
      ? `<label style="display:inline-flex;gap:6px;align-items:center;margin:0 0 10px 16px;font-size:13px;">
      <input type="checkbox" data-agent-include="1" ${includeAgentEntries ? "checked" : ""} onchange="App.setIncludeAgentEntries(this.checked)" />
      Include ${esc(agent)} entries (${hidden})
    </label>`
      : "";
    return `<label style="display:inline-flex;gap:6px;align-items:center;margin:0 0 10px;font-size:13px;">
      <input type="checkbox" ${customerRealOnly ? "checked" : ""} onchange="App.setCustomerRealOnly(this.checked)" />
      Real entries only
    </label>${agentBox}`;
  }

  function renderCustomerStatement(customerId, opts = {}) {
    let orders = withoutAgentEntries(customerLedger.filter(e => e.event_type === "order_placed" || e.event_type === "order_cancelled"));
    let bills = withoutAgentEntries(customerLedger.filter(e => e.event_type === "customer_bill"));
    let payments = withoutAgentEntries(customerLedger.filter(e => e.event_type === "ar_payment"));
    if (customerRealOnly) {
      orders = orders.filter(e => e.event_type !== "order_cancelled");
      bills = bills.filter(e => !String(e.title || "").toLowerCase().startsWith("cancelled"));
      payments = payments.filter(e => !e.details?.reversed);
    }
    const returns = withoutAgentEntries(customerLedger.filter(e => e.event_type === "customer_return"));
    const openings = withoutAgentEntries(customerLedger.filter(e => e.event_type === "ar_opening"));
    const sections = [];

    const group = (title, items, rowFn) => {
      if (!items.length) return;
      sections.push(`<div class="vled-group"><div class="vled-group-title">${esc(title)}</div>${items.map(rowFn).join("")}</div>`);
    };

    group("Orders", orders, (e) => {
      const d = e.details || {};
      const open = ledgerRowOpen(e.id);
      const lines = d.lines || [];
      return `<div class="vled-card ${open ? "is-open" : ""}">
        <button type="button" class="vled-head" onclick="App.toggleCustomerLedgerRow('${e.id}')">
          <div>
            <div class="vled-title">${e.event_type === "order_cancelled" ? "Cancelled" : "Placed"} · #${d.placement_id || "—"}</div>
            <div class="vled-meta">${fmtDate(e.occurred_at)} · ${lines.length} lines · ${esc(e.summary || "")}</div>
          </div>
          <span class="vled-chevron">${open ? "Hide" : "View detail"}</span>
        </button>
        ${open ? `<div class="vled-body">
          <table class="data fin-mini"><thead><tr><th>Product</th><th>Qty</th><th>Rate</th></tr></thead><tbody>
            ${lines.map(l => `<tr><td>${esc(l.our_product_id)}</td><td>${l.quantity ?? "—"}</td><td>${fmtPersonMoney(l.unit_price ?? l.selling_price ?? l.buying_price)}</td></tr>`).join("") || "<tr><td colspan=3>—</td></tr>"}
          </tbody></table>
          <div class="vled-actions">
            <button class="btn btn-secondary btn-sm" onclick="App.openSelling(${customerId})">Open orders</button>
          </div>
        </div>` : ""}
      </div>`;
    });

    group("Bills / sold", bills, (e) => {
      const d = e.details || {};
      const open = ledgerRowOpen(e.id);
      const lines = d.lines || [];
      return `<div class="vled-card ${open ? "is-open" : ""}">
        <button type="button" class="vled-head" onclick="App.toggleCustomerLedgerRow('${e.id}')">
          <div>
            <div class="vled-title">Bill ${esc(d.bill_number || "")}${d.commission_agent_name ? ` · Agent ${esc(d.commission_agent_name)}` : " · This party"}</div>
            <div class="vled-meta">${fmtDate(e.occurred_at)} · ${fmtPersonMoney(d.grand_total)} · ${lines.length} lines</div>
          </div>
          <span class="vled-chevron">${open ? "Hide" : "View detail"}</span>
        </button>
        ${open ? `<div class="vled-body">
          <table class="data fin-mini"><thead><tr><th>Product</th><th>Qty</th><th>Amount</th></tr></thead><tbody>
            ${lines.map(l => `<tr><td>${esc(l.our_product_id)}</td><td>${l.quantity ?? "—"}</td><td>${fmtPersonMoney(l.billed_amount)}</td></tr>`).join("") || "<tr><td colspan=3>—</td></tr>"}
          </tbody></table>
          <div class="vled-actions">
            ${d.bill_id ? `<button class="btn btn-primary btn-sm" onclick="CustomerOrders.openBillDoc(${d.bill_id}, false)">Bill PDF</button>` : ""}
            <button class="btn btn-secondary btn-sm" onclick="App.openSelling(${customerId}, 'billed')">Open bills</button>
          </div>
        </div>` : ""}
      </div>`;
    });

    group("Payments", payments, (e) => {
      const d = e.details || {};
      const open = ledgerRowOpen(e.id);
      return `<div class="vled-card ${open ? "is-open" : ""}">
        <button type="button" class="vled-head" onclick="App.toggleCustomerLedgerRow('${e.id}')">
          <div>
            <div class="vled-title">Collected ${esc(d.payment_ref || "")}</div>
            <div class="vled-meta">${fmtDate(e.occurred_at)} · ${fmtPersonMoney(d.amount)}${d.comment ? ` · ${esc(d.comment)}` : ""}</div>
          </div>
          <span class="vled-chevron">${open ? "Hide" : "View detail"}</span>
        </button>
        ${open ? `<div class="vled-body">
          <div class="vled-meta" style="margin-bottom:8px;">
            Ref ${esc(d.payment_ref || "—")} · ${fmtPersonMoney(d.amount)}${d.comment ? ` · ${esc(d.comment)}` : ""}${d.payment_mode ? ` · ${esc(d.payment_mode)}` : ""}
          </div>
          <div class="vled-actions">
            ${isAdmin() && d.ledger_entry_id && !d.reversed ? `
              <button class="btn btn-secondary btn-sm" onclick="Finance.undoArPayment(${d.ledger_entry_id},'reverse',${customerId})">Reverse</button>
              <button class="btn btn-ghost btn-sm" onclick="Finance.undoArPayment(${d.ledger_entry_id},'void',${customerId})">Void</button>
            ` : ""}
            ${d.reversed ? `<span class="badge badge-amber">Reversed</span>` : ""}
            ${(isAdmin() || can("ar.write")) ? `<button class="btn btn-secondary btn-sm" onclick="App.collectCustomer(${customerId})">Collect again</button>` : ""}
            ${(isAdmin() || can("ar.read")) ? `<button class="btn btn-secondary btn-sm" onclick="Finance.showArFromCustomer(${customerId})">Open AR</button>` : ""}
          </div>
        </div>` : ""}
      </div>`;
    });

    group("Returns", returns, (e) => {
      const d = e.details || {};
      const open = ledgerRowOpen(e.id);
      const lines = d.lines || [];
      return `<div class="vled-card ${open ? "is-open" : ""}">
        <button type="button" class="vled-head" onclick="App.toggleCustomerLedgerRow('${e.id}')">
          <div>
            <div class="vled-title">Return ${esc(d.return_number || "")}</div>
            <div class="vled-meta">${fmtDate(e.occurred_at)} · Credit ${fmtPersonMoney(d.credit_amount)}</div>
          </div>
          <span class="vled-chevron">${open ? "Hide" : "View detail"}</span>
        </button>
        ${open ? `<div class="vled-body">
          <table class="data fin-mini"><thead><tr><th>Product</th><th>Qty</th><th>Amount</th></tr></thead><tbody>
            ${lines.map(l => `<tr><td>${esc(l.our_product_id)}</td><td>${l.quantity ?? "—"}</td><td>${fmtPersonMoney(l.billed_amount)}</td></tr>`).join("") || "<tr><td colspan=3>—</td></tr>"}
          </tbody></table>
        </div>` : ""}
      </div>`;
    });

    group("Opening", openings, (e) => {
      const d = e.details || {};
      return `<div class="vled-card">
        <div class="vled-head" style="cursor:default;">
          <div>
            <div class="vled-title">Opening</div>
            <div class="vled-meta">${fmtDate(e.occurred_at)} · ${fmtPersonMoney(d.amount)}${d.as_on ? ` · as on ${esc(d.as_on)}` : ""}</div>
          </div>
        </div>
      </div>`;
    });

    const emptyNote = customerLedger.length
      ? `<p style="color:var(--muted);font-size:13px;">No real entries. Uncheck Real entries only to see voids.</p>`
      : `<p style="color:var(--muted);font-size:13px;">Nothing yet. Place an order or bill this customer.</p>`;
    const expandBtn = opts.showExpand === false
      ? ""
      : `<button type="button" class="btn btn-secondary btn-sm" style="margin:0 0 10px 8px;" onclick="App.setCustomerLedgerDetails(${customerLedgerExpandAll ? "false" : "true"})">${customerLedgerExpandAll ? "Hide details" : "View details"}</button>`;
    const jump = customerLedgerExpandAll
      ? `<button type="button" class="ledger-jump" title="Scroll down" onclick="window.scrollTo({top:document.documentElement.scrollHeight,behavior:'smooth'})">↓</button>`
      : "";
    return `<div class="detail-section"><h4>Activity</h4>${customerRealBar()}${expandBtn}${sections.length ? sections.join("") : emptyNote}</div>${jump}`;
  }

  function ledgerRowOpen(entryId) {
    if (customerLedgerExpandAll) return true;
    return customerLedgerOpenIds.has(String(entryId));
  }

  function repaintLedgers() {
    const wrap = document.getElementById("customer-ledger-wrap");
    if (wrap && detailId) wrap.innerHTML = renderCustomerStatement(detailId, { showExpand: false });
    const view = document.getElementById("view-party-ledger");
    const page = document.getElementById("party-ledger-body");
    if (page && view && !view.classList.contains("hidden") && partyLedgerCustomerId) {
      page.innerHTML = renderCustomerStatement(partyLedgerCustomerId);
    }
  }

  function setCustomerLedgerDetails(on) {
    customerLedgerExpandAll = !!on;
    if (!on) customerLedgerOpenIds = new Set();
    repaintLedgers();
    if (customerActionMeta && detailMode === "customer" && detailId) {
      renderCustomerActions(customerActionMeta.id, customerActionMeta.openingDue, customerActionMeta.openingAsOn);
    }
  }

  function toggleCustomerLedgerRow(entryId) {
    const key = String(entryId);
    if (customerLedgerExpandAll) {
      customerLedgerExpandAll = false;
      customerLedgerOpenIds = new Set(customerLedger.map(e => String(e.id)));
      customerLedgerOpenIds.delete(key);
    } else if (customerLedgerOpenIds.has(key)) {
      customerLedgerOpenIds.delete(key);
    } else {
      customerLedgerOpenIds.add(key);
    }
    repaintLedgers();
  }

  function foldParty(text) {
    return String(text || "").toLowerCase().replace(/mohammad|mohammed|mohd/g, "mohm");
  }

  async function ensurePartyLedgerParties() {
    if (partyLedgerParties) return partyLedgerParties;
    const parties = await api("/customers/entry-parties", {}, 0) || [];
    let agents = [];
    try { agents = await api("/commission-agents", {}, 0) || []; } catch (_) { agents = []; }
    partyLedgerParties = [
      ...agents.map(a => ({ id: a.id, kind: "agent", business_name: a.name, phone: a.phone || "", outstanding: a.outstanding, city_name: "" })),
      ...parties.map(c => ({ ...c, kind: "customer" })),
    ];
    return partyLedgerParties;
  }

  function filterPartyLedger(q) {
    const raw = String(q || "").trim().toLowerCase();
    if (!raw) return [];
    const needle = foldParty(raw);
    const tokens = needle.split(/\s+/).filter(Boolean);
    const digits = raw.replace(/\D/g, "");
    return (partyLedgerParties || []).filter(c => {
      const blob = foldParty(`${c.business_name || ""} ${c.person_name || ""} ${c.alias || ""} ${c.city_name || ""} ${c.marker_1 || ""} ${c.marker_2 || ""} ${c.party_number || ""}`);
      const phone = String(c.phone || "");
      const textHit = tokens.every(t => blob.includes(t));
      const phoneHit = digits.length >= 4 && phone.includes(digits);
      return textHit || phoneHit;
    }).sort((a, b) => (a.kind === "agent" ? 0 : 1) - (b.kind === "agent" ? 0 : 1)).slice(0, 12);
  }

  async function onPartyLedgerSearch(val) {
    const box = document.getElementById("party-ledger-matches");
    if (!box) return;
    try { await ensurePartyLedgerParties(); }
    catch (e) { box.innerHTML = `<p style="color:var(--danger);">${esc(e.message)}</p>`; return; }
    const rows = filterPartyLedger(val);
    box.innerHTML = rows.map(c =>
      `<button type="button" class="btn btn-secondary" style="display:block;width:100%;text-align:left;margin-top:6px;" onclick="App.pickPartyLedger(${c.id}, '${c.kind || "customer"}')">${c.kind === "agent" ? "Agent · " : ""}${esc(c.business_name || "")}${c.city_name ? " · " + esc(c.city_name) : ""}${c.party_number ? " · #" + c.party_number : ""}${c.outstanding != null && c.kind === "agent" ? " · due " + esc(c.outstanding) : ""}${c.marker_1 ? " · " + esc(c.marker_1) : ""}${c.marker_2 ? " · " + esc(c.marker_2) : ""}</button>`
    ).join("") || (String(val || "").trim() ? `<p style="color:var(--muted);margin:8px 0 0;">No match</p>` : "");
  }

  function agentSheetRows(data) {
    const rows = [["Date", "Type", "Party", "Bill", "Detail", "Amount", "Balance"]];
    for (const entry of data.ledger || []) {
      const kind = entry.entry_type === "payment" ? "Payment" : entry.entry_type === "bill" ? "Bill" : entry.entry_type === "opening_balance" ? "Opening" : (entry.entry_type || "");
      const detail = entry.entry_type === "payment"
        ? [entry.payment_mode, entry.description].filter(Boolean).join(" · ")
        : (entry.description || "");
      rows.push([entry.date || "", kind, entry.party_name || "", entry.bill_number || "", detail, entry.amount || "", entry.balance || ""]);
    }
    return rows;
  }

  function renderAgentLedger(data) {
    agentLedgerRows = agentSheetRows(data);
    const body = agentLedgerRows.slice(1).map(cols => `<tr>${cols.map(col => `<td>${esc(col)}</td>`).join("")}</tr>`).join("");
    const payments = (data.ledger || []).filter(row => row.entry_type === "payment").length;
    const bills = (data.ledger || []).filter(row => row.entry_type === "bill").length;
    return `<div class="detail-section">
      <h4>${esc(data.name || "Agent")} · due ${esc(data.outstanding || "0")}</h4>
      <p style="color:var(--muted);font-size:13px;margin:0 0 10px;">${bills} bills · ${payments} payments · ${(data.parties || []).length} parties. A payment is money already received. Print and Excel use this ledger.</p>
      ${body ? `<div class="card table-wrap"><table class="data"><thead><tr><th>Date</th><th>Type</th><th>Party</th><th>Bill</th><th>Detail</th><th>Amount</th><th>Balance</th></tr></thead><tbody>${body}</tbody></table></div>` : `<p style="color:var(--muted);">No entries yet.</p>`}
    </div>`;
  }

  async function pickPartyLedger(id, kind) {
    const wanted = kind || "customer";
    const c = (partyLedgerParties || []).find(x => Number(x.id) === Number(id) && (x.kind || "customer") === wanted)
      || (partyLedgerParties || []).find(x => Number(x.id) === Number(id));
    if ((c && c.kind) === "agent" || wanted === "agent") return pickAgentLedger(id, c);
    partyLedgerMode = "customer";
    agentLedgerRows = [];
    partyLedgerCustomerId = Number(id);
    includeAgentEntries = false;
    customerLedgerOpenIds = new Set();
    customerLedgerExpandAll = true;
    const picked = document.getElementById("party-ledger-picked");
    if (picked) picked.textContent = c ? `${c.business_name || ""}${c.city_name ? " · " + c.city_name : ""}${c.marker_1 ? " · " + c.marker_1 : ""}${c.marker_2 ? " · " + c.marker_2 : ""}` : "";
    const box = document.getElementById("party-ledger-matches");
    if (box) box.innerHTML = "";
    const input = document.getElementById("party-ledger-q");
    if (input) input.value = "";
    const tools = document.getElementById("party-ledger-tools");
    if (tools) tools.classList.remove("hidden");
    const page = document.getElementById("party-ledger-body");
    if (page) page.innerHTML = `<p style="color:var(--muted);">Loading ledger…</p>`;
    try {
      const ledgerRes = await api(`/customers/${id}/ledger`, {}, 0);
      customerLedger = ledgerRes.items || [];
      partyAgentName = ledgerRes.commission_agent_name || "";
      if (page) page.innerHTML = renderCustomerStatement(id);
    } catch (e) {
      if (page) page.innerHTML = `<p style="color:var(--danger);">${esc(e.message)}</p>`;
    }
  }

  async function pickAgentLedger(id, row) {
    partyLedgerMode = "agent";
    partyLedgerCustomerId = Number(id);
    includeAgentEntries = false;
    partyAgentName = "";
    customerLedger = [];
    const picked = document.getElementById("party-ledger-picked");
    if (picked) picked.textContent = row ? `Agent · ${row.business_name || ""}` : "Agent";
    const box = document.getElementById("party-ledger-matches");
    if (box) box.innerHTML = "";
    const input = document.getElementById("party-ledger-q");
    if (input) input.value = "";
    const tools = document.getElementById("party-ledger-tools");
    if (tools) tools.classList.remove("hidden");
    const page = document.getElementById("party-ledger-body");
    if (page) page.innerHTML = `<p style="color:var(--muted);">Loading ledger…</p>`;
    try {
      const data = await api(`/commission-agents/${id}`, {}, 0);
      if (picked) picked.textContent = `Agent · ${data.name || ""}`;
      if (page) page.innerHTML = renderAgentLedger(data);
    } catch (e) {
      if (page) page.innerHTML = `<p style="color:var(--danger);">${esc(e.message)}</p>`;
    }
  }

  function readAgentInclude() {
    const box = document.querySelector("[data-agent-include]");
    if (box) includeAgentEntries = !!box.checked;
  }

  function partyLedgerRows(day) {
    const lines = [];
    lines.push(["When", "Type", "Title", "Detail", "Product", "Qty", "Rate", "Amount"]);
    const wanted = String(day || "").slice(0, 10);
    const visible = customerLedger.filter(e => {
      if (wanted && String(e.occurred_at || e.value_date || "").slice(0, 10) !== wanted) return false;
      if (!includeAgentEntries && isAgentLedgerEntry(e)) return false;
      if (!customerRealOnly) return true;
      if (e.event_type === "order_cancelled") return false;
      if (e.event_type === "customer_bill" && String(e.title || "").toLowerCase().startsWith("cancelled")) return false;
      if (e.event_type === "ar_payment" && e.details?.reversed) return false;
      return true;
    });
      for (const e of visible) {
      const d = e.details || {};
      const kind = e.event_type === "order_placed" ? "Order" : e.event_type === "order_cancelled" ? "Cancelled order" : e.event_type === "customer_bill" ? "Bill" : e.event_type === "ar_payment" ? "Payment" : e.event_type === "customer_return" ? "Return" : e.event_type === "ar_opening" ? "Opening" : e.event_type;
      lines.push([fmtDate(e.occurred_at), kind, e.title || "", e.summary || "", "", "", "", ""]);
      if (customerLedgerExpandAll || ledgerRowOpen(e.id)) {
        for (const l of d.lines || []) {
          lines.push(["", "", "", "", l.our_product_id || "", l.quantity ?? "", l.unit_price ?? l.selling_price ?? "", l.billed_amount ?? ""]);
        }
      }
      if (e.event_type === "ar_payment") {
        lines.push(["", "", d.payment_ref || "", d.comment || "", "", "", "", d.amount || ""]);
      }
    }
    return lines;
  }

  function excelXml(text) {
    return String(text ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function exportPartyLedger() {
    if (!partyLedgerCustomerId) return toast("Select a party first", "error");
    readAgentInclude();
    const name = (document.getElementById("party-ledger-picked")?.textContent || "party-ledger").replace(/[^a-z0-9]+/gi, "-");
    const day = document.getElementById("party-ledger-day")?.value || "";
    const rows = partyLedgerMode === "agent" ? agentRowsForDay(day) : partyLedgerRows(day);
    Xlsx.download(`${name || "party-ledger"}.xlsx`, rows);
  }

  function agentRowsForDay(day) {
    const wanted = String(day || "").slice(0, 10);
    if (!wanted) return agentLedgerRows;
    const out = [agentLedgerRows[0] || ["Date", "Bill", "Party", "Item", "Qty", "Amount", "Balance"]];
    let keep = false;
    for (const row of agentLedgerRows.slice(1)) {
      if (row[0]) keep = String(row[0]).slice(0, 10) === wanted;
      if (keep) out.push(row);
    }
    return out;
  }

  function printPartyLedger() {
    if (!partyLedgerCustomerId) return toast("Select a party first", "error");
    readAgentInclude();
    const day = document.getElementById("party-ledger-day")?.value || "";
    const rows = partyLedgerMode === "agent" ? agentRowsForDay(day) : partyLedgerRows(day);
    const body = rows.map((cols, i) => `<tr>${cols.map(col => `<${i ? "td" : "th"}>${esc(col)}</${i ? "td" : "th"}>`).join("")}</tr>`).join("");
    const title = document.getElementById("party-ledger-picked")?.textContent || "Party ledger";
    const frame = document.createElement("iframe");
    frame.setAttribute("title", "Print");
    frame.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;border:0;z-index:2147483646;background:#fff;";
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    doc.open();
    doc.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{font-family:sans-serif;font-size:12px} table{border-collapse:collapse;width:100%} td,th{border:1px solid #ccc;padding:4px 6px;text-align:left}</style></head><body><h1>${esc(title)}</h1><table>${body}</table></body></html>`);
    doc.close();
    const cleanup = () => { try { frame.remove(); } catch (_) {} };
    const go = () => {
      try {
        frame.contentWindow.addEventListener("afterprint", () => setTimeout(cleanup, 300), { once: true });
        frame.contentWindow.focus();
        frame.contentWindow.print();
      } catch (_) { cleanup(); }
    };
    setTimeout(go, 200);
    setTimeout(cleanup, 120000);
  }

  function openSelling(customerId, bucket = "open") {
    const fromParty = partyLedgerCustomerId && !document.getElementById("view-party-ledger")?.classList.contains("hidden");
    if (fromParty) rememberLedgerReturn("party", customerId || partyLedgerCustomerId);
    closeDetail();
    showView("selling");
    CustomerOrders.setHubMode?.("past");
    const p = CustomerOrders.openDetail?.(customerId, bucket || "open");
    if (p && typeof p.then === "function") p.then(() => updateGlobalBack());
    else updateGlobalBack();
  }

  async function billCustomer(customerId) {
    const fromParty = partyLedgerCustomerId && !document.getElementById("view-party-ledger")?.classList.contains("hidden");
    if (fromParty) rememberLedgerReturn("party", customerId || partyLedgerCustomerId);
    closeDetail();
    showView("selling");
    await CustomerOrders.openDetail?.(customerId, "open");
    CustomerOrders.processOrder?.();
  }

  function collectCustomer(customerId) {
    if (!isAdmin() && !can("ar.write")) return toast("Not permitted", "error");
    closeDetail();
    showView("money");
    Finance.openCustomerAr?.(customerId, { settle: true });
  }

  function openCustomerMoney(customerId) {
    if (!isAdmin() && !can("ar.read")) return toast("Not permitted", "error");
    closeDetail();
    showView("money");
    Finance.openCustomerAr?.(customerId);
  }

  async function setCustomerOpeningBalance(id, currentAmt, currentAsOn) {
    const today = new Date().toISOString().slice(0, 10);
    openDetail("Opening", `
      <p style="color:var(--muted);font-size:13px;margin:0 0 16px;">Tally start they owed. Use 0 to clear. Not Due (Due = opening + bills − collected).</p>
      <label class="label">Opening (₹)</label>
      <input type="number" step="0.01" min="0" class="input" id="ob-amt" value="${esc(currentAmt || "0")}" style="margin-bottom:12px;" />
      <label class="label">As on date</label>
      <input type="date" class="input" id="ob-as-on" value="${esc(currentAsOn || today)}" />
    `, `
      <button class="btn btn-secondary" onclick="App.closeDetail();App.openCustomerDetail(${id},{tab:'activity'})">Cancel</button>
      <button class="btn btn-primary" style="flex:1;" onclick="App.saveCustomerOpeningBalance(${id})">Save</button>
    `, "sm");
  }

  async function saveCustomerOpeningBalance(id) {
    const amount = parseFloat(document.getElementById("ob-amt")?.value || "0");
    const asOn = (document.getElementById("ob-as-on")?.value || "").trim();
    if (!Number.isFinite(amount) || amount < 0) return toast("Enter a valid amount", "error");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOn)) return toast("Pick a valid date", "error");
    showLoading?.();
    try {
      await api(`/accounts-receivable/customer/${id}/opening-balance`, {
        method: "POST",
        body: JSON.stringify({ amount, as_on: asOn }),
      });
      invalidateCache("/customers");
      invalidateCache("/accounts-receivable");
      toast("Opening saved", "success");
      openCustomerDetail(id, { tab: "activity" });
    } catch (e) { toast(e.message, "error"); }
    finally { hideLoading?.(); }
  }

  function rememberLedgerReturn(kind, customerId) {
    window.__jcLedgerReturn = { kind, customerId: Number(customerId) || 0 };
  }

  function returnToLedger() {
    const back = window.__jcLedgerReturn;
    if (!back || !back.customerId) return false;
    window.__jcLedgerReturn = null;
    if (back.kind === "money") {
      if (currentViewName !== "money") showView("money");
      Finance.openCustomerAr?.(back.customerId);
      return true;
    }
    showView("party-ledger");
    pickPartyLedger(back.customerId);
    return true;
  }

  function openCustomerLedgerEntry(customerId) {
    closeDetail();
    showView("selling");
    if (customerId) CustomerOrders.openCustomer?.(customerId, "open");
  }

  var otCustomer = null;
  var otLines = [];
  var otParties = null;
  var otItems = null;
  var otMode = "book";
  var otStockTimer = null;

  function showOrderTakerDesk() {
    document.getElementById("people-hub")?.classList.add("hidden");
    document.getElementById("people-customers")?.classList.add("hidden");
    document.getElementById("people-vendors")?.classList.add("hidden");
    document.getElementById("order-taker-desk")?.classList.remove("hidden");
    setOrderTakerMode(otMode);
    if (!otParties || !otItems) {
      Promise.all([
        api("/customers/entry-parties", {}, 0),
        api("/stock/entry-items", {}, 0),
      ]).then(([parties, items]) => {
        otParties = parties || [];
        otItems = items || [];
      }).catch(e => toast(e.message, "error"));
    }
  }

  function filterOtParties(q) {
    const needle = String(q || "").trim().toLowerCase();
    if (!needle) return [];
    const digits = needle.replace(/\D/g, "");
    const phoneNeedle = digits.length >= 4 ? digits.slice(-10) : "";
    return (otParties || []).filter(c => {
      const name = String(c.business_name || "").toLowerCase();
      const city = String(c.city_name || "").toLowerCase();
      const alias = String(c.alias || "").toLowerCase();
      const num = String(c.party_number || "");
      const phone = String(c.phone || "").replace(/\D/g, "");
      return name.includes(needle) || city.includes(needle) || alias.includes(needle)
        || (num && needle.replace(/\D/g, "") && num.includes(needle.replace(/\D/g, "")))
        || (phoneNeedle && phone.includes(phoneNeedle));
    }).slice(0, 12);
  }

  function partyLabel(c) {
    return `${c.business_name || ""}${c.city_name ? " · " + c.city_name : ""}`;
  }

  function setOrderTakerMode(mode) {
    otMode = mode === "stock" ? "stock" : "book";
    document.getElementById("ot-mode-book")?.classList.toggle("on", otMode === "book");
    document.getElementById("ot-mode-stock")?.classList.toggle("on", otMode === "stock");
    document.getElementById("ot-stock")?.classList.toggle("hidden", otMode !== "stock");
    const booking = otMode === "book";
    document.getElementById("ot-pick")?.classList.toggle("hidden", !(booking && !otCustomer));
    document.getElementById("ot-book")?.classList.toggle("hidden", !(booking && otCustomer));
    if (otMode === "stock") document.getElementById("ot-stock-q")?.focus();
  }

  function onOrderTakerStock(val) {
    const box = document.getElementById("ot-stock-hits");
    if (!box) return;
    const q = String(val || "").trim();
    clearTimeout(otStockTimer);
    if (!q) { box.innerHTML = ""; return; }
    otStockTimer = setTimeout(async () => {
      try {
        const rows = await api(`/stock/entry-items?q=${encodeURIComponent(q)}`, {}, 0) || [];
        if ((document.getElementById("ot-stock-q")?.value || "").trim() !== q) return;
        box.innerHTML = rows.map(p => {
          const vendor = p.vendor_product_id ? ` · ${esc(p.vendor_product_id)}` : "";
          const onHand = Number(p.quantity_on_hand || 0);
          return `<div class="ot-hit"><strong>${esc(p.our_product_id)}</strong>${vendor}<br><span style="font-weight:500;color:var(--muted);">${onHand} in stock</span></div>`;
        }).join("") || `<p style="font-size:14px;color:var(--muted);margin:8px 0 0;">No match</p>`;
      } catch (e) {
        box.innerHTML = `<p style="font-size:14px;color:var(--danger);margin:8px 0 0;">${esc(e.message)}</p>`;
      }
    }, 200);
  }

  function onOrderTakerCustomer(val) {
    const box = document.getElementById("ot-customer-matches");
    if (!box) return;
    if (!otParties) {
      box.innerHTML = `<p style="font-size:14px;color:var(--muted);margin:8px 0 0;">Loading customers…</p>`;
      return;
    }
    const rows = filterOtParties(val);
    box.innerHTML = rows.map(c =>
      `<button type="button" class="btn btn-secondary ot-hit" onclick="App.pickOrderTakerCustomer(${c.id})">${esc(partyLabel(c))}${c.phone ? "<br><span style='font-weight:500;color:var(--muted);'>" + esc(c.phone) + "</span>" : ""}</button>`
    ).join("") || (String(val || "").trim() ? `<p style="font-size:14px;color:var(--muted);margin:8px 0 0;">No match</p>` : "");
  }

  function pickOrderTakerCustomer(id) {
    const c = (otParties || []).find(x => Number(x.id) === Number(id));
    if (!c) return;
    otCustomer = c;
    otLines = [];
    paintOrderTakerLines();
    const picked = document.getElementById("ot-customer-picked");
    if (picked) picked.textContent = partyLabel(c);
    const box = document.getElementById("ot-customer-matches");
    if (box) box.innerHTML = "";
    const input = document.getElementById("ot-customer");
    if (input) input.value = "";
    const item = document.getElementById("ot-item");
    if (item) item.value = "";
    const qty = document.getElementById("ot-qty");
    if (qty) qty.value = "";
    document.getElementById("ot-pick")?.classList.add("hidden");
    document.getElementById("ot-book")?.classList.remove("hidden");
    item?.focus();
  }

  function clearOrderTakerCustomer() {
    otCustomer = null;
    otLines = [];
    paintOrderTakerLines();
    const matches = document.getElementById("ot-item-matches");
    if (matches) matches.innerHTML = "";
    document.getElementById("ot-book")?.classList.add("hidden");
    document.getElementById("ot-pick")?.classList.remove("hidden");
    const input = document.getElementById("ot-customer");
    if (input) { input.value = ""; input.focus(); }
  }

  function onOrderTakerItem(val) {
    const box = document.getElementById("ot-item-matches");
    if (!box) return;
    const needle = String(val || "").trim().toLowerCase();
    if (!needle) { box.innerHTML = ""; return; }
    const rows = (otItems || []).filter(p => {
      const ours = String(p.our_product_id || "").toLowerCase();
      const vendor = String(p.vendor_product_id || "").toLowerCase();
      return ours.includes(needle) || vendor.includes(needle);
    }).slice(0, 12);
    box.innerHTML = rows.map(p => {
      const onHand = Number(p.quantity_on_hand || 0);
      const stockBit = onHand > 0 ? `${onHand} in stock` : "out of stock · order allowed";
      const vendor = p.vendor_product_id ? ` · ${esc(p.vendor_product_id)}` : "";
      return `<button type="button" class="btn btn-secondary ot-hit" onclick="App.addOrderTakerItem(${p.catalog_product_id})">${esc(p.our_product_id)}${vendor} · ${stockBit}</button>`;
    }).join("") || `<p style="font-size:14px;color:var(--muted);margin:8px 0 0;">No match</p>`;
  }

  function paintOrderTakerLines() {
    const box = document.getElementById("ot-lines");
    if (!box) return;
    if (!otLines.length) { box.innerHTML = ""; return; }
    box.innerHTML = `<table class="data"><thead><tr><th>Item</th><th>Qty</th><th></th></tr></thead><tbody>
      ${otLines.map(l => `<tr><td>${esc(l.our_product_id)}</td><td>${l.quantity}</td><td><button type="button" class="btn btn-ghost btn-sm" onclick="App.removeOrderTakerLine(${l.catalog_product_id})">Remove</button></td></tr>`).join("")}
    </tbody></table>`;
  }

  function addOrderTakerItem(id) {
    const p = (otItems || []).find(x => Number(x.catalog_product_id) === Number(id));
    if (!p) return;
    const qty = parseInt(String(document.getElementById("ot-qty")?.value || ""), 10);
    if (!qty || qty < 1) return toast("Type the quantity", "error");
    const existing = otLines.find(l => l.catalog_product_id === p.catalog_product_id);
    if (existing) existing.quantity = qty;
    else otLines.push({ catalog_product_id: p.catalog_product_id, our_product_id: p.our_product_id, quantity: qty });
    const box = document.getElementById("ot-item-matches");
    if (box) box.innerHTML = "";
    const input = document.getElementById("ot-item");
    if (input) input.value = "";
    const qtyBox = document.getElementById("ot-qty");
    if (qtyBox) qtyBox.value = "";
    paintOrderTakerLines();
    input?.focus();
  }

  function removeOrderTakerLine(id) {
    otLines = otLines.filter(l => l.catalog_product_id !== id);
    paintOrderTakerLines();
  }

  async function saveOrderTakerOrder() {
    if (!otCustomer) return toast("Search the customer first", "error");
    if (!otLines.length) return toast("Add at least one item", "error");
    const today = new Date();
    const placed = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    showLoading();
    try {
      await api(`/customer-orders/customer/${otCustomer.id}/offline`, {
        method: "POST",
        body: JSON.stringify({
          lines: otLines.map(l => ({ catalog_product_id: l.catalog_product_id, quantity: l.quantity })),
          narration: null,
          placed_on: placed,
        }),
      });
      toast("Order booked", "success");
      clearOrderTakerCustomer();
    } catch (e) { toast(e.message, "error"); }
    finally { hideLoading(); }
  }

  function createCustomerOrder(customerId) {
    closeDetail();
    showView("selling");
    CustomerOrders.openOfflineWizard(customerId);
  }

  function customerCityHint(cityId) {
    const city = cities.find(c => c.id == cityId);
    if (!city) return `<p class="people-field-hint">City sets delivery route. Required for route collection.</p>`;
    return `<p class="people-field-hint">Route: <strong>${esc(city.route_name || "Unassigned")}</strong> · from city <strong>${esc(city.name)}</strong></p>`;
  }

  function normalizePhoneDigits(raw) {
    return String(raw || "").replace(/\D/g, "");
  }

  function normalizeGstin(raw) {
    return String(raw || "").replace(/\s+/g, "").toUpperCase();
  }

  function validateGstin(raw) {
    const gst = normalizeGstin(raw);
    if (!gst) return { ok: true, value: null };
    const re = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
    if (!re.test(gst)) return { ok: false, value: gst };
    return { ok: true, value: gst };
  }

  function validateOptionalPhone(raw) {
    const p = normalizePhoneDigits(raw);
    if (!p) return { ok: true, value: null };
    if (p.length !== 10) return { ok: false, value: p };
    return { ok: true, value: p };
  }

  async function openCustomerEdit(id) {
    const c = await api(`/customers/${id}`);
    editingCustomerId = id;
    document.getElementById("edit-body").innerHTML = `
      <div style="display:grid;gap:16px;">
        <div><label class="label">Business Name *</label><input id="ed-business_name" class="input" value="${esc(c.business_name)}" /></div>
        <div><label class="label">Person Name</label><input id="ed-person_name" class="input" value="${esc(c.person_name || "")}" /></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
          <div><label class="label">Primary Phone *</label><input id="ed-phone" class="input" type="tel" maxlength="10" value="${esc(c.phone)}" /></div>
          <div><label class="label">Secondary Phone</label><input id="ed-secondary_phone" class="input" type="tel" maxlength="10" value="${esc(c.secondary_phone || "")}" placeholder="10 digits or blank" /></div>
        </div>
        <div><label class="label">Alias</label><input id="ed-alias" class="input" value="${esc(c.alias || "")}" /></div>
        <div><label class="label">City *</label>
          <select id="ed-city_id" class="input" onchange="App.onCustomerEditCityChange(this.value)">
            <option value="">— Select city —</option>
            ${cities.map(ct => `<option value="${ct.id}" ${c.city_id == ct.id ? "selected" : ""}>${esc(ct.name)} (${esc(ct.route_name || "No route")})</option>`).join("")}
          </select>
          <div id="ed-city-hint">${customerCityHint(c.city_id)}</div>
        </div>
        <div><label class="label">GST Number</label><input id="ed-gst_number" class="input" value="${esc(c.gst_number || "")}" placeholder="22AAAAA0000A1Z5" maxlength="15" style="text-transform:uppercase;" /></div>
        <div><label class="label">Address</label><textarea id="ed-address" class="input" rows="2">${esc(c.address || "")}</textarea></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:12px;border:1px dashed var(--border);border-radius:10px;background:#f8fafc;">
          <div><label class="label">Marking 1</label><input id="ed-marker_1" class="input" maxlength="100" placeholder="e.g. Genuine party" value="${esc(c.marker_1 || "")}" /></div>
          <div><label class="label">Marking 2</label><input id="ed-marker_2" class="input" maxlength="100" placeholder="e.g. Only cash" value="${esc(c.marker_2 || "")}" /></div>
          <p style="grid-column:1/-1;margin:0;font-size:12px;color:var(--muted);">Internal only — shown on orders/bill screens for staff, never on the customer's bill PDF.</p>
        </div>
        <div><label class="label">Additional details</label><textarea id="ed-additional_details" class="input" rows="2">${esc(c.additional_details || "")}</textarea></div>
        <div>
          <label class="label">Payment type *</label>
          <div style="display:flex;gap:8px;margin-top:4px;">
            <label id="ed-label-cash" style="display:flex;align-items:center;gap:6px;font-size:14px;cursor:pointer;padding:8px 14px;border:1px solid var(--border);border-radius:8px;flex:1;justify-content:center;${(c.payment_type||'CREDIT')==='CASH'?'background:#fef3c7;border-color:#f59e0b;font-weight:600;':''}">
              <input type="radio" name="ed-payment_type" value="CASH" ${(c.payment_type||'CREDIT')==='CASH'?'checked':''} onchange="App.onEditPaymentTypeChange('CASH')" /> CASH
            </label>
            <label id="ed-label-credit" style="display:flex;align-items:center;gap:6px;font-size:14px;cursor:pointer;padding:8px 14px;border:1px solid var(--border);border-radius:8px;flex:1;justify-content:center;${(c.payment_type||'CREDIT')==='CREDIT'?'background:#eff6ff;border-color:#3b82f6;font-weight:600;':''}">
              <input type="radio" name="ed-payment_type" value="CREDIT" ${(c.payment_type||'CREDIT')==='CREDIT'?'checked':''} onchange="App.onEditPaymentTypeChange('CREDIT')" /> CREDIT
            </label>
          </div>
        </div>
        <div id="ed-credit-limit-wrap" style="grid-template-columns:1fr 1fr;gap:12px;display:${(c.payment_type||'CREDIT')==='CASH'?'none':'grid'};">
          <div><label class="label">Credit Limit (₹)</label><input id="ed-credit_limit" class="input" type="number" value="${esc(c.credit_limit || "")}" /></div>
          <div style="display:flex;align-items:end;"><label style="display:flex;align-items:center;gap:8px;font-size:14px;">
            <input type="checkbox" id="ed-credit_override" ${c.credit_override ? "checked" : ""} /> Allow credit override
          </label></div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:12px;border:1px dashed var(--border);border-radius:10px;background:#fffbeb;">
          <div><label class="label">Opening (₹)</label><input id="ed-opening_due" class="input" type="number" min="0" step="0.01" value="${esc(c.opening_balance_due || "0")}" /></div>
          <div><label class="label">As on</label><input id="ed-opening_as_on" class="input" type="date" value="${esc(c.opening_balance_as_on || new Date().toISOString().slice(0, 10))}" /></div>
          <p style="grid-column:1/-1;margin:0;font-size:12px;color:var(--muted);">Tally start they owed. Not Due (Due = opening + bills − collected).</p>
        </div>
      </div>`;
    document.getElementById("edit-footer").innerHTML = `
      <button class="btn btn-secondary" onclick="App.closeEditModal()">Cancel</button>
      <button class="btn btn-primary" style="flex:1;" onclick="App.saveCustomer()">Save Changes</button>`;
    document.getElementById("edit-modal").classList.remove("hidden");
  }

  function onCustomerEditCityChange(val) {
    const hint = document.getElementById("ed-city-hint");
    if (hint) hint.innerHTML = customerCityHint(val ? parseInt(val, 10) : null);
  }

  function onEditPaymentTypeChange(val) {
    const wrap = document.getElementById("ed-credit-limit-wrap");
    if (wrap) wrap.style.display = val === "CASH" ? "none" : "grid";
    if (val === "CASH") {
      const el = document.getElementById("ed-credit_limit");
      if (el) el.value = "";
    }
    const cashLabel = document.getElementById("ed-label-cash");
    const creditLabel = document.getElementById("ed-label-credit");
    if (cashLabel) {
      cashLabel.style.background = val === "CASH" ? "#fef3c7" : "";
      cashLabel.style.borderColor = val === "CASH" ? "#f59e0b" : "";
      cashLabel.style.fontWeight = val === "CASH" ? "600" : "";
    }
    if (creditLabel) {
      creditLabel.style.background = val === "CREDIT" ? "#eff6ff" : "";
      creditLabel.style.borderColor = val === "CREDIT" ? "#3b82f6" : "";
      creditLabel.style.fontWeight = val === "CREDIT" ? "600" : "";
    }
  }

  function closeEditModal() {
    document.getElementById("edit-modal").classList.add("hidden");
    editingCustomerId = null;
  }

  async function saveCustomer() {
    if (!editingCustomerId) return;
    const business = document.getElementById("ed-business_name").value.trim();
    const phone = normalizePhoneDigits(document.getElementById("ed-phone").value);
    const cityVal = document.getElementById("ed-city_id").value;
    const cityId = cityVal ? parseInt(cityVal, 10) : null;
    if (!business) return toast("Business name required", "error");
    if (phone.length !== 10) return toast("Phone must be 10 digits", "error");
    if (!cityId) return toast("Please select a city", "error");
    const sec = validateOptionalPhone(document.getElementById("ed-secondary_phone").value);
    if (!sec.ok) return toast("Secondary phone must be 10 digits or blank", "error");
    const gst = validateGstin(document.getElementById("ed-gst_number").value);
    if (!gst.ok) return toast("GST looks invalid — use 15-char GSTIN or leave blank", "error");
    try {
      await api(`/customers/${editingCustomerId}`, { method: "PATCH", body: JSON.stringify({
        business_name: business,
        person_name: document.getElementById("ed-person_name").value.trim() || null,
        phone,
        secondary_phone: sec.value,
        alias: document.getElementById("ed-alias").value.trim() || null,
        city_id: cityId,
        gst_number: gst.value,
        address: document.getElementById("ed-address").value.trim() || null,
        marker_1: document.getElementById("ed-marker_1")?.value.trim() || null,
        marker_2: document.getElementById("ed-marker_2")?.value.trim() || null,
        additional_details: document.getElementById("ed-additional_details")?.value.trim() || null,
        payment_type: (document.querySelector('input[name="ed-payment_type"]:checked')?.value) || "CREDIT",
        credit_limit: (() => {
          const pt = document.querySelector('input[name="ed-payment_type"]:checked')?.value;
          if (pt === "CASH") return 0;
          const v = document.getElementById("ed-credit_limit")?.value;
          return v ? parseFloat(v) : null;
        })(),
        credit_override: document.getElementById("ed-credit_override")?.checked || false,
        opening_balance_due: parseFloat(document.getElementById("ed-opening_due")?.value || "0") || 0,
        opening_balance_as_on: document.getElementById("ed-opening_as_on")?.value || null,
      })});
      const id = editingCustomerId;
      closeEditModal();
      invalidateCache("/customers");
      invalidateCache("/accounts-receivable");
      invalidateCache("/stats");
      invalidateCache("/customer-orders");
      invalidateCache("/stock");
      invalidateCache("/catalog");
      invalidateCache("/vendor-orders");
      await loadCustomers();
      toast("Customer updated", "success");
      openCustomerDetail(id);
    } catch (e) { toast(e.message, "error"); }
  }

  let deskCustomer = null;
  let deskProduct = null;
  let deskLines = [];
  let deskParties = null;
  let deskMode = "home";
  let deskParcels = [];
  let deskNote = "";
  let deskItemHits = [];
  let deskStockTimer = null;
  let deskAsAnshul = false;
  let deskMarking = "";
  let deskPartyData = null;

  function deskMarks(c) {
    return [c?.marker_1, c?.marker_2].filter(Boolean).join(" · ");
  }

  function deskPartyLine(c) {
    const marks = deskMarks(c);
    return `${c.business_name || ""}${c.city_name ? " · " + c.city_name : ""}${c.party_number ? " #" + c.party_number : ""}${marks ? " · " + marks : ""}`;
  }

  function openOrderDesk() {
    deskAsAnshul = false;
    deskMode = "home";
    deskCustomer = null;
    deskProduct = null;
    deskLines = [];
    renderOrderDesk();
    if (deskParties) return;
    api("/customers/entry-parties", {}, 0).then(parties => {
      deskParties = parties || [];
    }).catch(e => toast(e.message, "error"));
  }

  function openFromMore(mode) {
    deskAsAnshul = true;
    deskCustomer = null;
    deskProduct = null;
    deskLines = [];
    deskNote = "";
    deskMode = mode === "stock" ? "stock" : "create";
    showView("desk");
    renderOrderDesk();
    if (deskParties) return;
    api("/customers/entry-parties", {}, 0).then(parties => {
      deskParties = parties || [];
    }).catch(e => toast(e.message, "error"));
  }

  function deskBack() {
    deskCustomer = null;
    deskProduct = null;
    deskLines = [];
    if (deskAsAnshul) {
      deskAsAnshul = false;
      deskMode = "home";
      showView("more");
      return;
    }
    deskShow("home");
  }

  function deskParcelCard(p, open) {
    const lines = (p.lines || []).map(l => `${esc(l.our_product_id)} × ${l.quantity}`).join(" · ");
    const modeLbl = p.transport_mode === "bus" ? "Bus / freight" : p.transport_mode === "transport" ? "Transport" : "Self-pickup";
    return `<button type="button" class="btn btn-secondary" style="display:block;width:100%;text-align:left;margin:0 0 12px;padding:16px;min-height:72px;white-space:normal;" onclick="App.openDeskParcel(${p.bill_id})">
      <div style="font-size:20px;font-weight:800;">${esc(p.customer_label || "Customer")}</div>
      <div style="font-size:16px;margin-top:4px;">${esc(p.bill_number || "")}${p.customer_city ? " · " + esc(p.customer_city) : ""}</div>
      ${p.created_by ? `<div style="margin-top:6px;font-weight:800;color:#166534;">Created by ${esc(p.created_by)}</div>` : ""}
      ${p.marking ? `<div style="margin-top:6px;color:#b91c1c;font-weight:800;">Marking: ${esc(p.marking)}</div>` : ""}
      ${p.dispatch_narration ? `<div style="margin-top:6px;color:#0c4a6e;font-weight:700;">Dispatch: ${esc(p.dispatch_narration)}</div>` : ""}
      <div style="margin-top:6px;font-size:16px;">${esc(modeLbl)}${lines ? " · " + lines : ""}</div>
      ${open ? "" : ""}
    </button>`;
  }

  async function loadDeskDispatch() {
    const box = document.getElementById("desk-dispatch-list");
    if (!box) return;
    try {
      deskParcels = await api("/freight-agents/parcels?status=pending&day=all", {}, 0) || [];
      box.innerHTML = deskParcels.length
        ? deskParcels.map(p => deskParcelCard(p)).join("")
        : `<p style="font-size:18px;color:var(--muted);">Nothing waiting to be picked.</p>`;
    } catch (e) {
      box.innerHTML = `<p style="color:var(--danger);font-size:18px;">${esc(e.message)}</p>`;
    }
  }

  function openDeskParcel(billId) {
    const p = deskParcels.find(row => Number(row.bill_id) === Number(billId));
    const el = document.getElementById("desk-body");
    if (!p || !el) return;
    const lines = (p.lines || []).map(l => `<div style="font-size:18px;padding:6px 0;border-bottom:1px solid #e2e8f0;">${esc(l.our_product_id)} × ${l.quantity}</div>`).join("");
    const modeLbl = p.transport_mode === "bus" ? "Bus / freight" : p.transport_mode === "transport" ? "Transport" : "Self-pickup";
    el.innerHTML = `<button type="button" class="btn btn-secondary desk-big" style="margin-bottom:18px;" onclick="App.deskShow('dispatch')">← Back</button>
      <div style="font-size:24px;font-weight:800;">${esc(p.customer_label || "Customer")}</div>
      <div style="font-size:18px;margin:6px 0;">${esc(p.bill_number || "")}${p.customer_city ? " · " + esc(p.customer_city) : ""}</div>
      ${p.created_by ? `<div style="margin-top:8px;font-weight:800;color:#166534;font-size:18px;">Created by ${esc(p.created_by)}</div>` : ""}
      ${p.marking ? `<div style="margin-top:8px;color:#b91c1c;font-weight:800;font-size:18px;">Marking: ${esc(p.marking)}</div>` : ""}
      ${p.dispatch_narration ? `<div style="margin-top:8px;padding:10px;border-radius:8px;background:#e0f2fe;color:#0c4a6e;font-weight:700;font-size:18px;">Dispatch: ${esc(p.dispatch_narration)}</div>` : ""}
      <div style="margin-top:8px;font-size:18px;">${esc(modeLbl)}${Number(p.freight_charges) > 0 ? " · " + esc(p.freight_charges) : ""}${Number(p.packaging_charges) > 0 ? " · packing " + esc(p.packaging_charges) : ""}</div>
      <div style="margin:12px 0;">${lines || "—"}</div>
      <label class="label" style="font-size:20px;">Narration</label>
      <textarea id="desk-pick-say" class="input desk-field" rows="3" placeholder="Comment for picked"></textarea>
      <button type="button" class="btn btn-primary desk-big" style="margin-top:16px;" onclick="App.saveDeskPick(${p.bill_id})">Mark as picked</button>`;
  }

  async function saveDeskPick(billId) {
    const p = deskParcels.find(row => Number(row.bill_id) === Number(billId));
    const text = (document.getElementById("desk-pick-say")?.value || "").trim();
    if (!p) return;
    if (!text) return toast("Enter a narration", "error");
    showLoading?.();
    try {
      await api(`/freight-agents/parcels/${billId}/mark-picked`, {
        method: "POST",
        body: JSON.stringify({
          transport_mode: p.transport_mode || "self_pickup",
          freight_agent_id: p.freight_agent_id || null,
          freight_charges: p.freight_charges || "",
          transport_receipt_number: p.transport_receipt_number || "",
          packaging_charges: p.packaging_charges || "",
          additional_charges: p.additional_charges || [],
          narration: p.marking || "",
          pick_narration: text,
        }),
      });
      toast("Marked as picked", "success");
      deskShow("dispatch");
    } catch (e) { toast(e.message, "error"); }
    finally { hideLoading?.(); }
  }

  function deskShow(mode) {
    deskMode = mode;
    if (mode === "home" || mode === "party") {
      deskCustomer = null;
      deskProduct = null;
      deskLines = [];
      deskPartyData = null;
    }
    renderOrderDesk();
  }

  function deskFilterParties(q) {
    const needle = String(q || "").trim().toLowerCase();
    if (!needle) return [];
    return (deskParties || []).filter(c => {
      const blob = `${c.business_name || ""} ${c.city_name || ""} ${c.party_number || ""} ${c.marker_1 || ""} ${c.marker_2 || ""}`.toLowerCase();
      return blob.includes(needle);
    }).slice(0, 8);
  }

  function deskPickCustomer(id) {
    deskCustomer = (deskParties || []).find(c => Number(c.id) === Number(id)) || null;
    deskProduct = null;
    deskLines = [];
    renderOrderDesk();
  }

  function onDeskCustomer(val) {
    const box = document.getElementById("desk-customer-hits");
    if (!box) return;
    box.innerHTML = deskFilterParties(val).map(c =>
      `<button type="button" class="btn btn-secondary desk-hit" onclick="App.deskPickCustomer(${c.id})">${esc(deskPartyLine(c))}</button>`
    ).join("") || (String(val || "").trim() ? `<p style="font-size:18px;color:var(--muted);">No party</p>` : "");
  }

  function onDeskItem(val) {
    const box = document.getElementById("desk-item-hits");
    if (!box) return;
    const q = String(val || "").trim();
    clearTimeout(deskStockTimer);
    if (!q) { box.innerHTML = ""; return; }
    deskStockTimer = setTimeout(async () => {
      try {
        const rows = await api(`/stock/entry-items?q=${encodeURIComponent(q)}`, {}, 0) || [];
        if ((document.getElementById("desk-item")?.value || "").trim() !== q) return;
        deskItemHits = rows.slice(0, 8);
        box.innerHTML = deskItemHits.map(p =>
          `<button type="button" class="btn btn-secondary desk-hit" onclick="App.deskPickProduct(${p.catalog_product_id})">${esc(p.our_product_id || "")}</button>`
        ).join("") || `<p style="font-size:18px;color:var(--muted);">No item</p>`;
      } catch (e) { box.innerHTML = `<p style="color:var(--danger);">${esc(e.message)}</p>`; }
    }, 250);
  }

  function deskPickProduct(id) {
    const hit = deskItemHits.find(p => Number(p.catalog_product_id) === Number(id));
    deskProduct = hit || { catalog_product_id: id, our_product_id: "" };
    renderOrderDesk();
  }

  function deskStockPhoto(url, size) {
    if (!url) {
      return `<div style="width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;background:#f8fafc;border-radius:8px;color:#64748b;font-size:14px;">No photo</div>`;
    }
    return `<img src="${esc(url)}" alt="" style="width:${size}px;height:${size}px;object-fit:contain;background:#f8fafc;border-radius:8px;" />`;
  }

  function deskStockCard(p) {
    const onHand = Number(p.quantity_on_hand || 0);
    const free = onHand - Number(p.reserved_qty || 0);
    const mark = p.product_marking || p.marking || "";
    const rates = p.show_rates
      ? `<div style="margin-top:8px;font-size:18px;">Purchase ${esc(p.purchase_rate != null ? p.purchase_rate : "—")} · Sale ${esc(p.sale_rate != null ? p.sale_rate : "—")}</div>`
      : "";
    const alts = free > 0 ? "" : (p.alternatives || []).map(a => {
      const altMark = a.product_marking || a.marking || "";
      return `<div style="display:flex;gap:10px;align-items:center;margin-top:8px;">
        ${deskStockPhoto(a.image_url, 72)}
        <div>
          <strong>${esc(a.our_product_id || "")}</strong>
          <div>${Number(a.quantity_on_hand || 0)} in stock</div>
          ${altMark ? `<div style="color:#b91c1c;font-weight:800;">${esc(altMark)}</div>` : ""}
        </div>
      </div>`;
    }).join("");
    return `<div style="display:flex;gap:16px;padding:16px 4px;border-bottom:1px solid #e2e8f0;">
      ${deskStockPhoto(p.image_url, 140)}
      <div>
        <div style="font-size:22px;font-weight:800;">${esc(p.our_product_id || "")}</div>
        ${mark ? `<div style="margin-top:6px;color:#b91c1c;font-weight:800;">${esc(mark)}</div>` : ""}
        <div style="font-size:18px;color:#64748b;margin-top:6px;">Stock</div>
        <div style="font-size:48px;font-weight:800;line-height:1.1;">${onHand}</div>
        ${rates}
        ${alts ? `<div style="margin-top:10px;font-size:16px;font-weight:700;">Alternatives</div>${alts}` : ""}
      </div>
    </div>`;
  }

  function onDeskStock(val) {
    const box = document.getElementById("desk-stock-hits");
    if (!box) return;
    const q = String(val || "").trim();
    clearTimeout(deskStockTimer);
    if (!q) { box.innerHTML = ""; return; }
    deskStockTimer = setTimeout(async () => {
      try {
        const rows = await api(`/stock/entry-items?q=${encodeURIComponent(q)}`, {}, 0) || [];
        if ((document.getElementById("desk-stock")?.value || "").trim() !== q) return;
        box.innerHTML = rows.slice(0, 8).map(p => deskStockCard(p)).join("") || `<p style="font-size:20px;color:var(--muted);">No item</p>`;
      } catch (e) { box.innerHTML = `<p style="color:var(--danger);font-size:18px;">${esc(e.message)}</p>`; }
    }, 250);
  }

  function deskReadQty() {
    return Math.floor(Number(document.getElementById("desk-qty")?.value || "0"));
  }

  function deskTakeCurrentLine() {
    if (!deskProduct) return null;
    const qty = deskReadQty();
    if (!qty || qty < 1) return null;
    return {
      catalog_product_id: deskProduct.catalog_product_id,
      our_product_id: deskProduct.our_product_id || "",
      quantity: qty,
    };
  }

  function deskPushLine(line) {
    const hit = deskLines.find(ln => Number(ln.catalog_product_id) === Number(line.catalog_product_id));
    if (hit) hit.quantity += line.quantity;
    else deskLines.push(line);
  }

  function deskAddMore() {
    const line = deskTakeCurrentLine();
    if (!line) return toast("Enter quantity", "error");
    deskPushLine(line);
    deskProduct = null;
    renderOrderDesk();
  }

  function deskRemoveLine(index) {
    deskLines.splice(index, 1);
    renderOrderDesk();
  }

  function deskLinesHtml() {
    if (!deskLines.length) return "";
    return `<div style="margin:8px 0 16px;">${deskLines.map((ln, i) =>
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 0;border-bottom:1px solid #e2e8f0;">
        <div>
          <div style="font-size:24px;font-weight:800;">${esc(ln.our_product_id || "")}</div>
          <div style="font-size:20px;">Qty ${ln.quantity}</div>
        </div>
        <button type="button" class="btn btn-secondary" style="min-height:52px;font-size:18px;" onclick="App.deskRemoveLine(${i})">Remove</button>
      </div>`
    ).join("")}</div>`;
  }

  async function deskPlace() {
    if (!deskCustomer) return toast("Pick a party", "error");
    const lines = deskLines.map(ln => ({ catalog_product_id: ln.catalog_product_id, quantity: ln.quantity }));
    const current = deskTakeCurrentLine();
    if (deskProduct && !current) return toast("Enter quantity", "error");
    if (current) {
      const hit = lines.find(ln => Number(ln.catalog_product_id) === Number(current.catalog_product_id));
      if (hit) hit.quantity += current.quantity;
      else lines.push({ catalog_product_id: current.catalog_product_id, quantity: current.quantity });
    }
    if (!lines.length) return toast("Pick an item", "error");
    showLoading?.();
    try {
    deskMarking = document.getElementById("desk-mark")?.value ?? deskMarking;
    const payload = { lines };
    if (deskAsAnshul) payload.placed_by_name = "Anshul";
    if ((deskMarking || "").trim()) payload.narration = deskMarking.trim();
      await api(`/customer-orders/customer/${deskCustomer.id}/new`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      deskNote = "Order placed";
      deskCustomer = null;
      deskProduct = null;
      deskLines = [];
      deskMarking = "";
      if (deskAsAnshul) {
        deskAsAnshul = false;
        deskMode = "home";
        showView("more");
        toast("Order placed", "success");
        return;
      }
      deskMode = "home";
      renderOrderDesk();
    } catch (e) { toast(e.message, "error"); }
    finally { hideLoading?.(); }
  }

  function deskSeesParty() {
    const name = String(staffUser?.name || "").trim().toLowerCase();
    return name === "jeevan" || name === "sudhir";
  }

  function deskRupee(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return "";
    const body = Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (n < 0 ? "−" : "") + "₹" + body;
  }

  function deskPartyRows(data) {
    const rows = data.entries || [];
    if (!rows.length) return `<p style="font-size:18px;color:var(--muted);">Nothing on this party's book.</p>`;
    const head = `<div style="display:grid;grid-template-columns:7.2em 1fr 5.5em 5.5em 6.2em;gap:8px;font-size:14px;font-weight:800;color:#64748b;padding:8px 0;border-bottom:2px solid #e2e8f0;"><span>Date</span><span>Particulars</span><span>Sales</span><span>Receipt</span><span>Balance</span></div>`;
    const body = rows.map(row => `<div style="display:grid;grid-template-columns:7.2em 1fr 5.5em 5.5em 6.2em;gap:8px;font-size:16px;padding:10px 0;border-bottom:1px solid #e2e8f0;"><span>${esc(row.date || "")}</span><span>${esc(row.particulars || "")}</span><span>${row.sales ? deskRupee(row.sales) : ""}</span><span>${row.receipt ? deskRupee(row.receipt) : ""}</span><span>${deskRupee(row.balance)}</span></div>`).join("");
    return head + body;
  }

  async function loadDeskParty(id) {
    const box = document.getElementById("desk-party-body");
    if (!box) return;
    try {
      const data = await api(`/customer-orders/desk-party/${id}`, {}, 0);
      if (deskMode !== "party" || Number(deskCustomer?.id) !== Number(id)) return;
      deskPartyData = data;
      box.innerHTML = deskPartyRows(data);
      const due = document.getElementById("desk-party-due");
      if (due) due.textContent = deskRupee(data.outstanding);
    } catch (e) {
      box.innerHTML = `<p style="color:var(--danger);font-size:18px;">${esc(e.message)}</p>`;
    }
  }

  function renderOrderDesk() {
    const el = document.getElementById("desk-body");
    if (!el) return;
    const back = `<button type="button" class="btn btn-secondary desk-big" style="margin-bottom:18px;" onclick="App.deskBack()">← Back</button>`;
    if (deskMode === "home") {
      el.innerHTML = `${deskNote ? `<p class="ord-created-by" style="font-size:22px;">${esc(deskNote)}</p>` : ""}
        <div class="desk-home">
          <button type="button" class="btn btn-primary desk-big" onclick="App.deskShow('create')">Create order</button>
          <button type="button" class="btn btn-secondary desk-big" onclick="App.deskShow('stock')">View stock</button>
          ${deskSeesParty() ? `<button type="button" class="btn btn-secondary desk-big" onclick="App.deskShow('party')">Party</button>` : ""}
          ${String(staffUser?.name || "").trim().toLowerCase() === "nc" ? `<button type="button" class="btn btn-primary desk-big" onclick="App.deskShow('dispatch')">Dispatch</button>` : ""}
        </div>`;
      return;
    }
    if (deskMode === "dispatch") {
      el.innerHTML = `${back}<p style="font-size:22px;font-weight:800;margin:0 0 12px;">Ready to pick</p><div id="desk-dispatch-list"><p style="color:var(--muted);">Loading…</p></div>`;
      loadDeskDispatch();
      return;
    }
    if (deskMode === "stock") {
      el.innerHTML = `${back}
        <label class="label" style="font-size:20px;">Item number</label>
        <input id="desk-stock" class="input desk-field" placeholder="Type item number" oninput="App.onDeskStock(this.value)" />
        <div id="desk-stock-hits"></div>`;
      setTimeout(() => document.getElementById("desk-stock")?.focus(), 50);
      return;
    }
    if (deskMode === "party") {
      if (!deskCustomer) {
        el.innerHTML = `${back}
          <label class="label" style="font-size:20px;">Party</label>
          <input id="desk-party" class="input desk-field" placeholder="Name or number" oninput="App.onDeskCustomer(this.value)" />
          <div id="desk-customer-hits"></div>`;
        setTimeout(() => document.getElementById("desk-party")?.focus(), 50);
        return;
      }
      const ready = deskPartyData && Number(deskPartyData.customer_id) === Number(deskCustomer.id);
      const due = ready ? deskRupee(deskPartyData.outstanding) : "…";
      const rows = ready ? deskPartyRows(deskPartyData) : `<p style="font-size:18px;color:var(--muted);">Loading…</p>`;
      el.innerHTML = `${back}
        <p style="font-size:22px;font-weight:800;margin:0 0 8px;">${esc(deskPartyLine(deskCustomer))}</p>
        <button type="button" class="btn btn-secondary" style="min-height:52px;font-size:18px;margin-bottom:12px;" onclick="App.deskClearCustomer()">Change party</button>
        <p style="font-size:28px;font-weight:800;margin:0 0 16px;color:#b91c1c;">Balance <span id="desk-party-due">${due}</span></p>
        <div id="desk-party-body">${rows}</div>`;
      if (!ready) loadDeskParty(deskCustomer.id);
      return;
    }
    if (!deskCustomer) {
      el.innerHTML = `${back}
        <label class="label" style="font-size:20px;">Party</label>
        <input id="desk-party" class="input desk-field" placeholder="Name or number" oninput="App.onDeskCustomer(this.value)" />
        <div id="desk-customer-hits"></div>`;
      setTimeout(() => document.getElementById("desk-party")?.focus(), 50);
      return;
    }
    const who = esc(deskPartyLine(deskCustomer));
    el.innerHTML = `${back}
      <p style="font-size:22px;font-weight:800;margin:0 0 12px;">${who}</p>
      <button type="button" class="btn btn-secondary" style="min-height:52px;font-size:18px;margin-bottom:16px;" onclick="App.deskClearCustomer()">Change party</button>
      ${deskLinesHtml()}
      ${deskProduct ? `<p style="font-size:26px;font-weight:800;margin:0 0 8px;">${esc(deskProduct.our_product_id || "")}</p>
        <button type="button" class="btn btn-secondary" style="min-height:52px;font-size:18px;" onclick="App.deskClearProduct()">Change item</button>
        <label class="label" style="font-size:20px;margin-top:16px;">Quantity</label>
        <input id="desk-qty" class="input desk-field" type="number" min="1" inputmode="numeric" placeholder="How many" />
        <label class="label" style="font-size:20px;margin-top:16px;">Marking</label>
        <input id="desk-mark" class="input desk-field" placeholder="Optional" value="${esc(deskMarking)}" oninput="App.deskSetMark(this.value)" />
        <button type="button" class="btn btn-secondary desk-big" style="margin-top:16px;" onclick="App.deskAddMore()">Add more</button>
        <button type="button" class="btn btn-primary desk-big" style="margin-top:12px;" onclick="App.deskPlace()">Place order</button>`
      : `<label class="label" style="font-size:20px;">Item number</label>
        <input id="desk-item" class="input desk-field" placeholder="Type item number" oninput="App.onDeskItem(this.value)" />
        <div id="desk-item-hits"></div>
        ${deskLines.length ? `<label class="label" style="font-size:20px;margin-top:16px;">Marking</label>
        <input id="desk-mark" class="input desk-field" placeholder="Optional" value="${esc(deskMarking)}" oninput="App.deskSetMark(this.value)" />
        <button type="button" class="btn btn-primary desk-big" style="margin-top:16px;" onclick="App.deskPlace()">Place order</button>` : ""}`}`;
    setTimeout(() => {
      document.getElementById("desk-qty")?.focus();
      document.getElementById("desk-item")?.focus();
      document.getElementById("desk-stock")?.focus();
    }, 50);
  }

  function deskSetMark(value) {
    deskMarking = value || "";
  }

  function deskClearCustomer() {
    deskCustomer = null;
    deskProduct = null;
    deskLines = [];
    deskMarking = "";
    deskPartyData = null;
    renderOrderDesk();
  }

  function deskClearProduct() {
    deskProduct = null;
    renderOrderDesk();
  }
