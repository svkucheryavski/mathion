"""Course content carries an ETag (304 when unchanged); a student's state is never stored."""
from sqlalchemy import select

from mathion.models import Course, CourseVersion
from mathion.models_auth import StudentEnrollment
from tests.test_content import _build_course_with_quiz
from tests.publishing import publish_all


def _published(admin_client, db):
    course, version = _build_course_with_quiz(admin_client, db)
    publish_all(admin_client, version["id"])
    return course, version


def test_content_has_an_etag_and_is_checked_every_time(admin_client, db):
    _, version = _published(admin_client, db)
    r = admin_client.get(f"/api/versions/{version['id']}/content")
    assert r.status_code == 200
    assert r.headers["etag"].startswith('W/"') and r.headers["etag"].endswith('"')
    assert r.headers["cache-control"] == "private, no-cache"


def test_unchanged_content_answers_304_without_a_body(admin_client, db):
    _, version = _published(admin_client, db)
    url = f"/api/versions/{version['id']}/content"
    tag = admin_client.get(url).headers["etag"]
    bare = tag.removeprefix("W/")
    for sent in (tag, bare, f'"other", {tag}', "*"):
        r = admin_client.get(url, headers={"If-None-Match": sent})
        assert (r.status_code, r.content) == (304, b"")
        assert r.headers["etag"] == tag
        assert r.headers["cache-control"] == "private, no-cache"


def test_changed_content_gets_a_new_etag(admin_client, db):
    course, version = _published(admin_client, db)
    url = f"/api/versions/{version['id']}/content"
    old = admin_client.get(url).headers["etag"]
    db.get(Course, course["id"]).name = "Renamed Statistics"
    db.commit()
    r = admin_client.get(url, headers={"If-None-Match": old})
    assert r.status_code == 200
    assert r.json()["course"]["name"] == "Renamed Statistics"
    assert r.headers["etag"] != old


def test_no_304_for_someone_without_access(admin_client, db, make_user, student_client_for):
    _, version = _published(admin_client, db)
    url = f"/api/versions/{version['id']}/content"
    tag = admin_client.get(url).headers["etag"]
    stranger = make_user()
    r = student_client_for(stranger.email).get(url, headers={"If-None-Match": tag})
    assert r.status_code == 403


def test_an_enrolled_student_gets_the_same_etag(admin_client, db, make_user, student_client_for):
    _, version = _published(admin_client, db)
    url = f"/api/versions/{version['id']}/content"
    tag = admin_client.get(url).headers["etag"]
    student = make_user()
    db.add(StudentEnrollment(user_id=student.id, version_id=version["id"], is_active=True))
    db.commit()
    assert student_client_for(student.email).get(url).headers["etag"] == tag


def test_a_students_state_is_never_stored(admin_client, db, make_user, student_client_for):
    _, version = _published(admin_client, db)
    student = make_user()
    db.add(StudentEnrollment(user_id=student.id, version_id=version["id"], is_active=True))
    db.commit()
    r = student_client_for(student.email).get(f"/api/versions/{version['id']}/state")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "private, no-store"


def test_compressed_and_plain_answers_share_a_weak_etag_and_vary(admin_client, db):
    _, version = _published(admin_client, db)
    db.get(CourseVersion, version["id"]).info_html = "<p>" + "Long welcome text. " * 120 + "</p>"
    db.commit()
    url = f"/api/versions/{version['id']}/content"
    gz = admin_client.get(url, headers={"Accept-Encoding": "gzip"})
    plain = admin_client.get(url, headers={"Accept-Encoding": "identity"})
    assert gz.headers.get("content-encoding") == "gzip" and "content-encoding" not in plain.headers
    assert gz.headers["etag"] == plain.headers["etag"] and gz.headers["etag"].startswith('W/"')
    for r in (gz, plain):
        assert "accept-encoding" in r.headers["vary"].lower()
    # Each form's tag revalidates the other.
    for enc, tag in (("gzip", plain.headers["etag"]), ("identity", gz.headers["etag"])):
        r304 = admin_client.get(url, headers={"Accept-Encoding": enc, "If-None-Match": tag})
        assert r304.status_code == 304
        assert "accept-encoding" in r304.headers["vary"].lower()


def test_odd_if_none_match_values_do_not_match_by_mistake(admin_client, db):
    _, version = _published(admin_client, db)
    url = f"/api/versions/{version['id']}/content"
    tag = admin_client.get(url).headers["etag"]
    for sent in ('"old,*,value"', "", "  ", '"', "W/", f"W/{tag}", f"x{tag.removeprefix('W/')}"):
        assert admin_client.get(url, headers={"If-None-Match": sent}).status_code == 200
    # "*" on its own line among other tags is not "*" alone.
    assert admin_client.get(url, headers=[("If-None-Match", '"old"'), ("If-None-Match", "*")]).status_code == 200
    for sent in ("*,", ", *"):
        assert admin_client.get(url, headers={"If-None-Match": sent}).status_code == 200
    assert admin_client.get(url, headers=[("If-None-Match", ""), ("If-None-Match", "*")]).status_code == 200
    # Repeated header lines are one list.
    r = admin_client.get(url, headers=[("If-None-Match", '"other"'), ("If-None-Match", tag)])
    assert r.status_code == 304
