"""Block publishing, Task 1: blocks get a publish time, their own subtree
change number and a unique (deferred) order per version; asset references
get a block owner."""
from datetime import datetime, timezone
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from mathion.database import engine

BEFORE = "2e764e6e0c2d"
T_PUB = datetime(2026, 11, 2, 9, 30, tzinfo=timezone.utc)
T_ARC = datetime(2026, 11, 20, 9, 30, tzinfo=timezone.utc)


def _cfg() -> Config:
    return Config(str(Path(__file__).resolve().parent.parent / "alembic.ini"))


def _version(vid: int, state: str, published_at=None) -> tuple[str, dict]:
    return ("INSERT INTO course_versions (id, course_id, state, is_disabled, info_md, info_html, label, "
            "max_quiz_attempts, published_at) VALUES (:id, 1, :state, false, '', '', 'L', 3, :pub)",
            {"id": vid, "state": state, "pub": published_at})


def _block(bid: int, vid: int, order: int) -> tuple[str, dict]:
    return ('INSERT INTO blocks (id, version_id, title, slug, "order", info, info_html) '
            "VALUES (:id, :vid, :t, :s, :o, '', '')",
            {"id": bid, "vid": vid, "t": f"B{bid}", "s": f"b{bid}", "o": order})


def _rerun_migration(seed_sql: list[tuple[str, dict]]) -> None:
    """Step back to the revision before this one, write rows in the old shape,
    then upgrade to head again."""
    command.downgrade(_cfg(), BEFORE)
    try:
        with engine.begin() as conn:
            conn.execute(text("INSERT INTO courses (id, slug, name, description) VALUES (1, 'c', 'C', '')"))
            for sql, params in seed_sql:
                conn.execute(text(sql), params)
    finally:
        command.upgrade(_cfg(), "head")


def _blocks(vid: int) -> list[tuple]:
    with engine.connect() as conn:
        return [tuple(r) for r in conn.execute(text(
            'SELECT id, "order", published_at FROM blocks WHERE version_id = :v ORDER BY id'), {"v": vid})]


def test_published_and_archived_versions_get_block_times(db):
    db.close()
    _rerun_migration([
        _version(1, "published", T_PUB), _block(10, 1, 1), _block(11, 1, 3),
        _version(2, "archived", T_ARC), _block(20, 2, 1),
    ])
    assert _blocks(1) == [(10, 1, T_PUB), (11, 3, T_PUB)]
    assert _blocks(2) == [(20, 1, T_ARC)]


def test_published_version_without_a_time_still_publishes_its_blocks(db):
    db.close()
    _rerun_migration([_version(1, "published", None), _block(10, 1, 1)])
    assert _blocks(1)[0][2] is not None
    with engine.connect() as conn:
        assert conn.execute(text("SELECT published_at FROM course_versions WHERE id = 1")).scalar() is None


def test_drafts_get_none(db):
    db.close()
    _rerun_migration([_version(1, "created"), _block(10, 1, 1), _block(11, 1, 2)])
    assert [b[2] for b in _blocks(1)] == [None, None]


def test_state_unchanged(db):
    db.close()
    _rerun_migration([_version(1, "published", T_PUB), _version(2, "created"), _block(20, 2, 1)])
    with engine.connect() as conn:
        states = dict(conn.execute(text("SELECT id, state FROM course_versions")).all())
    assert states == {1: "published", 2: "created"}


def test_order_ties_moved(db, capsys, monkeypatch):
    import builtins
    flushed: list[bool] = []
    real = builtins.print

    def spy(*args, **kwargs):
        if args and str(args[0]).startswith("block-publishing:"):
            flushed.append(kwargs.get("flush") is True)
        real(*args, **kwargs)
    monkeypatch.setattr(builtins, "print", spy)
    db.close()
    _rerun_migration([
        _version(1, "published", T_PUB),
        _block(10, 1, 1), _block(11, 1, 2), _block(12, 1, 2), _block(13, 1, 3),
        _version(2, "created"), _block(20, 2, 1), _block(21, 2, 5),
        _version(3, "created"), _block(30, 3, 1), _block(31, 3, 1), _block(32, 3, 1), _block(33, 3, 7),
    ])
    orders = [(b[0], b[1]) for b in _blocks(1)]
    assert orders == [(10, 1), (11, 2), (12, 4), (13, 5)]
    # The sequence by (order, id) is the one students saw before.
    assert [bid for bid, _ in sorted(orders, key=lambda p: (p[1], p[0]))] == [10, 11, 12, 13]
    assert [(b[0], b[1]) for b in _blocks(2)] == [(20, 1), (21, 5)]
    assert [(b[0], b[1]) for b in _blocks(3)] == [(30, 1), (31, 8), (32, 9), (33, 10)]
    lines = [ln for ln in capsys.readouterr().out.splitlines() if ln.startswith("block-publishing:")]
    assert lines == ["block-publishing: fixed equal block orders in version 1",
                     "block-publishing: fixed equal block orders in version 3"]
    assert flushed == [True, True]


def test_unique_order_deferred(db):
    db.close()
    _rerun_migration([_version(1, "created"), _block(10, 1, 1), _block(11, 1, 2)])
    with engine.begin() as conn:
        conn.execute(text('UPDATE blocks SET "order" = 2 WHERE id = 10'))
        conn.execute(text('UPDATE blocks SET "order" = 1 WHERE id = 11'))
    assert [(b[0], b[1]) for b in _blocks(1)] == [(10, 2), (11, 1)]
    with pytest.raises(IntegrityError):
        with engine.begin() as conn:
            conn.execute(text('UPDATE blocks SET "order" = 1 WHERE id = 10'))


def test_tree_columns_start_at_zero(db):
    db.close()
    _rerun_migration([_version(1, "published", T_PUB), _block(10, 1, 1)])
    with engine.connect() as conn:
        row = conn.execute(text(
            "SELECT tree_change_no, tree_changed_by_id, tree_changed_at, tree_other_change_no, "
            "tree_other_changed_by_id, tree_other_changed_at FROM blocks WHERE id = 10")).one()
    assert tuple(row) == (0, None, None, None, None, None)


def test_asset_references_get_a_block_owner(db):
    db.close()
    _rerun_migration([_version(1, "created"), _block(10, 1, 1)])
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO assets (id, version_id, filename, file_size, mime_type) "
                          "VALUES (5, 1, 'a.png', 1, 'image/png')"))
        conn.execute(text("INSERT INTO asset_references (asset_id, block_id) VALUES (5, 10)"))
        conn.execute(text("DELETE FROM blocks WHERE id = 10"))
        assert conn.execute(text("SELECT count(*) FROM asset_references")).scalar() == 0


def test_downgrade_drops_columns(db):
    db.close()
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO courses (id, slug, name, description) VALUES (1, 'c', 'C', '')"))
        sql, params = _version(1, "created")
        conn.execute(text(sql), params)
        sql, params = _block(10, 1, 1)
        conn.execute(text(sql), params)
        conn.execute(text("INSERT INTO assets (id, version_id, filename, file_size, mime_type) "
                          "VALUES (5, 1, 'a.png', 1, 'image/png'), (6, 1, 'b.png', 1, 'image/png')"))
        conn.execute(text("INSERT INTO asset_references (asset_id, block_id) VALUES (5, 10)"))
        conn.execute(text("INSERT INTO asset_references (asset_id, info_version_id) VALUES (6, 1)"))
    command.downgrade(_cfg(), BEFORE)
    try:
        with engine.connect() as conn:
            # A block-owned row would otherwise keep a.png marked as used.
            assert conn.execute(text("SELECT asset_id FROM asset_references")).scalars().all() == [6]
            cols = {r[0] for r in conn.execute(text(
                "SELECT column_name FROM information_schema.columns WHERE table_name = 'blocks'"))}
            ref_cols = {r[0] for r in conn.execute(text(
                "SELECT column_name FROM information_schema.columns WHERE table_name = 'asset_references'"))}
            keys = {r[0] for r in conn.execute(text(
                "SELECT conname FROM pg_constraint WHERE conname = 'uq_block_version_order'"))}
    finally:
        command.upgrade(_cfg(), "head")
    assert "published_at" not in cols and not {c for c in cols if c.startswith("tree_")}
    assert "block_id" not in ref_cols
    assert not keys
