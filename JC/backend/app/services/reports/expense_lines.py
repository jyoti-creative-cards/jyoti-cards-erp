from __future__ import annotations

"""One saved expense is one report row."""
from datetime import date
from decimal import Decimal

from sqlalchemy.orm import Session

from app.models.expense import Expense, ExpenseHead, ExpenseSource, ExpenseSubhead
from app.models.payment_mode import PaymentMode
from app.services.account_balance import match_account


def _money(value: Decimal) -> str:
    return format(value.quantize(Decimal("0.01")), "f")


def expense_line_report(
    db: Session,
    *,
    date_from: date | None = None,
    date_to: date | None = None,
    head_id: int | None = None,
    subhead_id: int | None = None,
    payment_mode_id: int | None = None,
    category: str = "",
    source_id: int | None = None,
) -> dict:
    heads = db.query(ExpenseHead).all()
    subs = db.query(ExpenseSubhead).all()
    modes = db.query(PaymentMode).all()
    sources = {row.id: row for row in db.query(ExpenseSource).all()}
    mode_by_id = {row.id: row for row in modes}
    head_by_id = {row.id: row for row in heads}
    sub_by_id = {row.id: row for row in subs}
    chosen_head = head_by_id.get(head_id) if head_id else None
    chosen_sub = sub_by_id.get(subhead_id) if subhead_id else None
    if subhead_id and chosen_sub is None:
        return {"items": [], "total": "0.00"}
    if head_id and chosen_head is None:
        return {"items": [], "total": "0.00"}
    if chosen_head and chosen_sub and chosen_sub.head_id != chosen_head.id:
        return {"items": [], "total": "0.00"}

    allowed_categories = None
    if chosen_sub:
        allowed_categories = {f"{head_by_id[chosen_sub.head_id].name} / {chosen_sub.name}".lower()}
    elif chosen_head:
        allowed_categories = {chosen_head.name.lower()}
        allowed_categories.update(
            f"{chosen_head.name} / {sub.name}".lower()
            for sub in subs
            if sub.head_id == chosen_head.id
        )

    label_by_category = {}
    for sub in subs:
        head = head_by_id.get(sub.head_id)
        if not head:
            continue
        label_by_category[f"{head.name} / {sub.name}".lower()] = (head.name, sub.name)
    for head in heads:
        label_by_category.setdefault(head.name.lower(), (head.name, ""))

    category_filter = (category or "").strip().lower()
    query = db.query(Expense).order_by(Expense.expense_date.asc(), Expense.id.asc())
    if date_from is not None:
        query = query.filter(Expense.expense_date >= date_from)
    if date_to is not None:
        query = query.filter(Expense.expense_date <= date_to)
    items = []
    total = Decimal("0")
    for row in query.all():
        row_category = (row.category or "").strip().lower()
        if category_filter and row_category != category_filter:
            continue
        if allowed_categories is not None and row_category not in allowed_categories:
            continue
        if source_id is not None and payment_mode_id is None and row.source_id != source_id:
            continue
        mode = None
        if row.payment_mode_id:
            mode = mode_by_id.get(row.payment_mode_id)
        elif row.source_id and sources.get(row.source_id):
            mode = match_account(sources[row.source_id].name, modes)
        if payment_mode_id and (mode is None or mode.id != payment_mode_id):
            continue
        main_name, sub_name = label_by_category.get(row_category, ("", ""))
        if not main_name and " / " in row_category:
            main_name, sub_name = row_category.split(" / ", 1)
            main_name = main_name.strip()
            sub_name = sub_name.strip()
        amount = Decimal(str(row.amount or 0))
        total += amount
        items.append({
            "date": row.expense_date.isoformat(),
            "main_category": main_name,
            "subcategory": sub_name,
            "paid_from": mode.name if mode else "",
            "note": (row.reference or "").strip(),
            "amount": _money(amount),
        })
    return {"items": items, "total": _money(total)}
