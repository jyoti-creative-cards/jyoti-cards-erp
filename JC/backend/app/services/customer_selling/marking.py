"""One free-text marking on an order, plus the customer's own words."""
from __future__ import annotations

from sqlalchemy.orm import Session

from app.models.customer_order import CustomerOrder

PORTAL_SOURCES = {"app", "portal", "shop"}
MARK_MAX = 400
_SKIP = {"order placed by admin (phone)", "offline order", "order placed by admin"}


def clean_mark(value: str | None) -> str | None:
    text = " ".join((value or "").split())
    if not text or text.lower() in _SKIP:
        return None
    return text[:MARK_MAX]


def latest_typed_note(value: str | None) -> str | None:
    """Last sentence the customer typed. Older notes are joined with ; or ·."""
    latest = None
    for piece in str(value or "").replace(";", "·").split("·"):
        text = clean_mark(piece)
        if text:
            latest = text
    return latest


def latest_portal_notes(db: Session, customer_ids: list[int]) -> dict[int, str]:
    """Newest note a customer typed while placing an order, one per customer."""
    lists = portal_note_lists(db, customer_ids)
    return {cid: notes[0] for cid, notes in lists.items() if notes}


def _unique_notes(rows: list[tuple[int, str | None]]) -> dict[int, list[str]]:
    found: dict[int, list[str]] = {}
    seen: dict[int, set[str]] = {}
    for cid, notes in rows:
        cid = int(cid)
        text = clean_mark(notes)
        if not text:
            continue
        key = text.casefold()
        bag = seen.setdefault(cid, set())
        if key in bag:
            continue
        bag.add(key)
        found.setdefault(cid, []).append(text)
    return found


def portal_note_lists(db: Session, customer_ids: list[int]) -> dict[int, list[str]]:
    """Every portal note for these customers, newest first."""
    if not customer_ids:
        return {}
    from sqlalchemy import func

    from app.models.customer_order import CustomerOrderPlacement

    rows = (
        db.query(CustomerOrder.customer_id, CustomerOrderPlacement.customer_notes)
        .join(CustomerOrderPlacement, CustomerOrderPlacement.customer_order_id == CustomerOrder.id)
        .filter(
            CustomerOrder.customer_id.in_(list(customer_ids)),
            CustomerOrderPlacement.deleted_at.is_(None),
            func.lower(func.coalesce(CustomerOrderPlacement.order_source, "")).in_(tuple(PORTAL_SOURCES)),
        )
        .order_by(CustomerOrderPlacement.placed_at.desc().nulls_last(), CustomerOrderPlacement.id.desc())
        .all()
    )
    return _unique_notes([(int(cid), notes) for cid, notes in rows])


def stage_customer_notes(db: Session, customer_ids: list[int], stage: str) -> dict[int, list[str]]:
    """Portal notes on the orders that are still in this stage, newest first."""
    if not customer_ids:
        return {}
    from sqlalchemy import func

    from app.models.customer_order import CustomerOrderLine, CustomerOrderPlacement

    q = (
        db.query(CustomerOrder.customer_id, CustomerOrderPlacement.customer_notes)
        .join(CustomerOrderPlacement, CustomerOrderPlacement.customer_order_id == CustomerOrder.id)
        .join(CustomerOrderLine, CustomerOrderLine.placement_id == CustomerOrderPlacement.id)
        .filter(
            CustomerOrder.customer_id.in_(list(customer_ids)),
            CustomerOrder.is_open.is_(True),
            CustomerOrderPlacement.deleted_at.is_(None),
            CustomerOrderLine.status == "active",
            CustomerOrderLine.quantity > CustomerOrderLine.quantity_billed,
            func.lower(func.coalesce(CustomerOrderPlacement.order_source, "")).in_(tuple(PORTAL_SOURCES)),
        )
    )
    if stage == "received":
        q = q.filter(CustomerOrder.bucket == "received", CustomerOrderPlacement.status == "received")
    elif stage == "open":
        q = q.filter(
            CustomerOrder.bucket == "open",
            CustomerOrderPlacement.status.in_(("open", "received")),
        )
    else:
        return {}
    rows = q.order_by(
        CustomerOrderPlacement.placed_at.desc().nulls_last(),
        CustomerOrderPlacement.id.desc(),
    ).all()
    found = _unique_notes([(int(cid), notes) for cid, notes in rows])
    bucket = "received" if stage == "received" else "open"
    for order in (
        db.query(CustomerOrder)
        .filter(
            CustomerOrder.customer_id.in_(list(customer_ids)),
            CustomerOrder.is_open.is_(True),
            CustomerOrder.bucket == bucket,
        )
        .all()
    ):
        cid = int(order.customer_id)
        override = getattr(order, "customer_marking_override", None)
        if override is not None:
            text = clean_mark(override)
            if text:
                found[cid] = [text]
            else:
                found.pop(cid, None)
    return found


def is_portal(source: str | None) -> bool:
    return (source or "").strip().lower() in PORTAL_SOURCES


def join_notes(notes: list[str] | None) -> str:
    parts: list[str] = []
    seen: set[str] = set()
    for note in notes or []:
        text = clean_mark(note)
        if not text or text.casefold() in seen:
            continue
        seen.add(text.casefold())
        parts.append(text)
    return (clean_mark(" · ".join(parts)) or "")


def set_customer_marking(db: Session, order: CustomerOrder | None, text: str | None) -> None:
    """Staff typed the customer marking for this order. Empty clears it."""
    if order is None:
        return
    from app.models.customer_order import CustomerOrderPlacement

    order.customer_marking_override = clean_mark(text) or ""
    if order.id is not None:
        for placement in (
            db.query(CustomerOrderPlacement)
            .filter(
                CustomerOrderPlacement.customer_order_id == order.id,
                CustomerOrderPlacement.document_key.isnot(None),
            )
            .all()
        ):
            placement.document_key = None


def add_portal_note_to_override(order: CustomerOrder | None, notes: str | None) -> None:
    """A new note from the customer joins a customer marking staff already typed."""
    text = clean_mark(notes)
    if order is None or not text:
        return
    override = getattr(order, "customer_marking_override", None)
    if override is None:
        return
    current = clean_mark(override)
    if current and text.casefold() in current.casefold():
        return
    order.customer_marking_override = join_notes([text, current or ""])


def placement_customer_marking(placement, order: CustomerOrder | None) -> str | None:
    """Customer marking for one order receipt or portal row. Staff markings never show here."""
    override = getattr(order, "customer_marking_override", None) if order is not None else None
    if override is not None:
        return clean_mark(override)
    if is_portal(getattr(placement, "order_source", None)):
        return clean_mark(getattr(placement, "customer_notes", None))
    return None


def customer_marking_for_new_bill(db: Session, customer_id: int, placement_ids: list[int] | None) -> str:
    """What a new bill prints when the bill screen sent no customer marking."""
    from app.services.customer_selling.buckets import get_open_customer_order

    for bucket in ("open", "received"):
        order = get_open_customer_order(db, customer_id, bucket)
        if order is not None and getattr(order, "customer_marking_override", None) is not None:
            return clean_mark(order.customer_marking_override) or ""
    if placement_ids:
        return join_notes(notes_for_placements(db, placement_ids))
    notes = stage_customer_notes(db, [customer_id], "open").get(customer_id) or []
    notes = notes + (stage_customer_notes(db, [customer_id], "received").get(customer_id) or [])
    return join_notes(notes)


def notes_for_placements(db: Session, placement_ids: list[int]) -> list[str]:
    """Portal notes on these orders, newest first."""
    ids = [int(pid) for pid in placement_ids if pid]
    if not ids:
        return []
    from sqlalchemy import func

    from app.models.customer_order import CustomerOrderPlacement

    rows = (
        db.query(CustomerOrderPlacement.customer_notes)
        .filter(
            CustomerOrderPlacement.id.in_(ids),
            CustomerOrderPlacement.deleted_at.is_(None),
            func.lower(func.coalesce(CustomerOrderPlacement.order_source, "")).in_(tuple(PORTAL_SOURCES)),
        )
        .order_by(CustomerOrderPlacement.placed_at.desc().nulls_last(), CustomerOrderPlacement.id.desc())
        .all()
    )
    found = _unique_notes([(0, notes) for (notes,) in rows])
    return found.get(0, [])


def notes_for_bill(db: Session, bill) -> list[str]:
    """Customer marking for this bill."""
    return notes_for_bills(db, [bill]).get(int(bill.id), [])


def bill_customer_marking(db: Session, bill) -> str:
    return join_notes(notes_for_bill(db, bill))


def _utc(value):
    from datetime import timezone

    if value is None:
        return None
    return value if getattr(value, "tzinfo", None) else value.replace(tzinfo=timezone.utc)


def notes_for_bills(db: Session, bills: list) -> dict[int, list[str]]:
    """Customer marking per bill. Older bills read the portal orders they came from."""
    from datetime import timedelta

    from sqlalchemy import func

    from app.models.customer_bill import CustomerBill, CustomerBillLine
    from app.models.customer_order import CustomerOrderLine, CustomerOrderPlacement

    out: dict[int, list[str]] = {}
    sourced: dict[int, list[int]] = {}
    legacy = []
    for bill in bills:
        bid = int(bill.id)
        stored = getattr(bill, "customer_marking", None)
        if stored is not None:
            text = clean_mark(stored)
            out[bid] = [text] if text else []
            continue
        ids = getattr(bill, "source_placement_ids", None) or []
        if isinstance(ids, list) and ids:
            sourced[bid] = [int(pid) for pid in ids if pid]
        else:
            legacy.append(bill)

    if sourced:
        wanted = {pid for ids in sourced.values() for pid in ids}
        rows = (
            db.query(CustomerOrderPlacement.id, CustomerOrderPlacement.customer_notes)
            .filter(
                CustomerOrderPlacement.id.in_(list(wanted)),
                CustomerOrderPlacement.deleted_at.is_(None),
                func.lower(func.coalesce(CustomerOrderPlacement.order_source, "")).in_(tuple(PORTAL_SOURCES)),
            )
            .order_by(CustomerOrderPlacement.placed_at.desc().nulls_last(), CustomerOrderPlacement.id.desc())
            .all()
        ) if wanted else []
        for bid, ids in sourced.items():
            mine = set(ids)
            out[bid] = _unique_notes([(0, notes) for pid, notes in rows if int(pid) in mine]).get(0, [])

    if not legacy:
        return out

    customer_ids = list({int(b.customer_id) for b in legacy})
    portal = (
        db.query(
            CustomerOrder.customer_id,
            CustomerOrderPlacement.id,
            CustomerOrderPlacement.placed_at,
            CustomerOrderPlacement.customer_notes,
        )
        .join(CustomerOrderPlacement, CustomerOrderPlacement.customer_order_id == CustomerOrder.id)
        .filter(
            CustomerOrder.customer_id.in_(customer_ids),
            CustomerOrderPlacement.deleted_at.is_(None),
            CustomerOrderPlacement.status != "cancelled",
            CustomerOrderPlacement.customer_notes.isnot(None),
            func.lower(func.coalesce(CustomerOrderPlacement.order_source, "")).in_(tuple(PORTAL_SOURCES)),
        )
        .order_by(CustomerOrderPlacement.placed_at.desc().nulls_last(), CustomerOrderPlacement.id.desc())
        .all()
    )
    by_customer: dict[int, list] = {}
    for cid, pid, placed_at, notes in portal:
        if placed_at is None or not clean_mark(notes):
            continue
        by_customer.setdefault(int(cid), []).append((int(pid), _utc(placed_at), notes))

    pending = [b for b in legacy if by_customer.get(int(b.customer_id)) and getattr(b, "created_at", None)]
    for bill in legacy:
        out[int(bill.id)] = []
    if not pending:
        return out

    own_ids = [int(b.placement_id) for b in pending if getattr(b, "placement_id", None)]
    own = {
        int(p.id): p
        for p in (db.query(CustomerOrderPlacement).filter(CustomerOrderPlacement.id.in_(own_ids)).all() if own_ids else [])
    }
    pending_cids = list({int(b.customer_id) for b in pending})
    history: dict[int, list] = {}
    for cid, bid, created in (
        db.query(CustomerBill.customer_id, CustomerBill.id, CustomerBill.created_at)
        .filter(
            CustomerBill.customer_id.in_(pending_cids),
            CustomerBill.deleted_at.is_(None),
            CustomerBill.cancelled_at.is_(None),
        )
        .all()
    ):
        if created is not None:
            history.setdefault(int(cid), []).append((_utc(created), int(bid)))

    candidates: dict[int, list] = {}
    for bill in pending:
        bid = int(bill.id)
        cid = int(bill.customer_id)
        made = _utc(bill.created_at)
        mine = own.get(int(bill.placement_id)) if getattr(bill, "placement_id", None) else None
        if mine is not None and is_portal(mine.order_source) and clean_mark(mine.customer_notes):
            out[bid] = [clean_mark(mine.customer_notes)]
            continue
        start = _utc(mine.placed_at) if mine is not None else None
        if start is None or start >= made:
            earlier = [stamp for stamp, other in history.get(cid, []) if other != bid and stamp < made]
            start = max(earlier) if earlier else made - timedelta(days=14)
            start = max(start, made - timedelta(days=14))
            hits = [row for row in by_customer[cid] if start < row[1] <= made]
        else:
            hits = [row for row in by_customer[cid] if start <= row[1] <= made]
        if hits:
            candidates[bid] = hits
    if not candidates:
        return out

    bill_products: dict[int, set[int]] = {}
    for bid, pid in (
        db.query(CustomerBillLine.bill_id, CustomerBillLine.catalog_product_id)
        .filter(CustomerBillLine.bill_id.in_(list(candidates)))
        .all()
    ):
        bill_products.setdefault(int(bid), set()).add(int(pid))
    placement_ids = list({row[0] for hits in candidates.values() for row in hits})
    order_products: dict[int, set[int]] = {}
    for pid, prod in (
        db.query(CustomerOrderLine.placement_id, CustomerOrderLine.catalog_product_id)
        .filter(CustomerOrderLine.placement_id.in_(placement_ids))
        .all()
    ):
        order_products.setdefault(int(pid), set()).add(int(prod))
    for bid, hits in candidates.items():
        products = bill_products.get(bid, set())
        out[bid] = _unique_notes(
            [(0, notes) for pid, _at, notes in hits if products & order_products.get(pid, set())]
        ).get(0, [])
    return out


def stale_staff_mark(mark: str | None, placements: list[tuple]) -> bool:
    """A leftover note from an earlier day is not today's marking."""
    text = clean_mark(mark)
    if not text or not placements:
        return False
    from datetime import timezone

    from app.services.biz_date import to_ist

    days = []
    stamped = []
    for placed_at, notes in placements:
        if placed_at is None:
            continue
        stamp = placed_at if getattr(placed_at, "tzinfo", None) else placed_at.replace(tzinfo=timezone.utc)
        day = to_ist(stamp).date()
        days.append(day)
        stamped.append((day, clean_mark(notes)))
    if len(set(days)) < 2:
        return False
    newest = max(days)
    older = {note.casefold() for day, note in stamped if day < newest and note}
    return text.casefold() in older


def visible_staff_mark(db: Session, order: CustomerOrder | None, customer_notes: list[str] | None) -> str | None:
    text = staff_mark_visible(getattr(order, "marking", None) if order is not None else None, customer_notes)
    if not text or order is None:
        return text
    from app.models.customer_order import CustomerOrderPlacement

    placed = (
        db.query(CustomerOrderPlacement.placed_at, CustomerOrderPlacement.customer_notes)
        .filter(
            CustomerOrderPlacement.customer_order_id == order.id,
            CustomerOrderPlacement.deleted_at.is_(None),
        )
        .all()
    )
    if stale_staff_mark(text, placed):
        return None
    return text


def staff_mark_visible(mark: str | None, customer_notes: list[str] | None) -> str | None:
    """Staff words only. A customer note that was copied onto the marking is not staff text."""
    text = clean_mark(mark)
    if not text:
        return None
    notes = {clean_mark(note).casefold() for note in (customer_notes or []) if clean_mark(note)}
    if text.casefold() in notes:
        return None
    return text


def _merge(current: str | None, extra: str | None) -> str | None:
    left = clean_mark(current)
    right = clean_mark(extra)
    if not right:
        return left
    if not left:
        return right
    parts = {part.strip().casefold() for part in left.split("·")}
    if right.casefold() in parts:
        return left
    return f"{left} · {right}"


def note_onto_order(order: CustomerOrder | None, *, source: str | None, notes: str | None) -> None:
    """Portal words stay the customer marking. Any other note fills an empty order marking."""
    text = clean_mark(notes)
    if order is None or not text:
        return
    if (source or "").strip().lower() in PORTAL_SOURCES:
        order.customer_marking = text
        add_portal_note_to_override(order, text)
        return
    if not clean_mark(order.marking):
        order.marking = text


def set_order_marking(order: CustomerOrder | None, text: str | None) -> None:
    if order is None:
        return
    order.marking = clean_mark(text)


def carry_marks(src: CustomerOrder | None, dest: CustomerOrder | None) -> None:
    """A written marking travels onto the next stage. A blank one leaves the old words."""
    if src is None or dest is None or src is dest:
        return
    staff = clean_mark(src.marking)
    cust = clean_mark(src.customer_marking)
    if staff:
        dest.marking = staff
        dest.marking_show_to_customer = bool(getattr(src, "marking_show_to_customer", False))
    if cust:
        dest.customer_marking = cust
    override = getattr(src, "customer_marking_override", None)
    if override is not None:
        dest.customer_marking_override = override
    elif cust:
        add_portal_note_to_override(dest, cust)


def live_order_marking(db: Session, customer_id: int) -> str | None:
    """The marking still on this customer's new or confirmed order."""
    from app.services.customer_selling.buckets import get_open_customer_order

    for bucket in ("open", "received"):
        order = get_open_customer_order(db, customer_id, bucket)
        text = clean_mark(order.marking) if order is not None else None
        if text:
            return text
    return None


def resolve_pair(order: CustomerOrder | None, placement_rows: list[tuple[str | None, str | None]]) -> tuple[str | None, str | None]:
    """Staff marking, then customer marking. Old notes fill a column that is still empty."""
    staff = clean_mark(getattr(order, "marking", None))
    cust = clean_mark(getattr(order, "customer_marking", None))
    leg_staff: list[str] = []
    leg_cust: list[str] = []
    if staff is None or cust is None:
        for source, notes in placement_rows:
            text = clean_mark(notes)
            if not text:
                continue
            bucket = leg_cust if (source or "").strip().lower() in PORTAL_SOURCES else leg_staff
            if text not in bucket:
                bucket.append(text)
    if cust is None and leg_cust:
        cust = leg_cust[-1]
    if staff and cust and staff.casefold() == cust.casefold():
        cust = None
    return staff, cust


def one_mark(*values) -> str | None:
    """Every old line, joined into the single marking."""
    parts: list[str] = []
    seen: set[str] = set()
    for value in values:
        items = value if isinstance(value, (list, tuple)) else [value]
        for item in items:
            for piece in str(item or "").split("·"):
                text = clean_mark(piece)
                if not text:
                    continue
                key = text.casefold()
                if key in seen:
                    continue
                seen.add(key)
                parts.append(text)
    return " · ".join(parts) or None


def _last_piece(value: str | None) -> str | None:
    latest = None
    for piece in str(value or "").split("·"):
        text = clean_mark(piece)
        if text:
            latest = text
    return latest


def single_mark(staff: str | None, cust: str | None = None) -> str | None:
    """The latest marking only. A stored join keeps its last piece."""
    return _last_piece(staff) or _last_piece(cust)


def mark_list(staff: str | None, cust: str | None = None) -> list[str]:
    text = single_mark(staff, cust)
    return [text] if text else []


def set_live_marking(
    db: Session,
    customer_id: int,
    *,
    kind: str,
    text: str | None,
    actor: str | None = None,
    show_to_customer: bool | None = None,
    stage: str | None = None,
) -> None:
    """Write the staff sentence onto the customer's live order. Empty clears it.
    Customer notes stay on the order that the customer typed them on."""
    value = clean_mark(text)
    previous = live_order_marking(db, customer_id) if kind == "marking" else None
    buckets = [stage] if kind == "customer" and stage in {"received", "open"} else ["received", "open"]
    orders = (
        db.query(CustomerOrder)
        .filter(
            CustomerOrder.customer_id == customer_id,
            CustomerOrder.is_open.is_(True),
            CustomerOrder.bucket.in_(buckets),
        )
        .all()
    )
    if kind == "customer" and not orders:
        from fastapi import HTTPException

        from app.models.customer_order import CustomerOpenLine
        from app.services.customer_selling.buckets import get_or_create_customer_order

        waiting = (
            db.query(CustomerOpenLine.id)
            .filter(
                CustomerOpenLine.customer_id == customer_id,
                CustomerOpenLine.status == "open",
                CustomerOpenLine.quantity_open > 0,
            )
            .first()
        )
        if stage == "received" or waiting is None:
            raise HTTPException(400, "no live order for this customer")
        orders = [get_or_create_customer_order(db, customer_id, "open", "open")]
    if not orders:
        latest = (
            db.query(CustomerOrder)
            .filter(CustomerOrder.customer_id == customer_id)
            .order_by(CustomerOrder.id.desc())
            .first()
        )
        orders = [latest] if latest is not None else []
    for order in orders:
        if kind == "customer":
            set_customer_marking(db, order, value)
        else:
            order.marking = value
            if show_to_customer is not None:
                order.marking_show_to_customer = bool(show_to_customer) and bool(value)
            elif not value:
                order.marking_show_to_customer = False
    if kind == "marking":
        _follow_mark_onto_open_bills(db, customer_id, previous, value, actor, show_to_customer)


def _follow_mark_onto_open_bills(
    db: Session,
    customer_id: int,
    previous: str | None,
    value: str | None,
    actor: str | None,
    show_to_customer: bool | None = None,
) -> None:
    """A bill that still shows this marking keeps the new words until it is dispatched."""
    from app.models.customer_bill import CustomerBill
    from app.services.text_events import remember

    bills = (
        db.query(CustomerBill)
        .filter(
            CustomerBill.customer_id == customer_id,
            CustomerBill.cancelled_at.is_(None),
            CustomerBill.deleted_at.is_(None),
            CustomerBill.freight_picked_at.is_(None),
        )
        .all()
    )
    for bill in bills:
        current = clean_mark(bill.narration)
        if current and current != previous:
            continue
        bill.narration = value
        if show_to_customer is not None:
            bill.narration_show_to_customer = bool(show_to_customer) and bool(value)
        elif not value:
            bill.narration_show_to_customer = False
        remember(db, kind="bill", subject=str(bill.id), body=value or "", actor=actor)


def paint_tile_marking(db: Session, customer_id: int, text: str | None) -> None:
    """The confirmed tile reads the latest placement note. Keep that note
    equal to the marking just saved, or blank when the marking is cleared."""
    from app.models.customer_order import CustomerOrderPlacement

    value = clean_mark(text)
    for bucket, status in (("open", "open"), ("received", "received")):
        latest = (
            db.query(CustomerOrderPlacement)
            .join(CustomerOrder, CustomerOrder.id == CustomerOrderPlacement.customer_order_id)
            .filter(
                CustomerOrder.customer_id == customer_id,
                CustomerOrder.is_open.is_(True),
                CustomerOrder.bucket == bucket,
                CustomerOrderPlacement.deleted_at.is_(None),
                CustomerOrderPlacement.status == status,
            )
            .order_by(CustomerOrderPlacement.placed_at.desc(), CustomerOrderPlacement.id.desc())
            .first()
        )
        if latest is not None:
            latest.customer_notes = value
