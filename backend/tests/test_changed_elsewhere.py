"""Overwrite protection, Task 3: a checked write is refused when someone else changed the thing (spec P3)."""
import io
import json
import threading

import pytest
from sqlalchemy import select

from mathion.api.change_marks import BASE_HEADER, TREE, ChangedElsewhere
from mathion.api.items import update_item
from mathion.models import Block, CourseVersion, Item, Sequence
from mathion.models_auth import User
from mathion.schemas import ItemUpdate
from tests.test_archive_import_build import _archive, _body, _content, _draft, _upload
from tests.test_change_numbers import _marks
from tests.test_olx_routes import BUILD as OLX_BUILD, UNFINISHED as OLX_UNFINISHED, _upload_all

ARCHIVE_UNFINISHED = "Archive (unfinished): L"


def _tree(c, course_id):
    """A draft written by `c`: two blocks, two sequences, three items, a quiz with two questions."""
    def post(url, body):
        r = c.post(url, json=body)
        assert r.status_code == 201, r.text
        return r.json()["id"]
    v = post(f"/api/courses/{course_id}/versions", {"label": "T", "info_md": ""})
    b = post(f"/api/versions/{v}/blocks", {"title": "B", "info": ""})
    b2 = post(f"/api/versions/{v}/blocks", {"title": "B2", "info": ""})
    s = post(f"/api/blocks/{b}/sequences", {"title": "S"})
    s2 = post(f"/api/blocks/{b}/sequences", {"title": "S2"})
    page = post(f"/api/sequences/{s}/items", {"title": "P", "type": "static_page", "content_md": "old"})
    page2 = post(f"/api/sequences/{s}/items", {"title": "P2", "type": "static_page", "content_md": "x"})
    quiz = post(f"/api/sequences/{s}/items", {"title": "Q", "type": "quiz"})
    q = post(f"/api/items/{quiz}/questions", {"text_md": "Q1", "type": "single_choice"})
    q2 = post(f"/api/items/{quiz}/questions",
              {"text_md": "Q2", "type": "numeric_answer", "correct_numeric": "1", "precision": 2})
    o = post(f"/api/questions/{q}/options", {"text": "A", "is_correct": True})
    o2 = post(f"/api/questions/{q}/options", {"text": "B", "is_correct": False})
    return dict(v=v, b=b, b2=b2, s=s, s2=s2, page=page, page2=page2, quiz=quiz, q=q, q2=q2, o=o, o2=o2)


def _publishable(c, t):
    for url in (f"/api/blocks/{t['b2']}", f"/api/sequences/{t['s2']}"):
        assert c.delete(url).status_code == 204


# name -> (method, url, body, (model, key, prefix, unit)); key names the row in the tree.
CHECKED = {
    "update_item": ("patch", "/api/items/{page}", {"title": "Mine"}, (Item, "page", "", "item")),
    "delete_item": ("delete", "/api/items/{page2}", None, (Item, "page2", "", "item")),
    "update_question": ("patch", "/api/questions/{q}", {"text_md": "Mine"}, (Item, "quiz", "", "item")),
    "delete_question": ("delete", "/api/questions/{q2}", None, (Item, "quiz", "", "item")),
    "update_option": ("patch", "/api/options/{o2}", {"text": "Mine"}, (Item, "quiz", "", "item")),
    "delete_option": ("delete", "/api/options/{o2}", None, (Item, "quiz", "", "item")),
    "create_correct_option": ("post", "/api/questions/{q}/options", {"text": "C", "is_correct": True},
                              (Item, "quiz", "", "item")),
    "update_block": ("patch", "/api/blocks/{b}", {"title": "Mine"}, (Block, "b", "", "block")),
    "delete_block": ("delete", "/api/blocks/{b2}", None, (Block, "b2", "", "block")),
    "update_sequence": ("patch", "/api/sequences/{s}", {"title": "Mine"}, (Sequence, "s", "", "sequence")),
    "delete_sequence": ("delete", "/api/sequences/{s2}", None, (Sequence, "s2", "", "sequence")),
    "version_settings": ("patch", "/api/versions/{v}", {"label": "Mine"}, (CourseVersion, "v", "", "settings")),
    "publish": ("post", "/api/versions/{v}/publish", None, (CourseVersion, "v", TREE, "version")),
    "delete_version": ("delete", "/api/versions/{v}", None, (CourseVersion, "v", TREE, "version")),
}
DELETES = {"delete_item", "delete_block", "delete_sequence", "delete_version"}


def _roles(w, name):
    """(changer, sender, changer's name): Delete version is the main admin's, so the co-admin changes."""
    if name == "delete_version":
        return w.co_client, w.main_client, "Co Admin"
    return w.main_client, w.co_client, "Main Admin"


def _world(w, name):
    t = _tree(w.main_client, w.course.id)
    if name == "publish":
        _publishable(w.main_client, t)
    return t


def _change(client, t, name, title):
    """A change to the row's unit; for the whole version, a change to an item in it."""
    model, key, prefix, _ = CHECKED[name][3]
    url = {Item: "/api/items/{}", Block: "/api/blocks/{}", Sequence: "/api/sequences/{}"}
    if model is CourseVersion and prefix == TREE:
        r = client.patch(f"/api/items/{t['page']}", json={"title": title})
    elif model is CourseVersion:
        r = client.patch(f"/api/versions/{t['v']}", json={"label": title})
    else:
        r = client.patch(url[model].format(t[key]), json={"title": title})
    assert r.status_code == 200, r.text


def _number(db, t, name):
    model, key, prefix, _ = CHECKED[name][3]
    db.expire_all()
    row = db.get(model, t[key])
    return None if row is None else (getattr(row, f"{prefix}change_no"), getattr(row, f"{prefix}changed_by_id"))


def _send(client, t, name, base):
    method, url, body, _ = CHECKED[name]
    kwargs = {"headers": {} if base is None else {BASE_HEADER: str(base)}}
    if body is not None:
        kwargs["json"] = body
    return getattr(client, method)(url.format(**t), **kwargs)


def _snapshot(db, t):
    db.expire_all()
    v = db.get(CourseVersion, t["v"])
    return _marks(db, t["v"]), _content(db, t["v"]), (v.state, v.label)


@pytest.mark.parametrize("name", list(CHECKED))
def test_nothing_changed_after_the_base_goes_through(co_admin_course, db, name):
    w = co_admin_course
    t = _world(w, name)
    _, sender, _ = _roles(w, name)
    sender_id = w.main.id if name == "delete_version" else w.co.id
    base, _ = _number(db, t, name)
    tree_before = db.get(CourseVersion, t["v"]).tree_change_no
    r = _send(sender, t, name, base)
    assert r.status_code in (200, 201, 204), r.text
    after = _number(db, t, name)
    if name in DELETES:
        assert after is None
        if name != "delete_version":
            assert db.get(CourseVersion, t["v"]).tree_change_no == tree_before + 1
    elif name == "publish":
        assert after[0] == base and db.get(CourseVersion, t["v"]).state == "published"
    else:
        assert after == (base + 1, sender_id)


@pytest.mark.parametrize("name", list(CHECKED))
def test_someone_else_changed_it_is_refused(co_admin_course, db, name):
    w = co_admin_course
    t = _world(w, name)
    changer, sender, who = _roles(w, name)
    base, _ = _number(db, t, name)
    _change(changer, t, name, "Theirs")
    before = _snapshot(db, t)
    r = _send(sender, t, name, base)
    assert r.status_code == 412, r.text
    body = r.json()
    unit = CHECKED[name][3][3]
    assert body["error_code"] == "changed_elsewhere"
    assert (body["unit"], body["by"], body["no"]) == (unit, who, _number(db, t, name)[0])
    assert body["at"] and body["detail"] == "Someone else changed this meanwhile."
    assert _snapshot(db, t) == before


@pytest.mark.parametrize("name", list(CHECKED))
def test_only_the_caller_changed_it_goes_through(co_admin_course, db, name):
    w = co_admin_course
    t = _world(w, name)
    _, sender, _ = _roles(w, name)
    base, _ = _number(db, t, name)
    _change(sender, t, name, "Mine 1")
    _change(sender, t, name, "Mine 2")
    r = _send(sender, t, name, base)
    assert r.status_code in (200, 201, 204), r.text


@pytest.mark.parametrize("name", list(CHECKED))
def test_no_base_is_not_compared(co_admin_course, db, name):
    w = co_admin_course
    t = _world(w, name)
    changer, sender, _ = _roles(w, name)
    _change(changer, t, name, "Theirs")
    r = _send(sender, t, name, None)
    assert r.status_code in (200, 201, 204), r.text


@pytest.mark.parametrize("name", list(CHECKED))
def test_keep_mine_with_the_named_number_goes_through(co_admin_course, db, name):
    w = co_admin_course
    t = _world(w, name)
    changer, sender, _ = _roles(w, name)
    base, _ = _number(db, t, name)
    _change(changer, t, name, "Theirs")
    r = _send(sender, t, name, base)
    assert r.status_code == 412, r.text
    again = _send(sender, t, name, r.json()["no"])
    assert again.status_code in (200, 201, 204), again.text


def test_two_people_add_the_first_correct_answer(co_admin_course, db):
    w = co_admin_course
    t = _tree(w.main_client, w.course.id)
    q = w.main_client.post(f"/api/items/{t['quiz']}/questions", json={"text_md": "Q3", "type": "single_choice"}).json()["id"]
    base = db.get(Item, t["quiz"]).change_no
    first = {"text": "Main's", "is_correct": True}
    r = w.main_client.post(f"/api/questions/{q}/options", json=first, headers={BASE_HEADER: str(base)})
    assert r.status_code == 201, r.text
    r = w.co_client.post(f"/api/questions/{q}/options", json={"text": "Co's", "is_correct": True},
                         headers={BASE_HEADER: str(base)})
    assert r.status_code == 412, r.text
    assert r.json()["by"] == "Main Admin"
    r = w.co_client.post(f"/api/questions/{q}/options", json={"text": "Wrong", "is_correct": False},
                         headers={BASE_HEADER: str(base)})
    assert r.status_code == 201, r.text
    m = w.main_client.post(f"/api/items/{t['quiz']}/questions", json={"text_md": "Q4", "type": "multiple_choice"}).json()["id"]
    r = w.co_client.post(f"/api/questions/{m}/options", json={"text": "Also right", "is_correct": True},
                         headers={BASE_HEADER: str(base)})
    assert r.status_code == 201, r.text                # a multiple-choice correct answer clears nothing


def _threads(concurrency, w, t, emails, base):
    sessions = concurrency.make_sessions(len(emails))
    barrier = threading.Barrier(len(emails))
    results: dict[int, str] = {}

    def save(n, session, email):
        user = session.execute(select(User).where(User.email == email)).scalar_one()
        barrier.wait(timeout=10)
        try:
            update_item(t["page"], ItemUpdate(title=f"By {email} {n}"), db=session, user=user, base=base)
            results[n] = "ok"
        except ChangedElsewhere:
            session.rollback()
            results[n] = "refused"
        except Exception as exc:
            session.rollback()
            results[n] = repr(exc)

    for n, (session, email) in enumerate(zip(sessions, emails)):
        concurrency.spawn(lambda n=n, s=session, e=email: save(n, s, e))
    for th in concurrency.threads:
        th.join(timeout=10)
    return results


def test_same_base_one_person_both_go_through(co_admin_course, db, concurrency):
    w = co_admin_course
    t = _tree(w.main_client, w.course.id)
    base = db.get(Item, t["page"]).change_no
    db.rollback()
    assert _threads(concurrency, w, t, [w.co.email, w.co.email], base) == {0: "ok", 1: "ok"}


def test_same_base_two_people_one_goes_through(co_admin_course, db, concurrency):
    w = co_admin_course
    t = _tree(w.main_client, w.course.id)
    base = db.get(Item, t["page"]).change_no
    db.rollback()
    results = _threads(concurrency, w, t, [w.main.email, w.co.email], base)
    assert sorted(results.values()) == ["ok", "refused"]


def _post_build(client, vid, body, headers=None):
    return client.post(f"/api/versions/{vid}/archive-import/build", content=json.dumps(body),
                       headers={"Content-Type": "application/json", **(headers or {})})


def _archive_draft(w, admin_client, db):
    """A co-admin's unfinished archive draft with its files uploaded: (vid, build body)."""
    _, doc, blobs = _archive(admin_client, db)
    vid = _draft(w.co_client, w.course.id, ARCHIVE_UNFINISHED, attempts=1)
    _upload(w.co_client, vid, blobs)
    return vid, _body(doc, blobs)


def _olx_draft(w):
    r = w.co_client.post(f"/api/courses/{w.course.id}/versions",
                         json={"label": OLX_UNFINISHED, "info_md": "", "max_quiz_attempts": 2})
    assert r.status_code == 201, r.text
    vid = r.json()["id"]
    _upload_all(w.co_client, vid)
    return vid


def _build(kind, w, admin_client, db):
    """(vid, send) for a co-admin's prepared draft of `kind`; send(headers) runs the build as the co-admin."""
    if kind == "archive":
        vid, body = _archive_draft(w, admin_client, db)
        return vid, lambda headers=None: _post_build(w.co_client, vid, body, headers)
    vid = _olx_draft(w)
    return vid, lambda headers=None: w.co_client.post(f"/api/versions/{vid}/olx-import/build", json=OLX_BUILD,
                                                       headers=headers or {})


@pytest.mark.parametrize("kind", ["archive", "olx"])
def test_build_refused_when_someone_else_changed_the_draft(co_admin_course, admin_client, db, kind):
    w = co_admin_course
    vid, send = _build(kind, w, admin_client, db)
    r = w.main_client.patch(f"/api/versions/{vid}", json={"max_quiz_attempts": 5})
    assert r.status_code == 200, r.text
    before = _snapshot(db, {"v": vid})
    r = send()
    assert r.status_code == 412, r.text
    assert (r.json()["unit"], r.json()["by"]) == ("version", "Main Admin")
    assert _snapshot(db, {"v": vid}) == before
    v = db.get(CourseVersion, vid)
    assert (v.max_quiz_attempts, v.tree_change_no) == (5, 1)


@pytest.mark.parametrize("kind", ["archive", "olx"])
def test_build_refused_when_someone_else_added_a_block(co_admin_course, admin_client, db, kind):
    w = co_admin_course
    vid, send = _build(kind, w, admin_client, db)
    r = w.main_client.post(f"/api/versions/{vid}/blocks", json={"title": "Theirs", "info": ""})
    assert r.status_code == 201, r.text
    r = send()
    assert r.status_code == 412, r.text
    assert r.json()["by"] == "Main Admin"


@pytest.mark.parametrize("kind", ["archive", "olx"])
def test_build_after_the_importers_own_change_builds(co_admin_course, admin_client, db, kind):
    w = co_admin_course
    vid, send = _build(kind, w, admin_client, db)
    r = w.co_client.patch(f"/api/versions/{vid}", json={"max_quiz_attempts": 4})
    assert r.status_code == 200, r.text
    r = send()
    assert r.status_code == 200, r.text


@pytest.mark.parametrize("kind", ["archive", "olx"])
def test_a_build_ignores_the_header(co_admin_course, admin_client, db, kind):
    w = co_admin_course
    vid, send = _build(kind, w, admin_client, db)
    assert w.main_client.patch(f"/api/versions/{vid}", json={"max_quiz_attempts": 5}).status_code == 200
    r = send({BASE_HEADER: "99"})
    assert r.status_code == 412, r.text


def test_file_uploads_stay_unchecked(co_admin_course, db):
    w = co_admin_course
    vid = _draft(w.co_client, w.course.id, ARCHIVE_UNFINISHED)
    assert w.main_client.patch(f"/api/versions/{vid}", json={"max_quiz_attempts": 5}).status_code == 200
    r = w.co_client.post(f"/api/versions/{vid}/archive-import/files",
                         files={"file": ("a.csv", io.BytesIO(b"a"), "text/csv")},
                         headers={BASE_HEADER: "0"})
    assert r.status_code == 201, r.text


def test_a_failed_build_leaves_zero_and_the_retry_builds(co_admin_course, admin_client, db):
    w = co_admin_course
    vid, body = _archive_draft(w, admin_client, db)
    bad = json.loads(json.dumps(body))
    bad["document"]["version"]["label"] = ""
    r = _post_build(w.co_client, vid, bad)
    assert r.status_code == 409, r.text
    db.expire_all()
    assert db.get(CourseVersion, vid).tree_change_no == 0
    r = _post_build(w.co_client, vid, body)
    assert r.status_code == 200, r.text


def test_one_person_alone_is_never_refused(co_admin_course, db):
    w = co_admin_course
    c = w.co_client
    t = _tree(c, w.course.id)
    _publishable(c, t)
    db.expire_all()
    tree_base = db.get(CourseVersion, t["v"]).tree_change_no
    page_base = db.get(Item, t["page"]).change_no

    def ok(r):
        assert r.status_code in (200, 201, 204), r.text
        return r

    quiz = ok(c.post(f"/api/sequences/{t['s']}/items", json={"title": "New quiz", "type": "quiz"})).json()["id"]
    h = {BASE_HEADER: "0"}                             # the new window's number
    q1 = ok(c.post(f"/api/items/{quiz}/questions", json={"text_md": "N1", "type": "single_choice"})).json()["id"]
    q2 = ok(c.post(f"/api/items/{quiz}/questions", json={"text_md": "N2", "type": "single_choice"})).json()["id"]
    ok(c.post(f"/api/questions/{q1}/options", json={"text": "A", "is_correct": True}, headers=h))
    b = ok(c.post(f"/api/questions/{q1}/options", json={"text": "B", "is_correct": False}, headers=h)).json()["id"]
    ok(c.patch(f"/api/options/{b}", json={"text": "B2"}, headers=h))
    ok(c.patch(f"/api/options/{b}", json={"text": "B3"}, headers=h))
    ok(c.post(f"/api/items/{quiz}/questions/reorder", json={"order": [{"id": q2, "order": 1}, {"id": q1, "order": 2}]}))
    ok(c.delete(f"/api/questions/{q2}", headers=h))
    ok(c.patch(f"/api/items/{quiz}", json={"title": "Renamed quiz"}, headers=h))
    ok(c.delete(f"/api/items/{t['page']}", headers={BASE_HEADER: str(page_base)}))
    ok(c.post(f"/api/versions/{t['v']}/publish", headers={BASE_HEADER: str(tree_base)}))


BLOCKED_OLX = {"files": {"course.xml": '<course url_name="r" org="o" course="c"/>',
                         "course/r.xml": "<course display_name='C'><chapter display_name='Ch'><sequential display_name='S'>"
                                         "<vertical display_name='U'><discussion/></vertical></sequential></chapter></course>"},
               "static": [], "apps": [], "report": [], "date": "2026-11-18"}


def _olx_draft_only(w):
    r = w.co_client.post(f"/api/courses/{w.course.id}/versions",
                         json={"label": OLX_UNFINISHED, "info_md": "", "max_quiz_attempts": 2})
    assert r.status_code == 201, r.text
    vid = r.json()["id"]
    r = w.co_client.post(f"/api/versions/{vid}/olx-import/build", json=BLOCKED_OLX)
    assert r.status_code == 409 and "The import is blocked" in r.text, r.text   # the body is a blocked plan
    return vid


def test_a_blocked_open_edx_build_still_names_the_other_change(co_admin_course, db):
    w = co_admin_course
    vid = _olx_draft_only(w)
    assert w.main_client.patch(f"/api/versions/{vid}", json={"max_quiz_attempts": 5}).status_code == 200
    r = w.co_client.post(f"/api/versions/{vid}/olx-import/build", json=BLOCKED_OLX)
    assert r.status_code == 412, r.text
    assert r.json()["by"] == "Main Admin"


def test_a_change_during_the_conversion_is_named_too(co_admin_course, db, monkeypatch):
    from datetime import datetime, timezone

    from mathion.api import olx_import
    from mathion.api.change_marks import raise_numbers
    from mathion.database import SessionLocal

    w = co_admin_course
    vid = _olx_draft_only(w)
    real, main_id = olx_import.convert, w.main.id

    def convert_while_main_saves(body, limits):
        other = SessionLocal()
        try:
            v = other.get(CourseVersion, vid)
            raise_numbers(v, v, main_id, datetime.now(timezone.utc))
            other.commit()
        finally:
            other.close()
        return real(body, limits)

    monkeypatch.setattr(olx_import, "convert", convert_while_main_saves)
    r = w.co_client.post(f"/api/versions/{vid}/olx-import/build", json=BLOCKED_OLX)
    assert r.status_code == 412, r.text
    assert r.json()["by"] == "Main Admin"
