"""One expense is one report row. Filters hide the other row."""
from datetime import date
from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db.session import Base
from app.models.expense import Expense, ExpenseHead, ExpenseSource, ExpenseSubhead
from app.models.payment_mode import PaymentMode
from app.services.reports.expense_lines import expense_line_report


def _db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine)()


def _seed(db):
    cash = PaymentMode(name="Cash")
    bank = PaymentMode(name="ICICI")
    till = ExpenseSource(name="Cash Register")
    old_bank = ExpenseSource(name="ICICI")
    fuel = ExpenseHead(name="Fuel")
    kitchen = ExpenseHead(name="Kitchen")
    db.add_all([cash, bank, till, old_bank, fuel, kitchen])
    db.flush()
    activa = ExpenseSubhead(head_id=fuel.id, name="Activa refill")
    tea = ExpenseSubhead(head_id=kitchen.id, name="Tea")
    db.add_all([activa, tea])
    db.flush()
    db.add_all([
        Expense(
            expense_date=date(2026, 12, 1),
            category="fuel / activa refill",
            description="Activa refill",
            amount=Decimal("100"),
            reference="morning",
            payment_mode_id=cash.id,
            created_by_name="staff",
        ),
        Expense(
            expense_date=date(2026, 12, 2),
            category="kitchen / tea",
            description="Tea",
            amount=Decimal("25"),
            source_id=till.id,
            created_by_name="staff",
        ),
        Expense(
            expense_date=date(2026, 12, 3),
            category="kitchen / tea",
            description="Tea",
            amount=Decimal("40"),
            reference=None,
            payment_mode_id=bank.id,
            created_by_name="staff",
        ),
    ])
    db.flush()
    return cash, bank, till, old_bank, fuel, kitchen, activa, tea


def test_rows_are_oldest_first_with_the_total():
    db = _db()
    _seed(db)
    report = expense_line_report(db)
    assert [row["date"] for row in report["items"]] == ["2026-12-01", "2026-12-02", "2026-12-03"]
    assert report["items"][0]["main_category"] == "Fuel"
    assert report["items"][0]["subcategory"] == "Activa refill"
    assert report["items"][0]["paid_from"] == "Cash"
    assert report["items"][0]["note"] == "morning"
    assert report["items"][0]["amount"] == "100.00"
    assert "description" not in report["items"][0]
    assert report["items"][1]["paid_from"] == "Cash"
    assert report["items"][2]["note"] == ""
    assert report["total"] == "165.00"


def test_filters_hide_the_other_row():
    db = _db()
    cash, bank, till, _old_bank, fuel, _kitchen, activa, tea = _seed(db)
    assert len(expense_line_report(db, subhead_id=tea.id)["items"]) == 2
    assert expense_line_report(db, subhead_id=tea.id)["items"][0]["subcategory"] == "Tea"
    assert len(expense_line_report(db, head_id=fuel.id)["items"]) == 1
    assert expense_line_report(db, head_id=fuel.id)["items"][0]["main_category"] == "Fuel"
    assert len(expense_line_report(db, payment_mode_id=bank.id)["items"]) == 1
    assert expense_line_report(db, payment_mode_id=bank.id)["items"][0]["paid_from"] == "ICICI"
    day = expense_line_report(db, date_from=date(2026, 12, 3), date_to=date(2026, 12, 3))
    assert [row["date"] for row in day["items"]] == ["2026-12-03"]
    assert day["total"] == "40.00"
    mismatch = expense_line_report(db, head_id=fuel.id, subhead_id=tea.id)
    assert mismatch["items"] == []
    assert mismatch["total"] == "0.00"
    assert len(expense_line_report(db, category="Kitchen / Tea")["items"]) == 2
    assert len(expense_line_report(db, source_id=till.id)["items"]) == 1
    assert expense_line_report(db, source_id=till.id)["items"][0]["paid_from"] == "Cash"
    both = expense_line_report(db, source_id=till.id, payment_mode_id=cash.id)
    assert [row["date"] for row in both["items"]] == ["2026-12-01", "2026-12-02"]
    assert expense_line_report(db, subhead_id=activa.id, payment_mode_id=cash.id)["total"] == "100.00"
