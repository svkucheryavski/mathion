"""quiz marks

Each attempt saves a mark per question (correct, partial or incorrect) next to
its answers and score. Older attempts have none.

Revision ID: d3a7e5c1b9f4
Revises: f4c2a8e6b9d1
Create Date: 2026-12-26 20:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'd3a7e5c1b9f4'
down_revision: Union[str, Sequence[str], None] = 'f4c2a8e6b9d1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("user_item_states", sa.Column("last_marks", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("user_item_states", "last_marks")
