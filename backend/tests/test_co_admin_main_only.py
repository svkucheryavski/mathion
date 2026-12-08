"""Co-admins R3: archive, unpublish, disable, enable and delete of a version, and
the course's name, are for the main admin. Everything else an admin does to a
course's content, a co-admin does too."""
import io

import pytest
from sqlalchemy import select

from mathion.api.authz import MAIN_ADMIN_ONLY
from mathion.archive.format import ARCHIVE_UNFINISHED
from mathion.models import Block, Course, CourseVersion
from mathion.olx.convert import UNFINISHED
from tests.test_archive_roundtrip import _read
from tests.test_olx_routes import CHECK
from tests.publishing import publish_all

# (name, method, path, body, the main admin's answer); a valid body, or 422 answers before the check
MAIN_ONLY = [
    ("archive", "POST", "/api/versions/{vid}/archive", None, 200),
    ("unpublish", "POST", "/api/blocks/{bid}/unpublish", None, 200),
    ("disable", "POST", "/api/versions/{vid}/disable", None, 200),
    ("enable", "POST", "/api/versions/{vid}/enable", None, 200),
    ("delete_version", "DELETE", "/api/versions/{draft_vid}", None, 204),
    ("rename_course", "PATCH", "/api/courses/{cid}", {"name": "New name"}, 200),
    ("describe_course", "PATCH", "/api/courses/{cid}", {"description": "New text"}, 200),
]
ROWS = pytest.mark.parametrize("name,method,path,body,main_status", MAIN_ONLY, ids=[row[0] for row in MAIN_ONLY])


def call(client, method, url, body):
    kwargs = {} if body is None else {"json": body}
    return getattr(client, method.lower())(url, **kwargs)


def world(c, db, name, path) -> tuple[str, tuple]:
    """The row's url and the ids `facts` reads."""
    if name == "enable":                                 # something to enable
        c.version.is_disabled = True
        db.commit()
    ids = (c.course.id, c.version.id, c.draft.id)
    bid = db.scalar(select(Block.id).where(Block.version_id == c.version.id).order_by(Block.order.desc()).limit(1))
    return path.format(cid=ids[0], vid=ids[1], draft_vid=ids[2], bid=bid), ids


def facts(db, cid, vid, draft_vid) -> tuple:
    """What the seven requests change, read new from the database."""
    db.expire_all()
    version, draft, course = db.get(CourseVersion, vid), db.get(CourseVersion, draft_vid), db.get(Course, cid)
    return version.state, version.is_disabled, draft is not None, course.name, course.description


@ROWS
def test_co_admin_is_refused_and_main_admin_is_not(co_admin_course, db, name, method, path, body, main_status):
    c = co_admin_course
    url, ids = world(c, db, name, path)
    before = facts(db, *ids)

    r = call(c.co_client, method, url, body)
    assert r.status_code == 403, r.text
    assert r.json()["detail"] == MAIN_ADMIN_ONLY
    assert facts(db, *ids) == before

    assert call(c.main_client, method, url, body).status_code == main_status
    assert facts(db, *ids) != before                     # the request was a real one


@ROWS
def test_a_stranger_keeps_todays_sentence(co_admin_course, db, auth_client, name, method, path, body, main_status):
    url, ids = world(co_admin_course, db, name, path)
    before = facts(db, *ids)
    r = call(auth_client, method, url, body)
    assert r.status_code == 403, r.text
    assert r.json()["detail"] == "Course admin access required"
    assert facts(db, *ids) == before


def test_co_admin_can_author(co_admin_course, db):
    # Everything here is a course admin's work that stays open to a co-admin.
    co = co_admin_course.co_client
    cid, vid, draft = co_admin_course.course.id, co_admin_course.version.id, co_admin_course.draft.id

    def ok(response, status):
        assert response.status_code == status, response.text
        return response

    # read the course
    ok(co.get(f"/api/courses/{cid}"), 200)
    ok(co.get(f"/api/courses/{cid}/versions"), 200)
    ok(co.get(f"/api/versions/{vid}/content"), 200)     # the published version, as its admin
    # a new version; a draft's settings, content and files
    ok(co.post(f"/api/courses/{cid}/versions", json={"label": "Co-admin's draft", "info_md": ""}), 201)
    ok(co.patch(f"/api/versions/{draft}", json={"max_quiz_attempts": 2}), 200)
    block = ok(co.post(f"/api/versions/{draft}/blocks", json={"title": "Block"}), 201).json()
    sequence = ok(co.post(f"/api/blocks/{block['id']}/sequences", json={"title": "Sequence"}), 201).json()
    ok(co.post(f"/api/sequences/{sequence['id']}/items",
               json={"title": "Page", "type": "static_page", "content_md": "Hello"}), 201)
    ok(co.post(f"/api/versions/{draft}/assets",
               files={"file": ("data.csv", io.BytesIO(b"a,b\n1,2"), "text/csv")}), 201)
    ok(co.get(f"/api/versions/{draft}/blocks"), 200)
    assert ok(co.get(f"/assets/{draft}/data.csv"), 200).content == b"a,b\n1,2"
    ok(co.get(f"/api/versions/{draft}/state"), 200)
    ok(co.get(f"/api/versions/{draft}/admin-tree"), 200)
    ok(co.get(f"/api/preview/versions/{draft}/content"), 200)
    ok(co.post(f"/api/versions/{draft}/duplicate", json={"label": "Copy"}), 201)
    # publishing
    assert ok(publish_all(co, draft), 200).json()["state"] == "published"
    # download, and upload again into a new draft
    ok(co.get(f"/api/versions/{draft}/archive/check"), 200)
    doc, files = _read(ok(co.get(f"/api/versions/{draft}/archive"), 200).content)
    assert sorted(files) == ["data.csv"]
    body = {"document": doc, "files": [{"name": name, "size": len(data)} for name, data in files.items()]}
    assert ok(co.post(f"/api/courses/{cid}/archive-import/check", json=body), 200).json()["reasons"] == []
    upload = ok(co.post(f"/api/courses/{cid}/versions", json={
        "label": ARCHIVE_UNFINISHED + doc["version"]["label"], "info_md": "", "max_quiz_attempts": 1}), 201).json()["id"]
    ok(co.post(f"/api/versions/{upload}/archive-import/files",
               files={"file": ("data.csv", io.BytesIO(files["data.csv"]), "application/octet-stream")}), 201)
    ok(co.post(f"/api/versions/{upload}/archive-import/build", json=body), 200)
    # an Open edX import: check it, then give up its unfinished draft
    ok(co.post(f"/api/courses/{cid}/olx-import/check", json=CHECK), 200)
    unfinished = CourseVersion(course_id=cid, label=UNFINISHED + "Demo", info_md="", info_html="", max_quiz_attempts=2)
    db.add(unfinished)
    db.commit()
    unfinished_id = unfinished.id
    assert ok(co.get(f"/api/versions/{unfinished_id}/olx-import/status"), 200).json() == {"state": "empty"}
    ok(co.post(f"/api/versions/{unfinished_id}/olx-import/discard"), 204)
    db.expire_all()
    assert db.get(CourseVersion, unfinished_id) is None
