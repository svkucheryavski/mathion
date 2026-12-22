"""Text kinds and formula settings travel in course archives (format 4) and version copies."""
import copy

from sqlalchemy import select, update

from mathion.archive.format import FORMAT
from mathion.models import Block, Item, Question, Sequence
from tests.test_archive_import_build import _course
from tests.test_archive_roundtrip import _read, _round_trip

GOOD = {"variables": [{"name": "x", "low": 1, "high": 10}], "samples": 20, "tolerance": "0.001%",
        "case_sensitive": False}


def _source(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "fa", "name": "FA", "description": ""}).json()
    v = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{v['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={"title": "Q", "type": "quiz"}).json()
    for body in ({"correct_text": "ada"},
                 {"text_kind": "math", "correct_text": "x^2", "formula": GOOD},
                 {"text_kind": "chem", "correct_text": "H2O"},
                 {"text_kind": "math"}):                # a draft with no correct formula yet
        r = admin_client.post(f"/api/items/{item['id']}/questions", json={"text_md": "Q", "type": "text_answer", **body})
        assert r.status_code == 201, r.text
    return course["id"], v["id"]


def _kinds(db, vid):
    db.expire_all()
    rows = db.execute(select(Question.text_kind, Question.formula, Question.correct_text).join(Item).join(Sequence)
                      .join(Block).where(Block.version_id == vid).order_by(Question.order)).all()
    return [tuple(r) for r in rows]


def _check(client, course_id, doc):
    r = client.post(f"/api/courses/{course_id}/archive-import/check", json={"document": doc, "files": []})
    assert r.status_code == 200, r.text
    return r.json()["reasons"]


def _doc(client, vid):
    r = client.get(f"/api/versions/{vid}/archive")
    assert r.status_code == 200, r.text
    return _read(r.content)[0]


def _questions(doc):
    return doc["blocks"][0]["sequences"][0]["items"][0]["questions"]


def test_round_trip_is_exact(admin_client, db):
    _, vid = _source(admin_client)
    doc = _doc(admin_client, vid)
    assert doc["format"] == FORMAT == 4
    assert [q["text_kind"] for q in _questions(doc)] == ["plain", "math", "chem", "math"]
    got = _round_trip(admin_client, vid, _course(admin_client))
    assert _kinds(db, got) == _kinds(db, vid)


def test_empty_maths_draft_round_trips(admin_client, db):
    _, vid = _source(admin_client)
    got = _round_trip(admin_client, vid, _course(admin_client))
    assert _kinds(db, got)[3] == ("math", _kinds(db, vid)[3][1], None)


def test_format_3_reads_as_plain(admin_client):
    course_id, vid = _source(admin_client)
    doc = _doc(admin_client, vid)
    old = copy.deepcopy(doc)
    old["format"] = 3
    old["blocks"][0]["sequences"][0]["items"][0]["questions"] = [
        {k: v for k, v in q.items() if k not in ("text_kind", "formula")} for q in _questions(doc)[:1]]
    assert _check(admin_client, course_id, old) == []
    carried = copy.deepcopy(old)
    _questions(carried)[0]["text_kind"] = "plain"
    assert any("text_kind" in r for r in _check(admin_client, course_id, carried))


def test_v4_reason_lines(admin_client):
    course_id, vid = _source(admin_client)
    doc = _doc(admin_client, vid)
    cases = []
    bad = copy.deepcopy(doc)
    _questions(bad)[0]["text_kind"] = "bio"
    cases.append((bad, "Question 1: text_kind"))
    bad = copy.deepcopy(doc)
    _questions(bad)[2]["formula"] = GOOD
    cases.append((bad, "Question 3: formula"))
    bad = copy.deepcopy(doc)
    _questions(bad)[1]["correct_text"] = "x+y"
    cases.append((bad, "Question 2: formula"))
    bad = copy.deepcopy(doc)
    del _questions(bad)[0]["text_kind"]
    cases.append((bad, "Question 1: text_kind"))
    bad = copy.deepcopy(doc)
    _questions(bad)[1]["formula"] = {**GOOD, "samples": 0}
    cases.append((bad, "Question 2: formula"))
    bad = copy.deepcopy(doc)
    _questions(bad)[1]["correct_text"] = "\u2003"         # not grammar whitespace, so not a blank draft
    cases.append((bad, "Question 2: formula"))
    for body, where in cases:
        reasons = _check(admin_client, course_id, body)
        assert reasons and any(where in r for r in reasons), (where, reasons)


def test_clone_copies_without_checking(admin_client, db):
    _, vid = _source(admin_client)
    # a stored formula a stricter check would refuse still copies
    db.execute(update(Question).where(Question.text_kind == "math", Question.correct_text == "x^2")
               .values(formula={**GOOD, "samples": 500}))
    db.commit()
    r = admin_client.post(f"/api/versions/{vid}/duplicate", json={"label": "dup"})
    assert r.status_code in (200, 201), r.text
    assert _kinds(db, r.json()["id"]) == _kinds(db, vid)


def test_long_names_are_shortened_in_reasons(admin_client):
    course_id, vid = _source(admin_client)
    doc = _doc(admin_client, vid)
    _questions(doc)[1]["formula"] = {**GOOD, "variables": [{"name": "1" + "a" * 4095, "low": 1, "high": 2}]}
    _questions(doc)[1]["correct_text"] = "b" * 400
    reasons = _check(admin_client, course_id, doc)
    assert reasons and all(len(r) < 400 for r in reasons), [len(r) for r in reasons]


def test_format_3_builds_plain(admin_client, db):
    from tests.test_archive_import_build import _draft
    from mathion.archive.format import ARCHIVE_UNFINISHED
    course_id, vid = _source(admin_client)
    doc = _doc(admin_client, vid)
    doc["format"] = 3
    item = doc["blocks"][0]["sequences"][0]["items"][0]
    item["questions"] = [{k: v for k, v in q.items() if k not in ("text_kind", "formula")} for q in item["questions"][:1]]
    target = _draft(admin_client, _course(admin_client), ARCHIVE_UNFINISHED + doc["version"]["label"], attempts=1)
    r = admin_client.post(f"/api/versions/{target}/archive-import/build", json={"document": doc, "files": []})
    assert r.status_code == 200, r.text
    assert _kinds(db, target) == [("plain", None, "ada")]


def test_long_variable_name_round_trips(admin_client):
    course_id, vid = _source(admin_client)
    doc = _doc(admin_client, vid)
    name = "a" * 60
    _questions(doc)[1]["formula"] = {**GOOD, "variables": [{"name": name, "low": 1, "high": 10}]}
    _questions(doc)[1]["correct_text"] = f"{name}^2"
    assert _check(admin_client, course_id, doc) == []
