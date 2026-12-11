from tests.publishing import new_run


def _make_published_run(admin_client, seed_publishable_version, groups_enabled=False):
    course, _ = seed_publishable_version()
    run = new_run(admin_client, course['id'], **{
            "title": "R", "start_date": "2026-01-01", "end_date": "2026-06-01",
            "groups_enabled": groups_enabled,
        }).json()
    # Publish so the add-student gate (§8) is satisfied.
    admin_client.post(f"/api/runs/{run['id']}/teachers", json={"email": "teach@example.com"})
    pub = admin_client.post(f"/api/runs/{run['id']}/publish")
    assert pub.status_code == 200, pub.json()
    return run


def test_add_student_creates_user_and_enrollment(admin_client, db, seed_publishable_version):
    from mathion.models_auth import StudentEnrollment, User
    run = _make_published_run(admin_client, seed_publishable_version)
    response = admin_client.post(
        f"/api/runs/{run['id']}/students", json={"email": "alice@example.com"}
    )
    assert response.status_code == 201
    assert response.json()["user_email"] == "alice@example.com"
    user = db.query(User).filter_by(email="alice@example.com").one()
    enrollment = db.query(StudentEnrollment).filter_by(
        user_id=user.id, version_id=run["version_id"]
    ).one()
    assert enrollment.is_active is True


def test_add_student_with_group(admin_client, db, seed_publishable_version):
    from mathion.models import Group
    run = _make_published_run(admin_client, seed_publishable_version, groups_enabled=True)
    g = Group(run_id=run["id"], name="A")
    db.add(g); db.commit(); db.refresh(g)
    response = admin_client.post(
        f"/api/runs/{run['id']}/students", json={"email": "a@example.com", "group_id": g.id}
    )
    assert response.status_code == 201
    assert response.json()["group_id"] == g.id


def test_group_capacity_enforced_at_10(admin_client, db, seed_publishable_version):
    from mathion.models import Group, RunStudent
    from mathion.models_auth import User
    run = _make_published_run(admin_client, seed_publishable_version, groups_enabled=True)
    g = Group(run_id=run["id"], name="A")
    db.add(g); db.flush()
    for i in range(10):
        u = User(email=f"u{i}@example.com")
        db.add(u); db.flush()
        db.add(RunStudent(run_id=run["id"], user_id=u.id, group_id=g.id))
    db.commit()
    response = admin_client.post(
        f"/api/runs/{run['id']}/students", json={"email": "overflow@example.com", "group_id": g.id}
    )
    assert response.status_code == 409


def test_list_students(admin_client, seed_publishable_version):
    run = _make_published_run(admin_client, seed_publishable_version)
    admin_client.post(f"/api/runs/{run['id']}/students", json={"email": "a@example.com"})
    admin_client.post(f"/api/runs/{run['id']}/students", json={"email": "b@example.com"})
    response = admin_client.get(f"/api/runs/{run['id']}/students")
    assert response.status_code == 200
    assert len(response.json()) == 2


def test_patch_student_change_group(admin_client, db, seed_publishable_version):
    from mathion.models import Group
    run = _make_published_run(admin_client, seed_publishable_version, groups_enabled=True)
    g1 = Group(run_id=run["id"], name="A"); db.add(g1)
    g2 = Group(run_id=run["id"], name="B"); db.add(g2)
    db.commit(); db.refresh(g1); db.refresh(g2)
    s = admin_client.post(
        f"/api/runs/{run['id']}/students", json={"email": "x@example.com", "group_id": g1.id}
    ).json()
    response = admin_client.patch(
        f"/api/runs/{run['id']}/students/{s['user_id']}", json={"group_id": g2.id}
    )
    assert response.status_code == 200
    assert response.json()["group_id"] == g2.id


def test_remove_student_deactivates_enrollment_when_no_other_run(admin_client, db, seed_publishable_version):
    from mathion.models_auth import StudentEnrollment
    run = _make_published_run(admin_client, seed_publishable_version)
    s = admin_client.post(
        f"/api/runs/{run['id']}/students", json={"email": "x@example.com"}
    ).json()
    response = admin_client.delete(f"/api/runs/{run['id']}/students/{s['user_id']}")
    assert response.status_code == 204
    enrollment = db.query(StudentEnrollment).filter_by(
        user_id=s["user_id"], version_id=run["version_id"]
    ).one()
    assert enrollment.is_active is False


def test_remove_student_keeps_enrollment_if_other_run_exists(admin_client, db, seed_publishable_version):
    from mathion.models import RunStudent
    from mathion.models_auth import StudentEnrollment
    course, _ = seed_publishable_version()
    run1 = new_run(admin_client, course['id'], **{"title": "R1", "start_date": "2026-01-01", "end_date": "2026-06-01"}).json()
    admin_client.post(f"/api/runs/{run1['id']}/teachers", json={"email": "teach@example.com"})
    admin_client.post(f"/api/runs/{run1['id']}/publish")
    run2 = new_run(admin_client, course['id'], **{"title": "R2", "start_date": "2026-07-01", "end_date": "2026-12-01"}).json()
    admin_client.post(f"/api/runs/{run2['id']}/teachers", json={"email": "teach@example.com"})
    admin_client.post(f"/api/runs/{run2['id']}/publish")
    s = admin_client.post(
        f"/api/runs/{run1['id']}/students", json={"email": "x@example.com"}
    ).json()
    # Simulate a legacy duplicate (predates the one-active-per-course invariant)
    # by inserting the second RunStudent row directly; the API would now 409.
    db.add(RunStudent(run_id=run2["id"], user_id=s["user_id"]))
    db.commit()
    admin_client.delete(f"/api/runs/{run1['id']}/students/{s['user_id']}")
    enrollment = db.query(StudentEnrollment).filter_by(
        user_id=s["user_id"], version_id=run1["version_id"]
    ).one()
    assert enrollment.is_active is True


def test_add_student_writes_run_enrolled_notification(admin_client, db, seed_publishable_version):
    from mathion.models_auth import NotificationLogEntry
    run = _make_published_run(admin_client, seed_publishable_version)
    admin_client.post(f"/api/runs/{run['id']}/students", json={"email": "a@example.com"})
    rows = db.query(NotificationLogEntry).filter_by(kind="run_enrolled").all()
    assert len(rows) == 1
    assert rows[0].payload["run_id"] == run["id"]


def test_unrelated_user_cannot_add_student(auth_client, admin_client, seed_publishable_version):
    run = _make_published_run(admin_client, seed_publishable_version)
    response = auth_client.post(f"/api/runs/{run['id']}/students", json={"email": "x@example.com"})
    assert response.status_code == 403


def test_remove_student_keeps_enrollment_with_two_other_runs(admin_client, db, seed_publishable_version):
    """Regression: scalar_one_or_none would raise MultipleResultsFound when the
    user is in 2+ other runs on the same course. We use first()+limit(1).

    The two sibling RunStudent rows are seeded directly (legacy duplicates from
    before the one-active-per-course invariant; the API would now 409)."""
    from mathion.models import RunStudent
    from mathion.models_auth import StudentEnrollment
    course, _ = seed_publishable_version()
    run1 = new_run(admin_client, course['id'], **{"title": "R1", "start_date": "2026-01-01", "end_date": "2026-06-01"}).json()
    admin_client.post(f"/api/runs/{run1['id']}/teachers", json={"email": "teach@example.com"})
    admin_client.post(f"/api/runs/{run1['id']}/publish")
    run2 = new_run(admin_client, course['id'], **{"title": "R2", "start_date": "2026-07-01", "end_date": "2026-12-01"}).json()
    admin_client.post(f"/api/runs/{run2['id']}/teachers", json={"email": "teach@example.com"})
    admin_client.post(f"/api/runs/{run2['id']}/publish")
    run3 = new_run(admin_client, course['id'], **{"title": "R3", "start_date": "2027-01-01", "end_date": "2027-06-01"}).json()
    admin_client.post(f"/api/runs/{run3['id']}/teachers", json={"email": "teach@example.com"})
    admin_client.post(f"/api/runs/{run3['id']}/publish")
    s = admin_client.post(f"/api/runs/{run1['id']}/students",
        json={"email": "x@example.com"}).json()
    db.add(RunStudent(run_id=run2["id"], user_id=s["user_id"]))
    db.add(RunStudent(run_id=run3["id"], user_id=s["user_id"]))
    db.commit()

    # Remove from run1 — must not crash, must keep enrollment active.
    response = admin_client.delete(f"/api/runs/{run1['id']}/students/{s['user_id']}")
    assert response.status_code == 204
    enrollment = db.query(StudentEnrollment).filter_by(
        user_id=s["user_id"], version_id=run1["version_id"]
    ).one()
    assert enrollment.is_active is True


def test_batch_add_auto_creates_groups(admin_client, seed_publishable_version):
    run = _make_published_run(admin_client, seed_publishable_version, groups_enabled=True)
    response = admin_client.post(
        f"/api/runs/{run['id']}/students/batch",
        json={"rows": [
            {"name": "Alice", "email": "alice@example.com", "group": "Team A"},
            {"name": "Bob",   "email": "bob@example.com",   "group": "Team B"},
        ]},
    )
    assert response.status_code == 207
    body = response.json()
    assert len(body["results"]) == 2
    assert all(r["status"] == "added" for r in body["results"])
    groups = admin_client.get(f"/api/runs/{run['id']}/groups").json()
    assert {g["name"] for g in groups} == {"Team A", "Team B"}


def test_batch_add_per_row_errors_do_not_abort(admin_client, db, seed_publishable_version):
    from mathion.models import Group, RunStudent
    from mathion.models_auth import User
    run = _make_published_run(admin_client, seed_publishable_version, groups_enabled=True)
    g = Group(run_id=run["id"], name="Full")
    db.add(g); db.flush()
    for i in range(10):
        u = User(email=f"f{i}@example.com")
        db.add(u); db.flush()
        db.add(RunStudent(run_id=run["id"], user_id=u.id, group_id=g.id))
    db.commit()
    response = admin_client.post(
        f"/api/runs/{run['id']}/students/batch",
        json={"rows": [
            {"email": "ok@example.com", "group": "OK"},
            {"email": "fail@example.com", "group": "Full"},
        ]},
    )
    assert response.status_code == 207
    body = response.json()
    assert body["results"][0]["status"] == "added"
    assert body["results"][1]["status"] == "error"


def test_batch_add_no_group_field(admin_client, seed_publishable_version):
    run = _make_published_run(admin_client, seed_publishable_version, groups_enabled=False)
    response = admin_client.post(
        f"/api/runs/{run['id']}/students/batch",
        json={"rows": [{"email": "x@example.com"}]},
    )
    assert response.status_code == 207
    assert response.json()["results"][0]["status"] == "added"


def test_batch_cleans_imported_name(admin_client, db, seed_publishable_version):
    from mathion.models_auth import User
    run = _make_published_run(admin_client, seed_publishable_version)
    response = admin_client.post(
        f"/api/runs/{run['id']}/students/batch",
        json={"rows": [
            {"name": "  Anna\tBerg \n", "email": "anna@example.com"},
            {"name": " \t ", "email": "blank@example.com"},
            {"name": "A\x00B", "email": "nul@example.com"},
            {"name": "\u200b", "email": "zw@example.com"},
        ]},
    )
    assert response.status_code == 207
    assert [r["status"] for r in response.json()["results"]] == ["added"] * 4
    db.expire_all()
    names = {u.email: u.full_name for u in db.query(User).filter(User.email.in_(
        ["anna@example.com", "blank@example.com", "nul@example.com", "zw@example.com"]))}
    assert names == {"anna@example.com": "Anna Berg", "blank@example.com": None, "nul@example.com": "A B", "zw@example.com": None}


def test_batch_fills_name_only_when_empty(admin_client, db, seed_publishable_version):
    from mathion.models_auth import User
    run = _make_published_run(admin_client, seed_publishable_version)
    db.add_all([User(email="nameless@example.com"), User(email="named@example.com", full_name="Own Name")])
    db.commit()
    response = admin_client.post(
        f"/api/runs/{run['id']}/students/batch",
        json={"rows": [
            {"name": "From List", "email": "nameless@example.com"},
            {"name": "From List", "email": "named@example.com"},
        ]},
    )
    assert response.status_code == 207
    assert [r["status"] for r in response.json()["results"]] == ["added", "added"]
    db.expire_all()
    names = {u.email: u.full_name for u in db.query(User).filter(User.email.in_(
        ["nameless@example.com", "named@example.com"]))}
    assert names == {"nameless@example.com": "From List", "named@example.com": "Own Name"}


def test_batch_savepoint_rolls_back_auto_group_on_failure(admin_client, db, seed_publishable_version):
    """Regression: when enroll_user_in_run raises mid-row, a group auto-created
    in the same row must roll back with the savepoint — no orphan groups."""
    from mathion.models import Group
    course, version = seed_publishable_version()
    run = new_run(admin_client, course['id'], **{"title": "R", "start_date": "2026-01-01", "end_date": "2026-06-01",
              "groups_enabled": True}).json()

    # Publish run first (§8 gate); then disable the version so enroll_user_in_run
    # will raise 403 on the per-row path.
    admin_client.post(f"/api/runs/{run['id']}/teachers", json={"email": "teach@example.com"})
    pub = admin_client.post(f"/api/runs/{run['id']}/publish")
    assert pub.status_code == 200, pub.json()

    # Disable the version so enroll_user_in_run will raise 403.
    admin_client.post(f"/api/versions/{version['id']}/disable")

    # Single row with a brand-new group name. Enrollment will fail → savepoint
    # must roll back the auto-created group.
    response = admin_client.post(
        f"/api/runs/{run['id']}/students/batch",
        json={"rows": [{"email": "x@example.com", "group": "Brand New Group"}]},
    )
    assert response.status_code == 207
    assert response.json()["results"][0]["status"] == "error"

    # Critical: no orphan group remains
    groups = db.query(Group).filter_by(run_id=run["id"]).all()
    assert len(groups) == 0, f"Expected no groups, found: {[g.name for g in groups]}"


def test_batch_add_to_disabled_group_per_row_error(admin_client, seed_run_with_groups):
    """Batch add to a disabled group produces a per-row error, not a global failure."""
    run, ga, _ = seed_run_with_groups()
    # Disable Group A
    admin_client.patch(f"/api/groups/{ga['id']}", json={"is_disabled": True})
    # Batch upload: one row pointing at the disabled group, one pointing at a new group
    response = admin_client.post(
        f"/api/runs/{run['id']}/students/batch",
        json={"rows": [
            {"email": "ren@example.com", "group": "Group A"},
            {"email": "stim@example.com", "group": "Group C"},  # new group, OK
        ]},
    )
    assert response.status_code == 207
    body = response.json()
    rows = body["results"]
    # First row error, second row added
    error_row = next(r for r in rows if r["email"] == "ren@example.com")
    ok_row = next(r for r in rows if r["email"] == "stim@example.com")
    assert error_row["status"] == "error"
    assert "disabled" in error_row["detail"].lower()
    assert ok_row["status"] == "added"


def test_remove_run_student_helper_returns_false_for_unknown_user(db, seed_publishable_version, admin_client):
    from mathion.api.roster_ops import remove_run_student
    from mathion.models import Run

    run_data = _make_published_run(admin_client, seed_publishable_version)
    run = db.get(Run, run_data["id"])
    result = remove_run_student(db, run, user_id=99999)
    assert result is False


def test_remove_run_student_helper_deletes_and_returns_true(db, seed_publishable_version, admin_client):
    from mathion.api.roster_ops import remove_run_student
    from mathion.models import Run, RunStudent
    from mathion.models_auth import StudentEnrollment

    run_data = _make_published_run(admin_client, seed_publishable_version)
    run = db.get(Run, run_data["id"])
    s = admin_client.post(
        f"/api/runs/{run_data['id']}/students", json={"email": "x@example.com"}
    ).json()
    db.expire_all()  # refresh ORM state to see API-side commits

    result = remove_run_student(db, run, user_id=s["user_id"])
    db.commit()
    assert result is True
    assert db.query(RunStudent).filter_by(run_id=run.id, user_id=s["user_id"]).first() is None
    enrollment = db.query(StudentEnrollment).filter_by(
        user_id=s["user_id"], version_id=run.version_id
    ).one()
    assert enrollment.is_active is False


def test_add_student_rejects_a_bad_email(admin_client, seed_publishable_version):
    run = _make_published_run(admin_client, seed_publishable_version)
    response = admin_client.post(f"/api/runs/{run['id']}/students", json={"email": "anna"})
    assert response.status_code == 422
    assert response.json()["detail"] == "Enter an email address"


def test_batch_with_a_bad_email_adds_the_rest(admin_client, seed_publishable_version):
    run = _make_published_run(admin_client, seed_publishable_version)
    response = admin_client.post(
        f"/api/runs/{run['id']}/students/batch",
        json={"rows": [{"email": "anna@uni.dk"}, {"email": "not-an-email"}, {"email": "bo@uni.dk"}]},
    )
    assert response.status_code == 207
    results = response.json()["results"]
    assert [r["status"] for r in results] == ["added", "error", "added"]
    assert (results[1]["error_code"], results[1]["detail"]) == ("invalid_email", "Invalid email format")
    from sqlalchemy import select
    from mathion.database import SessionLocal
    from mathion.models_auth import User
    with SessionLocal() as s:
        assert s.scalar(select(User).where(User.email == "not-an-email")) is None
