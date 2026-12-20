"""Every person the app names carries `photo` (spec §6): the address when they have one, else null."""
from pathlib import Path

import pytest

from mathion.models_auth import User
from mathion.photo_jpeg import clean_jpeg
from mathion.profile_photos import store_photo
from mathion.superuser import service as panel_service

FIXTURES = Path(__file__).parent / "fixtures" / "photos"
CHROME = clean_jpeg((FIXTURES / "chrome-canvas.jpg").read_bytes())[0]
WEBKIT = clean_jpeg((FIXTURES / "webkit-canvas.jpg").read_bytes())[0]


def _give(db, user_id: int, photo: bytes = CHROME) -> None:
    store_photo(db, db.get(User, user_id), photo)
    db.commit()


def _address(db, user_id: int) -> str:
    return f"/api/users/{user_id}/photo?v={db.get(User, user_id).photo_hash}"


@pytest.fixture
def w(run_world, db):
    """run_world where run A's student and teacher have different photos; run B's people have none."""
    _give(db, run_world.a.student_id, CHROME)
    _give(db, run_world.a.teacher_id, WEBKIT)
    return run_world


def test_roster(w, db):
    rows = {r["user_id"]: r for r in w.a.teacher_client.get(f"/api/runs/{w.a.run_id}/students").json()}
    assert rows[w.a.student_id]["photo"] == _address(db, w.a.student_id)
    rows_b = w.b.teacher_client.get(f"/api/runs/{w.b.run_id}/students").json()
    assert rows_b[0]["photo"] is None


def test_run_teachers(w, db):
    rows = {r["user_id"]: r for r in w.a.teacher_client.get(f"/api/runs/{w.a.run_id}/teachers").json()}
    assert rows[w.a.teacher_id]["photo"] == _address(db, w.a.teacher_id)
    assert w.b.teacher_client.get(f"/api/runs/{w.b.run_id}/teachers").json()[0]["photo"] is None


def test_progress_rows(w, db):
    students = w.a.teacher_client.get(f"/api/runs/{w.a.run_id}/dashboard/progress").json()["students"]
    assert students[0]["photo"] == _address(db, w.a.student_id)
    students_b = w.b.teacher_client.get(f"/api/runs/{w.b.run_id}/dashboard/progress").json()["students"]
    assert students_b[0]["photo"] is None


def test_side_panel_title(w, db):
    base = f"/api/runs/{w.a.run_id}/students/{w.a.student_id}/sequences/{w.a.sequence_id}/items"
    assert w.a.teacher_client.get(base).json()["student"]["photo"] == _address(db, w.a.student_id)
    base_b = f"/api/runs/{w.b.run_id}/students/{w.b.student_id}/sequences/{w.b.sequence_id}/items"
    assert w.b.teacher_client.get(base_b).json()["student"]["photo"] is None


def test_submission_cards(w, db):
    grid = w.a.teacher_client.get(f"/api/runs/{w.a.run_id}/dashboard/mini-projects").json()
    cell = grid["mini_projects"][0]["groups"][0]
    assert cell["latest_submission"]["submitted_by"]["photo"] == _address(db, w.a.student_id)
    assert cell["latest_evaluation"]["evaluated_by"]["photo"] == _address(db, w.a.teacher_id)
    thread = w.a.teacher_client.get(
        f"/api/runs/{w.a.run_id}/dashboard/mini-projects/{w.a.mp_id}/groups/{w.a.group_id}/submissions").json()
    assert thread["submissions"][0]["submitted_by"]["photo"] == _address(db, w.a.student_id)
    assert thread["submissions"][0]["evaluation"]["evaluated_by"]["photo"] == _address(db, w.a.teacher_id)
    grid_b = w.b.teacher_client.get(f"/api/runs/{w.b.run_id}/dashboard/mini-projects").json()
    cell_b = grid_b["mini_projects"][0]["groups"][0]
    assert cell_b["latest_submission"]["submitted_by"]["photo"] is None
    assert cell_b["latest_evaluation"]["evaluated_by"]["photo"] is None
    thread_b = w.b.teacher_client.get(
        f"/api/runs/{w.b.run_id}/dashboard/mini-projects/{w.b.mp_id}/groups/{w.b.group_id}/submissions").json()
    assert thread_b["submissions"][0]["submitted_by"]["photo"] is None
    assert thread_b["submissions"][0]["evaluation"]["evaluated_by"]["photo"] is None


def test_my_teachers(w, db):
    assert w.a.student_client.get(f"/api/courses/{w.course.slug}/my-teachers").json() == [
        {"user_id": w.a.teacher_id, "full_name": "Teacher A", "photo": _address(db, w.a.teacher_id)}]
    assert w.b.student_client.get(f"/api/courses/{w.course.slug}/my-teachers").json() == [
        {"user_id": w.b.teacher_id, "full_name": "Teacher B", "photo": None}]


def test_student_mini_project_page(w, db):
    page = w.a.student_client.get(f"/api/courses/{w.course.slug}/blocks/{w.a.block_slug}/mini-project").json()
    assert page["group"]["members"][0]["photo"] == _address(db, w.a.student_id)
    entry = page["submission_history"][0]
    assert entry["submitted_by_photo"] == _address(db, w.a.student_id)
    assert entry["evaluation"]["evaluated_by_photo"] == _address(db, w.a.teacher_id)
    page_b = w.b.student_client.get(f"/api/courses/{w.course.slug}/blocks/{w.b.block_slug}/mini-project").json()
    assert page_b["group"]["members"][0]["photo"] is None
    assert page_b["submission_history"][0]["submitted_by_photo"] is None
    assert page_b["submission_history"][0]["evaluation"]["evaluated_by_photo"] is None


def test_panel_users_use_the_panel_address(w, db, admin_client):
    token = panel_service.mint(db)
    users = {u["id"]: u for u in admin_client.get(f"/api/superuser/{token}/users?q=student").json()["users"]}
    student = db.get(User, w.a.student_id)
    assert users[w.a.student_id]["photo"] == f"/api/superuser/{token}/users/{student.id}/photo?v={student.photo_hash}"
    assert users[w.b.student_id]["photo"] is None


def test_student_page_tells_people_apart(w, db, make_user):
    """A teammate without a photo submits again: each member and entry carries its own person's address."""
    from mathion.models import RunStudent, Submission
    from mathion.models_auth import StudentEnrollment
    mate = make_user(full_name="Teammate")
    db.add_all([RunStudent(run_id=w.a.run_id, user_id=mate.id, group_id=w.a.group_id),
                StudentEnrollment(user_id=mate.id, version_id=w.version.id, is_active=True, run_id=w.a.run_id)])
    db.flush()
    db.add(Submission(mini_project_id=w.a.mp_id, group_id=w.a.group_id, submission_number=2,
                      submitted_by=mate.id, file_path="second.pdf", file_size=8))
    db.commit()
    page = w.a.student_client.get(f"/api/courses/{w.course.slug}/blocks/{w.a.block_slug}/mini-project").json()
    assert {m["user_id"]: m["photo"] for m in page["group"]["members"]} == {
        w.a.student_id: _address(db, w.a.student_id), mate.id: None}
    by_number = {e["submission_number"]: e for e in page["submission_history"]}
    assert by_number[2]["submitted_by_photo"] is None
    assert by_number[2]["evaluation"] is None
    assert by_number[1]["submitted_by_photo"] == _address(db, w.a.student_id)
    assert by_number[1]["evaluation"]["evaluated_by_photo"] == _address(db, w.a.teacher_id)


# --- write answers carry the same field -----------------------------------------

def test_roster_and_teacher_writes(w, db, make_user):
    newcomer = make_user(full_name="Newcomer")
    _give(db, newcomer.id, WEBKIT)
    r = w.a.teacher_client.post(f"/api/runs/{w.a.run_id}/students", json={"email": newcomer.email})
    assert r.status_code == 201, r.text
    assert r.json()["photo"] == _address(db, newcomer.id)
    r = w.a.teacher_client.patch(f"/api/runs/{w.a.run_id}/students/{w.a.student_id}", json={"group_id": None})
    assert r.status_code == 200, r.text
    assert r.json()["photo"] == _address(db, w.a.student_id)
    helper = make_user(full_name="Helper")
    _give(db, helper.id)
    r = w.main_client.post(f"/api/runs/{w.a.run_id}/teachers", json={"email": helper.email})
    assert r.status_code == 201, r.text
    assert r.json()["photo"] == _address(db, helper.id)


def test_panel_writes(w, db, admin_client):
    token = panel_service.mint(db)
    base = f"/api/superuser/{token}/users"
    student = db.get(User, w.a.student_id)
    address = f"{base}/{student.id}/photo?v={student.photo_hash}"
    created = admin_client.post(base, json={"email": "fresh@example.com", "full_name": "Fresh"})
    assert created.status_code == 201, created.text
    assert created.json()["photo"] is None
    for method, path, body in (("patch", f"{base}/{student.id}", {"full_name": "Student A Renamed"}),
                               ("post", f"{base}/{student.id}/disable", None),
                               ("post", f"{base}/{student.id}/enable", None)):
        r = getattr(admin_client, method)(path, **({"json": body} if body is not None else {}))
        assert r.status_code == 200, (path, r.text)
        assert r.json()["photo"] == address
    removed = admin_client.delete(f"{base}/{student.id}/photo")
    assert removed.status_code == 200, removed.text
    assert removed.json()["photo"] is None


# --- the student mini-project page reads one snapshot ---------------------------

def test_student_page_lists_only_members_of_one_moment(w, db, make_user, monkeypatch):
    """Viewer in A, a stranger in B; a roster import swaps both while the page loads. Never in one group."""
    from mathion.api import student_mini_projects
    from mathion.database import SessionLocal
    from mathion.models import Group, RunStudent
    from mathion.models_auth import StudentEnrollment
    other = Group(run_id=w.a.run_id, name="Other group")
    db.add(other)
    stranger = make_user(full_name="Stranger")
    db.flush()
    db.add_all([RunStudent(run_id=w.a.run_id, user_id=stranger.id, group_id=other.id),
                StudentEnrollment(user_id=stranger.id, version_id=w.version.id, is_active=True, run_id=w.a.run_id)])
    db.commit()
    stranger_id, group_a = stranger.id, w.a.group_id
    real = student_mini_projects.get_submitter_group

    def swap_after(session, run_id, user_id):
        group = real(session, run_id, user_id)
        with SessionLocal() as s:
            s.execute(RunStudent.__table__.update().where(RunStudent.user_id == w.a.student_id)
                      .values(group_id=other.id))
            s.execute(RunStudent.__table__.update().where(RunStudent.user_id == stranger_id)
                      .values(group_id=group_a))
            s.commit()
        return group
    monkeypatch.setattr(student_mini_projects, "get_submitter_group", swap_after)
    page = w.a.student_client.get(f"/api/courses/{w.course.slug}/blocks/{w.a.block_slug}/mini-project").json()
    assert [m["user_id"] for m in page["group"]["members"]] == [w.a.student_id]


def test_the_roster_says_whose_account_is_disabled(run_world, db):
    w = run_world
    url = f"/api/runs/{w.a.run_id}/students"
    flag = lambda: {r["user_id"]: r["user_is_disabled"] for r in w.a.teacher_client.get(url).json()}[w.a.student_id]  # noqa: E731
    assert flag() is False
    db.get(User, w.a.student_id).is_disabled = True
    db.commit()
    assert flag() is True
