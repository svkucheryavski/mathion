"""Teachers see published blocks only (block publishing B6)."""
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from mathion.api.submission_files import build_submission_filename
from mathion.models import Block, Item, Sequence, Submission
from mathion.models_auth import UserItemState
from tests.publishing import add_block


def _hidden(w, db):
    """An unpublished block in the runs' version, and its sequence."""
    b = add_block(w.main_client, w.version.id, "Hidden")
    return b, db.scalar(select(Sequence.id).where(Sequence.block_id == b))


def test_blocks_list_filtered_for_teacher(run_world, db):
    w = run_world
    hidden, _ = _hidden(w, db)
    teacher = w.a.teacher_client.get(f"/api/versions/{w.version.id}/blocks").json()
    main = w.main_client.get(f"/api/versions/{w.version.id}/blocks").json()
    assert [b["id"] for b in teacher] == [w.a.block_id]
    assert [b["id"] for b in main] == [w.a.block_id, hidden]
    assert teacher[0]["published_at"] is not None and main[1]["published_at"] is None


def test_dashboard_progress_published_only(run_world, db):
    w = run_world
    _, seq = _hidden(w, db)
    page = db.scalar(select(Item.id).where(Item.sequence_id == seq))
    db.add(UserItemState(user_id=w.a.student_id, item_id=page, is_covered=True, time_spent=1))
    db.commit()
    body = w.a.teacher_client.get(f"/api/runs/{w.a.run_id}/dashboard/progress").json()
    assert [s["sequence_id"] for s in body["sequences"]] == [w.a.sequence_id]
    assert [c["sequence_id"] for c in body["students"][0]["coverage"]] == [w.a.sequence_id]


def test_dashboard_drilldown_unpublished_404(run_world, db):
    w = run_world
    _, seq = _hidden(w, db)
    for client in (w.a.teacher_client, w.main_client):
        r = client.get(f"/api/runs/{w.a.run_id}/students/{w.a.student_id}/sequences/{seq}/items")
        assert (r.status_code, r.json()["detail"]) == (404, "Resource not found")


def test_mini_project_for_unpublished_refused(run_world, db):
    w = run_world
    hidden, _ = _hidden(w, db)
    r = w.main_client.post(f"/api/runs/{w.a.run_id}/mini-projects", json={"block_id": hidden, "assignment_md": "x"})
    assert (r.status_code, r.json()["detail"]) == (409, "Mini-projects can only be made for published blocks.")


def test_mini_project_title_uses_stored_order(run_world, db):
    w = run_world
    gap = add_block(w.main_client, w.version.id, "Gap")
    row = db.get(Block, gap)
    row.order, row.published_at = 3, datetime.now(timezone.utc)      # upgraded data: orders 1 and 3
    db.commit()
    new = add_block(w.main_client, w.version.id, "New")
    assert w.main_client.post(f"/api/blocks/{new}/publish").status_code == 200
    now = datetime.now(timezone.utc)
    mp = w.main_client.post(f"/api/runs/{w.a.run_id}/mini-projects", json={
        "block_id": new, "assignment_md": "x",
        "hard_deadline": (now + timedelta(days=9)).isoformat(),
        "resubmission_deadline": (now + timedelta(days=19)).isoformat()})
    assert mp.status_code == 201, mp.text
    assert mp.json()["title"] == "Mini project for Block 4"
    assert w.main_client.post(f"/api/mini-projects/{mp.json()['id']}/publish").status_code == 200
    r = w.a.student_client.post(f"/api/mini-projects/{mp.json()['id']}/submissions",
                                data={"group_id": w.a.group_id}, files={"file": ("r.pdf", b"%PDF-1.4\nx", "application/pdf")})
    assert r.status_code == 201, r.text
    path = db.scalar(select(Submission.file_path).where(Submission.mini_project_id == mp.json()["id"]))
    assert path == build_submission_filename(4, "Group A", 1) != build_submission_filename(3, "Group A", 1)


def test_teacher_version_list_counts_published_only(run_world, db):
    w = run_world
    _hidden(w, db)
    rows = w.a.teacher_client.get(f"/api/courses/{w.course.id}/versions").json()
    assert [(r["id"], r["block_count"], r["published_block_count"]) for r in rows] == [(w.version.id, 1, 1)]
    main = {r["id"]: r["block_count"] for r in w.main_client.get(f"/api/courses/{w.course.id}/versions").json()}
    assert main[w.version.id] == 2


def test_dashboard_loaders_skip_unpublished(run_world, db):
    from mathion.api.dashboard import _load_quiz_max_per_sequence, _load_student_aggregates
    w = run_world
    hidden, seq = _hidden(w, db)
    quiz = w.main_client.post(f"/api/sequences/{seq}/items", json={"title": "Q", "type": "quiz"})
    assert quiz.status_code == 201, quiz.text
    q = w.main_client.post(f"/api/items/{quiz.json()['id']}/questions", json={
        "text_md": "Q?", "type": "numeric_answer", "correct_numeric": "1", "precision": 2})
    assert q.status_code == 201, q.text
    assert seq not in _load_quiz_max_per_sequence(db, w.version.id)
    assert {r["sequence_id"] for r in _load_student_aggregates(db, w.a.run_id, w.version.id)} == {w.a.sequence_id}
    assert w.main_client.post(f"/api/blocks/{hidden}/publish").status_code == 200   # the control: now counted
    assert seq in _load_quiz_max_per_sequence(db, w.version.id)
    assert seq in {r["sequence_id"] for r in _load_student_aggregates(db, w.a.run_id, w.version.id)}
