"""Drag-and-drop questions through the authoring API."""
from sqlalchemy import text

from mathion.dnd.board import new_board


def _make_quiz_via_api(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "dnd", "name": "DnD", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B1", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S1"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={"title": "Quiz", "type": "quiz"}).json()
    return {"course": course, "version": version, "block": block, "seq": seq, "item": item}


def test_create_dnd_question_has_new_board(admin_client):
    ids = _make_quiz_via_api(admin_client)
    r = admin_client.post(f"/api/items/{ids['item']['id']}/questions",
                          json={"text_md": "Place the parts.", "type": "drag_and_drop"})
    assert r.status_code == 201, r.text
    assert r.json()["type"] == "drag_and_drop"
    assert r.json()["board"] == new_board()
    listed = admin_client.get(f"/api/items/{ids['item']['id']}/questions").json()
    assert listed[0]["board"] == new_board()


def test_other_types_have_no_board(admin_client, db):
    ids = _make_quiz_via_api(admin_client)
    r = admin_client.post(f"/api/items/{ids['item']['id']}/questions",
                          json={"text_md": "Pick one.", "type": "single_choice"})
    assert r.status_code == 201
    assert r.json()["board"] is None
    stored = db.execute(text("SELECT board IS NULL FROM questions WHERE id = :id"), {"id": r.json()["id"]}).scalar()
    assert stored is True                              # SQL NULL, not the JSON value null


def test_board_cannot_be_sent_to_create_or_patch(admin_client):
    ids = _make_quiz_via_api(admin_client)
    q = admin_client.post(f"/api/items/{ids['item']['id']}/questions",
                          json={"text_md": "Place.", "type": "drag_and_drop", "board": {"zones": 1}}).json()
    assert q["board"] == new_board()
    r = admin_client.patch(f"/api/questions/{q['id']}", json={"board": {"zones": 1}})
    assert r.status_code == 200                        # the field is ignored, not refused
    listed = admin_client.get(f"/api/items/{ids['item']['id']}/questions").json()
    assert listed[0]["board"] == new_board()


def test_type_too_long_still_refused(admin_client):
    ids = _make_quiz_via_api(admin_client)
    r = admin_client.post(f"/api/items/{ids['item']['id']}/questions",
                          json={"text_md": "x", "type": "drag_and_drop_v2"})
    assert r.status_code == 422
