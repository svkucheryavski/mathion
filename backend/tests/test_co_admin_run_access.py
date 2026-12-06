"""Co-admins R2: runs and student data are for the main admin and for a run's
own teachers and students. A co-admin gets nothing from being a co-admin."""
import io
from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi.routing import iter_route_contexts

from mathion.api.authz import MAIN_ADMIN_ONLY
from mathion.main import app
from mathion.models import (
    ROLE_MAIN, Block, CourseAdmin, Group, MiniProject, Run, RunAsset, RunStudent, RunTeacher, Submission,
)
from mathion.models_auth import StudentEnrollment
from tests.conftest import RUN_END_DATE_FAR

REFUSED = (403, 404)
# 422 would be a request the route never read, 405 a wrong method.
NOT_REACHED = (401, 403, 404, 405, 422)

RUN_PREFIXES = ("/api/runs", "/api/mini-projects", "/api/submissions", "/api/evaluations", "/api/groups",
                "/api/teaching", "/api/courses/{course_id}/runs", "/api/courses/{course_id}/enroll",
                "/api/courses/{course_id}/students", "/api/courses/{slug}/")


def all_routes(app) -> set[tuple[str, str]]:
    """(method, path) of every route of the app."""
    return {(method, ctx.path) for ctx in iter_route_contexts(app.routes) for method in (ctx.methods or ())}


def req(template: str, kwargs=None):
    """A request builder: the url from the world's ids, the body made new for each call."""
    def build(world, run):
        url = template.format(course_id=world.course.id, slug=world.course.slug, **vars(run))
        return url, (kwargs(run) if kwargs else {})
    return build


def _json(make):
    return lambda run: {"json": make(run)}


def _pdf(run):
    return {"files": {"file": ("report.pdf", io.BytesIO(b"%PDF-1.4"), "application/pdf")}}


def _csv(name):
    return lambda run: {"files": {"file": (name, io.BytesIO(b"x,y\n1,2"), "text/csv")}}


def _force(run):
    return {"params": {"force": "true"}}


def _later(days: int) -> str:
    return (datetime.now(timezone.utc) + timedelta(days=days)).isoformat()


# Course routes that serve no run or student data: course details, authoring, the main admin's own, the caller's own.
COURSE_ROUTES_NOT_RUNS = {
    ("GET", "/api/courses/{course_id}"),  # course details
    ("GET", "/api/courses/by-slug/{slug}"),  # course details
    ("GET", "/api/courses/{course_id}/admins"),  # authoring
    ("GET", "/api/courses/{course_id}/versions"),  # authoring
    ("POST", "/api/courses/{course_id}/versions"),  # authoring
    ("POST", "/api/courses/{course_id}/archive-import/check"),  # authoring
    ("POST", "/api/courses/{course_id}/olx-import/check"),  # authoring
    ("PATCH", "/api/courses/{course_id}"),  # main admin only
    ("POST", "/api/courses/{course_id}/co-admins"),  # main admin only
    ("DELETE", "/api/courses/{course_id}/co-admins/{user_id}"),  # main admin only
    ("GET", "/api/courses/{course_slug}/my-version"),  # the caller's own
}

# Every route under RUN_PREFIXES: its kind and a valid request for one run.
RUN_ROUTES = {
    # the course's runs and enrolments
    ("POST", "/api/courses/{course_id}/runs"): ("main_only", req("/api/courses/{course_id}/runs", _json(
        lambda r: {"title": "New run", "start_date": "2026-01-01", "end_date": RUN_END_DATE_FAR}))),
    ("GET", "/api/courses/{course_id}/runs"): ("main_only", req("/api/courses/{course_id}/runs")),
    ("POST", "/api/courses/{course_id}/enroll"): ("main_only", req(
        "/api/courses/{course_id}/enroll", _json(lambda r: {"email": "enrolled@example.com"}))),
    ("POST", "/api/courses/{course_id}/enroll-batch"): ("main_only", req(
        "/api/courses/{course_id}/enroll-batch", _json(lambda r: {"emails": ["batch@example.com"]}))),
    ("GET", "/api/courses/{course_id}/students"): ("main_only", req("/api/courses/{course_id}/students")),
    ("DELETE", "/api/courses/{course_id}/students/{user_id}"): ("main_only", req(
        "/api/courses/{course_id}/students/{student_id}")),
    # a run
    ("GET", "/api/runs/{run_id}"): ("staff", req("/api/runs/{run_id}")),
    ("PATCH", "/api/runs/{run_id}"): ("staff", req("/api/runs/{run_id}", _json(lambda r: {"title": "Renamed"}))),
    ("DELETE", "/api/runs/{run_id}"): ("main_only", req("/api/runs/{run_id}")),
    ("POST", "/api/runs/{run_id}/publish"): ("main_only", req("/api/runs/{run_id}/publish")),
    ("POST", "/api/runs/{run_id}/unpublish"): ("main_only", req("/api/runs/{run_id}/unpublish")),
    # its teachers
    ("GET", "/api/runs/{run_id}/teachers"): ("staff", req("/api/runs/{run_id}/teachers")),
    ("POST", "/api/runs/{run_id}/teachers"): ("main_only", req(
        "/api/runs/{run_id}/teachers", _json(lambda r: {"email": "new-teacher@example.com"}))),
    ("DELETE", "/api/runs/{run_id}/teachers/{user_id}"): ("main_only", req(
        "/api/runs/{run_id}/teachers/{teacher_id}")),
    # its students
    ("GET", "/api/runs/{run_id}/students"): ("staff", req("/api/runs/{run_id}/students")),
    ("POST", "/api/runs/{run_id}/students"): ("staff", req("/api/runs/{run_id}/students", _json(
        lambda r: {"email": "new-student@example.com", "group_id": r.group_id}))),
    ("POST", "/api/runs/{run_id}/students/batch"): ("staff", req("/api/runs/{run_id}/students/batch", _json(
        lambda r: {"rows": [{"email": "batch-student@example.com", "group": "Batch group"}]}))),
    ("POST", "/api/runs/{run_id}/students/bulk-delete"): ("staff", req(
        "/api/runs/{run_id}/students/bulk-delete", _json(lambda r: {"user_ids": [r.student_id]}))),
    ("POST", "/api/runs/{run_id}/students/bulk-move"): ("staff", req(
        "/api/runs/{run_id}/students/bulk-move",
        _json(lambda r: {"user_ids": [r.student_id], "group_id": r.group_id}))),
    ("PATCH", "/api/runs/{run_id}/students/{user_id}"): ("staff", req(
        "/api/runs/{run_id}/students/{student_id}", _json(lambda r: {"group_id": r.group_id}))),
    ("DELETE", "/api/runs/{run_id}/students/{user_id}"): ("staff", req("/api/runs/{run_id}/students/{student_id}")),
    ("GET", "/api/runs/{run_id}/students/{user_id}/sequences/{sequence_id}/items"): ("staff", req(
        "/api/runs/{run_id}/students/{student_id}/sequences/{sequence_id}/items")),
    # its groups
    ("GET", "/api/runs/{run_id}/groups"): ("staff", req("/api/runs/{run_id}/groups")),
    ("POST", "/api/runs/{run_id}/groups"): ("staff", req(
        "/api/runs/{run_id}/groups", _json(lambda r: {"name": "New group"}))),
    ("PATCH", "/api/groups/{group_id}"): ("staff", req(
        "/api/groups/{group_id}", _json(lambda r: {"name": "Renamed group"}))),
    ("DELETE", "/api/groups/{group_id}"): ("staff", req("/api/groups/{group_id}")),
    # its mini-projects
    ("GET", "/api/runs/{run_id}/mini-projects"): ("staff", req("/api/runs/{run_id}/mini-projects")),
    ("POST", "/api/runs/{run_id}/mini-projects"): ("staff", req("/api/runs/{run_id}/mini-projects", _json(
        lambda r: {"block_id": r.block_id, "assignment_md": "Report."}))),
    ("GET", "/api/mini-projects/{mp_id}"): ("staff", req("/api/mini-projects/{mp_id}")),
    ("PATCH", "/api/mini-projects/{mp_id}"): ("staff", req(
        "/api/mini-projects/{mp_id}", _json(lambda r: {"resubmission_deadline": _later(150)}))),
    ("DELETE", "/api/mini-projects/{mp_id}"): ("force", req("/api/mini-projects/{mp_id}", _force)),
    ("POST", "/api/mini-projects/{mp_id}/publish"): ("staff", req("/api/mini-projects/{mp_id}/publish")),
    # submissions and evaluations
    ("GET", "/api/mini-projects/{mp_id}/submissions"): ("staff", req("/api/mini-projects/{mp_id}/submissions")),
    ("POST", "/api/mini-projects/{mp_id}/submissions"): ("student", req(
        "/api/mini-projects/{mp_id}/submissions", _pdf)),
    ("GET", "/api/submissions/{sid}"): ("staff", req("/api/submissions/{submission_id}")),
    ("GET", "/api/submissions/{sid}/file"): ("staff", req("/api/submissions/{submission_id}/file")),
    ("GET", "/api/submissions/{sid}/evaluation"): ("staff", req("/api/submissions/{submission_id}/evaluation")),
    ("POST", "/api/submissions/{sid}/evaluation"): ("staff", req(
        "/api/submissions/{submission_id}/evaluation", lambda r: {"data": {"result": "accepted"}})),
    ("PATCH", "/api/evaluations/{eid}"): ("staff", req(
        "/api/evaluations/{evaluation_id}", _json(lambda r: {"score": 80}))),
    ("GET", "/api/evaluations/{eid}/feedback-file"): ("staff", req(
        "/api/evaluations/{evaluation_id}/feedback-file")),
    # run files
    ("GET", "/api/runs/{run_id}/assets"): ("staff", req("/api/runs/{run_id}/assets")),
    ("POST", "/api/runs/{run_id}/assets"): ("staff", req("/api/runs/{run_id}/assets", _csv("extra.csv"))),
    ("PUT", "/api/runs/{run_id}/assets/{asset_id}"): ("staff", req(
        "/api/runs/{run_id}/assets/{asset_id}", _csv("data.csv"))),
    ("GET", "/api/runs/{run_id}/assets/{filename}"): ("staff", req("/api/runs/{run_id}/assets/{asset_filename}")),
    ("DELETE", "/api/runs/{run_id}/assets/{asset_id}"): ("force", req(
        "/api/runs/{run_id}/assets/{asset_id}", _force)),
    ("POST", "/api/runs/{run_id}/render"): ("staff", req(
        "/api/runs/{run_id}/render", _json(lambda r: {"content_md": "Hello"}))),
    # the teacher's pages
    ("GET", "/api/runs/{run_id}/dashboard/progress"): ("staff", req("/api/runs/{run_id}/dashboard/progress")),
    ("GET", "/api/runs/{run_id}/dashboard/mini-projects"): ("staff", req(
        "/api/runs/{run_id}/dashboard/mini-projects")),
    ("GET", "/api/runs/{run_id}/dashboard/mini-projects/{mp_id}/groups/{group_id}/submissions"): ("staff", req(
        "/api/runs/{run_id}/dashboard/mini-projects/{mp_id}/groups/{group_id}/submissions")),
    ("GET", "/api/teaching/runs"): ("list", req("/api/teaching/runs")),
    # a student's own pages
    ("GET", "/api/courses/{slug}/mini-projects"): ("student", req("/api/courses/{slug}/mini-projects")),
    ("GET", "/api/courses/{slug}/my-teachers"): ("student", req("/api/courses/{slug}/my-teachers")),
    ("GET", "/api/courses/{slug}/blocks/{block_slug}/mini-project"): ("student", req(
        "/api/courses/{slug}/blocks/{block_slug}/mini-project")),
}
ROUTE_IDS = [f"{method} {path}" for method, path in RUN_ROUTES]
STAFF_ROUTES = [route for route, (kind, _) in RUN_ROUTES.items() if kind == "staff"]
STAFF_IDS = [f"{method} {path}" for method, path in STAFF_ROUTES]


def send(client, route, world, run):
    url, kwargs = RUN_ROUTES[route][1](world, run)
    return getattr(client, route[0].lower())(url, **kwargs)


def listed_runs(response) -> set[int]:
    assert response.status_code == 200
    return {row["run"]["id"] for row in response.json()}


def teach(db, world, run) -> None:
    db.add(RunTeacher(run_id=run.run_id, user_id=world.co.id))
    db.commit()


def test_run_world_is_real(run_world, admin_client):
    for run in (run_world.a, run_world.b):
        for url in (
            f"/api/runs/{run.run_id}",
            f"/api/mini-projects/{run.mp_id}",
            f"/api/submissions/{run.submission_id}",
            f"/api/submissions/{run.submission_id}/file",
            f"/api/evaluations/{run.evaluation_id}/feedback-file",
            f"/api/runs/{run.run_id}/assets/{run.asset_filename}",
            f"/api/runs/{run.run_id}/students/{run.student_id}/sequences/{run.sequence_id}/items",
            f"/api/runs/{run.run_id}/dashboard/mini-projects/{run.mp_id}/groups/{run.group_id}/submissions",
        ):
            assert admin_client.get(url).status_code == 200, url
        assert admin_client.delete(f"/api/mini-projects/{run.mp_id}").status_code == 409
        assert admin_client.delete(f"/api/runs/{run.run_id}/assets/{run.asset_id}").status_code == 409
    assert run_world.a.student_client.get(f"/api/courses/{run_world.course.slug}/mini-projects").status_code == 200
    assert run_world.b.teacher_client.get(f"/api/runs/{run_world.b.run_id}").status_code == 200
    assert run_world.draft.state == "created"
    assert run_world.version.state == "published"


def test_the_walker_sees_the_app():
    assert len(all_routes(app)) > 150


def test_every_run_route_is_in_the_table():
    # A route added later fails here until it is given a kind.
    found = {route for route in all_routes(app) if route[1].startswith(RUN_PREFIXES)}
    assert found == set(RUN_ROUTES)


def test_every_course_route_is_classified():
    # A new course route fails here until it is listed as a run route or as one outside runs.
    found = {route for route in all_routes(app) if route[1].startswith("/api/courses/")}
    assert found == {r for r in RUN_ROUTES if r[1].startswith("/api/courses/")} | COURSE_ROUTES_NOT_RUNS


@pytest.mark.parametrize("route", RUN_ROUTES, ids=ROUTE_IDS)
def test_co_admin_is_refused(run_world, route):
    kind = RUN_ROUTES[route][0]
    r = send(run_world.co_client, route, run_world, run_world.a)
    if kind == "main_only":
        assert (r.status_code, r.json()["detail"]) == (403, MAIN_ADMIN_ONLY)
    elif kind == "force":
        # The run check answers before the force check is reached.
        assert (r.status_code, r.json()["detail"]) == (403, "Run admin or teacher access required")
    elif kind == "list":
        assert listed_runs(r) == set()
    else:
        assert r.status_code in REFUSED


@pytest.mark.parametrize("which", ["a", "b"])
@pytest.mark.parametrize("route", RUN_ROUTES, ids=ROUTE_IDS)
def test_the_rightful_caller_is_allowed(run_world, route, which):
    # Proves each run's request is a real one, so a refusal of it is not a wrong id.
    kind = RUN_ROUTES[route][0]
    run = getattr(run_world, which)
    client = run.student_client if kind == "student" else run_world.main_client
    r = send(client, route, run_world, run)
    if kind == "list":
        assert listed_runs(r) == {run_world.a.run_id, run_world.b.run_id}
    else:
        assert r.status_code not in NOT_REACHED and r.status_code < 500, r.text


@pytest.mark.parametrize("route", RUN_ROUTES, ids=ROUTE_IDS)
def test_teaching_co_admin(run_world, db, route):
    kind = RUN_ROUTES[route][0]
    teach(db, run_world, run_world.a)
    r = send(run_world.co_client, route, run_world, run_world.a)
    if kind in ("main_only", "force"):
        assert (r.status_code, r.json()["detail"]) == (403, MAIN_ADMIN_ONLY)
    elif kind == "list":
        assert listed_runs(r) == {run_world.a.run_id}
    elif kind == "student":
        assert r.status_code in REFUSED
    else:
        assert r.status_code not in NOT_REACHED and r.status_code < 500, r.text
        assert send(run_world.co_client, route, run_world, run_world.b).status_code in REFUSED


@pytest.mark.parametrize("route", STAFF_ROUTES, ids=STAFF_IDS)
def test_teacher_of_a_is_refused_on_b(run_world, route):
    assert send(run_world.a.teacher_client, route, run_world, run_world.b).status_code in REFUSED


def test_teaching_co_admin_keeps_a_teachers_deletes(run_world, db):
    # Nothing was handed in and nothing uses the file, so neither delete needs force.
    run = run_world.a
    teach(db, run_world, run)
    block = Block(version_id=run_world.version.id, title="Second", slug="second", order=2)
    asset = RunAsset(run_id=run.run_id, filename="unused.csv", file_size=1, mime_type="text/csv")
    db.add_all([block, asset])
    db.flush()
    mp = MiniProject(run_id=run.run_id, block_id=block.id, assignment_md="Second.", assignment_html="<p>Second.</p>")
    db.add(mp)
    db.commit()
    assert run_world.co_client.delete(f"/api/mini-projects/{mp.id}").status_code == 204
    assert run_world.co_client.delete(f"/api/runs/{run.run_id}/assets/{asset.id}").status_code == 204


@pytest.mark.parametrize("route", RUN_ROUTES, ids=ROUTE_IDS)
def test_co_admin_who_is_a_student_is_a_student(run_world, db, route):
    # The co-admin joins run A as its student did; being a co-admin adds nothing and takes nothing away.
    run = run_world.a
    db.add_all([
        RunStudent(run_id=run.run_id, user_id=run_world.co.id, group_id=run.group_id),
        StudentEnrollment(user_id=run_world.co.id, version_id=run_world.version.id, is_active=True),
    ])
    db.commit()
    student = send(run.student_client, route, run_world, run)
    co = send(run_world.co_client, route, run_world, run)
    if RUN_ROUTES[route][0] == "list":
        assert listed_runs(co) == listed_runs(student) == set()
    elif student.status_code in (401, 403, 404):
        assert co.status_code == student.status_code
    else:
        assert co.status_code not in NOT_REACHED and co.status_code < 500, co.text


def test_co_admin_who_is_a_student_sees_only_their_groups_submissions(run_world, db, make_user):
    # On this route staff see every group's submissions and a student only their own group's.
    run = run_world.a
    other_group = Group(run_id=run.run_id, name="Other group")
    other_student = make_user(email="other-group@example.com")
    db.add(other_group)
    db.flush()
    other = Submission(mini_project_id=run.mp_id, group_id=other_group.id, submission_number=1,
                       submitted_by=other_student.id, file_path="other.pdf", file_size=8)
    db.add_all([
        other,
        RunStudent(run_id=run.run_id, user_id=other_student.id, group_id=other_group.id),
        RunStudent(run_id=run.run_id, user_id=run_world.co.id, group_id=run.group_id),
        StudentEnrollment(user_id=run_world.co.id, version_id=run_world.version.id, is_active=True),
    ])
    db.commit()
    url = f"/api/mini-projects/{run.mp_id}/submissions"

    def shown(client) -> set[int]:
        r = client.get(url)
        assert r.status_code == 200
        return {row["id"] for row in r.json()}

    assert shown(run_world.main_client) == {run.submission_id, other.id}
    assert shown(run.student_client) == {run.submission_id}
    assert shown(run_world.co_client) == {run.submission_id}


def test_two_roles_one_person(run_world, db, seed_publishable_version):
    # The co-admin of the first course is the main admin of a second one.
    course, version = seed_publishable_version(slug="algebra", name="Algebra")
    own_run = Run(version_id=version["id"], title="Own run", start_date=date(2026, 1, 1),
                  end_date=date(2026, 12, 31), is_published=True)
    db.add_all([own_run, CourseAdmin(course_id=course["id"], user_id=run_world.co.id, role=ROLE_MAIN)])
    db.commit()
    assert listed_runs(run_world.co_client.get("/api/teaching/runs")) == {own_run.id}
    assert run_world.co_client.get(f"/api/courses/{course['id']}/runs").status_code == 200
    r = run_world.co_client.get(f"/api/courses/{run_world.course.id}/runs")
    assert (r.status_code, r.json()["detail"]) == (403, MAIN_ADMIN_ONLY)
