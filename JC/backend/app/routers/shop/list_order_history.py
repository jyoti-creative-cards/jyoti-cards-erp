from __future__ import annotations
"""Split from app/routers/shop.py."""

import logging
import re
import unicodedata
from decimal import Decimal
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db.session import get_db
from app.deps import get_current_customer
from app.integrations.whatsapp.client import send_document, send_text, upload_media
from app.models.catalog_alternative import CatalogAlternative
from app.models.catalog_product import CatalogProduct
from app.models.customer import Customer
from app.models.customer_bill import CustomerBill, CustomerBillLine
from app.models.customer_order import CustomerOrder, CustomerOrderLine, CustomerOrderPlacement
from app.models.stock import StockBalance
from app.models.city import City
from app.models.route import Route
from app.schemas.shop import (
    CustomerOrderCreate,
    PortalPlacementPublic,
    ShopAccountMoney,
    ShopAccountProfile,
    ShopAccountPublic,
    ShopAlternativePublic,
    ShopAddonPublic,
    ShopLedgerEntryPublic,
    PortalOrderBill,
    PortalOrderItem,
    PortalOrderPublic,
    ShopOrderHistoryLine,
    ShopOrderHistoryPublic,
    ShopProductPublic,
    ShopSuggestionPublic,
)
from app.services import response_cache
from app.services.activity import log_activity
from app.services.ar_ledger import build_ar_ledger, customer_ar_totals
from app.services.catalog_addons import addon_snapshots_for_product, addon_snapshots_map
from app.services.credit_limit import credit_status
from app.services.customer_order_flow import append_or_create_portal_placement
from app.services.doc_gen import generate_customer_bill_document, generate_customer_order_document
from app.services.document_present import present
from app.services.storage import download_bytes, storage_configured
from app.services.stock_levels import stock_status_label

logger = logging.getLogger("jc.shop")

from app.routers.shop.router import router

def _visible_note(placement: CustomerOrderPlacement, order: CustomerOrder | None) -> str | None:
    from app.services.customer_selling.marking import placement_customer_marking

    return placement_customer_marking(placement, order)

@router.get("/orders/history", response_model=List[ShopOrderHistoryPublic])
def list_order_history(
    db: Session = Depends(get_db),
    customer: Customer = Depends(get_current_customer),
):
    """All orders this dealer placed (any bucket) — dealer-facing statuses only."""
    orders_by_id = {
        r.id: r
        for r in db.query(CustomerOrder).filter(CustomerOrder.customer_id == customer.id).all()
    }
    order_ids = list(orders_by_id)
    if not order_ids:
        return []
    placements = (
        db.query(CustomerOrderPlacement)
        .filter(CustomerOrderPlacement.customer_order_id.in_(order_ids), CustomerOrderPlacement.deleted_at.is_(None))
        .order_by(CustomerOrderPlacement.placed_at.desc())
        .all()
    )
    out: list[ShopOrderHistoryPublic] = []
    for p in placements:
        lines = (
            db.query(CustomerOrderLine)
            .filter(CustomerOrderLine.placement_id == p.id, CustomerOrderLine.status.in_(["active", "billed"]))
            .all()
        )
        if not lines:
            continue
        hist_lines: list[ShopOrderHistoryLine] = []
        total = Decimal("0")
        ship_sum = 0
        qty_sum = 0
        for ln in lines:
            shipped = int(ln.quantity_billed or 0)
            qty = int(ln.quantity or 0)
            ship_sum += shipped
            qty_sum += qty
            bill = _find_bill_for_line(db, customer.id, ln.catalog_product_id, p.placed_at) if shipped > 0 else None
            if bill:
                view = present(db, "customer_bill", bill)
            else:
                view = present(db, "customer_order", p)
            card_ln = _card_line_for_product(view, ln.catalog_product_id)
            our_product_id = str(card_ln.get("our_product_id") or ln.our_product_id or "")
            image_url = _image_url_from_keys(card_ln.get("image_keys") or [])
            category = card_ln.get("category")
            line_total = (ln.unit_price * ln.quantity).quantize(Decimal("0.01"))
            total += line_total
            hist_lines.append(
                ShopOrderHistoryLine(
                    catalog_product_id=ln.catalog_product_id,
                    our_product_id=our_product_id,
                    image_url=image_url,
                    quantity=qty,
                    quantity_shipped=shipped,
                    unit_price=format(ln.unit_price, "f"),
                    line_total=format(line_total, "f"),
                    category=category,
                    bill_id=bill.id if bill else None,
                    bill_number=bill.bill_number if bill else None,
                    has_bill_document=bool(bill and (bill.document_key or True)),
                )
            )
        out.append(
            ShopOrderHistoryPublic(
                id=p.id,
                placed_at=p.placed_at.isoformat(),
                status=_dealer_status(qty_sum, ship_sum),
                customer_notes=_visible_note(p, orders_by_id.get(p.customer_order_id)),
                total_amount=format(total, "f"),
                has_order_document=bool(p.document_key) or bool((p.customer_notes or "").strip()),
                lines=hist_lines,
            )
        )
    return out

@router.get("/orders", response_model=List[PortalOrderPublic])
def list_my_orders(
    db: Session = Depends(get_db),
    customer: Customer = Depends(get_current_customer),
    status: Optional[str] = Query(None),
):
    """Every order this customer placed, with confirmed / billed / dispatched."""
    orders = (
        db.query(CustomerOrder)
        .filter(
            CustomerOrder.customer_id == customer.id,
            CustomerOrder.bucket.in_(["received", "open", "cancelled", "closed"]),
        )
        .all()
    )
    if not orders:
        return []
    by_id = {o.id: o for o in orders}
    placements = (
        db.query(CustomerOrderPlacement)
        .filter(
            CustomerOrderPlacement.customer_order_id.in_(list(by_id)),
            CustomerOrderPlacement.deleted_at.is_(None),
        )
        .order_by(CustomerOrderPlacement.placed_at.desc(), CustomerOrderPlacement.id.desc())
        .all()
    )
    if not placements:
        return []
    lines = (
        db.query(CustomerOrderLine)
        .filter(
            CustomerOrderLine.placement_id.in_([p.id for p in placements]),
            CustomerOrderLine.status.in_(["active", "billed", "cancelled"]),
        )
        .order_by(CustomerOrderLine.id.asc())
        .all()
    )
    lines_by_placement: dict[int, list[CustomerOrderLine]] = {}
    for ln in lines:
        lines_by_placement.setdefault(ln.placement_id, []).append(ln)
    bills = (
        db.query(CustomerBill)
        .filter(
            CustomerBill.customer_id == customer.id,
            CustomerBill.deleted_at.is_(None),
            CustomerBill.cancelled_at.is_(None),
        )
        .all()
    )
    bill_lines: dict[int, list[CustomerBillLine]] = {}
    if bills:
        for bl in db.query(CustomerBillLine).filter(CustomerBillLine.bill_id.in_([b.id for b in bills])).all():
            bill_lines.setdefault(bl.bill_id, []).append(bl)
    want = (status or "").strip().lower()
    if want == "shipped":
        want = "dispatched"
    out: list[PortalOrderPublic] = []
    for placement in placements:
        order = by_id.get(placement.customer_order_id)
        if not order:
            continue
        own = lines_by_placement.get(placement.id) or []
        visible = [ln for ln in own if ln.status != "cancelled"] or own
        if not visible:
            continue
        linked = _bills_for_placement(placement, visible, placements, lines_by_placement, bills, bill_lines)
        qty = sum(int(ln.quantity or 0) for ln in visible if ln.status != "cancelled")
        billed = sum(int(ln.quantity_billed or 0) for ln in visible if ln.status != "cancelled")
        state = portal_order_status(
            bucket=order.bucket,
            placement_status=placement.status,
            quantity=qty,
            quantity_billed=billed,
            dispatched=any(b.freight_picked_at is not None for b in linked),
        )
        if want and want != "all" and state != want:
            continue
        total = sum((ln.unit_price * ln.quantity for ln in visible), Decimal("0")).quantize(Decimal("0.01"))
        out.append(
            PortalOrderPublic(
                id=placement.id,
                status=state,
                placed_at=placement.placed_at.isoformat(),
                customer_notes=_visible_note(placement, order),
                total_amount=format(total, "f"),
                items=[
                    PortalOrderItem(
                        catalog_product_id=ln.catalog_product_id,
                        our_product_id=ln.our_product_id,
                        quantity=int(ln.quantity or 0),
                        unit_price=format(ln.unit_price, "f"),
                    )
                    for ln in visible
                    if ln.status != "cancelled"
                ],
                bills=[
                    PortalOrderBill(
                        id=b.id,
                        bill_number=b.bill_number,
                        dispatched=b.freight_picked_at is not None,
                        receipt_number=(b.transport_receipt_number or "").strip() or None,
                    )
                    for b in linked
                ],
                has_order_document=True,
            )
        )
    return out

# Customers only shop the current catalogue. Older year groups stay in the office.
PORTAL_YEAR_GROUP = "2026-27"


def _portal_year(query):
    return query.filter(CatalogProduct.year_group == PORTAL_YEAR_GROUP)


def _alternatives_batch(db: Session, parent_ids: list[int], stock: dict[int, tuple[int, int]], wanted: int = 0) -> dict[int, List[ShopAlternativePublic]]:
    if not parent_ids:
        return {}
    rows = db.query(CatalogAlternative).filter(CatalogAlternative.product_id.in_(parent_ids)).all()
    alt_ids = {r.alternative_product_id for r in rows}
    alts = {
        a.id: a
        for a in db.query(CatalogProduct).filter(
            CatalogProduct.id.in_(alt_ids),
            CatalogProduct.is_active.is_(True),
            CatalogProduct.deleted_at.is_(None),
        ).all()
    } if alt_ids else {}
    missing_stock = [aid for aid in alt_ids if aid not in stock]
    if missing_stock:
        stock.update(_stock_map(db, missing_stock))
    grouped: dict[int, List[ShopAlternativePublic]] = {pid: [] for pid in parent_ids}
    for row in rows:
        alt_prod = alts.get(row.alternative_product_id)
        if not alt_prod or (alt_prod.year_group or "").strip() != PORTAL_YEAR_GROUP:
            continue
        qty, th = stock.get(alt_prod.id, (0, 300))
        lbl = stock_status_for_wanted(qty, wanted) if wanted else _portal_stock_status(qty, th)
        grouped.setdefault(row.product_id, []).append(
            ShopAlternativePublic(
                catalog_product_id=alt_prod.id,
                our_product_id=alt_prod.our_product_id,
                image_url=_image_url(alt_prod),
                stock_status=lbl,
                selling_price=_sell_price(alt_prod),
                quantity_on_hand=max(0, int(qty or 0)),
                category=alt_prod.category,
            )
        )
    return grouped

@router.get("/products/search", response_model=List[ShopProductPublic])
def product_search(
    q: str = Query(..., min_length=1, max_length=200),
    qty: int = Query(50, ge=1, le=100_000_000),
    db: Session = Depends(get_db),
    _customer: Customer = Depends(get_current_customer),
):
    raw = _norm_q(q)
    if not raw:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="search text empty")
    cache_key = f"shop:search:{raw.lower()}:{int(qty)}"
    cached = response_cache.get(cache_key)
    if cached is not None:
        return cached

    rows = _query_products(db, raw, 20)
    ids = [p.id for p in rows]
    stock = _stock_map(db, ids)
    addon_map = addon_snapshots_map(db, ids)
    statuses = {
        p.id: stock_status_for_wanted(stock.get(p.id, (0, 300))[0], qty)
        for p in rows
    }
    alt_map = _alternatives_batch(db, ids, stock, wanted=qty)
    out = [
        _to_shop_product(
            db,
            p,
            qty=stock.get(p.id, (0, 5))[0],
            th=stock.get(p.id, (0, 5))[1],
            addons=addon_map.get(p.id) or [],
            alts=alt_map.get(p.id) or [],
            status=statuses[p.id],
        )
        for p in rows
    ]
    payload = [x.model_dump() for x in out]
    response_cache.set(cache_key, payload, 12.0)
    return out

def _to_shop_product(
    db: Session,
    p: CatalogProduct,
    *,
    qty: int,
    th: int,
    addons: list[dict],
    alts: List[ShopAlternativePublic],
    status: str | None = None,
) -> ShopProductPublic:
    raw_lbl = status or stock_status_label(qty, th)
    lbl = raw_lbl
    from app.services.product_markings import party_shop_marking

    return ShopProductPublic(
        catalog_product_id=p.id,
        our_product_id=p.our_product_id,
        image_url=_image_url(p),
        selling_price=_sell_price(p),
        stock_status=lbl,
        category=p.category,
        year_group=p.year_group,
        marking=party_shop_marking(db, p.id),
        addons=[
            ShopAddonPublic(
                our_product_id=a["our_product_id"],
                name=a["name"],
                quantity=a["quantity"],
                unit=a.get("unit") or "pc",
                image_url=a.get("image_url") or "",
            )
            for a in addons
        ],
        quantity_on_hand=max(0, int(qty or 0)),
        alternatives=alts,
    )

@router.get("/products/suggestions", response_model=List[ShopSuggestionPublic])
def product_suggestions(
    q: str = Query(..., min_length=1, max_length=200),
    db: Session = Depends(get_db),
    _customer: Customer = Depends(get_current_customer),
):
    raw = _norm_q(q)
    if not raw:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="search text empty")
    cache_key = f"shop:suggest:{raw.lower()}"
    cached = response_cache.get(cache_key)
    if cached is not None:
        return cached

    rows = _query_products(db, raw, 25)
    stock = _stock_map(db, [r.id for r in rows])
    out = [
        ShopSuggestionPublic(
            catalog_product_id=r.id,
            our_product_id=r.our_product_id,
            image_url=_image_url(r),
            selling_price=_sell_price(r),
            stock_status=_portal_stock_status(*stock.get(r.id, (0, 5))),
            category=r.category,
        )
        for r in rows
    ]
    payload = [x.model_dump() for x in out]
    response_cache.set(cache_key, payload, 15.0)
    return out

def _query_products(db: Session, raw: str, limit: int) -> list[CatalogProduct]:
    # Customers search our item number only. Vendor codes stay off this search.
    exact_ours = (
        _portal_year(db.query(CatalogProduct))
        .filter(
            CatalogProduct.is_active.is_(True),
            CatalogProduct.deleted_at.is_(None),
            CatalogProduct.our_product_id == raw,
        )
        .limit(limit)
        .all()
    )
    if exact_ours and len(raw) >= 2:
        return _rank_products(exact_ours, raw)[:limit]
    rows = (
        _portal_year(db.query(CatalogProduct))
        .filter(CatalogProduct.is_active.is_(True), CatalogProduct.deleted_at.is_(None), _match(raw))
        .limit(80)
        .all()
    )
    return _rank_products(rows, raw)[:limit]

def _rank_products(rows: list[CatalogProduct], raw: str) -> list[CatalogProduct]:
    """Exact → prefix → contains. Avoids '4' ranking '1045' first."""
    q = (raw or "").strip().lower()

    def score(p: CatalogProduct) -> tuple:
        oid = (p.our_product_id or "").lower()
        if oid == q:
            s = 100
        elif oid.startswith(q):
            s = 90
        elif q in oid:
            s = 40
        else:
            s = 10
        return (-s, oid)

    return sorted(rows, key=score)

def _find_bill_for_line(db: Session, customer_id: int, catalog_product_id: int, placed_at) -> Optional[CustomerBill]:
    q = (
        db.query(CustomerBill)
        .join(CustomerBillLine, CustomerBillLine.bill_id == CustomerBill.id)
        .filter(
            CustomerBill.customer_id == customer_id,
            CustomerBillLine.catalog_product_id == catalog_product_id,
            CustomerBill.deleted_at.is_(None),
        )
    )
    if placed_at is not None:
        q = q.filter(CustomerBill.created_at >= placed_at)
    return q.order_by(CustomerBill.created_at.desc()).first()

def _image_url_from_keys(keys) -> str:
    for key in keys or []:
        if not key or not isinstance(key, str):
            continue
        key = key.strip()
        if not key:
            continue
        from app.routers import shop as shop_mod

        url = shop_mod.presigned_url(key)
        if url:
            return url
    return ""

def _fmt_price(val) -> str:
    if val is None:
        return "0"
    try:
        d = Decimal(str(val))
        if d <= 0:
            return "0"
        return format(d, "f")
    except Exception:
        return "0"

def _match(raw: str):
    term = f"%{raw}%"
    return or_(
        CatalogProduct.our_product_id == raw,
        CatalogProduct.our_product_id.ilike(term),
    )

def _stock_map(db: Session, product_ids: list[int]) -> dict[int, tuple[int, int]]:
    if not product_ids:
        return {}
    rows = db.query(StockBalance).filter(StockBalance.catalog_product_id.in_(product_ids)).all()
    out = {int(r.catalog_product_id): (int(r.quantity_on_hand), int(r.low_stock_threshold or 5)) for r in rows}
    for pid in product_ids:
        out.setdefault(pid, (0, 5))
    return out

def _card_line_for_product(view: dict, catalog_product_id: int) -> dict:
    for ln in view.get("lines") or []:
        if not isinstance(ln, dict):
            continue
        if int(ln.get("catalog_product_id") or 0) == int(catalog_product_id):
            return ln
    return {}

def _sell_price(prod: CatalogProduct) -> str:
    from app.services.pricing import effective_selling_price

    eff = effective_selling_price(prod.buying_price, prod.selling_price)
    if eff is not None and eff > 0:
        return _fmt_price(eff)
    return "0"

def portal_order_status(
    *,
    bucket: str,
    placement_status: str,
    quantity: int,
    quantity_billed: int,
    dispatched: bool,
) -> str:
    """new, confirmed, billed, dispatched, or cancelled."""
    if placement_status in {"cancelled", "void"} or bucket == "cancelled":
        return "cancelled"
    if quantity_billed <= 0:
        if bucket == "received" or placement_status == "received":
            return "new"
        return "confirmed"
    if dispatched:
        return "dispatched"
    return "billed"


def _bills_for_placement(placement, lines, placements, lines_by_placement, bills, bill_lines):
    """Bills that cover this order, not a later order of the same item."""
    product_ids = {int(ln.catalog_product_id) for ln in lines if int(ln.quantity_billed or 0) > 0}
    later = []
    for other in placements:
        if other.id == placement.id or other.placed_at <= placement.placed_at:
            continue
        other_products = {int(ln.catalog_product_id) for ln in lines_by_placement.get(other.id, [])}
        if product_ids & other_products:
            later.append(other.placed_at)
    window_end = min(later) if later else None
    matched = []
    seen = set()
    for bill in bills:
        if bill.id in seen:
            continue
        if bill.placement_id == placement.id:
            matched.append(bill)
            seen.add(bill.id)
            continue
        if not product_ids or bill.created_at < placement.placed_at:
            continue
        if window_end is not None and bill.created_at >= window_end:
            continue
        if any(int(bl.catalog_product_id) in product_ids for bl in bill_lines.get(bill.id, [])):
            matched.append(bill)
            seen.add(bill.id)
    matched.sort(key=lambda b: b.created_at)
    return matched


def _dealer_status(qty: int, shipped: int) -> str:
    if shipped <= 0:
        return "ordered"
    if shipped >= qty:
        return "completed"
    return "partly_sent"

def _image_url(prod: CatalogProduct | None) -> str:
    if not prod:
        return ""
    return _image_url_from_keys(prod.image_keys)

def _portal_stock_status(qty: int, th: int) -> str:
    """Dealer-facing stock. Out, low, or in. The number stays off the label."""
    return stock_status_label(qty, th)


def stock_status_for_wanted(on_hand: int, wanted: int) -> str:
    """Compare godown stock with the quantity the customer asked for.

    Zero and negative are both out of stock. A smaller positive balance is low
    stock. Enough stock is in stock.
    """
    have = int(on_hand or 0)
    need = int(wanted or 0)
    if have <= 0:
        return "out_of_stock"
    if need > have:
        return "low_stock"
    return "in_stock"

def _norm_q(q: str) -> str:
    s = unicodedata.normalize("NFKC", (q or "").strip())
    return " ".join(s.split())

def _legacy_status(dealer_st: str) -> str:
    return {"ordered": "submitted", "partly_sent": "partial", "completed": "shipped"}.get(dealer_st, "submitted")

