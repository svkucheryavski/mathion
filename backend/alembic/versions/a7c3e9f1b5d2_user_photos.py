"""user photos

Profile photos live in their own table; users.photo_url (never set) becomes
users.photo_hash, the short hash of the stored photo.

Revision ID: a7c3e9f1b5d2
Revises: e5b8d2f4a7c1
Create Date: 2026-12-18 22:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'a7c3e9f1b5d2'
down_revision: Union[str, Sequence[str], None] = 'e5b8d2f4a7c1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "user_photos",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("data", sa.LargeBinary(), nullable=False),
    )
    op.add_column("users", sa.Column("photo_hash", sa.String(16), nullable=True))
    op.drop_column("users", "photo_url")


def downgrade() -> None:
    op.add_column("users", sa.Column("photo_url", sa.String(500), nullable=True))
    op.drop_column("users", "photo_hash")
    op.drop_table("user_photos")
