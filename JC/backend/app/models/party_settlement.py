"""Links the two ledger rows when one party pays another party."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Optional

from sqlalchemy import DateTime, Integer, Numeric, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.session import Base


class PartySettlement(Base):
    __tablename__ = "jc_party_settlements"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    payee_vendor_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    payee_entry_id: Mapped[int] = mapped_column(Integer, nullable=False, unique=True)
    source_kind: Mapped[str] = mapped_column(String(20), nullable=False)
    source_id: Mapped[int] = mapped_column(Integer, nullable=False)
    source_entry_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True, index=True)
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
