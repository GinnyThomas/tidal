"""add users.tracking_start_date

The day the user started recording every transaction. The Annual view shows
planned amounts for months before it, instead of treating them as months
where nothing was spent.

Nullable (NULL = no cut-off), so existing rows need no default.

Revision ID: d4e7b2c9a1f6
Revises: c3f1a8d5e2b7
Create Date: 2026-11-30 12:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'd4e7b2c9a1f6'
down_revision: Union[str, Sequence[str], None] = 'c3f1a8d5e2b7'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column('users', sa.Column('tracking_start_date', sa.Date(), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column('users', 'tracking_start_date')
