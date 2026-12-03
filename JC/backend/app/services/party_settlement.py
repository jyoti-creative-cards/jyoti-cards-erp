"""Pay a vendor from a cash account, a customer, or another vendor.

An account payment is cash, the same as before. A customer or another vendor
is a paper transfer: both books move, and no cash account moves.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Optional

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models.accounts_payable import ApLedgerEntry
from app.models.accounts_receivable import ArLedgerEntry
from app.models.city import City
from app.models.customer import Customer
from app.models.party_settlement import PartySettlement
from app.models.payment_mode import PaymentMode
from app.models.vendor import Vendor
from app.services.account_balance import account_balances
from app.services.ap_ledger import lock_ap_account, post_payment_entry as post_ap_payment
from app.services.ar_ledger import lock_ar_account, post_payment_entry as post_ar_payment
from app.services.party_label import format_party_label
from app.services.payment_duplicates import reject_duplicate_payment
from app.services.payment_mode_pick import resolve_payment_account


def _money(value) -> str:
    return format(Decimal(str(value or 0)).quantize(Decimal("0.01")), "f")


def _clip_mode(prefix: str, name: str) -> str:
    return f"{prefix}{(name or '').strip()}"[:80]


def _city_names(db: Session) -> dict[int, str]:
    return {row.id: row.name for row in db.query(City.id, City.name).all()}


def _party_name(business_name: str | None, city_id: int | None, cities: dict[int, str], marker_1=None, marker_2=None) -> str:
    return format_party_label(business_name, cities.get(city_id) if city_id else None, marker_1, marker_2)


def _sums(db: Session, model, party_attr: str) -> dict[int, Decimal]:
    column = getattr(model, party_attr)
    rows = (
        db.query(column, func.coalesce(func.sum(model.amount), 0))
        .filter(model.deleted_at.is_(None))
        .group_by(column)
        .all()
    )
    return {int(party_id): Decimal(str(total or 0)).quantize(Decimal("0.01")) for party_id, total in rows}


def paid_from_choices(db: Session) -> dict:
    books = {row["id"]: row for row in account_balances(db)["accounts"]}
    accounts = []
    for mode in db.query(PaymentMode).filter(PaymentMode.is_active.is_(True)).order_by(PaymentMode.sort_order.asc(), PaymentMode.name.asc()).all():
        found = books.get(mode.id)
        accounts.append({"id": mode.id, "name": mode.name, "balance": found["balance"] if found else "0.00"})

    cities = _city_names(db)
    customer_due = _sums(db, ArLedgerEntry, "customer_id")
    customers = []
    for row in db.query(Customer).filter(Customer.deleted_at.is_(None)).order_by(Customer.business_name.asc()).all():
        customers.append({
            "id": row.id,
            "name": _party_name(row.business_name, row.city_id, cities, row.marker_1, row.marker_2),
            "balance": _money(customer_due.get(row.id, Decimal("0"))),
        })

    vendor_due = _sums(db, ApLedgerEntry, "vendor_id")
    vendors = []
    for row in db.query(Vendor).filter(Vendor.deleted_at.is_(None)).order_by(Vendor.business_name.asc()).all():
        vendors.append({
            "id": row.id,
            "name": _party_name(row.business_name, row.city_id, cities),
            "balance": _money(vendor_due.get(row.id, Decimal("0"))),
        })
    return {"accounts": accounts, "customers": customers, "vendors": vendors}


def _account_payment(db: Session, mode_id: int | None, reference: str | None) -> tuple[str | None, str, int]:
    selected = None
    chosen_id = None
    if mode_id:
        mode = db.get(PaymentMode, mode_id)
        if not mode or not mode.is_active:
            raise HTTPException(400, "invalid payment mode")
        selected = mode.name
        chosen_id = mode.id
    names = [row[0] for row in db.query(PaymentMode.name).filter(PaymentMode.is_active.is_(True)).all()]
    account, ref = resolve_payment_account(selected, reference, names)
    if names and not account:
        raise HTTPException(400, "select a payment mode")
    if account and chosen_id is None:
        match = db.query(PaymentMode).filter(PaymentMode.name.ilike(account), PaymentMode.is_active.is_(True)).first()
        chosen_id = match.id if match else 0
    return account, ref, int(chosen_id or 0)


def record_vendor_settlement(
    db: Session,
    *,
    vendor_id: int,
    amount: Decimal,
    payment_ref: str | None,
    comment: str | None,
    value_date: date | None,
    paid_from_kind: str | None,
    paid_from_id: int | None,
    confirm_duplicate: bool,
    actor_type: str,
    actor_id: Optional[int],
    actor_name: str,
    payment_receipt_key: Optional[str] = None,
) -> ApLedgerEntry:
    kind = (paid_from_kind or "account").strip().lower()
    amount = Decimal(amount).quantize(Decimal("0.01"))
    if amount <= 0:
        raise HTTPException(400, "Enter a valid amount")
    payee = db.get(Vendor, vendor_id)
    if not payee or payee.deleted_at:
        raise HTTPException(404, "vendor not found")
    cities = _city_names(db)
    payee_label = _party_name(payee.business_name, payee.city_id, cities)
    source_entry_id = None
    reference = (payment_ref or "").strip()

    if kind == "account":
        mode_name, ref, source_id = _account_payment(db, paid_from_id, reference)
        description = f"Payment {ref} via {mode_name or '—'} — ₹{amount}"
    elif kind == "customer":
        if not paid_from_id:
            raise HTTPException(400, "Choose paid from")
        customer = db.get(Customer, paid_from_id)
        if not customer or customer.deleted_at:
            raise HTTPException(400, "That customer is not on file")
        source_id = customer.id
        source_label = _party_name(customer.business_name, customer.city_id, cities, customer.marker_1, customer.marker_2)
        mode_name = _clip_mode("From customer ", source_label)
        ref = reference or "Payment"
        description = f"Payment {ref} from {source_label} — ₹{amount}"
    elif kind == "vendor":
        if not paid_from_id:
            raise HTTPException(400, "Choose paid from")
        if int(paid_from_id) == int(vendor_id):
            raise HTTPException(400, "Choose a different vendor")
        source = db.get(Vendor, paid_from_id)
        if not source or source.deleted_at:
            raise HTTPException(400, "That vendor is not on file")
        source_id = source.id
        source_label = _party_name(source.business_name, source.city_id, cities)
        mode_name = _clip_mode("From vendor ", source_label)
        ref = reference or "Payment"
        description = f"Payment {ref} from {source_label} — ₹{amount}"
    else:
        raise HTTPException(400, "Choose paid from")

    reject_duplicate_payment(
        db,
        confirm_duplicate,
        model=ApLedgerEntry,
        party_field="vendor_id",
        party_id=vendor_id,
        amount=amount,
        pay_day=value_date,
        payment_mode=mode_name,
    )
    entry = post_ap_payment(
        db,
        vendor_id=vendor_id,
        amount=amount,
        payment_ref=ref,
        payment_receipt_key=payment_receipt_key,
        payment_comment=comment,
        payment_mode=mode_name,
        description=description[:500],
        actor_type=actor_type,
        actor_id=actor_id,
        actor_name=actor_name,
        value_date=value_date,
    )

    if kind == "customer":
        lock_ar_account(db, source_id)
        contra = post_ar_payment(
            db,
            customer_id=source_id,
            amount=amount,
            payment_ref=ref,
            payment_comment=comment,
            payment_mode=_clip_mode("To vendor ", payee_label),
            description=f"Paid {payee_label} for us — ₹{amount}"[:500],
            actor_type=actor_type,
            actor_id=actor_id,
            actor_name=actor_name,
            value_date=value_date,
        )
        source_entry_id = contra.id
    elif kind == "vendor":
        lock_ap_account(db, source_id)
        contra = post_ap_payment(
            db,
            vendor_id=source_id,
            amount=amount,
            payment_ref=ref,
            payment_receipt_key=None,
            payment_comment=comment,
            payment_mode=_clip_mode("To vendor ", payee_label),
            description=f"Paid {payee_label} for us — ₹{amount}"[:500],
            actor_type=actor_type,
            actor_id=actor_id,
            actor_name=actor_name,
            value_date=value_date,
        )
        source_entry_id = contra.id

    db.add(PartySettlement(
        payee_vendor_id=vendor_id,
        payee_entry_id=entry.id,
        source_kind=kind,
        source_id=source_id,
        source_entry_id=source_entry_id,
        amount=amount,
    ))
    db.flush()
    return entry
