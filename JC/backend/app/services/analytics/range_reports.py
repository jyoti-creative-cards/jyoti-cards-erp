"""Four admin date-range reports: receipts, bills, one party, and purchases."""

from __future__ import annotations

from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from io import BytesIO
from typing import Optional

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models.accounts_receivable import ArLedgerEntry
from app.models.city import City
from app.models.customer import Customer
from app.models.customer_bill import CustomerBill, CustomerBillLine
from app.models.stock import StockReceipt, StockReceiptLine
from app.models.vendor import Vendor
from app.services.analytics.pdf import _table
from app.services.biz_date import bill_invoice_date, ist_range_bounds_utc, to_ist, today_ist

ZERO = Decimal("0")


def _q2(value: Decimal) -> Decimal:
    return Decimal(value).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _money(value: Decimal) -> str:
    return f"{_q2(value):.2f}"


def _iso(d: Optional[date]) -> str:
    return d.isoformat() if d else ""


def _span(from_date: Optional[date], to_date: Optional[date]) -> str:
    return f"{_iso(from_date) or 'Start'} to {_iso(to_date) or _iso(today_ist())}"


def _in_range(d: Optional[date], from_date: Optional[date], to_date: Optional[date]) -> bool:
    if d is None:
        return False
    if from_date and d < from_date:
        return False
    if to_date and d > to_date:
        return False
    return True


def _entry_day(row: ArLedgerEntry) -> Optional[date]:
    if row.value_date:
        return row.value_date
    if row.created_at:
        return to_ist(row.created_at).date()
    return None


def _bill_day(row: CustomerBill) -> date:
    return bill_invoice_date(row)


def _reversed_ids(db: Session) -> set[int]:
    q = db.query(ArLedgerEntry.reverses_entry_id).filter(
        ArLedgerEntry.entry_type == "payment_reversal",
        ArLedgerEntry.deleted_at.is_(None),
        ArLedgerEntry.reverses_entry_id.isnot(None),
    )
    return {rid for (rid,) in q.all()}


def _city_name(db: Session, customer: Customer) -> str:
    if not customer.city_id:
        return ""
    city = db.get(City, customer.city_id)
    return city.name if city else ""


# ---------------------------------------------------------------- receipts


def receipts_report(db: Session, *, from_date: Optional[date], to_date: Optional[date]) -> dict:
    reversed_ids = _reversed_ids(db)
    q = (
        db.query(ArLedgerEntry, Customer, City.name)
        .join(Customer, Customer.id == ArLedgerEntry.customer_id)
        .outerjoin(City, City.id == Customer.city_id)
        .filter(ArLedgerEntry.entry_type == "payment", ArLedgerEntry.deleted_at.is_(None))
    )
    q = q.order_by(ArLedgerEntry.id)
    rows, total = [], ZERO
    for entry, customer, city in q.all():
        if entry.id in reversed_ids:
            continue
        day = _entry_day(entry)
        if not _in_range(day, from_date, to_date):
            continue
        amount = abs(entry.amount)
        total += amount
        rows.append({
            "customer_name": customer.business_name,
            "city": city or "",
            "date": _iso(day),
            "amount": _money(amount),
        })
    return {"from_date": _iso(from_date), "to_date": _iso(to_date), "rows": rows, "total": _money(total)}


# ------------------------------------------------------------------- bills


def _live_bills(
    db: Session,
    from_date: Optional[date],
    to_date: Optional[date],
    customer_id: Optional[int] = None,
    *,
    include_commission_agent: bool = True,
):
    q = (
        db.query(CustomerBill, Customer, City.name)
        .join(Customer, Customer.id == CustomerBill.customer_id)
        .outerjoin(City, City.id == Customer.city_id)
        .filter(CustomerBill.cancelled_at.is_(None), CustomerBill.deleted_at.is_(None))
    )
    if customer_id is not None:
        q = q.filter(CustomerBill.customer_id == customer_id)
    found = []
    for bill, customer, city in q.order_by(CustomerBill.id).all():
        day = _bill_day(bill)
        if not include_commission_agent and bill.commission_agent_id is not None:
            continue
        if not _in_range(day, from_date, to_date):
            continue
        found.append((bill, customer, city))
    return sorted(found, key=lambda row: (_bill_day(row[0]), row[0].id))


def bills_report(db: Session, *, from_date: Optional[date], to_date: Optional[date]) -> dict:
    found = _live_bills(db, from_date, to_date)
    lines: dict[int, list[dict]] = {}
    if found:
        ids = [bill.id for bill, _, _ in found]
        for line in (
            db.query(CustomerBillLine).filter(CustomerBillLine.bill_id.in_(ids)).order_by(CustomerBillLine.id).all()
        ):
            lines.setdefault(line.bill_id, []).append({"name": line.our_product_id, "quantity": line.quantity_shipped})
    rows, total = [], ZERO
    for bill, customer, city in found:
        total += bill.grand_total
        rows.append({
            "customer_name": customer.business_name,
            "city": city or "",
            "bill_number": bill.bill_number,
            "items": lines.get(bill.id, []),
            "amount": _money(bill.grand_total),
            "date": _iso(_bill_day(bill)),
        })
    return {"from_date": _iso(from_date), "to_date": _iso(to_date), "rows": rows, "total": _money(total)}


# ------------------------------------------------------------------- party


def party_report(
    db: Session,
    *,
    q: str = "",
    customer_id: Optional[int] = None,
    from_date: Optional[date],
    to_date: Optional[date],
) -> dict:
    if customer_id is None:
        text = (q or "").strip()
        if not text:
            return {"matches": []}
        found = (
            db.query(Customer, City.name)
            .outerjoin(City, City.id == Customer.city_id)
            .filter(func.lower(Customer.business_name).contains(text.lower()))
            .order_by(Customer.business_name, Customer.id)
            .all()
        )
        if len(found) != 1:
            return {"matches": [{"id": c.id, "name": c.business_name, "city": city or ""} for c, city in found]}
        customer = found[0][0]
    else:
        customer = db.get(Customer, customer_id)
        if customer is None:
            return {"matches": []}

    reversed_ids = _reversed_ids(db)
    entries = (
        db.query(ArLedgerEntry)
        .filter(ArLedgerEntry.customer_id == customer.id, ArLedgerEntry.deleted_at.is_(None))
        .order_by(ArLedgerEntry.id)
        .all()
    )
    opening = ZERO
    receipts_total, credit_total, receipts_count = ZERO, ZERO, 0
    last_payment: Optional[date] = None
    for e in entries:
        day = _entry_day(e)
        is_reversal_row = e.entry_type == "payment_reversal"
        is_reversed_payment = e.entry_type == "payment" and e.id in reversed_ids
        if is_reversal_row or is_reversed_payment:
            continue
        if from_date and day is not None and day < from_date:
            opening += e.amount
        if e.entry_type == "payment":
            if _in_range(day, from_date, to_date):
                receipts_total += abs(e.amount)
                receipts_count += 1
            if day is not None and (to_date is None or day <= to_date):
                if last_payment is None or day > last_payment:
                    last_payment = day
        elif e.entry_type == "credit_note" and _in_range(day, from_date, to_date):
            credit_total += abs(e.amount)

    bills = _live_bills(db, from_date, to_date, customer.id, include_commission_agent=False)
    sales = sum((bill.grand_total for bill, _, _ in bills), ZERO)
    without = sales - credit_total - receipts_total
    with_opening = opening + without
    ratio = _money(sales / with_opening) if with_opening != 0 else None
    return {
        "customer": {"id": customer.id, "name": customer.business_name, "city": _city_name(db, customer)},
        "from_date": _iso(from_date),
        "to_date": _iso(to_date),
        "bills": len(bills),
        "receipts": receipts_count,
        "sales": _money(sales),
        "opening": _money(opening),
        "closing_without_opening": _money(without),
        "closing_with_opening": _money(with_opening),
        "last_payment_date": _iso(last_payment) or None,
        "ratio": ratio,
    }


# --------------------------------------------------------------- purchases


def purchases_report(db: Session, *, from_date: Optional[date], to_date: Optional[date]) -> dict:
    start, end = ist_range_bounds_utc(from_date, to_date)
    q = (
        db.query(StockReceipt, Vendor.business_name)
        .join(Vendor, Vendor.id == StockReceipt.vendor_id)
        .filter(StockReceipt.deleted_at.is_(None))
    )
    if start is not None:
        q = q.filter(StockReceipt.received_at >= start)
    if end is not None:
        q = q.filter(StockReceipt.received_at <= end)
    found = q.order_by(Vendor.business_name, StockReceipt.received_at, StockReceipt.id).all()
    lines: dict[int, list[StockReceiptLine]] = {}
    if found:
        ids = [r.id for r, _ in found]
        for line in db.query(StockReceiptLine).filter(StockReceiptLine.receipt_id.in_(ids)).order_by(StockReceiptLine.id).all():
            lines.setdefault(line.receipt_id, []).append(line)
    vendors: dict[str, dict] = {}
    grand = ZERO
    for receipt, vendor_name in found:
        bucket = vendors.setdefault(vendor_name, {"vendor": vendor_name, "lines": [], "_total": ZERO})
        for line in lines.get(receipt.id, []):
            amount = line.billed_amount if line.billed_amount else Decimal(line.quantity_received) * line.buying_price
            bucket["_total"] += amount
            grand += amount
            bucket["lines"].append({
                "date": _iso(to_ist(receipt.received_at).date()),
                "item": line.our_product_id,
                "quantity": line.quantity_received,
                "amount": _money(amount),
            })
    out = []
    for bucket in vendors.values():
        total = bucket.pop("_total")
        bucket["vendor_total"] = _money(total)
        out.append(bucket)
    return {"from_date": _iso(from_date), "to_date": _iso(to_date), "vendors": out, "grand_total": _money(grand)}


# ------------------------------------------------------- PDF and Excel


def _items_text(items: list[dict]) -> str:
    return ", ".join(f"{i['name']} x {i['quantity']}" for i in items)


def tabulate(kind: str, data: dict) -> tuple[str, str, list, list]:
    """Return title, note, headers, rows for one report. PDF and Excel share this."""
    note = _span(_parse(data.get("from_date")), _parse(data.get("to_date")))
    if kind == "receipts":
        rows = [[r["customer_name"], r["city"], r["date"], r["amount"]] for r in data["rows"]]
        rows.append(["Total", "", "", data["total"]])
        return "Receipts", note, ["Customer", "City", "Date", "Amount"], rows
    if kind == "bills":
        rows = [[r["customer_name"], r["city"], r["bill_number"], _items_text(r["items"]), r["amount"], r["date"]] for r in data["rows"]]
        rows.append(["Total", "", "", "", data["total"], ""])
        return "Bills", note, ["Customer", "City", "Bill", "Items", "Amount", "Date"], rows
    if kind == "purchases":
        rows = []
        for v in data["vendors"]:
            for ln in v["lines"]:
                rows.append([v["vendor"], ln["date"], ln["item"], ln["quantity"], ln["amount"]])
            rows.append([v["vendor"] + " total", "", "", "", v["vendor_total"]])
        rows.append(["Grand total", "", "", "", data["grand_total"]])
        return "Purchases", note, ["Vendor", "Date", "Item", "Quantity", "Amount"], rows
    if kind == "party":
        if "matches" in data:
            rows = [[m["name"], m["city"]] for m in data["matches"]]
            return "Party", "More than one party matches." if rows else "No party matches.", ["Party", "City"], rows
        who = data["customer"]
        rows = [
            ["Bills", data["bills"]],
            ["Receipts", data["receipts"]],
            ["Opening", data["opening"]],
            ["Closing without opening", data["closing_without_opening"]],
            ["Closing with opening", data["closing_with_opening"]],
            ["Last payment date", data["last_payment_date"] or ""],
            ["Ratio", data["ratio"] if data["ratio"] is not None else ""],
        ]
        return f"Party: {who['name']}", f"{who['city']}. {note}", ["Figure", "Value"], rows
    raise ValueError(kind)


def _parse(value: Optional[str]) -> Optional[date]:
    return date.fromisoformat(value) if value else None


def report_pdf(kind: str, data: dict) -> bytes:
    title, note, headers, rows = tabulate(kind, data)
    return _table(title, note, headers, rows, wide=True)


def report_xlsx(kind: str, data: dict) -> bytes:
    from openpyxl import Workbook

    title, note, headers, rows = tabulate(kind, data)
    book = Workbook()
    sheet = book.active
    sheet.title = "Report"
    sheet.append([title])
    sheet.append([note])
    sheet.append(headers)
    for row in rows:
        sheet.append(["" if cell is None else cell for cell in row])
    buf = BytesIO()
    book.save(buf)
    return buf.getvalue()
