"""Live preview: quiz answers are marked and revealed by the real code, and nothing is saved."""
from datetime import date
from decimal import Decimal

import pytest

from mathion.models import CourseAdmin, Run, RunTeacher, UserItemState
from mathion.models_auth import StudentEnrollment, User
from mathion.quiz import evaluate_question
from tests.publishing import publish_all


def _quiz(admin_client, slug="pq", publish=True, attempts=10):
    """A quiz with one question of each type; returns ids for building answers."""
    course = admin_client.post("/api/courses", json={"slug": slug, "name": "PQ", "description": ""}).json()
    v = admin_client.post(f"/api/courses/{course['id']}/versions",
                          json={"label": "L", "info_md": "", "max_quiz_attempts": attempts}).json()
    block = admin_client.post(f"/api/versions/{v['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    page = admin_client.post(f"/api/sequences/{seq['id']}/items",
                             json={"title": "P", "type": "static_page", "content_md": "x"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={"title": "Q", "type": "quiz"}).json()

    def q(body):
        r = admin_client.post(f"/api/items/{item['id']}/questions", json=body)
        assert r.status_code == 201, r.text
        return r.json()

    def opt(qid, text, ok):
        r = admin_client.post(f"/api/questions/{qid}/options", json={"text": text, "is_correct": ok})
        assert r.status_code == 201, r.text
        return r.json()["id"]

    single = q({"text_md": "2+2?", "type": "single_choice", "explanation_md": "Two and *two*."})
    s_wrong, s_right = opt(single["id"], "3", False), opt(single["id"], "4", True)
    multi = q({"text_md": "evens", "type": "multiple_choice"})
    m = [opt(multi["id"], "2", True), opt(multi["id"], "3", False), opt(multi["id"], "4", True)]
    num = q({"text_md": "sqrt 9", "type": "numeric_answer", "correct_numeric": 3.0, "precision": 0})
    text = q({"text_md": "name", "type": "text_answer", "correct_text": "ada"})
    if publish:
        r = publish_all(admin_client, v['id'])
        assert r.status_code == 200, r.text
    return {"course": course, "version": v, "item": item, "page": page, "single": single["id"],
            "s_wrong": s_wrong, "s_right": s_right, "multi": multi["id"], "m": m,
            "num": num["id"], "text": text["id"]}


def _student(db, student_client_for, version_id, email="st@example.com"):
    u = User(email=email, full_name=email)
    db.add(u)
    db.commit()
    db.add(StudentEnrollment(user_id=u.id, version_id=version_id, is_active=True))
    db.commit()
    return student_client_for(email)


def _answers(d, single, multi, num, text):
    return {str(d["single"]): single, str(d["multi"]): multi, str(d["num"]): num, str(d["text"]): text}


def _check(c, item_id, answers):
    return c.post(f"/api/preview/items/{item_id}/check", json={"answers": answers})


CASES = {
    "all right": lambda d: _answers(d, [d["s_right"]], [d["m"][0], d["m"][2]], "3", "ada"),
    "all wrong": lambda d: _answers(d, [d["s_wrong"]], [d["m"][1]], "4", "bob"),
    "multi partial": lambda d: _answers(d, [d["s_right"]], [d["m"][0]], "3.4", "Ada"),
    "multi one right one wrong": lambda d: _answers(d, [], [d["m"][0], d["m"][1]], "2.6", " ada "),
    "multi all picked": lambda d: _answers(d, [d["s_wrong"], d["s_right"]], d["m"], "x", ""),
    "duplicate picks": lambda d: _answers(d, [d["s_right"], d["s_right"]], [d["m"][0], d["m"][0]], "3", "ada"),
}


@pytest.mark.parametrize("case", CASES)
def test_check_equals_submit(admin_client, db, student_client_for, case):
    d = _quiz(admin_client)
    student = _student(db, student_client_for, d["version"]["id"])
    answers = CASES[case](d)
    sub = student.post(f"/api/items/{d['item']['id']}/submit", json={"answers": answers})
    chk = _check(admin_client, d["item"]["id"], answers)
    assert sub.status_code == 200 and chk.status_code == 200, (sub.text, chk.text)
    assert chk.json() == {"item_id": d["item"]["id"], "score_correct": sub.json()["score_correct"],
                          "score_total": sub.json()["score_total"], "marks": sub.json()["marks"]}


def test_check_returns_marks(admin_client):
    d = _quiz(admin_client)
    r = _check(admin_client, d["item"]["id"], CASES["multi partial"](d))
    assert r.status_code == 200, r.text
    assert r.json()["marks"] == {str(d["single"]): "correct", str(d["multi"]): "partial",
                                 str(d["num"]): "correct", str(d["text"]): "correct"}


def test_check_with_an_option_no_longer_on_the_question(admin_client):
    d = _quiz(admin_client, publish=False)
    stale = d["m"][2] + 1000
    r = _check(admin_client, d["item"]["id"], _answers(d, [stale], [d["m"][0], stale], "3", "ada"))
    assert r.status_code == 200, r.text
    single = evaluate_question(q_type="single_choice", student_answer=[stale], correct_option_ids={d["s_right"]},
                               all_option_ids={d["s_wrong"], d["s_right"]}, correct_numeric=None,
                               precision=None, correct_text=None)
    multi = evaluate_question(q_type="multiple_choice", student_answer=[d["m"][0], stale],
                              correct_option_ids={d["m"][0], d["m"][2]}, all_option_ids=set(d["m"]),
                              correct_numeric=None, precision=None, correct_text=None)
    num = evaluate_question(q_type="numeric_answer", student_answer="3", correct_option_ids=set(),
                            all_option_ids=set(), correct_numeric=Decimal("3"), precision=0, correct_text=None)
    text = evaluate_question(q_type="text_answer", student_answer="ada", correct_option_ids=set(),
                             all_option_ids=set(), correct_numeric=None, precision=None, correct_text="ada")
    parts = (single, multi, num, text)
    assert r.json()["score_correct"] == sum(p[0] for p in parts)
    assert r.json()["score_total"] == sum(p[1] for p in parts)


def _refusal_pairs(d):
    full = CASES["all right"](d)
    missing = {k: v for k, v in full.items() if k != str(d["text"])}
    extra = {**full, "999999": "x"}
    return {"missing": {"answers": missing}, "extra": {"answers": extra}, "malformed": {"answers": 5},
            "no body key": {}}


@pytest.mark.parametrize("kind", ["missing", "extra", "malformed", "no body key"])
def test_check_refusals_match_submit(admin_client, db, student_client_for, kind):
    pub = _quiz(admin_client)
    student = _student(db, student_client_for, pub["version"]["id"])
    draft = _quiz(admin_client, slug="pq2", publish=False)
    sub = student.post(f"/api/items/{pub['item']['id']}/submit", json=_refusal_pairs(pub)[kind])
    chk = admin_client.post(f"/api/preview/items/{draft['item']['id']}/check", json=_refusal_pairs(draft)[kind])
    assert sub.status_code == chk.status_code and sub.status_code in (409, 422), (sub.text, chk.text)
    if kind in ("missing", "extra"):
        # the ids differ between the two quizzes; the sentence is the same
        want = {"missing": "Missing answers for questions: {%r}", "extra": "Missing answers for questions: set()"}[kind]
        assert chk.json()["detail"] == (want % str(draft["text"]) if kind == "missing" else want)
        assert sub.json()["detail"] == (want % str(pub["text"]) if kind == "missing" else want)
    else:
        strip = lambda errs: [{k: e[k] for k in ("type", "loc", "msg")} for e in errs]  # noqa: E731
        assert strip(sub.json()["detail"]) == strip(chk.json()["detail"])


def test_check_refuses_a_page_and_an_empty_quiz(admin_client, db, student_client_for):
    pub = _quiz(admin_client, slug="pq2")
    student = _student(db, student_client_for, pub["version"]["id"])
    sub = student.post(f"/api/items/{pub['page']['id']}/submit", json={"answers": {}})
    d = _quiz(admin_client, publish=False)
    r = _check(admin_client, d["page"]["id"], {})
    assert (r.status_code, r.json()) == (sub.status_code, sub.json()) == (409, {"detail": "Can only submit answers to quiz items"})
    real = student.get(f"/api/items/{pub['page']['id']}/reveal")
    seq_id = d["item"]["sequence_id"]
    empty = admin_client.post(f"/api/sequences/{seq_id}/items", json={"title": "E", "type": "quiz"}).json()
    r = _check(admin_client, empty["id"], {})
    assert r.status_code == 409 and r.json()["detail"] == "Quiz has no questions"
    r = admin_client.get(f"/api/preview/items/{d['page']['id']}/reveal")
    assert (r.status_code, r.json()) == (real.status_code, real.json()) == (409, {"detail": "Not a quiz item"})
    assert _check(admin_client, 999999, {}).status_code == 404


def test_check_works_on_draft_and_archived(admin_client):
    d = _quiz(admin_client, publish=False)
    r = _check(admin_client, d["item"]["id"], CASES["all right"](d)).json()
    assert (r["score_correct"], r["score_total"]) == (5, 5)
    assert publish_all(admin_client, d['version']['id']).status_code == 200
    assert admin_client.post(f"/api/versions/{d['version']['id']}/archive").status_code == 200
    r = _check(admin_client, d["item"]["id"], CASES["all right"](d))
    assert r.status_code == 200
    assert admin_client.get(f"/api/preview/items/{d['item']['id']}/reveal").status_code == 200


def test_check_and_reveal_write_no_rows(admin_client, db, superuser):
    d = _quiz(admin_client, publish=False, attempts=1)
    db.add(UserItemState(user_id=superuser.id, item_id=d["item"]["id"], is_covered=False, time_spent=7,
                         attempt_count=0, last_answers={"x": "old"}, last_score_correct=1, last_score_total=4))
    db.commit()

    def counts():
        st = db.query(UserItemState).filter_by(user_id=superuser.id, item_id=d["item"]["id"]).one()
        return [db.query(m).count() for m in (UserItemState, StudentEnrollment, Run)] + [
            st.is_covered, st.time_spent, st.attempt_count, st.last_answers, st.last_score_correct,
            st.last_score_total, st.last_visited_at]

    before = counts()
    for _ in range(10):
        assert _check(admin_client, d["item"]["id"], CASES["all right"](d)).status_code == 200
        assert admin_client.get(f"/api/preview/items/{d['item']['id']}/reveal").status_code == 200
    assert not db.new and not db.dirty
    db.expire_all()
    assert counts() == before


def test_reveal_matches_reveal_quiz(admin_client, db, student_client_for):
    d = _quiz(admin_client, attempts=1)
    student = _student(db, student_client_for, d["version"]["id"])
    answers = CASES["multi partial"](d)
    assert student.post(f"/api/items/{d['item']['id']}/submit", json={"answers": answers}).status_code == 200
    real = student.get(f"/api/items/{d['item']['id']}/reveal").json()
    prev = admin_client.get(f"/api/preview/items/{d['item']['id']}/reveal").json()
    assert set(prev) == {"item_id", "questions"} and prev["item_id"] == d["item"]["id"]
    assert all(q["student_answer"] is None for q in prev["questions"])
    for q in real["questions"] + prev["questions"]:
        q["student_answer"] = None
        q["correct_option_ids"] = sorted(q["correct_option_ids"])
    assert prev["questions"][0]["explanation_html"]
    assert prev["questions"] == real["questions"]


def test_reveal_needs_no_attempts(admin_client):
    d = _quiz(admin_client, publish=False)
    r = admin_client.get(f"/api/preview/items/{d['item']['id']}/reveal")
    assert r.status_code == 200
    by_id = {q["id"]: q for q in r.json()["questions"]}
    assert by_id[d["single"]]["correct_option_ids"] == [d["s_right"]]
    assert sorted(by_id[d["multi"]]["correct_option_ids"]) == sorted([d["m"][0], d["m"][2]])
    assert by_id[d["num"]]["correct_numeric"] == 3.0 and by_id[d["text"]]["correct_text"] == "ada"
    assert [q["id"] for q in r.json()["questions"]] == [d["single"], d["multi"], d["num"], d["text"]]


def test_quiz_endpoints_refuse_everyone_else(admin_client, db, client, student_client_for):
    d = _quiz(admin_client)
    other = _quiz(admin_client, slug="other")
    student = _student(db, student_client_for, d["version"]["id"])
    u = User(email="else@example.com", full_name="Else")
    db.add(u)
    db.commit()
    db.add(CourseAdmin(course_id=other["course"]["id"], user_id=u.id))
    db.commit()
    elsewhere = student_client_for("else@example.com")
    teacher = User(email="te@example.com", full_name="Teacher")
    db.add(teacher)
    run = Run(version_id=d["version"]["id"], title="R", start_date=date(2026, 1, 1), end_date=date(2026, 6, 1))
    db.add(run)
    db.flush()
    db.add(RunTeacher(run_id=run.id, user_id=teacher.id))
    db.commit()
    body = {"answers": CASES["all right"](d)}
    for c in (student, elsewhere, student_client_for("te@example.com")):
        for r in (c.post(f"/api/preview/items/{d['item']['id']}/check", json=body),
                  c.get(f"/api/preview/items/{d['item']['id']}/reveal")):
            assert r.status_code == 403 and r.json()["detail"] == "Access denied", r.text
    assert client.post(f"/api/preview/items/{d['item']['id']}/check", json=body).status_code == 401
    assert client.get(f"/api/preview/items/{d['item']['id']}/reveal").status_code == 401
    assert admin_client.post(f"/api/versions/{d['version']['id']}/disable").status_code == 200
    for c, detail in ((elsewhere, "Access denied"), (admin_client, "This version is disabled")):
        r = c.get(f"/api/preview/items/{d['item']['id']}/reveal")
        assert r.status_code == 403 and r.json()["detail"] == detail
        r = c.post(f"/api/preview/items/{d['item']['id']}/check", json=body)
        assert r.status_code == 403 and r.json()["detail"] == detail


def test_course_admin_checks_and_reveals(admin_client, db, student_client_for):
    d = _quiz(admin_client, publish=False)
    u = User(email="ca@example.com", full_name="CA")
    db.add(u)
    db.commit()
    db.add(CourseAdmin(course_id=d["course"]["id"], user_id=u.id))
    db.commit()
    ca = student_client_for("ca@example.com")
    r = _check(ca, d["item"]["id"], CASES["all right"](d))
    assert r.status_code == 200 and (r.json()["score_correct"], r.json()["score_total"]) == (5, 5)
    r = ca.get(f"/api/preview/items/{d['item']['id']}/reveal")
    assert r.status_code == 200 and len(r.json()["questions"]) == 4
