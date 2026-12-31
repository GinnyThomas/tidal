"""add transactions.category_source

Marks a category that was guessed (from a schedule or from payee history) and
not yet confirmed by the user, so guesses can be shown as such and never used
as history for later suggestions.

Nullable (NULL = the user's own choice). Existing rows stay NULL: nothing
recorded which of them were guessed.

Revision ID: f2a6c9e4b7d1
Revises: e5b8c1d3f7a2
Create Date: 2026-12-31 12:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'f2a6c9e4b7d1'
down_revision: Union[str, Sequence[str], None] = 'e5b8c1d3f7a2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        'transactions',
        sa.Column('category_source', sa.String(length=20), nullable=True),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column('transactions', 'category_source')
