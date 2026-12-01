# Expenses, reports, and passbook implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff record expense sets and a dated vendor payment against one shared account balance, admin exports four Analytics reports, and a customer sees a passbook.

**Architecture:** Extend the existing expense batch, account-balance service, analytics router, finance.js, analytics.js, and the customer shop home. No new account list. Dates are India calendar days. Money amounts are the payment or expense amount, not a raw signed sum.

**Tech Stack:** FastAPI, SQLAlchemy, pytest on sqlite via the create_engine shim, vanilla JS admin, Next.js customer app.

## Global Constraints

- Work only in `JC/backend`, `JC/web/admin`, and `customer-app`. Root `backend/` is a different app.
- Spec: `docs/superpowers/specs/2026-12-01-expenses-reports-passbook-design.md`. Follow it verbatim.
- Do not touch commission ledger row 206.
- Account balance adds customer payments and agent receipts received into that account, and subtracts vendor payments and cash expenses paid from it. A sample (`is_cash` false) does not change it. Reversed and deleted customer payments are left out. Freight is left out. No Tally opening figure.
- A failed balance load says the balance could not be loaded and does not show ₹0.
- An amount larger than the balance still saves.
- Analytics routes stay `require_admin`. Staff receive 403.
- Date filters use India calendar days (`app/services/biz_date.py`).
- Pytest from `JC/backend` must use this shim because sqlite rejects pool kwargs. Do not commit a `session.py` change.

```bash
cd JC/backend && DATABASE_URL='sqlite:///:memory:' python3 - << 'PY'
import sqlalchemy
orig = sqlalchemy.create_engine
def wrapped(url, *a, **kw):
    if str(url).startswith("sqlite"):
        for k in ("pool_size","max_overflow","pool_timeout","pool_recycle"):
            kw.pop(k, None)
    return orig(url, *a, **kw)
sqlalchemy.create_engine = wrapped
import pytest, sys
sys.exit(pytest.main(["-q", "THE_TEST_FILE"]))
PY
```

- Admin cache bumps only for files you change: `finance.js?v=ui140` to `ui141`, `analytics.js?v=ui1` to `ui2`.
- Do not commit `.env`. Do not `git add -A`.

---

### Task 1: Agent receipts in the account balance

**Files:**
- Modify: `JC/backend/app/services/account_balance.py`
- Test: `JC/backend/tests/test_account_balances.py`

**Interfaces:**
- Consumes: `CommissionLedgerEntry` (`entry_type == "payment"`, `amount` negative, `payment_mode` name).
- Produces: `account_balances(db)["accounts"]` includes those receipts. Unmatched agent account names go in `unmatched`.

- [ ] **Step 1: Add a failing test**

In `tests/test_account_balances.py`, add a test that creates PaymentMode Cash and NC, an ArLedgerEntry payment of -100 into Cash, a CommissionLedgerEntry payment of -40 into NC, and an Expense of 15 cash from Cash. Assert Cash balance is `85.00` and NC balance is `40.00`. A second commission payment of -40 into NC makes NC `80.00`.

- [ ] **Step 2: Run the test and confirm it fails**

- [ ] **Step 3: Count commission payments**

In `account_balances`, after the AR received totals, add commission rows with `entry_type == "payment"` using `abs(amount)`, matched by `norm_name(payment_mode)` the same way `_payment_amounts` matches. There is no `deleted_at` on this table. Do not count other entry types.

- [ ] **Step 4: Run the account balance tests. Expected: pass.**

- [ ] **Step 5: Commit** `Count agent receipts in the payment account balance.`

### Task 2: Expense sets with their own dates

**Files:**
- Modify: `JC/backend/app/routers/expenses.py` (`ExpenseBatchIn`, `create_expenses_batch`)
- Modify: `JC/backend/tests/test_expense_batch.py`

**Interfaces:**
- Produces: `POST /api/v1/expenses/batch` body

```json
{"sets":[{"expense_date":"2026-01-15","payment_mode_id":1,"subhead_id":2,"lines":[{"description":"Milk","amount":"40","reference":"morning"}]}]}
```

Keep accepting the old body `{expense_date, lines:[{payment_mode_id, subhead_id, description, amount, reference?}]}` by treating it as one set. One invalid line raises before any row is flushed. Each saved row uses that set's `expense_date` and `payment_mode_id`.

- [ ] **Step 1: Add a failing test** with two sets on two dates. Assert both dates and both payment accounts are stored, and a zero amount in the second set leaves `Expense` count at 0.
- [ ] **Step 2: Run it and confirm failure.**
- [ ] **Step 3: Implement `ExpenseBatchSet` and normalize the old body into one set inside `create_expenses_batch`.** Existing single-date tests must still pass.
- [ ] **Step 4: Run `tests/test_expense_batch.py` and `tests/test_account_balances.py`. Expected: pass.**
- [ ] **Step 5: Commit** `Save each expense set on its own date.`

### Task 3: Four admin analytics reports

**Files:**
- Create: `JC/backend/app/services/analytics/range_reports.py`
- Modify: `JC/backend/app/routers/analytics.py`
- Modify: `JC/backend/app/services/analytics/pdf.py` only if a small PDF helper belongs there; otherwise render PDFs in `range_reports.py` using the same reportlab pattern as `app/services/analytics/pdf.py`.
- Test: `JC/backend/tests/test_analytics_range_reports.py`

**Interfaces:**
- Produces these admin routes. Each accepts `from_date` and `to_date`. PDF is `GET /analytics/<name>/pdf` with the same query. Excel is `GET /analytics/<name>/xlsx`.
  - `/analytics/receipts`
  - `/analytics/bills`
  - `/analytics/party` query `q` plus dates
  - `/analytics/purchases`

Receipts rows: `customer_name`, `city`, `date`, `amount`. `total` is the sum. Skip `deleted_at` and payments whose id is reversed. Do not include commission-agent receipts.

Bills rows: `customer_name`, `city`, `bill_number`, `items` (list of product name or id and quantity), `amount`, `date`. Skip cancelled and deleted bills.

Party: if `q` matches none, `{"matches":[]}`. If several, `{"matches":[{"id","name","city"}]}` and no figures. If one, or `customer_id` is passed, return `bills`, `receipts`, `opening`, `closing_without_opening`, `closing_with_opening`, `last_payment_date`, `ratio`. Opening is outstanding before the start date. Closing without opening is bills minus credit notes minus receipts inside the range. Closing with opening is opening plus that figure. Ratio is sales divided by closing with opening, or null when that closing is zero.

Purchases: non-deleted stock receipts whose received instant falls on an India day in the range. Group by vendor. Line quantity is `quantity_received`. Line amount is `billed_amount` when it is not zero, otherwise `quantity_received * buying_price`. Include `vendor_total` and `grand_total`.

- [ ] **Step 1: Write failing tests for one receipt, one excluded reversed receipt, one bill, a party with opening 100 and a 50 bill and a 20 receipt, and one received line.**
- [ ] **Step 2: Run and confirm failure.**
- [ ] **Step 3: Implement the service and routes. Staff dependency is `require_admin`.**
- [ ] **Step 4: Tests pass, including a PDF that contains the customer name.**
- [ ] **Step 5: Commit** `Add the four admin date-range reports.`

### Task 4: Admin screens

**Files:**
- Modify: `JC/web/admin/js/finance.js`
- Modify: `JC/web/admin/js/analytics.js`
- Modify: `JC/web/admin/index.html` cache query only

**Interfaces:**
- Consumes Task 2 body `sets` and Task 3 routes.
- `record-payment` for a vendor already accepts `value_date`. Send it from `submitVendorPay`.

Replace the multiple-expense form. State is `sets: [{id, date, sourceId, subId, lines:[{id, name, amount, note}]}]`. The first set starts with today's India date and one empty line. Paid-from options are `GET /payment-modes?active_only=true`. Subcategory options stay `name — head` from `/expenses/heads`. Red balances use the existing `accountBalanceText` and `subBalanceText`. Enter in the amount or note of the last line of a set adds a line. Add another expense appends a set. Each set shows `Total` under its lines. Save and proceed shows the check with the same red balances. Confirm posts `{sets:[...]}` and omits lines with no name and no amount. A half-filled line toasts `Set <date> <subcategory>: enter a name` or `enter an amount`.

On Record vendor payment, add `<input type="date" id="vp-date">` defaulting to today in India, above the amount. The check shows Date. `submitVendorPay` sends `value_date`.

Analytics hub gains four tiles: Receipts, Sales, One party, Purchases. Each screen has from and to dates and buttons PDF, Excel, and Print. Print opens the PDF. Excel downloads the xlsx route. One party has a name field; when `matches` has more than one, show buttons to pick a party and then reload with `customer_id`.

Bump `finance.js?v=ui141` and `analytics.js?v=ui2` in `index.html`.

- [ ] **Step 1: Implement the expense sets form and vendor date.**
- [ ] **Step 2: Implement the four analytics screens.**
- [ ] **Step 3: Commit** `Show expense sets, a vendor date, and the new analytics tiles.`

### Task 5: Customer passbook

**Files:**
- Modify: `customer-app/app/customer-shop.tsx`
- The account payload already exists at `GET /shop/account` as `money.pending` and `ledger[]` with `entry_type`, `label`, `amount`, `signed_amount`, `running_balance`, `description`, `payment_ref`, `date`.

Under the signed-in name, show `Pending ₹…`. The last payment is the newest ledger row with `entry_type === "payment"`. Show `Last payment ₹… on <date>`. If there is no payment row, omit that line. Tapping the pending amount opens a panel, oldest first. Each line shows date, label, bill number from the description or receipt from `payment_ref`, the amount, and `running_balance`.

- [ ] **Step 1: Render the pending amount and last payment from `/shop/account`.**
- [ ] **Step 2: Open the oldest-first statement when the pending amount is clicked.**
- [ ] **Step 3: Commit** `Show the customer's pending amount and passbook.`
