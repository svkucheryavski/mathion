"""Co-admins R1: a course admin row has a role, main or co. A course has at
most one main admin, a person has one row per course, co-admins are not
counted."""
import builtins
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, ProgrammingError

from mathion.database import engine
from mathion.models import ROLE_CO, ROLE_MAIN, Course, CourseAdmin

BEFORE = "308aba5de73e"


def _cfg() -> Config:
    return Config(str(Path(__file__).resolve().parent.parent / "alembic.ini"))


def _rerun_migration(seed_sql: list[tuple[str, dict]]) -> None:
    """Step back to the revision before this one, write rows in the old shape,
    then upgrade to head again."""
    command.downgrade(_cfg(), BEFORE)
    try:
        with engine.begin() as conn:
            for sql, params in seed_sql:
                conn.execute(text(sql), params)
    finally:
        # A failed seed must not leave the session's schema stepped back.
        command.upgrade(_cfg(), "head")


@pytest.fixture
def course(db):
    c = Course(slug="stats", name="Stats", description="")
    db.add(c)
    db.commit()
    db.refresh(c)
    return c


def _add(db, course, user, role=None) -> CourseAdmin:
    row = CourseAdmin(course_id=course.id, user_id=user.id)
    if role is not None:
        row.role = role
    db.add(row)
    return row


def test_a_failed_seed_leaves_the_schema_at_head(db):
    db.close()
    with pytest.raises(ProgrammingError):
        _rerun_migration([("INSERT INTO no_such_table VALUES (1)", {})])
    with engine.connect() as conn:
        columns = {r[0] for r in conn.execute(text(
            "SELECT column_name FROM information_schema.columns WHERE table_name = 'course_admins'"))}
    assert "role" in columns


def test_existing_rows_become_main(db):
    db.close()
    _rerun_migration([
        ("INSERT INTO users (id, email, is_superuser, is_disabled) VALUES "
         "(1, 'a@x', false, false), (2, 'b@x', false, false)", {}),
        ("INSERT INTO courses (id, slug, name, description) VALUES (1, 'one', 'One', ''), (2, 'two', 'Two', '')", {}),
        ("INSERT INTO course_admins (id, course_id, user_id) VALUES (10, 1, 1), (20, 2, 2)", {}),
    ])
    assert sorted((a.id, a.role) for a in db.query(CourseAdmin)) == [(10, "main"), (20, "main")]


def test_row_without_role_is_main(db, course, make_user):
    row = _add(db, course, make_user())
    db.commit()
    db.refresh(row)
    assert row.role == ROLE_MAIN == "main"


def test_second_main_is_refused(db, course, make_user):
    _add(db, course, make_user(), ROLE_MAIN)
    db.commit()
    _add(db, course, make_user(), ROLE_MAIN)
    with pytest.raises(IntegrityError, match="uq_course_admins_one_main"):
        db.commit()
    db.rollback()


def test_person_twice_is_refused(db, course, make_user):
    person = make_user()
    _add(db, course, person, ROLE_MAIN)
    db.commit()
    _add(db, course, person, ROLE_CO)
    with pytest.raises(IntegrityError, match="uq_course_admins_course_user"):
        db.commit()
    db.rollback()


def test_unknown_role_is_refused(db, course, make_user):
    _add(db, course, make_user(), "x")
    with pytest.raises(IntegrityError, match="ck_course_admins_role"):
        db.commit()
    db.rollback()


def test_many_co_admins(db, course, make_user):
    _add(db, course, make_user(), ROLE_MAIN)
    for _ in range(3):
        _add(db, course, make_user(), ROLE_CO)
    db.commit()
    assert sorted(a.role for a in db.query(CourseAdmin)) == ["co", "co", "co", "main"]


def test_co_admins_without_a_main_admin(db, course, make_user):
    # The superuser can remove the main admin; the co-admins stay.
    _add(db, course, make_user(), ROLE_CO)
    _add(db, course, make_user(), ROLE_CO)
    db.commit()
    assert [a.role for a in db.query(CourseAdmin)] == ["co", "co"]


def test_model_names_the_same_keys():
    # Alembic's comparison ignores an index's WHERE and every CHECK, so the model is checked here.
    args = {getattr(a, "name", None): a for a in CourseAdmin.__table_args__}
    assert set(args) == {"ck_course_admins_role", "uq_course_admins_course_user", "uq_course_admins_one_main"}
    one_main = args["uq_course_admins_one_main"]
    assert one_main.unique is True
    assert [c.name for c in one_main.columns] == ["course_id"]
    assert "role = 'main'" in str(one_main.dialect_options["postgresql"]["where"])
    assert [c.name for c in args["uq_course_admins_course_user"].columns] == ["course_id", "user_id"]
    assert str(args["ck_course_admins_role"].sqltext) == "role IN ('main', 'co')"


def test_downgrade_removes_co_rows(db, course, make_user, capsys, monkeypatch):
    main, co = make_user(email="anna@x.dk"), make_user(email="bo@x.dk")
    _add(db, course, main, ROLE_MAIN)
    co_row = _add(db, course, co, ROLE_CO)
    db.commit()
    co_id, main_user_id = co_row.id, main.id
    flushed: list[bool] = []
    real = builtins.print

    def spy(*args, **kwargs):
        if args and str(args[0]).startswith("co-admins:"):
            flushed.append(kwargs.get("flush") is True)
        real(*args, **kwargs)
    monkeypatch.setattr(builtins, "print", spy)
    db.close()

    command.downgrade(_cfg(), BEFORE)
    try:
        with engine.connect() as conn:
            rows = conn.execute(text("SELECT user_id FROM course_admins")).all()
            columns = {r[0] for r in conn.execute(text(
                "SELECT column_name FROM information_schema.columns WHERE table_name = 'course_admins'"))}
            keys = {r[0] for r in conn.execute(text(
                "SELECT conname FROM pg_constraint WHERE conrelid = 'course_admins'::regclass AND contype IN ('u', 'c')"))}
            indexes = {r[0] for r in conn.execute(text(
                "SELECT indexname FROM pg_indexes WHERE tablename = 'course_admins'"))}
    finally:
        # A failed assertion below must not leave the session's schema without `role`.
        command.upgrade(_cfg(), "head")
    assert rows == [(main_user_id,)]
    assert "role" not in columns
    assert keys == {"uq_course_admins_course_id"}
    assert "uq_course_admins_one_main" not in indexes
    lines = [ln for ln in capsys.readouterr().out.splitlines() if ln.startswith("co-admins:")]
    assert lines == [f"co-admins: removed bo@x.dk as co-admin of stats (course_admins id={co_id})"]
    assert flushed == [True]


def test_downgrade_line_stays_ascii_and_one_line(db, make_user, capsys):
    odd = Course(slug="algæbra", name="Algebra", description="")
    db.add(odd)
    db.commit()
    _add(db, odd, make_user(email="a\nb@x.dk"), ROLE_CO)
    db.commit()
    db.close()

    command.downgrade(_cfg(), BEFORE)
    command.upgrade(_cfg(), "head")
    lines = [ln for ln in capsys.readouterr().out.splitlines() if ln.startswith("co-admins:")]
    assert len(lines) == 1
    assert lines[0].startswith("co-admins: removed 'a\\nb@x.dk' as co-admin of 'alg\\xe6bra' (course_admins id=")
