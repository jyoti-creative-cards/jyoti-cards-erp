"""A product marking reaches the customer portal only when show to party is on."""

from datetime import date
from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db.session import Base
from app.models.catalog_product import CatalogProduct
from app.models.product_marking import ProductMarking
from app.models.vendor import Vendor
from app.services.product_markings import active_party_flag, list_assignments, party_shop_marking


def test_on_product_is_not_the_same_as_show_to_customer():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    db = sessionmaker(bind=engine)()
    vendor = Vendor(business_name="V", phone="9000001056")
    db.add(vendor)
    db.flush()
    product = CatalogProduct(
        our_product_id="1056 PATRIKA", vendor_id=vendor.id, vendor_product_id="1056",
        buying_price=Decimal("1"), selling_price=Decimal("2"),
    )
    db.add(product)
    db.flush()
    db.add(ProductMarking(
        catalog_product_id=product.id, text="keep aside", show_to_party=False,
        starts_on=date(2026, 1, 1), ends_on=date(2099, 12, 31),
    ))
    db.commit()
    row = list_assignments(db, q="1056")[0]
    assert row["active"] is True
    assert row["show_to_party"] is False
    assert active_party_flag(db, product.id)["show_to_party"] is False
    assert party_shop_marking(db, product.id) is None
    db.query(ProductMarking).filter(ProductMarking.catalog_product_id == product.id).update({"show_to_party": True})
    db.commit()
    assert party_shop_marking(db, product.id) == "keep aside"
    db.close()
