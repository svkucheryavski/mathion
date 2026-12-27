from mathion.models_auth import StudentEnrollment, User
from tests.publishing import publish_all


def _setup_quiz(admin_client, db):
    """Create a published course with a quiz: 1 single-choice + 1 numeric question."""
    from mathion.auth import request_pin, verify_pin

    course = admin_client.post("/api/courses", json={"slug": "quiz-course", "name": "Quiz", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={
        "title": "Quiz", "type": "quiz",
    }).json()

    # Single choice question with 2 options
    q1 = admin_client.post(f"/api/items/{item['id']}/questions", json={
        "text_md": "What is 2+2?", "type": "single_choice",
    }).json()
    opt_a = admin_client.post(f"/api/questions/{q1['id']}/options", json={"text": "3", "is_correct": False}).json()
    opt_b = admin_client.post(f"/api/questions/{q1['id']}/options", json={"text": "4", "is_correct": True}).json()

    # Numeric question
    q2 = admin_client.post(f"/api/items/{item['id']}/questions", json={
        "text_md": "sqrt(9)?", "type": "numeric_answer", "correct_numeric": 3.0, "precision": 0,
    }).json()

    publish_all(admin_client, version['id'])

    # Create student and enroll
    student = User(email="quizstudent@example.com", full_name="Quiz Student")
    db.add(student)
    db.commit()
    enrollment = StudentEnrollment(user_id=student.id, version_id=version["id"], is_active=True)
    db.add(enrollment)
    db.commit()
    raw_pin = request_pin(db, student.email)
    token = verify_pin(db, student.email, raw_pin, duration_days=7)
    db.refresh(student)

    return {
        "version": version, "item": item,
        "q1": q1, "opt_a": opt_a, "opt_b": opt_b,
        "q2": q2, "student": student, "token": token,
    }


def _setup_multi_choice_quiz(admin_client, db, *, slug, email):
    """Create a published course with a quiz containing one multiple_choice question.

    Four options where indices 0 and 2 are correct. Returns dict with
    `version`, `item`, `q`, `options` (list of 4), `student`, `token`.
    """
    from mathion.auth import request_pin, verify_pin

    course = admin_client.post("/api/courses", json={"slug": slug, "name": slug.upper(), "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={
        "title": "Q", "type": "quiz",
    }).json()

    q = admin_client.post(f"/api/items/{item['id']}/questions", json={
        "text_md": "pick 2", "type": "multiple_choice",
    }).json()
    o1 = admin_client.post(f"/api/questions/{q['id']}/options", json={"text": "a", "is_correct": True}).json()
    o2 = admin_client.post(f"/api/questions/{q['id']}/options", json={"text": "b", "is_correct": False}).json()
    o3 = admin_client.post(f"/api/questions/{q['id']}/options", json={"text": "c", "is_correct": True}).json()
    o4 = admin_client.post(f"/api/questions/{q['id']}/options", json={"text": "d", "is_correct": False}).json()

    publish_all(admin_client, version['id'])

    student = User(email=email, full_name=f"{slug.upper()} Student")
    db.add(student)
    db.commit()
    db.add(StudentEnrollment(user_id=student.id, version_id=version["id"], is_active=True))
    db.commit()
    raw_pin = request_pin(db, student.email)
    token = verify_pin(db, student.email, raw_pin, duration_days=7)
    db.refresh(student)

    return {
        "version": version, "item": item,
        "q": q, "options": [o1, o2, o3, o4],
        "student": student, "token": token,
    }


def _make_student_client(db, token):
    """Create a TestClient with student auth. Context manager for safe cleanup."""
    from contextlib import contextmanager
    from fastapi.testclient import TestClient
    from mathion.main import app
    from mathion.database import get_db

    @contextmanager
    def _ctx():
        saved = dict(app.dependency_overrides)
        def override():
            try:
                yield db
            finally:
                pass
        app.dependency_overrides[get_db] = override
        sc = TestClient(app)
        sc.cookies.set("session_token", token)
        try:
            yield sc
        finally:
            app.dependency_overrides.clear()
            app.dependency_overrides.update(saved)

    return _ctx()


def test_submit_quiz_all_correct(admin_client, db):
    data = _setup_quiz(admin_client, db)
    with _make_student_client(db, data["token"]) as sc:
        response = sc.post(f"/api/items/{data['item']['id']}/submit", json={
            "answers": {
                str(data["q1"]["id"]): [data["opt_b"]["id"]],
                str(data["q2"]["id"]): "3.0",
            }
        }, headers={"X-Requested-With": "mathion"})
        assert response.status_code == 200
        result = response.json()
        assert result["score_correct"] == 2
        assert result["score_total"] == 2
        assert result["attempt_count"] == 1
        assert result["can_retry"] is True


def test_submit_quiz_partial_correct(admin_client, db):
    data = _setup_quiz(admin_client, db)
    with _make_student_client(db, data["token"]) as sc:
        response = sc.post(f"/api/items/{data['item']['id']}/submit", json={
            "answers": {
                str(data["q1"]["id"]): [data["opt_a"]["id"]],  # wrong
                str(data["q2"]["id"]): "3.0",  # correct
            }
        }, headers={"X-Requested-With": "mathion"})
        assert response.status_code == 200
        result = response.json()
        assert result["score_correct"] == 1
        assert result["score_total"] == 2


def test_submit_quiz_max_attempts_reached(admin_client, db):
    data = _setup_quiz(admin_client, db)
    answers = {
        str(data["q1"]["id"]): [data["opt_b"]["id"]],
        str(data["q2"]["id"]): "3.0",
    }
    with _make_student_client(db, data["token"]) as sc:
        # Submit 3 times (default max_quiz_attempts is 3)
        for value in ("3.0", "3", "3.00"):                # each attempt changes an answer
            response = sc.post(f"/api/items/{data['item']['id']}/submit",
                               json={"answers": {**answers, str(data["q2"]["id"]): value}},
                               headers={"X-Requested-With": "mathion"})
            assert response.status_code == 200

        # 4th attempt should be rejected
        response = sc.post(f"/api/items/{data['item']['id']}/submit",
                           json={"answers": answers},
                           headers={"X-Requested-With": "mathion"})
        assert response.status_code == 409
        # Exact: the student's QuizItem reads this text to tell the attempts
        # 409 from the endpoint's other 409s (VR-B).
        assert response.json()["detail"] == "Max attempts reached"


def test_submit_quiz_not_enrolled(auth_client):
    response = auth_client.post("/api/items/999/submit", json={"answers": {}})
    assert response.status_code in (403, 404)


def test_submit_quiz_missing_question(admin_client, db):
    """Submitting without answering all questions should fail."""
    data = _setup_quiz(admin_client, db)
    with _make_student_client(db, data["token"]) as sc:
        response = sc.post(f"/api/items/{data['item']['id']}/submit", json={
            "answers": {
                str(data["q1"]["id"]): [data["opt_b"]["id"]],
                # q2 missing
            }
        }, headers={"X-Requested-With": "mathion"})
        assert response.status_code == 422


def test_submit_non_quiz_item_rejected(admin_client, db):
    """Cannot submit answers to a non-quiz item."""
    from mathion.auth import request_pin, verify_pin
    course = admin_client.post("/api/courses", json={"slug": "c2", "name": "C", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={
        "title": "Page", "type": "static_page", "content_md": "# Hi",
    }).json()
    publish_all(admin_client, version['id'])
    student = User(email="qs2@example.com", full_name="S")
    db.add(student)
    db.commit()
    enrollment = StudentEnrollment(user_id=student.id, version_id=version["id"], is_active=True)
    db.add(enrollment)
    db.commit()
    raw_pin = request_pin(db, student.email)
    token = verify_pin(db, student.email, raw_pin, duration_days=7)

    with _make_student_client(db, token) as sc:
        response = sc.post(f"/api/items/{item['id']}/submit", json={"answers": {}},
                           headers={"X-Requested-With": "mathion"})
        assert response.status_code == 409


def test_reveal_after_max_attempts(admin_client, db):
    data = _setup_quiz(admin_client, db)
    answers = {
        str(data["q1"]["id"]): [data["opt_b"]["id"]],
        str(data["q2"]["id"]): "3.0",
    }
    with _make_student_client(db, data["token"]) as sc:
        for value in ("3.0", "3", "3.00"):                # each attempt changes an answer
            assert sc.post(f"/api/items/{data['item']['id']}/submit",
                           json={"answers": {**answers, str(data["q2"]["id"]): value}},
                           headers={"X-Requested-With": "mathion"}).status_code == 200

        response = sc.get(f"/api/items/{data['item']['id']}/reveal")
        assert response.status_code == 200
        reveal = response.json()
        assert len(reveal["questions"]) == 2

        # Single choice question should show correct option
        q1_reveal = [q for q in reveal["questions"] if q["id"] == data["q1"]["id"]][0]
        assert data["opt_b"]["id"] in q1_reveal["correct_option_ids"]

        # Numeric question should show correct value
        q2_reveal = [q for q in reveal["questions"] if q["id"] == data["q2"]["id"]][0]
        assert q2_reveal["correct_numeric"] == 3.0


def test_reveal_before_max_attempts_blocked(admin_client, db):
    data = _setup_quiz(admin_client, db)
    answers = {
        str(data["q1"]["id"]): [data["opt_b"]["id"]],
        str(data["q2"]["id"]): "3.0",
    }
    with _make_student_client(db, data["token"]) as sc:
        # Only 1 attempt (max is 3)
        sc.post(f"/api/items/{data['item']['id']}/submit",
                json={"answers": answers},
                headers={"X-Requested-With": "mathion"})

        response = sc.get(f"/api/items/{data['item']['id']}/reveal")
        assert response.status_code == 403


def test_reveal_without_any_attempt_blocked(admin_client, db):
    data = _setup_quiz(admin_client, db)
    with _make_student_client(db, data["token"]) as sc:
        response = sc.get(f"/api/items/{data['item']['id']}/reveal")
        assert response.status_code == 403


def test_submit_disabled_version_blocked(admin_client, db):
    """Cannot submit quiz on a disabled version."""
    data = _setup_quiz(admin_client, db)
    admin_client.post(f"/api/versions/{data['version']['id']}/disable")

    with _make_student_client(db, data["token"]) as sc:
        response = sc.post(f"/api/items/{data['item']['id']}/submit", json={
            "answers": {
                str(data["q1"]["id"]): [data["opt_b"]["id"]],
                str(data["q2"]["id"]): "3.0",
            }
        }, headers={"X-Requested-With": "mathion"})
        assert response.status_code == 403


def test_submit_response_no_answer_leak(admin_client, db):
    """Submit response must not contain correct answers."""
    data = _setup_quiz(admin_client, db)
    with _make_student_client(db, data["token"]) as sc:
        response = sc.post(f"/api/items/{data['item']['id']}/submit", json={
            "answers": {
                str(data["q1"]["id"]): [data["opt_b"]["id"]],
                str(data["q2"]["id"]): "3.0",
            }
        }, headers={"X-Requested-With": "mathion"})
        result = response.json()
        assert "correct_option_ids" not in result
        assert "correct_numeric" not in result
        assert "correct_text" not in result


def test_reveal_includes_student_answer_and_explanation(admin_client, db):
    """Reveal response includes student's answers and explanation_html."""
    data = _setup_quiz(admin_client, db)
    answers = {
        str(data["q1"]["id"]): [data["opt_b"]["id"]],
        str(data["q2"]["id"]): "3.0",
    }
    with _make_student_client(db, data["token"]) as sc:
        for value in ("3.0", "3", "3.00"):                # each attempt changes an answer
            assert sc.post(f"/api/items/{data['item']['id']}/submit",
                           json={"answers": {**answers, str(data["q2"]["id"]): value}},
                           headers={"X-Requested-With": "mathion"}).status_code == 200

        reveal = sc.get(f"/api/items/{data['item']['id']}/reveal").json()
        q1_reveal = [q for q in reveal["questions"] if q["id"] == data["q1"]["id"]][0]
        # student_answer should be included
        assert q1_reveal["student_answer"] == [data["opt_b"]["id"]]
        # explanation_html may be None but must be present in response
        assert "explanation_html" in q1_reveal


def test_submit_quiz_inactive_enrollment_blocked(admin_client, db):
    """Deactivated student cannot submit quiz answers."""
    from sqlalchemy import select
    data = _setup_quiz(admin_client, db)
    # Deactivate the enrollment
    enrollment = db.execute(
        select(StudentEnrollment).where(
            StudentEnrollment.user_id == data["student"].id,
            StudentEnrollment.version_id == data["version"]["id"],
        )
    ).scalar_one()
    enrollment.is_active = False
    db.commit()

    with _make_student_client(db, data["token"]) as sc:
        response = sc.post(f"/api/items/{data['item']['id']}/submit", json={
            "answers": {
                str(data["q1"]["id"]): [data["opt_b"]["id"]],
                str(data["q2"]["id"]): "3.0",
            }
        }, headers={"X-Requested-With": "mathion"})
        assert response.status_code == 403


def test_submit_quiz_multi_choice_partial_credit(admin_client, db):
    """1 of 2 correct picks → score_correct=1, score_total=2."""
    ctx = _setup_multi_choice_quiz(admin_client, db, slug="mc", email="mc@example.com")
    with _make_student_client(db, ctx["token"]) as sc:
        r = sc.post(
            f"/api/items/{ctx['item']['id']}/submit",
            json={"answers": {str(ctx["q"]["id"]): [ctx["options"][0]["id"]]}},
            headers={"X-Requested-With": "mathion"},
        )
        assert r.status_code == 200, r.json()
        body = r.json()
        assert body["score_correct"] == 1
        assert body["score_total"] == 2


def test_submit_quiz_multi_choice_select_all_zero(admin_client, db):
    """Select-all exploit blocked: max(0, 2-2)=0/2."""
    ctx = _setup_multi_choice_quiz(admin_client, db, slug="ex", email="ex@example.com")
    with _make_student_client(db, ctx["token"]) as sc:
        all_opt_ids = [o["id"] for o in ctx["options"]]
        r = sc.post(
            f"/api/items/{ctx['item']['id']}/submit",
            json={"answers": {str(ctx["q"]["id"]): all_opt_ids}},
            headers={"X-Requested-With": "mathion"},
        )
        assert r.status_code == 200, r.json()
        body = r.json()
        assert body["score_correct"] == 0
        assert body["score_total"] == 2


def test_submit_quiz_multi_choice_one_right_one_wrong_zero(admin_client, db):
    """Strict subtraction at boundary: 1 right pick + 1 wrong pick → max(0, 1-1)=0/2."""
    ctx = _setup_multi_choice_quiz(admin_client, db, slug="bd", email="bd@example.com")
    with _make_student_client(db, ctx["token"]) as sc:
        # options[0] is correct, options[1] is wrong
        r = sc.post(
            f"/api/items/{ctx['item']['id']}/submit",
            json={"answers": {str(ctx["q"]["id"]): [ctx["options"][0]["id"], ctx["options"][1]["id"]]}},
            headers={"X-Requested-With": "mathion"},
        )
        assert r.status_code == 200, r.json()
        body = r.json()
        assert body["score_correct"] == 0
        assert body["score_total"] == 2


def test_submit_quiz_nan_numeric_is_marked_wrong(admin_client, db):
    s = _setup_quiz(admin_client, db)
    with _make_student_client(db, s["token"]) as sc:
        r = sc.post(f"/api/items/{s['item']['id']}/submit",
                    json={"answers": {str(s["q1"]["id"]): [s["opt_b"]["id"]], str(s["q2"]["id"]): "nan"}},
                    headers={"X-Requested-With": "mathion"})
        assert r.status_code == 200, r.text
        assert (r.json()["score_correct"], r.json()["score_total"], r.json()["attempt_count"]) == (1, 2, 1)


# --- marks per question --------------------------------------------------------

H = {"X-Requested-With": "mathion"}


def _wrong_then_right(data):
    return {str(data["q1"]["id"]): [data["opt_a"]["id"]], str(data["q2"]["id"]): "3.0"}


def test_submit_returns_marks(admin_client, db):
    data = _setup_quiz(admin_client, db)
    with _make_student_client(db, data["token"]) as sc:
        r = sc.post(f"/api/items/{data['item']['id']}/submit", json={"answers": _wrong_then_right(data)}, headers=H)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["marks"] == {str(data["q1"]["id"]): "incorrect", str(data["q2"]["id"]): "correct"}
    assert set(body) == {"item_id", "attempt_count", "max_attempts", "score_correct", "score_total", "can_retry", "marks"}


def test_submit_multi_choice_partial_mark(admin_client, db):
    ctx = _setup_multi_choice_quiz(admin_client, db, slug="mk", email="mk@example.com")
    with _make_student_client(db, ctx["token"]) as sc:
        r = sc.post(f"/api/items/{ctx['item']['id']}/submit",
                    json={"answers": {str(ctx["q"]["id"]): [ctx["options"][0]["id"]]}}, headers=H)
    assert r.json()["marks"] == {str(ctx["q"]["id"]): "partial"}


def test_marks_in_state_and_reveal(admin_client, db):
    data = _setup_quiz(admin_client, db)
    marks = {str(data["q1"]["id"]): "incorrect", str(data["q2"]["id"]): "correct"}
    with _make_student_client(db, data["token"]) as sc:
        first = _wrong_then_right(data)
        for answers in (first, {**first, str(data["q2"]["id"]): "3"}, first):
            assert sc.post(f"/api/items/{data['item']['id']}/submit", json={"answers": answers}, headers=H).status_code == 200
        state = sc.get(f"/api/versions/{data['version']['id']}/state").json()
        assert state["items"][str(data["item"]["id"])]["last_marks"] == marks
        reveal = sc.get(f"/api/items/{data['item']['id']}/reveal").json()
        assert reveal["marks"] == marks


def test_marks_match_score_after_author_edit(admin_client, db):
    from mathion.models import AnswerOption
    data = _setup_quiz(admin_client, db)
    with _make_student_client(db, data["token"]) as sc:
        sc.post(f"/api/items/{data['item']['id']}/submit", json={"answers": _wrong_then_right(data)}, headers=H)
        for opt, ok in ((data["opt_a"], True), (data["opt_b"], False)):    # the author fixes the key
            db.get(AnswerOption, opt["id"]).is_correct = ok
        db.commit()
        item = sc.get(f"/api/versions/{data['version']['id']}/state").json()["items"][str(data["item"]["id"])]
    assert item["last_score"] == {"correct": 1, "total": 2}
    assert item["last_marks"] == {str(data["q1"]["id"]): "incorrect", str(data["q2"]["id"]): "correct"}


def test_reveal_legacy_list_answers(admin_client, db):
    from mathion.models_auth import UserItemState
    data = _setup_quiz(admin_client, db)
    db.add(UserItemState(user_id=data["student"].id, item_id=data["item"]["id"], is_covered=True, attempt_count=3,
                         last_answers=[{"q": 1, "a": "x"}], last_score_correct=1, last_score_total=2,
                         last_marks={"1": "correct"}))
    db.commit()
    with _make_student_client(db, data["token"]) as sc:
        r = sc.get(f"/api/items/{data['item']['id']}/reveal")
    assert r.status_code == 200, r.text
    assert [q["student_answer"] for q in r.json()["questions"]] == [None, None]
    assert r.json()["marks"] is None
