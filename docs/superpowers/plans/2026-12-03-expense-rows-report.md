# Expense rows on one date, and the expense report

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One date on Multiple expenses, amount and note on one row, categories created from that form, and Reports → Ledger → Expenses as one row per expense with Confirmed-order date controls.

**Architecture:** The batch API already stores one date per set. The form sends the same page date on every set and the subcategory name as the description. A new query function returns one expense per row, oldest first, and both the JSON route and the PDF route call it. The ledger Expenses screen and the Expense by category tile render that same list. Global Back, while a report is open, steps inside Reports instead of opening Money.

**Tech Stack:** FastAPI, SQLAlchemy, vanilla JS admin (`JC/web/admin/js/finance.js`, `JC/web/admin/js/reports.js`, `JC/web/admin/app.js`).

## Global Constraints

- Work in a checkout of `origin/main` that contains `multiExpLineHtml` in `JC/web/admin/js/finance.js`. Do not implement this on a tree whose finance.js only has `quickAddExpense`.
- Add expense, the one-expense box, stays as it is. Vendor payments, account balances, the analytics reports, and the customer passbook stay as they are.
- Do not change `require_admin` in `app/deps.py`. Do not change who may create a head. Creating a category calls the existing `POST /expenses/heads` and `POST /expenses/heads/{id}/subheads`.
- Money stays on the signed ledger. Do not re-sum raw ledger rows. Expense has no `deleted_at`.
- Dates for this report are India calendar days. Filter the stored `expense_date` column. Do not filter `created_at`. Do not change `monthStart()` or `shiftDate()`, because other reports use them.
- An amount larger than the account balance still saves.
- A note longer than 255 characters is refused. If one row is rejected, nothing is written.
- Do not commit `.env`, keys, or `.superpowers/`. Do not change `app/db/session.py`.
- Cache-bust only the script files this change edits.

---

### Task 1: One row per expense from the database

**Files:**
- Create: `JC/backend/app/services/reports/expense_lines.py`
- Modify: the existing `GET /reports/expense-lines` handler (search `expense-lines` under `JC/backend`)
- Modify: the existing PDF handler `GET /share/expense-lines/pdf` so it calls the same function
- Test: `JC/backend/tests/test_expense_lines.py`

**Interfaces:**
- Consumes: `Expense`, `ExpenseHead`, `ExpenseSubhead`, `PaymentMode`, `ExpenseSource`, `match_account` from `app.services.account_balance`
- Produces: `expense_line_report(db, *, date_from=None, date_to=None, head_id=None, subhead_id=None, payment_mode_id=None) -> dict` with `items` and `total`

- [ ] **Step 1: Write the failing test**

```python
"""One expense is one report row. Filters hide the other row."""
from datetime import date
from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db.session import Base
from app.models.expense import Expense, ExpenseHead, ExpenseSubhead
from app.models.payment_mode import PaymentMode
from app.services.reports.expense_lines import expense_line_report


def _db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine)()


def _seed(db):
    cash = PaymentMode(name="Cash")
    bank = PaymentMode(name="ICICI")
    fuel = ExpenseHead(name="Fuel")
    kitchen = ExpenseHead(name="Kitchen")
    db.add_all([cash, bank, fuel, kitchen])
    db.flush()
    activa = ExpenseSubhead(head_id=fuel.id, name="Activa refill")
    tea = ExpenseSubhead(head_id=kitchen.id, name="Tea")
    db.add_all([activa, tea])
    db.flush()
    db.add_all([
        Expense(
            expense_date=date(2026, 12, 1),
            category="fuel / activa refill",
            description="Activa refill",
            amount=Decimal("100"),
            reference="morning",
            payment_mode_id=cash.id,
            created_by_name="staff",
        ),
        Expense(
            expense_date=date(2026, 12, 3),
            category="kitchen / tea",
            description="Tea",
            amount=Decimal("40"),
            reference=None,
            payment_mode_id=bank.id,
            created_by_name="staff",
        ),
    ])
    db.flush()
    return cash, bank, fuel, kitchen, activa, tea


def test_rows_are_oldest_first_with_the_total():
    db = _db()
    _seed(db)
    report = expense_line_report(db)
    assert [row["date"] for row in report["items"]] == ["2026-12-01", "2026-12-03"]
    assert report["items"][0]["main_category"] == "Fuel"
    assert report["items"][0]["subcategory"] == "Activa refill"
    assert report["items"][0]["paid_from"] == "Cash"
    assert report["items"][0]["note"] == "morning"
    assert report["items"][0]["amount"] == "100.00"
    assert "description" not in report["items"][0]
    assert report["items"][1]["note"] == ""
    assert report["total"] == "140.00"


def test_filters_hide_the_other_row():
    db = _db()
    cash, bank, fuel, kitchen, activa, tea = _seed(db)
    assert len(expense_line_report(db, subhead_id=tea.id)["items"]) == 1
    assert expense_line_report(db, subhead_id=tea.id)["items"][0]["subcategory"] == "Tea"
    assert len(expense_line_report(db, head_id=fuel.id)["items"]) == 1
    assert expense_line_report(db, head_id=fuel.id)["items"][0]["main_category"] == "Fuel"
    assert len(expense_line_report(db, payment_mode_id=bank.id)["items"]) == 1
    assert expense_line_report(db, payment_mode_id=bank.id)["items"][0]["paid_from"] == "ICICI"
    day = expense_line_report(db, date_from=date(2026, 12, 3), date_to=date(2026, 12, 3))
    assert [row["date"] for row in day["items"]] == ["2026-12-03"]
    assert day["total"] == "40.00"
    mismatch = expense_line_report(db, head_id=fuel.id, subhead_id=tea.id)
    assert mismatch["items"] == []
    assert mismatch["total"] == "0.00"
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `cd JC/backend && python3 -m pytest tests/test_expense_lines.py -q`

Expected: FAIL because `expense_line_report` does not exist. If collection fails on `DATABASE_URL` pool kwargs, the test file imports only `Base` and the models the way `tests/test_expense_batch.py` does. Do not edit `app/db/session.py`.

- [ ] **Step 3: Write the query**

```python
"""One saved expense is one report row."""
from datetime import date
from decimal import Decimal

from sqlalchemy.orm import Session

from app.models.expense import Expense, ExpenseHead, ExpenseSubhead, ExpenseSource
from app.models.payment_mode import PaymentMode
from app.services.account_balance import match_account


def _money(value: Decimal) -> str:
    return format(value.quantize(Decimal("0.01")), "f")


def expense_line_report(
    db: Session,
    *,
    date_from: date | None = None,
    date_to: date | None = None,
    head_id: int | None = None,
    subhead_id: int | None = None,
    payment_mode_id: int | None = None,
) -> dict:
    heads = db.query(ExpenseHead).all()
    subs = db.query(ExpenseSubhead).all()
    modes = db.query(PaymentMode).all()
    sources = {row.id: row for row in db.query(ExpenseSource).all()}
    head_by_id = {row.id: row for row in heads}
    sub_by_id = {row.id: row for row in subs}
    chosen_head = head_by_id.get(head_id) if head_id else None
    chosen_sub = sub_by_id.get(subhead_id) if subhead_id else None
    if subhead_id and chosen_sub is None:
        return {"items": [], "total": "0.00"}
    if head_id and chosen_head is None:
        return {"items": [], "total": "0.00"}
    if chosen_head and chosen_sub and chosen_sub.head_id != chosen_head.id:
        return {"items": [], "total": "0.00"}

    allowed_categories = None
    if chosen_sub:
        allowed_categories = {f"{head_by_id[chosen_sub.head_id].name} / {chosen_sub.name}".lower()}
    elif chosen_head:
        allowed_categories = {chosen_head.name.lower()}
        allowed_categories.update(
            f"{chosen_head.name} / {sub.name}".lower()
            for sub in subs
            if sub.head_id == chosen_head.id
        )

    label_by_category = {}
    for sub in subs:
        head = head_by_id.get(sub.head_id)
        if not head:
            continue
        label_by_category[f"{head.name} / {sub.name}".lower()] = (head.name, sub.name)
    for head in heads:
        label_by_category.setdefault(head.name.lower(), (head.name, ""))

    query = db.query(Expense).order_by(Expense.expense_date.asc(), Expense.id.asc())
    if date_from is not None:
        query = query.filter(Expense.expense_date >= date_from)
    if date_to is not None:
        query = query.filter(Expense.expense_date <= date_to)
    items = []
    total = Decimal("0")
    for row in query.all():
        category = (row.category or "").strip().lower()
        if allowed_categories is not None and category not in allowed_categories:
            continue
        mode = None
        if row.payment_mode_id:
            mode = next((m for m in modes if m.id == row.payment_mode_id), None)
        elif row.source_id and sources.get(row.source_id):
            mode = match_account(sources[row.source_id].name, modes)
        if payment_mode_id and (mode is None or mode.id != payment_mode_id):
            continue
        main_name, sub_name = label_by_category.get(category, ("", ""))
        if not main_name and " / " in category:
            main_name, sub_name = category.split(" / ", 1)
            main_name = main_name.strip()
            sub_name = sub_name.strip()
        amount = Decimal(row.amount or 0)
        total += amount
        items.append({
            "date": row.expense_date.isoformat(),
            "main_category": main_name,
            "subcategory": sub_name,
            "paid_from": mode.name if mode else "",
            "note": (row.reference or "").strip(),
            "amount": _money(amount),
        })
    return {"items": items, "total": _money(total)}
```

If `Expense` has no `source_id`, drop that branch and match `payment_mode_id` only. Keep the function signature.

- [ ] **Step 4: Point the JSON route and the PDF route at it**

Find the handler the admin already calls (`/reports/expense-lines` and `/share/expense-lines/pdf`). Replace that handler's row building with `expense_line_report`. Accept `from_date`, `to_date`, `head_id`, `subhead_id`, and `payment_mode_id` as optional query params. Pass a missing param as `None`. The PDF table columns are Date, Main category, Subcategory, Paid from, Note, Amount, then one total row. An empty note prints as a dash. The PDF uses the same filters and the same total as the JSON.

Do not add a second list endpoint.

- [ ] **Step 5: Run the test**

Run: `cd JC/backend && python3 -m pytest tests/test_expense_lines.py tests/test_expense_batch.py -q`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add JC/backend/app/services/reports/expense_lines.py JC/backend/tests/test_expense_lines.py JC/backend/app/routers/reports.py
```

Also add the PDF file if it is not `reports.py`. Then:

```bash
git commit -m "$(cat <<'EOF'
List each expense as its own report row.

Filters for the India day, the main category, the subcategory, and the paid-from account all read the same rows the PDF prints.
EOF
)"
```

---

### Task 2: One date, amount and note on one row

**Files:**
- Modify: `JC/web/admin/js/finance.js` (the `multiExp*` functions only)
- Modify: `JC/web/admin/index.html` cache query on `js/finance.js`

**Interfaces:**
- Consumes: existing `accountBalanceText`, `subBalanceText`, `paintBookBalance`, `BALANCE_RED`, `fmtPrice`, `fmtDocDate`, `ctx.api`, `ctx.toast`, `ctx.esc`
- Produces: `multiExp.date` as the only date; each set is `{id, sourceId, subId, lines}`; each line is `{id, amount, note}`

- [ ] **Step 1: Replace the set model**

Replace `multiExpNewLine`, `multiExpNewSet`, `multiExpIsKept`, `multiExpSetUntouched`, and `multiExpSyncForm` with:

```javascript
  function multiExpNewLine() {
    return { id: ++multiExpSeq, amount: "", note: "" };
  }

  function multiExpNewSet() {
    return { id: ++multiExpSeq, sourceId: "", subId: "", lines: [] };
  }

  function multiExpIsKept(l) {
    return String(l.amount || "").trim() !== "";
  }

  function multiExpSetUntouched(s) {
    if (s.sourceId) return false;
    if (s.subId) return false;
    return s.lines.every(l => !String(l.amount || "").trim());
  }

  function multiExpSyncForm() {
    if (!multiExp || multiExp.stage !== "form") return;
    const date = document.getElementById("es-date");
    if (date) multiExp.date = date.value || "";
    multiExp.sets.forEach(s => {
      const src = document.getElementById(`es-src-${s.id}`);
      const sub = document.getElementById(`es-sub-${s.id}`);
      if (src) s.sourceId = src.value;
      if (sub) s.subId = sub.value;
      s.lines.forEach(l => {
        const amt = document.getElementById(`el-amt-${l.id}`);
        const note = document.getElementById(`el-note-${l.id}`);
        if (amt) l.amount = amt.value;
        if (note) l.note = note.value;
      });
    });
  }
```

When `quickMultipleExpenses` builds the first state, set `date: multiExpToday()` on `multiExp`, not on each set. Sets start as `[multiExpNewSet()]`.

Store each subcategory as `{id, name, headId, headName}` in `multiExp.subs`. The dropdown label stays `${name} — ${headName}`.

- [ ] **Step 2: Draw one date and two columns**

`multiExpLineHtml` is one row. No name input. No "Add line" button. Columns are Amount and Note. Note `maxlength` is 255. Enter in either input calls `Finance.enterExpenseLine(setId, lineId)`. Remove line stays on the row.

`multiExpSetHtml` has no date input. Paid from, then its red balance. Subcategory, then its red balance, then a line `#es-head-${setId}` that shows `headName` when a subcategory is selected and is empty otherwise. Rows render only when `s.subId` is set. Under the rows, `#es-total-${setId}`. Remove expense only when there is more than one set.

`renderMultiExpForm` draws the date once, above the sets:

```javascript
<label class="label">Date</label>
<input type="date" class="input" id="es-date" value="${ctx.esc(multiExp.date || "")}" />
```

Under the last set, "Add another expense" is the only control between the sets and the grand total. The grand total element is `#es-grand`. Then "Save and proceed".

Focus `el-amt-${focusLineId}`, not `el-name-`.

`onExpenseSubChange(setId)` syncs the form, and if that set now has a subcategory and no lines, pushes `multiExpNewLine()` and re-renders focused on that amount. If the subcategory was cleared, keep the lines but do not show them until a subcategory is chosen again.

`paintExpenseSetTotal` sums the amount inputs of that set and writes `Total ₹…` on `#es-total-${setId}`. It also writes the grand total of every set on `#es-grand`. A blank amount counts as zero in the on-screen total. It is not saved.

`enterExpenseLine` focuses the next row's amount when there is one. On the last row it appends a line and focuses that amount. Do not require a name.

`addExpenseSet` appends `multiExpNewSet()` and does not change `multiExp.date`.

- [ ] **Step 3: Check, then save**

`reviewMultipleExpenses` syncs, then drops untouched sets and, inside the rest, drops lines with no amount.

If no set remains, call `ctx.toast("Add at least one expense", "error")` and do not open the check. Write nothing.

If a remaining set has an amount and no subcategory, open the check anyway. Set `multiExp.error` to `Expense N: choose a subcategory`, where N is that set's position among the remaining sets, starting at 1. Do not put that set in the savable list.

If a remaining set has an amount and a subcategory but no paid-from, open the check and set `multiExp.error` to `Expense N: choose paid from`.

Otherwise `multiExp.error` is `""` and `multiExp.checked` is the remaining sets with only the kept lines.

The check shows the page date once. For each remaining set it shows the paid-from name, the red account balance, the subcategory name, the main category, the red subcategory total, each amount, each note (a blank note is a dash), and that set's total. Then the grand total. Back calls `renderMultiExpForm` and keeps the same date, sets, and lines. Confirm does nothing while `multiExp.error` is set.

Confirm posts one batch:

```javascript
{
  sets: checked.map(s => ({
    expense_date: multiExp.date,
    payment_mode_id: Number(s.sourceId),
    subhead_id: Number(s.subId),
    lines: s.lines.map(l => {
      const sub = multiExp.subs.find(x => String(x.id) === String(s.subId));
      const line = { description: sub ? sub.name : "", amount: Number(String(l.amount).trim()) };
      const ref = String(l.note || "").trim();
      if (ref) line.reference = ref;
      return line;
    }),
  })),
}
```

If the request fails, `posting` becomes false, the check stays, and `multiExp.error` is the server message. Nothing is written when the server rejects a row. Do not compare the amount with the account balance.

- [ ] **Step 4: Bump the finance.js cache query in `JC/web/admin/index.html` from `ui141` to `ui142`.**

- [ ] **Step 5: Commit**

```bash
git add JC/web/admin/js/finance.js JC/web/admin/index.html
git commit -m "$(cat <<'EOF'
Record a day's expenses on one date, with amount and note on the same row.

Save and proceed only checks. Confirm writes every kept row on that date, and a missing subcategory saves nothing.
EOF
)"
```

---

### Task 3: Add a subcategory from the open form

**Files:**
- Modify: `JC/web/admin/js/finance.js`

**Interfaces:**
- Consumes: `POST /expenses/heads` body `{name}`, `POST /expenses/heads/{id}/subheads` body `{name}`, `GET /expenses/heads`
- Produces: `Finance.openAddSubcategory(setId)`, `Finance.openCreateHead()`, `Finance.saveNewHead()`, `Finance.saveNewSubcategory()`, `Finance.pickHeadName(id)`, `Finance.pickSubName(id)`

- [ ] **Step 1: Add the button**

Next to the subcategory `<select>` in `multiExpSetHtml`, add:

```html
<button type="button" class="btn btn-secondary btn-sm" onclick="Finance.openAddSubcategory(SET_ID)">Add subcategory</button>
```

Use the set id. Do not use `prompt`. Do not change `addExpenseSubhead` or the single-expense form.

- [ ] **Step 2: Two windows**

`openAddSubcategory(setId)` calls `multiExpSyncForm()` first so typed amounts stay in memory. It does not clear the form. It opens a layer above the form. The layer asks for a main category with a `<select>` of `multiExp.heads` (`{id, name}`), and a button "Create main category".

`openCreateHead()` opens a second layer above the first. An input `#exp-new-head` runs `oninput="Finance.paintHeadMatches()"`. `paintHeadMatches` lists heads whose names contain the typed letters, ignoring capitals. Clicking a match calls `pickHeadName(id)`: select that head in the subcategory window, close only the top window, and do not POST.

`saveNewHead` trims the input. If it is empty, the top window stays and its error text is `Enter a name`. If a head name equals the typed name, ignoring capitals, call `pickHeadName` for that head and do not POST. Otherwise POST `/expenses/heads`. On success, reload heads into `multiExp.heads` and `multiExp.subs`, select the new head, and close only the top window. On failure, the top window stays and shows the server message.

`saveNewSubcategory` uses the selected head. The subcategory input matches the same way against that head's sub-heads only. An empty name stays on the window with `Enter a name`. An exact match, ignoring capitals, selects that subcategory on the expense set and closes the subcategory window without POST. A new name POSTs `/expenses/heads/{headId}/subheads`. On success, reload heads, set that set's `subId` to the new id, ensure it has one amount line if it has none, close the window, and re-render the form. The main category line under the subcategory shows the head name. Amounts that were typed are still in the inputs.

Both windows have a Cancel that closes only that window.

- [ ] **Step 3: Commit**

```bash
git add JC/web/admin/js/finance.js
git commit -m "$(cat <<'EOF'
Add a subcategory from the expense form without leaving the typed rows.

A main category or subcategory whose name already matches, ignoring capitals, is selected instead of created again.
EOF
)"
```

---

### Task 4: The expense report

**Files:**
- Modify: `JC/web/admin/js/reports.js`
- Modify: `JC/web/admin/index.html` cache query on `js/reports.js`

**Interfaces:**
- Consumes: `GET /reports/expense-lines?from_date&to_date&head_id&subhead_id&payment_mode_id` returning `{items: [{date, main_category, subcategory, paid_from, note, amount}], total}`
- Consumes: `GET /expenses/heads`, `GET /payment-modes?active_only=true`
- Produces: one renderer used by ledger kind `expenses` and chip `expense-cat`

- [ ] **Step 1: Open on All, with the date chips**

In `renderDateBar`, the `noDates` list includes `expenses`. Remove `expenses` from that list so the Today / 7 days / This month / All / Custom chips and From / To render for this ledger. Leave every other kind in that list.

In `openReport`, when `chipId === "expense-cat"` or `kind === "expenses"`, call `applyDatePreset("all", false)` and do not then replace it with month.

In `applyDatePreset`, when the open report is the expense list (`chip === "expense-cat"` or `(chip === "ledgers" && ledgerKind === "expenses")`):

- `today`: `fromDate` and `toDate` are `today()` (already Asia/Kolkata).
- `week`: `toDate` is `today()`. `fromDate` is six calendar days earlier. Compute that from the `YYYY-MM-DD` string with UTC date parts, not `shiftDate` and not `monthStart`.
- `month`: `fromDate` is `today().slice(0, 7) + "-01"`. `toDate` is `today()`.
- `all`: both dates are `""`.
- `custom`: leave the dates the user typed.

For every other report, keep the existing `shiftDate` and `monthStart` branches.

- [ ] **Step 2: Replace the head table**

Delete the ledger `expenses` branch that renders Head, Sub-head, Count, Total, New head, Sub-head, and Edit. That branch should call the same renderer as `renderExpenseCat`.

`renderExpenseCat` loads `/reports/expense-lines` with `expenseLinesQs()`. On failure, the body says the report could not be loaded and there is no ₹0 total.

Filters under the date chips, each starting as All:

- Main category → `expenseHead` (`head_id`)
- Subcategory → `expenseCat` (`subhead_id`)
- Paid from → `expenseSource` (`payment_mode_id`)

A subcategory option is that sub-head's id and its name. Changing a filter reloads the list. The three filters are sent together.

Columns: Date, Main category, Subcategory, Paid from, Note, Amount. No description column. An empty note is a dash. Rows stay in the API order. The footer total is `data.total` for the rows on screen. If `items` is empty, say there are no expenses. Do not show a ₹0 total in that empty state.

`expenseLinesQs` sends `from_date`, `to_date`, `head_id`, `subhead_id`, and `payment_mode_id` only when set.

`downloadExpensePdf` calls `DocShare.openPdf` on `/share/expense-lines/pdf` plus `expenseLinesQs()`. Show that PDF button for both `expense-cat` and ledger `expenses`. Print and Excel already read the on-screen table, so they follow the same rows, filters, and total.

Point the Expense by category tile at this renderer. Its title can stay. It must not call `/reports/expense-by-category`.

- [ ] **Step 3: Bump `js/reports.js` in `index.html` from `ui133` to `ui134`.**

- [ ] **Step 4: Commit**

```bash
git add JC/web/admin/js/reports.js JC/web/admin/index.html
git commit -m "$(cat <<'EOF'
Show each expense on the ledger report, with the same date controls as confirmed orders.

The expense-by-category tile opens that list, and the head table is no longer this screen.
EOF
)"
```

---

### Task 5: Back stays in Reports

**Files:**
- Modify: `JC/web/admin/app.js` function `goBack`
- Modify: `JC/web/admin/js/reports.js`
- Modify: `JC/web/admin/index.html` cache query on `app.js`

The page loads `app.js`, not the slices under `js/app/`. Change `app.js`. If a slice is the source that a build copies into `app.js`, change that slice and regenerate `app.js` in the same commit. The loaded file must contain the new branch.

- [ ] **Step 1: Add `Reports.stepBack`**

```javascript
  function stepBack() {
    const detail = document.getElementById("reports-ledger-detail");
    if (detail && !detail.classList.contains("hidden")) {
      backFromLedger();
      return true;
    }
    if (reportScreen !== "home") {
      reportsBack();
      return true;
    }
    return false;
  }
```

Export `stepBack` on the Reports object next to `reportsBack`.

`backFromLedger` already returns to the report that opened the detail. `reportsBack` already returns from a report to the group list, then from the group to the reports home. Do not call `App.showView("money")` from either function.

- [ ] **Step 2: Global Back uses it**

In `goBack`, before the view stack is popped, add:

```javascript
    if (currentViewName === "reports" && Reports.stepBack?.()) {
      updateGlobalBack();
      return;
    }
```

Do not change the Money shortcut, party open, or any `showView("money")` that is not this Back path.

- [ ] **Step 3: Bump `app.js` in `index.html` from `ui145` to `ui146`.**

- [ ] **Step 4: Commit**

```bash
git add JC/web/admin/app.js JC/web/admin/js/reports.js JC/web/admin/index.html
git commit -m "$(cat <<'EOF'
Step Back through the open reports group instead of leaving for Money.

A customer report and the expense report return to the reports list that opened them.
EOF
)"
```

---

## How we know it worked

Two blocks on one date, from two accounts and two subcategories, save as two rows on that date. The report shows both, with the grand total. Filtering by one subcategory, one main category, one account, and one day each hides the other row. A main category name that already exists is not created twice. A subcategory name that already exists under that main category is not created twice. Back from the expense report and from a customer report returns to Reports.

Click this on the local admin before any deploy. After deploy, repeat the same path on the live admin without confirming a real expense.
