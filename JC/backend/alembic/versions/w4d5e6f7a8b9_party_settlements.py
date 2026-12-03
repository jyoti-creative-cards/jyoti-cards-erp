"""party to party vendor payments

Revision ID: w4d5e6f7a8b9
Revises: v3c4d5e6f7a8
Create Date: 2026-12-03 20:20:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "w4d5e6f7a8b9"
down_revision: Union[str, Sequence[str], None] = "v3c4d5e6f7a8"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "jc_party_settlements",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("payee_vendor_id", sa.Integer(), nullable=False),
        sa.Column("payee_entry_id", sa.Integer(), nullable=False),
        sa.Column("source_kind", sa.String(length=20), nullable=False),
        sa.Column("source_id", sa.Integer(), nullable=False),
        sa.Column("source_entry_id", sa.Integer(), nullable=True),
        sa.Column("amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_jc_party_settlements_payee_vendor_id", "jc_party_settlements", ["payee_vendor_id"])
    op.create_index("ix_jc_party_settlements_payee_entry_id", "jc_party_settlements", ["payee_entry_id"], unique=True)
    op.create_index("ix_jc_party_settlements_source_entry_id", "jc_party_settlements", ["source_entry_id"])


def downgrade() -> None:
    op.drop_index("ix_jc_party_settlements_source_entry_id", table_name="jc_party_settlements")
    op.drop_index("ix_jc_party_settlements_payee_entry_id", table_name="jc_party_settlements")
    op.drop_index("ix_jc_party_settlements_payee_vendor_id", table_name="jc_party_settlements")
    op.drop_table("jc_party_settlements")
