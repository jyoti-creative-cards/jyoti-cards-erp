"""Split vendor flow: receive goods (stock) then bill (AP) against unbilled received."""
from __future__ import annotations

from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.deps import AuthContext
from app.models.catalog_product import CatalogProduct
from app.models.city import City
from app.models.customer import Customer
from app.models.customer_bill import CustomerBill, CustomerBillLine
from app.models.customer_order import CustomerOpenLine
from app.models.stock import StockBalance, StockReceipt, StockReceiptLine
from app.models.vendor import Vendor
from app.schemas.stock import VendorBillIn, VendorReceiptCreate
from app.services.activity import log_from_auth
from app.services.ap_ledger import post_bill_entry
from app.services.debit_notes import create_debit_note
from app.services.document_present import freeze_card
from app.services.open_lines import reduce_from_open
from app.services import response_cache
from app.services.stock_receipt import add_stock, get_open_order
from app.services.history import record_price_change
from app.services.pricing import coerce_selling_price
from app.services.vendor_billing_math import (
    amount_deviation_debit_note,
    apply_overall_uplift,
    compute_bill_totals,
    line_value_deviation_debit_note,
)


def live_buy_price(ln: StockReceiptLine, prod: CatalogProduct | None) -> Decimal:
    if prod is not None and prod.buying_price is not None:
        return Decimal(str(prod.buying_price))
    return Decimal(str(ln.buying_price or 0))


def receipt_uplift_pct(receipt: StockReceipt, override: Decimal | None = None) -> Decimal:
    raw = override if override is not None else receipt.overall_uplift_pct
    pct = Decimal(str(raw or 0)).quantize(Decimal("0.01"))
    if pct < 0:
        raise HTTPException(400, "overall percent cannot be negative")
    return pct


def update_product_buying_price(db: Session, auth: AuthContext, catalog_product_id: int, buying_price: Decimal) -> CatalogProduct:
    row = db.get(CatalogProduct, catalog_product_id)
    if not row or not row.is_active or row.deleted_at:
        raise HTTPException(404, "product not found")
    new_price = Decimal(str(buying_price)).quantize(Decimal("0.01"))
    if new_price <= 0:
        raise HTTPException(400, "purchase rate must be greater than zero")
    old_buy = row.buying_price
    old_sell = row.selling_price
    old_started = row.created_at.date() if row.created_at else None
    row.buying_price = new_price
    coerced = coerce_selling_price(row.buying_price, row.selling_price)
    if coerced != row.selling_price:
        row.selling_price = coerced
    if Decimal(str(old_buy or 0)).quantize(Decimal("0.01")) != new_price:
        record_price_change(
            db, "catalog_product", row.id, row.buying_price, row.selling_price,
            previous=(old_buy or Decimal("0"), old_sell, old_started),
        )
    pending_ids = [
        r.id for r in db.query(StockReceipt.id).filter(
            StockReceipt.bill_status == "pending_bill",
            StockReceipt.deleted_at.is_(None),
        ).all()
    ]
    if pending_ids:
        db.query(StockReceiptLine).filter(
            StockReceiptLine.catalog_product_id == catalog_product_id,
            StockReceiptLine.receipt_id.in_(pending_ids),
        ).update({StockReceiptLine.buying_price: new_price}, synchronize_session=False)
    log_from_auth(
        db, auth, action="update", entity_type="catalog",
        entity_id=row.id, entity_label=row.our_product_id,
        detail=f"purchase rate {old_buy} → {new_price}",
    )
    db.commit()
    response_cache.invalidate("stock:")
    response_cache.invalidate("catalog:")
    response_cache.invalidate("shop:")
    db.refresh(row)
    return row


def _vendor_label(db: Session, vendor: Vendor) -> str:
    city_name = None
    if vendor.city_id:
        city = db.get(City, vendor.city_id)
        city_name = city.name if city else None
    return f"{vendor.business_name} — {city_name}" if city_name else vendor.business_name


def _on_hand(db: Session, catalog_product_id: int) -> int:
    row = (
        db.query(StockBalance)
        .filter(StockBalance.catalog_product_id == catalog_product_id)
        .first()
    )
    return int(row.quantity_on_hand or 0) if row else 0


def parties_waiting_on_stock(db: Session, product_ids: list[int]) -> list[dict]:
    """Parties who already ordered an item that had no stock before this receipt."""
    ids = list({int(pid) for pid in product_ids if pid})
    if not ids:
        return []
    out: list[dict] = []
    open_rows = (
        db.query(CustomerOpenLine, Customer, City)
        .join(Customer, Customer.id == CustomerOpenLine.customer_id)
        .outerjoin(City, City.id == Customer.city_id)
        .filter(
            CustomerOpenLine.catalog_product_id.in_(ids),
            CustomerOpenLine.status == "open",
            CustomerOpenLine.quantity_open > 0,
            Customer.deleted_at.is_(None),
        )
        .order_by(Customer.business_name.asc(), CustomerOpenLine.id.asc())
        .all()
    )
    for line, customer, city in open_rows:
        out.append({
            "customer_id": int(customer.id),
            "customer_name": customer.business_name,
            "city": city.name if city else "",
            "catalog_product_id": int(line.catalog_product_id),
            "our_product_id": line.our_product_id,
            "quantity": int(line.quantity_open),
            "next": "bill",
        })
    billed_rows = (
        db.query(CustomerBillLine, CustomerBill, Customer, City)
        .join(CustomerBill, CustomerBill.id == CustomerBillLine.bill_id)
        .join(Customer, Customer.id == CustomerBill.customer_id)
        .outerjoin(City, City.id == Customer.city_id)
        .filter(
            CustomerBillLine.catalog_product_id.in_(ids),
            CustomerBillLine.status == "billed",
            CustomerBill.cancelled_at.is_(None),
            CustomerBill.closed_at.is_(None),
            CustomerBill.deleted_at.is_(None),
            CustomerBill.freight_picked_at.is_(None),
            Customer.deleted_at.is_(None),
        )
        .order_by(Customer.business_name.asc(), CustomerBill.id.asc())
        .all()
    )
    seen_bills: set[tuple[int, int]] = set()
    for line, bill, customer, city in billed_rows:
        key = (int(customer.id), int(line.catalog_product_id))
        if key in seen_bills:
            continue
        seen_bills.add(key)
        out.append({
            "customer_id": int(customer.id),
            "customer_name": customer.business_name,
            "city": city.name if city else "",
            "catalog_product_id": int(line.catalog_product_id),
            "our_product_id": line.our_product_id,
            "quantity": int(line.quantity_shipped or 0),
            "bill_id": int(bill.id),
            "bill_number": bill.bill_number,
            "next": "dispatch",
        })
    return out[:40]


def receive_vendor_goods(
    db: Session,
    auth: AuthContext,
    body: VendorReceiptCreate,
    *,
    offline: bool = False,
) -> dict:
    """Stock in + received aggregate. No AP, no debit notes. Order receipt # required.

    offline=True: no placed order / open-line reduce — pick any vendor products.
    """
    stock_lines = [ln for ln in body.lines if int(ln.quantity_received or 0) > 0]
    if not stock_lines:
        raise HTTPException(400, "enter quantity received on at least one row")
    order_receipt_number = (getattr(body, "order_receipt_number", None) or "").strip()
    if not order_receipt_number:
        raise HTTPException(400, "order receipt number is required")

    vendor = db.get(Vendor, body.vendor_id)
    if not vendor or vendor.deleted_at:
        raise HTTPException(404, "vendor not found")
    label = _vendor_label(db, vendor)

    placed = None
    if not offline:
        placed = get_open_order(db, body.vendor_id, "placed")
        if not placed:
            raise HTTPException(400, "no open placed order for this vendor")

        from app.services.order_summary import pending_qty_by_product

        pending = pending_qty_by_product(db, body.vendor_id)
        for ln in stock_lines:
            pid = ln.catalog_product_id
            want = int(ln.quantity_received or 0)
            have = int(pending.get(pid, 0))
            if want > have:
                prod = db.get(CatalogProduct, pid)
                raise HTTPException(
                    400,
                    f"received qty for {prod.our_product_id if prod else pid} ({want}) exceeds pending ({have})",
                )

    from app.services.biz_date import resolve_biz_dt

    now = resolve_biz_dt(getattr(body, "received_on", None))

    note = (getattr(body, "notes", None) or "").strip() or None
    receipt = StockReceipt(
        # Same receive type so Received → Bill / edit paths stay unified
        receipt_type="vendor_receive",
        vendor_id=body.vendor_id,
        placed_order_id=placed.id if placed else None,
        billed_placement_id=None,
        received_placement_id=None,
        additional_charges=None,
        total_billed_amount=None,
        bill_number=None,
        order_receipt_number=order_receipt_number[:120],
        bill_file_key=body.bill_file_key,
        notes=note,
        received_by_type=auth.actor_type,
        received_by_id=auth.actor_id,
        received_by_name=auth.actor_name,
        received_at=now,
    )
    db.add(receipt)
    db.flush()

    line_summary = []
    total_actual_value = Decimal("0")
    short_ids: list[int] = []
    for ln in stock_lines:
        prod = db.get(CatalogProduct, ln.catalog_product_id)
        if not prod or prod.vendor_id != body.vendor_id:
            raise HTTPException(400, f"invalid product {ln.catalog_product_id} for vendor")
        recv_qty = int(ln.quantity_received or 0)
        before = _on_hand(db, prod.id)
        if before <= 0:
            short_ids.append(int(prod.id))
        total_actual_value += (prod.buying_price or Decimal("0")) * recv_qty
        db.add(
            StockReceiptLine(
                receipt_id=receipt.id,
                catalog_product_id=prod.id,
                our_product_id=prod.our_product_id,
                quantity_received=recv_qty,
                quantity_billed=0,
                billed_amount=Decimal("0"),
                buying_price=prod.buying_price if prod.buying_price is not None else Decimal("0"),
            )
        )
        add_stock(
            db,
            catalog_product_id=prod.id,
            our_product_id=prod.our_product_id,
            quantity=recv_qty,
            entry_type="received",
            reference_type="stock_receipt",
            reference_id=receipt.id,
            party=label,
            notes=note or ("Offline goods received" if offline else "Goods received"),
            created_at=now,
        )
        line_summary.append(f"{prod.our_product_id}+{recv_qty}")

    if not offline:
        reduce_from_open(
            db,
            body.vendor_id,
            [(ln.catalog_product_id, int(ln.quantity_received or 0)) for ln in stock_lines],
        )
        placed.updated_at = now

    bill_total, extra_cash = compute_bill_totals(
        total_actual_value=total_actual_value,
        billing_pct=vendor.billing_pct,
        additional_charge=vendor.additional_charge,
        discount_pct=vendor.discount_pct,
        gst_included=vendor.gst_included,
        gst_rate_pct=vendor.gst_rate_pct,
        cash_discount_equals_gst=vendor.cash_discount_equals_gst,
    )
    receipt.expected_bill_amount = bill_total
    receipt.expected_extra_cash = extra_cash if vendor.billing_pct < 100 else None
    receipt.bill_status = "pending_bill"

    log_from_auth(
        db,
        auth,
        action="offline_receive" if offline else "receive_goods",
        entity_type="stock_receipt",
        entity_id=receipt.id,
        entity_label=label,
        detail=", ".join(line_summary[:10]),
    )
    waiting = parties_waiting_on_stock(db, short_ids)
    db.commit()
    from app.services.doc_jobs import enqueue_receipt_pdf
    enqueue_receipt_pdf(receipt.id, auth)
    return {
        "ok": True,
        "receipt_id": receipt.id,
        "vendor_id": body.vendor_id,
        "message": f"{'Offline receive' if offline else 'Received goods'} for {len(stock_lines)} product(s)",
        "document_url": None,
        "waiting": waiting,
    }


def bill_receipt(db: Session, auth: AuthContext, receipt_id: int, body: VendorBillIn) -> dict:
    """Bill a single pending receipt in place. One-to-one: no cross-receipt aggregation."""
    # Row lock — a double-click/double-submit racing two requests for the same receipt
    # must not both pass the bill_status check below and both post to AP.
    receipt = db.query(StockReceipt).filter(StockReceipt.id == receipt_id).with_for_update().first()
    if not receipt:
        raise HTTPException(404, "receipt not found")
    if receipt.deleted_at:
        raise HTTPException(400, "receipt is voided — restore it from the recycle bin first")
    if receipt.bill_status != "pending_bill":
        raise HTTPException(400, "receipt is not open for billing")

    vendor = db.get(Vendor, receipt.vendor_id)
    if not vendor or vendor.deleted_at:
        raise HTTPException(404, "vendor not found")
    label = _vendor_label(db, vendor)

    lines = db.query(StockReceiptLine).filter(StockReceiptLine.receipt_id == receipt_id).all()
    billed_qty_in = {ln_in.catalog_product_id: ln_in.quantity_billed for ln_in in (body.lines or [])}
    billed_amt_in = {
        ln_in.catalog_product_id: ln_in.billed_amount
        for ln_in in (body.lines or []) if ln_in.billed_amount is not None
    }

    products = {
        p.id: p
        for p in db.query(CatalogProduct).filter(
            CatalogProduct.id.in_([ln.catalog_product_id for ln in lines])
        ).all()
    } if lines else {}
    normalized: list[tuple[StockReceiptLine, int, Decimal]] = []
    for ln in lines:
        bq = billed_qty_in.get(ln.catalog_product_id)
        bq = int(bq) if bq is not None else int(ln.quantity_received or 0)
        if bq < 0:
            raise HTTPException(400, f"billed qty for {ln.our_product_id} cannot be negative")
        live_price = live_buy_price(ln, products.get(ln.catalog_product_id))
        ln.buying_price = live_price
        # Raw (pre-billing_pct) line value — defaults to qty x our catalog rate, but the
        # vendor's actual paper-bill rate/amount can override it per line.
        raw_amt = billed_amt_in.get(ln.catalog_product_id)
        raw_amt = raw_amt if raw_amt is not None else (live_price * bq)
        normalized.append((ln, bq, raw_amt))
    if not any(bq > 0 for _, bq, _ in normalized):
        raise HTTPException(400, "enter billed quantity on at least one row")

    # One-off billing % override for this bill only — never mutates the vendor
    # profile, so it can't affect any other (past or future) bill for this vendor.
    billing_pct = (
        Decimal(str(body.billing_pct_override)).quantize(Decimal("0.01"))
        if body.billing_pct_override is not None else vendor.billing_pct
    )
    if not (Decimal("0") < billing_pct <= Decimal("100")):
        raise HTTPException(400, "billing % override must be between 0 and 100")

    # Same for GST % — the vendor's paper bill sometimes states a different rate than
    # their usual profile. Only meaningful when the vendor charges GST at all.
    gst_rate_pct = (
        Decimal(str(body.gst_rate_pct_override)).quantize(Decimal("0.01"))
        if body.gst_rate_pct_override is not None else vendor.gst_rate_pct
    )
    if not (Decimal("0") <= gst_rate_pct <= Decimal("100")):
        raise HTTPException(400, "GST % override must be between 0 and 100")

    uplift_pct = receipt_uplift_pct(receipt, body.overall_uplift_pct)
    receipt.overall_uplift_pct = uplift_pct
    total_actual_value = apply_overall_uplift(
        sum((raw_amt for _, _, raw_amt in normalized), Decimal("0")),
        uplift_pct,
    )
    bill_total, extra_cash = compute_bill_totals(
        total_actual_value=total_actual_value,
        billing_pct=billing_pct, additional_charge=vendor.additional_charge,
        discount_pct=vendor.discount_pct, gst_included=vendor.gst_included, gst_rate_pct=gst_rate_pct,
        cash_discount_equals_gst=vendor.cash_discount_equals_gst,
    )
    entered_total = body.total_billed_amount.quantize(Decimal("0.01"))
    is_split = billing_pct < 100

    from app.services.biz_date import as_biz_date, resolve_biz_dt
    now = resolve_biz_dt(body.bill_date)

    for ln, bq, raw_amt in normalized:
        ln.quantity_billed = bq
        ln.billed_amount = (raw_amt * billing_pct / 100).quantize(Decimal("0.01"))

    receipt.bill_number = (body.bill_number or "").strip() or None
    receipt.bill_file_key = body.bill_file_key
    receipt.billing_pct_applied = billing_pct
    receipt.gst_rate_pct_applied = gst_rate_pct if vendor.gst_included else None
    receipt.additional_charges = vendor.additional_charge.quantize(Decimal("0.01"))
    receipt.total_billed_amount = entered_total
    receipt.actual_ap_amount = (entered_total + extra_cash).quantize(Decimal("0.01")) if extra_cash > 0 else None
    if body.notes is not None:
        receipt.notes = (body.notes or "").strip() or None
    receipt.bill_status = "billed"
    receipt.billed_at = now

    bill_num_label = receipt.bill_number or str(receipt.id)
    post_bill_entry(
        db, vendor_id=receipt.vendor_id, receipt_id=receipt.id, amount=entered_total,
        description=f"Bill {bill_num_label} — ₹{entered_total}",
        actor_type=auth.actor_type, actor_id=auth.actor_id, actor_name=auth.actor_name,
        value_date=as_biz_date(now), created_at=now,
    )
    if is_split and extra_cash > 0:
        cash_desc = (
            f"Bill {bill_num_label} — extra cash (half-price balance, less GST discount) ₹{extra_cash}"
            if vendor.cash_discount_equals_gst
            else f"Bill {bill_num_label} — extra cash (half-price balance) ₹{extra_cash}"
        )
        post_bill_entry(
            db, vendor_id=receipt.vendor_id, receipt_id=receipt.id, amount=extra_cash,
            description=cash_desc,
            actor_type=auth.actor_type, actor_id=auth.actor_id, actor_name=auth.actor_name,
            value_date=as_biz_date(now), created_at=now,
        )

    bill_product_ids = {ln.catalog_product_id for ln, _, _ in normalized}
    for dn_in in body.debit_notes or []:
        if dn_in.note_type == "item" and dn_in.catalog_product_id not in bill_product_ids:
            raise HTTPException(400, "debit note item must be from billed lines")
        create_debit_note(
            db, auth, vendor_id=receipt.vendor_id, receipt_id=receipt.id, body=dn_in, source="manual",
            created_at=now,
        )

    freeze_card(db, "vendor_bill", receipt)
    receipt.receipt_document_key = None

    log_from_auth(
        db, auth, action="bill_received", entity_type="stock_receipt", entity_id=receipt.id,
        entity_label=label, detail=f"billed {len(normalized)} line(s), total ₹{entered_total}",
    )
    db.commit()
    from app.services.doc_jobs import enqueue_receipt_pdf
    enqueue_receipt_pdf(receipt.id, auth)
    response_cache.invalidate("stock:")
    response_cache.invalidate("shop:")
    response_cache.invalidate("catalog:")
    response_cache.invalidate("ledger")
    return {
        "ok": True, "receipt_id": receipt.id, "vendor_id": receipt.vendor_id,
        "message": f"Billed {len(normalized)} product(s)", "document_url": None,
    }


def preview_bill_deviations(
    db: Session, vendor: Vendor, lines: list[StockReceiptLine], billed_qty_by_pid: dict[int, int], entered_total: Decimal,
    products: dict[int, CatalogProduct] | None = None,
    billed_amount_by_pid: dict[int, Decimal] | None = None,
    billing_pct: Decimal | None = None,
    gst_rate_pct: Decimal | None = None,
    overall_uplift_pct: Decimal | None = None,
) -> dict:
    """Returns expected totals + suggested (unsaved) debit notes for the bill-review UI.

    `billing_pct` — one-off override for this bill only (e.g. vendor is normally
    50% split but this particular invoice is 25%). Defaults to the vendor's
    profile setting; never mutates the vendor record.
    `gst_rate_pct` — same idea, for the GST % this particular invoice states.
    """
    products = products or {}
    billed_amount_by_pid = billed_amount_by_pid or {}
    billing_pct = billing_pct if billing_pct is not None else vendor.billing_pct
    gst_rate_pct = gst_rate_pct if gst_rate_pct is not None else vendor.gst_rate_pct
    suggestions = []
    total_actual_value = Decimal("0")
    for ln in lines:
        prod = products.get(ln.catalog_product_id)
        buy = live_buy_price(ln, prod)
        bq = billed_qty_by_pid.get(ln.catalog_product_id, int(ln.quantity_received or 0))
        raw_amt = billed_amount_by_pid.get(ln.catalog_product_id)
        raw_amt = raw_amt if raw_amt is not None else (buy * bq)
        total_actual_value += raw_amt
        dn = line_value_deviation_debit_note(
            billed_amount=raw_amt, received_qty=int(ln.quantity_received or 0),
            buying_price=buy, billing_pct=billing_pct,
        )
        if dn:
            expected_raw = Decimal(int(ln.quantity_received or 0)) * buy
            if bq != int(ln.quantity_received or 0) and raw_amt == (buy * bq):
                reason = f"billed qty {bq} vs received {ln.quantity_received}"
            elif raw_amt != expected_raw:
                reason = f"billed amount ₹{raw_amt} vs expected ₹{expected_raw} (qty {bq})"
            else:
                reason = f"billed {bq} vs received {ln.quantity_received}"
            # Debit note is always at the full item price (₹{buy}/unit here),
            # never scaled by the vendor's billing % — that setting only splits the value
            # between the paper invoice and untaxed "extra cash" for tax purposes, it
            # doesn't make a missing/extra unit worth less.
            suggestions.append({
                "note_type": "value", "direction": dn["direction"], "amount": str(abs(dn["amount"])),
                "catalog_product_id": ln.catalog_product_id, "our_product_id": ln.our_product_id,
                "vendor_product_id": prod.vendor_product_id if prod else None,
                "notes": f"Auto: {reason} for {ln.our_product_id} (at full price ₹{buy}/unit — billing % doesn't reduce this)",
                "source": "auto",
            })
    total_actual_value = apply_overall_uplift(total_actual_value, overall_uplift_pct)
    bill_total, extra_cash = compute_bill_totals(
        total_actual_value=total_actual_value, billing_pct=billing_pct,
        additional_charge=vendor.additional_charge, discount_pct=vendor.discount_pct,
        gst_included=vendor.gst_included, gst_rate_pct=gst_rate_pct,
        cash_discount_equals_gst=vendor.cash_discount_equals_gst,
    )
    amt_dn = amount_deviation_debit_note(expected_bill_total=bill_total, entered_bill_total=entered_total)
    if amt_dn:
        suggestions.append({
            "note_type": "value", "direction": amt_dn["direction"], "amount": str(abs(amt_dn["amount"])),
            "catalog_product_id": None, "our_product_id": None, "vendor_product_id": None,
            "notes": f"Auto: entered total ₹{entered_total} vs expected ₹{bill_total}",
            "source": "auto",
        })
    return {
        "expected_bill_total": str(bill_total), "expected_extra_cash": str(extra_cash) if billing_pct < 100 else None,
        "suggested_debit_notes": suggestions,
    }
