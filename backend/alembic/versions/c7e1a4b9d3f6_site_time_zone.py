"""the site's time zone

Emails show dates in it; empty means not set, and emails then show UTC.

Revision ID: c7e1a4b9d3f6
Revises: b4d8f2a6c1e9
Create Date: 2026-12-20 20:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'c7e1a4b9d3f6'
down_revision: Union[str, Sequence[str], None] = 'b4d8f2a6c1e9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('site_settings', sa.Column('time_zone', sa.String(64), nullable=False, server_default=''))


def downgrade() -> None:
    op.drop_column('site_settings', 'time_zone')
