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
from app.models.freight_agent import FreightAgent
from app.services.commission_ledger import post_customer_bill_due
from app.services.bill_series_alloc import allocate_bill_number, resolve_bill_number
from app.services.catalog_addons import (
    apply_billing_addons_to_totals,
    billing_addons_for_products,
    drop_skipped_addons,
    merge_priced_addon_charges,
)
from app.services.credit_limit import assert_credit_allows_bill, credit_status
from app.services.customer_bill_math import assert_discount_xor, compute_bill_totals
from app.services.document_present import freeze_card
from app.services import response_cache
from app.services.transport_mode import normalize_transport, stamp_transport_on_totals
from app.services.customer_order_flow import (
    _get_or_create_open_line,
    close_received_order_if_fully_billed,
    get_or_create_customer_order,
    settle_confirmed_after_bill,
    reserve_stock,
    restore_stock,
)
from app.services.stock_receipt import add_stock

from app.services.customer_bills.common import _line_disc_to_store, _persist_totals_addons, _resolve_bill_transport


def _bill_item_label(db: Session, catalog_product_id: int, sku: str) -> str:
    from app.services.product_markings import marking_labels

    marks = marking_labels(db, [catalog_product_id])
    text = (marks.get(catalog_product_id) or "").strip()
    if text:
        return f"{sku} · {text}"
    return sku

def process_customer_bill(
    db: Session,
    *,
    customer_id: int,
    customer_name: str,
    lines_in: list[dict],
    overall_discount_percent: Optional[Decimal],
    gst_enabled: bool,
    gst_rate_percent: Decimal,
    freight_agent_id: Optional[int],
    freight_charges: Optional[Decimal],
    packaging_charges: Optional[Decimal],
    additional_charges: Optional[list[dict]],
    bill_series_id: int,
    narration: Optional[str],
    actor_type: str,
    actor_id: Optional[int],
    actor_name: str,
    force_credit_override: bool = False,
    bill_date=None,
    bill_number: str | None = None,
    transport_mode: Optional[str] = None,
    transport_receipt_number: Optional[str] = None,
    freight_charges_raw: object = None,
    placement_ids: Optional[list[int]] = None,
    on_commission_agent: Optional[bool] = None,
    confirm_duplicate: bool = True,
    show_to_customer: bool = False,
    customer_marking: Optional[str] = None,
) -> CustomerBill:
    ship_lines = [ln for ln in lines_in if int(ln.get("quantity_to_ship") or 0) > 0]
    if not ship_lines:
        raise HTTPException(400, "enter quantity to ship on at least one line")

    assert_discount_xor(overall_discount_percent, ship_lines)
    t, agent_name = _resolve_bill_transport(
        db,
        transport_mode=transport_mode,
        freight_agent_id=freight_agent_id,
        freight_charges=freight_charges_raw if freight_charges_raw is not None else freight_charges,
        transport_receipt_number=transport_receipt_number,
    )
    freight_agent_id = t["freight_agent_id"]
    freight_charges = t["freight_charges"]

    open_map = {
        r.catalog_product_id: r
        for r in db.query(CustomerOpenLine)
        .filter(CustomerOpenLine.customer_id == customer_id, CustomerOpenLine.status == "open")
        .with_for_update()
        .all()
    }

    bill_items: list[dict] = []
    item_overrides: list[dict] = []
    use_overall = overall_discount_percent is not None and overall_discount_percent > 0

    selected_ids = [int(x) for x in (placement_ids or []) if int(x) > 0]
    allowed = _unbilled_qty_on_placements(db, customer_id, selected_ids) if selected_ids else None

    direct_ids: set[int] = set()
    overflow: dict[int, int] = {}
    for ln in ship_lines:
        cid = int(ln["catalog_product_id"])
        qty = int(ln["quantity_to_ship"])
        if ln.get("direct"):
            product = db.get(CatalogProduct, cid)
            if not product or product.deleted_at or not product.is_active:
                raise HTTPException(400, "product not found")
            open_row = open_map.get(cid)
            if open_row and int(open_row.quantity_open or 0) > 0:
                raise HTTPException(400, f"{product.our_product_id} is already booked — tick that order")
            from app.services.pricing import effective_selling_price
            price = effective_selling_price(product.buying_price, product.selling_price)
            if price is None:
                raise HTTPException(400, f"sell price not set for {product.our_product_id}")
            bill_items.append({
                "catalog_product_id": cid,
                "our_product_id": product.our_product_id,
                "name": _bill_item_label(db, cid, product.our_product_id),
                "quantity": qty,
                "unit_price": str(price),
            })
            direct_ids.add(cid)
            if not use_overall:
                ov: dict = {"catalog_product_id": cid}
                if ln.get("net_rate") is not None and str(ln.get("net_rate")).strip() != "":
                    ov["override_price"] = ln["net_rate"]
                if ln.get("discount_percent") is not None:
                    ov["discount_percent"] = ln["discount_percent"]
                if "override_price" in ov or "discount_percent" in ov:
                    item_overrides.append(ov)
            continue
        row = open_map.get(cid)
        open_qty = int(row.quantity_open or 0) if row else 0
        cap = open_qty
        if allowed is not None:
            cap = min(cap, int(allowed.get(cid, 0)))
        if not row or cap <= 0:
            raise HTTPException(400, f"cannot ship more than open qty for product {cid}")
        if qty > cap:
            overflow[cid] = qty - cap
        bill_items.append(
            {
                "catalog_product_id": cid,
                "our_product_id": row.our_product_id,
                # Customer-facing doc — never show the vendor's own product code here.
                "name": _bill_item_label(db, cid, row.our_product_id),
                "quantity": qty,
                "unit_price": str(row.unit_price),
            }
        )
        if not use_overall:
            ov: dict = {"catalog_product_id": cid}
            if ln.get("net_rate") is not None and str(ln.get("net_rate")).strip() != "":
                ov["override_price"] = ln["net_rate"]
            if ln.get("discount_percent") is not None:
                ov["discount_percent"] = ln["discount_percent"]
            if "override_price" in ov or "discount_percent" in ov:
                item_overrides.append(ov)

    addon_map = drop_skipped_addons(
        billing_addons_for_products(
            db, customer_id, [int(x["catalog_product_id"]) for x in bill_items]
        ),
        ship_lines,
    )
    additional_charges = merge_priced_addon_charges(additional_charges, addon_map, bill_items)

    from app.services.biz_date import resolve_invoice_date

    invoice_day = resolve_invoice_date(bill_date)
    totals = compute_bill_totals(
        bill_items,
        gst_enabled=gst_enabled,
        gst_rate_percent=gst_rate_percent,
        discount_percent=overall_discount_percent if use_overall else None,
        freight_charges=freight_charges,
        packaging_charges=packaging_charges,
        item_overrides=item_overrides if not use_overall else None,
        additional_charges=additional_charges,
        bill_date=invoice_day,
    )
    additional_charges = totals.get("additional_charges") or additional_charges
    totals = stamp_transport_on_totals(totals, t, agent_name=agent_name)
    totals = apply_billing_addons_to_totals(totals, addon_map, bill_items)
    grand_check = Decimal(str(totals.get("rounded_grand_total") or totals["grand_total"]))
    assert_credit_allows_bill(db, customer_id, grand_check, force=force_credit_override)

    from app.services.biz_date import resolve_biz_dt

    if not confirm_duplicate:
        from app.services.bill_duplicates import same_day_bill_clashes

        clashes = same_day_bill_clashes(
            db,
            customer_id=customer_id,
            lines=bill_items,
            grand_total=grand_check,
            billed_on=invoice_day,
        )
        if clashes:
            raise HTTPException(409, {"message": "This could be a duplicate entry.", "matches": clashes})
    bill_number = resolve_bill_number(db, bill_series_id, bill_number)
    entered_at = datetime.now(timezone.utc)
    # bill.created_at / placement.placed_at stay real "now" on purpose — the Billed hub
    # tab's Today/Past scoping keys off these (same rule as backdated customer orders:
    # a backdated entry lands in Past, it doesn't masquerade as Today). The AR *ledger*
    # row is different — it's a money record, not a queue item, so it should carry the
    # bill's real (possibly backdated) date the same way vendor AP entries already do.
    ar_posted_at = resolve_biz_dt(bill_date)

    billed_order = get_or_create_customer_order(db, customer_id, "billed", "billed")
    from app.services.doc_gen import source_order_for_customer

    src_at, _src_by = source_order_for_customer(
        db, customer_id, [int(x["catalog_product_id"]) for x in bill_items]
    )
    placement = CustomerOrderPlacement(
        customer_order_id=billed_order.id,
        status="billed",
        placed_at=src_at or entered_at,
        order_source="offline",
        placed_by_name=(actor_name or "").strip() or "Staff",
    )
    db.add(placement)
    db.flush()

    grand = Decimal(str(totals.get("rounded_grand_total") or totals["grand_total"]))
    from app.services.customer_selling.marking import clean_mark, customer_marking_for_new_bill, live_order_marking

    if customer_marking is not None:
        printed_mark = clean_mark(customer_marking) or ""
    elif selected_ids or any(int(x["catalog_product_id"]) not in direct_ids for x in bill_items):
        printed_mark = customer_marking_for_new_bill(db, customer_id, selected_ids)
    else:
        printed_mark = ""

    carried_mark = None
    live_order = None
    from app.models.customer_order import CustomerOrder

    live_order = (
        db.query(CustomerOrder)
        .filter(
            CustomerOrder.customer_id == customer_id,
            CustomerOrder.is_open.is_(True),
            CustomerOrder.bucket.in_(["open", "received"]),
        )
        .order_by(CustomerOrder.bucket.asc())
        .first()
    )
    if not clean_mark(narration):
        carried_mark = live_order_marking(db, customer_id)
        if carried_mark:
            narration = carried_mark
            if live_order is not None:
                show_to_customer = bool(getattr(live_order, "marking_show_to_customer", False))
    bill = CustomerBill(
        customer_id=customer_id,
        placement_id=placement.id,
        bill_number=bill_number,
        bill_series_id=bill_series_id,
        narration=narration,
        narration_show_to_customer=bool(show_to_customer) and bool(clean_mark(narration)),
        source_placement_ids=selected_ids or None,
        customer_marking=printed_mark,
        gst_enabled=gst_enabled,
        gst_rate_percent=gst_rate_percent,
        discount_percent=overall_discount_percent,
        freight_agent_id=freight_agent_id,
        freight_charges=freight_charges,
        transport_mode=t["transport_mode"],
        transport_receipt_number=t["transport_receipt_number"],
        packaging_charges=packaging_charges,
        additional_charges=additional_charges,
        subtotal_inclusive=Decimal(str(totals["subtotal_inclusive"])),
        discount_amount=Decimal(str(totals.get("discount_amount") or "0")),
        taxable_value=Decimal(str(totals.get("taxable_value") or "0")),
        gst_amount=Decimal(str(totals.get("gst_amount") or "0")),
        grand_total=grand,
        totals_json=totals,
        created_by_type=actor_type,
        created_by_id=actor_id,
        created_by_name=actor_name,
        bill_date=invoice_day,
        created_at=entered_at,
    )
    db.add(bill)
    db.flush()
    if carried_mark:
        from app.services.text_events import remember

        remember(db, kind="bill", subject=str(bill.id), body=carried_mark, actor=actor_name)

    line_totals = {int(ln["catalog_product_id"]): ln for ln in ship_lines}
    billed_qty: dict[int, int] = {}
    for bl in totals.get("lines") or []:
        sku = bl.get("our_product_id")
        match = next((x for x in bill_items if x["our_product_id"] == sku), None)
        if not match:
            continue
        cid = int(match["catalog_product_id"])
        qty = int(match["quantity"])
        line_total = Decimal(str(bl.get("line_total") or "0"))
        disc = _line_disc_to_store(use_overall, overall_discount_percent, line_totals.get(cid, {}), bl)

        db.add(
            CustomerBillLine(
                bill_id=bill.id,
                catalog_product_id=cid,
                our_product_id=sku,
                quantity_shipped=qty,
                unit_price=Decimal(str(match["unit_price"])),
                line_total=line_total,
                discount_percent=disc,
            )
        )
        db.add(
            CustomerOrderLine(
                placement_id=placement.id,
                catalog_product_id=cid,
                our_product_id=sku,
                quantity=qty,
                quantity_billed=qty,
                unit_price=Decimal(str(match["unit_price"])),
                addons_json=addon_map.get(cid) if addon_map.get(cid) is not None else None,
                status="billed",
            )
        )
        open_row = open_map.get(cid)
        if cid in direct_ids:
            add_stock(
                db,
                catalog_product_id=cid,
                our_product_id=sku,
                quantity=-qty,
                entry_type="sold",
                reference_type="customer_bill",
                reference_id=bill.id,
                party=customer_name,
                notes=f"Direct bill {bill_number}",
            )
            from app.services.addon_stock import deduct_addons_for_product
            kept = [int(a.get("addon_product_id")) for a in (addon_map.get(cid) or []) if a.get("addon_product_id")]
            deduct_addons_for_product(
                db,
                catalog_product_id=cid,
                units=qty,
                reference_type="customer_bill",
                reference_id=bill.id,
                party=customer_name,
                note=f"Direct bill {bill_number}",
                only_addon_ids=kept,
            )
        elif open_row:
            extra = int(overflow.get(cid) or 0)
            taken = qty - extra
            open_row.quantity_open = max(0, open_row.quantity_open - taken)
            open_row.quantity_billed += taken
            if open_row.quantity_open <= 0:
                open_row.status = "open"
            billed_qty[cid] = billed_qty.get(cid, 0) + taken
            if extra:
                add_stock(
                    db,
                    catalog_product_id=cid,
                    our_product_id=sku,
                    quantity=-extra,
                    entry_type="sold",
                    reference_type="customer_bill",
                    reference_id=bill.id,
                    party=customer_name,
                    notes=f"Extra on bill {bill_number}",
                )
                from app.services.addon_stock import deduct_addons_for_product
                kept = [int(a.get("addon_product_id")) for a in (addon_map.get(cid) or []) if a.get("addon_product_id")]
                deduct_addons_for_product(
                    db,
                    catalog_product_id=cid,
                    units=extra,
                    reference_type="customer_bill",
                    reference_id=bill.id,
                    party=customer_name,
                    note=f"Extra on bill {bill_number}",
                    only_addon_ids=kept,
                )

    if selected_ids:
        _apply_billed_qtys_to_placements(db, customer_id, billed_qty, selected_ids)
    else:
        _apply_billed_qtys_to_received(db, customer_id, billed_qty)

    from app.services.freight_parcels import ensure_bill_freight_charge

    ensure_bill_freight_charge(
        db, bill, customer_name=customer_name, actor_name=actor_name,
    )

    post_customer_bill_due(
        db,
        bill=bill,
        customer=db.get(Customer, customer_id),
        amount=grand,
        description=f"Bill {bill_number} — {customer_name} — ₹{grand}",
        actor_type=actor_type,
        actor_id=actor_id,
        actor_name=actor_name,
        value_date=invoice_day,
        created_at=ar_posted_at,
        on_agent=on_commission_agent,
    )
    _persist_totals_addons(db, bill)
    settle_confirmed_after_bill(db, customer_id)
    billed_order.updated_at = entered_at
    freeze_card(db, "customer_bill", bill)
    response_cache.invalidate("stock:")
    response_cache.invalidate("shop:")
    response_cache.invalidate("catalog:")
    return bill

def _unbilled_qty_on_placements(db: Session, customer_id: int, placement_ids: list[int]) -> dict[int, int]:
    rows = (
        db.query(CustomerOrderLine, CustomerOrderPlacement)
        .join(CustomerOrderPlacement, CustomerOrderPlacement.id == CustomerOrderLine.placement_id)
        .join(CustomerOrder, CustomerOrder.id == CustomerOrderPlacement.customer_order_id)
        .filter(
            CustomerOrder.customer_id == customer_id,
            CustomerOrderPlacement.id.in_(placement_ids),
            CustomerOrderPlacement.deleted_at.is_(None),
            CustomerOrderLine.status == "active",
        )
        .all()
    )
    found = {int(placement.id) for _, placement in rows}
    missing = [pid for pid in placement_ids if pid not in found]
    if missing:
        raise HTTPException(400, "selected order is not on this customer")
    allowed: dict[int, int] = {}
    for ln, _placement in rows:
        left = int(ln.quantity) - int(ln.quantity_billed or 0)
        if left <= 0:
            continue
        cid = int(ln.catalog_product_id)
        allowed[cid] = allowed.get(cid, 0) + left
    return allowed


def _apply_billed_qtys_to_placements(
    db: Session,
    customer_id: int,
    qty_by_product: dict[int, int],
    placement_ids: list[int],
) -> None:
    """Mark only the chosen orders billed. Older selected orders are used first."""
    remaining = {int(cid): int(qty) for cid, qty in qty_by_product.items() if int(qty) > 0}
    placements = (
        db.query(CustomerOrderPlacement)
        .join(CustomerOrder, CustomerOrder.id == CustomerOrderPlacement.customer_order_id)
        .filter(
            CustomerOrder.customer_id == customer_id,
            CustomerOrderPlacement.id.in_(placement_ids),
            CustomerOrderPlacement.deleted_at.is_(None),
        )
        .order_by(CustomerOrderPlacement.placed_at.asc(), CustomerOrderPlacement.id.asc())
        .all()
    )
    if not placements or not remaining:
        return
    rank = {p.id: i for i, p in enumerate(placements)}
    lines = (
        db.query(CustomerOrderLine)
        .filter(
            CustomerOrderLine.placement_id.in_([p.id for p in placements]),
            CustomerOrderLine.catalog_product_id.in_(list(remaining)),
            CustomerOrderLine.status == "active",
        )
        .all()
    )
    lines.sort(key=lambda ln: (rank.get(ln.placement_id, 0), ln.id))
    for ln in lines:
        left = remaining.get(int(ln.catalog_product_id), 0)
        if left <= 0:
            continue
        unbilled = int(ln.quantity) - int(ln.quantity_billed or 0)
        if unbilled <= 0:
            continue
        take = min(left, unbilled)
        ln.quantity_billed = int(ln.quantity_billed or 0) + take
        remaining[int(ln.catalog_product_id)] = left - take
    close_received_order_if_fully_billed(db, customer_id)


def _apply_billed_to_received_lines(db: Session, customer_id: int, catalog_product_id: int, qty: int) -> None:
    _apply_billed_qtys_to_received(db, customer_id, {int(catalog_product_id): int(qty)})


def _apply_billed_qtys_to_received(db: Session, customer_id: int, qty_by_product: dict[int, int]) -> None:
    """Mark New-order lines billed in one read. Oldest placement first, same as before."""
    remaining = {int(cid): int(qty) for cid, qty in qty_by_product.items() if int(qty) > 0}
    if not remaining:
        close_received_order_if_fully_billed(db, customer_id)
        return
    received = (
        db.query(CustomerOrder)
        .filter(CustomerOrder.customer_id == customer_id, CustomerOrder.bucket == "received", CustomerOrder.is_open.is_(True))
        .first()
    )
    if not received:
        return
    placements = (
        db.query(CustomerOrderPlacement)
        .filter(CustomerOrderPlacement.customer_order_id == received.id, CustomerOrderPlacement.status == "received")
        .order_by(CustomerOrderPlacement.placed_at.asc(), CustomerOrderPlacement.id.asc())
        .all()
    )
    if not placements:
        close_received_order_if_fully_billed(db, customer_id)
        return
    rank = {p.id: i for i, p in enumerate(placements)}
    lines = (
        db.query(CustomerOrderLine)
        .filter(
            CustomerOrderLine.placement_id.in_([p.id for p in placements]),
            CustomerOrderLine.catalog_product_id.in_(list(remaining)),
            CustomerOrderLine.status == "active",
        )
        .all()
    )
    lines.sort(key=lambda ln: (rank.get(ln.placement_id, 0), ln.id))
    for ln in lines:
        left = remaining.get(int(ln.catalog_product_id), 0)
        if left <= 0:
            continue
        unbilled = int(ln.quantity) - int(ln.quantity_billed or 0)
        if unbilled <= 0:
            continue
        take = min(left, unbilled)
        ln.quantity_billed = int(ln.quantity_billed or 0) + take
        remaining[int(ln.catalog_product_id)] = left - take
    close_received_order_if_fully_billed(db, customer_id)

