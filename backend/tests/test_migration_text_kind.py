"""Formula answers: the upgrade adds text_kind (not null, default plain) and formula; the downgrade removes both."""
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import text

from mathion.database import engine

BEFORE = "c7e1a4b9d3f6"


def _cfg() -> Config:
    return Config(str(Path(__file__).resolve().parent.parent / "alembic.ini"))


def _columns():
    with engine.connect() as conn:
        return {r[0]: tuple(r[1:]) for r in conn.execute(text(
            "SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns "
            "WHERE table_name = 'questions' AND column_name IN ('text_kind', 'formula')"))}


def test_columns_added_and_removed(db):
    cols = _columns()
    assert cols["text_kind"][:2] == ("character varying", "NO") and "plain" in cols["text_kind"][2]
    assert cols["formula"][:2] == ("json", "YES")
    db.close()
    command.downgrade(_cfg(), BEFORE)
    try:
        assert _columns() == {}
    finally:
        command.upgrade(_cfg(), "head")
    assert set(_columns()) == {"text_kind", "formula"}



def test_existing_rows_become_plain(admin_client, db):
    from tests.test_formula_questions_api import _new, _quiz
    _, item = _quiz(admin_client)
    assert _new(admin_client, item, text_kind="chem", correct_text="H2O").status_code == 201
    db.close()
    command.downgrade(_cfg(), BEFORE)
    command.upgrade(_cfg(), "head")
    with engine.connect() as conn:
        row = conn.execute(text("SELECT text_kind, formula IS NULL FROM questions WHERE correct_text = 'H2O'")).one()
    assert tuple(row) == ("plain", True)                # a row from before the upgrade reads as plain
