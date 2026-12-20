"""Read pages that check access and then list people read both in one snapshot."""
import pytest
from sqlalchemy import String, delete, update

from mathion.database import SessionLocal
from mathion.models_auth import Session as DBSession, User

# (page, who asks, address, module, a call made after the snapshot starts and before people are read)
PAGES = [
    ("roster", "teacher", "/api/runs/{run}/students", "run_roster", "require_run_admin_or_teacher"),
    ("run teachers", "teacher", "/api/runs/{run}/teachers", "run_teachers", "require_run_admin_or_teacher"),
    ("progress", "teacher", "/api/runs/{run}/dashboard/progress", "dashboard", "require_run_admin_or_teacher"),
    ("grid", "teacher", "/api/runs/{run}/dashboard/mini-projects", "dashboard", "require_run_admin_or_teacher"),
    ("thread", "teacher", "/api/runs/{run}/dashboard/mini-projects/{mp}/groups/{group}/submissions",
     "dashboard", "require_run_admin_or_teacher"),
    ("drilldown", "teacher", "/api/runs/{run}/students/{student}/sequences/{seq}/items",
     "dashboard", "require_run_admin_or_teacher"),
    ("course students", "main", "/api/courses/{course}/students", "enrollment", "require_main_admin"),
    ("course admins", "main", "/api/courses/{course}/admins", "course_admins", "require_course_admin"),
    ("my teachers", "student", "/api/courses/{slug}/my-teachers", "student_mini_projects", "_resolve_student_run"),
    ("mini-project", "student", "/api/courses/{slug}/blocks/{block}/mini-project",
     "student_mini_projects", "_resolve_student_run"),
    ("run files", "teacher", "/api/runs/{run}/assets", "run_assets", "require_run_admin_or_teacher"),
    ("versions", "main", "/api/courses/{course}/versions", "versions", "get_or_404"),
    ("editor tree", "main", "/api/versions/{version}/admin-tree", "authz", "require_course_admin"),
]


def _ask(w, who, address):
    client = {"teacher": w.a.teacher_client, "student": w.a.student_client, "main": w.main_client}[who]
    return client.get(address.format(run=w.a.run_id, mp=w.a.mp_id, group=w.a.group_id, student=w.a.student_id,
                                     seq=w.a.sequence_id, course=w.course.id, slug=w.course.slug,
                                     block=w.a.block_slug, version=w.a.version_id))


@pytest.fixture
def w(run_world, db, make_user):
    """run_world with a second teacher on run A, so the teachers list names someone besides the viewer."""
    from mathion.models import RunTeacher
    db.add(RunTeacher(run_id=run_world.a.run_id, user_id=make_user(full_name="Helper Teacher").id))
    db.commit()
    return run_world


@pytest.mark.parametrize("page,who,address,module,check", PAGES, ids=[p[0] for p in PAGES])
def test_people_are_read_at_the_moment_of_the_check(w, db, monkeypatch, page, who, address, module, check):
    """Everyone is renamed once the snapshot has started: the page shows the names of the moment it started."""
    import importlib
    mod = importlib.import_module(f"mathion.api.{module}")
    real = getattr(mod, check)
    known = [x for u in db.query(User) for x in (u.full_name, u.email) if x]

    def rename_first(*args, **kwargs):
        with SessionLocal() as s:
            s.execute(update(User).values(full_name="Later", email="later-" + User.id.cast(String) + "@x.org"))
            s.commit()
        return real(*args, **kwargs)
    monkeypatch.setattr(mod, check, rename_first)
    db.expire_all()   # a real request starts with an empty session; tests share this one
    r = _ask(w, who, address)
    assert r.status_code == 200, r.text
    assert "Later" not in r.text and "later-" not in r.text
    assert any(x in r.text for x in known), r.text


@pytest.mark.parametrize("page,who,address,module,check", PAGES, ids=[p[0] for p in PAGES])
def test_a_sign_in_ended_before_the_snapshot_reads_nothing(w, monkeypatch, page, who, address, module, check):
    from mathion import dependencies
    real = dependencies.validate_session

    def then_sign_out(*args):
        found = real(*args)
        with SessionLocal() as s:
            s.execute(delete(DBSession))
            s.commit()
        return found
    monkeypatch.setattr(dependencies, "validate_session", then_sign_out)
    assert _ask(w, who, address).status_code == 401


@pytest.mark.parametrize("page,who,address,module,check", PAGES, ids=[p[0] for p in PAGES])
def test_an_account_disabled_before_the_snapshot_reads_nothing(w, monkeypatch, page, who, address, module, check):
    from mathion import dependencies
    real = dependencies.validate_session

    def then_disable(*args):
        found = real(*args)
        with SessionLocal() as s:
            s.execute(update(User).values(is_disabled=True))
            s.commit()
        return found
    monkeypatch.setattr(dependencies, "validate_session", then_disable)
    assert _ask(w, who, address).status_code == 401


def test_import_status_names_nobody_once_access_is_gone(co_admin_course, monkeypatch):
    """The co-admin is removed right after the status check passes: the editor's name is not sent."""
    from mathion.api import olx_import
    from mathion.models import CourseAdmin
    w = co_admin_course
    r = w.co_client.post(f"/api/courses/{w.course.id}/versions",
                         json={"label": olx_import.UNFINISHED + ": Demo", "info_md": ""})
    vid = r.json()["id"]
    assert w.main_client.post(f"/api/versions/{vid}/blocks", json={"title": "B", "info": ""}).status_code == 201
    real = olx_import._course_admin_version
    calls = []

    def then_remove(*args):
        real(*args)
        if not calls:
            calls.append(1)
            with SessionLocal() as s:
                s.execute(delete(CourseAdmin).where(CourseAdmin.user_id == w.co.id))
                s.commit()
    monkeypatch.setattr(olx_import, "_course_admin_version", then_remove)
    r = w.co_client.get(f"/api/versions/{vid}/olx-import/status")
    assert r.status_code == 403, r.text
    assert "Main Admin" not in r.text
