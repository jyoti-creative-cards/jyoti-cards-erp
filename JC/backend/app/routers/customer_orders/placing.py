from __future__ import annotations
"""Split from app/routers/customer_orders.py."""

from collections import defaultdict
from datetime import date, datetime, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.deps import AuthContext, require_admin, require_permission
from app.services.cancel_key import require_cancel_key
from app.models.catalog_product import CatalogProduct
from app.models.city import City
from app.models.customer import Customer
from app.models.customer_bill import CustomerBill, CustomerBillLine
from app.models.customer_order import CustomerOpenLine, CustomerOrder, CustomerOrderLine, CustomerOrderPlacement
from app.schemas.customer_order import (
    CancelRequest,
    ConfirmIn,
    TileMarkIn,
    EditBillIn,
    PatchBillNumberIn,
    EditQtyIn,
    CustomerBillLineOut,
    CustomerBillOut,
    CustomerOpenLineOut,
    CustomerOrderDetail,
    CustomerOrderSummary,
    CustomerOrderLineOut,
    CustomerPlacementOut,
    ProcessBillIn,
    ProcessContextOut,
    ProcessLineOut,
    OfflineCustomerOrderIn,
    CloseableItemOut,
    CloseBatchIn,
)
from app.services.storage import presigned_urls
from decimal import Decimal

from app.models.freight_agent import FreightAgent
from app.services.activity import log_from_auth
from app.services.biz_date import ist_day_bounds_utc, today_ist
from app.services.customer_bill_math import assert_discount_xor, compute_bill_totals
from app.services.transport_mode import normalize_transport, stamp_transport_on_totals
from app.services.customer_bill_process import (
    cancel_customer_bill,
    cancel_open_line,
    close_bill_line,
    edit_customer_bill,
    get_process_lines,
    process_customer_bill,
)
from app.services.customer_order_flow import (
    cancel_customer_placement,
    create_received_placement,
    edit_customer_open_qty,
    edit_customer_placement_line_qty,
    replace_received_placement,
)
from app.services.doc_gen import generate_customer_bill_document, generate_customer_order_document
from app.services.document_present import present
from app.services import response_cache
from app.services.storage import presigned_url, storage_configured
from app.schemas.stock import VoidIn
from app.services.void_service import void_customer_bill, void_customer_placement

from app.routers.customer_orders.router import router

_CANNED_ORDER_NOTES = {"order placed by admin (phone)", "offline order", "order placed by admin"}


def staff_order_note(narration: str | None) -> str | None:
    """A blank staff note stays blank. The old default named the admin."""
    text = (narration or "").strip()
    if not text or text.lower() in _CANNED_ORDER_NOTES:
        return None
    return text


def _reject_duplicate_order(db: Session, customer_id: int, body: OfflineCustomerOrderIn, ignore_placement_id: int | None = None) -> None:
    if body.confirm_duplicate:
        return
    from app.services.order_duplicates import same_day_order_clashes

    clashes = same_day_order_clashes(
        db,
        customer_id=customer_id,
        lines=[{"catalog_product_id": ln.catalog_product_id, "quantity": ln.quantity} for ln in body.lines],
        placed_on=body.placed_on,
        ignore_placement_id=ignore_placement_id,
    )
    if clashes:
        raise HTTPException(409, {"message": "This could be a duplicate entry.", "matches": clashes})


@router.post("/open-lines/{line_id}/cancel", dependencies=[Depends(require_cancel_key)])
def cancel_open_line_endpoint(
    line_id: int,
    body: CancelRequest,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("customer_orders.write")),
):
    row = db.get(CustomerOpenLine, line_id)
    if not row:
        raise HTTPException(404, "line not found")
    customer = db.get(Customer, row.customer_id)
    cancel_open_line(db, line_id, body.reason, customer.business_name if customer else "")
    log_from_auth(db, auth, action="cancel", entity_type="customer_order", entity_id=row.customer_id, entity_label=customer.business_name if customer else "", detail=body.reason[:200])
    db.commit()
    response_cache.invalidate("stock:")
    response_cache.invalidate("shop:")
    response_cache.invalidate("catalog:")
    return {"ok": True}

@router.patch("/open-lines/{line_id}")
def edit_open_line_endpoint(
    line_id: int,
    body: EditQtyIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("customer_orders.write")),
):
    row = db.get(CustomerOpenLine, line_id)
    if not row:
        raise HTTPException(404, "line not found")
    customer = db.get(Customer, row.customer_id)
    try:
        edit_customer_open_qty(db, line_id, body.quantity, customer.business_name if customer else "")
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    log_from_auth(
        db, auth, action="edit_open", entity_type="customer_order",
        entity_id=row.customer_id, entity_label=customer.business_name if customer else "",
        detail=f"{row.our_product_id} → {body.quantity}",
    )
    db.commit()
    return {"ok": True, "quantity_open": body.quantity}

@router.patch("/lines/{line_id}")
def edit_placement_line_endpoint(
    line_id: int,
    body: EditQtyIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("customer_orders.write")),
):
    line = db.get(CustomerOrderLine, line_id)
    if not line:
        raise HTTPException(404, "line not found")
    placement = db.get(CustomerOrderPlacement, line.placement_id)
    order = db.get(CustomerOrder, placement.customer_order_id) if placement else None
    customer = db.get(Customer, order.customer_id) if order else None
    try:
        edit_customer_placement_line_qty(db, line_id, body.quantity, customer.business_name if customer else "")
        if body.quantity == 0:
            line.status = "cancelled"
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    log_from_auth(
        db, auth, action="edit_received", entity_type="customer_order",
        entity_id=order.customer_id if order else line_id,
        entity_label=customer.business_name if customer else "",
        detail=f"{line.our_product_id} → {body.quantity}",
    )
    if placement:
        placement.document_key = None
    db.commit()
    if placement:
        from app.services.doc_jobs import enqueue_order_pdf
        enqueue_order_pdf(placement.id)
    return {"ok": True, "quantity": body.quantity}

@router.post("/lines/{line_id}/cancel", dependencies=[Depends(require_cancel_key)])
def cancel_placement_line_endpoint(
    line_id: int,
    body: CancelRequest,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("customer_orders.write")),
):
    """Cancel the unbilled quantity on one order row and put that stock back."""
    line = db.get(CustomerOrderLine, line_id)
    if not line or line.status != "active":
        raise HTTPException(404, "line not found")
    placement = db.get(CustomerOrderPlacement, line.placement_id)
    order = db.get(CustomerOrder, placement.customer_order_id) if placement else None
    customer = db.get(Customer, order.customer_id) if order else None
    billed = int(line.quantity_billed or 0)
    reason = (body.reason or "").strip() or "cancelled"
    try:
        edit_customer_placement_line_qty(
            db, line_id, billed, customer.business_name if customer else ""
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    if billed <= 0:
        line.status = "cancelled"
        line.cancel_reason = reason
        line.quantity = 0
    else:
        line.quantity = billed
        line.cancel_reason = reason
    if placement:
        placement.document_key = None
    log_from_auth(
        db, auth, action="cancel", entity_type="customer_order",
        entity_id=order.customer_id if order else line_id,
        entity_label=customer.business_name if customer else "",
        detail=f"{line.our_product_id} — {reason[:200]}",
    )
    db.commit()
    response_cache.invalidate("stock:")
    response_cache.invalidate("shop:")
    if placement:
        from app.services.doc_jobs import enqueue_order_pdf
        enqueue_order_pdf(placement.id)
    return {"ok": True}


@router.delete("/lines/{line_id}")
def delete_placement_line_endpoint(
    line_id: int,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("customer_orders.write")),
):
    line = db.get(CustomerOrderLine, line_id)
    if not line:
        raise HTTPException(404, "line not found")
    placement = db.get(CustomerOrderPlacement, line.placement_id)
    order = db.get(CustomerOrder, placement.customer_order_id) if placement else None
    customer = db.get(Customer, order.customer_id) if order else None
    try:
        edit_customer_placement_line_qty(db, line_id, 0, customer.business_name if customer else "")
        line.status = "cancelled"
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    log_from_auth(
        db, auth, action="delete_line", entity_type="customer_order",
        entity_id=order.customer_id if order else line_id,
        entity_label=customer.business_name if customer else "",
        detail=f"removed {line.our_product_id}",
    )
    if placement:
        placement.document_key = None
    db.commit()
    if placement:
        from app.services.doc_jobs import enqueue_order_pdf
        enqueue_order_pdf(placement.id)
    return {"ok": True}

@router.put("/placements/{placement_id}")
def replace_placement_endpoint(
    placement_id: int,
    body: OfflineCustomerOrderIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("customer_orders.write")),
):
    placement = db.get(CustomerOrderPlacement, placement_id)
    if not placement:
        raise HTTPException(404, "placement not found")
    order = db.get(CustomerOrder, placement.customer_order_id)
    customer = db.get(Customer, order.customer_id) if order else None
    if not customer or customer.deleted_at:
        raise HTTPException(404, "customer not found")
    _reject_duplicate_order(db, customer.id, body, ignore_placement_id=placement_id)
    try:
        replace_received_placement(
            db,
            placement_id=placement_id,
            lines=[
                {
                    "catalog_product_id": ln.catalog_product_id,
                    "quantity": ln.quantity,
                    "skip_addon_ids": list(ln.skip_addon_ids or []),
                }
                for ln in body.lines
            ],
            customer_notes=(
                placement.customer_notes
                if (placement.order_source or "").strip().lower() in {"app", "portal", "shop"}
                else staff_order_note(body.narration)
            ),
            customer_name=customer.business_name,
            allow_negative_stock=True,  # admin offline edit may oversell
        )
        if (placement.order_source or "").strip().lower() in {"app", "portal", "shop"} and body.narration is not None:
            from app.services.customer_selling.marking import set_order_marking

            set_order_marking(order, body.narration)
        if body.customer_marking is not None:
            from app.services.customer_selling.marking import set_customer_marking

            set_customer_marking(db, order, body.customer_marking)
    except ValueError as e:
        db.rollback()
        raise HTTPException(400, str(e)) from e
    log_from_auth(
        db, auth, action="replace_placement", entity_type="customer_order",
        entity_id=customer.id, entity_label=customer.business_name,
        detail=f"placement #{placement_id} · {len(body.lines)} line(s)",
    )
    placement.document_key = None
    db.commit()
    from app.services.doc_jobs import enqueue_order_pdf
    enqueue_order_pdf(placement_id)
    return {"ok": True, "placement_id": placement_id}

@router.post("/placements/{placement_id}/cancel", dependencies=[Depends(require_cancel_key)])
def cancel_placement_endpoint(
    placement_id: int,
    body: CancelRequest,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("customer_orders.write")),
):
    placement = db.get(CustomerOrderPlacement, placement_id)
    if not placement:
        raise HTTPException(404, "placement not found")
    order = db.get(CustomerOrder, placement.customer_order_id)
    customer = db.get(Customer, order.customer_id) if order else None
    if not customer or customer.deleted_at:
        raise HTTPException(404, "customer not found")
    try:
        cancel_customer_placement(
            db,
            placement_id=placement_id,
            reason=body.reason,
            customer_name=customer.business_name,
        )
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    lines = (
        db.query(CustomerOrderLine)
        .filter(CustomerOrderLine.placement_id == placement_id)
        .all()
    )
    line_summary = ", ".join(f"{ln.our_product_id}×{ln.quantity}" for ln in lines[:12])
    log_from_auth(
        db,
        auth,
        action="cancel",
        entity_type="customer_order",
        entity_id=customer.id,
        entity_label=customer.business_name,
        detail=f"cancelled placement #{placement_id}: {line_summary} — {body.reason[:120]}",
    )
    db.commit()
    from app.services.whatsapp_notify import schedule_whatsapp
    schedule_whatsapp("order_cancelled", placement_id)
    response_cache.invalidate("stock:")
    response_cache.invalidate("shop:")
    response_cache.invalidate("catalog:")
    return {"ok": True, "placement_id": placement_id}

@router.get("/placements/{placement_id}", response_model=CustomerPlacementOut)
def get_placement_detail(
    placement_id: int,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("customer_orders.read")),
):
    placement = db.get(CustomerOrderPlacement, placement_id)
    if not placement:
        raise HTTPException(404, "order not found")
    lines = (
        db.query(CustomerOrderLine)
        .filter(CustomerOrderLine.placement_id == placement.id)
        .order_by(CustomerOrderLine.id.asc())
        .all()
    )
    view = present(db, "customer_order", placement)
    card_names = {
        int(cl["catalog_product_id"]): cl.get("our_product_id")
        for cl in (view.get("lines") or [])
        if isinstance(cl, dict) and cl.get("catalog_product_id")
    }
    return CustomerPlacementOut(
        id=placement.id,
        status=view.get("status") or placement.status,
        customer_notes=staff_order_note(placement.customer_notes),
        order_source=placement.order_source,
        cancel_reason=placement.cancel_reason,
        placed_at=placement.placed_at,
        display_date=view.get("display_date") or placement.placed_at,
        display_name=view.get("display_name") or f"Order #{placement.id}",
        deleted_at=placement.deleted_at,
        deleted_reason=placement.deleted_reason,
        lines=[
            CustomerOrderLineOut(
                id=ln.id,
                catalog_product_id=ln.catalog_product_id,
                our_product_id=card_names.get(int(ln.catalog_product_id)) or ln.our_product_id,
                quantity=ln.quantity,
                quantity_billed=ln.quantity_billed,
                unit_price=format(ln.unit_price, "f"),
                status=ln.status,
                cancel_reason=ln.cancel_reason,
                addons=[],
            )
            for ln in lines
        ],
    )

@router.post("/placements/{placement_id}/void", dependencies=[Depends(require_admin), Depends(require_cancel_key)])
def void_placement_endpoint(
    placement_id: int,
    body: VoidIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    result = void_customer_placement(db, auth, placement_id, body.reason)
    response_cache.invalidate("stock:")
    response_cache.invalidate("shop:")
    return result

@router.post("/customer/{customer_id}/confirm", dependencies=[Depends(require_permission("customer_orders.write"))])
def confirm_customer_order(
    customer_id: int,
    body: Optional[ConfirmIn] = None,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("customer_orders.write")),
):
    """Move a customer's received (New) order to the confirmed (open) bucket."""
    from app.services.customer_order_flow import confirm_received_order
    from app.services.customer_selling.buckets import get_open_customer_order
    from app.services.customer_selling.marking import set_order_marking

    if body is not None and "marking" in body.model_fields_set:
        received = get_open_customer_order(db, customer_id, "received")
        set_order_marking(received, body.marking)
        if received is not None and body.show_to_customer is not None:
            received.marking_show_to_customer = bool(body.show_to_customer) and bool(received.marking)
    if body is not None and body.customer_marking is not None:
        from app.services.customer_selling.marking import set_customer_marking

        set_customer_marking(db, get_open_customer_order(db, customer_id, "received"), body.customer_marking)
    customer = db.get(Customer, customer_id)
    if not customer or customer.deleted_at:
        raise HTTPException(404, "customer not found")
    from app.models.customer_order import CustomerOrder, CustomerOrderPlacement
    received_ids = [
        int(row.id)
        for row in (
            db.query(CustomerOrderPlacement.id)
            .join(CustomerOrder, CustomerOrder.id == CustomerOrderPlacement.customer_order_id)
            .filter(
                CustomerOrder.customer_id == customer_id,
                CustomerOrder.bucket == "received",
                CustomerOrderPlacement.status == "received",
                CustomerOrderPlacement.deleted_at.is_(None),
            )
            .all()
        )
    ]
    confirmed = confirm_received_order(db, customer_id)
    if not confirmed:
        raise HTTPException(400, "no pending received order to confirm")
    log_from_auth(
        db, auth,
        action="confirm",
        entity_type="customer_order",
        entity_id=customer_id,
        entity_label=customer.business_name,
        detail="Confirmed received order → open",
    )
    db.commit()
    from app.services.whatsapp_notify import schedule_whatsapp
    for placement_id in received_ids:
        schedule_whatsapp("order_confirmed", placement_id)
    return {"ok": True, "customer_id": customer_id}


@router.patch("/customer/{customer_id}/marking", dependencies=[Depends(require_permission("customer_orders.write"))])
def update_customer_marking(
    customer_id: int,
    body: TileMarkIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("customer_orders.write")),
):
    """Save the one marking on this customer's order tile. Empty text deletes it."""
    if body.kind not in {"marking", "customer"}:
        raise HTTPException(400, "bad marking")
    customer = db.get(Customer, customer_id)
    if not customer or customer.deleted_at:
        raise HTTPException(404, "customer not found")
    from app.services.customer_selling.marking import clean_mark, set_live_marking
    from app.services.text_events import remember

    if body.kind == "marking" and body.bill_ids:
        bills = (
            db.query(CustomerBill)
            .filter(CustomerBill.id.in_(body.bill_ids), CustomerBill.customer_id == customer_id)
            .all()
        )
        if len(bills) != len(set(body.bill_ids)):
            raise HTTPException(404, "bill not found")
        value = clean_mark(body.text)
        from sqlalchemy.orm.attributes import flag_modified

        for bill in bills:
            bill.narration = value
            if body.show_to_customer is not None:
                bill.narration_show_to_customer = bool(body.show_to_customer) and bool(value)
            elif not value:
                bill.narration_show_to_customer = False
            bill.document_key = None
            totals = dict(bill.totals_json or {})
            totals.pop("printed_narration", None)
            bill.totals_json = totals
            flag_modified(bill, "totals_json")
            remember(db, kind="bill", subject=str(bill.id), body=value or "", actor=auth.actor_name)
    elif body.kind == "customer" and body.bill_ids:
        bills = (
            db.query(CustomerBill)
            .filter(CustomerBill.id.in_(body.bill_ids), CustomerBill.customer_id == customer_id)
            .all()
        )
        if len(bills) != len(set(body.bill_ids)):
            raise HTTPException(404, "bill not found")
        value = clean_mark(body.text) or ""
        for bill in bills:
            bill.customer_marking = value
            bill.document_key = None
    elif body.kind == "customer":
        set_live_marking(db, customer_id, kind="customer", text=body.text, actor=auth.actor_name, stage=body.stage)
    else:
        set_live_marking(
            db,
            customer_id,
            kind=body.kind,
            text=body.text,
            actor=auth.actor_name,
            show_to_customer=body.show_to_customer,
        )
        remember(db, kind="order", subject=str(customer_id), body=body.text, actor=auth.actor_name)
    log_from_auth(
        db, auth, action="marking", entity_type="customer_order",
        entity_id=customer_id, entity_label=customer.business_name,
        detail=(body.kind + ": " + (clean_mark(body.text) or "cleared"))[:180],
    )
    db.commit()
    return {"ok": True}

@router.post("/customer/{customer_id}/offline/preview")
def preview_offline_order(
    customer_id: int,
    body: OfflineCustomerOrderIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("customer_orders.read")),
):
    """Preview lines + est. total before placing into received (no bill yet)."""
    customer = db.get(Customer, customer_id)
    if not customer:
        raise HTTPException(404, "customer not found")
    from app.models.stock import StockBalance

    wanted = []
    for ln in body.lines:
        if int(ln.quantity or 0) <= 0:
            continue
        wanted.append((int(ln.catalog_product_id), int(ln.quantity)))
    product_ids = list({cid for cid, _ in wanted})
    products = {
        p.id: p
        for p in db.query(CatalogProduct).filter(CatalogProduct.id.in_(product_ids)).all()
    } if product_ids else {}
    balances = {
        int(b.catalog_product_id): int(b.quantity_on_hand or 0)
        for b in db.query(StockBalance).filter(StockBalance.catalog_product_id.in_(product_ids)).all()
    } if product_ids else {}
    lines_out = []
    stock_warnings = []
    subtotal = Decimal("0")
    for cid, qty in wanted:
        prod = products.get(cid)
        if not prod:
            continue
        unit = Decimal(str(prod.selling_price or 0))
        line_total = (unit * qty).quantize(Decimal("0.01"))
        subtotal += line_total
        on_hand = balances.get(prod.id, 0)
        short = on_hand < qty
        if short:
            stock_warnings.append({
                "catalog_product_id": prod.id,
                "our_product_id": prod.our_product_id,
                "quantity": qty,
                "on_hand": on_hand,
                "message": f"{prod.our_product_id}: need {qty}, have {on_hand} — will go negative",
            })
        lines_out.append({
            "catalog_product_id": prod.id,
            "our_product_id": prod.our_product_id,
            "quantity": qty,
            "unit_price": format(unit, "f"),
            "line_total": format(line_total, "f"),
            "on_hand": on_hand,
            "out_of_stock": short,
        })
    if not lines_out:
        raise HTTPException(400, "enter quantity on at least one line")
    return {
        "customer_id": customer_id,
        "customer_name": customer.business_name,
        "lines": lines_out,
        "subtotal": format(subtotal, "f"),
        "stock_warnings": stock_warnings,
        "narration": body.narration,
        "note": "Offline order goes straight to Confirmed. Bill it from there.",
    }

@router.post("/customer/{customer_id}/offline", status_code=201)
def create_offline_customer_order(
    customer_id: int,
    body: OfflineCustomerOrderIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("customer_orders.write")),
):
    """Staff order for the customer. Skip New and land in Confirmed."""
    from app.services.customer_order_flow import promote_placement_to_confirmed

    customer = db.get(Customer, customer_id)
    if not customer:
        raise HTTPException(404, "customer not found")
    _reject_duplicate_order(db, customer_id, body)
    try:
        placement = create_received_placement(
            db,
            customer_id=customer_id,
            customer_name=customer.business_name,
            lines=[
                {
                    "catalog_product_id": ln.catalog_product_id,
                    "quantity": ln.quantity,
                    "skip_addon_ids": list(ln.skip_addon_ids or []),
                }
                for ln in body.lines
            ],
            customer_notes=staff_order_note(body.narration),
            placed_on=body.placed_on,
            allow_negative_stock=True,  # offline admin may oversell; portal stays strict
            order_source="offline",
            placed_by_name="Admin" if auth.actor_type == "admin" else (auth.actor_name or "Staff"),
        )
        if (body.narration or "").strip():
            from app.services.customer_selling.marking import set_order_marking

            set_order_marking(db.get(CustomerOrder, placement.customer_order_id), body.narration)
        promote_placement_to_confirmed(db, placement)
        if (body.customer_marking or "").strip():
            from app.services.customer_selling.marking import set_customer_marking

            set_customer_marking(db, db.get(CustomerOrder, placement.customer_order_id), body.customer_marking)
    except ValueError as e:
        db.rollback()
        raise HTTPException(400, str(e)) from e

    log_from_auth(
        db, auth, action="offline_order", entity_type="customer_order",
        entity_id=placement.id, entity_label=customer.business_name,
        detail=f"Confirmed placement #{placement.id}",
    )
    db.commit()
    response_cache.invalidate("stock:")
    from app.services.doc_jobs import enqueue_order_pdf
    from app.services.whatsapp_notify import schedule_whatsapp
    enqueue_order_pdf(placement.id)
    schedule_whatsapp("order_confirmed", placement.id)
    return {
        "ok": True,
        "placement_id": placement.id,
        "bucket": "open",
        "order_document_url": None,
        "message": "Order placed in Confirmed — bill when ready",
    }


@router.post("/customer/{customer_id}/new", status_code=201)
def create_new_customer_order(
    customer_id: int,
    body: OfflineCustomerOrderIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("customer_orders.write")),
):
    """Same as a customer placing from the portal: lands in New orders."""
    customer = db.get(Customer, customer_id)
    if not customer:
        raise HTTPException(404, "customer not found")
    asked = (body.placed_by_name or "").strip()
    who = asked[:80] if asked else ((auth.actor_name or "").strip() or "Staff")
    try:
        placement = create_received_placement(
            db,
            customer_id=customer_id,
            customer_name=customer.business_name,
            lines=[
                {
                    "catalog_product_id": ln.catalog_product_id,
                    "quantity": ln.quantity,
                    "skip_addon_ids": list(ln.skip_addon_ids or []),
                }
                for ln in body.lines
            ],
            customer_notes=None,
            allow_negative_stock=False,
            order_source="staff",
            placed_by_name=who,
        )
        if (body.narration or "").strip():
            from app.services.customer_selling.marking import set_order_marking

            set_order_marking(db.get(CustomerOrder, placement.customer_order_id), body.narration)
        if (body.customer_marking or "").strip():
            from app.services.customer_selling.marking import set_customer_marking

            set_customer_marking(db, db.get(CustomerOrder, placement.customer_order_id), body.customer_marking)
    except ValueError as e:
        db.rollback()
        raise HTTPException(400, str(e)) from e
    log_from_auth(
        db, auth, action="desk_order", entity_type="customer_order",
        entity_id=placement.id, entity_label=customer.business_name,
        detail=f"New order #{placement.id} by {who}",
    )
    db.commit()
    response_cache.invalidate("stock:")
    from app.services.doc_jobs import enqueue_order_pdf
    enqueue_order_pdf(placement.id)
    return {"ok": True, "placement_id": placement.id, "bucket": "received", "message": "Order placed"}

