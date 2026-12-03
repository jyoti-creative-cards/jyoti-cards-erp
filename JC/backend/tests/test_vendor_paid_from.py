"""Paying a vendor can come from an account, a customer, or another vendor."""
from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db.session import Base
from app.models.customer import Customer
from app.models.payment_mode import PaymentMode
from app.models.vendor import Vendor
from app.services.account_balance import account_balances
from app.services.ap_ledger import set_opening_balance as set_vendor_opening
from app.services.ap_ledger import vendor_ap_totals
from app.services.ar_ledger import customer_ar_totals
from app.services.ar_ledger import set_opening_balance as set_customer_opening
from app.services.party_settlement import paid_from_choices, record_vendor_settlement
from app.services.payment_reverse import reverse_ap_payment


@pytest.fixture()
def db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    session = sessionmaker(bind=engine)()
    try:
        yield session
    finally:
        session.close()
        engine.dispose()


def _actor():
    return dict(actor_type="admin", actor_id=1, actor_name="Test")


def _vendor(db, name, phone):
    row = Vendor(business_name=name, phone=phone)
    db.add(row)
    db.flush()
    return row


def _customer(db, name, phone):
    row = Customer(business_name=name, phone=phone, password_hash="x")
    db.add(row)
    db.flush()
    return row


def _owe_vendor(db, vendor, amount):
    set_vendor_opening(db, vendor_id=vendor.id, amount=Decimal(amount), as_on=date(2026, 11, 1), **_actor())


def _customer_owes(db, customer, amount):
    set_customer_opening(db, customer_id=customer.id, amount=Decimal(amount), as_on=date(2026, 11, 1), **_actor())


def _pay(db, vendor, *, kind, source_id, amount="100"):
    return record_vendor_settlement(
        db,
        vendor_id=vendor.id,
        amount=Decimal(amount),
        payment_ref="UTR1",
        comment=None,
        value_date=date(2026, 11, 23),
        paid_from_kind=kind,
        paid_from_id=source_id,
        confirm_duplicate=False,
        **_actor(),
    )


def test_paying_from_a_customer_reduces_both_dues_and_not_cash(db):
    paper = _vendor(db, "Paper House", "9000000101")
    buyer = _customer(db, "Live Press", "9000000102")
    cash = PaymentMode(name="Cash", sort_order=1)
    db.add(cash)
    db.flush()
    _owe_vendor(db, paper, "200")
    _customer_owes(db, buyer, "100")
    _pay(db, paper, kind="customer", source_id=buyer.id, amount="100")
    db.commit()
    assert vendor_ap_totals(db, paper.id)["outstanding"] == Decimal("100.00")
    assert customer_ar_totals(db, buyer.id)["outstanding"] == Decimal("0.00")
    books = account_balances(db)
    assert books["accounts"][0]["balance"] == "0.00"
    assert books["unmatched"] == []


def test_paying_from_another_vendor_reduces_both(db):
    paper = _vendor(db, "Paper House", "9000000103")
    ink = _vendor(db, "Ink House", "9000000104")
    _owe_vendor(db, paper, "80")
    _owe_vendor(db, ink, "50")
    _pay(db, paper, kind="vendor", source_id=ink.id, amount="30")
    db.commit()
    assert vendor_ap_totals(db, paper.id)["outstanding"] == Decimal("50.00")
    assert vendor_ap_totals(db, ink.id)["outstanding"] == Decimal("20.00")


def test_paying_a_vendor_from_themselves_is_refused(db):
    paper = _vendor(db, "Paper House", "9000000105")
    _owe_vendor(db, paper, "80")
    with pytest.raises(HTTPException) as caught:
        _pay(db, paper, kind="vendor", source_id=paper.id, amount="10")
    assert caught.value.status_code == 400


def test_paying_more_than_the_customer_owes_leaves_a_credit(db):
    paper = _vendor(db, "Paper House", "9000000106")
    buyer = _customer(db, "Live Press", "9000000107")
    _owe_vendor(db, paper, "200")
    _customer_owes(db, buyer, "40")
    _pay(db, paper, kind="customer", source_id=buyer.id, amount="100")
    db.commit()
    assert customer_ar_totals(db, buyer.id)["outstanding"] == Decimal("-60.00")
    assert vendor_ap_totals(db, paper.id)["outstanding"] == Decimal("100.00")


def test_reversing_the_vendor_payment_restores_the_customer(db):
    paper = _vendor(db, "Paper House", "9000000108")
    buyer = _customer(db, "Live Press", "9000000109")
    _owe_vendor(db, paper, "100")
    _customer_owes(db, buyer, "100")
    entry = _pay(db, paper, kind="customer", source_id=buyer.id, amount="100")
    db.commit()
    reverse_ap_payment(db, entry_id=entry.id, reason="wrong party", **_actor())
    db.commit()
    assert vendor_ap_totals(db, paper.id)["outstanding"] == Decimal("100.00")
    assert customer_ar_totals(db, buyer.id)["outstanding"] == Decimal("100.00")


def test_choices_show_the_customer_balance(db):
    buyer = _customer(db, "Live Press", "9000000110")
    _customer_owes(db, buyer, "100")
    db.commit()
    rows = paid_from_choices(db)["customers"]
    match = next(row for row in rows if row["id"] == buyer.id)
    assert match["balance"] == "100.00"
    assert match["name"].startswith("Live Press")


def test_paying_from_an_account_reduces_that_account(db):
    paper = _vendor(db, "Paper House", "9000000111")
    cash = PaymentMode(name="Cash", sort_order=1)
    db.add(cash)
    db.flush()
    _owe_vendor(db, paper, "100")
    _pay(db, paper, kind="account", source_id=cash.id, amount="40")
    db.commit()
    assert vendor_ap_totals(db, paper.id)["outstanding"] == Decimal("60.00")
    assert account_balances(db)["accounts"][0]["balance"] == "-40.00"
