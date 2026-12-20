"""Students see published blocks only (block publishing B5)."""
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from mathion.models import Item, MiniProject, Sequence
from mathion.models_auth import StudentEnrollment, UserItemState
from tests.publishing import add_block

NOT_FOUND = (404, "Item not found")


def _world(w, db, make_user, student_client_for):
    """Block 1 published (a page), block 2 not (a page and a quiz); an enrolled student."""
    c = w.main_client
    v = c.post(f"/api/courses/{w.course.id}/versions", json={"label": "S", "info_md": ""}).json()["id"]
    b1, b2 = add_block(c, v, "One"), add_block(c, v, "Two")
    seq2 = db.scalar(select(Sequence.id).where(Sequence.block_id == b2))
    quiz = c.post(f"/api/sequences/{seq2}/items", json={"title": "Q", "type": "quiz"}).json()["id"]
    q = c.post(f"/api/items/{quiz}/questions", json={"text_md": "Q?", "type": "numeric_answer",
                                                     "correct_numeric": "1", "precision": 2}).json()["id"]
    assert c.post(f"/api/blocks/{b1}/publish").status_code == 200
    page1 = db.scalar(select(Item.id).join(Sequence).where(Sequence.block_id == b1))
    page2 = db.scalar(select(Item.id).where(Item.sequence_id == seq2, Item.type == "static_page"))
    student = make_user()
    db.add(StudentEnrollment(user_id=student.id, version_id=v, is_active=True))
    db.commit()
    return dict(v=v, b1=b1, b2=b2, page1=page1, page2=page2, quiz=quiz, q=q, student=student,
                sc=student_client_for(student.email))


def _row(db, user_id, item_id, covered=False):
    db.add(UserItemState(user_id=user_id, item_id=item_id, is_covered=covered, time_spent=1))
    db.commit()


@pytest.mark.parametrize("who", ["student", "main_admin", "superuser"])
@pytest.mark.parametrize("archived", [False, True])
def test_content_hides_unpublished(co_admin_course, db, make_user, student_client_for, admin_client, archived, who):
    w = co_admin_course
    t = _world(w, db, make_user, student_client_for)
    if archived:
        assert w.main_client.post(f"/api/versions/{t['v']}/archive").status_code == 200
    client = {"student": t["sc"], "main_admin": w.main_client, "superuser": admin_client}[who]
    body = client.get(f"/api/versions/{t['v']}/content").json()
    assert [b["id"] for b in body["blocks"]] == [t["b1"]]
    assert body["blocks"][0]["published_at"] is not None


def test_preview_shows_all_with_times(co_admin_course, db, make_user, student_client_for):
    w = co_admin_course
    t = _world(w, db, make_user, student_client_for)
    blocks = w.main_client.get(f"/api/preview/versions/{t['v']}/content").json()["blocks"]
    assert [b["id"] for b in blocks] == [t["b1"], t["b2"]]
    assert blocks[0]["published_at"] is not None and blocks[1]["published_at"] is None


@pytest.mark.parametrize("who", ["student", "main_admin", "superuser"])
def test_track_submit_reveal_404(co_admin_course, db, make_user, student_client_for, admin_client, who):
    from mathion.models_auth import User
    w = co_admin_course
    t = _world(w, db, make_user, student_client_for)
    client, user_id = {
        "student": (t["sc"], t["student"].id),
        "main_admin": (w.main_client, w.main.id),
        "superuser": (admin_client, db.scalar(select(User.id).where(User.email == "admin@example.com"))),
    }[who]
    _row(db, user_id, t["page2"])                      # a row left from before an unpublish
    _row(db, user_id, t["quiz"])
    answers = []
    for r in (client.post(f"/api/items/{t['page2']}/track", json={"time_spent": 5}),
              client.post(f"/api/items/{t['quiz']}/submit", json={"answers": {str(t["q"]): "1"}}),
              client.get(f"/api/items/{t['quiz']}/reveal")):
        answers.append((r.status_code, r.json().get("detail")))
    assert answers == [NOT_FOUND] * 3
    db.expire_all()
    assert db.scalar(select(UserItemState.time_spent).where(
        UserItemState.user_id == user_id, UserItemState.item_id == t["page2"])) == 1


def test_state_lists_published_items_only(co_admin_course, db, make_user, student_client_for):
    t = _world(co_admin_course, db, make_user, student_client_for)
    _row(db, t["student"].id, t["page1"])
    _row(db, t["student"].id, t["page2"])
    items = t["sc"].get(f"/api/versions/{t['v']}/state").json()["items"]
    assert set(items) == {str(t["page1"])}


def test_my_courses_totals_published_only(co_admin_course, db, make_user, student_client_for):
    w = co_admin_course
    t = _world(w, db, make_user, student_client_for)
    _row(db, t["student"].id, t["page1"], covered=True)
    _row(db, t["student"].id, t["page2"], covered=True)
    rows = [r for r in t["sc"].get("/api/my-courses").json() if r["version_id"] == t["v"]]
    assert [(r["total_items"], r["covered_items"]) for r in rows] == [(1, 1)]


def test_mini_project_routes_same_answer(run_world):
    w = run_world
    hidden = add_block(w.main_client, w.version.id, "Hidden")
    slug = w.main_client.get(f"/api/versions/{w.version.id}/blocks").json()[-1]["slug"]
    assert w.main_client.get(f"/api/versions/{w.version.id}/blocks").json()[-1]["id"] == hidden
    sc = w.a.student_client
    real = sc.get(f"/api/courses/{w.course.slug}/blocks/{slug}/mini-project")
    made_up = sc.get(f"/api/courses/{w.course.slug}/blocks/no-such-block/mini-project")
    assert (real.status_code, real.json()) == (made_up.status_code, made_up.json())


def test_mini_project_list_skips_unpublished(run_world, db):
    w = run_world
    hidden = add_block(w.main_client, w.version.id, "Hidden")
    now = datetime.now(timezone.utc)
    db.add(MiniProject(run_id=w.a.run_id, block_id=hidden, assignment_md="x", assignment_html="<p>x</p>",
                       hard_deadline=now + timedelta(days=9), resubmission_deadline=now + timedelta(days=19),
                       is_published=True))                 # only old data can hold one
    db.commit()
    rows = w.a.student_client.get(f"/api/courses/{w.course.slug}/mini-projects").json()
    assert [r["mp_id"] for r in rows] == [w.a.mp_id]


def test_track_across_publish(co_admin_course, db, make_user, student_client_for):
    w = co_admin_course
    t = _world(w, db, make_user, student_client_for)
    track = lambda: t["sc"].post(f"/api/items/{t['page1']}/track", json={"time_spent": 5})  # noqa: E731
    assert track().status_code == 200
    assert w.main_client.post(f"/api/blocks/{t['b2']}/publish").status_code == 200
    assert track().status_code == 200
    blocks = t["sc"].get(f"/api/versions/{t['v']}/content").json()["blocks"]
    assert [b["id"] for b in blocks] == [t["b1"], t["b2"]]


def test_no_new_submission_on_an_unpublished_block(run_world, db):
    w = run_world
    hidden = add_block(w.main_client, w.version.id, "Hidden")
    now = datetime.now(timezone.utc)
    mp = MiniProject(run_id=w.a.run_id, block_id=hidden, assignment_md="x", assignment_html="<p>x</p>",
                     hard_deadline=now + timedelta(days=9), resubmission_deadline=now + timedelta(days=19),
                     is_published=True)                    # only old data can hold one
    db.add(mp)
    db.commit()
    r = w.a.student_client.post(f"/api/mini-projects/{mp.id}/submissions",
                                data={"group_id": w.a.group_id}, files={"file": ("r.pdf", b"%PDF-1.4\nx", "application/pdf")})
    assert (r.status_code, r.json()["detail"]) == (403, "Mini-project not visible")
    db.expire_all()
    from mathion.models import Submission
    assert db.scalar(select(Submission.id).where(Submission.mini_project_id == mp.id)) is None
