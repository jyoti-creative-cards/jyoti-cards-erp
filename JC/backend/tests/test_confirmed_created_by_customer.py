"""Confirmed tiles must label app orders as Customer so the Created by filter can find them."""

from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db.session import Base
from app.deps import AuthContext
from app.models.catalog_product import CatalogProduct
from app.models.customer import Customer
from app.models.stock import StockBalance
from app.models.vendor import Vendor
from app.routers.customer_orders import list_customer_orders
from app.routers.customer_orders.listing import _confirmed_tile
from app.services.customer_order_flow import confirm_received_order, create_received_placement

AUTH = AuthContext(actor_type="admin", actor_id=1, actor_name="Test Admin")


def _db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine)()


def _party(db, name="Mehta", phone="9000001111"):
    customer = Customer(business_name=name, phone=phone, password_hash="x")
    vendor = Vendor(business_name="V", phone="9100001111")
    db.add_all([customer, vendor])
    db.flush()
    product = CatalogProduct(
        our_product_id="CARD-1", vendor_id=vendor.id, vendor_product_id="V1",
        buying_price=Decimal("10"), selling_price=Decimal("20"),
    )
    db.add(product)
    db.flush()
    db.add(StockBalance(catalog_product_id=product.id, quantity_on_hand=20))
    db.flush()
    return customer, product


def test_app_confirmed_order_lists_customer_as_creator():
    db = _db()
    customer, product = _party(db)
    create_received_placement(
        db, customer_id=customer.id, customer_name=customer.business_name,
        lines=[{"catalog_product_id": product.id, "quantity": 2}],
        order_source="app",
    )
    confirm_received_order(db, customer.id)
    db.commit()

    creators, _marks = _confirmed_tile(db, [customer.id])
    assert creators[customer.id] == ["Customer"]

    rows = list_customer_orders(bucket="open", day="all", db=db, auth=AUTH)
    assert rows[0].created_by == ["Customer"]
    db.close()


def test_staff_confirmed_order_keeps_staff_name():
    db = _db()
    customer, product = _party(db, name="Shah", phone="9000002222")
    create_received_placement(
        db, customer_id=customer.id, customer_name=customer.business_name,
        lines=[{"catalog_product_id": product.id, "quantity": 1}],
        order_source="offline",
        placed_by_name="Fiza",
        customer_notes="Order placed by admin (phone)",
    )
    confirm_received_order(db, customer.id)
    db.commit()

    creators, _marks = _confirmed_tile(db, [customer.id])
    assert creators[customer.id] == ["Fiza"]
    db.close()


def test_mixed_confirmed_order_shows_only_the_latest_creator():
    db = _db()
    customer, product = _party(db, name="Jain", phone="9000003333")
    create_received_placement(
        db, customer_id=customer.id, customer_name=customer.business_name,
        lines=[{"catalog_product_id": product.id, "quantity": 1}],
        order_source="app",
    )
    confirm_received_order(db, customer.id)
    create_received_placement(
        db, customer_id=customer.id, customer_name=customer.business_name,
        lines=[{"catalog_product_id": product.id, "quantity": 1}],
        order_source="offline",
        placed_by_name="Raj",
        customer_notes="Order placed by admin (phone)",
    )
    confirm_received_order(db, customer.id)
    db.commit()

    creators, _marks = _confirmed_tile(db, [customer.id])
    assert creators[customer.id] == ["Raj"]
    rows = list_customer_orders(bucket="open", day="all", db=db, auth=AUTH)
    assert rows[0].created_by == ["Raj"]
    db.close()
