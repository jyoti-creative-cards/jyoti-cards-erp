from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import List, Optional

from sqlalchemy import func

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, model_validator
from sqlalchemy.orm import Session, object_session

from app.db.session import get_db
from app.deps import AuthContext, require_admin, require_permission
from app.models.expense import Expense, ExpenseHead, ExpenseSource, ExpenseSubhead
from app.models.payment_mode import PaymentMode
from app.services.activity import log_from_auth
from app.services import response_cache
from app.services.document_present import present

router = APIRouter(prefix="/expenses", tags=["expenses"])


class ExpenseIn(BaseModel):
    expense_date: date
    category: str = ""
    description: Optional[str] = None
    amount: Decimal
    reference: Optional[str] = None
    head_id: Optional[int] = None
    subhead_id: Optional[int] = None
    source_id: Optional[int] = None
    payment_mode_id: Optional[int] = None


class ExpenseBatchLine(BaseModel):
    payment_mode_id: int
    subhead_id: int
    description: str
    amount: Decimal
    reference: Optional[str] = None


class ExpenseBatchSetLine(BaseModel):
    description: str
    amount: Decimal
    reference: Optional[str] = None


class ExpenseBatchSet(BaseModel):
    expense_date: date
    payment_mode_id: int
    subhead_id: int
    lines: List[ExpenseBatchSetLine]


class ExpenseBatchIn(BaseModel):
    expense_date: Optional[date] = None
    lines: Optional[List[ExpenseBatchLine]] = None
    sets: Optional[List[ExpenseBatchSet]] = None

    @model_validator(mode="after")
    def validate_shape(self) -> "ExpenseBatchIn":
        has_old = self.expense_date is not None or self.lines is not None
        has_new = self.sets is not None
        if has_old and has_new:
            raise ValueError("Use either lines or sets")
        if has_new:
            return self
        if self.expense_date is None or self.lines is None:
            raise ValueError("expense_date and lines are required")
        return self


DEFAULT_SOURCES = ("ICICI", "NC Saving Account", "Cash Register")


def ensure_expense_sources(db: Session) -> None:
    if db.query(ExpenseSource.id).count():
        return
    for name in DEFAULT_SOURCES:
        db.add(ExpenseSource(name=name))
    db.commit()


class HeadIn(BaseModel):
    name: str


def _clean_head_name(name: str) -> str:
    text = " ".join((name or "").split())
    if not text:
        raise HTTPException(400, "Enter a name")
    if "/" in text or "%" in text or "_" in text:
        raise HTTPException(400, "Name cannot contain / _ or %")
    if len(text) > 80:
        raise HTTPException(400, "Name is too long")
    return text


def _expense_source(db: Session, source_id: Optional[int], *, required: bool) -> Optional[ExpenseSource]:
    if not source_id:
        if required:
            raise HTTPException(400, "Pick where the money came from")
        return None
    row = db.get(ExpenseSource, source_id)
    if not row:
        raise HTTPException(400, "Pick where the money came from")
    return row


def resolve_expense_category(db: Session, body: ExpenseIn) -> str:
    if body.subhead_id:
        sub = db.get(ExpenseSubhead, body.subhead_id)
        head = db.get(ExpenseHead, sub.head_id) if sub else None
        if not sub or not head or (body.head_id and sub.head_id != body.head_id):
            raise HTTPException(400, "Pick a sub-head")
        return f"{head.name} / {sub.name}".lower()
    if body.head_id:
        head = db.get(ExpenseHead, body.head_id)
        if not head:
            raise HTTPException(400, "Pick a head")
        return head.name.lower()
    text = (body.category or "").strip().lower()
    if not text:
        raise HTTPException(400, "Pick a head")
    return text


def create_expenses_batch(db: Session, body: ExpenseBatchIn, actor_name: str) -> list[Expense]:
    sets = _normalize_expense_batch_sets(body)
    if not sets:
        raise HTTPException(400, "Add an expense")
    pending_rows = []
    for expense_set in sets:
        if not expense_set.lines:
            raise HTTPException(400, "Add an expense")
        mode = db.get(PaymentMode, expense_set.payment_mode_id)
        if not mode:
            raise HTTPException(400, "Pick where the money came from")
        for line in expense_set.lines:
            reference = " ".join((line.reference or "").split())
            if len(reference) > 255:
                raise HTTPException(400, "Note is too long")
            name = " ".join((line.description or "").split())
            if not name:
                raise HTTPException(400, "Enter a name")
            if line.amount is None or line.amount <= 0:
                raise HTTPException(400, "Enter a valid amount")
            category = resolve_expense_category(db, ExpenseIn(
                expense_date=expense_set.expense_date,
                amount=line.amount,
                subhead_id=expense_set.subhead_id,
                description=name,
                payment_mode_id=expense_set.payment_mode_id,
            ))
            pending_rows.append({
                "expense_date": expense_set.expense_date,
                "category": category,
                "description": name,
                "amount": line.amount,
                "reference": reference or None,
                "payment_mode_id": mode.id,
            })
    rows: list[Expense] = []
    for data in pending_rows:
        row = Expense(created_by_name=actor_name, **data)
        db.add(row)
        rows.append(row)
    db.flush()
    return rows


def _normalize_expense_batch_sets(body: ExpenseBatchIn) -> list[ExpenseBatchSet]:
    if body.sets is not None:
        return body.sets
    if body.expense_date is None or body.lines is None:
        return []
    grouped: dict[tuple[int, int], list[ExpenseBatchSetLine]] = {}
    order: list[tuple[int, int]] = []
    for line in body.lines:
        key = (line.payment_mode_id, line.subhead_id)
        if key not in grouped:
            grouped[key] = []
            order.append(key)
        grouped[key].append(ExpenseBatchSetLine(
            description=line.description,
            amount=line.amount,
            reference=line.reference,
        ))
    return [
        ExpenseBatchSet(
            expense_date=body.expense_date,
            payment_mode_id=payment_mode_id,
            subhead_id=subhead_id,
            lines=grouped[(payment_mode_id, subhead_id)],
        )
        for payment_mode_id, subhead_id in order
    ]


def ensure_transport_head(db: Session) -> ExpenseHead:
    """Bill transport is filed under this head. Keep it on the expense list."""
    row = db.query(ExpenseHead).filter(func.lower(ExpenseHead.name) == "transport").first()
    if row:
        return row
    row = ExpenseHead(name="Transport")
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def expense_head_tree(db: Session) -> list[dict]:
    heads = db.query(ExpenseHead).order_by(ExpenseHead.name.asc(), ExpenseHead.id.asc()).all()
    subs = db.query(ExpenseSubhead).order_by(ExpenseSubhead.name.asc(), ExpenseSubhead.id.asc()).all()
    grouped = (
        db.query(Expense.category, func.count(Expense.id), func.coalesce(func.sum(Expense.amount), 0))
        .group_by(Expense.category)
        .all()
    )
    by_cat = {(c or "").lower(): (int(n), Decimal(str(total))) for c, n, total in grouped}
    out = []
    for head in heads:
        own_n, own_amt = by_cat.get(head.name.lower(), (0, Decimal("0")))
        count = own_n
        total = own_amt
        sub_rows = []
        for sub in subs:
            if sub.head_id != head.id:
                continue
            key = f"{head.name} / {sub.name}".lower()
            n, amt = by_cat.get(key, (0, Decimal("0")))
            count += n
            total += amt
            sub_rows.append({
                "id": sub.id,
                "name": sub.name,
                "category": key,
                "count": n,
                "total": format(amt, "f"),
            })
        out.append({
            "id": head.id,
            "name": head.name,
            "count": count,
            "total": format(total, "f"),
            "subheads": sub_rows,
        })
    return out


class ExpensePublic(BaseModel):
    id: int
    expense_date: date
    category: str
    description: Optional[str] = None
    amount: str
    reference: Optional[str] = None
    freight_agent_id: Optional[int] = None
    addon_product_id: Optional[int] = None
    is_cash: bool = True
    source_id: Optional[int] = None
    payment_mode_id: Optional[int] = None
    source_name: Optional[str] = None
    created_by_name: str
    display_date: Optional[date] = None
    display_name: Optional[str] = None
    status: Optional[str] = None

    @classmethod
    def from_row(cls, row: Expense) -> "ExpensePublic":
        db = object_session(row)
        view = present(db, "expense", row) if db is not None else {}
        source = db.get(ExpenseSource, row.source_id) if db is not None and row.source_id else None
        mode = db.get(PaymentMode, row.payment_mode_id) if db is not None and row.payment_mode_id else None
        if mode is None and source is not None and db is not None:
            from app.services.account_balance import match_account
            modes = db.info.get("_payment_modes")
            if modes is None:
                modes = db.query(PaymentMode).all()
                db.info["_payment_modes"] = modes
            mode = match_account(source.name, modes)
        return cls(
            id=row.id,
            expense_date=row.expense_date,
            category=row.category,
            description=row.description,
            amount=format(row.amount, "f"),
            reference=row.reference,
            freight_agent_id=row.freight_agent_id,
            addon_product_id=row.addon_product_id,
            is_cash=True if row.is_cash is None else bool(row.is_cash),
            source_id=row.source_id,
            payment_mode_id=row.payment_mode_id,
            source_name=mode.name if mode else (source.name if source else None),
            created_by_name=row.created_by_name,
            display_date=view.get("display_date") or row.expense_date,
            display_name=view.get("display_name") or row.category,
            status=view.get("status") or "open",
        )


@router.get("/sources")
def list_expense_sources(
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("finance.write")),
):
    ensure_expense_sources(db)
    rows = db.query(ExpenseSource).order_by(ExpenseSource.name.asc(), ExpenseSource.id.asc()).all()
    return [{"id": row.id, "name": row.name} for row in rows]


@router.post("/sources", status_code=201)
def create_expense_source(
    body: HeadIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("finance.write")),
):
    name = _clean_head_name(body.name)
    taken = db.query(ExpenseSource).filter(func.lower(ExpenseSource.name) == name.lower()).first()
    if taken:
        raise HTTPException(400, "That source already exists")
    row = ExpenseSource(name=name)
    db.add(row)
    db.flush()
    log_from_auth(db, auth, action="create", entity_type="expense_source", entity_id=row.id, entity_label=name)
    db.commit()
    db.refresh(row)
    return {"id": row.id, "name": row.name}


@router.patch("/sources/{source_id}")
def rename_expense_source(
    source_id: int,
    body: HeadIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("finance.write")),
):
    row = db.get(ExpenseSource, source_id)
    if not row:
        raise HTTPException(404, "source not found")
    name = _clean_head_name(body.name)
    taken = db.query(ExpenseSource).filter(
        func.lower(ExpenseSource.name) == name.lower(), ExpenseSource.id != row.id,
    ).first()
    if taken:
        raise HTTPException(400, "That source already exists")
    row.name = name
    log_from_auth(db, auth, action="edit", entity_type="expense_source", entity_id=row.id, entity_label=name)
    db.commit()
    return {"id": row.id, "name": row.name}


@router.delete("/sources/{source_id}", status_code=204)
def delete_expense_source(
    source_id: int,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("finance.write")),
):
    row = db.get(ExpenseSource, source_id)
    if not row:
        raise HTTPException(404, "source not found")
    used = db.query(Expense.id).filter(Expense.source_id == row.id).first()
    if used:
        raise HTTPException(400, "This source is used on an expense. Rename it, or leave it.")
    log_from_auth(db, auth, action="delete", entity_type="expense_source", entity_id=row.id, entity_label=row.name)
    db.delete(row)
    db.commit()


@router.get("/heads")
def list_expense_heads(
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("finance.write")),
):
    ensure_transport_head(db)
    return expense_head_tree(db)


@router.post("/heads", status_code=201)
def create_expense_head(
    body: HeadIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    name = _clean_head_name(body.name)
    taken = db.query(ExpenseHead).filter(func.lower(ExpenseHead.name) == name.lower()).first()
    if taken:
        raise HTTPException(400, "That head already exists")
    row = ExpenseHead(name=name)
    db.add(row)
    db.flush()
    log_from_auth(db, auth, action="create", entity_type="expense_head", entity_id=row.id, entity_label=name)
    db.commit()
    db.refresh(row)
    return {"id": row.id, "name": row.name}


@router.post("/heads/{head_id}/subheads", status_code=201)
def create_expense_subhead(
    head_id: int,
    body: HeadIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    head = db.get(ExpenseHead, head_id)
    if not head:
        raise HTTPException(404, "head not found")
    name = _clean_head_name(body.name)
    taken = (
        db.query(ExpenseSubhead)
        .filter(ExpenseSubhead.head_id == head.id, func.lower(ExpenseSubhead.name) == name.lower())
        .first()
    )
    if taken:
        raise HTTPException(400, "That sub-head already exists")
    row = ExpenseSubhead(head_id=head.id, name=name)
    db.add(row)
    db.flush()
    log_from_auth(
        db, auth, action="create", entity_type="expense_subhead", entity_id=row.id,
        entity_label=f"{head.name} / {name}",
    )
    db.commit()
    db.refresh(row)
    return {"id": row.id, "name": row.name, "category": f"{head.name} / {row.name}".lower()}


@router.patch("/heads/{head_id}/subheads/{sub_id}")
def rename_expense_subhead(
    head_id: int,
    sub_id: int,
    body: HeadIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    head = db.get(ExpenseHead, head_id)
    row = db.get(ExpenseSubhead, sub_id)
    if not head or not row or row.head_id != head.id:
        raise HTTPException(404, "sub-head not found")
    name = _clean_head_name(body.name)
    taken = (
        db.query(ExpenseSubhead)
        .filter(
            ExpenseSubhead.head_id == head.id,
            ExpenseSubhead.id != row.id,
            func.lower(ExpenseSubhead.name) == name.lower(),
        )
        .first()
    )
    if taken:
        raise HTTPException(400, "That sub-head already exists")
    old_category = f"{head.name} / {row.name}".lower()
    row.name = name
    new_category = f"{head.name} / {name}".lower()
    if old_category != new_category:
        db.query(Expense).filter(Expense.category == old_category).update(
            {Expense.category: new_category}, synchronize_session=False
        )
    log_from_auth(
        db, auth, action="update", entity_type="expense_subhead", entity_id=row.id,
        entity_label=f"{head.name} / {name}",
    )
    db.commit()
    return {"id": row.id, "name": row.name, "category": new_category}


@router.get("", response_model=List[ExpensePublic])
def list_expenses(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    category: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    # Was require_admin while create_expense (below) only needs finance.write —
    # a finance.write-only staffer could add an expense but not see the list
    # that immediately renders after (finance.js loadExpenses), a hard 403.
    auth: AuthContext = Depends(require_permission("finance.write")),
):
    q = db.query(Expense)
    if from_date:
        q = q.filter(Expense.expense_date >= from_date)
    if to_date:
        q = q.filter(Expense.expense_date <= to_date)
    if category:
        q = q.filter(Expense.category == category.lower())
    rows = q.order_by(Expense.expense_date.desc(), Expense.id.desc()).limit(500).all()
    return [ExpensePublic.from_row(r) for r in rows]


@router.post("", response_model=ExpensePublic, status_code=201)
def create_expense(
    body: ExpenseIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("finance.write")),
):
    category = resolve_expense_category(db, body)
    mode = db.get(PaymentMode, body.payment_mode_id) if body.payment_mode_id else None
    source = None
    if mode is None and body.source_id:
        source = _expense_source(db, body.source_id, required=True)
    if mode is None and source is None:
        raise HTTPException(400, "Pick where the money came from")
    row = Expense(
        expense_date=body.expense_date,
        category=category,
        description=(body.description or "").strip() or None,
        amount=body.amount,
        reference=(body.reference or "").strip() or None,
        source_id=source.id if source else None,
        payment_mode_id=mode.id if mode else None,
        created_by_name=auth.actor_name,
    )
    db.add(row)
    log_from_auth(
        db,
        auth,
        action="create",
        entity_type="expense",
        entity_id=row.id,
        entity_label=row.category,
        detail=f"₹{row.amount}",
    )
    db.commit()
    db.refresh(row)
    return ExpensePublic.from_row(row)


@router.post("/batch", response_model=List[ExpensePublic], status_code=201)
def batch_create_expenses(
    body: ExpenseBatchIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("finance.write")),
):
    rows = create_expenses_batch(db, body, auth.actor_name)
    for row in rows:
        log_from_auth(
            db,
            auth,
            action="create",
            entity_type="expense",
            entity_id=row.id,
            entity_label=row.category,
            detail=f"₹{row.amount}",
        )
    db.commit()
    for row in rows:
        db.refresh(row)
    return [ExpensePublic.from_row(r) for r in rows]


@router.patch("/{expense_id}", response_model=ExpensePublic)
def patch_expense(
    expense_id: int,
    body: ExpenseIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("finance.write")),
):
    row = db.get(Expense, expense_id)
    if not row:
        raise HTTPException(404, "expense not found")
    if row.is_cash is False:
        raise HTTPException(400, "This cost comes from a stock journal. Void the journal to change it.")
    row.expense_date = body.expense_date
    row.category = resolve_expense_category(db, body)
    row.description = (body.description or "").strip() or None
    row.amount = body.amount
    row.reference = (body.reference or "").strip() or None
    if body.payment_mode_id:
        mode = db.get(PaymentMode, body.payment_mode_id)
        if not mode:
            raise HTTPException(400, "Pick where the money came from")
        row.payment_mode_id = mode.id
    elif body.source_id:
        row.source_id = _expense_source(db, body.source_id, required=True).id
    log_from_auth(
        db,
        auth,
        action="edit",
        entity_type="expense",
        entity_id=row.id,
        entity_label=row.category,
        detail=f"₹{row.amount}",
    )
    db.commit()
    db.refresh(row)
    response_cache.invalidate("ledger")
    return ExpensePublic.from_row(row)


@router.delete("/{expense_id}", status_code=204)
def delete_expense(
    expense_id: int,
    db: Session = Depends(get_db),
    # Expense is hard-delete only (no deleted_at / recycle-bin recovery), and the
    # accountant/finance.write-only role is explicitly meant to be entry-only with no
    # delete capability. finance.write alone let that role permanently destroy an
    # expense via a direct API call even though the UI never renders a Delete button
    # for them (they're routed to the button-less showQuickEntry() screen) — matches
    # this app's "void/purge is admin-only regardless of staff permissions" rule.
    auth: AuthContext = Depends(require_admin),
):
    row = db.get(Expense, expense_id)
    if not row:
        raise HTTPException(404, "expense not found")
    if row.is_cash is False:
        raise HTTPException(400, "This cost comes from a stock journal. Void the journal to remove it.")
    if row.freight_agent_id:
        raise HTTPException(400, "cannot delete freight-linked expense")
    if row.addon_product_id:
        raise HTTPException(400, "cannot delete add-on stock expense — adjust the add-on's stock ledger instead")
    log_from_auth(
        db,
        auth,
        action="delete",
        entity_type="expense",
        entity_id=row.id,
        entity_label=row.category,
        detail=f"₹{row.amount}",
    )
    db.delete(row)
    db.commit()
