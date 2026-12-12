"""Drag and drop: the upgrade adds a nullable JSON board to questions; the downgrade removes it."""
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import text

from mathion.database import engine

BEFORE = "d7f3a9c5e2b1"


def _cfg() -> Config:
    return Config(str(Path(__file__).resolve().parent.parent / "alembic.ini"))


def _board_column():
    with engine.connect() as conn:
        return conn.execute(text(
            "SELECT data_type, is_nullable FROM information_schema.columns "
            "WHERE table_name = 'questions' AND column_name = 'board'")).first()


def test_board_column_added_and_removed(db):
    assert tuple(_board_column()) == ("json", "YES")
    db.close()
    command.downgrade(_cfg(), BEFORE)
    try:
        assert _board_column() is None
    finally:
        command.upgrade(_cfg(), "head")
    assert tuple(_board_column()) == ("json", "YES")
