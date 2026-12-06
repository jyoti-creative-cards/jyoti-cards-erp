"""Download / print PDFs + WhatsApp share for bills, statements, daybook, ageing."""

from __future__ import annotations

import logging
import re
import threading
import uuid
from datetime import date, datetime, timezone
from io import BytesIO
from typing import Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.deps import AuthContext, get_auth_context, require_admin, require_permission
from app.integrations.whatsapp.client import send_document, upload_media, wa_me_link
from app.models.customer import Customer
from app.models.customer_bill import CustomerBill
from app.models.freight_agent import FreightAgent, FreightLedgerEntry
from app.models.vendor import Vendor
from app.services.activity import log_from_auth
from app.services.doc_jobs import bill_file_pdf_bytes, bill_pdf_bytes
from app.services.reports.pdfs import (
    render_ageing_pdf,
    render_ap_statement_pdf,
    render_ar_statement_pdf,
    render_daybook_pdf,
    render_expense_lines_pdf,
    render_freight_payment_pdf,
    render_freight_statement_pdf,
    render_payment_accounts_pdf,
    render_sales_pdf,
    statement_pdf_filename,
)
from app.services.stock_summary_pdf import render_stock_summary_pdf
router = APIRouter(prefix="/share", tags=["share"])


def bill_download_name(bill_number: str | None, party_name: str | None) -> str:
    def clean(value: str | None) -> str:
        text = re.sub(r'[\\/:*?"<>|\r\n]+', " ", value or "")
        return re.sub(r"\s+", " ", text).strip()[:80]

    number = clean(bill_number) or "bill"
    party = clean(party_name)
    stem = f"{number}_{party}" if party else number
    return f"{stem}.pdf"


def _pdf_response(data: bytes, filename: str) -> Response:
    safe = filename.replace('"', "").replace("\r", "").replace("\n", "")
    ascii_name = safe.encode("ascii", "ignore").decode() or "bill.pdf"
    headers = {
        "Content-Disposition": (
            f'inline; filename="{ascii_name}"; filename*=UTF-8\'\'{quote(safe)}'
        ),
    }
    return Response(content=data, media_type="application/pdf", headers=headers)


def _duplicate_bill_pdf(db: Session, bill_id: int) -> bytes | None:
    """Render one duplicate. Hold the bill row — the PDF lives on that object only."""
    from app.services.doc_gen import generate_customer_bill_document

    bill = db.get(CustomerBill, bill_id)
    if bill is None:
        return None
    generate_customer_bill_document(
        db, bill_id, copies=1, with_labels=True, persist=False, copy_label="DUPLICATE",
    )
    fresh = getattr(bill, "_pdf_bytes", None)
    return fresh or None


@router.get("/bills/duplicates.pdf")
def duplicate_day_pdf(
    day: date = Query(...),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("customer_orders.read")),
):
    """Every invoice of one day, each page headed DUPLICATE. The bill button stays ORIGINAL."""
    from pypdf import PdfWriter

    bills = (
        db.query(CustomerBill)
        .filter(
            CustomerBill.deleted_at.is_(None),
            CustomerBill.cancelled_at.is_(None),
            CustomerBill.bill_date == day,
        )
        .order_by(CustomerBill.id.asc())
        .all()
    )
    writer = PdfWriter()
    for bill in bills:
        fresh = _duplicate_bill_pdf(db, int(bill.id))
        if fresh:
            writer.append(BytesIO(fresh))
    if not writer.pages:
        raise HTTPException(404, "no invoices on that date")
    out = BytesIO()
    writer.write(out)
    return _pdf_response(out.getvalue(), f"duplicates-{day.isoformat()}.pdf")


_dup_guard = threading.Lock()
_dup_jobs: dict[str, dict] = {}


def _dup_job(job_id: str) -> dict | None:
    with _dup_guard:
        job = _dup_jobs.get(job_id)
        return dict(job) if job else None


def _dup_update(job_id: str, **fields) -> None:
    with _dup_guard:
        job = _dup_jobs.get(job_id)
        if job is not None:
            job.update(fields)


def _build_duplicate_day(job_id: str, bill_ids: list[int]) -> None:
    from pypdf import PdfWriter

    from app.db.session import SessionLocal

    db = SessionLocal()
    writer = PdfWriter()
    failed: list[str] = []
    try:
        for index, bill_id in enumerate(bill_ids, 1):
            try:
                fresh = _duplicate_bill_pdf(db, bill_id)
                if fresh:
                    writer.append(BytesIO(fresh))
                else:
                    failed.append(str(bill_id))
            except Exception:
                logging.getLogger(__name__).exception("duplicate invoice %s", bill_id)
                failed.append(str(bill_id))
            finally:
                db.rollback()
            _dup_update(job_id, done=index)
        if not writer.pages:
            _dup_update(job_id, state="error", error="Could not build the invoices")
            return
        out = BytesIO()
        writer.write(out)
        _dup_update(job_id, state="ready", pdf=out.getvalue(), failed=failed)
    except Exception:
        logging.getLogger(__name__).exception("duplicate day %s", job_id)
        _dup_update(job_id, state="error", error="Could not build the invoices")
    finally:
        db.close()


def _drop_old_duplicate_jobs() -> None:
    cutoff = datetime.now(timezone.utc).timestamp() - 900
    with _dup_guard:
        stale = [key for key, job in _dup_jobs.items() if float(job.get("created") or 0) < cutoff]
        for key in stale:
            _dup_jobs.pop(key, None)


@router.post("/bills/duplicates/start")
def start_duplicate_day_pdf(
    day: date = Query(...),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("customer_orders.read")),
):
    """Build one day's invoices in the background so the print window can stay open."""
    bill_ids = [
        int(row[0])
        for row in (
            db.query(CustomerBill.id)
            .filter(
                CustomerBill.deleted_at.is_(None),
                CustomerBill.cancelled_at.is_(None),
                CustomerBill.bill_date == day,
            )
            .order_by(CustomerBill.id.asc())
            .all()
        )
    ]
    if not bill_ids:
        raise HTTPException(404, "no invoices on that date")
    _drop_old_duplicate_jobs()
    job_id = uuid.uuid4().hex
    with _dup_guard:
        _dup_jobs[job_id] = {
            "state": "running",
            "done": 0,
            "total": len(bill_ids),
            "error": "",
            "failed": [],
            "pdf": None,
            "created": datetime.now(timezone.utc).timestamp(),
            "filename": f"duplicates-{day.isoformat()}.pdf",
        }
    threading.Thread(target=_build_duplicate_day, args=(job_id, bill_ids), daemon=True).start()
    return {"job_id": job_id, "total": len(bill_ids), "state": "running", "done": 0}


@router.get("/bills/duplicates/jobs/{job_id}")
def duplicate_day_status(
    job_id: str,
    auth: AuthContext = Depends(require_permission("customer_orders.read")),
):
    job = _dup_job(job_id)
    if not job:
        raise HTTPException(404, "print job not found")
    return {
        "state": job.get("state") or "running",
        "done": int(job.get("done") or 0),
        "total": int(job.get("total") or 0),
        "error": job.get("error") or "",
        "failed": job.get("failed") or [],
    }


@router.get("/bills/duplicates/jobs/{job_id}/file")
def duplicate_day_file(
    job_id: str,
    auth: AuthContext = Depends(require_permission("customer_orders.read")),
):
    job = _dup_job(job_id)
    if not job:
        raise HTTPException(404, "print job not found")
    if job.get("state") != "ready" or not job.get("pdf"):
        raise HTTPException(409, "invoices are still being prepared")
    return _pdf_response(job["pdf"], job.get("filename") or "duplicates.pdf")


@router.get("/bills/{bill_id}/pdf")
def bill_pdf(
    bill_id: int,
    layout: str = Query("print"),
    db: Session = Depends(get_db),
    # Customer bill PDFs carry customer address/GST/outstanding — vendor_orders.read
    # was accepted here too, letting vendor-only staff pull arbitrary customer bill
    # PDFs (only frontend caller is the customer-orders hub; no vendor-side use).
    auth: AuthContext = Depends(require_permission("customer_orders.read")),
):
    bill = db.get(CustomerBill, bill_id)
    if not bill:
        raise HTTPException(404, "bill not found")
    customer = db.get(Customer, bill.customer_id)
    party = customer.business_name if customer else ""
    # Print is one copy headed ORIGINAL. Saving a copy is one unlabeled bill.
    if (layout or "print").strip().lower() == "file":
        data = bill_file_pdf_bytes(db, bill_id)
    else:
        data = bill_pdf_bytes(db, bill_id)
    bill = db.get(CustomerBill, bill_id)
    if not data or not bill:
        raise HTTPException(500, "could not generate bill PDF")
    return _pdf_response(data, bill_download_name(bill.bill_number, party))


@router.get("/statements/ar/{customer_id}/pdf")
def ar_statement_pdf(
    customer_id: int,
    details: bool = Query(False),
    day: Optional[date] = Query(None),
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    include_agent: bool = Query(False),
    order: str = Query("oldest"),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_permission("ar.read")),
):
    cust = db.get(Customer, customer_id)
    if not cust:
        raise HTTPException(404, "customer not found")
    from app.services.ar_ledger import build_ar_ledger
    entries = build_ar_ledger(db, customer_id)
    name = statement_pdf_filename(cust.business_name, entries)
    return _pdf_response(
        render_ar_statement_pdf(
            db, customer_id, details=details, day=day, from_date=from_date, to_date=to_date,
            include_agent=include_agent, newest_first=(order or "").strip().lower() == "newest",
        ),
        name,
    )


@router.get("/statements/ap/{vendor_id}/pdf")
def ap_statement_pdf(
    vendor_id: int,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    if not db.get(Vendor, vendor_id):
        raise HTTPException(404, "vendor not found")
    return _pdf_response(render_ap_statement_pdf(db, vendor_id), f"ap_{vendor_id}.pdf")


@router.get("/daybook/pdf")
def daybook_pdf(
    day: Optional[date] = Query(None),
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    if from_date is None and to_date is None and day is not None:
        from_date = to_date = day
    pdf = render_daybook_pdf(db, from_date=from_date, to_date=to_date)
    if from_date and to_date and from_date != to_date:
        name = f"daybook_{from_date.isoformat()}_{to_date.isoformat()}.pdf"
    elif from_date or to_date:
        name = f"daybook_{(from_date or to_date).isoformat()}.pdf"
    else:
        name = "daybook.pdf"
    return _pdf_response(pdf, name)


@router.get("/expense-lines/pdf")
def expense_lines_pdf(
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
    pdf = render_expense_lines_pdf(
        db,
        from_date,
        to_date,
        category,
        source_id,
        head_id,
        subhead_id,
        payment_mode_id,
    )
    if from_date and to_date:
        name = f"expenses_{from_date.isoformat()}_{to_date.isoformat()}.pdf"
    else:
        name = "expenses.pdf"
    return _pdf_response(pdf, name)


@router.get("/sales/pdf")
def sales_pdf(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    pdf = render_sales_pdf(db, from_date=from_date, to_date=to_date)
    if from_date and to_date and from_date != to_date:
        name = f"sales_{from_date.isoformat()}_{to_date.isoformat()}.pdf"
    elif from_date or to_date:
        name = f"sales_{(from_date or to_date).isoformat()}.pdf"
    else:
        name = "sales.pdf"
    return _pdf_response(pdf, name)


@router.get("/payment-accounts/pdf")
def payment_accounts_pdf(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    mode: str = Query("", max_length=80),
    party: str = Query("", max_length=120),
    product: str = Query("", max_length=120),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    pdf = render_payment_accounts_pdf(
        db, from_date=from_date, to_date=to_date, mode=mode, party=party, product=product,
    )
    name = "payment-accounts.pdf"
    if from_date and to_date:
        name = f"payments_{from_date.isoformat()}_{to_date.isoformat()}.pdf"
    return _pdf_response(pdf, name)


@router.get("/stock-summary/pdf")
def stock_summary_pdf(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    year_group: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    pdf = render_stock_summary_pdf(db, from_date, to_date, year_group=year_group)
    if from_date and to_date and from_date != to_date:
        name = f"stock_summary_{from_date.isoformat()}_{to_date.isoformat()}.pdf"
    elif from_date or to_date:
        name = f"stock_summary_{(from_date or to_date).isoformat()}.pdf"
    else:
        name = "stock_summary.pdf"
    return _pdf_response(pdf, name)


@router.get("/ageing/pdf")
def ageing_pdf(
    side: str = Query("ar", pattern="^(ar|ap)$"),
    as_of: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    return _pdf_response(render_ageing_pdf(db, side, as_of), f"ageing_{side}.pdf")


@router.get("/statements/freight/{agent_id}/pdf")
def freight_statement_pdf(
    agent_id: int,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    if not db.get(FreightAgent, agent_id):
        raise HTTPException(404, "freight agent not found")
    return _pdf_response(render_freight_statement_pdf(db, agent_id), f"freight_{agent_id}.pdf")


@router.get("/freight-payments/{entry_id}/pdf")
def freight_payment_pdf(
    entry_id: int,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_admin),
):
    entry = db.get(FreightLedgerEntry, entry_id)
    if not entry or entry.entry_type not in ("settlement", "advance"):
        raise HTTPException(404, "freight payment not found")
    if entry.document_key:
        from app.services.storage import download_bytes

        data = download_bytes(entry.document_key)
        if data:
            return _pdf_response(data, f"freight_pay_{entry_id}.pdf")
    try:
        pdf = render_freight_payment_pdf(db, agent_id=entry.freight_agent_id, entry_id=entry.id)
    except ValueError as e:
        raise HTTPException(404, str(e)) from e
    return _pdf_response(pdf, f"freight_pay_{entry_id}.pdf")


class WhatsAppShareIn(BaseModel):
    phone: Optional[str] = None
    caption: str = ""
    kind: str = Field(
        ...,
        description="bill|ar_statement|ap_statement|daybook|ageing|freight_statement|freight_payment",
    )
    id: Optional[int] = None
    day: Optional[date] = None
    from_date: Optional[date] = None
    to_date: Optional[date] = None
    side: Optional[str] = "ar"


@router.post("/whatsapp")
def whatsapp_share(
    body: WhatsAppShareIn,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(get_auth_context),
):
    """Upload PDF to WhatsApp and send as document (24h session window).
    Also returns wa.me fallback link.

    kind == "bill" only needs customer_orders.write (same level as GET
    /share/bills/{id}/pdf, which the frontend shows right next to this button on
    every bill) — the button used to be unconditionally admin-only here, so any
    non-admin staff who can create/edit/print that exact bill still got a bare
    "admin only" 403 on Share specifically. Every other kind (AR/AP statements,
    daybook, ageing, freight) stays admin-only — those are genuinely sensitive
    financial exports with no non-admin frontend caller.
    """
    if body.kind == "bill":
        if not (auth.is_admin or auth.has("customer_orders.write")):
            raise HTTPException(403, "not permitted")
    elif not auth.is_admin:
        raise HTTPException(403, "admin only")
    pdf: bytes
    filename: str
    phone = (body.phone or "").strip()

    if body.kind == "bill":
        bill = db.get(CustomerBill, body.id or 0)
        if not bill:
            raise HTTPException(404, "bill not found")
        cust = db.get(Customer, bill.customer_id)
        phone = phone or (cust.phone if cust else "")
        pdf = bill_pdf_bytes(db, bill.id) or b""
        if not pdf:
            raise HTTPException(500, "bill PDF missing")
        filename = bill_download_name(bill.bill_number, cust.business_name if cust else "")
        caption = body.caption or f"Bill {bill.bill_number}"
    elif body.kind == "ar_statement":
        cust = db.get(Customer, body.id or 0)
        if not cust:
            raise HTTPException(404, "customer not found")
        phone = phone or cust.phone
        pdf = render_ar_statement_pdf(db, cust.id)
        from app.services.ar_ledger import build_ar_ledger
        filename = statement_pdf_filename(cust.business_name, build_ar_ledger(db, cust.id))
        caption = body.caption or f"Statement — {cust.business_name}"
    elif body.kind == "ap_statement":
        vend = db.get(Vendor, body.id or 0)
        if not vend:
            raise HTTPException(404, "vendor not found")
        phone = phone or vend.phone
        pdf = render_ap_statement_pdf(db, vend.id)
        filename = f"ap_{vend.id}.pdf"
        caption = body.caption or f"Statement — {vend.business_name}"
    elif body.kind == "daybook":
        from_date = body.from_date
        to_date = body.to_date
        if from_date is None and to_date is None and body.day is not None:
            from_date = to_date = body.day
        pdf = render_daybook_pdf(db, from_date=from_date, to_date=to_date)
        if from_date and to_date and from_date != to_date:
            filename = f"daybook_{from_date.isoformat()}_{to_date.isoformat()}.pdf"
            caption = body.caption or f"Daybook {from_date.isoformat()} to {to_date.isoformat()}"
        elif from_date or to_date:
            one = from_date or to_date
            filename = f"daybook_{one.isoformat()}.pdf"
            caption = body.caption or f"Daybook {one.isoformat()}"
        else:
            filename = "daybook.pdf"
            caption = body.caption or "Daybook"
    elif body.kind == "ageing":
        side = body.side if body.side in ("ar", "ap") else "ar"
        pdf = render_ageing_pdf(db, side)
        filename = f"ageing_{side}.pdf"
        caption = body.caption or f"Ageing {side.upper()}"
    elif body.kind == "freight_statement":
        agent = db.get(FreightAgent, body.id or 0)
        if not agent:
            raise HTTPException(404, "freight agent not found")
        pdf = render_freight_statement_pdf(db, agent.id)
        filename = f"freight_{agent.id}.pdf"
        caption = body.caption or f"Freight — {agent.name}"
    elif body.kind == "freight_payment":
        entry = db.get(FreightLedgerEntry, body.id or 0)
        if not entry or entry.entry_type not in ("settlement", "advance"):
            raise HTTPException(404, "freight payment not found")
        agent = db.get(FreightAgent, entry.freight_agent_id)
        if entry.document_key:
            from app.services.storage import download_bytes

            pdf = download_bytes(entry.document_key) or b""
        else:
            pdf = b""
        if not pdf:
            pdf = render_freight_payment_pdf(db, agent_id=entry.freight_agent_id, entry_id=entry.id)
        filename = f"freight_pay_{entry.id}.pdf"
        caption = body.caption or f"Freight pay — {agent.name if agent else entry.id}"
    else:
        raise HTTPException(400, "unknown kind")

    if not phone:
        raise HTTPException(400, "phone required")

    up = upload_media(pdf, filename)
    wa_result = {"ok": False}
    if up.get("ok"):
        wa_result = send_document(phone, media_id=up["media_id"], filename=filename, caption=caption)
    link = wa_me_link(phone, caption)
    log_from_auth(
        db, auth, action="whatsapp_share", entity_type=body.kind,
        entity_id=body.id, entity_label=filename,
        detail=f"to {phone} ok={wa_result.get('ok')} err={wa_result.get('error')}",
    )
    db.commit()
    return {
        "ok": bool(wa_result.get("ok")),
        "whatsapp": wa_result,
        "upload": {"ok": up.get("ok"), "error": up.get("error")},
        "wa_me": link,
        "hint": (
            "Document sent."
            if wa_result.get("ok")
            else "API send failed (often needs 24h customer session or approved doc template). Use wa_me link or download PDF."
        ),
    }
