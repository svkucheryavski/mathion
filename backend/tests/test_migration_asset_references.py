"""Block publishing, Task 8: the upgrade rebuilds every version's file references from its content."""
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import text

from mathion.database import engine

BEFORE = "c4e8b2f6a1d9"


def _cfg() -> Config:
    return Config(str(Path(__file__).resolve().parent.parent / "alembic.ini"))


def _rerun(seed: list[str]) -> None:
    """Step back to the revision before this one, write rows, then upgrade to head again."""
    command.downgrade(_cfg(), BEFORE)
    try:
        with engine.begin() as conn:
            conn.execute(text("INSERT INTO courses (id, slug, name, description) VALUES (1, 'c', 'C', '')"))
            conn.execute(text(
                "INSERT INTO course_versions (id, course_id, state, is_disabled, info_md, info_html, label, "
                "max_quiz_attempts) VALUES (1, 1, 'published', false, 'Intro ![](i.png)', '', 'L', 3)"))
            conn.execute(text(
                "INSERT INTO blocks (id, version_id, title, slug, \"order\", info, info_html) VALUES "
                "(10, 1, 'B', 'b', 1, 'See [x](https://h.example/assets/1/k.pdf).', '')"))
            conn.execute(text(
                "INSERT INTO sequences (id, block_id, title, slug, \"order\") VALUES (20, 10, 'S', 's', 1)"))
            conn.execute(text(
                "INSERT INTO assets (id, version_id, filename, file_size, mime_type) VALUES "
                "(1, 1, 'i.png', 1, 'image/png'), (2, 1, 'p.png', 1, 'image/png'), "
                "(3, 1, 'app.js', 1, 'text/javascript'), (4, 1, 'k.pdf', 1, 'application/pdf'), "
                "(5, 1, 'q.png', 1, 'image/png')"))
            for sql in seed:
                conn.execute(text(sql))
    finally:
        command.upgrade(_cfg(), "head")


def _refs() -> set[tuple]:
    with engine.connect() as conn:
        return {tuple(r) for r in conn.execute(text(
            "SELECT a.filename, r.item_id, r.question_id, r.info_version_id, r.block_id "
            "FROM asset_references r JOIN assets a ON a.id = r.asset_id"))}


PAGE = ("INSERT INTO items (id, sequence_id, title, slug, \"order\", type, content_md, content_html) "
        "VALUES (30, 20, 'P', 'p', 1, 'static_page', '![](p.png) ![](gone.png)', '')")
APP = ("INSERT INTO items (id, sequence_id, title, slug, \"order\", type, script_url) "
       "VALUES (31, 20, 'A', 'a', 2, 'interactive_app', 'app.js')")
QUIZ = ("INSERT INTO items (id, sequence_id, title, slug, \"order\", type) VALUES (32, 20, 'Q', 'q', 3, 'quiz')")
QUESTION = ("INSERT INTO questions (id, item_id, \"order\", type, text_md, text_html, explanation_md) "
            "VALUES (40, 32, 1, 'text_answer', '![](q.png)', '', NULL)")


def test_rebuild_restores_lost_reference(db):
    db.close()
    _rerun([PAGE, QUIZ, QUESTION])                     # no reference rows at all before the upgrade
    assert _refs() == {
        ("i.png", None, None, 1, None),
        ("k.pdf", None, None, None, 10),
        ("p.png", 30, None, None, None),
        ("q.png", None, 40, None, None),
    }


def test_app_script_reference_kept(db):
    db.close()
    _rerun([APP, "INSERT INTO asset_references (asset_id, item_id) VALUES (3, 31)"])
    assert ("app.js", 31, None, None, None) in _refs()


def test_missing_file_skipped(db):
    db.close()
    _rerun([PAGE])
    with engine.connect() as conn:
        assert conn.execute(text("SELECT count(*) FROM assets")).scalar() == 5   # nothing deleted
    assert {r[0] for r in _refs()} == {"i.png", "k.pdf", "p.png"}          # gone.png has no file


def test_odd_image_address_does_not_stop_the_upgrade(db):
    db.close()
    _rerun(["INSERT INTO items (id, sequence_id, title, slug, \"order\", type, content_md, content_html) "
            "VALUES (33, 20, 'O', 'o', 4, 'static_page', '![x](http://[foo]/y.png) ![](p.png)', '')"])
    assert ("p.png", 33, None, None, None) in _refs()
