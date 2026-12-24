"""A vendor payment is allowed even when the vendor has no outstanding due."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db.session import Base
from app.deps import AuthContext
from app.models.payment_mode import PaymentMode
from app.models.vendor import Vendor
from app.routers.accounts_payable import record_vendor_payment, settle_vendor_ap
from app.schemas.accounts_payable import ApSettlementIn
from app.services.ap_ledger import vendor_ap_totals

AUTH = AuthContext(actor_type="admin", actor_id=1, actor_name="Admin")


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


def _vendor(db, name="Vaibhav Enterprises"):
    row = Vendor(business_name=name, phone="9000000099")
    db.add(row)
    db.flush()
    mode = PaymentMode(name="Cash", is_active=True)
    db.add(mode)
    db.commit()
    return row, mode


def test_settle_allowed_when_vendor_has_no_outstanding(db):
    vendor, mode = _vendor(db)
    assert vendor_ap_totals(db, vendor.id)["outstanding"] == Decimal("0.00")
    entry = settle_vendor_ap(
        vendor.id,
        ApSettlementIn(payment_ref="ADV-1", amount=Decimal("500.00"), payment_mode_id=mode.id, value_date=date.today()),
        db,
        AUTH,
    )
    assert Decimal(str(entry.signed_amount)) == Decimal("-500.00")
    assert vendor_ap_totals(db, vendor.id)["outstanding"] == Decimal("-500.00")


def test_record_payment_allowed_when_vendor_has_no_outstanding(db):
    vendor, mode = _vendor(db, "Clear Vendor")
    record_vendor_payment(
        vendor.id,
        ApSettlementIn(payment_ref="ADV-2", amount=Decimal("250.00"), payment_mode_id=mode.id, value_date=date.today()),
        db,
        AUTH,
    )
    assert vendor_ap_totals(db, vendor.id)["outstanding"] == Decimal("-250.00")
