"""Who is due a deadline reminder or the teachers' summary, and what the emails say."""
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from mathion import deadline_emails as de
from mathion.config import settings
from mathion.models import (
    Block, Course, CourseAdmin, CourseVersion, Evaluation, Group, MiniProject, Run, RunStudent, RunTeacher, Submission,
)
from mathion.models_auth import NotificationLogEntry, StudentEnrollment, User
from tests.conftest import set_site

D = datetime(2027, 1, 14, 22, 59, tzinfo=timezone.utc)
HARD = D + timedelta(days=5)
RESUB = D + timedelta(days=10)
H, DAY, SEC = timedelta(hours=1), timedelta(days=1), timedelta(seconds=1)
FIRST, REVISION, SUMMARY = de.MINI_PROJECT_DUE, de.MINI_PROJECT_REVISION_DUE, de.MINI_PROJECT_SUMMARY
NEW_MP, NEW_EVAL = "mini_project_published", "evaluation_received"
# Each kind with its deadline, and a moment inside its sending time.
IN_TIME = {FIRST: D - DAY, REVISION: RESUB - DAY, SUMMARY: D + H}
DEADLINE = {FIRST: D, REVISION: RESUB, SUMMARY: D}


class World:
    """Groups A (anna, adam) and B (bo) in a published run, teacher tea, and one published mini-project."""

    def __init__(self, db):
        self.db = db
        course = self.add(Course(slug="la", name="Linear Algebra", description=""))
        self.course = course
        self.version = self.add(CourseVersion(course_id=course.id, state="published"))
        self.run = self.new_run()
        self.a, self.b = self.group("Group A"), self.group("Group B")
        self.anna, self.adam = self.student("anna", self.a), self.student("adam", self.a)
        self.bo = self.student("bo", self.b)
        self.tea = self.teacher("tea")
        self.mp = self.mini_project()
        db.commit()

    def add(self, row):
        self.db.add(row)
        self.db.flush()
        return row

    def new_run(self):
        return self.add(Run(version_id=self.version.id, title="Spring 2027", start_date=date(2027, 1, 1),
                            end_date=date(2027, 6, 1), groups_enabled=True, is_published=True))

    def group(self, name, run=None):
        return self.add(Group(run_id=(run or self.run).id, name=name))

    def user(self, name, **fields):
        return self.add(User(email=f"{name}@example.org", full_name=name.title(), **fields))

    def student(self, name, group=None):
        u = self.user(name)
        self.add(RunStudent(run_id=self.run.id, user_id=u.id, group_id=group.id if group else None))
        self.add(StudentEnrollment(user_id=u.id, version_id=self.version.id, run_id=self.run.id))
        return u

    def teacher(self, name, **fields):
        u = self.user(name, **fields)
        self.add(RunTeacher(run_id=self.run.id, user_id=u.id))
        return u

    def mini_project(self):
        n = self.db.query(Block).count() + 1
        block = self.add(Block(version_id=self.version.id, title="Vectors", slug=f"b{n}", order=n, published_at=D - 90 * DAY))
        return self.add(MiniProject(run_id=self.run.id, block_id=block.id, assignment_md="", assignment_html="",
                                    is_published=True, soft_deadline=D, hard_deadline=HARD, resubmission_deadline=RESUB))

    def report(self, group, result=None, *, at=D - 5 * DAY, revised=False, mp=None):
        mp = mp or self.mp
        n = self.db.query(Submission).filter_by(mini_project_id=mp.id, group_id=group.id).count() + 1
        sub = self.add(Submission(mini_project_id=mp.id, group_id=group.id, submission_number=n, submitted_by=self.anna.id,
                                  submitted_at=at, file_path=f"{n}.pdf", file_size=1, is_resubmission=revised))
        if result:
            self.add(Evaluation(submission_id=sub.id, evaluated_by=self.tea.id, result=result, feedback_file="f.pdf"))
        self.db.commit()
        return sub

    def evaluation(self, sub):
        return self.db.query(Evaluation).filter_by(submission_id=sub.id).one()

    def enrolment(self, user):
        return self.db.query(StudentEnrollment).filter_by(user_id=user.id).one()

    def row(self, kind, user=None, *, deadline=None, sent=None, error=None, mp=None, **payload):
        data = {"run_id": self.run.id, "mini_project_id": (mp or self.mp).id, **payload}
        if deadline is not None:
            data["deadline"] = deadline.isoformat()
        row = self.add(NotificationLogEntry(user_id=(user or self.anna).id, kind=kind, payload=data,
                                            sent_at=sent, error=error))
        self.db.commit()
        return row

    def set(self, obj, **fields):
        for k, v in fields.items():
            setattr(obj, k, v)
        self.db.commit()

    def who(self, kind, now=None):
        found = de.due(self.db, kind, now or IN_TIME[kind])
        assert all((d.run_id, d.mini_project_id, d.deadline) == (self.run.id, self.mp.id, DEADLINE[kind]) for d in found)
        return sorted(self.db.get(User, d.user_id).full_name for d in found)


@pytest.fixture
def w(db):
    return World(db)


def ready(w, kind):
    """Make Group A (or the teacher) due this kind; returns the one person checked."""
    if kind == REVISION:
        w.report(w.a, "minor_revision")
    return w.tea if kind == SUMMARY else w.anna


# --- when ---

@pytest.mark.parametrize("kind,start,end", [
    (FIRST, D - 3 * DAY, D - 6 * H),
    (REVISION, RESUB - 2 * DAY, RESUB - 6 * H),
    (SUMMARY, D + timedelta(minutes=10), D + DAY),
])
def test_the_time_to_send(w, kind, start, end):
    name = ready(w, kind).full_name
    for now, expected in [(start - SEC, False), (start, True), (end - SEC, True), (end, False)]:
        assert (name in w.who(kind, now)) is expected, now


def test_the_first_deadline_is_the_hard_one_without_a_soft_one(w):
    w.set(w.mp, soft_deadline=None)
    assert {d.deadline for d in de.due(w.db, FIRST, HARD - DAY)} == {HARD}
    assert {d.deadline for d in de.due(w.db, SUMMARY, HARD + H)} == {HARD}
    assert de.due(w.db, FIRST, D - DAY) == []


def test_no_deadline_sends_nothing(w):
    w.report(w.a, "minor_revision")
    w.set(w.mp, soft_deadline=None, hard_deadline=None, resubmission_deadline=None)
    assert [de.due(w.db, k, IN_TIME[k]) for k in IN_TIME] == [[], [], []]


def test_the_deadline_is_the_same_moment_in_any_offset(w):
    other = D.astimezone(timezone(timedelta(hours=-5)))
    assert de.still_due(w.db, w.row(FIRST, deadline=other), D - DAY)
    w.db.query(NotificationLogEntry).delete()
    w.row(NEW_MP, deadline=other, sent=D - 2 * DAY)
    assert w.who(FIRST) == ["Adam", "Bo"]


# --- who: the reports ---

@pytest.mark.parametrize("result,first,revision", [
    ("rejected", True, False), (None, False, False), ("accepted", False, False),
    ("minor_revision", False, True), ("major_revision", False, True),
])
def test_the_last_report_decides(w, result, first, revision):
    assert w.who(FIRST) == ["Adam", "Anna", "Bo"]
    assert w.who(REVISION) == []
    w.report(w.a, result)
    assert w.who(FIRST) == (["Adam", "Anna", "Bo"] if first else ["Bo"])
    assert w.who(REVISION) == (["Adam", "Anna"] if revision else [])


def test_only_the_last_report_counts(w):
    first = w.report(w.a, "rejected")
    w.report(w.a)
    w.set(w.evaluation(first), result="major_revision")
    assert w.who(REVISION) == []
    assert w.who(FIRST) == ["Bo"]


# --- who: the rules; each is checked when looking and again before sending ---

def _other_run(w):
    other = w.new_run()
    w.add(RunStudent(run_id=other.id, user_id=w.anna.id))
    w.set(w.enrolment(w.anna), run_id=other.id)


STUDENT_RULES = {
    "another current run": _other_run,
    "enrolment ended": lambda w: w.set(w.enrolment(w.anna), is_active=False),
    "off the roster": lambda w: (w.db.query(RunStudent).filter_by(user_id=w.anna.id).delete(), w.db.commit()),
    "no group": lambda w: w.set(w.db.query(RunStudent).filter_by(user_id=w.anna.id).one(), group_id=None),
    "group disabled": lambda w: w.set(w.a, is_disabled=True),
    "account disabled": lambda w: w.set(w.anna, is_disabled=True),
}
TEACHER_RULES = {
    "account disabled": lambda w: w.set(w.tea, is_disabled=True),
    "removed": lambda w: (w.db.query(RunTeacher).filter_by(user_id=w.tea.id).delete(), w.db.commit()),
}
RULES = {
    "mini-project unpublished": lambda w: w.set(w.mp, is_published=False),
    "block unpublished": lambda w: w.set(w.db.get(Block, w.mp.block_id), published_at=None),
    "run unpublished": lambda w: w.set(w.run, is_published=False),
    "version disabled": lambda w: w.set(w.version, is_disabled=True),
}
BROKEN = [(k, n) for k in (FIRST, REVISION) for n in (*RULES, *STUDENT_RULES)] + \
         [(SUMMARY, n) for n in (*RULES, *TEACHER_RULES)]


@pytest.mark.parametrize("kind,rule", BROKEN)
def test_a_broken_rule_sends_nothing(w, kind, rule):
    person = ready(w, kind)
    row = w.row(kind, person, deadline=DEADLINE[kind])
    assert person.full_name in w.who(kind)
    assert de.still_due(w.db, row, IN_TIME[kind])
    (RULES | (TEACHER_RULES if kind == SUMMARY else STUDENT_RULES))[rule](w)
    assert person.full_name not in w.who(kind)
    assert not de.still_due(w.db, row, IN_TIME[kind])


def test_dropped_when_handed_in_or_accepted(w):
    row = w.row(FIRST, deadline=D)
    sub = w.report(w.a)
    assert not de.still_due(w.db, row, IN_TIME[FIRST])
    w.add(Evaluation(submission_id=sub.id, evaluated_by=w.tea.id, result="minor_revision", feedback_file="f.pdf"))
    w.db.commit()
    row = w.row(REVISION, deadline=RESUB)
    assert de.still_due(w.db, row, IN_TIME[REVISION])
    w.set(w.evaluation(sub), result="accepted")
    assert not de.still_due(w.db, row, IN_TIME[REVISION])


@pytest.mark.parametrize("kind,field", [(FIRST, "soft_deadline"), (REVISION, "resubmission_deadline"), (SUMMARY, "soft_deadline")])
def test_dropped_when_the_deadline_moved_or_the_time_ended(w, kind, field):
    row = w.row(kind, ready(w, kind), deadline=DEADLINE[kind])
    end = {FIRST: D - 6 * H, REVISION: RESUB - 6 * H, SUMMARY: D + DAY}[kind]
    assert de.still_due(w.db, row, end - SEC)
    assert not de.still_due(w.db, row, end)
    w.set(w.mp, **{field: DEADLINE[kind] + timedelta(minutes=5)})
    assert not de.still_due(w.db, row, IN_TIME[kind])


def test_dropped_by_its_own_mini_project_not_by_one_with_the_same_deadline(w):
    second = w.mini_project()
    mine, other = w.row(FIRST, deadline=D), w.row(FIRST, deadline=D, mp=second)
    w.report(w.a)
    assert not de.still_due(w.db, mine, D - DAY)
    assert de.still_due(w.db, other, D - DAY)


def test_a_late_group_and_a_deadline_moved_to_tomorrow(w):
    cleo = w.student("cleo")
    assert "Cleo" not in w.who(FIRST, D - 7 * H)
    w.set(w.db.query(RunStudent).filter_by(user_id=cleo.id).one(), group_id=w.b.id)
    assert "Cleo" in w.who(FIRST, D - 7 * H)
    now = D - 30 * DAY
    w.set(w.mp, soft_deadline=now + DAY)
    assert {d.deadline for d in de.due(w.db, FIRST, now)} == {now + DAY}


# --- already told by one of the two other emails ---

OLD = {FIRST: NEW_MP, REVISION: NEW_EVAL}
START = {FIRST: D - 3 * DAY, REVISION: RESUB - 2 * DAY}


@pytest.mark.parametrize("kind", [FIRST, REVISION])
@pytest.mark.parametrize("case,due", [
    ("sent in time", False), ("sent at the start", False), ("sent before", True), ("other date", True),
    ("sent without a date", True), ("waiting", False), ("skipped", True), ("failed", True),
    ("wrong kind", True), ("another mini-project", True), ("another person", True),
])
def test_already_told(w, kind, case, due):
    ready(w, kind)
    start, deadline, old = START[kind], DEADLINE[kind], OLD[kind]
    mine = w.row(kind, deadline=deadline)
    row = dict(deadline=deadline, sent=start + H)
    w.row({"wrong kind": OLD[REVISION if kind == FIRST else FIRST]}.get(case, old), **{
        "sent in time": row, "sent at the start": row | {"sent": start}, "sent before": row | {"sent": start - SEC},
        "other date": row | {"deadline": deadline + H}, "sent without a date": {"sent": start + H}, "waiting": {},
        "skipped": {"error": "skipped: email off"}, "failed": {"error": "550 no such user"}, "wrong kind": row,
        "another mini-project": row | {"mp": w.mini_project()}, "another person": row | {"user": w.adam},
    }[case])
    w.db.query(MiniProject).filter(MiniProject.id != w.mp.id).update({"is_published": False})
    w.db.commit()
    assert ("Anna" in w.who(kind)) is due
    assert de.still_due(w.db, mine, IN_TIME[kind]) is due


# --- "The deadline has moved" ---

@pytest.mark.parametrize("kind", [FIRST, REVISION])
@pytest.mark.parametrize("case,moved", [
    ("reminder, earlier", True), ("reminder, later", True), ("old email", True), ("wrong old email", False),
    ("waiting", False), ("skipped", False), ("same date", False), ("no date", False),
    ("another mini-project", False), ("another person", False), ("the other reminder", False), ("nothing", False),
])
def test_told_another_date(w, kind, case, moved):
    deadline = DEADLINE[kind]
    other = REVISION if kind == FIRST else FIRST
    mine = w.row(kind, deadline=deadline)
    sent = dict(deadline=deadline - DAY, sent=D - 9 * DAY)
    rows = {
        "reminder, earlier": (kind, sent), "reminder, later": (kind, sent | {"deadline": deadline + DAY}),
        "old email": (OLD[kind], sent), "wrong old email": (OLD[other], sent), "waiting": (kind, {"deadline": deadline - DAY}),
        "skipped": (kind, {"deadline": deadline - DAY, "error": "skipped: no longer due"}),
        "same date": (kind, sent | {"deadline": deadline}), "no date": (OLD[kind], {"sent": D - 9 * DAY}),
        "another mini-project": (kind, sent | {"mp": w.mini_project()}), "another person": (kind, sent | {"user": w.adam}),
        "the other reminder": (other, sent),
    }
    if case in rows:
        w.row(rows[case][0], **rows[case][1])
    assert de.told_another_date(w.db, mine) is moved


# --- the date in the two emails we already send ---

def test_new_mini_project_names_the_first_deadline(w):
    row = w.row(NEW_MP)
    assert de.deadline_to_name(w.db, row, D - 60 * DAY) == D
    assert de.deadline_to_name(w.db, row, D) is None
    assert de.deadline_to_name(w.db, w.row(NEW_MP, w.student("cleo")), D - 60 * DAY) == D     # no group yet
    w.set(w.mp, soft_deadline=None)
    assert de.deadline_to_name(w.db, row, D) == HARD
    w.set(w.mp, hard_deadline=None)
    assert de.deadline_to_name(w.db, row, D - 60 * DAY) is None


@pytest.mark.parametrize("result,named", [("rejected", True), (None, False), ("accepted", False), ("minor_revision", False)])
def test_new_mini_project_published_again(w, result, named):
    w.report(w.a, result)
    assert de.deadline_to_name(w.db, w.row(NEW_MP), D - DAY) == (D if named else None)


def test_new_evaluation_names_the_revision_date(w):
    sub = w.report(w.a, "minor_revision")
    row = w.row(NEW_EVAL, evaluation_id=w.evaluation(sub).id, submission_id=sub.id, result="minor_revision")
    assert de.deadline_to_name(w.db, row, RESUB - 60 * DAY) == RESUB
    assert de.deadline_to_name(w.db, row, RESUB) is None
    w.set(w.evaluation(sub), result="accepted")
    assert de.deadline_to_name(w.db, row, RESUB - DAY) is None
    w.set(w.evaluation(sub), result="major_revision")
    assert de.deadline_to_name(w.db, row, RESUB - DAY) == RESUB
    later = w.report(w.a, "minor_revision", revised=True)
    assert de.deadline_to_name(w.db, row, RESUB - DAY) is None                                # an older report's
    newer = w.row(NEW_EVAL, evaluation_id=w.evaluation(later).id, submission_id=later.id, result="minor_revision")
    assert de.deadline_to_name(w.db, newer, RESUB - DAY) == RESUB
    w.set(w.mp, resubmission_deadline=None)
    assert de.deadline_to_name(w.db, newer, RESUB - DAY) is None


@pytest.mark.parametrize("rule", [*RULES, *(r for r in STUDENT_RULES if r != "no group")])
@pytest.mark.parametrize("kind", [NEW_MP, NEW_EVAL])
def test_no_date_when_the_student_can_not_hand_in(w, kind, rule):
    sub = w.report(w.a, "rejected" if kind == NEW_MP else "minor_revision")
    row = w.row(kind, evaluation_id=w.evaluation(sub).id)
    assert de.deadline_to_name(w.db, row, D - DAY) == {NEW_MP: D, NEW_EVAL: RESUB}[kind]
    (RULES | STUDENT_RULES)[rule](w)
    assert de.deadline_to_name(w.db, row, D - DAY) is None


def test_no_date_for_other_kinds(w):
    assert de.deadline_to_name(w.db, w.row("run_enrolled"), D - DAY) is None


def test_last_rejected(w):
    row = w.row(FIRST, deadline=D)
    assert de.last_rejected(w.db, row) is False
    w.report(w.a, "rejected")
    assert de.last_rejected(w.db, row) is True
    w.report(w.a)
    assert de.last_rejected(w.db, row) is False


# --- preparing the emails ---

def _queued(w, kind=None):
    q = w.db.query(NotificationLogEntry).order_by(NotificationLogEntry.id)
    return [r for r in q if kind in (None, r.kind)]


def test_queue_adds_each_email_once(w):
    assert de.queue(w.db, FIRST, D - DAY) == 3
    assert de.queue(w.db, FIRST, D - DAY + H) == 0
    rows = _queued(w)
    assert {r.user_id for r in rows} == {w.anna.id, w.adam.id, w.bo.id}
    assert rows[0].payload == {"run_id": w.run.id, "mini_project_id": w.mp.id, "deadline": D.isoformat()}
    assert rows[0].sent_at is None and rows[0].error is None


@pytest.mark.parametrize("first,again", [
    ({"sent_at": D - DAY}, 0), ({"error": "550 no such user"}, 0), ({"error": "max attempts: 451"}, 0),
    ({"error": "skipped: no longer due"}, 1), ({"error": "skipped: email off"}, 1),
])
def test_queue_after_a_moved_deadline(w, first, again):
    w.set(w.b, is_disabled=True)
    w.set(w.adam, is_disabled=True)
    assert de.queue(w.db, FIRST, D - DAY) == 1
    w.set(_queued(w)[0], **first)
    w.set(w.mp, soft_deadline=D + H)
    assert de.queue(w.db, FIRST, D - DAY) == 1
    w.set(w.mp, soft_deadline=D)                                    # and back again
    assert de.queue(w.db, FIRST, D - DAY) == again


def test_a_first_look_adds_one_row_per_person_kind_and_mini_project(w):
    second = w.mini_project()
    third = w.mini_project()
    w.set(second, soft_deadline=D - 8 * DAY, hard_deadline=D - 7 * DAY, resubmission_deadline=D)
    w.set(third, soft_deadline=D - DAY - H, hard_deadline=None, resubmission_deadline=None)
    w.report(w.a, "minor_revision", mp=second, at=D - 9 * DAY)
    for kind in (FIRST, REVISION, SUMMARY):
        de.queue(w.db, kind, D - DAY)
    got = sorted((r.kind, r.payload["mini_project_id"], r.user_id) for r in _queued(w))
    assert got == sorted([(FIRST, w.mp.id, u.id) for u in (w.anna, w.adam, w.bo)]
                         + [(REVISION, second.id, u.id) for u in (w.anna, w.adam)]
                         + [(SUMMARY, third.id, w.tea.id)])


# --- once an hour ---

@pytest.fixture
def looks(w, monkeypatch):
    """queue_if_due with email on, and the count of looks."""
    set_site(w.db, email_on=True, smtp_host="mail.uni.dk", email_from="m@uni.dk")
    calls = []
    real = de.queue
    monkeypatch.setattr(de, "queue", lambda db, kind, now: calls.append(kind) or real(db, kind, now))
    return calls


def test_looks_once_an_hour(w, looks):
    state = SimpleNamespace()
    de.queue_if_due(state, D - DAY)
    assert looks == [FIRST, REVISION, SUMMARY]
    assert len(_queued(w, FIRST)) == 3
    de.queue_if_due(state, D - DAY + H - SEC)
    assert len(looks) == 3
    de.queue_if_due(state, D - DAY + H)
    assert len(looks) == 6 and len(_queued(w)) == 3


def test_email_off_prepares_nothing_and_keeps_the_hour(w, looks, monkeypatch):
    monkeypatch.setattr(settings, "email_mode", "disabled")
    set_site(w.db, email_on=False)
    state = SimpleNamespace()
    de.queue_if_due(state, D - DAY)
    assert looks == []
    set_site(w.db, email_on=True)
    de.queue_if_due(state, D - DAY + SEC)
    assert len(looks) == 3


def test_a_failed_read_of_the_settings_is_tried_again_soon(w, looks, monkeypatch):
    real, state = de.load_site, SimpleNamespace()
    monkeypatch.setattr(settings, "email_mode", "disabled")
    monkeypatch.setattr(de, "load_site", lambda db: 1 / 0)
    de.queue_if_due(state, D - DAY)
    assert looks == []
    monkeypatch.setattr(de, "load_site", real)
    de.queue_if_due(state, D - DAY + SEC)
    assert len(looks) == 3


def test_the_developer_outbox_counts_as_email_on(w, looks, monkeypatch):
    set_site(w.db, email_on=False)
    monkeypatch.setattr(settings, "email_mode", "file")
    de.queue_if_due(SimpleNamespace(), D - DAY)
    assert len(_queued(w, FIRST)) == 3


def test_one_kind_that_fails_does_not_stop_the_others(w, monkeypatch, caplog):
    set_site(w.db, email_on=True)
    real = de.queue

    def queue(db, kind, now):
        if kind == FIRST:
            raise RuntimeError("boom")
        return real(db, kind, now)
    monkeypatch.setattr(de, "queue", queue)
    de.queue_if_due(SimpleNamespace(), D + H)
    assert [r.kind for r in _queued(w)] == [SUMMARY]
    assert FIRST in caplog.text


# --- the teachers ---

def test_the_summary_goes_to_the_runs_active_teachers(w):
    w.teacher("ted")
    w.teacher("off", is_disabled=True)
    w.add(CourseAdmin(course_id=w.course.id, user_id=w.user("admin").id, role="main"))
    w.db.commit()
    assert w.who(SUMMARY) == ["Tea", "Ted"]
    assert de.due(w.db, SUMMARY, RESUB + H) == []
    w.db.query(RunStudent).delete()
    w.db.commit()
    assert w.who(SUMMARY) == ["Tea", "Ted"]


def test_published_a_day_after_the_deadline_sends_no_summary(w):
    w.set(w.mp, is_published=False)
    assert w.who(SUMMARY, D + DAY - SEC) == []
    w.set(w.mp, is_published=True)
    assert w.who(SUMMARY, D + DAY - SEC) == ["Tea"]
    assert w.who(SUMMARY, D + DAY) == []


def _summary(w):
    return de.summary(w.db, w.mp.id, D)._asdict()


def test_summary_lines(w):
    late, n = D + SEC, {}
    for name in ("on time", "at the deadline", "late only", "rejected", "accepted", "rejected then late", "revised late", "off"):
        n[name] = w.group(name)
        w.student(name.replace(" ", "."), n[name])
    w.report(n["on time"])
    w.report(n["at the deadline"], at=D)
    w.report(n["late only"], at=late)
    w.report(n["rejected"], "rejected")
    w.report(n["accepted"], "accepted")
    w.report(n["rejected then late"], "rejected")
    w.report(n["rejected then late"], at=late)
    w.report(n["revised late"], "minor_revision")
    w.report(n["revised late"], "accepted", at=late, revised=True)
    w.set(n["off"], is_disabled=True)
    assert _summary(w) == {
        "missing": ["Group A", "Group B", "late only", "rejected then late"], "rejected": ["rejected"],
        "handed_in": 4, "waiting": 4, "ungrouped": 0}


def test_summary_leaves_out_groups_nobody_can_hand_in_for(w):
    w.set(w.bo, is_disabled=True)
    empty = w.group("Empty")
    w.db.commit()
    assert _summary(w)["missing"] == ["Group A"]
    _other_run(w)
    assert _summary(w)["missing"] == ["Group A"]                    # adam is still there
    w.set(w.enrolment(w.adam), is_active=False)
    assert _summary(w)["missing"] == []
    w.report(empty)
    assert (_summary(w)["handed_in"], _summary(w)["waiting"]) == (1, 1)


def test_summary_counts_students_without_a_group_who_could_hand_in(w):
    for name in ("cleo", "cato", "cyril", "cora"):
        w.student(name)
    by = {u.full_name: u for u in w.db.query(User)}
    w.set(by["Cato"], is_disabled=True)
    w.set(w.enrolment(by["Cyril"]), is_active=False)
    assert _summary(w)["ungrouped"] == 2


def test_summary_names_are_in_order(w):
    for name in ("Group D", "Group C"):
        w.student(name.replace(" ", "."), w.group(name))
    w.db.commit()
    assert _summary(w)["missing"] == ["Group A", "Group B", "Group C", "Group D"]


def test_the_log_read_takes_any_number_of_people(w):
    # Postgres takes at most 65,535 values in one statement.
    w.row(NEW_MP, sent=D - 2 * DAY, deadline=D)
    told = de._told(w.db, [NEW_MP], set(range(10**6, 10**6 + 70_000)) | {w.anna.id}, {w.mp.id})
    assert [t.deadline for t in told[(w.anna.id, w.mp.id)]] == [D]
