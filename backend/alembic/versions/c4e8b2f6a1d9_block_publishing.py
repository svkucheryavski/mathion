"""block publishing

Blocks get a publish time, their own subtree change number (`tree_`, as on
course versions) and a unique order per version, checked at commit so a
reorder may swap two orders. Asset references get a block owner (block info).
Blocks of published and archived versions take the version's publish time;
draft blocks stay unpublished. Equal orders in old data are fixed first.

Revision ID: c4e8b2f6a1d9
Revises: 2e764e6e0c2d
Create Date: 2026-12-07 18:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'c4e8b2f6a1d9'
down_revision: Union[str, Sequence[str], None] = '2e764e6e0c2d'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _tree_columns() -> list[sa.Column]:
    return [
        sa.Column('tree_change_no', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('tree_changed_by_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('tree_changed_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('tree_other_change_no', sa.Integer(), nullable=True),
        sa.Column('tree_other_changed_by_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('tree_other_changed_at', sa.DateTime(timezone=True), nullable=True),
    ]


def _fix_order_ties(conn) -> None:
    """From the first repeated order on, blocks move past the version's highest
    order, keeping the sequence students saw and reusing no number."""
    rows = conn.execute(sa.text('SELECT version_id, id, "order" FROM blocks ORDER BY version_id, "order", id')).all()
    by_version: dict[int, list[tuple[int, int]]] = {}
    for vid, bid, order in rows:
        by_version.setdefault(vid, []).append((bid, order))
    for vid, blocks in by_version.items():
        first_tie = next((i for i in range(1, len(blocks)) if blocks[i][1] == blocks[i - 1][1]), None)
        if first_tie is None:
            continue
        next_order = max(order for _, order in blocks) + 1
        for bid, _ in blocks[first_tie:]:
            conn.execute(sa.text('UPDATE blocks SET "order" = :o WHERE id = :id'), {"o": next_order, "id": bid})
            next_order += 1
        print(f"block-publishing: fixed equal block orders in version {vid}", flush=True)


def upgrade() -> None:
    op.add_column('blocks', sa.Column('published_at', sa.DateTime(timezone=True), nullable=True))
    for column in _tree_columns():
        op.add_column('blocks', column)
    op.add_column('asset_references', sa.Column(
        'block_id', sa.Integer(), sa.ForeignKey('blocks.id', ondelete='CASCADE'), nullable=True))
    op.create_index('ix_asset_references_block_id', 'asset_references', ['block_id'])

    conn = op.get_bind()
    _fix_order_ties(conn)
    op.create_unique_constraint('uq_block_version_order', 'blocks', ['version_id', 'order'],
                                deferrable=True, initially='DEFERRED')
    conn.execute(sa.text(
        "UPDATE blocks b SET published_at = COALESCE(v.published_at, now()) FROM course_versions v "
        "WHERE b.version_id = v.id AND v.state IN ('published', 'archived')"))


def downgrade() -> None:
    op.drop_constraint('uq_block_version_order', 'blocks', type_='unique')
    # A row owned only by a block would otherwise keep its file marked as used.
    op.execute("DELETE FROM asset_references WHERE block_id IS NOT NULL")
    op.drop_index('ix_asset_references_block_id', table_name='asset_references')
    op.drop_column('asset_references', 'block_id')
    for column in reversed(_tree_columns()):
        op.drop_column('blocks', column.name)
    op.drop_column('blocks', 'published_at')
