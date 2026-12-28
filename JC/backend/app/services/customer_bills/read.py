from __future__ import annotations
"""Split from app/services/customer_bill_process.py."""

from datetime import datetime, timezone
from decimal import Decimal
from typing import Optional

from fastapi import HTTPException
from sqlalchemy.orm.attributes import flag_modified
from sqlalchemy.orm import Session

from app.models.catalog_product import CatalogProduct
from app.models.customer import Customer
from app.models.customer_bill import CustomerBill, CustomerBillLine
from app.models.customer_order import CustomerOpenLine, CustomerOrder, CustomerOrderLine, CustomerOrderPlacement
from app.models.stock import StockBalance
from app.models.freight_agent import FreightAgent
from app.services.ar_ledger import post_bill_entry, update_bill_ledger_amount
from app.services.bill_series_alloc import allocate_bill_number, resolve_bill_number
from app.services.catalog_addons import billing_addons_for_products
from app.services.credit_limit import assert_credit_allows_bill, credit_status
from app.services.customer_bill_math import assert_discount_xor, compute_bill_totals
from app.services.document_present import freeze_card
from app.services import response_cache
from app.services.transport_mode import normalize_transport, stamp_transport_on_totals
from app.services.customer_order_flow import (
    _get_or_create_open_line,
    close_received_order_if_fully_billed,
    get_or_create_customer_order,
    reserve_stock,
    restore_stock,
)
from app.services.stock_receipt import add_stock


def get_process_lines(db: Session, customer_id: int) -> dict:
    rows = (
        db.query(CustomerOpenLine)
        .filter(CustomerOpenLine.customer_id == customer_id, CustomerOpenLine.status == "open", CustomerOpenLine.quantity_open > 0)
        .order_by(CustomerOpenLine.id.asc())
        .all()
    )
    product_ids = [row.catalog_product_id for row in rows]
    bal_map: dict[int, int] = {}
    if product_ids:
        for bal in db.query(StockBalance).filter(StockBalance.catalog_product_id.in_(product_ids)).all():
            bal_map[int(bal.catalog_product_id)] = int(bal.quantity_on_hand or 0)
    addon_map = billing_addons_for_products(db, customer_id, product_ids) if product_ids else {}
    from app.services.document_present import live_product_names
    names = live_product_names(db, product_ids)

    out = []
    for row in rows:
        out.append(
            {
                "open_line_id": row.id,
                "catalog_product_id": row.catalog_product_id,
                "our_product_id": names.get(int(row.catalog_product_id)) or row.our_product_id,
                "unit_price": format(row.unit_price, "f"),
                "quantity_placed": row.quantity_received,
                "quantity_open": row.quantity_open,
                "quantity_billed": row.quantity_billed,
                "quantity_on_hand": bal_map.get(row.catalog_product_id, 0),
                "addons": addon_map.get(int(row.catalog_product_id), []),
            }
        )
    orders = billable_orders(db, customer_id)
    from app.models.customer_order import CustomerOrder, CustomerOrderPlacement
    from app.services.customer_selling.marking import _last_piece, resolve_pair, single_mark

    live = (
        db.query(CustomerOrder)
        .filter(
            CustomerOrder.customer_id == customer_id,
            CustomerOrder.is_open.is_(True),
            CustomerOrder.bucket.in_(["open", "received"]),
        )
        .all()
    )
    chosen = next((row for row in live if row.bucket == "open"), live[0] if live else None)
    staff, cust = (None, None)
    if chosen is not None:
        notes = (
            db.query(CustomerOrderPlacement.order_source, CustomerOrderPlacement.customer_notes)
            .filter(
                CustomerOrderPlacement.customer_order_id == chosen.id,
                CustomerOrderPlacement.deleted_at.is_(None),
            )
            .all()
        )
        staff, cust = resolve_pair(chosen, [(source, note) for source, note in notes])
    repeat = single_mark(staff, cust) or ""
    from app.services.customer_selling.marking import clean_mark, staff_mark_visible, stale_staff_mark

    notes = []
    seen = set()
    for order in reversed(orders):
        source = str(order.get("order_source") or "").strip().lower()
        if source not in {"app", "portal", "shop"}:
            continue
        text = clean_mark(order.get("customer_notes"))
        if not text or text.casefold() in seen:
            continue
        seen.add(text.casefold())
        notes.append(text)
    fixed = next(
        (row for row in sorted(live, key=lambda r: r.bucket != "open") if row.customer_marking_override is not None),
        None,
    )
    if fixed is not None:
        text = clean_mark(fixed.customer_marking_override)
        notes = [text] if text else []
    staff = staff_mark_visible(clean_mark(chosen.marking) if chosen is not None else None, notes)
    if staff and chosen is not None:
        placed = (
            db.query(CustomerOrderPlacement.placed_at, CustomerOrderPlacement.customer_notes)
            .filter(
                CustomerOrderPlacement.customer_order_id == chosen.id,
                CustomerOrderPlacement.deleted_at.is_(None),
            )
            .all()
        )
        if stale_staff_mark(staff, placed):
            staff = None
    repeat = staff or ""
    show = bool(getattr(chosen, "marking_show_to_customer", False)) and bool(staff)
    return {
        "lines": out,
        "orders": orders,
        "default_narration": staff or "",
        "latest_marking": staff or "",
        "customer_marking": notes[0] if notes else "",
        "customer_markings": notes,
        "customer_marking_fixed": fixed is not None,
        "marking_show_to_customer": show,
        "credit": credit_status(db, customer_id),
    }


def _visible_note(value: str | None) -> str | None:
    from app.services.customer_selling.marking import clean_mark

    return clean_mark(value)


def billable_orders(db: Session, customer_id: int) -> list[dict]:
    """Confirmed orders that still have quantity to bill.

    Older bills sometimes reduced the open tally without marking the order line
    billed. Those already-billed orders must not come back as selected rows.
    Anything above the quantity still open is treated as already billed, oldest
    order first. A hold note stays on the orders that are still open.
    """
    orders = (
        db.query(CustomerOrder)
        .filter(
            CustomerOrder.customer_id == customer_id,
            CustomerOrder.is_open.is_(True),
            CustomerOrder.bucket.in_(["open", "received"]),
        )
        .all()
    )
    if not orders:
        return []
    placements = (
        db.query(CustomerOrderPlacement)
        .filter(
            CustomerOrderPlacement.customer_order_id.in_([o.id for o in orders]),
            CustomerOrderPlacement.deleted_at.is_(None),
            CustomerOrderPlacement.status.in_(["open", "received"]),
        )
        .order_by(CustomerOrderPlacement.placed_at.asc(), CustomerOrderPlacement.id.asc())
        .all()
    )
    if not placements:
        return []
    lines = (
        db.query(CustomerOrderLine)
        .filter(
            CustomerOrderLine.placement_id.in_([p.id for p in placements]),
            CustomerOrderLine.status == "active",
        )
        .order_by(CustomerOrderLine.id.asc())
        .all()
    )
    product_ids = [int(ln.catalog_product_id) for ln in lines]
    bal_map: dict[int, int] = {}
    if product_ids:
        from app.models.stock import StockBalance
        for bal in db.query(StockBalance).filter(StockBalance.catalog_product_id.in_(product_ids)).all():
            bal_map[int(bal.catalog_product_id)] = int(bal.quantity_on_hand or 0)
    by_placement: dict[int, list] = {}
    for ln in lines:
        left = int(ln.quantity) - int(ln.quantity_billed or 0)
        if left <= 0:
            continue
        by_placement.setdefault(int(ln.placement_id), []).append(
            {
                "catalog_product_id": int(ln.catalog_product_id),
                "our_product_id": ln.our_product_id,
                "quantity": left,
                "unit_price": format(ln.unit_price, "f"),
                "quantity_on_hand": bal_map.get(int(ln.catalog_product_id), 0),
            }
        )
    room = {
        int(row.catalog_product_id): int(row.quantity_open or 0)
        for row in db.query(CustomerOpenLine).filter(
            CustomerOpenLine.customer_id == customer_id,
            CustomerOpenLine.status == "open",
            CustomerOpenLine.quantity_open > 0,
        ).all()
    }
    still_open = {int(cid): int(qty) for cid, qty in room.items()}
    for placement in placements:
        for row in by_placement.get(int(placement.id)) or []:
            cid = int(row["catalog_product_id"])
            still_open[cid] = still_open.get(cid, 0) - int(row["quantity"])
    # Negative means the order lines claim more unbilled qty than is still open.
    hide_left = {cid: -qty for cid, qty in still_open.items() if qty < 0}
    out = []
    for placement in placements:
        shown = []
        for row in by_placement.get(int(placement.id)) or []:
            cid = int(row["catalog_product_id"])
            qty = int(row["quantity"])
            hide = min(qty, int(hide_left.get(cid) or 0))
            if hide:
                hide_left[cid] = int(hide_left.get(cid) or 0) - hide
            keep = qty - hide
            if keep <= 0:
                continue
            shown.append({**row, "quantity": keep})
        if not shown:
            continue
        out.append(
            {
                "placement_id": int(placement.id),
                "placed_at": placement.placed_at,
                "order_source": placement.order_source,
                "placed_by_name": placement.placed_by_name,
                "customer_notes": _visible_note(placement.customer_notes),
                "lines": shown,
            }
        )
    return out

