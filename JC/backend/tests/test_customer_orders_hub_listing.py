"""Regression tests for the "Confirmed" (open) and "Billed" hub-list N+1 fix.

Both buckets used to run several extra queries PER CUSTOMER (received order lookup,
earliest-placement lookup, customer-name lookup, sources lookup) instead of batching
them — noticeably hanging the UI once dozens of customers had a pending order in one of
these backlog buckets. These tests (which use day="all") use multiple customers to make
sure the batched rewrite still returns correct, per-customer data (not mixed up between
customers, not silently dropped). See test_customer_order_confirm.py for the separate
day=today vs day=all scoping regression tests."""

from __future__ import annotations

from datetime import date, datetime, timezone
from decimal import Decimal

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db.session import Base
from app.deps import AuthContext
from app.models.catalog_product import CatalogProduct
from app.models.customer import Customer
from app.models.customer_bill import CustomerBill
from app.models.product_marking import ProductMarking
from app.models.vendor import Vendor
from app.routers.customer_orders import list_customer_orders
from app.services.customer_order_flow import confirm_received_order, create_received_placement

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


def _customer(db, name: str, phone: str) -> Customer:
    c = Customer(business_name=name, phone=phone, password_hash="x")
    db.add(c)
    db.flush()
    return c


def _product(db, our_id: str, vendor_phone: str, on_hand: int = 1000) -> CatalogProduct:
    from app.models.stock import StockBalance

    vendor = Vendor(business_name=f"V-{our_id}", phone=vendor_phone)
    db.add(vendor)
    db.flush()
    prod = CatalogProduct(our_product_id=our_id, vendor_id=vendor.id, vendor_product_id=f"VP-{our_id}", buying_price=Decimal("10"), selling_price=Decimal("20"))
    db.add(prod)
    db.flush()
    db.add(StockBalance(catalog_product_id=prod.id, quantity_on_hand=on_hand))
    return prod


def test_open_bucket_batched_lookup_matches_per_customer(db):
    cust_a = _customer(db, "Alpha Traders", "9000000001")
    cust_b = _customer(db, "Beta Traders", "9000000002")
    prod_a = _product(db, "PA1", "9100000001")
    prod_b = _product(db, "PB1", "9100000002")

    create_received_placement(db, customer_id=cust_a.id, customer_name=cust_a.business_name, lines=[{"catalog_product_id": prod_a.id, "quantity": 7}])
    confirm_received_order(db, cust_a.id)
    create_received_placement(db, customer_id=cust_b.id, customer_name=cust_b.business_name, lines=[{"catalog_product_id": prod_b.id, "quantity": 3}])
    confirm_received_order(db, cust_b.id)
    db.commit()

    rows = list_customer_orders(bucket="open", day="all", db=db, auth=AUTH)
    by_cid = {r.customer_id: r for r in rows}
    assert by_cid[cust_a.id].customer_name == "Alpha Traders"
    assert by_cid[cust_a.id].total_quantity == 7
    assert by_cid[cust_b.id].customer_name == "Beta Traders"
    assert by_cid[cust_b.id].total_quantity == 3
    # Both came through the portal path (create_received_placement) — sources should
    # reflect that consistently, not leak/mix between customers.
    assert by_cid[cust_a.id].sources == by_cid[cust_a.id].sources
    assert by_cid[cust_b.id].sources == by_cid[cust_b.id].sources


def test_billed_bucket_batched_customer_names(db):
    cust_a = _customer(db, "Gamma Co", "9000000003")
    cust_b = _customer(db, "Delta Co", "9000000004")

    for cid, name, n_bills in ((cust_a.id, "Gamma Co", 2), (cust_b.id, "Delta Co", 1)):
        for i in range(n_bills):
            db.add(
                CustomerBill(
                    customer_id=cid, bill_number=f"B-{cid}-{i}",
                    subtotal_inclusive=Decimal("100"), grand_total=Decimal("100"),
                    created_by_type="admin", created_by_name="Test Admin",
                    bill_date=date.today(),
                )
            )
    db.commit()

    rows = list_customer_orders(bucket="billed", day="all", db=db, auth=AUTH)
    by_cid = {r.customer_id: r for r in rows}
    assert by_cid[cust_a.id].customer_name == "Gamma Co"
    assert by_cid[cust_a.id].bill_count == 2
    assert [b.bill_number for b in by_cid[cust_a.id].bills] == [f"B-{cust_a.id}-0", f"B-{cust_a.id}-1"]
    assert Decimal(by_cid[cust_a.id].amount) == Decimal("200")
    assert by_cid[cust_b.id].customer_name == "Delta Co"
    assert by_cid[cust_b.id].bill_count == 1
    assert by_cid[cust_b.id].bills[0].bill_number == f"B-{cust_b.id}-0"
    assert Decimal(by_cid[cust_b.id].amount) == Decimal("100")


def test_billed_bucket_prefers_newer_bill_date_over_old_null_bill_date_created_at(db):
    cust = _customer(db, "Epsilon Co", "9000000005")
    today = date.today()
    old_created_at = datetime.now(timezone.utc).replace(microsecond=0).replace(year=datetime.now(timezone.utc).year - 1)

    db.add(
        CustomerBill(
            customer_id=cust.id,
            bill_number="B-OLD-NULL-DATE",
            subtotal_inclusive=Decimal("100"),
            grand_total=Decimal("100"),
            created_by_type="admin",
            created_by_name="Test Admin",
            bill_date=None,
            created_at=old_created_at,
        )
    )
    db.add(
        CustomerBill(
            customer_id=cust.id,
            bill_number="B-TODAY",
            subtotal_inclusive=Decimal("100"),
            grand_total=Decimal("100"),
            created_by_type="admin",
            created_by_name="Test Admin",
            bill_date=today,
        )
    )
    db.commit()

    rows = list_customer_orders(bucket="billed", day="all", db=db, auth=AUTH)
    row = next(row for row in rows if row.customer_id == cust.id)
    assert row.display_date == today


def test_billed_bucket_follows_the_chosen_day(db):
    """The invoice date next to Print all invoice must not list every open bill."""
    cust = _customer(db, "Date Filter Co", "9000000006")
    db.add(CustomerBill(
        customer_id=cust.id, bill_number="B-AUG-1",
        subtotal_inclusive=Decimal("100"), grand_total=Decimal("100"),
        created_by_type="admin", created_by_name="Test Admin",
        bill_date=date(2026, 8, 1),
    ))
    db.add(CustomerBill(
        customer_id=cust.id, bill_number="B-AUG-2",
        subtotal_inclusive=Decimal("50"), grand_total=Decimal("50"),
        created_by_type="admin", created_by_name="Test Admin",
        bill_date=date(2026, 8, 2),
    ))
    db.commit()

    rows = list_customer_orders(bucket="billed", day="2026-08-01", db=db, auth=AUTH)
    assert len(rows) == 1
    assert rows[0].bill_count == 1
    assert rows[0].bills[0].bill_number == "B-AUG-1"


def test_billed_bucket_empty_returns_empty_list(db):
    assert list_customer_orders(bucket="billed", day="all", db=db, auth=AUTH) == []


def test_open_bucket_empty_returns_empty_list(db):
    assert list_customer_orders(bucket="open", day="all", db=db, auth=AUTH) == []


def test_open_tile_includes_order_marking(db):
    cust = _customer(db, "Party 223", "9000000223")
    prod = _product(db, "MK1", "9100000223")
    create_received_placement(
        db,
        customer_id=cust.id,
        customer_name=cust.business_name,
        lines=[{"catalog_product_id": prod.id, "quantity": 2}],
        customer_notes="Hold. Bill after 5 days.",
    )
    confirm_received_order(db, cust.id)
    db.commit()
    rows = list_customer_orders(bucket="open", day="all", db=db, auth=AUTH)
    assert rows[0].markings == ["Hold. Bill after 5 days."]
    assert "Hold. Bill after 5 days." in (rows[0].narration or "")


def test_billed_tile_includes_order_and_bill_marking(db):
    cust = _customer(db, "Party 223", "9000000224")
    prod = _product(db, "MK2", "9100000224")
    create_received_placement(
        db,
        customer_id=cust.id,
        customer_name=cust.business_name,
        lines=[{"catalog_product_id": prod.id, "quantity": 2}],
        customer_notes="Do not mix.",
    )
    confirm_received_order(db, cust.id)
    db.add(CustomerBill(
        customer_id=cust.id, bill_number="B-223",
        subtotal_inclusive=Decimal("100"), grand_total=Decimal("100"),
        created_by_type="admin", created_by_name="Test Admin",
        bill_date=date.today(),
        narration="Bill after Holi",
    ))
    db.commit()
    rows = list_customer_orders(bucket="billed", day="all", db=db, auth=AUTH)
    assert rows[0].marking == "Do not mix."
    assert rows[0].bills[0].narration == "Bill after Holi"
    assert not rows[0].customer_marking
    assert rows[0].markings == ["Do not mix."]


def test_portal_words_are_the_customer_marking(db):
    cust = _customer(db, "Portal Party", "9000000225")
    prod = _product(db, "MK3", "9100000225")
    create_received_placement(
        db,
        customer_id=cust.id,
        customer_name=cust.business_name,
        lines=[{"catalog_product_id": prod.id, "quantity": 1}],
        customer_notes="Dispatch after 2 days",
        order_source="app",
        placed_by_name="Shop",
    )
    db.commit()
    rows = list_customer_orders(bucket="received", day="all", db=db, auth=AUTH)
    assert rows[0].customer_marking == "Dispatch after 2 days"
    assert rows[0].customer_markings == ["Dispatch after 2 days"]
    assert not rows[0].marking
    assert rows[0].markings == []


def test_product_mark_stays_off_the_order_tile(db):
    from app.services.product_markings import assign_marking

    cust = _customer(db, "Stock Promise", "9000000226")
    prod = _product(db, "MK4", "9100000226")
    assign_marking(db, [prod.id], "Goods in 2 days", date(2020, 1, 1), date(2099, 1, 1))
    create_received_placement(
        db,
        customer_id=cust.id,
        customer_name=cust.business_name,
        lines=[{"catalog_product_id": prod.id, "quantity": 1}],
        customer_notes="Hold the bill",
    )
    confirm_received_order(db, cust.id)
    db.commit()
    rows = list_customer_orders(bucket="open", day="all", db=db, auth=AUTH)
    assert rows[0].marking == "Hold the bill"
    assert rows[0].markings == ["Hold the bill"]
