"""Past runs and left versions: who may read what (design, sections 4a to 7), and the Past courses list."""
import os
from datetime import datetime, timedelta, timezone

import pytest

from mathion.api.assets import _asset_dir
from mathion.models import Asset, AssetReference, Block, Course, CourseAdmin, Group, MiniProject, RunStudent, RunTeacher
from mathion.models_auth import StudentEnrollment, User
from tests.test_current_run import COMING, GOING, LAST_YEAR, LONG_AGO, days
from tests.test_progress_per_run import Site

WHO = ["current", "past", "left", "stranger"]


class Courses(Site):
    """Site plus a file in every version and calls that name a past run."""

    def version(self, disabled=False):
        v = super().version(disabled)
        v.max_quiz_attempts = 2
        block = self.db.query(Block).filter_by(version_id=v.id).one()
        asset = Asset(version_id=v.id, filename="a.png", file_size=1, mime_type="image/png")
        self.db.add(asset)
        self.db.flush()
        self.db.add(AssetReference(asset_id=asset.id, block_id=block.id))
        os.makedirs(_asset_dir(v.id), exist_ok=True)
        with open(os.path.join(_asset_dir(v.id), "a.png"), "wb") as f:
            f.write(b"x")
        return v

    def get(self, url, past_run=None, client=None):
        return (client or self.client).get(url, params={} if past_run is None else {"past_run": past_run.id})

    def read(self, version, past_run=None, client=None):
        return self.get(f"/api/versions/{version.id}/state", past_run, client)

    def answers(self, version, past_run=None, client=None):
        return self.get(f"/api/items/{self.quiz[version.id]}/reveal", past_run, client)

    def finish(self, version, run, tries=2):
        """Covers the page and uses `tries` of the two attempts, in the student's current run."""
        assert self.track(version, run_id=run.id).status_code == 200
        for answer in ("2", "1")[:tries]:
            assert self.submit(answer, version, run_id=run.id).status_code == 200

    def cards(self, client=None):
        r = (client or self.client).get("/api/my-past-courses")
        assert r.status_code == 200, r.text
        return r.json()

    def card(self, kind, id, slug="c", client=None):
        return (client or self.client).get(f"/api/courses/{slug}/past/{kind}/{id}")


@pytest.fixture
def s(db, client, student_client_for):
    return Courses(db, student_client_for)


def _as(s, who, when=LAST_YEAR):
    """The student worked in a run of v1, then became `who` for it; returns (run, the past_run to name)."""
    run = s.join(s.v1, when)
    if who == "stranger":
        s.leave(run)
        s.db.query(StudentEnrollment).delete()
        s.db.commit()
        return run, None
    s.finish(s.v1, run)
    if who == "past":
        s.join(s.v2, days(-90, -50))
        return run, run
    if who == "left":
        s.leave(run)
    return run, None


# --- content, progress, files, correct answers -----------------------------------

@pytest.mark.parametrize("disabled", [False, True], ids=["open", "disabled"])
@pytest.mark.parametrize("who", WHO)
def test_what_each_student_reads(s, who, disabled):
    run, past = _as(s, who)
    s.v1.is_disabled = disabled
    s.db.commit()
    reads = {
        "content": s.get(f"/api/versions/{s.v1.id}/content"), "state": s.read(s.v1, past),
        "file": s.get(f"/assets/{s.v1.id}/a.png"), "reveal": s.answers(s.v1, past)}
    if who == "stranger" or disabled:
        assert {k: r.status_code in (403, 404) for k, r in reads.items()} == dict.fromkeys(reads, True)
        return
    assert {k: r.status_code for k, r in reads.items()} == dict.fromkeys(reads, 200)
    state = reads["state"].json()
    page, quiz = (state["items"][str(i[s.v1.id])] for i in (s.page, s.quiz))
    assert (state["run_id"], page["is_covered"], quiz["attempt_count"]) == (run.id, True, 2)
    assert quiz["last_answers"] == {str(s.question[s.v1.id]): "1"}
    assert (reads["reveal"].json()["run_id"], reads["reveal"].json()["questions"][0]["correct_numeric"]) == (run.id, 1.0)


@pytest.mark.parametrize("who", ["current", "past", "left"])
def test_an_unpublished_block_stays_hidden(s, who):
    run, past = _as(s, who)
    s.db.query(Block).filter_by(version_id=s.v1.id).one().published_at = None
    s.db.commit()
    assert s.read(s.v1, past).json()["items"] == {}
    assert s.answers(s.v1, past).status_code == 404
    assert s.get(f"/assets/{s.v1.id}/a.png").status_code == 404


def test_a_file_nothing_uses_stays_hidden(s):
    _as(s, "left")
    asset = Asset(version_id=s.v1.id, filename="draft.png", file_size=1, mime_type="image/png")
    s.db.add(asset)
    s.db.commit()
    with open(os.path.join(_asset_dir(s.v1.id), "draft.png"), "wb") as f:
        f.write(b"x")
    assert s.get(f"/assets/{s.v1.id}/draft.png").status_code == 404
    s.db.add(AssetReference(asset_id=asset.id, block_id=s.db.query(Block).filter_by(version_id=s.v1.id).one().id))
    s.db.commit()
    assert s.get(f"/assets/{s.v1.id}/draft.png").status_code == 200


@pytest.mark.parametrize("who,code", [("current", 200), ("past", 200), ("left", 404)])
def test_a_file_only_a_mini_project_uses(s, make_user, who, code):
    """Open with the run's mini-projects, so not for a left version."""
    run, _ = _as(s, "current")
    s.db.add(RunStudent(run_id=run.id, user_id=make_user("stays@example.com").id))
    mp, _, _ = _mini_project(s, run)
    mp.assignment_md = f"Use [the data](https://mathion.example/assets/{s.v1.id}/a.png)."
    s.db.query(AssetReference).delete()
    s.db.commit()
    if who == "past":
        s.join(s.v2, days(-90, -50))
    elif who == "left":
        s.leave(run)
    assert s.get(f"/assets/{s.v1.id}/a.png").status_code == code


@pytest.mark.parametrize("who", ["past", "left"])
def test_nothing_is_saved_for_a_past_course(s, who):
    run, _ = _as(s, who)
    before = s.values()
    for named in ({"run_id": run.id}, {"run_id": None}, {}):
        assert s.track(s.v1, **named).status_code in (403, 409)
        assert s.submit("1", s.v1, **named).status_code in (403, 409)
    assert s.values() == before


def test_two_runs_of_one_version_read_their_own_progress(s):
    old = s.join(s.v1, LONG_AGO)
    s.finish(s.v1, old)
    new = s.join(s.v1, LAST_YEAR)
    assert (s.read(s.v1).json()["run_id"], s.read(s.v1).json()["items"]) == (new.id, {})
    assert (s.read(s.v1, old).json()["run_id"], len(s.read(s.v1, old).json()["items"])) == (old.id, 2)
    assert (s.answers(s.v1).status_code, s.answers(s.v1, old).status_code) == (403, 200)


def test_only_a_past_run_of_this_student_can_be_named(s, make_user, student_client_for):
    old = s.join(s.v1, LAST_YEAR)
    now = s.join(s.v2, GOING)
    other = s.run(s.v1, LAST_YEAR)                     # the student is not on it
    reads = ["/api/courses/c/mini-projects", "/api/courses/c/my-teachers", "/api/courses/c/blocks/b/mini-project"]

    def codes(run, version, client=None):
        return {r.status_code for r in (s.read(version, run, client), s.answers(version, run, client),
                                        *(s.get(url, run, client) for url in reads))}

    assert codes(now, s.v2) == {404}                   # the current one
    assert codes(other, s.v1) == {404}
    assert s.read(s.v2, old).status_code == 404        # a past run, but of another version
    assert s.answers(s.v2, old).status_code == 404
    user = make_user("x@example.com")
    s.db.add(StudentEnrollment(user_id=user.id, version_id=s.v1.id, is_active=True))
    s.db.commit()
    assert codes(old, s.v1, student_client_for(user.email)) == {404}     # another student's
    assert s.read(s.v1, old).status_code == 200
    old.is_published = False
    s.db.commit()
    assert codes(old, s.v1) == {404}


def test_a_past_run_of_another_course_is_not_found(s):
    old = s.join(s.v1, LAST_YEAR)
    s.join(s.v2, GOING)
    s.db.add(Course(slug="d", name="D", description=""))
    s.db.commit()
    assert s.get("/api/courses/d/mini-projects", old).status_code == 404
    assert s.get("/api/courses/d/my-teachers", old).status_code == 404


# --- last year's quiz while taking the course again ------------------------------

@pytest.mark.parametrize("when,retaking", [
    (GOING, True), (COMING, True), (days(-30, 0), True), (days(-30, -1), False)],
    ids=["going", "coming", "ends-today", "ended-yesterday"])
@pytest.mark.parametrize("who", ["past", "left"])
def test_answers_wait_for_the_end_of_the_current_run(s, who, when, retaking):
    old = s.join(s.v1, LAST_YEAR)
    s.finish(s.v1, old)
    s.join(s.v2, when)
    if who == "left":
        s.leave(old)
    past = old if who == "past" else None
    quiz = s.read(s.v1, past).json()["items"][str(s.quiz[s.v1.id])]
    assert (quiz["last_score"], quiz["attempt_count"]) == ({"correct": 1, "total": 1}, 2)
    assert quiz["last_answers"] == (None if retaking else {str(s.question[s.v1.id]): "1"})
    r = s.answers(s.v1, past)
    assert r.status_code == (403 if retaking else 200)
    if retaking:
        assert r.json() == {"detail": "The answers are shown after your current run has ended."}


@pytest.mark.parametrize("when,retaking", [(GOING, True), (days(-30, -1), False)], ids=["going", "ended-yesterday"])
def test_marks_hidden_with_answers(s, when, retaking):
    old = s.join(s.v1, LAST_YEAR)
    s.finish(s.v1, old)
    s.join(s.v2, when)
    quiz = s.read(s.v1, old).json()["items"][str(s.quiz[s.v1.id])]
    assert quiz["last_marks"] == (None if retaking else {str(s.question[s.v1.id]): "correct"})


def test_the_current_quiz_keeps_its_answers(s):
    old = s.join(s.v1, LAST_YEAR)
    s.finish(s.v1, old)
    now = s.join(s.v1, GOING)
    s.finish(s.v1, now)
    assert s.read(s.v1).json()["items"][str(s.quiz[s.v1.id])]["last_answers"]
    assert s.answers(s.v1).json()["run_id"] == now.id
    assert s.answers(s.v1, old).status_code == 403


def test_an_unpublished_current_run_still_counts_as_taking_it(s):
    old = s.join(s.v1, LAST_YEAR)
    s.finish(s.v1, old)
    now = s.join(s.v2, GOING)
    now.is_published = False
    s.db.commit()
    assert s.answers(s.v1, old).status_code == 403
    s.v2.is_disabled = True                            # nobody can take a disabled version
    s.db.commit()
    assert s.answers(s.v1, old).status_code == 200


def test_a_past_quiz_with_attempts_left_shows_no_correct_answers(s):
    old = s.join(s.v1, LAST_YEAR)
    s.finish(s.v1, old, tries=1)
    s.join(s.v2, days(-90, -50))
    assert s.read(s.v1, old).json()["items"][str(s.quiz[s.v1.id])]["last_answers"]
    assert s.answers(s.v1, old).status_code == 403


def test_a_course_admin_who_is_a_past_student_follows_the_enrolment(s):
    s.db.add(CourseAdmin(course_id=s.course.id, user_id=s.uid, role="main"))
    s.db.commit()
    old = s.join(s.v1, LAST_YEAR)
    s.finish(s.v1, old)
    s.leave(old)
    state, reveal = f"/api/versions/{s.v1.id}/state", f"/api/items/{s.quiz[s.v1.id]}/reveal"
    assert (s.read(s.v1).json()["run_id"], s.read(s.v1).json()["items"]) == (None, {})      # their admin page
    assert s.my_version()["run_id"] is None
    past = s.client.get(state, params={"left": True}).json()                               # their past page
    assert (past["run_id"], len(past["items"])) == (old.id, 2)
    assert s.client.get(reveal, params={"left": True}).status_code == 200
    assert (s.cards()[0]["version_id"], s.cards()[0]["covered_items"]) == (s.v1.id, 2)
    s.join(s.v2, GOING)
    assert s.client.get(reveal, params={"left": True}).status_code == 403


# --- the list ----------------------------------------------------------------------

def test_the_list_in_order(s):
    """Past runs, the last ended first; then left versions, the last joined first."""
    v3, v4 = s.version(), s.version()
    s.db.commit()
    first = s.join(s.v1, LONG_AGO)
    s.finish(s.v1, first)
    for v in (v3, v4):
        s.leave(s.join(v, days(-250, -220)))
    second = s.join(s.v1, LAST_YEAR)
    now = s.join(s.v2, GOING)
    for version, when in ((v3, 5), (v4, 3)):
        s.db.query(StudentEnrollment).filter_by(version_id=version.id).update(
            {"created_at": datetime.now(timezone.utc) - timedelta(days=when)})
    s.db.commit()
    cards = s.cards()
    assert [(c["version_id"], c["run"] and c["run"]["id"]) for c in cards] == [
        (s.v1.id, second.id), (s.v1.id, first.id), (v4.id, None), (v3.id, None)]
    assert now.id not in [c["run"]["id"] for c in cards if c["run"]]
    assert cards[1] == {
        "course": {"id": s.course.id, "slug": "c", "name": "C", "description": "", "is_admin": False, "is_main_admin": False},
        "version_id": s.v1.id, "run": {"id": first.id, "title": "R", "start_date": str(LONG_AGO[0]), "end_date": str(LONG_AGO[1])},
        "total_items": 2, "covered_items": 2, "notice": "newer_version", "is_current": False}
    assert cards[0]["covered_items"] == 0


def test_the_list_without_a_past_course(s):
    assert s.cards() == []
    s.join(s.v1, LAST_YEAR)                            # ended, but still the current one
    assert s.cards() == []


def test_the_list_leaves_out_what_cannot_be_read(s):
    old = s.join(s.v1, LAST_YEAR)
    s.join(s.v2, GOING)
    s.v1.is_disabled = True
    s.db.commit()
    assert s.cards() == []
    assert s.card("run", old.id).status_code == 404
    s.v1.is_disabled, old.is_published = False, False
    s.db.commit()
    (card,) = s.cards()                                # readable as a version the student has left
    assert (card["version_id"], card["run"]) == (s.v1.id, None)
    assert s.card("run", old.id).status_code == 404
    assert s.card("version", s.v1.id).json() == card


def test_the_list_holds_every_course(s):
    old = s.join(s.v1, LAST_YEAR)
    s.leave(old)
    s.course = Course(slug="d", name="D", description="")
    s.db.add(s.course)
    s.db.flush()
    v = s.version()
    s.db.commit()
    s.leave(s.join(v, LONG_AGO))
    assert {c["course"]["slug"] for c in s.cards()} == {"c", "d"}
    assert s.card("version", v.id, "c").status_code == 404
    s.add(old)
    s.join(s.v2, GOING)
    assert (s.card("run", old.id, "c").status_code, s.card("run", old.id, "d").status_code) == (200, 404)
    assert s.card("version", v.id, "d").status_code == 200


# --- one past course --------------------------------------------------------------

@pytest.mark.parametrize("past,now,notice", [
    ("v1", "v2", "newer_version"), ("v2", "v1", "earlier_run"), ("v1", "v1", "earlier_run")])
def test_the_notice_while_enrolled(s, past, now, notice):
    old = s.join(getattr(s, past), LAST_YEAR)
    s.join(getattr(s, now), GOING)
    (card,) = s.cards()
    assert (card["notice"], card["is_current"]) == (notice, False)
    assert s.card("run", old.id).json() == card


def test_the_notice_after_leaving(s):
    run = s.join(s.v1, LAST_YEAR)
    s.leave(run)
    (card,) = s.cards()
    assert (card["notice"], card["run"], s.card("version", s.v1.id).json()) == ("left", None, card)
    assert s.card("run", run.id).status_code == 404


def test_the_notice_when_the_current_version_is_disabled(s):
    s.join(s.v1, LAST_YEAR)
    s.join(s.v2, GOING)
    s.v2.is_disabled = True
    s.db.commit()
    assert s.cards()[0]["notice"] == "left"


def test_the_address_of_the_current_course(s):
    run = s.join(s.v1, GOING)
    s.finish(s.v1, run)
    for kind, id in (("run", run.id), ("version", s.v1.id)):
        r = s.card(kind, id).json()
        assert (r["is_current"], r["notice"], r["version_id"], r["covered_items"]) == (True, None, s.v1.id, 2)


def test_addresses_that_are_not_the_students(s, make_user, student_client_for):
    old = s.join(s.v1, LAST_YEAR)
    s.join(s.v2, GOING)
    make_user("x@example.com")
    c = student_client_for("x@example.com")
    assert (s.card("run", old.id, client=c).status_code, s.card("version", s.v1.id, client=c).status_code) == (404, 404)
    assert s.cards(c) == []
    for kind, id, slug in (("run", 999999, "c"), ("version", 999999, "c"), ("run", old.id, "nope")):
        assert s.card(kind, id, slug).status_code == 404
    assert s.card("block", 1).status_code == 422


def test_the_normal_address_names_the_first_past_course(s):
    old = s.join(s.v1, LAST_YEAR)
    assert s.my_version()["past"] is None
    s.join(s.v2, GOING)
    assert s.my_version()["past"] is None
    s.v2.is_disabled = True
    s.db.commit()
    assert s.my_version()["past"] == {"kind": "run", "id": old.id}
    s.leave(old)
    assert s.my_version()["past"] == {"kind": "version", "id": s.v1.id}


# --- the past run's mini-projects and teachers --------------------------------------

def _mini_project(s, run, user_id=None):
    group = Group(run_id=run.id, name="G")
    block = s.db.query(Block).filter_by(version_id=run.version_id).one()
    now = datetime.now(timezone.utc)
    mp = MiniProject(run_id=run.id, block_id=block.id, assignment_md="x", assignment_html="<p>x</p>", is_published=True,
                     soft_deadline=now - timedelta(days=9), resubmission_deadline=now + timedelta(days=9))
    teacher = User(email=f"t{run.id}@example.com", full_name=f"Teacher {run.id}")
    s.db.add_all([group, mp, teacher])
    s.db.flush()
    s.db.add(RunTeacher(run_id=run.id, user_id=teacher.id))
    s.db.query(RunStudent).filter_by(run_id=run.id, user_id=user_id or s.uid).update({"group_id": group.id})
    s.db.commit()
    return mp, group, teacher


def test_the_mini_projects_of_a_past_run(s):
    old, now = s.join(s.v1, LAST_YEAR), s.join(s.v1, GOING)
    (mp, group, teacher), (mp2, _, teacher2) = _mini_project(s, old), _mini_project(s, now)
    listed, detail = "/api/courses/c/mini-projects", "/api/courses/c/blocks/b/mini-project"
    (row,), (row2,) = s.get(listed, old).json(), s.get(listed).json()
    assert (row["mp_id"], row["deadline"], row["deadline_kind"], row["deadline_open"]) == (mp.id, None, None, False)
    assert (row2["mp_id"], row2["deadline_kind"], row2["deadline_open"]) == (mp2.id, "due", True)
    past, current = s.get(detail, old).json(), s.get(detail).json()
    assert (past["mp_id"], past["run_id"], past["group"]["id"]) == (mp.id, old.id, group.id)
    assert (past["can_submit"], past["can_submit_reason_if_not"], past["deadline"]) == (False, None, None)
    assert (current["mp_id"], current["can_submit"], current["deadline_kind"]) == (mp2.id, True, "due")
    assert [t["user_id"] for t in s.get("/api/courses/c/my-teachers", old).json()] == [teacher.id]
    assert [t["user_id"] for t in s.get("/api/courses/c/my-teachers").json()] == [teacher2.id]


# --- what the pages are told -----------------------------------------------------

def test_your_courses_leaves_out_ended_enrolments(s):
    run = s.join(s.v1, GOING)
    assert [c["version_id"] for c in s.client.get("/api/my-courses").json()] == [s.v1.id]
    s.leave(run)
    assert s.client.get("/api/my-courses").json() == []
    assert [c["notice"] for c in s.cards()] == ["left"]


def test_a_course_admin_who_has_left_gets_both_cards_and_is_led_to_the_past_page(s):
    run = s.join(s.v1, GOING)
    s.leave(run)
    assert s.my_version()["past"] == {"kind": "version", "id": s.v1.id}
    s.db.add(CourseAdmin(course_id=s.course.id, user_id=s.uid))
    s.db.commit()
    (row,) = s.client.get("/api/my-courses").json()
    assert (row["is_admin"], row["version_id"], row["is_active"]) == (True, None, False)
    assert [c["notice"] for c in s.cards()] == ["left"]
    assert s.my_version()["past"] == {"kind": "version", "id": s.v1.id}     # the normal page has no run to show


def test_the_page_of_a_left_version_ends_when_the_student_is_back(s):
    run = s.join(s.v1, GOING)
    s.finish(s.v1, run)
    urls = [f"/api/versions/{s.v1.id}/state", f"/api/items/{s.quiz[s.v1.id]}/reveal"]
    codes = lambda: [s.client.get(u, params={"left": True}).status_code for u in urls]  # noqa: E731
    s.leave(run)
    assert codes() == [200, 200]
    s.join(s.v1, GOING)
    assert codes() == [404, 404]
    assert s.card("version", s.v1.id).json()["is_current"] is True
