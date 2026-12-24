"""Party balance and statement for the two order-desk logins that may see it."""

from __future__ import annotations

from decimal import Decimal

from sqlalchemy.orm import Session

from app.models.customer import Customer
from app.services.ar_ledger import build_ar_ledger, customer_ar_totals, _customer_label
from app.services.reports.pdfs import _order_statement_entries, _statement_day

PARTY_NAMES = {"jeevan", "sudhir"}


def desk_may_see_party(name: str | None) -> bool:
    return (name or "").strip().lower() in PARTY_NAMES


def _split(signed: Decimal) -> tuple[str, str]:
    if signed > 0:
        return format(signed, "f"), ""
    if signed < 0:
        return "", format(-signed, "f")
    return "", ""


def party_statement(db: Session, customer_id: int) -> dict | None:
    customer = db.get(Customer, customer_id)
    if customer is None or customer.deleted_at:
        return None
    totals = customer_ar_totals(db, customer_id)
    entries = [row for row in build_ar_ledger(db, customer_id) if not row.get("on_agent")]
    ordered = _order_statement_entries(entries)
    rows = []
    for entry in ordered:
        signed = Decimal(str(entry.get("signed_amount") or "0")).quantize(Decimal("0.01"))
        if entry.get("memo"):
            sales, receipt = format(Decimal(str(entry.get("display_amount") or entry.get("amount") or "0")), "f"), ""
        else:
            sales, receipt = _split(signed)
        rows.append({
            "date": _statement_day(entry),
            "particulars": entry.get("display_name") or entry.get("description") or "",
            "sales": sales,
            "receipt": receipt,
            "balance": entry.get("running_balance") or "0.00",
        })
    return {
        "customer_id": customer_id,
        "name": _customer_label(db, customer_id),
        "outstanding": format(totals["outstanding"], "f"),
        "entries": rows,
    }
