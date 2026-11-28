"""Live preview: read-only student content of any version, for course admins only."""
from datetime import date

from mathion.models import CourseAdmin, CourseVersion, Run, RunTeacher, UserItemState
from mathion.models_auth import StudentEnrollment, User

SECRET_KEYS = {"is_correct", "correct_numeric", "correct_text", "correct_option_ids", "precision",
               "explanation_html", "explanation_md", "text_md", "content_md", "label", "is_disabled"}


def _draft(admin_client, slug="prev"):
    course = admin_client.post("/api/courses", json={"slug": slug, "name": "Preview", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    admin_client.post(f"/api/sequences/{seq['id']}/items", json={"title": "P", "type": "static_page", "content_md": "Hi"})
    quiz = admin_client.post(f"/api/sequences/{seq['id']}/items", json={"title": "Q", "type": "quiz"}).json()
    q = admin_client.post(f"/api/items/{quiz['id']}/questions", json={"text_md": "2+2?", "type": "single_choice"}).json()
    admin_client.post(f"/api/questions/{q['id']}/options", json={"text": "3", "is_correct": False})
    admin_client.post(f"/api/questions/{q['id']}/options", json={"text": "4", "is_correct": True})
    return course, version


def _user(db, email):
    u = User(email=email, full_name=email)
    db.add(u)
    db.commit()
    return u


def _course_admin(db, student_client_for, course_id, email="ca@example.com"):
    u = _user(db, email)
    db.add(CourseAdmin(course_id=course_id, user_id=u.id))
    db.commit()
    return student_client_for(email)


def _url(vid):
    return f"/api/preview/versions/{vid}/content"


def _keys(obj):
    if isinstance(obj, dict):
        return set(obj) | set().union(*(_keys(v) for v in obj.values()))
    if isinstance(obj, list):
        return set().union(*(_keys(v) for v in obj)) if obj else set()
    return set()


def test_course_admin_gets_draft_content(admin_client, db, student_client_for):
    course, v = _draft(admin_client)
    ca = _course_admin(db, student_client_for, course["id"])
    r = ca.get(_url(v["id"]))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["version"]["state"] == "created"
    assert body["preview_label"] == "L"
    assert body["course"] == {"name": "Preview", "slug": "prev"}
    items = body["blocks"][0]["sequences"][0]["items"]
    assert [i["type"] for i in items] == ["static_page", "quiz"]
    assert len(items[1]["questions"][0]["options"]) == 2
    assert not (_keys(body) & SECRET_KEYS)


def test_superuser_gets_draft_content(admin_client):
    _, v = _draft(admin_client)
    assert admin_client.get(_url(v["id"])).status_code == 200


def test_published_preview_equals_student_content(admin_client):
    _, v = _draft(admin_client)
    assert admin_client.post(f"/api/versions/{v['id']}/publish").status_code == 200
    preview = admin_client.get(_url(v["id"])).json()
    assert preview.pop("preview_label") == "L"
    assert preview == admin_client.get(f"/api/versions/{v['id']}/content").json()


def test_archived_version_previews(admin_client):
    _, v = _draft(admin_client)
    assert admin_client.post(f"/api/versions/{v['id']}/publish").status_code == 200
    assert admin_client.post(f"/api/versions/{v['id']}/archive").status_code == 200
    r = admin_client.get(_url(v["id"]))
    assert r.status_code == 200 and r.json()["version"]["state"] == "archived"


def test_empty_label_reads_v_id(admin_client, db):
    _, v = _draft(admin_client)
    db.get(CourseVersion, v["id"]).label = ""
    db.commit()
    assert admin_client.get(_url(v["id"])).json()["preview_label"] == f"v. {v['id']}"


def test_refused_for_everyone_else(admin_client, db, client, student_client_for):
    _, v = _draft(admin_client)
    other, _ = _draft(admin_client, slug="other")
    student = _user(db, "st@example.com")
    db.add(StudentEnrollment(user_id=student.id, version_id=v["id"], is_active=True))
    teacher = _user(db, "te@example.com")
    run = Run(version_id=v["id"], title="R", start_date=date(2026, 1, 1), end_date=date(2026, 6, 1))
    db.add(run)
    db.flush()
    db.add(RunTeacher(run_id=run.id, user_id=teacher.id))
    db.commit()
    elsewhere = _course_admin(db, student_client_for, other["id"], email="else@example.com")
    refused = (student_client_for("st@example.com"), student_client_for("te@example.com"), elsewhere)
    for published in (False, True):
        if published:
            assert admin_client.post(f"/api/versions/{v['id']}/publish").status_code == 200
            assert refused[0].get(f"/api/versions/{v['id']}/content").status_code == 200
        for c in refused:
            r = c.get(_url(v["id"]))
            assert r.status_code == 403 and r.json()["detail"] == "Access denied", r.text
        assert client.get(_url(v["id"])).status_code == 401


def test_access_is_checked_before_disabled(admin_client, db, student_client_for):
    course, v = _draft(admin_client)
    ca = _course_admin(db, student_client_for, course["id"])
    _user(db, "nobody@example.com")
    assert admin_client.post(f"/api/versions/{v['id']}/disable").status_code == 200
    r = student_client_for("nobody@example.com").get(_url(v["id"]))
    assert r.status_code == 403 and r.json()["detail"] == "Access denied"
    for c in (ca, admin_client):
        r = c.get(_url(v["id"]))
        assert r.status_code == 403 and r.json()["detail"] == "This version is disabled"


def test_unknown_version_404(admin_client):
    r = admin_client.get(_url(999999))
    assert r.status_code == 404 and r.json()["detail"] == "Version not found"


def test_writes_no_rows(admin_client, db, student_client_for):
    course, v = _draft(admin_client)
    ca = _course_admin(db, student_client_for, course["id"])

    def counts():
        row = db.get(CourseVersion, v["id"])
        return [db.query(m).count() for m in (UserItemState, StudentEnrollment, Run)] + [
            row.state, row.label, row.content_updated_at, row.updated_at]

    before = counts()
    for c in (ca, admin_client):
        assert c.get(_url(v["id"])).status_code == 200
    assert not db.new and not db.dirty
    db.expire_all()
    assert counts() == before
