from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Optional

from sqlalchemy import JSON, DateTime, ForeignKey, Integer, Numeric, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.session import Base


class StockBalance(Base):
    __tablename__ = "jc_stock_balances"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    catalog_product_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("jc_catalog_products.id", ondelete="RESTRICT"), nullable=False, unique=True, index=True
    )
    quantity_on_hand: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    low_stock_threshold: Mapped[int] = mapped_column(Integer, nullable=False, default=300, server_default="300")
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class StockReceipt(Base):
    __tablename__ = "jc_stock_receipts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    receipt_type: Mapped[str] = mapped_column(String(30), nullable=False, default="vendor_order")
    vendor_id: Mapped[int] = mapped_column(Integer, ForeignKey("jc_vendors.id", ondelete="RESTRICT"), nullable=False, index=True)
    placed_order_id: Mapped[Optional[int]] = mapped_column(Integer, ForeignKey("jc_vendor_orders.id", ondelete="SET NULL"), nullable=True)
    billed_placement_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("jc_vendor_order_placements.id", ondelete="SET NULL"), nullable=True
    )
    received_placement_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("jc_vendor_order_placements.id", ondelete="SET NULL"), nullable=True
    )
    additional_charges: Mapped[Optional[Decimal]] = mapped_column(Numeric(14, 2), nullable=True)
    billing_pct_applied: Mapped[Optional[Decimal]] = mapped_column(Numeric(5, 2), nullable=True)  # snapshot of % actually used for this bill (may differ from vendor default via one-off override)
    gst_rate_pct_applied: Mapped[Optional[Decimal]] = mapped_column(Numeric(5, 2), nullable=True)  # snapshot of GST % actually used for this bill (may differ from vendor default via one-off override)
    overall_uplift_pct: Mapped[Optional[Decimal]] = mapped_column(Numeric(8, 2), nullable=True)  # bill-only goods uplift; not a product rate change
    total_billed_amount: Mapped[Optional[Decimal]] = mapped_column(Numeric(14, 2), nullable=True)
    actual_ap_amount: Mapped[Optional[Decimal]] = mapped_column(Numeric(12, 2), nullable=True)  # actual AP when split-pricing applies
    bill_status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending_bill", server_default="pending_bill", index=True)
    expected_bill_amount: Mapped[Optional[Decimal]] = mapped_column(Numeric(14, 2), nullable=True)
    expected_extra_cash: Mapped[Optional[Decimal]] = mapped_column(Numeric(14, 2), nullable=True)
    billed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    bill_number: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    order_receipt_number: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    card_json: Mapped[Optional[dict]] = mapped_column(JSON, nullable=True)
    bill_file_key: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    receipt_document_key: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    received_by_type: Mapped[str] = mapped_column(String(20), nullable=False)
    received_by_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    received_by_name: Mapped[str] = mapped_column(String(200), nullable=False)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    deleted_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    deleted_reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    deleted_by_name: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    closed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    close_reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    closed_by_name: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)


class StockReceiptLine(Base):
    __tablename__ = "jc_stock_receipt_lines"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    receipt_id: Mapped[int] = mapped_column(Integer, ForeignKey("jc_stock_receipts.id", ondelete="CASCADE"), nullable=False, index=True)
    catalog_product_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("jc_catalog_products.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    our_product_id: Mapped[str] = mapped_column(String(120), nullable=False)
    quantity_received: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    quantity_billed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    billed_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0)
    buying_price: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)


class StockLedger(Base):
    __tablename__ = "jc_stock_ledger"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    catalog_product_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("jc_catalog_products.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    entry_type: Mapped[str] = mapped_column(String(30), nullable=False)
    quantity_delta: Mapped[int] = mapped_column(Integer, nullable=False)
    balance_after: Mapped[int] = mapped_column(Integer, nullable=False)
    reference_type: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    reference_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    party: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
