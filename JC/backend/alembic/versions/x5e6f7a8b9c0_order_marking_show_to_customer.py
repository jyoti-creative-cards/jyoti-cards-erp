"""staff order marking can be shown on the customer bill

Revision ID: x5e6f7a8b9c0
Revises: w4d5e6f7a8b9
Create Date: 2026-12-23 11:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "x5e6f7a8b9c0"
down_revision: Union[str, Sequence[str], None] = "w4d5e6f7a8b9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "jc_customer_orders",
        sa.Column("marking_show_to_customer", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column(
        "jc_customer_bills",
        sa.Column("narration_show_to_customer", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column(
        "jc_customer_bills",
        sa.Column("source_placement_ids", sa.JSON(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("jc_customer_bills", "source_placement_ids")
    op.drop_column("jc_customer_bills", "narration_show_to_customer")
    op.drop_column("jc_customer_orders", "marking_show_to_customer")
