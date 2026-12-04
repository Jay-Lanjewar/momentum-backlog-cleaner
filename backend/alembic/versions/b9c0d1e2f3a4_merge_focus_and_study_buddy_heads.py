"""merge Study Buddy rate-limit and paused Focus retention branches

Revision ID: b9c0d1e2f3a4
Revises: a7b8c9d0e1f2, a8b9c0d1e2f3
Create Date: 2026-11-30 00:00:00.000000

This revision only joins two independent migration branches. Both branches'
schema changes are applied by their own revisions; this revision intentionally
contains no database operations.
"""
from typing import Sequence, Union

from alembic import op  # noqa: F401

revision: str = "b9c0d1e2f3a4"
down_revision: Union[str, Sequence[str], None] = (
    "a7b8c9d0e1f2",
    "a8b9c0d1e2f3",
)
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
