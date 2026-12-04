from __future__ import annotations

"""The old 7% bill charge.

From 4 Dec 2026 that percent is inside the product selling rate. A bill does
not add it again. A charge row already saved on an older bill is left as it
was, so that bill's total does not change.
"""

from datetime import date
from decimal import ROUND_HALF_UP, Decimal

START = date(2026, 11, 20)
RATE = Decimal("7")
NAME = "7% increased charges"
NOTE = "7% increase price due to new rule"
_OLD_NAMES = {NAME.lower(), "increased charges"}


def applies(bill_date: date | None) -> bool:
    return bill_date is not None and bill_date >= START


def amount_for(goods_after_discount: Decimal) -> Decimal:
    goods = goods_after_discount if goods_after_discount > 0 else Decimal("0")
    return (goods * RATE / Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def without_increase(charges: list | None) -> list:
    kept = []
    for row in charges or []:
        if not isinstance(row, dict):
            continue
        if str(row.get("name") or "").strip().lower() in _OLD_NAMES:
            continue
        kept.append(row)
    return kept


def with_increase(charges: list | None, goods_after_discount: Decimal, bill_date: date | None) -> list:
    """Keep charges the caller already has. Do not add 7%."""
    del goods_after_discount, bill_date
    return [row for row in (charges or []) if isinstance(row, dict)]
