"""Bound paused Focus recovery to its plan date.

Revision ID: a8b9c0d1e2f3
Revises: f7a8b9c0d1e2
Create Date: 2026-11-30 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "a8b9c0d1e2f3"
down_revision: Union[str, None] = "f7a8b9c0d1e2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "active_focus_sessions",
        sa.Column("paused_recovery_expires_at", sa.DateTime(timezone=True)),
    )
    op.drop_constraint(
        "ck_active_focus_sessions_state",
        "active_focus_sessions",
        type_="check",
    )
    op.create_check_constraint(
        "ck_active_focus_sessions_state",
        "active_focus_sessions",
        "state IN ('running', 'paused', 'cancelled', 'completed', 'expired')",
    )


def downgrade() -> None:
    # Preserve the existing terminal meaning when reverting the state check.
    op.execute(
        "UPDATE active_focus_sessions SET state = 'cancelled' WHERE state = 'expired'"
    )
    op.drop_constraint(
        "ck_active_focus_sessions_state",
        "active_focus_sessions",
        type_="check",
    )
    op.create_check_constraint(
        "ck_active_focus_sessions_state",
        "active_focus_sessions",
        "state IN ('running', 'paused', 'cancelled', 'completed')",
    )
    op.drop_column("active_focus_sessions", "paused_recovery_expires_at")
