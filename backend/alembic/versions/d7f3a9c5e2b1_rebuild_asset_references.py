"""rebuild asset references

Re-creates every version's file references once from its content, so a file a
page shows today still counts as used when students get files of published
blocks only: the version info, every block's info (own addresses only), every
non-app item's text, every question's text and explanation, and every app
item's script. A name with no file is skipped; no file is deleted.

Revision ID: d7f3a9c5e2b1
Revises: c4e8b2f6a1d9
Create Date: 2026-12-08 18:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

from mathion.markdown import asset_names


# revision identifiers, used by Alembic.
revision: str = 'd7f3a9c5e2b1'
down_revision: Union[str, Sequence[str], None] = 'c4e8b2f6a1d9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _names(texts, version_id: int, own_only: bool = False) -> set[str]:
    names: set[str] = set()
    for text in texts:
        names |= asset_names(text or "", version_id, own_only=own_only)
    return names


def _rows(conn, sql: str, **params):
    return conn.execute(sa.text(sql), params).all()


def upgrade() -> None:
    conn = op.get_bind()
    for (version_id, info_md) in _rows(conn, "SELECT id, info_md FROM course_versions ORDER BY id"):
        files = dict(_rows(conn, "SELECT filename, id FROM assets WHERE version_id = :v", v=version_id))
        conn.execute(sa.text("DELETE FROM asset_references WHERE asset_id IN "
                             "(SELECT id FROM assets WHERE version_id = :v)"), {"v": version_id})
        if not files:
            continue                                   # no file, no reference to make
        refs: list[dict] = []

        def add(names, column: str, owner: int) -> None:
            refs.extend({"a": files[n], "o": owner, "c": column} for n in sorted(names) if n in files)

        add(_names([info_md], version_id), "info_version_id", version_id)
        for block_id, info in _rows(conn, "SELECT id, info FROM blocks WHERE version_id = :v", v=version_id):
            add(_names([info], version_id, own_only=True), "block_id", block_id)
        items = _rows(conn, "SELECT i.id, i.type, i.content_md, i.script_url FROM items i "
                            "JOIN sequences s ON s.id = i.sequence_id JOIN blocks b ON b.id = s.block_id "
                            "WHERE b.version_id = :v", v=version_id)
        for item_id, kind, content_md, script_url in items:
            if kind == "interactive_app":
                add({script_url} if script_url else set(), "item_id", item_id)
            else:
                add(_names([content_md], version_id), "item_id", item_id)
        questions = _rows(conn, "SELECT q.id, q.text_md, q.explanation_md FROM questions q "
                                "JOIN items i ON i.id = q.item_id JOIN sequences s ON s.id = i.sequence_id "
                                "JOIN blocks b ON b.id = s.block_id WHERE b.version_id = :v", v=version_id)
        for question_id, text_md, explanation_md in questions:
            add(_names([text_md, explanation_md], version_id), "question_id", question_id)
        for column in ("info_version_id", "block_id", "item_id", "question_id"):
            rows = [{"a": r["a"], "o": r["o"]} for r in refs if r["c"] == column]
            if rows:
                conn.execute(sa.text(f"INSERT INTO asset_references (asset_id, {column}) VALUES (:a, :o)"), rows)


def downgrade() -> None:
    # The rebuilt rows fit the earlier schema; nothing to undo.
    pass
