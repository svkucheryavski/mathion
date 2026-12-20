"""The deadline emails as the sender sends them: checked again, with the date, names and counts of that moment."""
import asyncio
import smtplib
from datetime import timedelta
from types import SimpleNamespace

import pytest

from mathion import auth_cleanup, deadline_emails as de
from mathion.models import RunStudent
from mathion.models_auth import NotificationLogEntry
from mathion.notifications import dispatcher
from mathion.notifications.mailer import MemoryMailer
from tests.conftest import set_site
from tests.test_deadline_emails import (  # noqa: F401 (w is a fixture)
    D, DAY, FIRST, H, HARD, NEW_EVAL, NEW_MP, RESUB, REVISION, SUMMARY, w,
)

NOW = D - DAY
SKIPPED = "skipped: no longer due"


def send(w, now=NOW, mailer=None, mode="memory"):
    """One turn of the sender; returns the bodies sent."""
    mailer = mailer or MemoryMailer()
    state = SimpleNamespace(settings=SimpleNamespace(email_mode=mode, secret_key="s" * 48), mailer=mailer)
    dispatcher._tick_once(state, now)
    w.db.expire_all()
    return [m.get_content() for m in mailer.sent]


@pytest.mark.parametrize("zone,date", [
    ("Europe/Copenhagen", "14 Jan 2027 at 23:59."), ("", "14 Jan 2027 at 22:59 UTC."),
])
def test_a_reminder_names_the_date_in_the_sites_zone(w, zone, date):
    set_site(w.db, time_zone=zone)
    row = w.row(FIRST, deadline=D)
    (body,) = send(w)
    assert f"hasn't handed in the report for the mini-project \"Vectors\"" in body and f"It is due on {date}" in body
    assert row.sent_at == NOW


def test_the_saved_zone_is_used_with_a_mail_server_too(w, monkeypatch):
    set_site(w.db, time_zone="Europe/Copenhagen", email_on=True, smtp_host="mail.uni.dk", email_from="m@uni.dk",
             email_off_at=None, email_on_at=None)
    mailer = MemoryMailer()
    monkeypatch.setattr(dispatcher, "build_mailer", lambda view, secret, mode: mailer)
    w.row(FIRST, deadline=D)
    assert "14 Jan 2027 at 23:59." in send(w, mailer=mailer, mode="disabled")[0]


def _leave_the_group(w):
    w.set(w.db.query(RunStudent).filter_by(user_id=w.anna.id).one(), group_id=None)


@pytest.mark.parametrize("change,now", [
    (lambda w: w.report(w.a), NOW),
    (lambda w: w.set(w.mp, soft_deadline=D + H), NOW),
    (_leave_the_group, NOW),
    (lambda w: None, D - 6 * H),
    (lambda w: None, D + 3 * DAY),                       # the mail server was down meanwhile
])
def test_a_reminder_that_is_no_longer_due_is_dropped(w, change, now):
    row = w.row(FIRST, deadline=D)
    change(w)
    assert send(w, now) == []
    w.db.refresh(row)
    assert (row.error, row.sent_at, row.retry_count) == (SKIPPED, None, 0)


def test_a_mail_server_that_was_down_sends_no_old_reminder(w):
    class Down(MemoryMailer):
        def session(self):
            raise smtplib.SMTPConnectError(421, b"down")
    row = w.row(FIRST, deadline=D)
    assert send(w, NOW, Down()) == []
    assert (row.error, row.sent_at) == (None, None)
    assert send(w, NOW + 3 * DAY) == []
    assert row.error == SKIPPED


def test_a_reminder_after_a_rejected_report(w):
    w.report(w.a, "rejected")
    w.row(FIRST, deadline=D)
    assert "Your group needs to hand in a new report for" in send(w)[0]


def test_a_reminder_after_a_moved_deadline(w):
    w.row(FIRST, deadline=D - 2 * DAY, sent=D - 4 * DAY)
    w.row(FIRST, deadline=D)
    (body,) = send(w)
    assert "The deadline has moved: it is now due on 14 Jan 2027 at 22:59 UTC." in body


def test_a_reminder_about_the_revision(w):
    w.report(w.a, "major_revision")
    w.row(REVISION, deadline=RESUB)
    (body,) = send(w, RESUB - DAY)
    assert "hasn't handed in the revised report" in body and "It is due on 24 Jan 2027 at 22:59 UTC." in body


def test_queued_and_sent_once(w):
    de.queue(w.db, FIRST, NOW)
    assert len(send(w)) == 3
    assert de.queue(w.db, FIRST, NOW + H) == 0 and send(w, NOW + H) == []


# --- the two emails we already sent before ---

def test_new_mini_project_names_the_date_it_has_when_sent(w):
    w.set(w.mp, soft_deadline=None)
    row = w.row(NEW_MP)
    w.set(w.mp, soft_deadline=D)
    (body,) = send(w, D - 2 * DAY)
    assert "The report is due on 14 Jan 2027 at 22:59 UTC." in body
    assert row.payload == {"run_id": w.run.id, "mini_project_id": w.mp.id, "deadline": D.isoformat()}
    assert w.who(FIRST) == ["Adam", "Bo"]                # Anna was told this date two days before


def test_new_evaluation_names_the_revision_date(w):
    sub = w.report(w.a, "minor_revision")
    row = w.row(NEW_EVAL, evaluation_id=w.evaluation(sub).id, submission_id=sub.id, result="minor_revision")
    assert "The revised report is due on 24 Jan 2027 at 22:59 UTC." in send(w)[0]
    assert row.payload["deadline"] == RESUB.isoformat() and row.payload["result"] == "minor_revision"


def test_no_date_when_there_is_none_to_name(w):
    sub = w.report(w.a, "accepted")
    rows = [w.row(NEW_EVAL, evaluation_id=w.evaluation(sub).id, submission_id=sub.id, result="accepted"),
            w.row(NEW_MP, w.bo)]
    bodies = send(w, D + H)                              # the first deadline has passed
    assert len(bodies) == 2 and not [b for b in bodies if "due on" in b]
    assert all(r.sent_at is not None and "deadline" not in r.payload for r in rows)


def test_a_failed_send_leaves_the_row_as_it_was(w):
    class Fails(MemoryMailer):
        def send(self, msg):
            raise smtplib.SMTPDataError(451, b"later")
    row = w.row(NEW_MP)
    before = dict(row.payload)
    assert send(w, NOW, Fails()) == []
    assert (row.payload, row.sent_at, row.retry_count) == (before, None, 1)


# --- the summary ---

def test_the_summary_has_the_numbers_of_the_moment_it_is_sent(w):
    row = w.row(SUMMARY, w.tea, deadline=D)
    w.report(w.b, at=D - H)
    (body,) = send(w, D + H)
    assert ("was 14 Jan 2027 at 22:59 UTC.\n\nNot handed in by the deadline (1): Group A\nHanded in: 1 group\n"
            "Waiting for an evaluation: 1 report\n\nOpen it: ") in body
    assert row.sent_at is not None


def test_a_summary_waits_for_its_own_deadline(w):
    row = w.row(SUMMARY, w.tea, deadline=D)
    w.set(w.mp, soft_deadline=D + 15 * timedelta(minutes=1))   # both dates are in their sending time
    assert send(w, D + H) == []
    assert row.error == SKIPPED


def test_no_email_names_the_hard_deadline(w):
    sub = w.report(w.b, "minor_revision")
    w.row(FIRST, deadline=D)
    w.row(NEW_MP, w.adam)
    w.row(NEW_EVAL, w.bo, evaluation_id=w.evaluation(sub).id, submission_id=sub.id, result="minor_revision")
    bodies = send(w)
    w.row(SUMMARY, w.tea, deadline=D)
    bodies += send(w, D + H)
    w.row(REVISION, w.bo, deadline=RESUB, sent=None)
    bodies += send(w, RESUB - DAY)
    assert len(bodies) == 5 and "revised report for" in bodies[-1]
    assert not [b for b in bodies if "19 Jan" in b or "hard" in b.lower()]


# --- the loop ---

def _loop(monkeypatch, *, stop_in):
    state, seen = SimpleNamespace(), []

    def step(name):
        def run(st, now):
            seen.append(name)
            if name == stop_in or len(seen) > 9:
                st.shutdown.set()
            return 0
        return run
    monkeypatch.setattr(dispatcher, "TICK_SLEEP_SECONDS", 0)
    monkeypatch.setattr(dispatcher, "_tick_once", step("tick"))
    monkeypatch.setattr(auth_cleanup, "cleanup_if_due", step("cleanup"))
    monkeypatch.setattr(de, "queue_if_due", step("look"))

    async def go():
        state.shutdown = asyncio.Event()
        await dispatcher.run_forever(SimpleNamespace(state=state))
    asyncio.run(go())
    return seen


@pytest.mark.parametrize("stop_in,seen", [
    ("look", ["tick", "cleanup", "look"]), ("cleanup", ["tick", "cleanup"]), ("tick", ["tick"]),
])
def test_the_loop_looks_for_deadlines_next_to_the_cleanup(monkeypatch, stop_in, seen):
    assert _loop(monkeypatch, stop_in=stop_in) == seen


def test_a_failing_look_does_not_stop_the_loop(monkeypatch, caplog):
    state, ticks = SimpleNamespace(settings=None), []
    monkeypatch.setattr(dispatcher, "TICK_SLEEP_SECONDS", 0)
    monkeypatch.setattr(auth_cleanup, "cleanup_if_due", lambda st, now: None)
    monkeypatch.setattr(de, "load_site", lambda db: 1 / 0)
    monkeypatch.setattr(de.settings, "email_mode", "disabled")

    def tick(st, now):
        ticks.append(now)
        if len(ticks) == 2:
            st.shutdown.set()
        return 0
    monkeypatch.setattr(dispatcher, "_tick_once", tick)

    async def go():
        state.shutdown = asyncio.Event()
        await dispatcher.run_forever(SimpleNamespace(state=state))
    asyncio.run(go())
    assert len(ticks) == 2 and "the look for deadline emails failed" in caplog.text
