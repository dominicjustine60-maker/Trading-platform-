"""deals.sl/tp and trades.duration_seconds (Stage 4 sync)

Revision ID: 0002
Revises: 0001
"""
import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

P = sa.Numeric(18, 5)


def upgrade() -> None:
    op.add_column("deals", sa.Column("sl", P, nullable=False, server_default=sa.text("0")))
    op.add_column("deals", sa.Column("tp", P, nullable=False, server_default=sa.text("0")))
    op.add_column("trades", sa.Column("duration_seconds", sa.Integer))


def downgrade() -> None:
    op.drop_column("trades", "duration_seconds")
    op.drop_column("deals", "tp")
    op.drop_column("deals", "sl")
