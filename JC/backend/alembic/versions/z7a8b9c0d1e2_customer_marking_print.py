"""customer marking stored for printing on bills

Revision ID: z7a8b9c0d1e2
Revises: y6f7a8b9c0d1
Create Date: 2026-12-28 17:00:00.000000

"""
from typing import Sequence, Union

from alembic import op


revision: str = "z7a8b9c0d1e2"
down_revision: Union[str, Sequence[str], None] = "y6f7a8b9c0d1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("ALTER TABLE jc_customer_bills ADD COLUMN IF NOT EXISTS customer_marking TEXT")
    op.execute("ALTER TABLE jc_customer_orders ADD COLUMN IF NOT EXISTS customer_marking_override TEXT")
    # Old order receipts may show a staff marking or drop Hindi. Redraw them on next open.
    op.execute(
        "UPDATE jc_customer_order_placements SET document_key = NULL "
        "WHERE document_key IS NOT NULL AND COALESCE(customer_notes, '') <> ''"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE jc_customer_orders DROP COLUMN IF EXISTS customer_marking_override")
    op.execute("ALTER TABLE jc_customer_bills DROP COLUMN IF EXISTS customer_marking")
