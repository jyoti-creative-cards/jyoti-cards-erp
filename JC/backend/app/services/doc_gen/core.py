from __future__ import annotations

import logging
from datetime import datetime, timezone
from decimal import Decimal

from sqlalchemy.orm import Session

from app.models.catalog_product import CatalogProduct
from app.models.city import City
from app.models.customer import Customer
from app.models.debit_note import DebitNote
from app.models.customer_bill import CustomerBill
from app.models.customer_order import CustomerOrder, CustomerOrderLine, CustomerOrderPlacement
from app.models.stock import StockReceipt, StockReceiptLine
from app.models.vendor import Vendor
from app.models.vendor_order import VendorOrderLine, VendorOrderPlacement
from app.deps import AuthContext
from app.services.biz_date import bill_invoice_date
from app.services.catalog_addons import attach_addons_to_totals
from app.services.cost_visibility import HIDDEN as HIDDEN_COST, can_see_cost
from app.services.customer_bill_pdf import render_customer_bill_pdf
from app.services.document_present import present
from app.services.pdf_documents import render_customer_order_pdf, render_vendor_placement_pdf, render_vendor_receipt_pdf


def customer_order_by_label(
    db: Session,
    placement: CustomerOrderPlacement | None,
    *,
    fallback_name: str | None = None,
    fallback_type: str | None = None,
) -> str:
    """Short name for the PDF: staff name, Admin, or Party (app)."""
    source = (getattr(placement, "order_source", None) or "").strip() if placement is not None else ""
    who = (getattr(placement, "placed_by_name", None) or "").strip() if placement is not None else ""
    if source == "app":
        return "Party (app)"
    if source == "offline":
        return "Admin" if not who or who.lower() == "admin" else who
    if placement is not None and db is not None:
        from app.models.activity_log import ActivityLog

        log = (
            db.query(ActivityLog)
            .filter(
                ActivityLog.action == "offline_order",
                ActivityLog.entity_type == "customer_order",
                ActivityLog.entity_id == placement.id,
            )
            .order_by(ActivityLog.id.asc())
            .first()
        )
        if log:
            return "Admin" if log.actor_type == "admin" else (log.actor_name or "Staff")
    name = (fallback_name or "").strip()
    if (fallback_type or "").strip() == "admin" or name.lower() == "admin":
        return "Admin"
    if name:
        return name
    # Same default as the order-receipt line: no offline record means the party ordered.
    if placement is not None:
        return "Party (app)"
    return "—"


def source_order_for_customer(db: Session, customer_id: int, product_ids: list[int]) -> tuple[datetime | None, str | None]:
    """Earliest open order behind these products, and who placed it."""
    if not product_ids:
        return None, None
    rows = (
        db.query(CustomerOrderPlacement)
        .join(CustomerOrder, CustomerOrder.id == CustomerOrderPlacement.customer_order_id)
        .join(CustomerOrderLine, CustomerOrderLine.placement_id == CustomerOrderPlacement.id)
        .filter(
            CustomerOrder.customer_id == customer_id,
            CustomerOrder.bucket.in_(["open", "received"]),
            CustomerOrderPlacement.status.in_(["open", "received"]),
            CustomerOrderLine.catalog_product_id.in_(product_ids),
            CustomerOrderLine.status == "active",
        )
        .order_by(CustomerOrderPlacement.placed_at.asc(), CustomerOrderPlacement.id.asc())
        .all()
    )
    seen: list[CustomerOrderPlacement] = []
    seen_ids: set[int] = set()
    for row in rows:
        if row.id in seen_ids:
            continue
        seen_ids.add(row.id)
        seen.append(row)
    if not seen:
        return None, None
    # One activity-log read for placements that have no source stamped on the row.
    pending_ids = [
        row.id for row in seen if not (getattr(row, "order_source", None) or "").strip()
    ]
    log_by_id: dict[int, object] = {}
    if pending_ids:
        from app.models.activity_log import ActivityLog

        for log in (
            db.query(ActivityLog)
            .filter(
                ActivityLog.action == "offline_order",
                ActivityLog.entity_type == "customer_order",
                ActivityLog.entity_id.in_(pending_ids),
            )
            .order_by(ActivityLog.id.asc())
            .all()
        ):
            log_by_id.setdefault(int(log.entity_id), log)
    names: list[str] = []
    for row in seen:
        source = (getattr(row, "order_source", None) or "").strip()
        who = (getattr(row, "placed_by_name", None) or "").strip()
        if source == "app":
            label = "Party (app)"
        elif source == "offline":
            label = "Admin" if not who or who.lower() == "admin" else who
        else:
            log = log_by_id.get(row.id)
            if log is not None:
                label = "Admin" if log.actor_type == "admin" else (log.actor_name or "Staff")
            else:
                label = "Party (app)"
        if label and label != "—" and label not in names:
            names.append(label)
    return seen[0].placed_at, ", ".join(names[:3]) or None


def _visible_order_note(notes: str | None) -> str | None:
    from app.services.customer_selling.marking import clean_mark

    return clean_mark(notes)


def _latest_customer_note(db: Session, customer_id: int | None) -> str | None:
    if not customer_id:
        return None
    from app.services.customer_selling.marking import latest_portal_notes

    return latest_portal_notes(db, [int(customer_id)]).get(int(customer_id))


def customer_order_source_line(db: Session, placement: CustomerOrderPlacement) -> str:
    """App order vs offline, and who typed the offline order."""
    source = (getattr(placement, "order_source", None) or "").strip()
    who = (getattr(placement, "placed_by_name", None) or "").strip()
    if source == "app":
        return "From party (our app)"
    if source == "offline":
        label = "Admin" if who.lower() == "admin" or not who else who
        return f"Offline order by {label}"

    if db is not None:
        from app.models.activity_log import ActivityLog

        log = (
            db.query(ActivityLog)
            .filter(
                ActivityLog.action == "offline_order",
                ActivityLog.entity_type == "customer_order",
                ActivityLog.entity_id == placement.id,
            )
            .order_by(ActivityLog.id.asc())
            .first()
        )
        if log:
            label = "Admin" if log.actor_type == "admin" else (log.actor_name or "Staff")
            return f"Offline order by {label}"
    return "From party (our app)"
from app.services.storage import (
    customer_bill_key,
    customer_folder_slug,
    customer_order_key,
    download_bytes,
    upload_bytes,
    vendor_folder_slug,
    vendor_order_key,
    vendor_receipt_key,
)


def _bill_payment_qr(bill: CustomerBill) -> bytes | None:
    key = getattr(bill, "payment_qr_key", None)
    if not key:
        return None
    try:
        return download_bytes(key)
    except Exception:
        logging.getLogger(__name__).warning("payment QR download failed for bill %s", bill.id, exc_info=True)
        return None


def _card_or_live(view: dict, card_val, live_val):
    """Locked docs stay on the card; unlocked may fall back to live master."""
    if view.get("locked"):
        return card_val
    return card_val or live_val


def _customer_ctx(db: Session, customer_id: int) -> tuple[Customer, str | None]:
    c = db.get(Customer, customer_id)
    if not c:
        raise ValueError("customer not found")
    city_name = None
    if c.city_id:
        city = db.get(City, c.city_id)
        city_name = city.name if city else None
    return c, city_name


def generate_customer_order_document(db: Session, placement_id: int) -> str | None:
    placement = db.get(CustomerOrderPlacement, placement_id)
    if not placement:
        return None
    order = db.get(CustomerOrder, placement.customer_order_id)
    if not order:
        return None
    view = present(db, "customer_order", placement)
    view_lines = view.get("lines") or []
    if not view_lines:
        return None
    qty_by_cid = {
        int(ln.catalog_product_id): ln.quantity
        for ln in db.query(CustomerOrderLine).filter(CustomerOrderLine.placement_id == placement.id).all()
    }
    customer_id = order.customer_id
    customer, city_name = _customer_ctx(db, customer_id)
    slug = customer_folder_slug(customer.business_name)
    pdf_lines = []
    party = view.get("party") or {}
    for cl in view_lines:
        cid = int(cl["catalog_product_id"])
        qty = qty_by_cid.get(cid, 0)
        unit = Decimal(str(cl.get("unit_price") or "0"))
        pdf_lines.append({
            "catalog_product_id": cid,
            "our_product_id": cl.get("our_product_id"),
            # Customer-facing doc — never show the vendor's internal product code.
            "name": cl.get("our_product_id"),
            "quantity": qty,
            "unit_price": format(unit, "f"),
            "line_total": format(unit * qty, "f"),
            "addons": cl.get("addons") or [],
        })
    from app.services.ar_ledger import customer_ar_totals

    ar = customer_ar_totals(db, customer_id)
    outstanding = float(ar["outstanding"])
    pdf = render_customer_order_pdf(
        placement_id=placement.id,
        customer_name=_card_or_live(view, view.get("party_name"), customer.business_name),
        customer_phone=_card_or_live(view, party.get("phone"), customer.phone),
        customer_address=_card_or_live(view, party.get("address"), customer.address),
        customer_city=_card_or_live(view, party.get("city_name"), city_name),
        lines=pdf_lines,
        image_urls={},
        customer_notes=_latest_customer_note(db, customer_id) or _visible_order_note(placement.customer_notes),
        placed_at=view.get("display_date") or placement.placed_at,
        outstanding=outstanding,
        source_line=customer_order_source_line(db, placement),
        ordered_by=customer_order_by_label(db, placement),
    )
    key = customer_order_key(slug, placement.id)
    upload_bytes(key, pdf, "application/pdf")
    placement.document_key = key
    db.add(placement)
    db.flush()
    return key


def generate_customer_bill_document(
    db: Session,
    bill_id: int,
    *,
    copies: int = 1,
    with_labels: bool = True,
    persist: bool = True,
    copy_label: str | None = None,
) -> str | None:
    bill = db.get(CustomerBill, bill_id)
    if not bill:
        return None
    customer, city_name = _customer_ctx(db, bill.customer_id)
    slug = customer_folder_slug(customer.business_name)
    from app.models.customer_bill import CustomerBillLine
    from app.services.customer_bill_math import prepare_totals_for_pdf
    from sqlalchemy.orm.attributes import flag_modified

    totals = dict(bill.totals_json or {})
    # Add-ons are frozen onto totals_json once, at bill create/edit time
    # (_persist_totals_addons in customer_bill_process.py) — that snapshot must survive a
    # catalog product's add-on links changing later, the same way a bill line's price
    # doesn't retroactively change. Re-running attach_addons_to_totals here on every PDF
    # regen (view/print/WhatsApp share/portal download) used to overwrite + permanently
    # commit today's *live* add-on links onto an already-issued bill, silently rewriting
    # what the customer was actually billed. Only backfill lines that never got a
    # snapshot at all (pre-addons-feature legacy bills, missing the "addons" key
    # entirely) — never touch lines that already have one, even an empty list.
    _lines = totals.get("lines")
    if isinstance(_lines, list) and any(isinstance(ln, dict) and "addons" not in ln for ln in _lines):
        totals = attach_addons_to_totals(db, totals)
    from app.services.catalog_addons import apply_order_addons_to_totals

    totals = apply_order_addons_to_totals(db, bill.customer_id, totals)
    bill.totals_json = totals
    flag_modified(bill, "totals_json")
    blines = db.query(CustomerBillLine).filter(CustomerBillLine.bill_id == bill.id).all()
    line_pcts = {
        int(ln.catalog_product_id): ln.discount_percent
        for ln in blines
        if ln.discount_percent is not None
    }
    totals = prepare_totals_for_pdf(
        totals,
        overall_percent=bill.discount_percent,
        line_percent_by_cid=line_pcts or None,
    )
    from app.services.transport_mode import stamp_transport_on_totals

    view = present(db, "customer_bill", bill)
    mode = bill.transport_mode or ("bus" if bill.freight_agent_id else "self_pickup")
    # Locked bills use the frozen card agent name — never the live FreightAgent row.
    agent_name = view.get("freight_agent_name")
    totals = stamp_transport_on_totals(
        totals,
        {
            "transport_mode": mode,
            "transport_receipt_number": bill.transport_receipt_number,
            "freight_agent_id": bill.freight_agent_id,
            "freight_charges": bill.freight_charges,
        },
        agent_name=agent_name,
    )
    from app.services.transport_mode import align_totals_to_bill_charges

    totals = align_totals_to_bill_charges(totals, bill)
    bill.totals_json = totals
    flag_modified(bill, "totals_json")
    lines = totals.get("lines") or []
    if not lines:
        return None
    card_by_cid = {
        int(cl["catalog_product_id"]): cl
        for cl in (view.get("lines") or [])
        if isinstance(cl, dict) and cl.get("catalog_product_id") is not None
    }
    party = view.get("party") or {}
    from app.models.addon_product import AddonProduct
    addon_ids = [
        int(addon["addon_product_id"])
        for ln in lines if isinstance(ln, dict)
        for addon in (ln.get("addons") or [])
        if isinstance(addon, dict) and addon.get("addon_product_id")
    ]
    addon_rows = {
        a.id: a for a in db.query(AddonProduct).filter(AddonProduct.id.in_(set(addon_ids))).all()
    } if addon_ids else {}
    for ln in lines:
        if not isinstance(ln, dict):
            continue
        cid = int(ln.get("catalog_product_id") or 0)
        if not cid:
            continue
        card = card_by_cid.get(cid) or {}
        if card.get("our_product_id"):
            ln["our_product_id"] = card["our_product_id"]
            ln["name"] = card["our_product_id"]
        for addon in ln.get("addons") or []:
            if not isinstance(addon, dict) or not addon.get("addon_product_id"):
                continue
            live_addon = addon_rows.get(int(addon["addon_product_id"]))
            if live_addon:
                addon["our_product_id"] = live_addon.our_product_id
                addon["name"] = live_addon.name or live_addon.our_product_id
    totals = {**totals, "lines": [dict(ln) for ln in lines if isinstance(ln, dict)]}
    placement = db.get(CustomerOrderPlacement, bill.placement_id) if bill.placement_id else None
    order_at = placement.placed_at if placement else bill.created_at
    who = (bill.created_by_name or "").strip()
    if (bill.created_by_type or "").strip() == "admin" or who.lower() == "admin":
        order_by = "Admin"
    else:
        order_by = who or "Staff"
    # The date is the order. The By line is who saved this bill.
    if placement is None or not (placement.order_source or placement.placed_by_name):
        product_ids = [
            int(ln.catalog_product_id)
            for ln in db.query(CustomerBillLine).filter(CustomerBillLine.bill_id == bill.id).all()
        ]
        src_at, _src_by = source_order_for_customer(db, bill.customer_id, product_ids)
        if src_at is not None:
            order_at = src_at
    from app.services.ar_ledger import customer_ar_totals

    ar = customer_ar_totals(db, bill.customer_id)
    # Outstanding already includes this bill — shown on the PDF. Credit limit is
    # internal-only and is intentionally not sent to render_customer_bill_pdf.
    outstanding = float(ar["outstanding"])
    agent_name = None
    agent_phone = None
    if bill.commission_agent_id:
        from app.models.commission_agent import CommissionAgent
        agent = db.get(CommissionAgent, bill.commission_agent_id)
        if agent and not agent.deleted_at:
            agent_name = agent.name
            agent_phone = agent.phone
    from app.services.product_markings import party_bill_narration

    party_narration = party_bill_narration(db, bill)
    pdf = render_customer_bill_pdf(
        bill_id=bill.id,
        order_id=bill.placement_id or bill.id,
        bill_number=view.get("bill_number") or bill.bill_number,
        customer_name=_card_or_live(view, view.get("party_name"), customer.business_name),
        customer_company=_card_or_live(view, party.get("person_name"), customer.person_name),
        customer_phone=_card_or_live(view, party.get("phone"), customer.phone),
        customer_address=_card_or_live(view, party.get("address"), customer.address),
        customer_city=_card_or_live(view, party.get("city_name"), city_name),
        customer_party_number=_card_or_live(view, party.get("party_number"), customer.party_number),
        payment_type=party.get("payment_type") or customer.payment_type,
        marker_1=party.get("marker_1") or customer.marker_1,
        marker_2=party.get("marker_2") or customer.marker_2,
        totals=totals,
        generated_at=bill.created_at or datetime.now(timezone.utc),
        invoice_date=bill_invoice_date(bill),
        customer_notes=_latest_customer_note(db, bill.customer_id) or (_visible_order_note(placement.customer_notes) if placement else None),
        narration=party_narration,
        item_image_urls=None,
        order_created_at=order_at,
        order_by=order_by,
        outstanding=outstanding,
        copies=copies,
        with_labels=with_labels,
        copy_label=copy_label,
        payment_qr=_bill_payment_qr(bill),
        agent_name=agent_name,
        agent_phone=agent_phone,
    )
    if persist and copies == 1 and with_labels and not copy_label:
        stamped = dict(bill.totals_json or {})
        stamped["print_copies"] = 1
        stamped["header_narration"] = 1
        stamped["pay_qr_rev"] = 3
        stamped["printed_narration"] = party_narration
        bill.totals_json = stamped
        flag_modified(bill, "totals_json")
    if not persist:
        bill._pdf_bytes = pdf
        db.add(bill)
        db.flush()
        return None
    key = customer_bill_key(slug, bill.bill_number)
    # Print must not wait on storage. A refused upload (401 Payment Required)
    # used to throw away the PDF that was already built.
    bill._pdf_bytes = pdf
    try:
        upload_bytes(key, pdf, "application/pdf")
        bill.document_key = key
    except Exception:
        logging.getLogger(__name__).warning("bill PDF storage failed for bill %s", bill_id, exc_info=True)
    db.add(bill)
    db.flush()
    return bill.document_key


def _vendor_ctx(db: Session, vendor_id: int) -> tuple[Vendor, str | None]:
    vendor = db.get(Vendor, vendor_id)
    if not vendor:
        raise ValueError("vendor not found")
    city_name = None
    if vendor.city_id:
        city = db.get(City, vendor.city_id)
        city_name = city.name if city else None
    return vendor, city_name


def generate_vendor_placement_document(db: Session, placement_id: int, auth: AuthContext | None = None) -> str | None:
    placement = db.get(VendorOrderPlacement, placement_id)
    if not placement:
        return None
    from app.models.vendor_order import VendorOrder
    order = db.get(VendorOrder, placement.vendor_order_id)
    if not order:
        return None
    vendor, city_name = _vendor_ctx(db, order.vendor_id)
    slug = vendor_folder_slug(vendor.business_name)
    db.flush()  # ensure lines from same request are visible
    vlines = db.query(VendorOrderLine).filter(VendorOrderLine.placement_id == placement.id).all()
    if not vlines:
        return None
    # Two stored files: one with cost, one without. Print picks the file for
    # the person looking, so a stored copy never shows cost to someone who
    # should not see it.
    show_cost = can_see_cost(auth)
    product_ids = [ln.catalog_product_id for ln in vlines]
    products = {
        p.id: p
        for p in db.query(CatalogProduct).filter(CatalogProduct.id.in_(product_ids)).all()
    } if product_ids else {}
    pdf_lines = []
    for ln in vlines:
        prod = products.get(ln.catalog_product_id)
        pdf_lines.append({
            "catalog_product_id": ln.catalog_product_id,
            "our_product_id": ln.our_product_id,
            "vendor_product_id": prod.vendor_product_id if prod else "",
            "name": prod.vendor_product_id if prod else ln.our_product_id,
            "quantity": ln.quantity,
            "unit_price": format(ln.buying_price, "f") if show_cost else HIDDEN_COST,
            "line_total": format(Decimal(str(ln.buying_price)) * ln.quantity, "f") if show_cost else HIDDEN_COST,
        })
    pdf = render_vendor_placement_pdf(
        placement_id=placement.id,
        vendor_name=vendor.business_name,
        vendor_phone=vendor.phone,
        vendor_address=vendor.address,
        vendor_city=city_name,
        vendor_gst=vendor.gst_number,
        vendor_person=vendor.person_name,
        lines=pdf_lines,
        image_urls={},
        placed_by=placement.placed_by_name,
        placed_at=placement.placed_at,
    )
    key = vendor_order_key(slug, placement.id, with_cost=show_cost)
    upload_bytes(key, pdf, "application/pdf")
    if show_cost:
        placement.cost_document_key = key
    else:
        placement.document_key = key
    db.add(placement)
    db.flush()
    return key


def _receipt_charge_lines(receipt: StockReceipt, vendor: Vendor) -> list[dict]:
    """Vendor charges folded into this receipt, so the PDF can name each one."""
    lines: list[dict] = []
    extra = receipt.additional_charges
    if extra is not None and extra > 0:
        label = (vendor.additional_charge_label or "Additional charge").strip() or "Additional charge"
        lines.append({"label": label, "amount": format(extra, "f")})
    return lines


def generate_vendor_receipt_document(db: Session, receipt_id: int, auth: AuthContext | None = None) -> str | None:
    receipt = db.get(StockReceipt, receipt_id)
    if not receipt:
        return None
    vendor, city_name = _vendor_ctx(db, receipt.vendor_id)
    slug = vendor_folder_slug(vendor.business_name)
    rlines = db.query(StockReceiptLine).filter(StockReceiptLine.receipt_id == receipt.id).all()
    kind = "vendor_bill" if receipt.bill_status == "billed" else "vendor_receipt"
    view = present(db, kind, receipt)
    card_by_cid = {
        int(cl["catalog_product_id"]): cl
        for cl in (view.get("lines") or [])
        if isinstance(cl, dict) and cl.get("catalog_product_id") is not None
    }
    party = view.get("party") or {}
    # Total-only bills store line billed_amount as 0 — don't invent per-line amounts
    total_only = receipt.total_billed_amount is not None and all(
        (ln.billed_amount or Decimal("0")) == 0 for ln in rlines
    )
    # Regenerated fresh on every view (see callers) — see generate_vendor_placement_document
    # for why redacting per the current viewer's auth here (instead of not at all) matters.
    show_cost = can_see_cost(auth)
    pdf_lines = []
    for ln in rlines:
        card = card_by_cid.get(ln.catalog_product_id) or {}
        our_id = card.get("our_product_id") or ln.our_product_id
        vendor_pid = card.get("vendor_product_id") or ""
        if not show_cost:
            line_amt_str = HIDDEN_COST
        elif total_only:
            line_amt_str = "—"
        elif ln.billed_amount:
            line_amt_str = format(ln.billed_amount, "f")
        else:
            line_amt_str = format(Decimal(str(ln.buying_price)) * int(ln.quantity_billed or 0), "f")
        pdf_lines.append({
            "catalog_product_id": ln.catalog_product_id,
            "our_product_id": our_id,
            "vendor_product_id": vendor_pid,
            "name": vendor_pid or our_id,
            "quantity_received": ln.quantity_received,
            "quantity_billed": ln.quantity_billed,
            "unit_price": format(ln.buying_price, "f") if show_cost else HIDDEN_COST,
            "line_total": line_amt_str,
        })
    from app.services.ap_ledger import receipt_bill_amount, receipt_debit_note_total, debit_note_payable_effect
    bill_amt = receipt_bill_amount(db, receipt.id)
    dn_total = receipt_debit_note_total(db, receipt.id)
    # actual_ap_amount already includes extra cash. The PDF adds cash once more
    # below the paper bill, so the paper total must stay the vendor invoice amount.
    paper_bill = receipt.total_billed_amount if receipt.total_billed_amount is not None else bill_amt
    net = (paper_bill + dn_total).quantize(Decimal("0.01"))
    from app.services.debit_notes import infer_direction
    dn_rows = db.query(DebitNote).filter(
        DebitNote.receipt_id == receipt.id, DebitNote.deleted_at.is_(None)
    ).order_by(DebitNote.id.asc()).all()
    debit_notes_out = []
    dir_labels = {
        "short": "Short delivery",
        "extra": "Extra goods",
        "over": "Bill overcharged",
        "under": "Bill undercharged",
    }
    for dn in dn_rows:
        direction = dn.direction or infer_direction(dn.note_type, dn.quantity, dn.amount)
        dir_lbl = dir_labels.get(direction or "", "Adjustment")
        if dn.note_type == "item" and dn.our_product_id:
            label = f"{dir_lbl}: {dn.our_product_id} × {abs(dn.quantity or 0)}"
        else:
            label = f"{dir_lbl}: ₹{abs(dn.amount)}"
        effect = debit_note_payable_effect(dn.amount, dn.note_type)
        debit_notes_out.append({
            "label": label,
            "notes": dn.notes or "",
            "amount": format(effect, "f"),
            "direction": direction,
        })
    total = paper_bill
    extra_cash = None
    billed_pct = receipt.billing_pct_applied if receipt.billing_pct_applied is not None else vendor.billing_pct
    # GST (like billing %) can be one-off overridden per bill and is snapshotted onto the
    # receipt at bill time (gst_rate_pct_applied — None means "no GST for this bill",
    # since it's only ever set when vendor.gst_included was true at that moment). Falling
    # back to the vendor's *current* profile here would let a later profile edit silently
    # change the taxable-value/GST split shown on an already-issued, unrelated receipt
    # every time its PDF is regenerated (which happens on every view/print/share).
    # billing_pct_applied is only ever null on receipts billed before this snapshot
    # existed — for those, fall back to the vendor's profile same as before.
    if receipt.billing_pct_applied is not None:
        gst_included = receipt.gst_rate_pct_applied is not None
        gst_rate_pct = receipt.gst_rate_pct_applied if receipt.gst_rate_pct_applied is not None else Decimal("0")
    else:
        gst_included = vendor.gst_included
        gst_rate_pct = vendor.gst_rate_pct
    if billed_pct < 100:
        if receipt.actual_ap_amount is not None and total is not None:
            extra_cash = (receipt.actual_ap_amount - total).quantize(Decimal("0.01"))
        elif receipt.expected_extra_cash is not None:
            extra_cash = receipt.expected_extra_cash
    pdf = render_vendor_receipt_pdf(
        receipt_id=receipt.id,
        vendor_name=_card_or_live(view, view.get("party_name"), vendor.business_name),
        vendor_phone=_card_or_live(view, party.get("phone"), vendor.phone),
        vendor_address=_card_or_live(view, party.get("address"), vendor.address),
        vendor_city=_card_or_live(view, party.get("city_name"), city_name),
        vendor_gst=_card_or_live(view, party.get("gst_number"), vendor.gst_number),
        vendor_person=_card_or_live(view, party.get("person_name"), vendor.person_name),
        bill_number=view.get("bill_number") or receipt.bill_number,
        order_receipt_number=receipt.order_receipt_number,
        charge_lines=_receipt_charge_lines(receipt, vendor),
        lines=pdf_lines,
        image_urls={},
        total_billed=format(total, "f") if total is not None else None,
        debit_notes=debit_notes_out,
        net_payable=format(net, "f"),
        received_by=receipt.received_by_name,
        received_at=view.get("display_date") or receipt.received_at,
        gst_included=gst_included,
        gst_rate_pct=gst_rate_pct,
        extra_cash=format(extra_cash, "f") if extra_cash is not None else None,
    )
    key = vendor_receipt_key(slug, receipt.bill_number or f"receipt_{receipt.id}", receipt.id)
    upload_bytes(key, pdf, "application/pdf")
    receipt.receipt_document_key = key
    db.add(receipt)
    db.flush()
    return key
