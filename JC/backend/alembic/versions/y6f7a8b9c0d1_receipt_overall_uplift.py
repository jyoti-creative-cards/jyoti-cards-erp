"""overall percent increase stored on a pending vendor bill

Revision ID: y6f7a8b9c0d1
Revises: x5e6f7a8b9c0
Create Date: 2026-12-24 15:20:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "y6f7a8b9c0d1"
down_revision: Union[str, Sequence[str], None] = "x5e6f7a8b9c0"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS overall_uplift_pct NUMERIC(8,2)"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE jc_stock_receipts DROP COLUMN IF EXISTS overall_uplift_pct")
