from __future__ import annotations

from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.deps import AuthContext, require_admin, require_permission
from app.services import reports as svc
from app.services.reports import extended as ext
from app.services.reports.expense_lines import expense_line_report
from app.services.ar_ledger import build_ar_ledger, customer_ar_totals, _customer_label
from app.services.ap_ledger import build_ap_ledger, vendor_ap_totals, _vendor_label

router = APIRouter(prefix="/reports", tags=["reports"])


@router.get("/sticker-prints")
def sticker_prints_report(
    q: str = Query("", max_length=120),
    carry: str = Query("", max_length=20),
    remaining: bool = Query(False),
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    from app.services.biz_date import ist_range_bounds_utc
    from app.services.sticker_labels import list_print_report, list_unprinted_packed, print_payload

    start, end = ist_range_bounds_utc(from_date, to_date)
    if remaining:
        return {"items": list_unprinted_packed(db, q=q, carry=carry, start=start, end=end)}
    rows = list_print_report(db, q=q, carry=carry, start=start, end=end)
    return {"items": [print_payload(row) for row in rows]}


@router.get("/day-bills")
def day_bills_report(
    day: date = Query(..., description="Bill date, YYYY-MM-DD"),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return svc.list_day_bills(db, day)


@router.get("/transport-bills")
def transport_bills_report(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return {"items": svc.list_transport_bills(db, from_date, to_date)}


@router.get("/sales")
def sales_report(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return {"items": svc.list_sales(db, from_date, to_date)}


@router.get("/purchases")
def purchases_report(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return {"items": svc.list_purchases(db, from_date, to_date)}


@router.get("/payments")
def payments_report(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return {"items": svc.list_payments(db, from_date, to_date)}


@router.get("/payment-accounts")
def payment_accounts_report(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    mode: str = Query("", max_length=80),
    party: str = Query("", max_length=120),
    product: str = Query("", max_length=120),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return svc.payment_account_report(
        db, from_date, to_date, mode=mode, party=party, product=product,
    )


@router.get("/daybook")
def daybook_report(
    day: Optional[date] = Query(None, description="YYYY-MM-DD, one day. Ignored when from_date or to_date is set."),
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    if from_date is None and to_date is None:
        return svc.daybook(db, day)
    return svc.daybook(db, from_date=from_date, to_date=to_date)


@router.get("/item-sales")
def item_sales(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return {"items": ext.item_wise_sales(db, from_date, to_date)}


@router.get("/item-purchases")
def item_purchases(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return {"items": ext.item_wise_purchases(db, from_date, to_date)}


@router.get("/customer-sales")
def customer_sales(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return {"items": ext.customer_wise_sales(db, from_date, to_date)}


@router.get("/vendor-purchases")
def vendor_purchases(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return {"items": ext.vendor_wise_purchases(db, from_date, to_date)}


@router.get("/ageing/ar")
def ageing_ar(
    as_of: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    from app.services import response_cache
    key = f"ageing_ar:{as_of or 'today'}"
    hit = response_cache.get(key)
    if hit is not None:
        return hit
    data = ext.ageing_ar(db, as_of)
    response_cache.set(key, data, ttl_seconds=30.0)
    return data


@router.get("/ageing/ap")
def ageing_ap(
    as_of: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    from app.services import response_cache
    key = f"ageing_ap:{as_of or 'today'}"
    hit = response_cache.get(key)
    if hit is not None:
        return hit
    data = ext.ageing_ap(db, as_of)
    response_cache.set(key, data, ttl_seconds=30.0)
    return data


@router.get("/stock/journals")
def stock_journal_report(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    kind: str = Query("all"),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    from app.services.stock_journal import list_journal_report

    return list_journal_report(db, from_date, to_date, kind)


@router.get("/stock/group-summary")
def stock_group_summary_report(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    year_group: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return ext.stock_group_summary(db, from_date, to_date, year_group=year_group)


@router.get("/stock/billed-items")
def billed_items_report(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return ext.billed_item_outward(db, from_date, to_date)


@router.get("/items-without-album")
def items_without_album_report(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    from app.services.reports.items_without_album import items_without_album
    return items_without_album(db, from_date, to_date)


@router.get("/items-without-album/pdf")
def items_without_album_pdf(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    from fastapi.responses import Response
    from app.services.reports.items_without_album import render_items_without_album_pdf

    pdf = render_items_without_album_pdf(db, from_date, to_date)
    label = f"{from_date or 'start'}-to-{to_date or 'now'}"
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="items-without-album-{label}.pdf"'},
    )


@router.get("/confirmed-orders")
def confirmed_orders_report(
    on: Optional[date] = Query(None, description="One IST day. Ignored when from_date or to_date is set."),
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    hide_catalogs: bool = Query(False),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    from app.services.reports.confirmed_orders import confirmed_order_report
    if from_date or to_date:
        on = None
    return confirmed_order_report(db, on=on, from_date=from_date, to_date=to_date, hide_catalogs=hide_catalogs)


@router.get("/confirmed-orders/pdf")
def confirmed_orders_pdf(
    on: Optional[date] = Query(None),
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    hide_catalogs: bool = Query(False),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    from fastapi.responses import Response
    from app.services.reports.confirmed_orders import render_confirmed_orders_pdf

    if from_date or to_date:
        on = None
    pdf = render_confirmed_orders_pdf(db, on=on, from_date=from_date, to_date=to_date, hide_catalogs=hide_catalogs)
    label = "all" if on is None and not from_date and not to_date else (on.isoformat() if on else f"{from_date or to_date}-to-{to_date or from_date}")
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="confirmed-orders-{label}.pdf"'},
    )


@router.get("/vendor-orders")
def vendor_order_report(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    year_group: str = Query("2026-27"),
    include_dcu: bool = Query(False),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    from app.services.reports.vendor_order_report import vendor_order_report as build
    return build(db, from_date, to_date, year_group=year_group, include_dcu=include_dcu)


@router.get("/stock/summary")
def stock_summary(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    albums: Optional[list[str]] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return ext.stock_wise(db, from_date, to_date, albums)


@router.get("/stock/valuation")
def stock_valuation(db: Session = Depends(get_db), auth: AuthContext = Depends(require_admin)):
    return ext.stock_valuation(db)


@router.get("/stock/movers")
def stock_movers(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return ext.stock_movers(db, from_date, to_date)


@router.get("/stock/low")
def stock_low(
    threshold: Optional[int] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return {"items": ext.low_stock(db, threshold)}


@router.get("/returns-register")
def returns_register(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return {"items": ext.returns_register(db, from_date, to_date)}


@router.get("/debit-notes-register")
def debit_notes_register(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return {"items": ext.debit_note_register(db, from_date, to_date)}


@router.get("/gst/sales")
def gst_sales(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return {"items": ext.gst_sales_register(db, from_date, to_date)}


@router.get("/gst/purchases")
def gst_purchases(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return {"items": ext.gst_purchase_register(db, from_date, to_date)}


@router.get("/cashbook")
def cashbook_report(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return ext.cashbook(db, from_date, to_date)


@router.get("/expense-by-category")
def expense_by_category(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return {"items": ext.expense_by_category(db, from_date, to_date)}


@router.get("/expense-lines")
def expense_lines_report(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    category: str = Query(""),
    source_id: Optional[int] = Query(None),
    head_id: Optional[int] = Query(None),
    subhead_id: Optional[int] = Query(None),
    payment_mode_id: Optional[int] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return expense_line_report(
        db,
        date_from=from_date,
        date_to=to_date,
        head_id=head_id,
        subhead_id=subhead_id,
        payment_mode_id=payment_mode_id,
        category=category,
        source_id=source_id,
    )


@router.get("/pnl")
def pnl_report(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return ext.pnl_detail(db, from_date, to_date)


@router.get("/ledgers/customers")
def ledger_customers(db: Session = Depends(get_db), auth: AuthContext = Depends(require_admin)):
    from app.services import response_cache
    hit = response_cache.get("ledger_customers")
    if hit is not None:
        return hit
    data = {"items": svc.list_ledger_customers(db)}
    response_cache.set("ledger_customers", data, ttl_seconds=20.0)
    return data


@router.get("/ledgers/vendors")
def ledger_vendors(db: Session = Depends(get_db), auth: AuthContext = Depends(require_admin)):
    from app.services import response_cache
    hit = response_cache.get("ledger_vendors")
    if hit is not None:
        return hit
    data = {"items": svc.list_ledger_vendors(db)}
    response_cache.set("ledger_vendors", data, ttl_seconds=20.0)
    return data


@router.get("/ledgers/products")
def ledger_products(db: Session = Depends(get_db), auth: AuthContext = Depends(require_admin)):
    return {"items": svc.list_ledger_products(db)}


@router.get("/ledgers/staff")
def ledger_staff(db: Session = Depends(get_db), auth: AuthContext = Depends(require_admin)):
    return {"items": ext.list_ledger_staff(db)}


@router.get("/ledgers/freight")
def ledger_freight(db: Session = Depends(get_db), auth: AuthContext = Depends(require_admin)):
    return {"items": ext.list_ledger_freight(db)}


@router.get("/ledgers/expenses")
def ledger_expenses(db: Session = Depends(get_db), auth: AuthContext = Depends(require_admin)):
    return {"items": ext.list_ledger_expenses(db)}


@router.get("/ledgers/routes")
def ledger_routes(db: Session = Depends(get_db), auth: AuthContext = Depends(require_admin)):
    return {"items": ext.list_ledger_routes(db)}


@router.get("/ledgers/cash")
def ledger_cash_list(db: Session = Depends(get_db), auth: AuthContext = Depends(require_admin)):
    return {"items": [{"id": 0, "label": "Cash", "outstanding": "—"}]}


@router.get("/ledgers/customers/{customer_id}")
def ledger_customer_detail(customer_id: int, db: Session = Depends(get_db), auth: AuthContext = Depends(require_admin)):
    from app.models.customer import Customer

    c = db.get(Customer, customer_id)
    if not c or c.deleted_at:
        raise HTTPException(404, "customer not found")
    totals = customer_ar_totals(db, customer_id)
    return {
        "party_type": "customer",
        "party_id": customer_id,
        "party_label": _customer_label(db, customer_id),
        "outstanding": format(totals["outstanding"], "f"),
        "opening_total": format(totals["opening_total"], "f"),
        "bill_total": format(totals["bill_total"], "f"),
        "payment_total": format(totals["payment_total"], "f"),
        "credit_total": format(totals["credit_total"], "f"),
        "entries": build_ar_ledger(db, customer_id),
    }


@router.get("/ledgers/vendors/{vendor_id}")
def ledger_vendor_detail(vendor_id: int, db: Session = Depends(get_db), auth: AuthContext = Depends(require_admin)):
    from app.models.vendor import Vendor

    v = db.get(Vendor, vendor_id)
    if not v or v.deleted_at:
        raise HTTPException(404, "vendor not found")
    totals = vendor_ap_totals(db, vendor_id)
    return {
        "party_type": "vendor",
        "party_id": vendor_id,
        "party_label": _vendor_label(db, vendor_id),
        "outstanding": format(totals["outstanding"], "f"),
        "opening_total": format(totals["opening_total"], "f"),
        "bill_total": format(totals["bill_total"], "f"),
        "payment_total": format(totals["payment_total"], "f"),
        "debit_note_total": format(totals["debit_note_total"], "f"),
        "entries": build_ap_ledger(db, vendor_id, auth=auth),
    }


@router.get("/ledgers/products/{catalog_product_id}")
def ledger_product_detail(
    catalog_product_id: int,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    data = svc.product_stock_ledger(db, catalog_product_id)
    if not data:
        raise HTTPException(404, "product not found")
    return {"party_type": "product", **data}


@router.get("/ledgers/staff/{staff_id}")
def ledger_staff_detail(
    staff_id: int,
    actor_name: Optional[str] = Query(None),
    actor_type: str = Query("staff"),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    if actor_type == "admin":
        data = ext.staff_activity_ledger(db, staff_id=None, actor_name=actor_name or "admin", actor_type="admin")
    else:
        data = ext.staff_activity_ledger(db, staff_id=staff_id)
    if not data:
        raise HTTPException(404, "staff not found")
    return data


@router.get("/ledgers/freight/{agent_id}")
def ledger_freight_detail(agent_id: int, db: Session = Depends(get_db), auth: AuthContext = Depends(require_admin)):
    data = ext.freight_ledger_detail(db, agent_id)
    if not data:
        raise HTTPException(404, "freight agent not found")
    return data


@router.get("/ledgers/expense-book")
def ledger_expense_book(
    category: str = Query(...),
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return ext.expense_ledger_detail(db, category, from_date, to_date)


@router.get("/ledgers/expenses/{category}")
def ledger_expense_detail(
    category: str,
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return ext.expense_ledger_detail(db, category, from_date, to_date)


@router.get("/ledgers/routes/{route_id}")
def ledger_route_detail(route_id: int, db: Session = Depends(get_db), auth: AuthContext = Depends(require_admin)):
    data = ext.route_ledger_detail(db, route_id)
    if not data:
        raise HTTPException(404, "route not found")
    return data


class MarkingApplyIn(BaseModel):
    marking: str = ""
    product_ids: list[int] = Field(default_factory=list)
    show_to_party: bool = False


class MarkingAssignIn(BaseModel):
    marking: str
    product_ids: list[int] = Field(default_factory=list)
    starts_on: date
    ends_on: date
    show_to_party: bool = False


class MarkingEditIn(BaseModel):
    marking: str
    starts_on: date
    ends_on: date
    show_to_party: Optional[bool] = None


class MarkingPartyIn(BaseModel):
    product_id: int
    show_to_party: bool = False


class MarkingRenameIn(BaseModel):
    old_marking: str
    new_marking: str


@router.get("/product-markings/assignments")
def product_marking_assignments(
    q: str = Query("", max_length=120),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("catalog.read")),
):
    from app.services.product_markings import list_assignments
    return {"items": list_assignments(db, q=q)}


@router.post("/product-markings/assign", status_code=201)
def product_markings_assign(
    body: MarkingAssignIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("catalog.write")),
):
    from app.services import response_cache
    from app.services.product_markings import assign_marking
    try:
        count = assign_marking(
            db, body.product_ids, body.marking, body.starts_on, body.ends_on, show_to_party=body.show_to_party,
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from None
    db.commit()
    response_cache.invalidate("catalog:")
    response_cache.invalidate("stock:")
    response_cache.invalidate("shop:")
    return {"assigned": count}


@router.patch("/product-markings/{marking_id}")
def product_marking_edit(
    marking_id: int,
    body: MarkingEditIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("catalog.write")),
):
    from app.services import response_cache
    from app.services.product_markings import update_marking
    try:
        update_marking(
            db, marking_id, text=body.marking, starts_on=body.starts_on, ends_on=body.ends_on,
            show_to_party=body.show_to_party,
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from None
    db.commit()
    response_cache.invalidate("catalog:")
    response_cache.invalidate("stock:")
    response_cache.invalidate("shop:")
    return {"ok": True}


@router.delete("/product-markings/{marking_id}")
def product_marking_delete(
    marking_id: int,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("catalog.write")),
):
    from app.services import response_cache
    from app.services.product_markings import delete_marking
    try:
        delete_marking(db, marking_id)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from None
    db.commit()
    response_cache.invalidate("catalog:")
    response_cache.invalidate("stock:")
    response_cache.invalidate("shop:")
    return {"ok": True}


@router.get("/product-markings/product/{product_id}")
def product_marking_history(
    product_id: int,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("catalog.read")),
):
    from app.services.product_markings import marking_history

    return {"items": marking_history(db, product_id)}


@router.post("/product-markings/party")
def product_marking_party(
    body: MarkingPartyIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("catalog.write")),
):
    from app.services import response_cache
    from app.services.product_markings import set_show_to_party

    try:
        count = set_show_to_party(db, body.product_id, body.show_to_party)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from None
    db.commit()
    response_cache.invalidate("catalog:")
    response_cache.invalidate("stock:")
    response_cache.invalidate("shop:")
    return {"updated": count}


@router.get("/product-markings")
def product_markings_report(
    q: str = Query("", max_length=120),
    marked: str = Query("all", pattern="^(all|marked|unmarked)$"),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    from app.services.product_markings import list_product_markings

    return list_product_markings(db, q=q, marked=marked)


@router.post("/product-markings/apply")
def product_markings_apply(
    body: MarkingApplyIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("catalog.write")),
):
    from app.services import response_cache
    from app.services.product_markings import apply_marking

    try:
        count = apply_marking(db, body.product_ids, body.marking, show_to_party=body.show_to_party)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from None
    response_cache.invalidate("catalog:")
    response_cache.invalidate("stock:")
    return {"updated": count}


@router.post("/product-markings/rename")
def product_markings_rename(
    body: MarkingRenameIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    from app.services import response_cache
    from app.services.product_markings import rename_marking

    try:
        count = rename_marking(db, body.old_marking, body.new_marking)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from None
    response_cache.invalidate("catalog:")
    response_cache.invalidate("stock:")
    return {"updated": count}


@router.get("/ledgers/cash/book")
def ledger_cash_detail(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return ext.cash_ledger_detail(db, from_date, to_date)


@router.get("/ledgers/city")
def ledger_city(
    city: str = Query("", max_length=200),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    from app.services.reports.city_ledger import parties_in_city

    return parties_in_city(db, city)


@router.get("/ledgers/city/pdf")
def ledger_city_pdf(
    city_id: int,
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    from fastapi.responses import Response

    from app.services.reports.city_ledger import city_ledgers_pdf

    try:
        data, name = city_ledgers_pdf(db, city_id, from_date, to_date)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from None
    filename = f"{name.lower().replace(' ', '-')}-ledgers.pdf"
    return Response(
        content=data,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/ledgers/city/excel")
def ledger_city_excel(
    city_id: int,
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    from fastapi.responses import Response

    from app.services.reports.city_ledger import city_ledgers_xlsx

    try:
        data, name = city_ledgers_xlsx(db, city_id, from_date, to_date)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from None
    filename = f"{name.lower().replace(' ', '-')}-ledgers.xlsx"
    return Response(
        content=data,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
