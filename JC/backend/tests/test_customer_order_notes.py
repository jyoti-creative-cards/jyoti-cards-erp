"""Customer notes stay on the order. Staff marking is separate and prints only when asked."""

from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db.session import Base
from app.deps import AuthContext
from app.models.catalog_product import CatalogProduct
from app.models.customer import Customer
from app.models.customer_order import CustomerOrder, CustomerOrderPlacement
from app.models.stock import StockBalance
from app.models.vendor import Vendor
from app.routers.customer_orders import list_customer_orders
from app.services.customer_order_flow import confirm_received_order, create_received_placement
from app.services.customer_selling.marking import set_live_marking, stale_staff_mark, stage_customer_notes
from app.services.product_markings import party_bill_narration

AUTH = AuthContext(actor_type="admin", actor_id=1, actor_name="Test Admin")


def _db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine)()


def _party(db):
    customer = Customer(business_name="Mehta", phone="9000003333", password_hash="x")
    vendor = Vendor(business_name="V", phone="9100003333")
    db.add_all([customer, vendor])
    db.flush()
    product = CatalogProduct(
        our_product_id="CARD-9", vendor_id=vendor.id, vendor_product_id="V9",
        buying_price=Decimal("10"), selling_price=Decimal("20"),
    )
    db.add(product)
    db.flush()
    db.add(StockBalance(catalog_product_id=product.id, quantity_on_hand=40))
    db.flush()
    return customer, product


def test_tile_lists_each_customer_note_and_keeps_the_latest_first():
    db = _db()
    customer, product = _party(db)
    create_received_placement(
        db, customer_id=customer.id, customer_name=customer.business_name,
        lines=[{"catalog_product_id": product.id, "quantity": 1}],
        customer_notes="Send by bus",
        order_source="app",
    )
    create_received_placement(
        db, customer_id=customer.id, customer_name=customer.business_name,
        lines=[{"catalog_product_id": product.id, "quantity": 1}],
        customer_notes="Call before packing",
        order_source="app",
    )
    db.commit()
    notes = stage_customer_notes(db, [customer.id], "received")[customer.id]
    assert notes[0] == "Call before packing"
    assert "Send by bus" in notes
    rows = list_customer_orders(bucket="received", day="all", db=db, auth=AUTH)
    assert rows[0].customer_marking == "Call before packing"
    assert rows[0].customer_markings == ["Call before packing", "Send by bus"]
    db.close()


def test_staff_marking_does_not_overwrite_the_customer_note():
    db = _db()
    customer, product = _party(db)
    create_received_placement(
        db, customer_id=customer.id, customer_name=customer.business_name,
        lines=[{"catalog_product_id": product.id, "quantity": 2}],
        customer_notes="Need today",
        order_source="app",
    )
    set_live_marking(db, customer.id, kind="marking", text="Hold the bill", show_to_customer=True)
    db.commit()
    placement = db.query(CustomerOrderPlacement).one()
    assert placement.customer_notes == "Need today"
    order = db.query(CustomerOrder).filter(CustomerOrder.bucket == "received").one()
    assert order.marking == "Hold the bill"
    assert order.marking_show_to_customer is True
    rows = list_customer_orders(bucket="received", day="all", db=db, auth=AUTH)
    assert rows[0].customer_marking == "Need today"
    assert rows[0].marking == "Hold the bill"
    assert rows[0].marking_show_to_customer is True
    db.close()


def test_customer_note_and_staff_flag_move_when_the_order_is_confirmed():
    db = _db()
    customer, product = _party(db)
    create_received_placement(
        db, customer_id=customer.id, customer_name=customer.business_name,
        lines=[{"catalog_product_id": product.id, "quantity": 1}],
        customer_notes="Ring the shop",
        order_source="app",
    )
    set_live_marking(db, customer.id, kind="marking", text="Pack separately", show_to_customer=False)
    db.commit()
    assert confirm_received_order(db, customer.id) is True
    db.commit()
    rows = list_customer_orders(bucket="open", day="all", db=db, auth=AUTH)
    assert rows[0].customer_marking == "Ring the shop"
    assert rows[0].marking == "Pack separately"
    assert rows[0].marking_show_to_customer is False
    db.close()


def test_bill_prints_the_marking_written_on_the_bill():
    db = _db()

    class Bill:
        id = 1
        narration = "YAHI PRINT HOGA BY LOKESH BHAIYA"
        narration_show_to_customer = False

    assert "YAHI PRINT HOGA BY LOKESH BHAIYA" in party_bill_narration(db, Bill())
    db.close()


def test_yesterday_note_is_not_todays_marking():
    from datetime import datetime, timezone

    yesterday = datetime(2026, 12, 23, 10, 0, tzinfo=timezone.utc)
    today = datetime(2026, 12, 24, 6, 0, tzinfo=timezone.utc)
    assert stale_staff_mark("SC ORDER", [(yesterday, "SC ORDER"), (today, None)]) is True
    assert stale_staff_mark("Pack separately", [(yesterday, "SC ORDER"), (today, None)]) is False
