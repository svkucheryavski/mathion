"""A disabled version freezes its runs: reads work, writes answer 403."""
import io

import pytest
from sqlalchemy import func, select

from mathion.models import CourseVersion, Group, Run, RunStudent, User
from tests.publishing import new_run

DETAIL = "Run version is disabled"


@pytest.fixture
def frozen(admin_client, student_client_for, db, seed_run_with_published_mp):
    """A run with groups, a file, a hand-in and a grade, plus an empty draft run, on a version then disabled."""
    run, ga, gb, mp = seed_run_with_published_mp()
    empty_group = admin_client.post(f"/api/runs/{run['id']}/groups", json={"name": "Empty"})
    assert empty_group.status_code == 201, empty_group.text
    run_obj = db.get(Run, run["id"])
    draft = new_run(admin_client, run_obj.version.course_id, title="Draft", start_date="2026-01-01",
                    end_date="2026-02-01", version_id=run_obj.version_id)
    assert draft.status_code == 201, draft.text
    asset = admin_client.post(f"/api/runs/{run['id']}/assets",
                              files={"file": ("data.csv", io.BytesIO(b"a,b\n1,2"), "text/csv")})
    assert asset.status_code == 201, asset.text
    sub = student_client_for("alice@example.com").post(
        f"/api/mini-projects/{mp['id']}/submissions",
        data={"group_id": ga["id"]}, files={"file": ("r.pdf", io.BytesIO(b"%PDF-1.4"), "application/pdf")})
    assert sub.status_code == 201, sub.text
    sub = sub.json()
    ev = admin_client.post(f"/api/submissions/{sub['id']}/evaluation", data={"result": "accepted"})
    assert ev.status_code == 201, ev.text
    alice = db.scalar(select(User).where(User.email == "alice@example.com"))
    bob = db.scalar(select(User).where(User.email == "bob@example.com"))
    version = db.get(Run, run["id"]).version
    version.is_disabled = True
    db.commit()
    return {"run": run, "ga": ga, "gb": gb, "empty_group": empty_group.json(), "draft": draft.json(),
            "mp": mp, "asset": asset.json(), "sub": sub, "ev": ev.json(),
            "alice": alice.id, "bob": bob.id, "version_id": version.id}


def _refused(response):
    assert response.status_code == 403, response.text
    assert response.json()["detail"] == DETAIL


def _roster(db, run_id):
    db.expire_all()
    return sorted((rs.user_id, rs.group_id) for rs in db.scalars(select(RunStudent).where(RunStudent.run_id == run_id)))


def _groups(db, run_id):
    db.expire_all()
    return sorted((g.id, g.name, g.is_disabled) for g in db.scalars(select(Group).where(Group.run_id == run_id)))


RUN_WRITES = {
    "patch run": lambda c, w: c.patch(f"/api/runs/{w['run']['id']}", json={"title": "Changed"}),
    "move student": lambda c, w: c.patch(f"/api/runs/{w['run']['id']}/students/{w['alice']}", json={"group_id": w["gb"]["id"]}),
    "remove student": lambda c, w: c.delete(f"/api/runs/{w['run']['id']}/students/{w['alice']}"),
    "bulk delete": lambda c, w: c.post(f"/api/runs/{w['run']['id']}/students/bulk-delete", json={"user_ids": [w["alice"]]}),
    "bulk move": lambda c, w: c.post(f"/api/runs/{w['run']['id']}/students/bulk-move", json={"user_ids": [w["alice"]], "group_id": w["gb"]["id"]}),
    "create group": lambda c, w: c.post(f"/api/runs/{w['run']['id']}/groups", json={"name": "New"}),
    "rename group": lambda c, w: c.patch(f"/api/groups/{w['ga']['id']}", json={"name": "Renamed"}),
    "disable group": lambda c, w: c.patch(f"/api/groups/{w['ga']['id']}", json={"is_disabled": True}),
    "delete group": lambda c, w: c.delete(f"/api/groups/{w['empty_group']['id']}"),
}


@pytest.mark.parametrize("name", list(RUN_WRITES))
def test_run_writes_refused_on_disabled_version(name, admin_client, db, frozen):
    run_id = frozen["run"]["id"]
    before = (_roster(db, run_id), _groups(db, run_id), db.get(Run, run_id).title)
    _refused(RUN_WRITES[name](admin_client, frozen))
    assert (_roster(db, run_id), _groups(db, run_id), db.get(Run, run_id).title) == before


def test_run_force_delete_refused_on_disabled_version(admin_client, db, frozen):
    run_id = frozen["run"]["id"]
    assert admin_client.post(f"/api/runs/{run_id}/unpublish").status_code == 200
    _refused(admin_client.delete(f"/api/runs/{run_id}?force=true"))
    db.expire_all()
    assert db.get(Run, run_id) is not None


def test_empty_run_delete_refused_on_disabled_version(admin_client, db, frozen):
    _refused(admin_client.delete(f"/api/runs/{frozen['draft']['id']}"))
    db.expire_all()
    assert db.get(Run, frozen["draft"]["id"]) is not None


def test_teacher_refused_on_disabled_version(student_client_for, db, frozen):
    teacher = student_client_for("teach@example.com")
    _refused(RUN_WRITES["patch run"](teacher, frozen))
    _refused(RUN_WRITES["move student"](teacher, frozen))
    db.expire_all()
    assert db.get(Run, frozen["run"]["id"]).title == "R"


def test_single_add_refused_before_unpublished_check(admin_client, db, frozen):
    users = db.scalar(select(func.count(User.id)))
    _refused(admin_client.post(f"/api/runs/{frozen['draft']['id']}/students", json={"email": "new3@example.com"}))
    db.expire_all()
    assert db.scalar(select(func.count(User.id))) == users


def test_batch_add_creates_no_account_on_disabled_version(admin_client, db, frozen):
    users = db.scalar(select(func.count(User.id)))
    _refused(admin_client.post(f"/api/runs/{frozen['run']['id']}/students/batch",
                               json={"rows": [{"email": "new1@example.com"}, {"email": "new2@example.com"}]}))
    db.expire_all()
    assert db.scalar(select(func.count(User.id))) == users


def test_allowed_on_disabled_version(admin_client, db, frozen):
    run_id = frozen["run"]["id"]
    assert admin_client.get(f"/api/runs/{run_id}/students").status_code == 200
    assert admin_client.post(f"/api/runs/{run_id}/render", json={"content_md": "Hello"}).status_code == 200
    assert admin_client.get(f"/api/runs/{run_id}/assets/data.csv").status_code == 200
    assert admin_client.get(f"/api/submissions/{frozen['sub']['id']}/file").status_code == 200
    assert admin_client.post(f"/api/runs/{run_id}/teachers", json={"email": "second@example.com"}).status_code == 201
    second = db.scalar(select(User).where(User.email == "second@example.com"))
    assert admin_client.delete(f"/api/runs/{run_id}/teachers/{second.id}").status_code == 204
    assert admin_client.post(f"/api/runs/{run_id}/unpublish").status_code == 200
    db.expire_all()
    assert db.get(CourseVersion, frozen["version_id"]).is_disabled is True
