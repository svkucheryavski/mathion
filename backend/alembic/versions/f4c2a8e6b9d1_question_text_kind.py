"""question text kind

A text answer is plain, a maths formula or a chemical formula; a maths
question keeps its variables, samples, tolerance and case in one JSON column.

Revision ID: f4c2a8e6b9d1
Revises: c7e1a4b9d3f6
Create Date: 2026-12-22 20:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'f4c2a8e6b9d1'
down_revision: Union[str, Sequence[str], None] = 'c7e1a4b9d3f6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("questions", sa.Column("text_kind", sa.String(10), nullable=False, server_default="plain"))
    op.add_column("questions", sa.Column("formula", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("questions", "formula")
    op.drop_column("questions", "text_kind")
