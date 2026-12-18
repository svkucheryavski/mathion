"""Co-admins R3: the list of a course's admins, and the main admin's add and
remove of co-admins."""
import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import OperationalError

from mathion.api.authz import MAIN_ADMIN_ONLY
from mathion.config import settings
from mathion.database import SessionLocal
from mathion.models import ROLE_CO, ROLE_MAIN, Course, CourseAdmin
from mathion.models_auth import NotificationLogEntry, User
from tests.conftest import set_site

KIND = "course_co_admin_added"
NOT_ADMIN = "Course admin access required"
IS_MAIN = "This person is the course's main admin"
IS_CO = "This person is already a co-admin"
FULL = "A course can have at most 20 co-admins"
GONE = "This account was deleted"
NO_COURSE = "Course not found"


def admins_url(c) -> str:
    return f"/api/courses/{c.course.id}/admins"


def co_url(c, user_id: int | None = None) -> str:
    base = f"/api/courses/{c.course.id}/co-admins"
    return base if user_id is None else f"{base}/{user_id}"


def add(client, c, email: str):
    return client.post(co_url(c), json={"email": email})


def answer(r) -> tuple:
    return r.status_code, r.json()["detail"]


def rows(db, c) -> list[tuple[str, str]]:
    """The course's admin rows as (address, role), read new."""
    db.expire_all()
    found = db.execute(
        select(User.email, CourseAdmin.role).join(CourseAdmin, CourseAdmin.user_id == User.id)
        .where(CourseAdmin.course_id == c.course.id)).all()
    return sorted((email, role) for email, role in found)


def emails(db) -> list[NotificationLogEntry]:
    db.expire_all()
    return db.query(NotificationLogEntry).filter_by(kind=KIND).order_by(NotificationLogEntry.id).all()


def saved_accounts(email: str) -> int:
    """Accounts with this address that a request saved. The tests share their session
    with the app, so a refused request's unsaved work is still in `db`; the app drops it."""
    with SessionLocal() as other:
        return other.query(User).filter_by(email=email).count()


def more_co_admins(db, c, make_user, n: int) -> None:
    for i in range(n):
        db.add(CourseAdmin(course_id=c.course.id, user_id=make_user(email=f"extra{i}@example.com").id, role=ROLE_CO))
    db.commit()


START = [("co@example.com", "co"), ("main@example.com", "main")]


# --- the list

def test_list_for_main_co_and_superuser(co_admin_course, admin_client):
    c = co_admin_course
    answers = [client.get(admins_url(c)) for client in (c.main_client, c.co_client, admin_client)]
    assert [r.status_code for r in answers] == [200, 200, 200]
    assert answers[0].json() == answers[1].json() == answers[2].json()


def test_list_refused_for_others(co_admin_course, auth_client):
    assert answer(auth_client.get(admins_url(co_admin_course))) == (403, NOT_ADMIN)


def test_list_of_a_missing_course(admin_client):
    assert answer(admin_client.get("/api/courses/999999/admins")) == (404, NO_COURSE)


def test_list_shape(co_admin_course):
    c = co_admin_course
    body = c.co_client.get(admins_url(c)).json()
    assert body["main"] == {"id": c.main.id, "email": c.main.email, "full_name": "Main Admin",
                            "is_disabled": False, "has_signed_in": True}
    assert [(p["email"], p["has_signed_in"]) for p in body["co_admins"]] == [(c.co.email, True)]
    assert set(body["co_admins"][0]) == {"id", "email", "full_name", "is_disabled", "has_signed_in"}
    assert body["max_co_admins"] == 20
    assert set(body) == {"main", "co_admins", "max_co_admins", "email_result"}


def test_list_without_main_admin(co_admin_course, db):
    c = co_admin_course
    db.query(CourseAdmin).filter_by(course_id=c.course.id, role=ROLE_MAIN).delete()
    db.commit()
    body = c.co_client.get(admins_url(c)).json()
    assert body["main"] is None
    assert [p["email"] for p in body["co_admins"]] == [c.co.email]


def test_co_admins_are_listed_by_name_or_address_then_id(co_admin_course, db):
    c = co_admin_course
    # The two Danas: the one with the higher id is written first, so only the id can put the other first.
    people = [User(id=9002, email="higher-id@example.com", full_name="Dana"),
              User(id=9001, email="lower-id@example.com", full_name="dana"),
              User(email="zoe@example.com", full_name="anna"), User(email="bo@example.com", full_name=None)]
    for person in people:
        db.add(person)
        db.flush()
        db.add(CourseAdmin(course_id=c.course.id, user_id=person.id, role=ROLE_CO))
        db.flush()
    db.commit()
    listed = [p["email"] for p in c.main_client.get(admins_url(c)).json()["co_admins"]]
    # "anna", "bo@example.com", "Co Admin", then the two Danas by id
    assert listed == ["zoe@example.com", "bo@example.com", "co@example.com",
                      "lower-id@example.com", "higher-id@example.com"]


# --- add

def test_main_admin_adds_an_unknown_address(co_admin_course, db):
    c = co_admin_course
    r = add(c.main_client, c, "new@uni.dk")
    assert r.status_code == 201
    assert db.query(CourseAdmin).join(User).filter(User.email == "new@uni.dk").one().role == ROLE_CO
    new = [p for p in r.json()["co_admins"] if p["email"] == "new@uni.dk"]
    assert len(new) == 1 and new[0]["has_signed_in"] is False and new[0]["full_name"] is None
    assert r.json() == {**c.main_client.get(admins_url(c)).json(), "email_result": "email_off"}
    assert rows(db, c) == sorted(START + [("new@uni.dk", "co")])
    assert emails(db) == []                              # email is not set up in this test


def test_add_queues_the_email(co_admin_course, db, monkeypatch):
    monkeypatch.setattr(settings, "email_mode", "memory")
    c = co_admin_course
    assert add(c.main_client, c, "new@uni.dk").status_code == 201
    new = db.query(User).filter_by(email="new@uni.dk").one()
    assert [(e.user_id, e.payload, e.sent_at, e.error) for e in emails(db)] == [
        (new.id, {"course_id": c.course.id, "actor_id": c.main.id}, None, None)]


@pytest.mark.parametrize("mode, disabled, want", [
    ("memory", False, "queued"), (None, False, "email_off"), ("memory", True, "disabled")])
def test_add_says_whether_the_email_goes(co_admin_course, db, make_user, monkeypatch, mode, disabled, want):
    if mode:
        monkeypatch.setattr(settings, "email_mode", mode)
    c = co_admin_course
    person = make_user(email="person@example.com")
    person.is_disabled = disabled
    db.commit()
    r = add(c.main_client, c, "person@example.com")
    assert (r.status_code, r.json()["email_result"]) == (201, want)


def test_the_list_carries_no_email_result(co_admin_course):
    c = co_admin_course
    assert c.main_client.get(admins_url(c)).json()["email_result"] is None


def test_superuser_adds(co_admin_course, db, admin_client):
    c = co_admin_course
    assert add(admin_client, c, "new@uni.dk").status_code == 201
    assert ("new@uni.dk", "co") in rows(db, c)


def test_main_admin_of_another_course_can_be_added(co_admin_course, db, make_user):
    c = co_admin_course
    other = Course(slug="other", name="Other", description="")
    db.add(other)
    db.flush()
    db.add(CourseAdmin(course_id=other.id, user_id=make_user(email="elsewhere@example.com").id, role=ROLE_MAIN))
    db.commit()
    assert add(c.main_client, c, "elsewhere@example.com").status_code == 201
    assert ("elsewhere@example.com", "co") in rows(db, c)


def test_co_admin_cannot_add(co_admin_course, db):
    c = co_admin_course
    assert answer(add(c.co_client, c, "new@uni.dk")) == (403, MAIN_ADMIN_ONLY)
    assert rows(db, c) == START
    assert db.query(User).filter_by(email="new@uni.dk").count() == 0   # refused before an account is made


def test_a_stranger_cannot_add(co_admin_course, db, auth_client):
    c = co_admin_course
    assert answer(add(auth_client, c, "new@uni.dk")) == (403, NOT_ADMIN)
    assert rows(db, c) == START


def test_add_to_a_missing_course(admin_client):
    assert answer(admin_client.post("/api/courses/999999/co-admins", json={"email": "new@uni.dk"})) == (404, NO_COURSE)


def test_main_admin_address_is_refused(co_admin_course, db):
    c = co_admin_course
    assert answer(add(c.main_client, c, c.main.email)) == (409, IS_MAIN)
    assert rows(db, c) == START


def test_same_address_twice_is_refused(co_admin_course, db):
    c = co_admin_course
    assert answer(add(c.main_client, c, c.co.email)) == (409, IS_CO)
    assert rows(db, c) == START


def test_address_is_normalised(co_admin_course):
    c = co_admin_course
    assert answer(add(c.main_client, c, "  CO@Example.COM ")) == (409, IS_CO)


def test_twenty_first_is_refused(co_admin_course, db, make_user):
    c = co_admin_course
    more_co_admins(db, c, make_user, 18)                 # 19 with the fixture's own
    assert add(c.main_client, c, "twentieth@uni.dk").status_code == 201
    assert answer(add(c.main_client, c, "one-too-many@uni.dk")) == (409, FULL)
    assert saved_accounts("one-too-many@uni.dk") == 0
    assert len([role for _, role in rows(db, c) if role == "co"]) == 20


@pytest.mark.parametrize("address", ["anna", "a b@x", "a@", "@x"])
def test_bad_address_is_refused(co_admin_course, db, address):
    c = co_admin_course
    assert answer(add(c.main_client, c, address)) == (422, "Enter an email address")
    assert rows(db, c) == START


def test_disabled_account_is_added_without_email(co_admin_course, db, make_user, monkeypatch):
    monkeypatch.setattr(settings, "email_mode", "memory")
    c = co_admin_course
    off = make_user(email="off@example.com")
    off.is_disabled = True
    db.commit()
    r = add(c.main_client, c, "off@example.com")
    assert r.status_code == 201
    assert [p["is_disabled"] for p in r.json()["co_admins"] if p["email"] == "off@example.com"] == [True]
    assert emails(db) == []


def test_add_remove_add_queues_one_email(co_admin_course, db):
    c = co_admin_course
    set_site(db, email_on=True, smtp_host="mail.uni.dk", email_from="a@uni.dk")
    assert add(c.main_client, c, "new@uni.dk").status_code == 201
    new_id = db.query(User).filter_by(email="new@uni.dk").one().id
    first = [(e.id, e.created_at) for e in emails(db)]
    assert len(first) == 1
    assert c.main_client.delete(co_url(c, new_id)).status_code == 204
    assert add(c.main_client, c, "new@uni.dk").status_code == 201
    assert [(e.id, e.created_at) for e in emails(db)] == first


def test_add_again_after_a_closed_email_queues_a_new_one(co_admin_course, db):
    c = co_admin_course
    set_site(db, email_on=True, smtp_host="mail.uni.dk", email_from="a@uni.dk")
    add(c.main_client, c, "new@uni.dk")
    new_id = db.query(User).filter_by(email="new@uni.dk").one().id
    emails(db)[0].error = "skipped: no longer co-admin"
    db.commit()
    c.main_client.delete(co_url(c, new_id))
    assert add(c.main_client, c, "new@uni.dk").status_code == 201
    assert [e.error for e in emails(db)] == ["skipped: no longer co-admin", None]


def _ghost(monkeypatch, disabled: bool):
    """get_or_create_user hands back an account whose row is gone by the time
    the co-admin row is written: a panel delete that won the user-row lock."""
    import mathion.api.course_admins as mod
    ghost = User(id=10**6, email="ghost@x", full_name=None, is_disabled=disabled)
    monkeypatch.setattr(mod, "get_or_create_user", lambda db, email: ghost)


# A disabled account skips the email step, so its missing row is first seen by the commit.
@pytest.mark.parametrize("email_mode,disabled", [("memory", False), ("disabled", False), ("memory", True)],
                         ids=["email on", "email off", "disabled account"])
def test_account_deleted_meanwhile(co_admin_course, db, monkeypatch, email_mode, disabled):
    monkeypatch.setattr(settings, "email_mode", email_mode)
    c = co_admin_course
    _ghost(monkeypatch, disabled)
    assert answer(add(c.main_client, c, "ghost@x")) == (409, GONE)
    assert rows(db, c) == START
    assert emails(db) == []


# --- remove

def test_remove(co_admin_course, db):
    c = co_admin_course
    r = c.main_client.delete(co_url(c, c.co.id))
    assert (r.status_code, r.content) == (204, b"")
    assert rows(db, c) == [("main@example.com", "main")]


def test_superuser_removes(co_admin_course, db, admin_client):
    c = co_admin_course
    assert admin_client.delete(co_url(c, c.co.id)).status_code == 204
    assert rows(db, c) == [("main@example.com", "main")]


def test_remove_twice_is_done(co_admin_course):
    c = co_admin_course
    assert [c.main_client.delete(co_url(c, c.co.id)).status_code for _ in range(2)] == [204, 204]


def test_remove_never_touches_the_main_row(co_admin_course, db, admin_client):
    c = co_admin_course
    for client in (c.main_client, admin_client):
        assert client.delete(co_url(c, c.main.id)).status_code == 204
        assert rows(db, c) == START


def test_remove_touches_this_course_only(co_admin_course, db):
    c = co_admin_course
    other = Course(slug="other", name="Other", description="")
    db.add(other)
    db.flush()
    db.add(CourseAdmin(course_id=other.id, user_id=c.co.id, role=ROLE_CO))
    db.commit()
    assert c.main_client.delete(co_url(c, c.co.id)).status_code == 204
    db.expire_all()
    assert [a.course_id for a in db.query(CourseAdmin).filter_by(user_id=c.co.id)] == [other.id]


def test_co_admin_cannot_remove(co_admin_course, db):
    c = co_admin_course
    assert answer(c.co_client.delete(co_url(c, c.co.id))) == (403, MAIN_ADMIN_ONLY)
    assert rows(db, c) == START


def test_a_stranger_cannot_remove(co_admin_course, db, auth_client):
    c = co_admin_course
    assert answer(auth_client.delete(co_url(c, c.co.id))) == (403, NOT_ADMIN)
    assert rows(db, c) == START


def test_remove_from_a_missing_course(admin_client):
    assert answer(admin_client.delete("/api/courses/999999/co-admins/1")) == (404, NO_COURSE)


def test_removed_co_admin_loses_authoring(co_admin_course):
    c = co_admin_course
    tree = f"/api/versions/{c.draft.id}/admin-tree"
    assert c.co_client.get(tree).status_code == 200
    assert c.main_client.delete(co_url(c, c.co.id)).status_code == 204
    assert c.co_client.get(tree).status_code == 403
    assert c.co_client.get(admins_url(c)).status_code == 403


def test_removal_queues_no_email(co_admin_course, db, monkeypatch):
    monkeypatch.setattr(settings, "email_mode", "memory")
    c = co_admin_course
    assert c.main_client.delete(co_url(c, c.co.id)).status_code == 204
    db.expire_all()
    assert db.query(NotificationLogEntry).count() == 0


# --- the course lock

@pytest.mark.parametrize("verb", ["add", "remove"])
def test_lock_comes_before_the_check(co_admin_course, monkeypatch, verb):
    import mathion.api.course_admins as mod
    c = co_admin_course
    calls: list[str] = []
    real_lock, real_check = mod._locked_course, mod.require_main_admin

    def lock(*args, **kwargs):
        calls.append("lock")
        return real_lock(*args, **kwargs)

    def check(*args, **kwargs):
        calls.append("check")
        return real_check(*args, **kwargs)

    monkeypatch.setattr(mod, "_locked_course", lock)
    monkeypatch.setattr(mod, "require_main_admin", check)
    r = add(c.main_client, c, "new@uni.dk") if verb == "add" else c.main_client.delete(co_url(c, c.co.id))
    assert r.status_code in (201, 204)
    assert calls == ["lock", "check"]


def test_locked_course_holds_the_row_lock(co_admin_course, db):
    import mathion.api.course_admins as mod
    course_id = co_admin_course.course.id
    db.rollback()
    assert mod._locked_course(db, course_id).id == course_id
    try:
        with SessionLocal() as other:
            other.execute(text("SET LOCAL lock_timeout = '300ms'"))
            with pytest.raises(OperationalError):
                other.execute(select(Course.id).where(Course.id == course_id).with_for_update())
            other.rollback()
    finally:
        db.rollback()


def test_replaced_main_admin_is_refused(co_admin_course, db, make_user):
    # The superuser moved the main row to another person a moment earlier.
    c = co_admin_course
    db.query(CourseAdmin).filter_by(course_id=c.course.id, role=ROLE_MAIN).one().user_id = make_user().id
    db.commit()
    assert answer(add(c.main_client, c, "new@uni.dk")) == (403, NOT_ADMIN)
    assert answer(c.main_client.delete(co_url(c, c.co.id))) == (403, NOT_ADMIN)
    assert ("co@example.com", "co") in rows(db, c) and ("new@uni.dk", "co") not in rows(db, c)


def test_main_admin_made_co_admin_is_refused(co_admin_course, db):
    # The same person, still an admin of the course, but no longer its main admin.
    c = co_admin_course
    db.query(CourseAdmin).filter_by(course_id=c.course.id, role=ROLE_MAIN).one().role = ROLE_CO
    db.commit()
    assert answer(add(c.main_client, c, "new@uni.dk")) == (403, MAIN_ADMIN_ONLY)
    assert answer(c.main_client.delete(co_url(c, c.co.id))) == (403, MAIN_ADMIN_ONLY)
