"""Four admin date-range reports."""

from datetime import date, datetime, timezone
from decimal import Decimal
from io import BytesIO

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db.session import Base
from app.deps import AuthContext
from app.models.accounts_receivable import ArLedgerEntry
from app.models.catalog_product import CatalogProduct
from app.models.city import City
from app.models.commission_agent import CommissionAgent
from app.models.customer import Customer
from app.models.customer_bill import CustomerBill, CustomerBillLine
from app.models.stock import StockReceipt, StockReceiptLine
from app.models.vendor import Vendor
from app.routers import analytics as routes
from app.services.analytics import range_reports as rr


def _db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine)()


def _customer(db, name="Live Press", city="Dewas"):
    place = City(name=city)
    db.add(place)
    db.flush()
    row = Customer(business_name=name, phone=f"9{abs(hash(name)) % 10**9:09d}", password_hash="x", city_id=place.id)
    db.add(row)
    db.flush()
    return row


def _ar(db, customer, kind, amount, day, **extra):
    row = ArLedgerEntry(
        customer_id=customer.id, entry_type=kind, amount=Decimal(amount), description=kind,
        value_date=day, created_by_type="admin", created_by_name="Admin", **extra,
    )
    db.add(row)
    db.flush()
    return row


def _product(db, vendor, code="ITEM-1"):
    row = CatalogProduct(our_product_id=code, vendor_id=vendor.id, vendor_product_id="V-" + code)
    db.add(row)
    db.flush()
    return row


def _bill(db, customer, number, total, day, product=None, qty=5, **extra):
    bill = CustomerBill(
        customer_id=customer.id, bill_number=number, bill_date=day,
        subtotal_inclusive=Decimal(total), grand_total=Decimal(total),
        created_by_type="admin", created_by_name="Admin", **extra,
    )
    db.add(bill)
    db.flush()
    if product is not None:
        db.add(CustomerBillLine(
            bill_id=bill.id, catalog_product_id=product.id, our_product_id=product.our_product_id,
            quantity_shipped=qty, unit_price=Decimal("1"), line_total=Decimal(total),
        ))
        db.flush()
    return bill


FROM, TO = date(2026, 11, 1), date(2026, 11, 30)


def test_receipts_skip_reversed_deleted_and_out_of_range():
    db = _db()
    cust = _customer(db)
    _ar(db, cust, "payment", "-20", date(2026, 11, 5))
    gone = _ar(db, cust, "payment", "-99", date(2026, 11, 6))
    _ar(db, cust, "payment_reversal", "99", date(2026, 11, 7), reverses_entry_id=gone.id)
    _ar(db, cust, "payment", "-7", date(2026, 11, 8), deleted_at=datetime.now(timezone.utc))
    _ar(db, cust, "payment", "-5", date(2026, 12, 2))
    data = rr.receipts_report(db, from_date=FROM, to_date=TO)
    assert data["rows"] == [{"customer_name": "Live Press", "city": "Dewas", "date": "2026-11-05", "amount": "20.00"}]
    assert data["total"] == "20.00"


def test_bills_list_items_and_skip_cancelled():
    db = _db()
    cust = _customer(db)
    vendor = Vendor(business_name="Shivam Press", phone="9000000001")
    db.add(vendor)
    db.flush()
    item = _product(db, vendor)
    _bill(db, cust, "B1", "50", date(2026, 11, 10), item, 5)
    _bill(db, cust, "B2", "70", date(2026, 11, 11), item, 1, cancelled_at=datetime.now(timezone.utc))
    _bill(db, cust, "B3", "80", date(2026, 11, 12), item, 1, deleted_at=datetime.now(timezone.utc))
    data = rr.bills_report(db, from_date=FROM, to_date=TO)
    assert data["rows"] == [{
        "customer_name": "Live Press", "city": "Dewas", "bill_number": "B1",
        "items": [{"name": "ITEM-1", "quantity": 5}], "amount": "50.00", "date": "2026-11-10",
    }]
    assert data["total"] == "50.00"


def _party_setup(db):
    cust = _customer(db)
    _ar(db, cust, "opening_balance", "100", date(2026, 10, 15))
    _bill(db, cust, "B1", "50", date(2026, 11, 10))
    _ar(db, cust, "bill", "50", date(2026, 11, 10))
    _ar(db, cust, "payment", "-20", date(2026, 11, 12))
    return cust


def test_party_figures():
    db = _db()
    _party_setup(db)
    data = rr.party_report(db, q="live", from_date=FROM, to_date=TO)
    assert data["bills"] == 1
    assert data["receipts"] == 1
    assert data["opening"] == "100.00"
    assert data["closing_without_opening"] == "30.00"
    assert data["closing_with_opening"] == "130.00"
    assert data["last_payment_date"] == "2026-11-12"
    assert data["ratio"] == "0.38"


def test_party_matches_and_ratio_null():
    db = _db()
    cust = _party_setup(db)
    assert rr.party_report(db, q="nobody", from_date=FROM, to_date=TO) == {"matches": []}
    _customer(db, name="Live Cards", city="Indore")
    many = rr.party_report(db, q="LIVE", from_date=FROM, to_date=TO)
    assert [m["name"] for m in many["matches"]] == ["Live Cards", "Live Press"]
    assert "bills" not in many
    one = rr.party_report(db, customer_id=cust.id, from_date=FROM, to_date=TO)
    assert one["customer"]["name"] == "Live Press"
    _ar(db, cust, "payment", "-130", date(2026, 11, 20))
    zero = rr.party_report(db, customer_id=cust.id, from_date=FROM, to_date=TO)
    assert zero["closing_with_opening"] == "0.00"
    assert zero["ratio"] is None


def test_party_reversed_payment_not_counted_in_opening():
    db = _db()
    cust = _party_setup(db)
    old = _ar(db, cust, "payment", "-40", date(2026, 9, 1))
    _ar(db, cust, "payment_reversal", "40", date(2026, 9, 2), reverses_entry_id=old.id)
    data = rr.party_report(db, customer_id=cust.id, from_date=FROM, to_date=TO)
    assert data["opening"] == "100.00"


def test_party_skips_commission_agent_bills():
    db = _db()
    cust = _customer(db)
    agent = CommissionAgent(name="Raju Agent", phone="9000000002")
    db.add(agent)
    db.flush()
    _ar(db, cust, "opening_balance", "100", date(2026, 10, 15))
    _bill(db, cust, "B-AGENT", "500", date(2026, 11, 18), commission_agent_id=agent.id)
    data = rr.party_report(db, customer_id=cust.id, from_date=FROM, to_date=TO)
    assert data["bills"] == 0
    assert data["sales"] == "0.00"
    assert data["closing_without_opening"] == "0.00"
    assert data["closing_with_opening"] == "100.00"


def test_bills_and_party_use_created_at_when_bill_date_missing():
    db = _db()
    cust = _customer(db)
    inside = _bill(
        db,
        cust,
        "B-IN",
        "50",
        None,
        created_at=datetime(2026, 11, 9, 22, 0, tzinfo=timezone.utc),
    )
    _bill(
        db,
        cust,
        "B-OUT",
        "70",
        None,
        created_at=datetime(2026, 10, 31, 17, 0, tzinfo=timezone.utc),
    )
    _ar(db, cust, "bill", "50", date(2026, 11, 10), bill_id=inside.id)
    bills = rr.bills_report(db, from_date=FROM, to_date=TO)
    assert bills["rows"] == [{
        "customer_name": "Live Press",
        "city": "Dewas",
        "bill_number": "B-IN",
        "items": [],
        "amount": "50.00",
        "date": "2026-11-10",
    }]
    party = rr.party_report(db, customer_id=cust.id, from_date=FROM, to_date=TO)
    assert party["bills"] == 1
    assert party["sales"] == "50.00"
    assert party["closing_without_opening"] == "50.00"
    assert party["closing_with_opening"] == "50.00"


def test_purchases_group_by_vendor():
    db = _db()
    vendor = Vendor(business_name="Shivam Press", phone="9000000001")
    db.add(vendor)
    db.flush()
    item = _product(db, vendor)
    # 22:00 UTC on Nov 9 is already Nov 10 in India.
    receipt = StockReceipt(
        vendor_id=vendor.id, received_by_type="admin", received_by_name="Admin",
        received_at=datetime(2026, 11, 9, 22, 0, tzinfo=timezone.utc),
    )
    dead = StockReceipt(
        vendor_id=vendor.id, received_by_type="admin", received_by_name="Admin",
        received_at=datetime(2026, 11, 10, 5, 0, tzinfo=timezone.utc), deleted_at=datetime.now(timezone.utc),
    )
    db.add_all([receipt, dead])
    db.flush()
    db.add_all([
        StockReceiptLine(receipt_id=receipt.id, catalog_product_id=item.id, our_product_id="ITEM-1",
                         quantity_received=10, billed_amount=Decimal("0"), buying_price=Decimal("3")),
        StockReceiptLine(receipt_id=receipt.id, catalog_product_id=item.id, our_product_id="ITEM-1",
                         quantity_received=2, billed_amount=Decimal("15"), buying_price=Decimal("3")),
        StockReceiptLine(receipt_id=dead.id, catalog_product_id=item.id, our_product_id="ITEM-1",
                         quantity_received=99, billed_amount=Decimal("0"), buying_price=Decimal("3")),
    ])
    db.flush()
    data = rr.purchases_report(db, from_date=date(2026, 11, 10), to_date=date(2026, 11, 10))
    assert len(data["vendors"]) == 1
    v = data["vendors"][0]
    assert v["vendor"] == "Shivam Press"
    assert [(ln["quantity"], ln["amount"]) for ln in v["lines"]] == [(10, "30.00"), (2, "15.00")]
    assert v["vendor_total"] == "45.00"
    assert data["grand_total"] == "45.00"
    assert rr.purchases_report(db, from_date=date(2026, 11, 9), to_date=date(2026, 11, 9))["vendors"] == []


def test_pdf_and_excel_contain_customer_name():
    from openpyxl import load_workbook
    from pypdf import PdfReader

    db = _db()
    cust = _customer(db)
    _ar(db, cust, "payment", "-20", date(2026, 11, 5))
    data = rr.receipts_report(db, from_date=FROM, to_date=TO)
    pdf = rr.report_pdf("receipts", data)
    text = "".join(page.extract_text() for page in PdfReader(BytesIO(pdf)).pages)
    assert "Live Press" in text
    sheet = load_workbook(BytesIO(rr.report_xlsx("receipts", data))).active
    assert "Live Press" in [cell.value for row in sheet.iter_rows() for cell in row]
    resp = routes._xlsx("receipts", b"x")
    assert resp.headers["content-disposition"].startswith("attachment")


def test_receipts_use_created_at_when_value_date_missing():
    db = _db()
    cust = _customer(db)
    _ar(
        db,
        cust,
        "payment",
        "-20",
        None,
        created_at=datetime(2026, 11, 9, 22, 0, tzinfo=timezone.utc),
    )
    _ar(
        db,
        cust,
        "payment",
        "-7",
        None,
        created_at=datetime(2026, 10, 31, 17, 0, tzinfo=timezone.utc),
    )
    data = rr.receipts_report(db, from_date=FROM, to_date=TO)
    assert data["rows"] == [{"customer_name": "Live Press", "city": "Dewas", "date": "2026-11-10", "amount": "20.00"}]
    assert data["total"] == "20.00"


def test_staff_refused_admin_allowed():
    staff = AuthContext(actor_type="staff", actor_id=3, actor_name="Rita", permissions={"customers.read"})
    with pytest.raises(HTTPException) as err:
        routes.require_admin_only(staff)
    assert err.value.status_code == 403
    admin = AuthContext(actor_type="admin", actor_id=None, actor_name="Admin")
    assert routes.require_admin_only(admin) is admin
