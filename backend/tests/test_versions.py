import pytest
from sqlalchemy.exc import IntegrityError

from mathion.models import Block, Course, CourseVersion, Run
from tests.conftest import lock_waiters
from tests.publishing import add_block, publish_all


def _make_course(db, slug="test-course"):
    course = Course(slug=slug, name="Test", description="")
    db.add(course)
    db.commit()
    db.refresh(course)
    return course

def _with_block(admin_client, version_id):
    """A publishable block in the version."""
    b = admin_client.post(f"/api/versions/{version_id}/blocks", json={"title": "B", "info": ""}).json()
    s = admin_client.post(f"/api/blocks/{b['id']}/sequences", json={"title": "S"}).json()
    admin_client.post(f"/api/sequences/{s['id']}/items", json={"title": "I", "type": "static_page", "content_md": "x"})
    return b["id"]



def test_create_version(db):
    course = _make_course(db)
    version = CourseVersion(course_id=course.id, state="created", info_md="", info_html="")
    db.add(version)
    db.commit()
    db.refresh(version)

    assert version.id is not None
    assert version.state == "created"
    assert version.course_id == course.id
    assert version.created_at is not None
    assert version.published_at is None
    assert version.archived_at is None
    assert version.max_quiz_attempts == 3
    assert version.is_disabled is False


def test_version_belongs_to_course(db):
    course = _make_course(db)
    v1 = CourseVersion(course_id=course.id, state="created", info_md="", info_html="")
    v2 = CourseVersion(course_id=course.id, state="created", info_md="", info_html="")
    db.add_all([v1, v2])
    db.commit()

    db.refresh(course)
    assert len(course.versions) == 2


def test_api_create_version(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "stats", "name": "Stats", "description": ""}).json()
    response = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L",
        "info_md": "Course info",
        "max_quiz_attempts": 5,
    })
    assert response.status_code == 201
    data = response.json()
    assert data["state"] == "created"
    assert data["max_quiz_attempts"] == 5
    assert data["is_disabled"] is False


def test_api_archive_version(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "stats", "name": "Stats", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    _with_block(admin_client, version["id"])
    publish_all(admin_client, version["id"])
    response = admin_client.post(f"/api/versions/{version['id']}/archive")
    assert response.status_code == 200
    assert response.json()["state"] == "archived"
    assert response.json()["archived_at"] is not None


def test_api_cannot_archive_created(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "stats", "name": "Stats", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    response = admin_client.post(f"/api/versions/{version['id']}/archive")
    assert response.status_code == 409


def test_api_delete_created_version(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "stats", "name": "Stats", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    response = admin_client.delete(f"/api/versions/{version['id']}")
    assert response.status_code == 204


def test_api_cannot_delete_published_version(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "stats", "name": "Stats", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    _with_block(admin_client, version["id"])
    publish_all(admin_client, version["id"])
    response = admin_client.delete(f"/api/versions/{version['id']}")
    assert response.status_code == 409


def test_api_list_versions(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "stats", "name": "Stats", "description": ""}).json()
    admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": "v1"})
    admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": "v2"})
    response = admin_client.get(f"/api/courses/{course['id']}/versions")
    assert response.status_code == 200
    assert len(response.json()) == 2


def test_api_disable_enable_version(admin_client):
    """Disable a version, then enable it; is_disabled reflects each state."""
    course = admin_client.post("/api/courses", json={"slug": "stats", "name": "Stats", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    assert version["is_disabled"] is False

    # Disable
    resp = admin_client.post(f"/api/versions/{version['id']}/disable")
    assert resp.status_code == 200
    assert resp.json()["is_disabled"] is True

    # Re-enable
    resp = admin_client.post(f"/api/versions/{version['id']}/enable")
    assert resp.status_code == 200
    assert resp.json()["is_disabled"] is False


def test_publish_quiz_without_questions_fails(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "q1", "name": "Q", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    admin_client.post(f"/api/sequences/{seq['id']}/items", json={"title": "Quiz", "type": "quiz"})
    response = admin_client.post(f"/api/blocks/{block['id']}/publish")
    assert response.status_code == 409
    assert "question" in response.json()["detail"].lower()


def test_publish_choice_question_without_options_fails(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "q2", "name": "Q", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={"title": "Quiz", "type": "quiz"}).json()
    admin_client.post(f"/api/items/{item['id']}/questions", json={"text_md": "Q?", "type": "single_choice"})
    response = admin_client.post(f"/api/blocks/{block['id']}/publish")
    assert response.status_code == 409
    assert "option" in response.json()["detail"].lower()


def test_publish_numeric_question_without_answer_fails(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "q3", "name": "Q", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={"title": "Quiz", "type": "quiz"}).json()
    admin_client.post(f"/api/items/{item['id']}/questions", json={"text_md": "Q?", "type": "numeric_answer"})
    response = admin_client.post(f"/api/blocks/{block['id']}/publish")
    assert response.status_code == 409
    assert "correct_numeric" in response.json()["detail"].lower()


def test_publish_complete_quiz_succeeds(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "q4", "name": "Q", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={"title": "Quiz", "type": "quiz"}).json()
    q = admin_client.post(f"/api/items/{item['id']}/questions", json={"text_md": "Q?", "type": "single_choice"}).json()
    admin_client.post(f"/api/questions/{q['id']}/options", json={"text": "A", "is_correct": True})
    admin_client.post(f"/api/questions/{q['id']}/options", json={"text": "B", "is_correct": False})
    response = admin_client.post(f"/api/blocks/{block['id']}/publish")
    assert response.status_code == 200


def test_publish_text_question_without_answer_fails(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "q5", "name": "Q", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={"title": "Quiz", "type": "quiz"}).json()
    admin_client.post(f"/api/items/{item['id']}/questions", json={"text_md": "Q?", "type": "text_answer"})
    response = admin_client.post(f"/api/blocks/{block['id']}/publish")
    assert response.status_code == 409
    assert "correct_text" in response.json()["detail"].lower()


def test_disable_version_with_active_run_409(admin_client, db, seed_publishable_version):
    """Cannot disable version while an active run exists (published + not ended)."""
    course, version = seed_publishable_version()
    run = admin_client.post(
        f"/api/courses/{course['id']}/runs",
        json={"title": "R", "start_date": "2026-01-01", "end_date": "2026-12-31"},
    ).json()
    admin_client.post(f"/api/runs/{run['id']}/teachers", json={"email": "teach@example.com"})
    admin_client.post(f"/api/runs/{run['id']}/publish")
    response = admin_client.post(f"/api/versions/{version['id']}/disable")
    assert response.status_code == 409
    assert "active" in response.json()["detail"].lower()


def test_disable_version_with_only_inactive_runs_ok(admin_client, db, seed_publishable_version):
    """Disable succeeds when all runs are inactive (unpublished or end_date past)."""
    course, version = seed_publishable_version()
    # Create unpublished run — inactive
    run = admin_client.post(
        f"/api/courses/{course['id']}/runs",
        json={"title": "R", "start_date": "2026-01-01", "end_date": "2026-12-31"},
    ).json()
    response = admin_client.post(f"/api/versions/{version['id']}/disable")
    assert response.status_code == 200


def test_publish_disabled_version_returns_403(admin_client):
    course = admin_client.post(
        "/api/courses", json={"slug": "d", "name": "D", "description": ""}
    ).json()
    version = admin_client.post(
        f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}
    ).json()
    block = _with_block(admin_client, version["id"])
    admin_client.post(f"/api/versions/{version['id']}/disable")
    r = admin_client.post(f"/api/blocks/{block}/publish")
    assert r.status_code == 403
    assert "disabled" in r.json()["detail"].lower()


def test_patch_version_info_md_in_created(admin_client, db):
    from mathion.models import CourseVersion
    course = admin_client.post("/api/courses", json={"slug": "p", "name": "P", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": "old"}).json()
    before = db.get(CourseVersion, version["id"]).content_updated_at
    r = admin_client.patch(f"/api/versions/{version['id']}", json={"info_md": "new # heading"})
    assert r.status_code == 200
    assert r.json()["info_md"] == "new # heading"
    assert "<p" in r.json()["info_html"]
    after = db.get(CourseVersion, version["id"]).content_updated_at
    assert after > before


def test_patch_version_max_quiz_attempts(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "p", "name": "P", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    r = admin_client.patch(f"/api/versions/{version['id']}", json={"max_quiz_attempts": 5})
    assert r.status_code == 200
    assert r.json()["max_quiz_attempts"] == 5


def test_patch_version_published_409(admin_client, seed_publishable_version):
    _, version = seed_publishable_version()
    r = admin_client.patch(f"/api/versions/{version['id']}", json={"info_md": "x"})
    assert r.status_code == 409


def test_patch_version_archived_409(admin_client, seed_publishable_version):
    _, version = seed_publishable_version()
    admin_client.post(f"/api/versions/{version['id']}/archive")
    r = admin_client.patch(f"/api/versions/{version['id']}", json={"info_md": "x"})
    assert r.status_code == 409


def test_patch_version_disabled_403(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "p", "name": "P", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    admin_client.post(f"/api/versions/{version['id']}/disable")
    r = admin_client.patch(f"/api/versions/{version['id']}", json={"info_md": "x"})
    assert r.status_code == 403


def test_patch_version_empty_body_is_noop(admin_client, db):
    from mathion.models import CourseVersion
    course = admin_client.post("/api/courses", json={"slug": "p", "name": "P", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    before = db.get(CourseVersion, version["id"]).content_updated_at
    r = admin_client.patch(f"/api/versions/{version['id']}", json={})
    assert r.status_code == 200
    after = db.get(CourseVersion, version["id"]).content_updated_at
    assert after == before


def test_render_endpoint_admin(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "r", "name": "R", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    r = admin_client.post(
        f"/api/versions/{version['id']}/render", json={"content_md": "# hello"}
    )
    assert r.status_code == 200
    assert "<h1>" in r.json()["html"].lower() or "<h1" in r.json()["html"]


def test_render_endpoint_non_admin_403(auth_client, admin_client):
    course = admin_client.post("/api/courses", json={"slug": "r", "name": "R", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    r = auth_client.post(
        f"/api/versions/{version['id']}/render", json={"content_md": "# x"}
    )
    assert r.status_code == 403


def test_render_endpoint_disabled_403(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "r", "name": "R", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    admin_client.post(f"/api/versions/{version['id']}/disable")
    r = admin_client.post(
        f"/api/versions/{version['id']}/render", json={"content_md": "x"}
    )
    assert r.status_code == 403


def test_patch_version_explicit_null_is_noop(admin_client, db):
    """Explicit null on Optional fields must not be written through to non-null columns."""
    from mathion.models import CourseVersion
    course = admin_client.post("/api/courses", json={"slug": "p", "name": "P", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": "seed"}).json()
    before_md = db.get(CourseVersion, version["id"]).info_md
    before_max = db.get(CourseVersion, version["id"]).max_quiz_attempts
    r = admin_client.patch(
        f"/api/versions/{version['id']}",
        json={"info_md": None, "max_quiz_attempts": None},
    )
    assert r.status_code == 200
    after = db.get(CourseVersion, version["id"])
    assert after.info_md == before_md
    assert after.max_quiz_attempts == before_max


def test_list_versions_ordered_newest_first(admin_client):
    """VersionsPage relies on a deterministic order — newest version comes first."""
    course = admin_client.post("/api/courses", json={"slug": "ord", "name": "Ord", "description": ""}).json()
    v1 = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": "v1"}).json()
    v2 = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": "v2"}).json()
    v3 = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": "v3"}).json()
    rows = admin_client.get(f"/api/courses/{course['id']}/versions").json()
    assert [r["id"] for r in rows] == [v3["id"], v2["id"], v1["id"]]


def test_create_version_with_label(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "lbl", "name": "L", "description": ""}).json()
    r = admin_client.post(f"/api/courses/{course['id']}/versions", json={"info_md": "", "label": "  Spring 26  "})
    assert r.status_code == 201
    assert r.json()["label"] == "Spring 26"  # stripped


# The label is mandatory (user, 2026-10-08): missing, empty or whitespace-only is a 422.
@pytest.mark.parametrize("payload", [{"info_md": ""}, {"info_md": "", "label": ""}, {"info_md": "", "label": "   "}])
def test_create_version_requires_label(admin_client, payload):
    course = admin_client.post("/api/courses", json={"slug": "lbl2", "name": "L", "description": ""}).json()
    r = admin_client.post(f"/api/courses/{course['id']}/versions", json=payload)
    assert r.status_code == 422


@pytest.mark.parametrize("label", ["", "   "])
def test_patch_version_label_cannot_be_cleared(admin_client, label):
    course = admin_client.post("/api/courses", json={"slug": "lbl3", "name": "L", "description": ""}).json()
    v = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "keep", "info_md": ""}).json()
    r = admin_client.patch(f"/api/versions/{v['id']}", json={"label": label})
    assert r.status_code == 422
    assert admin_client.get(f"/api/versions/{v['id']}/admin-tree").json()["version"]["label"] == "keep"


def test_patch_version_label(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "lbl3", "name": "L", "description": ""}).json()
    v = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    r = admin_client.patch(f"/api/versions/{v['id']}", json={"label": "Draft A"})
    assert r.status_code == 200
    assert r.json()["label"] == "Draft A"


def test_patch_version_label_too_long_422(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "lbl4", "name": "L", "description": ""}).json()
    v = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    r = admin_client.patch(f"/api/versions/{v['id']}", json={"label": "x" * 201})
    assert r.status_code == 422


def test_patch_version_label_null_is_noop(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "lbl5", "name": "L", "description": ""}).json()
    v = admin_client.post(f"/api/courses/{course['id']}/versions", json={"info_md": "", "label": "keep"}).json()
    r = admin_client.patch(f"/api/versions/{v['id']}", json={"label": None})
    assert r.status_code == 200
    assert r.json()["label"] == "keep"


def test_admin_tree_includes_label(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "lbl6", "name": "L", "description": ""}).json()
    v = admin_client.post(f"/api/courses/{course['id']}/versions", json={"info_md": "", "label": "Tree"}).json()
    tree = admin_client.get(f"/api/versions/{v['id']}/admin-tree").json()
    assert tree["version"]["label"] == "Tree"


def test_version_label_strip_boundary(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "lblb", "name": "L", "description": ""}).json()
    # stripped core is exactly 200 chars -> passes (strip runs before max_length)
    ok = admin_client.post(f"/api/courses/{course['id']}/versions",
                           json={"info_md": "", "label": "  " + "x" * 200 + "  "})
    assert ok.status_code == 201
    assert ok.json()["label"] == "x" * 200
    # stripped core is 201 chars -> 422 (would wrongly pass if max_length ran before strip)
    bad = admin_client.post(f"/api/courses/{course['id']}/versions",
                            json={"info_md": "", "label": "  " + "x" * 201 + "  "})
    assert bad.status_code == 422


def test_student_content_excludes_label(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "nolbl", "name": "N", "description": ""}).json()
    v = admin_client.post(f"/api/courses/{course['id']}/versions",
                          json={"info_md": "", "label": "Secret"}).json()
    _with_block(admin_client, v["id"])
    pub = publish_all(admin_client, v["id"])
    assert pub.status_code == 200
    r = admin_client.get(f"/api/versions/{v['id']}/content")
    assert r.status_code == 200
    assert "label" not in r.json()["version"]


def test_delete_created_version_removes_its_folder(admin_client, asset_tmpdir):
    course = admin_client.post("/api/courses", json={"slug": "stats", "name": "Stats", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    folder = asset_tmpdir / "courses" / str(version["id"])
    folder.mkdir(parents=True)
    (folder / "x.png").write_bytes(b"x")
    assert admin_client.delete(f"/api/versions/{version['id']}").status_code == 204
    assert not folder.exists()


def test_admin_list_carries_the_tree_mark(co_admin_course):
    w = co_admin_course
    v = w.main_client.post(f"/api/courses/{w.course.id}/versions", json={"label": "M", "info_md": ""}).json()["id"]
    assert w.co_client.post(f"/api/versions/{v}/blocks", json={"title": "B", "info": ""}).status_code == 201
    rows = {r["id"]: r for r in w.main_client.get(f"/api/courses/{w.course.id}/versions").json()}
    assert rows[v]["tree_change"]["no"] == 1
    assert (rows[v]["tree_change"]["by_id"], rows[v]["tree_change"]["by"]) == (w.co.id, "Co Admin")
    assert rows[v]["tree_change"]["at"]


def test_teacher_list_has_no_tree_mark(teacher_client, teacher_user, seed_publishable_version, admin_client, db):
    from mathion.models import RunTeacher
    course, version = seed_publishable_version()
    run = admin_client.post(f"/api/courses/{course['id']}/runs",
                            json={"title": "R", "start_date": "2026-01-01", "end_date": "2026-12-31",
                                  "groups_enabled": False}).json()
    db.add(RunTeacher(run_id=run["id"], user_id=teacher_user.id))
    db.commit()
    rows = teacher_client.get(f"/api/courses/{course['id']}/versions").json()
    assert rows and all(r["tree_change"] is None for r in rows)


def _publishable(admin_client, blocks=1, published=None, slug="acts"):
    course = admin_client.post("/api/courses", json={"slug": slug, "name": "A", "description": ""}).json()
    v = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()["id"]
    ids = [add_block(admin_client, v, f"B{n}") for n in range(1, blocks + 1)]
    last = None
    for b in ids[: blocks if published is None else published]:
        last = admin_client.post(f"/api/blocks/{b}/publish")
        assert last.status_code == 200, last.text
    return v, ids, last


@pytest.mark.parametrize("action", ["archive", "disable"])
def test_version_action_waits_for_the_draft_lock(concurrency, admin_client, action):
    import time
    from sqlalchemy import select
    from mathion.api import advisory
    from mathion.api.draft_lock import lock_draft
    from mathion.api.versions import archive_version, disable_version
    from mathion.models_auth import User
    v, _ids, _ = _publishable(admin_client)
    holder, worker, probe = concurrency.make_sessions(3)
    lock_draft(holder, v)                              # an author's save or a publish in progress
    route = {"archive": archive_version, "disable": disable_version}[action]
    result = {}

    def run():
        try:
            route(v, db=worker, user=worker.scalar(select(User).where(User.email == "admin@example.com")))
            result["r"] = "ok"
        except Exception as exc:                       # noqa: BLE001 - reported, then asserted
            worker.rollback()
            result["r"] = repr(exc)

    try:
        concurrency.spawn(run)
        deadline = time.monotonic() + 5
        while lock_waiters(probe, advisory.LOCK_NS_VERSION_INFO, v) < 1 and time.monotonic() < deadline:
            time.sleep(0.02)
        assert lock_waiters(probe, advisory.LOCK_NS_VERSION_INFO, v) == 1, f"{action} should wait on the draft lock"
        assert result == {}
    finally:
        holder.rollback()
    for t in concurrency.threads:
        t.join(timeout=10)
    assert result == {"r": "ok"}


def test_archive_with_unpublished_blocks(admin_client, db):
    v, (b1, b2), _ = _publishable(admin_client, blocks=2, published=1)
    r = admin_client.post(f"/api/versions/{v}/archive")
    assert r.status_code == 200 and r.json()["state"] == "archived"
    db.expire_all()
    assert db.get(Block, b1).published_at is not None and db.get(Block, b2).published_at is None


def test_delete_version_with_runs(admin_client, db):
    from datetime import date
    course = admin_client.post("/api/courses", json={"slug": "dr", "name": "D", "description": ""}).json()
    v = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()["id"]
    db.add(Run(version_id=v, title="R", start_date=date(2026, 1, 1), end_date=date(2026, 12, 31)))
    db.commit()
    r = admin_client.delete(f"/api/versions/{v}")
    assert (r.status_code, r.json()["detail"]) == (409, "Runs use this version, so it cannot be deleted.")
    db.expire_all()
    assert db.get(CourseVersion, v) is not None


def test_list_versions_counts(admin_client):
    v, ids, last = _publishable(admin_client, blocks=4, published=2)
    assert (last.json()["block_count"], last.json()["published_block_count"]) == (4, 2)
    course_id = last.json()["course_id"]
    empty = admin_client.post(f"/api/courses/{course_id}/versions", json={"label": "E", "info_md": ""}).json()["id"]
    rows = {r["id"]: r for r in admin_client.get(f"/api/courses/{course_id}/versions").json()}
    assert (rows[v]["block_count"], rows[v]["published_block_count"]) == (4, 2)
    assert (rows[empty]["block_count"], rows[empty]["published_block_count"]) == (0, 0)
    r = admin_client.post(f"/api/blocks/{ids[1]}/unpublish")
    assert (r.json()["block_count"], r.json()["published_block_count"]) == (4, 1)


def test_every_version_route_reports_block_counts(admin_client):
    v, _ids, _ = _publishable(admin_client, blocks=2, published=1, slug="every")
    for method, url in (("post", f"/api/versions/{v}/disable"), ("post", f"/api/versions/{v}/enable"),
                        ("post", f"/api/versions/{v}/archive")):
        r = getattr(admin_client, method)(url)
        assert r.status_code == 200, (url, r.text)
        assert (r.json()["block_count"], r.json()["published_block_count"]) == (2, 1), url
    copy = admin_client.post(f"/api/versions/{v}/duplicate", json={"label": "Copy"})
    assert copy.status_code == 201, copy.text
    assert (copy.json()["block_count"], copy.json()["published_block_count"]) == (2, 0)
    r = admin_client.patch(f"/api/versions/{copy.json()['id']}", json={"label": "Renamed"})
    assert r.status_code == 200, r.text
    assert (r.json()["block_count"], r.json()["published_block_count"]) == (2, 0)


def test_teacher_list_reports_block_counts(run_world):
    w = run_world
    rows = w.a.teacher_client.get(f"/api/courses/{w.course.id}/versions").json()
    assert [(r["block_count"], r["published_block_count"]) for r in rows] == [(1, 1)]


def test_a_refused_delete_takes_no_lock(co_admin_course, monkeypatch, auth_client):
    from tests.conftest import record_lock_calls
    w = co_admin_course
    events = record_lock_calls(monkeypatch)
    assert w.co_client.delete(f"/api/versions/{w.draft.id}").status_code == 403
    assert auth_client.delete(f"/api/versions/{w.draft.id}").status_code == 403
    assert events == []
