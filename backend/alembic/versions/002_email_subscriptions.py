"""email subscriptions

Revision ID: 002
Revises: 001
Create Date: 2026-03-27

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "002"
down_revision: Union[str, None] = "001"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "email_subscriptions",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("shipment_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("email", sa.String(256), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False, server_default="true"),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["shipment_id"], ["shipments.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_email_subscriptions_shipment_id", "email_subscriptions", ["shipment_id"])
    op.create_index("ix_email_subscriptions_email", "email_subscriptions", ["email"])


def downgrade() -> None:
    op.drop_index("ix_email_subscriptions_email", table_name="email_subscriptions")
    op.drop_index("ix_email_subscriptions_shipment_id", table_name="email_subscriptions")
    op.drop_table("email_subscriptions")
