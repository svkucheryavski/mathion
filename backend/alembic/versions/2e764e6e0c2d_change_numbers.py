"""change numbers for overwrite protection

Co-admins part 2, P2: items, blocks, sequences and versions get a change
number with its last writer and time, and the same facts for the latest change
by a different person. A version also carries the whole-version unit (`tree_`).
Existing rows start at 0 with no writer. The numbers are never archived.

Revision ID: 2e764e6e0c2d
Revises: b3f7c1a9e5d2
Create Date: 2026-12-06 13:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = '2e764e6e0c2d'
down_revision: Union[str, Sequence[str], None] = 'b3f7c1a9e5d2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# (table, column prefix): the settings unit and the whole-version unit share course_versions.
UNITS = [('items', ''), ('blocks', ''), ('sequences', ''), ('course_versions', ''), ('course_versions', 'tree_')]


def _columns(prefix: str) -> list[sa.Column]:
    return [
        sa.Column(f'{prefix}change_no', sa.Integer(), nullable=False, server_default='0'),
        sa.Column(f'{prefix}changed_by_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column(f'{prefix}changed_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column(f'{prefix}other_change_no', sa.Integer(), nullable=True),
        sa.Column(f'{prefix}other_changed_by_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column(f'{prefix}other_changed_at', sa.DateTime(timezone=True), nullable=True),
    ]


def upgrade() -> None:
    """Add the six columns per unit; existing rows get 0 and NULLs."""
    for table, prefix in UNITS:
        for column in _columns(prefix):
            op.add_column(table, column)


def downgrade() -> None:
    """Drop the 30 columns (their foreign keys go with them)."""
    for table, prefix in reversed(UNITS):
        for column in reversed(_columns(prefix)):
            op.drop_column(table, column.name)
