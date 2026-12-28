from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import List, Optional, Union

from pydantic import BaseModel, Field


class AddonSnapOut(BaseModel):
    addon_product_id: Optional[int] = None
    our_product_id: str
    name: Optional[str] = None
    quantity: int = 1
    unit: Optional[str] = "pc"
    image_url: Optional[str] = None
    selling_price: Optional[str] = None


class CustomerOrderLineOut(BaseModel):
    id: int
    catalog_product_id: int
    our_product_id: str
    quantity: int
    quantity_billed: int
    unit_price: str
    status: str
    cancel_reason: Optional[str] = None
    addons: List[AddonSnapOut] = []
    marking: Optional[str] = None
    stock: int = 0


class CustomerPlacementOut(BaseModel):
    id: int
    status: str
    customer_notes: Optional[str] = None
    order_source: Optional[str] = None
    cancel_reason: Optional[str] = None
    placed_at: datetime
    display_date: Optional[datetime] = None
    display_name: Optional[str] = None
    deleted_at: Optional[datetime] = None
    deleted_reason: Optional[str] = None
    lines: List[CustomerOrderLineOut] = []


class CustomerOpenLineOut(BaseModel):
    id: int
    catalog_product_id: int
    our_product_id: str
    quantity_received: int
    quantity_open: int
    quantity_billed: int
    unit_price: str
    status: str
    cancel_reason: Optional[str] = None
    image_urls: List[str] = []
    addons: List[AddonSnapOut] = []
    marking: Optional[str] = None
    stock: int = 0


class BilledBillChip(BaseModel):
    bill_id: Optional[int] = None
    bill_number: str
    grand_total: str
    created_at: Optional[datetime] = None
    narration: Optional[str] = None
    customer_marking: Optional[str] = None


class HubSearchLine(BaseModel):
    text: str = ""
    price: str = ""


class CustomerOrderSummary(BaseModel):
    id: int
    customer_id: int
    customer_name: str
    bucket: str
    placement_count: int
    # Only meaningful for bucket="billed", where placement_count is actually a count of
    # CustomerBill rows (no real placement exists for that summary card) — sent under its
    # real name too so nobody trusts the misleading placement_count field name elsewhere.
    bill_count: Optional[int] = None
    bills: List[BilledBillChip] = []
    amount: Optional[str] = None
    line_count: int
    total_quantity: int
    updated_at: Union[date, datetime]
    display_date: Optional[Union[date, datetime]] = None
    sort_at: Optional[datetime] = None
    sources: List[str] = []  # portal | phone — intake channels on open received placements
    created_by: List[str] = []
    party_number: Optional[int] = None
    marker_1: Optional[str] = None
    marker_2: Optional[str] = None
    payment_type: Optional[str] = None
    city_name: Optional[str] = None
    narration: Optional[str] = None
    marking: Optional[str] = None
    customer_marking: Optional[str] = None
    customer_markings: List[str] = []
    marking_show_to_customer: bool = False
    markings: List[str] = []
    search_text: str = ""
    prices: List[str] = []
    search_lines: List[HubSearchLine] = []
    has_catalogue: bool = False
    customer_phone: Optional[str] = None


class CustomerBillLineOut(BaseModel):
    id: int
    bill_id: int
    bill_number: str
    catalog_product_id: int = 0
    our_product_id: str
    quantity_shipped: int
    unit_price: str
    line_total: str
    discount_percent: Optional[str] = None
    net_rate: Optional[str] = None
    price_entry: Optional[str] = None
    status: str
    close_reason: Optional[str] = None
    addons: List[AddonSnapOut] = []
    marking: Optional[str] = None
    stock: int = 0


class CustomerBillOut(BaseModel):
    id: int
    bill_number: str
    grand_total: str
    narration: Optional[str] = None
    narration_show_to_customer: bool = False
    customer_marking: Optional[str] = None
    customer_markings: List[str] = []
    customer_id: int = 0
    gst_enabled: bool = False
    gst_rate_percent: str = "0"
    discount_percent: Optional[str] = None
    freight_agent_id: Optional[int] = None
    freight_charges: Optional[str] = None
    packaging_charges: Optional[str] = None
    additional_charges: Optional[list] = None
    bill_series_id: Optional[int] = None
    bill_date: Optional[date] = None
    created_at: datetime
    display_date: Optional[Union[date, datetime]] = None
    display_name: Optional[str] = None
    status: Optional[str] = None
    transport_mode: Optional[str] = None
    transport_receipt_number: Optional[str] = None
    freight_agent_name: Optional[str] = None
    freight_handler: Optional[str] = None
    cancelled_at: Optional[datetime] = None
    cancel_reason: Optional[str] = None
    deleted_at: Optional[datetime] = None
    deleted_reason: Optional[str] = None
    hide_discount_column: bool = False
    has_custom_qr: bool = False
    commission_agent_id: Optional[int] = None
    commission_agent_name: Optional[str] = None
    customer_phone: Optional[str] = None
    customer_name: Optional[str] = None
    city_name: Optional[str] = None
    created_by_name: Optional[str] = None
    lines: List[CustomerBillLineOut] = []


class CustomerOrderDetail(BaseModel):
    id: int
    customer_id: int
    customer_name: str
    bucket: str
    placements: List[CustomerPlacementOut] = []
    open_lines: List[CustomerOpenLineOut] = []
    bills: List[CustomerBillOut] = []
    marking: Optional[str] = None
    customer_marking: Optional[str] = None
    party_number: Optional[int] = None
    marker_1: Optional[str] = None
    marker_2: Optional[str] = None
    payment_type: Optional[str] = None
    city_name: Optional[str] = None
    phone: Optional[str] = None


class TileMarkIn(BaseModel):
    kind: str = "marking"
    text: str = ""
    bill_ids: List[int] = []
    show_to_customer: Optional[bool] = None
    stage: Optional[str] = None


class ConfirmIn(BaseModel):
    marking: Optional[str] = None
    show_to_customer: Optional[bool] = None
    customer_marking: Optional[str] = None


class CancelRequest(BaseModel):
    reason: str = Field(..., min_length=1, max_length=2000)
    keep_order: bool = False


class EditQtyIn(BaseModel):
    quantity: int = Field(..., ge=0)


class ProcessLineIn(BaseModel):
    catalog_product_id: int
    quantity_to_ship: int = Field(..., ge=0)
    discount_percent: Optional[float] = None
    net_rate: Optional[float] = None  # used only when discount_percent is omitted
    skip_addon_ids: List[int] = []
    direct: bool = False


class AdditionalChargeIn(BaseModel):
    name: str
    amount: str


class BillCatalogIn(BaseModel):
    catalog_id: int
    price: Decimal = Decimal("0")


class ProcessBillIn(BaseModel):
    lines: List[ProcessLineIn]
    placement_ids: List[int] = []
    overall_discount_percent: Optional[float] = None
    gst_enabled: bool = False
    gst_rate_percent: float = 18
    transport_mode: str
    transport_receipt_number: Optional[str] = None
    freight_agent_id: Optional[int] = None
    freight_handler: Optional[str] = None
    freight_charges: Optional[str] = None
    packaging_charges: Optional[str] = None
    additional_charges: List[AdditionalChargeIn] = []
    bill_series_id: int
    narration: Optional[str] = None
    show_to_customer: bool = False
    customer_marking: Optional[str] = None
    force_credit_override: bool = False
    bill_date: Optional[date] = None  # backdate; default = today
    on_commission_agent: Optional[bool] = None
    confirm_duplicate: bool = False
    catalogs: List[BillCatalogIn] = []
    catalogs_complete: Optional[bool] = None


class EditBillLineIn(BaseModel):
    catalog_product_id: int
    quantity: int = Field(..., ge=0)
    discount_percent: Optional[float] = None
    net_rate: Optional[float] = None
    skip_addon_ids: List[int] = []


class EditBillIn(BaseModel):
    lines: List[EditBillLineIn] = Field(..., min_length=1)
    overall_discount_percent: Optional[float] = None
    gst_enabled: bool = False
    gst_rate_percent: float = 18
    transport_mode: str
    transport_receipt_number: Optional[str] = None
    freight_agent_id: Optional[int] = None
    freight_handler: Optional[str] = None
    freight_charges: Optional[str] = None
    packaging_charges: Optional[str] = None
    additional_charges: List[AdditionalChargeIn] = []
    narration: Optional[str] = None
    show_to_customer: Optional[bool] = None
    customer_marking: Optional[str] = None
    bill_date: Optional[date] = None
    force_credit_override: bool = False


class PatchBillNumberIn(BaseModel):
    bill_number: str = Field(..., min_length=1, max_length=60)


class BillableOrderLineOut(BaseModel):
    catalog_product_id: int
    our_product_id: str
    quantity: int
    unit_price: str


class BillableOrderOut(BaseModel):
    placement_id: int
    placed_at: datetime
    order_source: Optional[str] = None
    placed_by_name: Optional[str] = None
    customer_notes: Optional[str] = None
    lines: List[BillableOrderLineOut] = []


class ProcessLineOut(BaseModel):
    open_line_id: int
    catalog_product_id: int
    our_product_id: str
    unit_price: str
    quantity_placed: int
    quantity_open: int
    quantity_billed: int
    quantity_on_hand: int
    image_urls: List[str] = []
    addons: List[AddonSnapOut] = []
    marking: Optional[str] = None


class ProcessContextOut(BaseModel):
    customer_id: int
    customer_name: str
    lines: List[ProcessLineOut]
    default_narration: str = ""
    latest_marking: str = ""
    customer_marking: Optional[str] = None
    customer_markings: List[str] = []
    customer_marking_fixed: bool = False
    marking_show_to_customer: bool = False
    credit: Optional[dict] = None
    party_number: Optional[int] = None
    marker_1: Optional[str] = None
    marker_2: Optional[str] = None
    payment_type: Optional[str] = None
    city_name: Optional[str] = None
    orders: List[BillableOrderOut] = []
    commission_agent_id: Optional[int] = None
    commission_agent_name: Optional[str] = None
    catalogs_complete: bool = False
    phone: Optional[str] = None


class OfflineLineIn(BaseModel):
    catalog_product_id: int
    quantity: int = Field(..., ge=1)
    discount_percent: Optional[float] = None
    skip_addon_ids: List[int] = []


class OfflineCustomerOrderIn(BaseModel):
    """Admin-placed order — same path as portal: received → process later."""
    lines: List[OfflineLineIn] = Field(..., min_length=1)
    placed_by_name: Optional[str] = None
    narration: Optional[str] = None
    customer_marking: Optional[str] = None
    placed_on: Optional[date] = None  # backdate; default = today
    confirm_duplicate: bool = False
    # Legacy bill fields ignored (billing happens via Process Order)
    overall_discount_percent: Optional[float] = None
    gst_enabled: bool = False
    gst_rate_percent: float = 18
    additional_charges: List[AdditionalChargeIn] = []
    bill_series_id: Optional[int] = None


class CloseableItemOut(BaseModel):
    id: int
    item_type: str
    label: str
    sublabel: Optional[str] = None
    vendor_id: Optional[int] = None
    vendor_label: Optional[str] = None
    customer_id: Optional[int] = None
    customer_name: Optional[str] = None
    quantity: Optional[int] = None
    amount: Optional[str] = None


class CloseBatchIn(BaseModel):
    placement_ids: List[int] = []
    bill_line_ids: List[int] = []
    reason: str = Field(..., min_length=1, max_length=2000)
