from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import List, Optional, Union

from pydantic import BaseModel, Field


class ApLedgerEntryOut(BaseModel):
    id: int
    entry_type: str
    amount: str
    signed_amount: str
    running_balance: str
    description: str
    receipt_id: Optional[int] = None
    debit_note_id: Optional[int] = None
    payment_ref: Optional[str] = None
    payment_receipt_url: Optional[str] = None
    payment_comment: Optional[str] = None
    payment_mode: Optional[str] = None
    party_name: Optional[str] = None
    display_date: Optional[Union[date, datetime]] = None
    display_name: Optional[str] = None
    status: Optional[str] = None
    bill_number: Optional[str] = None
    bill_amount: Optional[str] = None
    debit_note_total: Optional[str] = None
    net_payable: Optional[str] = None
    value_date: Optional[str] = None
    reverses_entry_id: Optional[int] = None
    created_by_name: str
    created_at: datetime
    details: dict = {}


class ApVendorSummary(BaseModel):
    vendor_id: int
    vendor_label: str
    business_name: str = ""
    person_name: Optional[str] = None
    alias: Optional[str] = None
    phone: Optional[str] = None
    city_name: Optional[str] = None
    outstanding: str
    opening_total: str = "0.00"
    opening_as_on: Optional[str] = None
    bill_total: str
    debit_note_total: str
    payment_total: str
    transaction_count: int
    updated_at: Optional[datetime] = None


class ApVendorDetail(BaseModel):
    vendor_id: int
    vendor_label: str
    outstanding: str
    opening_total: str = "0.00"
    opening_as_on: Optional[str] = None
    bill_total: str
    debit_note_total: str
    payment_total: str
    entries: List[ApLedgerEntryOut]
    bills: List[dict] = []
    payments: List[dict] = []


class ApSettlementIn(BaseModel):
    payment_ref: str = Field(..., min_length=1, max_length=120)
    amount: Decimal = Field(..., gt=0)
    payment_receipt_key: Optional[str] = None
    comment: Optional[str] = None
    value_date: Optional[date] = None
    payment_mode_id: Optional[int] = None
    paid_from_kind: Optional[str] = Field(None, max_length=20)
    paid_from_id: Optional[int] = None
    confirm_duplicate: bool = False


class ApPaymentPatchIn(BaseModel):
    amount: Decimal = Field(..., gt=0)
    value_date: Optional[date] = None
    payment_mode: Optional[str] = Field(None, max_length=80)
    description: Optional[str] = Field(None, max_length=500)


class OpeningBalanceIn(BaseModel):
    amount: Decimal = Field(..., ge=0)
    as_on: date
