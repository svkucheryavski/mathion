"""Overwrite protection, Task 1: change numbers and Rule 1 on ORM rows."""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from mathion.api.change_marks import (
    BASE_HEADER,
    CHANGED_ELSEWHERE,
    TREE,
    ChangedElsewhere,
    changed_after,
    check_base,
    mark_json,
    names_for,
    person_name,
    read_base,
    record_change,
    record_creation,
)
from mathion.models import Block, Course, CourseVersion, Item, Sequence

T0 = datetime(2026, 12, 6, 12, 0, tzinfo=timezone.utc)


def _at(n: int) -> datetime:
    return T0 + timedelta(minutes=n)


@pytest.fixture
def draft(db):
    """A draft with one block, one sequence and one item, as rows from before the upgrade."""
    course = Course(slug="c", name="C", description="")
    db.add(course); db.flush()
    version = CourseVersion(course_id=course.id, state="created", label="L")
    db.add(version); db.flush()
    block = Block(version_id=version.id, title="B", slug="b", order=1)
    db.add(block); db.flush()
    seq = Sequence(block_id=block.id, title="S", slug="s", order=1)
    db.add(seq); db.flush()
    item = Item(sequence_id=seq.id, title="I", slug="i", order=1, type="static_page",
                content_md="x", content_html="<p>x</p>")
    db.add(item)
    db.commit()
    return version, block, seq, item


@pytest.fixture
def people(make_user):
    return (make_user(full_name="Anna Berg"), make_user(full_name="Bo Lind"),
            make_user(full_name="Cai Holm"))


def _writers(row, ids, start: int = 1):
    for i, uid in enumerate(ids):
        record_change(row, uid, _at(start + i))


def test_record_change_moves_last_to_other_only_on_a_new_person(db, draft, people):
    _, _, _, item = draft
    a, b, _ = people
    record_creation(item, a.id, _at(0))
    _writers(item, [a.id, b.id, a.id])
    assert (item.change_no, item.changed_by_id, item.changed_at) == (3, a.id, _at(3))
    assert (item.other_change_no, item.other_changed_by_id, item.other_changed_at) == (2, b.id, _at(2))

    _, block, _, _ = draft
    record_creation(block, a.id, _at(0))
    _writers(block, [a.id, a.id])
    assert (block.change_no, block.changed_by_id, block.changed_at) == (2, a.id, _at(2))
    assert (block.other_change_no, block.other_changed_by_id, block.other_changed_at) == (None, None, None)


# Orders from the spec (P6): writers in turn, then (caller, base) -> reported writer or None.
ORDERS = [
    ("ABA", [("A", 0, "B"), ("A", 2, None), ("B", 1, "A")]),
    ("ABC", [("A", 0, "C"), ("C", 1, "B"), ("C", 2, None)]),
    ("ABAB", [("B", 2, "A"), ("A", 3, "B"), ("B", 3, None)]),
]


@pytest.mark.parametrize("order,asks", ORDERS, ids=[o for o, _ in ORDERS])
def test_changed_after_orders(db, draft, people, order, asks):
    _, _, _, item = draft
    who = dict(zip("ABC", people))
    _writers(item, [who[w].id for w in order])
    for caller, base, expected in asks:
        got = changed_after(item, base, who[caller].id)
        if expected is None:
            assert got is None, (order, caller, base, got)
        else:
            assert got is not None, (order, caller, base)
            assert got.by_id == who[expected].id, (order, caller, base, got)
            assert got.no == len(order)
            # Change n is made at minute n: the reported person's latest change.
            assert got.at == _at(order.rindex(expected) + 1), (order, caller, base, got)


def test_a_deleted_writer_is_someone_else(db, draft, people):
    _, _, _, item = draft
    a, _, _ = people
    record_change(item, a.id, _at(1))
    db.commit()
    db.delete(a)
    db.commit()
    db.refresh(item)
    assert item.changed_by_id is None
    got = changed_after(item, 0, a.id)
    assert got is not None
    assert got.by_id is None
    assert got.at == _at(1)
    assert got.no == 1


def test_a_row_from_before_the_upgrade(db, draft, people):
    _, _, _, item = draft
    a, b, _ = people
    db.refresh(item)
    assert (item.change_no, item.changed_by_id, item.changed_at) == (0, None, None)
    assert changed_after(item, 0, a.id) is None
    record_change(item, a.id, _at(1))
    got = changed_after(item, 0, b.id)
    assert got is not None and got.by_id == a.id and got.no == 1
    assert changed_after(item, 0, a.id) is None


def test_the_creator_alone_is_never_asked(db, draft, people):
    _, _, _, item = draft
    a, _, _ = people
    record_creation(item, a.id, _at(0))
    assert (item.change_no, item.changed_by_id, item.changed_at) == (0, a.id, _at(0))
    _writers(item, [a.id, a.id])
    assert changed_after(item, 0, a.id) is None


def test_tree_prefix_is_its_own_unit(db, draft, people):
    version, _, _, _ = draft
    a, b, _ = people
    record_change(version, a.id, _at(1))
    record_change(version, b.id, _at(2), TREE)
    record_change(version, b.id, _at(3), TREE)
    db.commit()
    db.refresh(version)
    assert (version.change_no, version.changed_by_id) == (1, a.id)
    assert (version.tree_change_no, version.tree_changed_by_id, version.tree_changed_at) == (2, b.id, _at(3))
    assert version.tree_other_change_no == 0
    assert changed_after(version, 0, a.id) is None
    got = changed_after(version, 0, a.id, TREE)
    assert got is not None and got.by_id == b.id and got.no == 2


def _request(value: str | None) -> Request:
    # Header bytes are read as latin-1, as a server reads them.
    headers = [] if value is None else [(BASE_HEADER.lower().encode(), value.encode("latin-1"))]
    return Request({"type": "http", "method": "GET", "path": "/", "headers": headers})


def test_read_base():
    assert read_base(_request(None)) is None
    assert read_base(_request("7")) == 7
    assert read_base(_request("0")) == 0
    assert read_base(_request("2147483647")) == 2147483647
    for bad in ("-1", "x", "2147483648", "", "1.5", " 7", "²", "9" * 5000):
        with pytest.raises(HTTPException) as e:
            read_base(_request(bad))
        assert e.value.status_code == 400
        assert e.value.detail == "Bad X-Mathion-Base header"


def test_check_base_raises_with_the_name_and_rolls_back(db, draft, people):
    _, _, _, item = draft
    a, b, _ = people
    record_change(item, a.id, _at(1))
    db.commit()
    item.title = "unsaved"
    db.flush()
    with pytest.raises(ChangedElsewhere) as e:
        check_base(db, item, 0, b.id, "item")
    assert (e.value.unit, e.value.by, e.value.at, e.value.no) == ("item", "Anna Berg", _at(1), 1)
    db.refresh(item)
    assert item.title == "I"
    # No base, or the Depends object a direct route call leaves: not compared.
    check_base(db, item, None, b.id, "item")
    check_base(db, item, object(), b.id, "item")  # type: ignore[arg-type]
    check_base(db, item, 1, b.id, "item")


def test_person_name(people):
    a, _, _ = people
    assert person_name(a) == "Anna Berg"
    a.full_name = None
    assert person_name(a) == a.email
    assert person_name(None) is None


def test_mark_json_and_names_for(db, draft, people):
    version, _, _, item = draft
    a, b, _ = people
    record_change(item, a.id, _at(1))
    record_change(version, b.id, _at(2), TREE)
    db.commit()
    names = names_for(db, [item, version], ["", TREE])
    assert names == {a.id: "Anna Berg", b.id: "Bo Lind"}
    assert mark_json(item, names) == {"no": 1, "by_id": a.id, "by": "Anna Berg", "at": _at(1).isoformat()}
    assert mark_json(version, names, TREE) == {"no": 1, "by_id": b.id, "by": "Bo Lind", "at": _at(2).isoformat()}
    assert mark_json(version, names) == {"no": 0, "by_id": None, "by": None, "at": None}
    assert names_for(db, [], [""]) == {}


def test_the_migration_gives_existing_rows_zero_and_no_writer(db):
    from pathlib import Path

    from alembic import command
    from alembic.config import Config
    from sqlalchemy import text

    from mathion.database import engine

    cfg = Config(str(Path(__file__).resolve().parent.parent / "alembic.ini"))
    db.close()
    command.downgrade(cfg, "b3f7c1a9e5d2")
    try:
        with engine.begin() as conn:
            cols = {r[0] for r in conn.execute(text(
                "SELECT column_name FROM information_schema.columns WHERE table_name = 'course_versions'"))}
            assert not {c for c in cols if "change" in c}
            conn.execute(text("INSERT INTO courses (id, slug, name, description) VALUES (1, 'c', 'C', '')"))
            conn.execute(text("INSERT INTO course_versions (id, course_id, state, is_disabled, info_md, info_html, "
                              "label, max_quiz_attempts) VALUES (1, 1, 'created', false, '', '', 'L', 3)"))
    finally:
        command.upgrade(cfg, "head")
    with engine.connect() as conn:
        row = conn.execute(text(
            "SELECT change_no, changed_by_id, changed_at, other_change_no, tree_change_no, tree_changed_by_id, "
            "tree_other_change_no FROM course_versions WHERE id = 1")).one()
    assert tuple(row) == (0, None, None, None, 0, None, None)


def test_changed_elsewhere_answer(client):
    # The client's own app: other tests reload mathion.main.
    app = client.app

    async def boom():
        raise ChangedElsewhere("item", by="Anna Berg", at=_at(1), no=4)

    app.add_api_route("/api/__test_changed_elsewhere", boom, methods=["GET"])
    # First, ahead of the app's catch-all routes.
    route = app.router.routes.pop()
    app.router.routes.insert(0, route)
    try:
        r = client.get("/api/__test_changed_elsewhere")
    finally:
        app.router.routes.remove(route)
    assert r.status_code == 412
    assert r.json() == {
        "detail": CHANGED_ELSEWHERE,
        "error_code": "changed_elsewhere",
        "unit": "item",
        "by": "Anna Berg",
        "at": _at(1).isoformat(),
        "no": 4,
    }


def test_a_writer_deleted_during_the_request_is_copied_as_nobody(db, draft, people):
    from mathion.api.change_marks import raise_numbers
    from mathion.database import SessionLocal
    from mathion.models_auth import User

    version, _, _, item = draft
    a, b, _ = people
    raise_numbers(version, item, a.id, _at(1))
    db.commit()
    a_id, b_id = a.id, b.id
    assert (item.changed_by_id, version.tree_changed_by_id) == (a_id, a_id)   # loaded: the request's view
    other = SessionLocal()
    try:
        other.delete(other.get(User, a_id))
        other.commit()
    finally:
        other.close()
    raise_numbers(version, item, b_id, _at(2))
    db.commit()
    db.refresh(item)
    db.refresh(version)
    assert (item.change_no, item.changed_by_id, item.other_change_no, item.other_changed_by_id) == (2, b_id, 1, None)
    assert (version.tree_change_no, version.tree_other_change_no, version.tree_other_changed_by_id) == (2, 1, None)


def test_raise_numbers_moves_the_stored_writer_to_other(db, draft, people):
    from mathion.api.change_marks import raise_numbers

    version, _, _, item = draft
    a, b, _ = people
    raise_numbers(version, item, a.id, _at(1))
    db.commit()
    raise_numbers(version, item, b.id, _at(2))
    db.commit()
    db.refresh(item)
    db.refresh(version)
    assert (item.changed_by_id, item.other_change_no, item.other_changed_by_id, item.other_changed_at) == (b.id, 1, a.id, _at(1))
    assert (version.tree_changed_by_id, version.tree_other_change_no, version.tree_other_changed_by_id) == (b.id, 1, a.id)
