"""The superuser panel and the setup check on a course with co-admins
(co-admins spec, "Superuser panel")."""
from contextlib import contextmanager
from types import SimpleNamespace

import pytest
from sqlalchemy import event, select

from mathion.config import settings
from mathion.database import SessionLocal, engine
from mathion.models import ROLE_CO, ROLE_MAIN, Block, Course, CourseAdmin, CourseVersion, Item, Sequence
from mathion.models_auth import NotificationLogEntry, User, UserItemState
from mathion.notifications.templates import COURSE_ADMIN_ASSIGNED
from mathion.setup_state import course_facts
from mathion.superuser import service as panel_service

HAS_DATA = "This account has data and can only be disabled"


@pytest.fixture
def panel(admin_client, db, monkeypatch):
    """(client, base path) for a superuser with a live panel token; email set up."""
    monkeypatch.setattr(settings, "email_mode", "memory")
    token = panel_service.mint(db)
    return admin_client, f"/api/superuser/{token}"


def course_with(db, slug="stat", name="Statistics 101", *, main=None, co=()) -> Course:
    course = Course(slug=slug, name=name, description="")
    db.add(course)
    db.flush()
    for user in co:                                      # written first: lower row ids than the main row
        db.add(CourseAdmin(course_id=course.id, user_id=user.id, role=ROLE_CO))
        db.flush()
    if main is not None:
        db.add(CourseAdmin(course_id=course.id, user_id=main.id, role=ROLE_MAIN))
    db.commit()
    return course


@pytest.fixture
def world(db, make_user):
    """A course with a main admin and two co-admins."""
    main = make_user(email="main@x", full_name="Mia Main")
    co = make_user(email="co@x", full_name="Carl Co")
    other = make_user(email="other-co@x", full_name="Olga Other")
    return SimpleNamespace(course=course_with(db, main=main, co=[co, other]), main=main, co=co, other=other)


def courses(panel) -> list[dict]:
    client, base = panel
    r = client.get(f"{base}/courses")
    assert r.status_code == 200, r.text
    return r.json()


def assign(panel, course_id: int, email: str):
    client, base = panel
    return client.put(f"{base}/courses/{course_id}/admin", json={"email": email})


def remove(panel, course_id: int):
    client, base = panel
    return client.delete(f"{base}/courses/{course_id}/admin")


def impact(panel, course_id: int) -> dict:
    client, base = panel
    r = client.get(f"{base}/courses/{course_id}/delete-impact")
    assert r.status_code == 200, r.text
    return r.json()


def rows(course_id: int) -> dict[str, tuple[str, int]]:
    """The course's saved admin rows, email -> (role, row id), read through a second session."""
    with SessionLocal() as other:
        found = other.execute(
            select(User.email, CourseAdmin.role, CourseAdmin.id)
            .join(CourseAdmin, CourseAdmin.user_id == User.id).where(CourseAdmin.course_id == course_id)
        ).all()
    assert len({email for email, _role, _id in found}) == len(found)      # one row per person
    return {email: (role, row_id) for email, role, row_id in found}


def roles(course_id: int) -> dict[str, str]:
    return {email: role for email, (role, _id) in rows(course_id).items()}


def emails(people: list[dict]) -> list[str]:
    return [p["email"] for p in people]


def queued(db, kind: str) -> list[tuple[int, int]]:
    """(user id, course id) of each email of this kind in the queue."""
    found = db.execute(select(NotificationLogEntry).where(NotificationLogEntry.kind == kind)).scalars().all()
    return [(row.user_id, row.payload["course_id"]) for row in found]


@contextmanager
def inserts_into(table: str):
    """The INSERT statements into `table`, as sent to the database."""
    seen: list[str] = []

    def grab(conn, cursor, statement, params, context, executemany):
        if statement.startswith(f"INSERT INTO {table} "):
            seen.append(statement)

    event.listen(engine, "before_cursor_execute", grab)
    try:
        yield seen
    finally:
        event.remove(engine, "before_cursor_execute", grab)


def columns(insert: str) -> list[str]:
    """The columns an INSERT names (not the ones it only returns)."""
    return [c.strip() for c in insert.split("(", 1)[1].split(")", 1)[0].split(",")]


# --- the Courses list ----------------------------------------------------------

def test_courses_list_shows_main_and_co(panel, world):
    row = courses(panel)[0]
    assert row["admin"]["email"] == "main@x"
    assert row["co_admins"] == [
        {"id": world.co.id, "email": "co@x", "full_name": "Carl Co", "is_disabled": False},
        {"id": world.other.id, "email": "other-co@x", "full_name": "Olga Other", "is_disabled": False},
    ]


def test_co_admins_are_listed_by_name_then_id(panel, db, make_user):
    # The name is the full name or, without one, the email; case is ignored.
    carl = make_user(email="carl@x", full_name="carl")
    bea = make_user(email="x1@x", full_name="Bea")
    adam = make_user(email="adam@x", full_name=None)
    twins = [User(id=9002, email="same2@x", full_name="Same"), User(id=9001, email="same1@x", full_name="Same")]
    for twin in twins:                                       # the higher id is saved first
        db.add(twin)
        db.commit()
    course_with(db, co=[*twins, carl, bea, adam])
    assert emails(courses(panel)[0]["co_admins"]) == ["adam@x", "x1@x", "carl@x", "same1@x", "same2@x"]


def test_courses_list_keeps_each_course_to_its_own_admins(panel, db, make_user):
    a, b, c = (make_user(email=f"{n}@x") for n in "abc")
    course_with(db, "alg", "Algebra", main=a, co=[b])
    course_with(db, "geo", "Geometry", co=[c])               # co-admins only
    course_with(db, "sta", "Statistics", main=b)             # b: main admin here, co-admin of Algebra
    by_name = {row["name"]: row for row in courses(panel)}
    assert (by_name["Algebra"]["admin"]["email"], emails(by_name["Algebra"]["co_admins"])) == ("a@x", ["b@x"])
    assert (by_name["Geometry"]["admin"], emails(by_name["Geometry"]["co_admins"])) == (None, ["c@x"])
    assert (by_name["Statistics"]["admin"]["email"], by_name["Statistics"]["co_admins"]) == ("b@x", [])


# --- create and assign ---------------------------------------------------------

def test_new_course_admin_is_main(panel):
    client, base = panel
    with inserts_into("course_admins") as seen:
        r = client.post(f"{base}/courses", json={"name": "Statistics 101", "slug": "stat", "admin_email": "anna@x"})
    assert r.status_code == 201, r.text
    assert roles(r.json()["course"]["id"]) == {"anna@x": "main"}
    assert len(seen) == 1 and "role" in columns(seen[0])     # written, not left to the column's default
    assert r.json()["course"]["co_admins"] == []


def test_assign_keeps_co_admins(panel, db, world):
    before = rows(world.course.id)
    r = assign(panel, world.course.id, "new@x")
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["admin_email"], body["admin"]["email"]) == ("queued", "new@x")
    assert rows(world.course.id) == {                        # the main row changed in place
        "new@x": ("main", before["main@x"][1]), "co@x": before["co@x"], "other-co@x": before["other-co@x"],
    }
    assert (body["course"]["admin"]["email"], emails(body["course"]["co_admins"])) == ("new@x", ["co@x", "other-co@x"])


def test_promotion(panel, db, world):
    before = rows(world.course.id)
    r = assign(panel, world.course.id, "co@x")
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["admin_email"], body["admin"]["email"]) == ("queued", "co@x")
    # The old main admin has no row; the promoted person keeps their one row.
    assert rows(world.course.id) == {"co@x": ("main", before["co@x"][1]), "other-co@x": before["other-co@x"]}
    assert (body["course"]["admin"]["email"], emails(body["course"]["co_admins"])) == ("co@x", ["other-co@x"])
    assert queued(db, COURSE_ADMIN_ASSIGNED) == [(world.co.id, world.course.id)]


def test_promotion_on_a_course_without_main(panel, db, make_user):
    course = course_with(db, co=[make_user(email="co@x"), make_user(email="other-co@x")])
    r = assign(panel, course.id, "co@x")
    assert r.status_code == 200, r.text
    assert r.json()["admin_email"] == "queued"
    assert roles(course.id) == {"co@x": "main", "other-co@x": "co"}


def test_promotion_then_the_first_main_admin_again(panel, world):
    # A replaced main admin has no row, promoted or not; they do not become a co-admin.
    assert assign(panel, world.course.id, "co@x").status_code == 200
    r = assign(panel, world.course.id, "main@x")
    assert r.status_code == 200, r.text
    assert roles(world.course.id) == {"main@x": "main", "other-co@x": "co"}


def test_assign_same_main_is_unchanged(panel, db, world):
    before = rows(world.course.id)
    r = assign(panel, world.course.id, " MAIN@x ")
    assert r.status_code == 200, r.text
    assert r.json()["admin_email"] == "unchanged"
    assert rows(world.course.id) == before
    assert queued(db, COURSE_ADMIN_ASSIGNED) == []


def test_assign_a_co_admin_of_another_course(panel, db, world, make_user):
    # Not a promotion: the person holds no row of this course.
    elsewhere = course_with(db, "geo", "Geometry", co=[make_user(email="guest@x")])
    r = assign(panel, world.course.id, "guest@x")
    assert r.status_code == 200, r.text
    assert r.json()["admin_email"] == "queued"
    assert roles(world.course.id) == {"guest@x": "main", "co@x": "co", "other-co@x": "co"}
    assert roles(elsewhere.id) == {"guest@x": "co"}


def test_assign_to_a_course_with_co_admins_only(panel, db, make_user):
    course = course_with(db, co=[make_user(email="co@x")])
    before = rows(course.id)
    with inserts_into("course_admins") as seen:
        r = assign(panel, course.id, "new@x")
    assert r.status_code == 200, r.text
    after = rows(course.id)
    assert (after["co@x"], after["new@x"][0], len(after)) == (before["co@x"], "main", 2)
    assert len(seen) == 1 and "role" in columns(seen[0])


# --- remove and delete ---------------------------------------------------------

def test_remove_keeps_co_admins(panel, world):
    before = rows(world.course.id)
    assert remove(panel, world.course.id).status_code == 204
    assert rows(world.course.id) == {"co@x": before["co@x"], "other-co@x": before["other-co@x"]}
    row = courses(panel)[0]
    assert (row["admin"], emails(row["co_admins"])) == (None, ["co@x", "other-co@x"])


@pytest.mark.parametrize("co_admins", [1, 2])
def test_remove_without_main_is_done(panel, db, make_user, co_admins):
    course = course_with(db, co=[make_user(email=f"co{i}@x") for i in range(co_admins)])
    before = rows(course.id)
    assert remove(panel, course.id).status_code == 204
    assert rows(course.id) == before and len(before) == co_admins


def an_item(db, course: Course) -> Item:
    version = CourseVersion(course_id=course.id)
    db.add(version)
    db.flush()
    block = Block(version_id=version.id, title="B", slug="b", order=1)
    db.add(block)
    db.flush()
    seq = Sequence(block_id=block.id, title="S", slug="s", order=1)
    db.add(seq)
    db.flush()
    item = Item(sequence_id=seq.id, title="I", slug="i", order=1, type="text")
    db.add(item)
    db.flush()
    return item


def test_delete_impact_leaves_out_co_admins(panel, db, world, superuser, make_user):
    item = an_item(db, world.course)
    for person in (world.main, world.co, world.other, superuser):      # their own preview clicks
        db.add(UserItemState(user_id=person.id, item_id=item.id))
    db.commit()
    assert impact(panel, world.course.id) == {"progress_students": 0}
    # A co-admin of another course is a student here.
    student = make_user(email="student@x")
    course_with(db, "geo", "Geometry", co=[student])
    db.add(UserItemState(user_id=student.id, item_id=item.id))
    db.commit()
    assert impact(panel, world.course.id) == {"progress_students": 1}


def test_delete_impact_without_admins(panel, db, make_user):
    course = course_with(db)
    db.add(UserItemState(user_id=make_user().id, item_id=an_item(db, course).id))
    db.commit()
    assert impact(panel, course.id) == {"progress_students": 1}


def test_delete_course_removes_its_co_admin_rows(panel, world):
    client, base = panel
    course_id = world.course.id
    assert len(rows(course_id)) == 3
    assert client.delete(f"{base}/courses/{course_id}").status_code == 204
    assert rows(course_id) == {}


# --- the Users page ------------------------------------------------------------

def test_users_filter_and_lists(panel, world):
    client, base = panel
    r = client.get(f"{base}/users", params={"role": "admins"})
    assert r.status_code == 200, r.text
    by_email = {u["email"]: u for u in r.json()["users"]}
    assert set(by_email) == {"main@x", "co@x", "other-co@x"}
    ref = {"id": world.course.id, "name": "Statistics 101", "slug": "stat"}
    co, main = by_email["co@x"], by_email["main@x"]
    assert (co["admin_of"], co["co_admin_of"], co["has_data"]) == ([], [ref], True)
    assert (main["admin_of"], main["co_admin_of"], main["has_data"]) == ([ref], [], True)
    assert r.json()["counts"]["admins"] == 3


def test_users_lists_are_in_course_name_order(panel, db, make_user):
    person = make_user(email="p@x")
    for slug, name in (("b", "beta"), ("a", "Alpha")):
        course_with(db, slug, name, main=person)
    for slug, name in (("c", "Gamma"), ("d", "delta")):
        course_with(db, slug, name, co=[person])
    client, base = panel
    row = {u["email"]: u for u in client.get(f"{base}/users").json()["users"]}["p@x"]
    assert [c["name"] for c in row["admin_of"]] == ["Alpha", "beta"]
    assert [c["name"] for c in row["co_admin_of"]] == ["delta", "Gamma"]


def test_co_admin_account_cannot_be_deleted(panel, world):
    client, base = panel
    r = client.delete(f"{base}/users/{world.co.id}")
    assert (r.status_code, r.json()["detail"]) == (409, HAS_DATA)
    assert roles(world.course.id)["co@x"] == "co"


# --- the setup check -----------------------------------------------------------

def test_setup_facts_read_the_main_row(db, make_user):
    co, main = make_user(email="co@x"), make_user(email="main@x")
    course_with(db, "one", "One", co=[co])                   # the lower id, a co-admin only
    two = course_with(db, "two", "Two", main=main, co=[co])
    facts = course_facts(db)
    assert facts.first is not None
    course, admin = facts.first
    assert (course.id, admin.email, facts.without_admin) == (two.id, "main@x", None)


def test_setup_facts_without_any_main_row(db, make_user):
    course_with(db, "one", "One", co=[make_user(email="co@x")])
    course_with(db, "two", "Two")
    facts = course_facts(db)
    assert (facts.first, facts.without_admin) == (None, "One")
