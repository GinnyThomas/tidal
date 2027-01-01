"""add snapshots table

A dated, read-only copy of a year's plan and every account balance.
New table only: no existing rows are touched.

Row-Level Security with no policies, like every other public table since
36f77bf75b7b: Supabase's Data API roles see nothing, and the app (the table
owner) is unaffected.

Revision ID: a9e4c7b2d6f3
Revises: f2a6c9e4b7d1
Create Date: 2027-01-01 12:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'a9e4c7b2d6f3'
down_revision: Union[str, Sequence[str], None] = 'f2a6c9e4b7d1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        'snapshots',
        sa.Column('id', sa.Uuid(as_uuid=True), nullable=False),
        sa.Column('user_id', sa.Uuid(as_uuid=True), nullable=False),
        sa.Column('label', sa.String(length=100), nullable=True),
        sa.Column('year', sa.Integer(), nullable=False),
        sa.Column('data', sa.JSON(), nullable=False),
        sa.Column('taken_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_snapshots_user_id'), 'snapshots', ['user_id'], unique=False)
    op.execute('ALTER TABLE public.snapshots ENABLE ROW LEVEL SECURITY')


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(op.f('ix_snapshots_user_id'), table_name='snapshots')
    op.drop_table('snapshots')
