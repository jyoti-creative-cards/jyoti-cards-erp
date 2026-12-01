"""Many expenses save together on the chosen date, or not at all."""
from datetime import date
from decimal import Decimal

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db.session import Base
from app.models.expense import Expense, ExpenseHead, ExpenseSubhead
from app.models.payment_mode import PaymentMode
from app.routers.expenses import ExpenseBatchIn, ExpenseBatchLine, create_expenses_batch
from app.services.reports.daybook import daybook


def _db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine)()


def _seed(db):
    source = PaymentMode(name="Cash")
    head = ExpenseHead(name="Kitchen")
    db.add_all([source, head])
    db.flush()
    sub = ExpenseSubhead(head_id=head.id, name="Tea")
    db.add(sub)
    db.flush()
    return source, sub


def test_batch_stores_the_chosen_date_and_the_day_book_uses_it():
    db = _db()
    source, sub = _seed(db)
    rows = create_expenses_batch(db, ExpenseBatchIn(
        expense_date=date(2026, 1, 15),
        lines=[
            ExpenseBatchLine(payment_mode_id=source.id, subhead_id=sub.id, description="Milk", amount=Decimal("40"), reference="morning"),
            ExpenseBatchLine(payment_mode_id=source.id, subhead_id=sub.id, description="Sugar", amount=Decimal("10")),
        ],
    ), "Anita")
    db.commit()
    assert [r.expense_date for r in rows] == [date(2026, 1, 15), date(2026, 1, 15)]
    assert rows[0].description == "Milk"
    assert rows[0].reference == "morning"
    assert rows[0].category == "kitchen / tea"
    assert rows[0].payment_mode_id == source.id
    assert rows[1].reference is None
    book = daybook(db, from_date=date(2026, 1, 15), to_date=date(2026, 1, 15))
    labels = [r["label"] for r in book["entries"] if r["kind"] == "expense"]
    assert set(labels) == {"Milk", "Sugar"}
    assert all(r["at"] == "2026-01-15" for r in book["entries"] if r["kind"] == "expense")
    db.close()


def test_one_bad_row_saves_nothing():
    db = _db()
    source, sub = _seed(db)
    with pytest.raises(HTTPException):
        create_expenses_batch(db, ExpenseBatchIn(
            expense_date=date(2026, 1, 15),
            lines=[
                ExpenseBatchLine(payment_mode_id=source.id, subhead_id=sub.id, description="Milk", amount=Decimal("40")),
                ExpenseBatchLine(payment_mode_id=source.id, subhead_id=sub.id, description="Sugar", amount=Decimal("0")),
            ],
        ), "Anita")
    db.rollback()
    assert db.query(Expense).count() == 0
    db.close()

def test_note_longer_than_255_is_rejected_before_any_row_is_written():
    db = _db()
    source, sub = _seed(db)
    with pytest.raises(HTTPException) as exc:
        create_expenses_batch(db, ExpenseBatchIn(
            expense_date=date(2026, 1, 15),
            lines=[
                ExpenseBatchLine(payment_mode_id=source.id, subhead_id=sub.id, description="Milk", amount=Decimal("40")),
                ExpenseBatchLine(payment_mode_id=source.id, subhead_id=sub.id, description="Sugar", amount=Decimal("10"), reference="x" * 256),
            ],
        ), "tester")
    assert exc.value.status_code == 400
    assert exc.value.detail == "Note is too long"
    assert db.query(Expense).count() == 0


def test_each_set_uses_its_own_date_and_account_and_one_bad_line_saves_nothing():
    db = _db()
    cash, sub = _seed(db)
    bank = PaymentMode(name="Bank")
    db.add(bank)
    db.flush()
    body = ExpenseBatchIn.model_validate({
        "sets": [
            {
                "expense_date": "2026-01-15",
                "payment_mode_id": cash.id,
                "subhead_id": sub.id,
                "lines": [{"description": "Milk", "amount": "40", "reference": "morning"}],
            },
            {
                "expense_date": "2026-01-16",
                "payment_mode_id": bank.id,
                "subhead_id": sub.id,
                "lines": [{"description": "Sugar", "amount": "10"}],
            },
        ],
    })
    rows = create_expenses_batch(db, body, "Anita")
    db.commit()
    saved = db.query(Expense).order_by(Expense.id.asc()).all()
    assert [(row.expense_date, row.payment_mode_id) for row in saved] == [
        (date(2026, 1, 15), cash.id),
        (date(2026, 1, 16), bank.id),
    ]
    assert rows[0].reference == "morning"
    db.close()

    db = _db()
    cash, sub = _seed(db)
    bank = PaymentMode(name="Bank")
    db.add(bank)
    db.flush()
    bad_body = ExpenseBatchIn.model_validate({
        "sets": [
            {
                "expense_date": "2026-01-15",
                "payment_mode_id": cash.id,
                "subhead_id": sub.id,
                "lines": [{"description": "Milk", "amount": "40"}],
            },
            {
                "expense_date": "2026-01-16",
                "payment_mode_id": bank.id,
                "subhead_id": sub.id,
                "lines": [{"description": "Sugar", "amount": "0"}],
            },
        ],
    })
    with pytest.raises(HTTPException) as exc:
        create_expenses_batch(db, bad_body, "Anita")
    assert exc.value.status_code == 400
    assert exc.value.detail == "Enter a valid amount"
    db.rollback()
    assert db.query(Expense).count() == 0
    db.close()
