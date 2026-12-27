"""Drag-and-drop questions on the student side: content, submit, reveal, preview, dashboard."""
import pytest

from mathion.models_auth import StudentEnrollment
from tests.publishing import new_run, publish_all
from tests.test_dnd_api import _dnd, _ok, _upload, _zone
from tests.test_image_size import _png

ZA, ZB, ZC = "zaaaaaaaa", "zbbbbbbbb", "zcccccccc"
I1, I2, I3, I4, ID = "i00000001", "i00000002", "i00000003", "i00000004", "i0000000d"
RIGHT = {I1: ZA, I2: ZB, I3: ZC}


def _item(key, zones, **over):
    return {"key": key, "text": f"t {key}", "zones": zones, "right": f"yes {key}", "wrong": f"no {key}", **over}


@pytest.fixture
def world(admin_client, db, make_user, student_client_for):
    """A published quiz: a board with 4 real items and a decoy, then a numeric question; an enrolled student."""
    other = admin_client.post("/api/courses", json={"slug": "pre", "name": "P", "description": ""}).json()
    admin_client.post(f"/api/courses/{other['id']}/versions", json={"label": "L", "info_md": ""})
    ids, q = _dnd(admin_client)
    vid = ids["version"]["id"]
    assert vid != ids["block"]["id"] and vid != q["id"]   # the address must name the version
    _upload(admin_client, vid, "map.png", _png(424, 445))
    _ok(admin_client, q["id"], {"part": "background", "before": None,
                                "value": {"file": "map.png", "description": "a map"}})
    _ok(admin_client, q["id"], {"part": "zones", "before": [],
                                "value": [_zone(ZA, label="A"), _zone(ZB), _zone(ZC)]})
    for item in (_item(I3, [ZC]), _item(ID, []), _item(I1, [ZA]), _item(I2, [ZB]), _item(I4, [ZA, ZB])):
        _ok(admin_client, q["id"], {"part": "item", "before": None, "value": item})
    num = admin_client.post(f"/api/items/{ids['item']['id']}/questions",
                            json={"text_md": "1+1?", "type": "numeric_answer", "correct_numeric": "2",
                                  "precision": 0}).json()
    publish_all(admin_client, vid)
    student = make_user()
    db.add(StudentEnrollment(user_id=student.id, version_id=vid, is_active=True))
    db.commit()
    return dict(ids=ids, vid=vid, item=ids["item"]["id"], q=q["id"], num=num["id"], student=student,
                sc=student_client_for(student.email))


def _questions(client, vid):
    body = client.get(f"/api/versions/{vid}/content").json()
    return body["blocks"][0]["sequences"][0]["items"][0]["questions"]


def _submit(w, board_answer, num_answer="2"):
    return w["sc"].post(f"/api/items/{w['item']}/submit",
                        json={"answers": {str(w["q"]): board_answer, str(w["num"]): num_answer}})


def test_student_content_has_no_key(world):
    w = world
    q = _questions(w["sc"], w["vid"])[0]
    assert q["type"] == "drag_and_drop" and q["options"] == []
    assert set(q) == {"id", "text_html", "type", "order", "options", "board"}
    board = q["board"]
    assert set(board) == {"frame", "background", "zones", "items", "one_per_zone", "show_labels", "show_borders"}
    assert board["background"] == {"url": f"/assets/{w['vid']}/map.png", "description": "a map"}
    picture = w["sc"].get(board["background"]["url"])
    assert picture.status_code == 200 and picture.content == _png(424, 445)
    assert board["frame"] == {"width": 424, "height": 445}
    assert [z["number"] for z in board["zones"]] == [1, 2, 3] and board["zones"][0]["label"] == "A"
    assert [i["key"] for i in board["items"]] == sorted([I1, I2, I3, I4, ID])   # not the author's order
    assert all(set(i) == {"key", "text_html"} for i in board["items"])
    assert all(set(z) == {"key", "number", "label", "description", "x", "y", "w", "h"} for z in board["zones"])
    assert "yes i0" not in str(q) and "no i0" not in str(q)


def test_submit_scores_rule_a(world):
    r = _submit(world, {**RIGHT, ID: ZA})
    assert r.status_code == 200, r.text
    assert (r.json()["score_correct"], r.json()["score_total"]) == (3, 5)


def test_submit_never_shows_the_key(world):
    r = _submit(world, RIGHT)
    assert set(r.json()) == {"item_id", "attempt_count", "max_attempts", "score_correct", "score_total", "can_retry",
                             "marks"}
    assert r.json()["marks"] == {str(world["q"]): "partial", str(world["num"]): "correct"}


@pytest.mark.parametrize("answer", [[1], "z", {I1: "zgone0000"}, {"i99999999": ZA}])
def test_malformed_board_answer_scores_zero(world, answer):
    r = _submit(world, answer)
    assert r.status_code == 200 and (r.json()["score_correct"], r.json()["score_total"]) == (1, 5)


def test_object_answer_to_other_question_scores_zero(world):
    r = _submit(world, RIGHT, num_answer={"x": "y"})
    assert r.status_code == 200, r.text
    assert (r.json()["score_correct"], r.json()["score_total"]) == (3, 5)


def test_non_string_value_is_422(world):
    assert _submit(world, {I1: 3}).status_code == 422


def test_reveal_has_board_key_after_last_attempt(world):
    w = world
    for n, num in enumerate(("0", "1", "2")):           # each attempt changes an answer
        if n:
            assert w["sc"].get(f"/api/items/{w['item']}/reveal").status_code == 403
        assert _submit(w, {**RIGHT, ID: ZA}, num).status_code == 200
    r = w["sc"].get(f"/api/items/{w['item']}/reveal")
    assert r.status_code == 200, r.text
    dnd, num = r.json()["questions"]
    assert dnd["student_answer"] == {**RIGHT, ID: ZA}
    assert [k["key"] for k in dnd["board_key"]] == [I3, ID, I1, I2, I4]   # the author's order
    assert dnd["board_key"][4] == {"key": I4, "zones": [ZA, ZB], "right_html": f"yes {I4}", "wrong_html": f"no {I4}"}
    assert num["board_key"] is None and num["student_answer"] == "2"


def test_preview_check_and_reveal(world, admin_client):
    w = world
    r = admin_client.post(f"/api/preview/items/{w['item']}/check",
                          json={"answers": {str(w["q"]): {**RIGHT, ID: ZA}, str(w["num"]): "2"}})
    assert r.status_code == 200 and (r.json()["score_correct"], r.json()["score_total"]) == (3, 5)
    dnd = admin_client.get(f"/api/preview/items/{w['item']}/reveal").json()["questions"][0]
    assert dnd["student_answer"] is None and [k["key"] for k in dnd["board_key"]] == [I3, ID, I1, I2, I4]
    board = admin_client.get(f"/api/preview/versions/{w['vid']}/content").json()[
        "blocks"][0]["sequences"][0]["items"][0]["questions"][0]["board"]
    assert all(set(i) == {"key", "text_html"} for i in board["items"])


def test_dashboard_max_counts_real_items(world, admin_client, db):
    from mathion.models import RunStudent
    w = world
    run = new_run(admin_client, w["ids"]["course"]["id"]).json()
    admin_client.post(f"/api/runs/{run['id']}/teachers", json={"email": "t@example.com"})
    admin_client.post(f"/api/runs/{run['id']}/publish")
    db.add(RunStudent(run_id=run["id"], user_id=w["student"].id, group_id=None))
    db.commit()
    body = admin_client.get(f"/api/runs/{run['id']}/dashboard/progress").json()
    assert body["students"][0]["quizzes"][0]["total"] == 5


def test_reupload_shows_new_frame_to_students(world, admin_client):
    w = world
    asset = admin_client.get(f"/api/versions/{w['vid']}/assets").json()[0]
    assert admin_client.delete(f"/api/assets/{asset['id']}?force=true").status_code == 204
    _upload(admin_client, w["vid"], "map.png", _png(10, 20))
    board = _questions(w["sc"], w["vid"])[0]["board"]
    assert board["frame"] == {"width": 10, "height": 20}
    assert w["sc"].get(board["background"]["url"]).status_code == 200


def test_preview_of_a_board_without_picture(admin_client):
    ids, q = _dnd(admin_client)
    r = admin_client.get(f"/api/preview/versions/{ids['version']['id']}/content")
    assert r.status_code == 200
    board = r.json()["blocks"][0]["sequences"][0]["items"][0]["questions"][0]["board"]
    assert board["background"] is None and board["frame"] == {"width": 800, "height": 600}


@pytest.mark.parametrize("answer,score", [({}, 0), ("{}", 1)])
def test_object_answer_to_text_question_scores_zero(admin_client, answer, score):
    from tests.test_dnd_api import _make_quiz_via_api
    ids = _make_quiz_via_api(admin_client)
    q = admin_client.post(f"/api/items/{ids['item']['id']}/questions",
                          json={"text_md": "Type braces.", "type": "text_answer", "correct_text": "{}"}).json()
    r = admin_client.post(f"/api/preview/items/{ids['item']['id']}/check", json={"answers": {str(q["id"]): answer}})
    assert r.status_code == 200 and r.json()["score_correct"] == score


@pytest.mark.parametrize("kind,total", [("single_choice", 1), ("multiple_choice", 2)])
def test_object_answer_to_choice_question_scores_zero(admin_client, kind, total):
    from tests.test_dnd_api import _make_quiz_via_api
    ids = _make_quiz_via_api(admin_client)
    q = admin_client.post(f"/api/items/{ids['item']['id']}/questions", json={"text_md": "Pick.", "type": kind}).json()
    for text, ok in (("a", True), ("b", kind == "multiple_choice"), ("c", False)):
        assert admin_client.post(f"/api/questions/{q['id']}/options", json={"text": text, "is_correct": ok}).status_code == 201
    r = admin_client.post(f"/api/preview/items/{ids['item']['id']}/check", json={"answers": {str(q["id"]): {"x": "y"}}})
    assert r.status_code == 200 and (r.json()["score_correct"], r.json()["score_total"]) == (0, total)
