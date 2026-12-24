"""Sample rows for the sales copy. Refuses to run unless demo mode is on and the database is empty."""

from __future__ import annotations

import logging
import os
from datetime import date
from decimal import Decimal

from app.config import get_settings
from app.db.session import SessionLocal
from app.models.catalog_product import CatalogProduct
from app.models.city import City
from app.models.customer import Customer
from app.models.customer_bill import CustomerBill, CustomerBillLine
from app.models.customer_order import CustomerOpenLine, CustomerOrder, CustomerOrderLine, CustomerOrderPlacement
from app.models.expense import Expense
from app.models.freight_agent import FreightAgent
from app.models.payment_mode import PaymentMode
from app.models.route import Route
from app.models.stock import StockBalance, StockLedger, StockReceipt, StockReceiptLine
from app.models.vendor import Vendor
from app.services.ap_ledger import post_bill_entry as post_ap_bill
from app.services.ar_ledger import post_bill_entry as post_ar_bill
from app.services.ar_ledger import post_payment_entry
from app.services.passwords import hash_password

log = logging.getLogger("jc.demo_seed")

DEMO_PHONE = "9999900001"
DEMO_PASSWORD = "Demo@123"


def maybe_seed() -> None:
    if os.environ.get("FLY_APP_NAME") == "jyoti-jc-api":
        return
    if not getattr(get_settings(), "demo_mode", False):
        return
    db = SessionLocal()
    try:
        if db.query(Customer.id).count():
            return
        _seed(db)
        db.commit()
        log.info("demo seed wrote sample customers, stock, bills, and payments")
    except Exception:
        db.rollback()
        log.exception("demo seed failed")
    finally:
        db.close()


def _stock(db, product: CatalogProduct, qty: int, notes: str) -> None:
    db.add(StockBalance(catalog_product_id=product.id, quantity_on_hand=qty, low_stock_threshold=300))
    db.add(StockLedger(
        catalog_product_id=product.id,
        entry_type="opening_balance",
        quantity_delta=qty,
        balance_after=qty,
        notes=notes,
    ))


def _seed(db) -> None:
    today = date.today()
    route = Route(name="Indore city", notes="Demo route")
    db.add(route)
    db.flush()
    city = City(name="Indore", route_id=route.id)
    db.add(city)
    db.flush()

    vendor = Vendor(business_name="Demo Papers", phone="9999900101", person_name="Ravi", city_id=city.id, vendor_number=1)
    db.add(vendor)
    db.flush()

    for name in ("CASH", "NC", "ICICI"):
        db.add(PaymentMode(name=name, is_active=True, sort_order=0))
    db.add(FreightAgent(name="Demo Transport", balance_due=Decimal("350.00")))
    db.flush()

    products = []
    for our_id, vendor_id, price, qty, category in (
        ("DEMO CARD 01", "V-101", Decimal("4.50"), 2000, "Cards"),
        ("DEMO ENVELOPE", "V-202", Decimal("1.25"), 5000, "Envelopes"),
        ("DEMO ALBUM", "V-303", Decimal("85.00"), 800, "Albums"),
        ("DEMO BOX", "V-404", Decimal("40.00"), 120, "Boxes"),
    ):
        product = CatalogProduct(
            our_product_id=our_id,
            vendor_id=vendor.id,
            vendor_product_id=vendor_id,
            category=category,
            year_group="2026-27",
            buying_price=(price / 2).quantize(Decimal("0.01")),
            selling_price=price,
            image_keys=[],
        )
        db.add(product)
        db.flush()
        _stock(db, product, qty, "Demo opening")
        products.append(product)

    shop = Customer(
        business_name="Meet Printing Press",
        person_name="Meet",
        phone=DEMO_PHONE,
        password_hash=hash_password(DEMO_PASSWORD),
        city_id=city.id,
        route_id=route.id,
        party_number=101,
        address="Demo lane, Indore",
        payment_type="CREDIT",
    )
    other = Customer(
        business_name="Shree Cards",
        person_name="Asha",
        phone="9999900002",
        password_hash=hash_password(DEMO_PASSWORD),
        city_id=city.id,
        route_id=route.id,
        party_number=102,
        payment_type="CASH",
    )
    db.add_all([shop, other])
    db.flush()

    card = products[0]
    open_order = CustomerOrder(customer_id=other.id, bucket="open", status="open", is_open=True)
    db.add(open_order)
    db.flush()
    placement = CustomerOrderPlacement(customer_order_id=open_order.id, status="open", placed_by_name="Demo", order_source="offline")
    db.add(placement)
    db.flush()
    db.add(CustomerOrderLine(
        placement_id=placement.id,
        catalog_product_id=card.id,
        our_product_id=card.our_product_id,
        quantity=100,
        quantity_billed=0,
        unit_price=card.selling_price,
        status="active",
    ))
    db.add(CustomerOpenLine(
        customer_id=other.id,
        catalog_product_id=card.id,
        our_product_id=card.our_product_id,
        quantity_open=100,
        quantity_billed=0,
        unit_price=card.selling_price,
        status="open",
    ))
    balance = db.query(StockBalance).filter(StockBalance.catalog_product_id == card.id).one()
    balance.quantity_on_hand = int(balance.quantity_on_hand) - 100
    db.add(StockLedger(
        catalog_product_id=card.id,
        entry_type="reserved",
        quantity_delta=-100,
        balance_after=balance.quantity_on_hand,
        reference_type="customer_placement",
        reference_id=placement.id,
        party=other.business_name,
        notes="Demo order reserved 100",
    ))

    bill = CustomerBill(
        customer_id=shop.id,
        bill_number="D101",
        subtotal_inclusive=Decimal("2250.00"),
        discount_amount=Decimal("0"),
        taxable_value=Decimal("2250.00"),
        gst_amount=Decimal("0"),
        grand_total=Decimal("2250.00"),
        created_by_type="admin",
        created_by_name="Demo",
        bill_date=today,
        transport_mode="self_pickup",
    )
    db.add(bill)
    db.flush()
    db.add(CustomerBillLine(
        bill_id=bill.id,
        catalog_product_id=card.id,
        our_product_id=card.our_product_id,
        quantity_shipped=500,
        unit_price=card.selling_price,
        line_total=Decimal("2250.00"),
        status="billed",
    ))
    post_ar_bill(
        db,
        customer_id=shop.id,
        bill_id=bill.id,
        amount=Decimal("2250.00"),
        description="Bill D101 — ₹2250.00",
        actor_type="admin",
        actor_id=None,
        actor_name="Demo",
        value_date=today,
    )
    post_payment_entry(
        db,
        customer_id=shop.id,
        amount=Decimal("1000.00"),
        payment_ref="NC",
        payment_comment="Sample NC receipt",
        description="Payment NC via NC — ₹1000.00",
        actor_type="admin",
        actor_id=None,
        actor_name="Demo",
        payment_mode="NC",
        value_date=today,
    )
    post_payment_entry(
        db,
        customer_id=shop.id,
        amount=Decimal("500.00"),
        payment_ref="CASH",
        payment_comment=None,
        description="Payment CASH via CASH — ₹500.00",
        actor_type="admin",
        actor_id=None,
        actor_name="Demo",
        payment_mode="CASH",
        value_date=today,
    )

    receipt = StockReceipt(
        vendor_id=vendor.id,
        receipt_type="vendor_order",
        bill_status="billed",
        bill_number="P-1",
        total_billed_amount=Decimal("4000.00"),
        actual_ap_amount=Decimal("4000.00"),
        received_by_type="admin",
        received_by_name="Demo",
    )
    db.add(receipt)
    db.flush()
    db.add(StockReceiptLine(
        receipt_id=receipt.id,
        catalog_product_id=products[1].id,
        our_product_id=products[1].our_product_id,
        quantity_received=2000,
        quantity_billed=2000,
        billed_amount=Decimal("4000.00"),
        buying_price=Decimal("2.00"),
    ))
    post_ap_bill(
        db,
        vendor_id=vendor.id,
        receipt_id=receipt.id,
        amount=Decimal("4000.00"),
        description="Bill P-1 — ₹4000.00",
        actor_type="admin",
        actor_id=None,
        actor_name="Demo",
        value_date=today,
    )
    db.add(Expense(
        expense_date=today,
        category="Transport",
        description="Demo parcel",
        amount=Decimal("350.00"),
        reference="DEMO",
        is_cash=True,
        created_by_name="Demo",
    ))
