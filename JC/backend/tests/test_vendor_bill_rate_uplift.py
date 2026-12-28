"""To-bill rate edit updates the product purchase rate. Overall % stays on one receipt."""

from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db.session import Base
from app.deps import AuthContext
from app.models.catalog_product import CatalogProduct
from app.models.price_history import PriceHistory  # noqa: F401
from app.models.stock import StockReceipt, StockReceiptLine
from app.models.vendor import Vendor
from app.services.vendor_receive_bill import (
    live_buy_price,
    preview_bill_deviations,
    update_product_buying_price,
)

AUTH = AuthContext(actor_type="admin", actor_id=1, actor_name="Test Admin")


@pytest.fixture()
def db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine)
    session = Session()
    try:
        yield session
    finally:
        session.close()
        engine.dispose()


def _setup(db, *, billed=False):
    vendor = Vendor(
        business_name="Apollo", phone="9999999999",
        billing_pct=Decimal("50"), additional_charge=Decimal("0"),
        discount_pct=Decimal("0"), gst_included=False, gst_rate_pct=Decimal("0"),
    )
    db.add(vendor)
    db.flush()
    prod = CatalogProduct(
        our_product_id="6717", vendor_id=vendor.id, vendor_product_id="V6717",
        buying_price=Decimal("26.50"), selling_price=Decimal("40"),
    )
    db.add(prod)
    db.flush()
    receipt = StockReceipt(
        vendor_id=vendor.id, bill_status="billed" if billed else "pending_bill",
        order_receipt_number="287",
        received_at=datetime.now(timezone.utc),
        received_by_type="admin", received_by_name="Test",
    )
    db.add(receipt)
    db.flush()
    line = StockReceiptLine(
        receipt_id=receipt.id, catalog_product_id=prod.id, our_product_id=prod.our_product_id,
        quantity_received=300, quantity_billed=300 if billed else 0,
        buying_price=Decimal("26.50"),
        billed_amount=Decimal("7950") if billed else Decimal("0"),
    )
    db.add(line)
    db.commit()
    return vendor, receipt, prod, line


STAFF = AuthContext(actor_type="staff", actor_id=2, actor_name="Fiza", permissions={"vendor_orders.write"})


def test_staff_sees_purchase_rate_on_to_bill(db):
    from app.routers.stock.get_stock_detail import get_receipt_for_bill

    _, receipt, _, _ = _setup(db)
    detail = get_receipt_for_bill(receipt.id, db=db, auth=STAFF)
    assert Decimal(detail.lines[0].buying_price) == Decimal("26.50")


def test_staff_can_edit_purchase_rate_on_to_bill(db):
    from app.routers.stock.get_stock_detail import BuyingPriceUpdate, update_buying_price

    _, _, prod, line = _setup(db)
    result = update_buying_price(prod.id, BuyingPriceUpdate(buying_price=Decimal("30")), db=db, auth=STAFF)
    db.refresh(prod)
    db.refresh(line)
    assert Decimal(result["buying_price"]) == Decimal("30.00")
    assert prod.buying_price == Decimal("30.00")
    assert line.buying_price == Decimal("30.00")


def test_staff_still_cannot_see_cost_outside_to_bill(db):
    from app.routers.stock.actions import get_receipt_detail

    _, receipt, _, _ = _setup(db, billed=True)
    detail = get_receipt_detail(receipt.id, db=db, auth=STAFF)
    assert detail["lines"][0]["buying_price"] == "—"


def test_rate_edit_updates_product_and_pending_line(db):
    vendor, receipt, prod, line = _setup(db)
    update_product_buying_price(db, AUTH, prod.id, Decimal("30"))
    db.refresh(prod)
    db.refresh(line)
    assert prod.buying_price == Decimal("30.00")
    assert line.buying_price == Decimal("30.00")
    assert live_buy_price(line, prod) == Decimal("30.00")


def test_rate_edit_leaves_already_billed_line(db):
    vendor, receipt, prod, line = _setup(db, billed=True)
    update_product_buying_price(db, AUTH, prod.id, Decimal("30"))
    db.refresh(prod)
    db.refresh(line)
    assert prod.buying_price == Decimal("30.00")
    assert line.buying_price == Decimal("26.50")


def test_zero_rate_is_refused(db):
    _, _, prod, _ = _setup(db)
    with pytest.raises(Exception):
        update_product_buying_price(db, AUTH, prod.id, Decimal("0"))


def test_preview_uplift_changes_expected_bill_total(db):
    vendor, receipt, prod, line = _setup(db)
    result = preview_bill_deviations(
        db, vendor, [line], {prod.id: 300}, Decimal("4173.75"),
        products={prod.id: prod},
        billed_amount_by_pid={prod.id: Decimal("7950")},
        overall_uplift_pct=Decimal("5"),
    )
    # 7950 * 1.05 = 8347.50 goods; 50% billing, no GST/charge → 4173.75
    assert result["expected_bill_total"] == "4173.75"
    assert result["suggested_debit_notes"] == []


def test_preview_qty_debit_uses_new_rate(db):
    vendor, receipt, prod, line = _setup(db)
    update_product_buying_price(db, AUTH, prod.id, Decimal("30"))
    db.refresh(prod)
    db.refresh(line)
    result = preview_bill_deviations(
        db, vendor, [line], {prod.id: 290}, Decimal("0"),
        products={prod.id: prod},
        billed_amount_by_pid={prod.id: Decimal("8700")},
    )
    qty_notes = [n for n in result["suggested_debit_notes"] if n.get("catalog_product_id") == prod.id]
    assert qty_notes
    assert qty_notes[0]["amount"] == "300.00"  # 10 missing * 30
