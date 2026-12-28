"""Only the customer marking prints on bills and order receipts."""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from io import BytesIO

import pytest
from pypdf import PdfReader
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db.session import Base
from app.deps import AuthContext
from app.models.bill_series import BillSeries
from app.models.catalog_product import CatalogProduct
from app.models.customer import Customer
from app.models.customer_order import CustomerOrder
from app.models.product_marking import ProductMarking
from app.models.stock import StockBalance
from app.models.vendor import Vendor
from app.routers.customer_orders import list_customer_orders
from app.routers.customer_orders.placing import (
    confirm_customer_order,
    create_offline_customer_order,
    update_customer_marking,
)
from app.schemas.customer_order import ConfirmIn, OfflineCustomerOrderIn, TileMarkIn
from app.services import doc_gen
from app.services.customer_bill_process import edit_customer_bill, get_process_lines, process_customer_bill
from app.services.customer_order_flow import confirm_received_order, create_received_placement
from app.services.customer_selling.marking import notes_for_bill

AUTH = AuthContext(actor_type="admin", actor_id=1, actor_name="Test Admin")


@pytest.fixture()
def db(monkeypatch):
    monkeypatch.setattr(doc_gen, "upload_bytes", lambda *a, **kw: None)
    monkeypatch.setattr("app.services.doc_jobs.enqueue_order_pdf", lambda *a, **kw: None)
    monkeypatch.setattr("app.services.whatsapp_notify.schedule_whatsapp", lambda *a, **kw: None)
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    session = sessionmaker(bind=engine)()
    try:
        yield session
    finally:
        session.close()
        engine.dispose()


def _setup(db):
    vendor = Vendor(business_name="V1", phone="9998887771")
    db.add(vendor)
    db.flush()
    prod = CatalogProduct(
        our_product_id="P1", vendor_id=vendor.id, vendor_product_id="VP1",
        buying_price=Decimal("10"), selling_price=Decimal("20"),
    )
    db.add(prod)
    db.flush()
    db.add(StockBalance(catalog_product_id=prod.id, quantity_on_hand=100))
    customer = Customer(business_name="Jai Siya Ram", phone="9998887772", password_hash="x")
    db.add(customer)
    series = BillSeries(name="G", prefix="G", start_num=1, end_num=999, current_num=0, is_active=True)
    db.add(series)
    db.flush()
    return customer, prod, series


def _place(db, customer, prod, note, source="app", qty=5):
    return create_received_placement(
        db, customer_id=customer.id, customer_name=customer.business_name,
        lines=[{"catalog_product_id": prod.id, "quantity": qty}],
        customer_notes=note, order_source=source,
    )


def _bill(db, customer, prod, series, **extra):
    return process_customer_bill(
        db, customer_id=customer.id, customer_name=customer.business_name,
        lines_in=[{"catalog_product_id": prod.id, "quantity_to_ship": 5}],
        overall_discount_percent=None, gst_enabled=False, gst_rate_percent=Decimal("0"),
        freight_agent_id=None, freight_charges=None, packaging_charges=None,
        additional_charges=None, bill_series_id=series.id,
        narration=extra.pop("narration", None),
        actor_type="admin", actor_id=1, actor_name="Test", transport_mode="self_pickup",
        **extra,
    )


def _pdf(db, bill) -> bytes:
    doc_gen.generate_customer_bill_document(db, bill.id)
    return bill._pdf_bytes


def _text(pdf: bytes) -> str:
    return "\n".join(page.extract_text() or "" for page in PdfReader(BytesIO(pdf)).pages)


def test_bill_prints_only_the_customer_marking(db):
    customer, prod, series = _setup(db)
    db.add(ProductMarking(
        catalog_product_id=prod.id, text="PAN PATTA CHANGE", show_to_party=True,
        starts_on=date(2020, 1, 1), ends_on=date(2099, 12, 31),
    ))
    placement = _place(db, customer, prod, "Send by Aaradhna bus")
    confirm_received_order(db, customer.id)
    bill = _bill(db, customer, prod, series, narration="STAFF HOLD", placement_ids=[placement.id])
    db.commit()
    assert bill.customer_marking == "Send by Aaradhna bus"
    text = _text(_pdf(db, bill))
    assert "Send by Aaradhna bus" in text
    assert "STAFF HOLD" not in text
    assert "PAN PATTA" not in text
    assert "Remarks" not in text


def test_hindi_customer_marking_is_drawn_on_the_bill(db):
    customer, prod, series = _setup(db)
    placement = _place(db, customer, prod, "आराधना बस बिडवाल")
    confirm_received_order(db, customer.id)
    bill = _bill(db, customer, prod, series, placement_ids=[placement.id])
    db.commit()
    pdf = _pdf(db, bill)
    fonts = PdfReader(BytesIO(pdf)).pages[0]["/Resources"]["/Font"]
    names = [str(fonts[k].get_object()["/BaseFont"]) for k in fonts]
    assert any("NotoSansDevanagari" in name for name in names)
    assert bill.totals_json["printed_narration"] == "आराधना बस बिडवाल"


def test_old_bill_reads_its_portal_order_and_rebuilds(db, monkeypatch):
    customer, prod, series = _setup(db)
    placement = _place(db, customer, prod, "Old bus note")
    confirm_received_order(db, customer.id)
    bill = _bill(db, customer, prod, series, narration="STAFF", placement_ids=[placement.id])
    bill.customer_marking = None
    bill.document_key = "old.pdf"
    bill.totals_json = {**bill.totals_json, "print_copies": 1, "header_narration": 1, "pay_qr_rev": 3, "printed_narration": "STAFF"}
    db.commit()
    monkeypatch.setattr("app.services.doc_jobs.download_bytes", lambda _key: b"%PDF-old%")
    from app.services.doc_jobs import bill_pdf_bytes

    text = _text(bill_pdf_bytes(db, bill.id))
    assert "Old bus note" in text
    assert "STAFF" not in text


def test_legacy_bill_without_source_ignores_later_notes(db):
    customer, prod, series = _setup(db)
    placement = _place(db, customer, prod, "Then note")
    placement.placed_at = datetime.now(timezone.utc) - timedelta(hours=2)
    confirm_received_order(db, customer.id)
    bill = _bill(db, customer, prod, series)
    bill.customer_marking = None
    bill.source_placement_ids = None
    later = _place(db, customer, prod, "Later note")
    later.placed_at = datetime.now(timezone.utc) + timedelta(hours=2)
    db.commit()
    assert notes_for_bill(db, bill) == ["Then note"]


def test_staff_can_set_and_clear_the_customer_marking(db):
    customer, prod, series = _setup(db)
    placement = _place(db, customer, prod, "Portal words")
    db.commit()
    update_customer_marking(customer.id, TileMarkIn(kind="customer", text="Typed by staff", stage="received"), db=db, auth=AUTH)
    rows = list_customer_orders(bucket="received", day="all", db=db, auth=AUTH)
    assert rows[0].customer_markings == ["Typed by staff"]
    confirm_received_order(db, customer.id)
    db.commit()
    ctx = get_process_lines(db, customer.id)
    assert ctx["customer_markings"] == ["Typed by staff"]
    assert ctx["customer_marking_fixed"] is True
    update_customer_marking(customer.id, TileMarkIn(kind="customer", text="", stage="open"), db=db, auth=AUTH)
    assert get_process_lines(db, customer.id)["customer_markings"] == []
    bill = _bill(db, customer, prod, series, placement_ids=[placement.id])
    db.commit()
    assert bill.customer_marking == ""
    update_customer_marking(customer.id, TileMarkIn(kind="customer", text="Bill words", bill_ids=[bill.id]), db=db, auth=AUTH)
    assert notes_for_bill(db, bill) == ["Bill words"]


def test_bill_screen_value_wins_and_edit_keeps_or_changes_it(db):
    customer, prod, series = _setup(db)
    placement = _place(db, customer, prod, "Portal words")
    confirm_received_order(db, customer.id)
    bill = _bill(db, customer, prod, series, placement_ids=[placement.id], customer_marking="From bill screen")
    db.commit()
    assert bill.customer_marking == "From bill screen"
    common = dict(
        bill_id=bill.id, lines_in=[{"catalog_product_id": prod.id, "quantity": 5}],
        overall_discount_percent=None, gst_enabled=False, gst_rate_percent=Decimal("0"),
        freight_agent_id=None, freight_charges=None, packaging_charges=None,
        additional_charges=None, narration=None, actor_type="admin", actor_id=1,
        actor_name="Test", transport_mode="self_pickup",
    )
    edit_customer_bill(db, **common)
    assert bill.customer_marking == "From bill screen"
    edit_customer_bill(db, **common, customer_marking="Changed")
    assert bill.customer_marking == "Changed"


def test_offline_order_and_confirm_carry_customer_marking(db):
    customer, prod, _series = _setup(db)
    create_offline_customer_order(
        customer.id,
        OfflineCustomerOrderIn(lines=[{"catalog_product_id": prod.id, "quantity": 2}], narration="Hold", customer_marking="By hand"),
        db=db, auth=AUTH,
    )
    rows = list_customer_orders(bucket="open", day="all", db=db, auth=AUTH)
    assert rows[0].customer_markings == ["By hand"]
    assert rows[0].marking == "Hold"
    _place(db, customer, prod, "New portal note")
    db.commit()
    confirm_customer_order(customer.id, ConfirmIn(marking="Hold"), db=db, auth=AUTH)
    order = db.query(CustomerOrder).filter(CustomerOrder.bucket == "open", CustomerOrder.is_open.is_(True)).one()
    assert order.customer_marking_override == "New portal note · By hand"


def test_order_receipt_and_portal_hide_staff_marking(db, monkeypatch):
    customer, prod, _series = _setup(db)
    placement = _place(db, customer, prod, "STAFF ONLY", source="offline")
    db.commit()
    seen = {}

    def render(**kw):
        seen.update(kw)
        return b"%PDF%"

    monkeypatch.setattr(doc_gen, "render_customer_order_pdf", render)
    doc_gen.generate_customer_order_document(db, placement.id)
    assert seen["customer_notes"] is None
    from app.routers.shop.list_order_history import list_my_orders

    rows = list_my_orders(db=db, customer=customer, status=None)
    assert rows and rows[0].customer_notes is None
