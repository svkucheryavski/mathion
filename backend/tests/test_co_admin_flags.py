"""Co-admins R4: what the browser is told. `is_admin` means may author
(superuser, main admin, co-admin); `is_main_admin` means superuser or main
admin; `has_main_admin` means superuser or main admin of at least one course."""
import pytest

from mathion.auth import request_pin
from mathion.models import ROLE_CO, ROLE_MAIN, Course, CourseAdmin
from mathion.models_auth import StudentEnrollment

ROLES = [("main", True, True), ("co", True, False), ("superuser", True, True)]
ROLE_IDS = [row[0] for row in ROLES]


def get(client, url: str):
    r = client.get(url)
    assert r.status_code == 200, r.text
    return r.json()


def me(client) -> dict:
    return get(client, "/api/auth/me")


def pair(body: dict) -> tuple:
    """(is_admin, is_main_admin) as sent; a missing key fails the test."""
    return body["is_admin"], body["is_main_admin"]


def my_row(client, course_id: int) -> dict:
    found = [row for row in get(client, "/api/my-courses") if row["course"]["id"] == course_id]
    assert len(found) == 1
    return found[0]


def second_course(db, user_id: int, role: str) -> Course:
    course = Course(slug="other", name="Other", description="")
    db.add(course)
    db.flush()
    db.add(CourseAdmin(course_id=course.id, user_id=user_id, role=role))
    db.commit()
    return course


@pytest.mark.parametrize("who,is_admin,is_main", ROLES, ids=ROLE_IDS)
def test_course_flags(co_admin_course, admin_client, who, is_admin, is_main):
    c = co_admin_course
    client = {"main": c.main_client, "co": c.co_client, "superuser": admin_client}[who]
    cid, want = c.course.id, (is_admin, is_main)

    assert pair(get(client, f"/api/courses/by-slug/{c.course.slug}")) == want
    assert pair(get(client, f"/api/courses/{cid}")) == want
    listed = [course for course in get(client, "/api/courses") if course["id"] == cid]
    assert len(listed) == 1 and pair(listed[0]) == want
    row = my_row(client, cid)
    assert pair(row) == want and pair(row["course"]) == want
    assert get(client, f"/api/versions/{c.draft.id}/admin-tree")["course"]["is_main_admin"] is is_main


ENROLLED = [("main", True), ("co", False), ("co, main admin of another course", False)]


@pytest.mark.parametrize("who,is_main", ENROLLED, ids=[row[0] for row in ENROLLED])
def test_my_courses_flags_for_an_admin_who_is_enrolled(co_admin_course, db, who, is_main):
    # An enrolment moves the course to the other half of GET /api/my-courses.
    c = co_admin_course
    person, client = (c.main, c.main_client) if who == "main" else (c.co, c.co_client)
    if who.endswith("another course"):
        second_course(db, c.co.id, ROLE_MAIN)
    db.add(StudentEnrollment(user_id=person.id, version_id=c.version.id, is_active=True))
    db.commit()
    row = my_row(client, c.course.id)
    assert row["version_id"] == c.version.id             # the enrolment's row
    assert pair(row) == (True, is_main) and pair(row["course"]) == (True, is_main)


def test_flags_are_per_course(co_admin_course, db):
    # Co-admin of one course, main admin of another.
    c = co_admin_course
    other = second_course(db, c.co.id, ROLE_MAIN)
    assert pair(get(c.co_client, f"/api/courses/{c.course.id}")) == (True, False)
    assert pair(get(c.co_client, f"/api/courses/{other.id}")) == (True, True)
    assert pair(get(c.co_client, f"/api/courses/by-slug/{c.course.slug}")) == (True, False)
    assert pair(get(c.co_client, "/api/courses/by-slug/other")) == (True, True)
    by_id = {course["id"]: pair(course) for course in get(c.co_client, "/api/courses")}
    assert by_id == {c.course.id: (True, False), other.id: (True, True)}
    for cid, want in ((c.course.id, (True, False)), (other.id, (True, True))):
        row = my_row(c.co_client, cid)
        assert pair(row) == want and pair(row["course"]) == want
    assert get(c.co_client, f"/api/versions/{c.draft.id}/admin-tree")["course"]["is_main_admin"] is False


def test_teacher_of_a_run_is_neither(run_world):
    w = run_world
    assert pair(get(w.a.teacher_client, f"/api/courses/by-slug/{w.course.slug}")) == (False, False)


def test_student_is_neither(run_world):
    w = run_world
    assert pair(get(w.a.student_client, f"/api/courses/{w.course.id}")) == (False, False)
    row = my_row(w.a.student_client, w.course.id)
    assert pair(row) == (False, False) and pair(row["course"]) == (False, False)


def test_write_answers_carry_the_flags(co_admin_course, admin_client):
    c = co_admin_course
    r = c.main_client.patch(f"/api/courses/{c.course.id}", json={"description": "New"})
    assert r.status_code == 200 and pair(r.json()) == (True, True)
    r = admin_client.post("/api/courses", json={"slug": "another", "name": "Another", "description": ""})
    assert r.status_code == 201 and pair(r.json()) == (True, True)


def user_flags(body: dict) -> tuple:
    return body["has_course_admin"], body["has_main_admin"]


def test_me_flags(co_admin_course, admin_client, auth_client, db):
    c = co_admin_course
    assert user_flags(me(c.co_client)) == (True, False)
    assert user_flags(me(c.main_client)) == (True, True)
    assert user_flags(me(admin_client)) == (True, True)
    assert user_flags(me(auth_client)) == (False, False)
    second_course(db, c.co.id, ROLE_MAIN)                # co-admin here, main admin there
    assert user_flags(me(c.co_client)) == (True, True)


def test_co_admin_of_two_courses_has_no_main_admin_flag(co_admin_course, db):
    c = co_admin_course
    second_course(db, c.co.id, ROLE_CO)
    assert user_flags(me(c.co_client)) == (True, False)


def test_a_teacher_has_no_admin_flags(run_world):
    body = me(run_world.a.teacher_client)
    assert body["has_run_teacher"] is True and user_flags(body) == (False, False)


@pytest.mark.parametrize("who,want", [("main", (True, True)), ("co", (True, False))])
def test_sign_in_answer_carries_the_flags(co_admin_course, client, db, who, want):
    c = co_admin_course
    email = c.main.email if who == "main" else c.co.email
    r = client.post("/api/auth/verify-pin", json={"email": email, "pin": request_pin(db, email), "duration_days": 7})
    assert r.status_code == 200, r.text
    assert user_flags(r.json()["user"]) == want
