"""PDF builders for statements, daybook, ageing."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from io import BytesIO
from typing import Optional
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from sqlalchemy.orm import Session

from app.services.ap_ledger import build_ap_ledger, vendor_ap_totals, _vendor_label
from app.services.ar_ledger import build_ar_ledger, customer_ar_totals, _customer_label
from app.services.company_info import company_lines
from app.services.customer_bill_pdf import _money as _money_grouped
from app.services.pdf_documents import add_page_number
from app.services.reports import daybook
from app.services.reports.extended import ageing_ap, ageing_ar


def _pdf_day(value) -> str:
    """Ledger dates arrive as a date, a timestamp, or already as text."""
    if value is None or value == "":
        return ""
    text = value.isoformat() if hasattr(value, "isoformat") else str(value)
    return text[:10]


def statement_pdf_filename(party: str, entries: list) -> str:
    """meet_printing_press_28_10_2026_to_30_10_2026.pdf"""
    import re
    from datetime import datetime
    from zoneinfo import ZoneInfo

    slug = re.sub(r"[^a-z0-9]+", "_", (party or "party").lower()).strip("_")[:60] or "party"
    days = []
    for entry in entries or []:
        day = _pdf_day(entry.get("value_date") or entry.get("created_at"))
        if len(day) >= 10:
            days.append(day[:10])
    today = datetime.now(ZoneInfo("Asia/Kolkata")).date().isoformat()
    start = min(days) if days else today
    end = today

    def dmy(iso: str) -> str:
        year, month, day = iso.split("-")
        return f"{day}_{month}_{year}"

    return f"{slug}_{dmy(start)}_to_{dmy(end)}.pdf"


def _money(v) -> str:
    # Indian digit grouping (12,34,567.00), matching customer_bill_pdf._money — these
    # statements were previously using plain US-style ",.2f" grouping, inconsistent
    # with every other printed document in the app.
    try:
        return f"Rs.{_money_grouped(v)}"
    except Exception:
        return str(v)


def _doc() -> tuple[SimpleDocTemplate, list, object]:
    buf = BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=14 * mm, rightMargin=14 * mm, topMargin=12 * mm, bottomMargin=12 * mm)
    styles = getSampleStyleSheet()
    return doc, buf, styles


def _statement_day(entry) -> str:
    """The date printed on the statement. A bill uses its bill date."""
    return _pdf_day(entry.get("display_date") or entry.get("value_date") or entry.get("created_at"))


def _statement_sort_id(entry) -> int:
    try:
        return int(entry.get("id") or 0)
    except (TypeError, ValueError):
        return 0


def _order_statement_entries(entries: list, *, newest_first: bool = False) -> list:
    """Oldest date first, then the order the row was stored.

    The running balance is recomputed in that order. A receipt dated the 23rd
    that was typed after a sale dated the 25th still prints on the 23rd, and
    the 25th continues from the balance after that receipt.
    """
    ordered = sorted(entries, key=lambda entry: (_statement_day(entry), _statement_sort_id(entry)))
    running = Decimal("0.00")
    out = []
    for entry in ordered:
        signed = Decimal(str(entry.get("signed_amount") or "0")).quantize(Decimal("0.01"))
        if not entry.get("memo"):
            running = (running + signed).quantize(Decimal("0.01"))
        stamped = dict(entry)
        stamped["running_balance"] = format(running, "f")
        out.append(stamped)
    if newest_first:
        out.reverse()
    return out


def _sales_receipt(entry) -> tuple[str, str]:
    """Sales increases what they owe. A receipt decreases it. Each has its own column."""
    if entry.get("memo"):
        return _money(entry.get("display_amount") or entry.get("amount") or 0), ""
    signed = Decimal(str(entry.get("signed_amount") or "0")).quantize(Decimal("0.01"))
    if signed > 0:
        return _money(signed), ""
    if signed < 0:
        return "", _money(-signed)
    return "", ""


def _entry_in_span(entry, start: Optional[date], end: Optional[date]) -> bool:
    if start is None and end is None:
        return True
    day = _statement_day(entry)
    if len(day) < 10:
        return False
    if start is not None and day < start.isoformat():
        return False
    if end is not None and day > end.isoformat():
        return False
    return True


def render_ar_statement_pdf(
    db: Session,
    customer_id: int,
    details: bool = False,
    day: Optional[date] = None,
    from_date: Optional[date] = None,
    to_date: Optional[date] = None,
    include_agent: bool = False,
    newest_first: bool = False,
) -> bytes:
    doc, buf, styles = _doc()
    totals = customer_ar_totals(db, customer_id)
    entries = build_ar_ledger(db, customer_id)
    if not include_agent:
        entries = [e for e in entries if not e.get("on_agent")]
    entries = _order_statement_entries(entries, newest_first=newest_first)
    start = from_date if from_date is not None else day
    end = to_date if to_date is not None else day
    if start is not None or end is not None:
        entries = [e for e in entries if _entry_in_span(e, start, end)]
    entries = [e for e in entries if str(e.get("status") or "").lower() not in {"cancelled", "voided"}]
    if start and end and start != end:
        heading = f"Customer ledger · {start.isoformat()} to {end.isoformat()}"
    elif start or end:
        heading = f"Customer ledger · {(start or end).isoformat()}"
    else:
        heading = "Customer ledger"
    story = [
        Paragraph(heading, styles["Heading1"]),
        Paragraph(_customer_label(db, customer_id), styles["Heading3"]),
        Spacer(1, 6),
        Paragraph(
            f"Opening {_money(totals['opening_total'])} · Bills {_money(totals['bill_total'])} · "
            f"Payments {_money(totals['payment_total'])} · Credits {_money(totals['credit_total'])} · "
            f"<b>Due {_money(totals['outstanding'])}</b>",
            styles["Normal"],
        ),
        Spacer(1, 10),
    ]
    rows = [["Date", "Type", "Particulars", "Sales", "Receipt", "Balance"]]
    lines_by: dict[int, list] = {}
    if details:
        from collections import defaultdict

        from app.models.customer_bill import CustomerBillLine

        bill_ids = [e.get("bill_id") for e in entries if e.get("bill_id")]
        lines_by = defaultdict(list)
        if bill_ids:
            for ln in (
                db.query(CustomerBillLine)
                .filter(CustomerBillLine.bill_id.in_(bill_ids))
                .order_by(CustomerBillLine.id.asc())
                .all()
            ):
                lines_by[int(ln.bill_id)].append(ln)
    for e in entries:
        sales, receipt = _sales_receipt(e)
        rows.append([
            _statement_day(e),
            e.get("entry_type") or "",
            (e.get("display_name") or e.get("description") or "")[:80],
            sales,
            receipt,
            _money(e.get("running_balance")),
        ])
        if details and e.get("bill_id"):
            for ln in lines_by.get(int(e["bill_id"]), []):
                rows.append([
                    "",
                    "",
                    f"{ln.our_product_id} × {ln.quantity_shipped} @ {_money(ln.unit_price)}",
                    _money(ln.line_total),
                    "",
                    "",
                ])
    t = Table(rows, colWidths=[62, 58, 180, 70, 70, 76])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e2e8f0")),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))
    story.append(t)
    doc.build(story, onFirstPage=add_page_number, onLaterPages=add_page_number)
    return buf.getvalue()


def render_ap_statement_pdf(db: Session, vendor_id: int) -> bytes:
    doc, buf, styles = _doc()
    totals = vendor_ap_totals(db, vendor_id)
    entries = build_ap_ledger(db, vendor_id)
    story = [
        Paragraph("Vendor statement (AP)", styles["Heading1"]),
        Paragraph(_vendor_label(db, vendor_id), styles["Heading3"]),
        Spacer(1, 6),
        Paragraph(
            f"Opening {_money(totals['opening_total'])} · Bills {_money(totals['bill_total'])} · "
            f"Paid {_money(totals['payment_total'])} · DN {_money(totals['debit_note_total'])} · "
            f"<b>Due {_money(totals['outstanding'])}</b>",
            styles["Normal"],
        ),
        Spacer(1, 10),
    ]
    rows = [["Date", "Type", "Particulars", "Amount", "Balance"]]
    for e in reversed(entries):
        rows.append([
            _pdf_day(e.get("value_date") or e.get("created_at")),
            e.get("entry_type") or "",
            (e.get("description") or "")[:48],
            _money(e.get("signed_amount") or e.get("amount")),
            _money(e.get("running_balance")),
        ])
    t = Table(rows, colWidths=[70, 70, 200, 80, 80])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e2e8f0")),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
    ]))
    story.append(t)
    doc.build(story, onFirstPage=add_page_number, onLaterPages=add_page_number)
    return buf.getvalue()


def render_daybook_pdf(
    db: Session,
    day: date | None = None,
    from_date: date | None = None,
    to_date: date | None = None,
) -> bytes:
    if from_date is None and to_date is None:
        data = daybook(db, day)
    else:
        data = daybook(db, from_date=from_date, to_date=to_date)
    doc, buf, styles = _doc()
    t = data.get("totals") or {}
    if data.get("from_date") and data.get("to_date") and data["from_date"] != data["to_date"]:
        title = f"Daybook — {data['from_date']} to {data['to_date']}"
    elif data.get("from_date") or data.get("to_date") or data.get("date"):
        title = f"Daybook — {data.get('from_date') or data.get('to_date') or data.get('date')}"
    else:
        title = "Daybook — all dates"
    story = [
        Paragraph(title, styles["Heading1"]),
        Paragraph(
            f"Entries {t.get('count', 0)} · Cash in {_money(t.get('cash_in'))} · Cash out {_money(t.get('cash_out'))} · "
            f"Sales {t.get('sales_count', 0)} · Purchases {t.get('purchase_count', 0)}",
            styles["Normal"],
        ),
        Spacer(1, 10),
    ]
    rows = [["Time", "Type", "Party", "Particulars", "Amount"]]
    for e in data.get("entries") or []:
        rows.append([
            (e.get("at") or "")[:16].replace("T", " "),
            e.get("kind") or "",
            (e.get("party") or "")[:28],
            (e.get("label") or "")[:40],
            _money(e.get("amount")),
        ])
    table = Table(rows, colWidths=[90, 70, 100, 150, 70])
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e2e8f0")),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
    ]))
    story.append(table)
    doc.build(story, onFirstPage=add_page_number, onLaterPages=add_page_number)
    return buf.getvalue()


def render_ageing_pdf(db: Session, side: str, as_of: Optional[date] = None) -> bytes:
    data = ageing_ar(db, as_of) if side == "ar" else ageing_ap(db, as_of)
    doc, buf, styles = _doc()
    title = "AR ageing (customers)" if side == "ar" else "AP ageing (vendors)"
    tot = data.get("totals") or {}
    story = [
        Paragraph(title, styles["Heading1"]),
        Paragraph(f"As on {data.get('as_of')}", styles["Normal"]),
        Paragraph(
            f"0–30 {_money(tot.get('0-30'))} · 31–60 {_money(tot.get('31-60'))} · "
            f"61–90 {_money(tot.get('61-90'))} · 90+ {_money(tot.get('90+'))}",
            styles["Normal"],
        ),
        Spacer(1, 10),
    ]
    rows = [["Party", "Total", "0–30", "31–60", "61–90", "90+"]]
    for it in data.get("items") or []:
        rows.append([
            (it.get("label") or "")[:36],
            _money(it.get("outstanding")),
            _money(it.get("b0_30")),
            _money(it.get("b31_60")),
            _money(it.get("b61_90")),
            _money(it.get("b90_plus")),
        ])
    table = Table(rows, colWidths=[160, 70, 60, 60, 60, 60])
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e2e8f0")),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
    ]))
    story.append(table)
    doc.build(story, onFirstPage=add_page_number, onLaterPages=add_page_number)
    return buf.getvalue()


def render_freight_statement_pdf(db: Session, agent_id: int) -> bytes:
    from app.models.freight_agent import FreightAgent
    from app.services.freight_ledger import agent_freight_totals, build_freight_ledger

    agent = db.get(FreightAgent, agent_id)
    if not agent:
        raise ValueError("freight agent not found")
    totals = agent_freight_totals(db, agent_id)
    entries = build_freight_ledger(db, agent_id)
    doc, buf, styles = _doc()
    story = [
        Paragraph(" · ".join(company_lines()), styles["Normal"]),
        Spacer(1, 4),
        Paragraph("Freight agent statement", styles["Heading1"]),
        Paragraph(agent.name, styles["Heading3"]),
        Spacer(1, 6),
        Paragraph(
            f"Charges {_money(totals['charge_total'])} · Paid {_money(totals['settlement_total'])} · "
            f"Due {_money(totals['due'])} · Advance left {_money(totals['advance_left'])}",
            styles["Normal"],
        ),
        Spacer(1, 10),
    ]
    rows = [["Date", "Type", "Party", "Amount", "Balance"]]
    for e in reversed(entries):
        party = e.get("party_label") or e.get("transaction_ref") or (e.get("notes") or "")[:40]
        rows.append([
            _pdf_day(e.get("created_at")),
            e.get("entry_type") or "",
            (party or "")[:40],
            _money(e.get("signed_amount") or e.get("amount")),
            _money(e.get("running_balance")),
        ])
    t = Table(rows, colWidths=[70, 70, 200, 80, 80])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e2e8f0")),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
    ]))
    story.append(t)
    doc.build(story, onFirstPage=add_page_number, onLaterPages=add_page_number)
    return buf.getvalue()


def render_freight_payment_pdf(
    db: Session,
    *,
    agent_id: int,
    entry_id: int,
) -> bytes:
    from app.models.freight_agent import FreightAgent, FreightLedgerEntry
    from app.services.freight_ledger import agent_freight_totals, open_freight_charges

    agent = db.get(FreightAgent, agent_id)
    entry = db.get(FreightLedgerEntry, entry_id)
    if not agent or not entry or entry.freight_agent_id != agent_id:
        raise ValueError("freight payment not found")
    totals = agent_freight_totals(db, agent_id)
    charges = open_freight_charges(db, agent_id)
    kind = "Advance paid" if entry.entry_type == "advance" else "Freight payment"
    doc, buf, styles = _doc()
    story = [
        Paragraph(" · ".join(company_lines()), styles["Normal"]),
        Spacer(1, 4),
        Paragraph(kind, styles["Heading1"]),
        Paragraph(agent.name, styles["Heading3"]),
        Spacer(1, 6),
        Paragraph(f"Amount {_money(abs(entry.amount))}", styles["Normal"]),
        Paragraph(f"Ref: {entry.transaction_ref or '—'}", styles["Normal"]),
        Paragraph(f"Date: {(entry.created_at.isoformat() if entry.created_at else '')[:10]}", styles["Normal"]),
        Paragraph(f"By: {entry.created_by_name or '—'}", styles["Normal"]),
    ]
    if entry.notes:
        story.append(Paragraph(f"Notes: {entry.notes}", styles["Normal"]))
    story.append(Spacer(1, 8))
    story.append(
        Paragraph(
            f"Balance after — Due {_money(totals['due'])} · Advance left {_money(totals['advance_left'])}",
            styles["Normal"],
        )
    )
    if charges and entry.entry_type == "settlement":
        story.append(Spacer(1, 10))
        story.append(Paragraph("Parties (recent freight jobs)", styles["Heading3"]))
        rows = [["Party", "Bill", "Freight"]]
        for c in charges[:15]:
            rows.append([
                (c.get("party_label") or "—")[:36],
                (c.get("bill_number") or "—")[:16],
                _money(c.get("amount")),
            ])
        t = Table(rows, colWidths=[220, 100, 80])
        t.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e2e8f0")),
            ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE", (0, 0), (-1, -1), 8),
            ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
        ]))
        story.append(t)
    doc.build(story, onFirstPage=add_page_number, onLaterPages=add_page_number)
    return buf.getvalue()


def render_sales_pdf(db: Session, from_date: Optional[date] = None, to_date: Optional[date] = None) -> bytes:
    from app.services.reports.lists import list_sales

    items = list_sales(db, from_date, to_date)
    live = [row for row in items if row.get("status") != "cancelled"]
    total = sum((float(row.get("amount") or 0) for row in live), 0.0)
    if from_date and to_date and from_date != to_date:
        title = f"Sales bills — {from_date.isoformat()} to {to_date.isoformat()}"
    elif from_date or to_date:
        title = f"Sales bills — {(from_date or to_date).isoformat()}"
    else:
        title = "Sales bills — all dates"
    doc, buf, styles = _doc()
    story = [
        Paragraph(title, styles["Heading1"]),
        Paragraph(f"Bills {len(live)} · Amount {_money(total)}", styles["Normal"]),
        Spacer(1, 10),
    ]
    rows = [["Date", "Number", "Party", "Amount"]]
    for row in items:
        amount = row.get("amount") or "0"
        if row.get("status") == "cancelled":
            amount = f"{amount} cancelled"
        rows.append([
            row.get("date") or "",
            (row.get("doc_number") or "")[:18],
            (row.get("party_label") or "")[:42],
            amount,
        ])
    rows.append(["", "", "Total", _money(total)])
    table = Table(rows, colWidths=[70, 70, 220, 80])
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e2e8f0")),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTNAME", (0, -1), (-1, -1), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
    ]))
    story.append(table)
    doc.build(story, onFirstPage=add_page_number, onLaterPages=add_page_number)
    return buf.getvalue()


def render_expense_lines_pdf(
    db: Session,
    from_date: Optional[date] = None,
    to_date: Optional[date] = None,
    category: str = "",
    source_id: Optional[int] = None,
    head_id: Optional[int] = None,
    subhead_id: Optional[int] = None,
    payment_mode_id: Optional[int] = None,
) -> bytes:
    from app.services.reports.expense_lines import expense_line_report

    data = expense_line_report(
        db,
        date_from=from_date,
        date_to=to_date,
        head_id=head_id,
        subhead_id=subhead_id,
        payment_mode_id=payment_mode_id,
        category=category,
        source_id=source_id,
    )
    items = data["items"]
    if from_date and to_date and from_date != to_date:
        title = f"Expenses — {from_date.isoformat()} to {to_date.isoformat()}"
    elif from_date or to_date:
        title = f"Expenses — {(from_date or to_date).isoformat()}"
    else:
        title = "Expenses — all dates"
    doc, buf, styles = _doc()
    story = [
        Paragraph(title, styles["Heading1"]),
        Paragraph(f"Lines {len(items)} · Amount {_money(data['total'])}", styles["Normal"]),
        Spacer(1, 10),
    ]
    cell_style = styles["Normal"].clone("expLineCell")
    cell_style.fontName = "Helvetica"
    cell_style.fontSize = 8
    cell_style.leading = 10

    def _exp_cell(text: str) -> Paragraph:
        return Paragraph(escape(str(text or "")), cell_style)

    rows = [["Date", "Main category", "Subcategory", "Paid from", "Note", "Amount"]]
    for row in items:
        rows.append([
            row["date"],
            _exp_cell(row["main_category"]),
            _exp_cell(row["subcategory"]),
            _exp_cell(row["paid_from"]),
            _exp_cell(row["note"] or "-"),
            _money(row["amount"]),
        ])
    rows.append(["", "", "", "", "Total", _money(data["total"])])
    table = Table(rows, colWidths=[56, 84, 84, 70, 80, 60], repeatRows=1)
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e2e8f0")),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTNAME", (0, -1), (-1, -1), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("ALIGN", (-1, 0), (-1, -1), "RIGHT"),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
    ]))
    story.append(table)
    doc.build(story, onFirstPage=add_page_number, onLaterPages=add_page_number)
    return buf.getvalue()


def render_payment_accounts_pdf(
    db: Session,
    from_date: Optional[date] = None,
    to_date: Optional[date] = None,
    mode: Optional[str] = None,
    party: Optional[str] = None,
    product: Optional[str] = None,
) -> bytes:
    from app.services.reports.lists import payment_account_report

    data = payment_account_report(db, from_date, to_date, mode=mode, party=party, product=product)
    if from_date and to_date and from_date != to_date:
        title = f"Payment accounts — {from_date.isoformat()} to {to_date.isoformat()}"
    elif from_date or to_date:
        title = f"Payment accounts — {(from_date or to_date).isoformat()}"
    else:
        title = "Payment accounts — all dates"
    bits = [f"{row['account']} {_money(row['amount'])}" for row in data.get("accounts") or []]
    doc, buf, styles = _doc()
    story = [
        Paragraph(title, styles["Heading1"]),
        Paragraph((" · ".join(bits) + f" · All {_money(data.get('all_total'))}").strip(" ·"), styles["Normal"]),
        Spacer(1, 10),
    ]
    rows = [["Date", "Account", "Party", "Reference", "Amount", "Entered by"]]
    for item in data.get("items") or []:
        rows.append([
            item.get("date") or "",
            (item.get("account") or "")[:14],
            (item.get("party_label") or "")[:32],
            (item.get("reference") or "")[:16],
            _money(item.get("amount")),
            (item.get("entered_by") or "")[:16],
        ])
    table = Table(rows, colWidths=[62, 62, 140, 70, 70, 70])
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e2e8f0")),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
    ]))
    story.append(table)
    doc.build(story, onFirstPage=add_page_number, onLaterPages=add_page_number)
    return buf.getvalue()
