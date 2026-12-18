"""add accounts.interest_rate

Annual interest rate (APR %) for an account, shown on the Debt view
for credit cards and loans.

Nullable (NULL = not recorded), so existing rows need no default.

Revision ID: e5b8c1d3f7a2
Revises: d4e7b2c9a1f6
Create Date: 2026-12-08 12:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'e5b8c1d3f7a2'
down_revision: Union[str, Sequence[str], None] = 'd4e7b2c9a1f6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        'accounts',
        sa.Column('interest_rate', sa.Numeric(precision=5, scale=2), nullable=True),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column('accounts', 'interest_rate')
