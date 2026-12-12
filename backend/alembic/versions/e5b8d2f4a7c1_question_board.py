"""question board

A drag-and-drop question keeps its board (frame, picture, zones, items,
settings) in one nullable JSON column; other questions leave it null.

Revision ID: e5b8d2f4a7c1
Revises: d7f3a9c5e2b1
Create Date: 2026-12-11 20:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'e5b8d2f4a7c1'
down_revision: Union[str, Sequence[str], None] = 'd7f3a9c5e2b1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("questions", sa.Column("board", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("questions", "board")
