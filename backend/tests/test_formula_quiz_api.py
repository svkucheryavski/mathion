"""Formula answers: grading, the unreadable-answer refusal, and the student payload."""
from sqlalchemy import select

from mathion.models import UserItemState
from tests.publishing import publish_all
from tests.test_preview_quiz import _student

GOOD = {"variables": [{"name": "x", "low": 1, "high": 10}], "samples": 20, "tolerance": "0.001%",
        "case_sensitive": False}


def _quiz(admin_client, slug="fq", publish=True, math=None):
    course = admin_client.post("/api/courses", json={"slug": slug, "name": "FQ", "description": ""}).json()
    v = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{v['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    admin_client.post(f"/api/sequences/{seq['id']}/items", json={"title": "P", "type": "static_page", "content_md": "x"})
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={"title": "Q", "type": "quiz"}).json()

    def q(body):
        r = admin_client.post(f"/api/items/{item['id']}/questions", json={"text_md": "Q", "type": "text_answer", **body})
        assert r.status_code == 201, r.text
        return r.json()["id"]

    plain = q({"correct_text": "ada"})
    maths = q(math if math is not None else {"text_kind": "math", "correct_text": "x^2+x", "formula": GOOD})
    chem = q({"text_kind": "chem", "correct_text": "2H2O"})
    if publish:
        publish_all(admin_client, v["id"])
    return {"version": v, "item": item, "plain": plain, "math": maths, "chem": chem}


def _answers(d, plain: object = "ada", maths: object = "x*(x+1)", chem: object = "2H2O"):
    return {str(d["plain"]): plain, str(d["math"]): maths, str(d["chem"]): chem}


def _submit(client, d, answers):
    return client.post(f"/api/items/{d['item']['id']}/submit", json={"answers": answers})


def test_grading(admin_client, db, student_client_for):
    d = _quiz(admin_client)
    st = _student(db, student_client_for, d["version"]["id"])
    r = _submit(st, d, _answers(d))
    assert r.status_code == 200, r.text
    assert (r.json()["score_correct"], r.json()["score_total"]) == (3, 3)
    r = _submit(st, d, _answers(d, maths="x^2", chem="2 H2 O"))
    assert (r.json()["score_correct"], r.json()["score_total"]) == (2, 3)
    r = _submit(st, d, _answers(d, maths="  ", chem="2h2o"))
    assert (r.json()["score_correct"], r.json()["score_total"]) == (1, 3)


def test_plain_text_unchanged(admin_client, db, student_client_for):
    d = _quiz(admin_client)
    st = _student(db, student_client_for, d["version"]["id"])
    r = _submit(st, d, _answers(d, plain=" ADA "))
    assert r.json()["score_correct"] == 3


def _state(db, d):
    return db.execute(select(UserItemState).where(UserItemState.item_id == d["item"]["id"])).scalar_one_or_none()


def test_unreadable_refused_before_any_attempt(admin_client, db, student_client_for):
    d = _quiz(admin_client)
    st = _student(db, student_client_for, d["version"]["id"])
    for bad in ("2x", "(x", "y", [1], {"a": "b"}, "\u00a0", "\x1c"):
        r = _submit(st, d, _answers(d, maths=bad))
        assert r.status_code == 422, (bad, r.text)
        body = r.json()
        assert body["error_code"] == "formula_unreadable" and body["question_id"] == d["math"]
        assert body["detail"].startswith("Question 2: "), body
        assert _state(db, d) is None
    assert _submit(st, d, _answers(d)).status_code == 200
    r = _submit(st, d, _answers(d, maths="2x"))
    assert r.status_code == 422
    db.expire_all()
    assert _state(db, d).attempt_count == 1


def test_preview_check(admin_client):
    d = _quiz(admin_client, publish=False)
    chk = lambda a: admin_client.post(f"/api/preview/items/{d['item']['id']}/check", json={"answers": a})  # noqa: E731
    assert chk(_answers(d)).json()["score_correct"] == 3
    for bad in ("2x", [1], {"a": "b"}, "\u00a0"):
        r = chk(_answers(d, maths=bad))
        assert r.status_code == 422 and r.json()["error_code"] == "formula_unreadable", (bad, r.text)
        assert r.json()["question_id"] == d["math"] and r.json()["detail"].startswith("Question 2: ")


def test_preview_draft_without_formula_scores_zero(admin_client):
    d = _quiz(admin_client, slug="fq2", publish=False, math={"text_kind": "math"})
    r = admin_client.post(f"/api/preview/items/{d['item']['id']}/check", json={"answers": _answers(d, maths="x")})
    assert r.status_code == 200, r.text
    assert (r.json()["score_correct"], r.json()["score_total"]) == (2, 3)


def test_student_payload(admin_client, db, student_client_for):
    d = _quiz(admin_client)
    st = _student(db, student_client_for, d["version"]["id"])
    content = st.get(f"/api/versions/{d['version']['id']}/content").json()
    qs = [q for b in content["blocks"] for s in b["sequences"] for i in s["items"] if i["type"] == "quiz"
          for q in i["questions"]]
    by_id = {q["id"]: q for q in qs}
    assert by_id[d["plain"]]["text_kind"] == "plain" and "formula" not in by_id[d["plain"]]
    assert by_id[d["chem"]]["text_kind"] == "chem"
    assert by_id[d["math"]]["formula"] == {"names": ["x"], "case_sensitive": False}
    assert "correct_text" not in str(content) and "x^2+x" not in str(content)


def test_published_formula_edit_keeps_scores(admin_client, db, student_client_for):
    d = _quiz(admin_client)
    st = _student(db, student_client_for, d["version"]["id"])
    assert _submit(st, d, _answers(d)).json()["score_correct"] == 3
    r = admin_client.patch(f"/api/questions/{d['math']}", json={"formula": {**GOOD, "tolerance": "1000%"}})
    assert r.status_code == 200, r.text
    db.expire_all()
    assert _state(db, d).last_score_correct == 3
    assert _submit(st, d, _answers(d, maths="x^2")).json()["score_correct"] == 3   # wide tolerance now
