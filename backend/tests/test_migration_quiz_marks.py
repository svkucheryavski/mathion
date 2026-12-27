"""Quiz marks: the upgrade adds a nullable last_marks; old rows keep their score and have no marks."""
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import text

from mathion.database import engine

BEFORE = "f4c2a8e6b9d1"


def _cfg() -> Config:
    return Config(str(Path(__file__).resolve().parent.parent / "alembic.ini"))


def _column():
    with engine.connect() as conn:
        return conn.execute(text(
            "SELECT data_type, is_nullable FROM information_schema.columns "
            "WHERE table_name = 'user_item_states' AND column_name = 'last_marks'")).one_or_none()


def test_column_added_and_removed(db):
    assert tuple(_column()) == ("json", "YES")
    db.close()
    command.downgrade(_cfg(), BEFORE)
    try:
        assert _column() is None
    finally:
        command.upgrade(_cfg(), "head")
    assert _column() is not None


def test_existing_row_keeps_its_score(admin_client, db):
    from mathion.models_auth import UserItemState
    from tests.test_quiz_api import _setup_quiz
    data = _setup_quiz(admin_client, db)
    db.close()
    command.downgrade(_cfg(), BEFORE)
    try:
        with engine.begin() as conn:
            conn.execute(text(
                "INSERT INTO user_item_states (user_id, item_id, is_covered, time_spent, attempt_count, "
                "last_answers, last_score_correct, last_score_total) VALUES (:u, :i, true, 0, 1, '{}', 1, 2)"),
                {"u": data["student"].id, "i": data["item"]["id"]})
    finally:
        command.upgrade(_cfg(), "head")
    row = db.query(UserItemState).filter_by(item_id=data["item"]["id"]).one()
    assert (row.last_score_correct, row.last_score_total, row.last_marks) == (1, 2, None)
