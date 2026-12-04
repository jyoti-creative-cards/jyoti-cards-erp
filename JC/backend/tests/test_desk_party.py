"""Jeevan and Sudhir can read one party's balance and statement. Others cannot."""

from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db.session import Base
from app.models.accounts_receivable import ArLedgerEntry
from app.models.city import City
from app.models.customer import Customer
from app.services.biz_date import ist_day_bounds_utc
from app.services.desk_party import desk_may_see_party, party_statement


def _db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine)()


def test_only_jeevan_and_sudhir_may_open_a_party():
    assert desk_may_see_party("Jeevan") is True
    assert desk_may_see_party(" sudhir ") is True
    assert desk_may_see_party("nc") is False
    assert desk_may_see_party("anmol") is False
    assert desk_may_see_party("") is False


def test_statement_is_date_order_with_sales_and_receipts():
    db = _db()
    city = City(name="Dewas")
    db.add(city)
    db.flush()
    party = Customer(business_name="Live Press", phone="9000000099", password_hash="x", city_id=city.id)
    db.add(party)
    db.flush()
    opening_day = date(2026, 6, 30)
    receipt_day = date(2026, 11, 23)
    bill_day = date(2026, 12, 1)
    db.add_all([
        ArLedgerEntry(
            customer_id=party.id, entry_type="opening_balance", amount=Decimal("100.00"),
            description="Opening", created_by_type="admin", created_by_name="Admin",
            value_date=opening_day, created_at=ist_day_bounds_utc(opening_day)[0],
        ),
        ArLedgerEntry(
            customer_id=party.id, entry_type="bill", amount=Decimal("50.00"),
            description="Bill", created_by_type="admin", created_by_name="Admin",
            value_date=bill_day, created_at=ist_day_bounds_utc(bill_day)[0] + timedelta(hours=2),
        ),
        ArLedgerEntry(
            customer_id=party.id, entry_type="payment", amount=Decimal("-30.00"),
            description="Cash", created_by_type="admin", created_by_name="Admin",
            value_date=receipt_day, created_at=ist_day_bounds_utc(bill_day)[0] + timedelta(hours=5),
        ),
    ])
    db.flush()

    body = party_statement(db, party.id)
    assert body["outstanding"] == "120.00"
    assert [row["date"] for row in body["entries"]] == ["2026-06-30", "2026-11-23", "2026-12-01"]
    assert body["entries"][1]["receipt"] == "30.00"
    assert body["entries"][1]["balance"] == "70.00"
    assert body["entries"][2]["sales"] == "50.00"
    assert body["entries"][2]["balance"] == "120.00"
    assert party_statement(db, 999) is None
