"""Admin-only analytics. Staff cannot open these numbers."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.deps import AuthContext, require_admin
from app.services.analytics import core, pdf, range_reports

router = APIRouter(prefix="/analytics", tags=["analytics"])


class PercentIn(BaseModel):
    percent: Decimal = Field(ge=0, le=10000)


def _pdf(name: str, payload: bytes) -> Response:
    return Response(
        content=payload,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{name}.pdf"'},
    )


@router.get("/filters")
def filters(db: Session = Depends(get_db), auth: AuthContext = Depends(require_admin)):
    return core.filter_choices(db)


@router.get("/stock")
def stock(
    from_date: Optional[date] = Query(None),
    year_group: str = Query("", max_length=30),
    categories: Optional[list[str]] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return core.stock_report(db, from_date=from_date, categories=categories or [], year_group=year_group)


@router.get("/stock/pdf")
def stock_pdf(
    from_date: Optional[date] = Query(None),
    year_group: str = Query("", max_length=30),
    categories: Optional[list[str]] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return _pdf("stock-management", pdf.stock_pdf(db, from_date=from_date, categories=categories or [], year_group=year_group))


@router.get("/sales")
def sales(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return core.sale_balance_report(db, from_date=from_date, to_date=to_date)


@router.get("/sales/pdf")
def sales_pdf(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return _pdf("sale-to-balance", pdf.sale_pdf(db, from_date=from_date, to_date=to_date))


@router.get("/parties")
def parties(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return core.party_activity_report(db, from_date=from_date, to_date=to_date)


@router.get("/parties/pdf")
def parties_pdf(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return _pdf("parties", pdf.party_pdf(db, from_date=from_date, to_date=to_date))


@router.get("/threshold")
def threshold(
    q: str = Query("", max_length=120),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return core.threshold_list(db, q=q)


@router.get("/threshold/pdf")
def threshold_pdf(
    q: str = Query("", max_length=120),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return _pdf("item-threshold", pdf.threshold_pdf(db, q=q))


@router.get("/threshold/{product_id}")
def threshold_one(
    product_id: int,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    row = core.threshold_detail(db, product_id)
    if row is None:
        raise HTTPException(404, "Item not found")
    return row


@router.patch("/threshold/{product_id}")
def threshold_set(
    product_id: int,
    body: PercentIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    row = core.set_threshold(db, product_id, body.percent)
    if row is None:
        raise HTTPException(404, "Item not found")
    db.commit()
    return row


@router.post("/threshold/defaults")
def threshold_defaults(
    body: PercentIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    count = core.set_default_threshold(db, body.percent)
    db.commit()
    return {"updated": count, "percent": f"{body.percent:.2f}"}


# ---- Date-range reports. Admin only: ordinary staff are refused. ----

def require_admin_only(auth: AuthContext = Depends(require_admin)) -> AuthContext:
    if not auth.is_admin:
        raise HTTPException(403, "Admin only")
    return auth


def _xlsx(name: str, payload: bytes) -> Response:
    return Response(
        content=payload,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{name}.xlsx"'},
    )


def _build(db: Session, kind: str, q: str, customer_id: Optional[int], from_date, to_date) -> dict:
    if kind == "receipts":
        return range_reports.receipts_report(db, from_date=from_date, to_date=to_date)
    if kind == "bills":
        return range_reports.bills_report(db, from_date=from_date, to_date=to_date)
    if kind == "purchases":
        return range_reports.purchases_report(db, from_date=from_date, to_date=to_date)
    return range_reports.party_report(db, q=q, customer_id=customer_id, from_date=from_date, to_date=to_date)


def _range_routes(kind: str) -> None:
    def data(
        from_date: Optional[date] = Query(None),
        to_date: Optional[date] = Query(None),
        q: str = Query("", max_length=120),
        customer_id: Optional[int] = Query(None),
        db: Session = Depends(get_db),
        auth: AuthContext = Depends(require_admin_only),
    ):
        return _build(db, kind, q, customer_id, from_date, to_date)

    def as_pdf(
        from_date: Optional[date] = Query(None),
        to_date: Optional[date] = Query(None),
        q: str = Query("", max_length=120),
        customer_id: Optional[int] = Query(None),
        db: Session = Depends(get_db),
        auth: AuthContext = Depends(require_admin_only),
    ):
        return _pdf(kind, range_reports.report_pdf(kind, _build(db, kind, q, customer_id, from_date, to_date)))

    def as_xlsx(
        from_date: Optional[date] = Query(None),
        to_date: Optional[date] = Query(None),
        q: str = Query("", max_length=120),
        customer_id: Optional[int] = Query(None),
        db: Session = Depends(get_db),
        auth: AuthContext = Depends(require_admin_only),
    ):
        return _xlsx(kind, range_reports.report_xlsx(kind, _build(db, kind, q, customer_id, from_date, to_date)))

    router.add_api_route(f"/{kind}", data, methods=["GET"])
    router.add_api_route(f"/{kind}/pdf", as_pdf, methods=["GET"])
    router.add_api_route(f"/{kind}/xlsx", as_xlsx, methods=["GET"])


for _kind in ("receipts", "bills", "party", "purchases"):
    _range_routes(_kind)
