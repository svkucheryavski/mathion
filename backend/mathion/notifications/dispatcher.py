import asyncio, fcntl, logging, smtplib
from dataclasses import dataclass, replace
from datetime import datetime, timezone, timedelta
from pathlib import Path

from sqlalchemy import and_, not_, select, update
from sqlalchemy.exc import (DBAPIError, InterfaceError, NoResultFound, OperationalError, PendingRollbackError,
                            SQLAlchemyError, TimeoutError as PoolTimeout)
from sqlalchemy.orm import joinedload
from sqlalchemy.orm.exc import ObjectDeletedError, StaleDataError

from mathion import auth_cleanup, deadline_emails
from mathion.branding import load_branding
from mathion.config import settings
from mathion.database import SessionLocal
from mathion.models import ROLE_CO, ROLE_MAIN, Course, CourseAdmin, Evaluation, Run, RunTeacher, CourseVersion, MiniProject, Submission
from mathion.models_auth import User, NotificationLogEntry, SiteSettings

from mathion.site_settings import get_row, load as load_site

from .errors import classify
from .mailer import DEV_MODES, build_mailer, logs_in
from .smtp_errors import SMTP_FAILURES, SmtpFailure, closed_after, closing, describe, sender_side, stops_the_batch
from .templates import render, _build_email_message, RenderContext, COURSE_ADMIN_ASSIGNED, COURSE_CO_ADMIN_ADDED


logger = logging.getLogger("mathion.notifications")


def acquire_singleton_lock(settings):
    """Fail loud if another process holds the lock.

    Returns the open fd; caller releases it explicitly (more reliable than
    atexit, which may not fire on SIGKILL/OOM — kernel cleanup releases the
    flock there). The try/finally + success flag guards against fd leaks if
    fcntl.flock raises ANY exception other than BlockingIOError (e.g. OSError
    from stale NFS, EBADF, EINTR on uncommon kernels)."""
    lock_path = Path(settings.dispatcher_lock_path)
    fd = open(lock_path, "w")
    success = False
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError(
                f"Another Mathion dispatcher process holds {lock_path}. "
                "Mathion does not support multi-worker dispatchers yet. "
                "Run with --workers 1 or stop the other process."
            )
        success = True
        return fd
    finally:
        if not success:
            fd.close()


SKIPPED_OFF = "skipped: email was off"
# A course email: the role its person must still hold, and the skip reason when they do not.
COURSE_KINDS = {
    COURSE_ADMIN_ASSIGNED: (ROLE_MAIN, "no longer admin"),
    COURSE_CO_ADMIN_ADDED: (ROLE_CO, "no longer co-admin"),
}
BATCH_SIZE = 20                                # inlined (was env var in rev 1)
MAX_ATTEMPTS = 5                               # inlined
BACKOFF_SECONDS = [300, 1800, 7200, 21600]     # inlined: 5m, 30m, 2h, 6h (4 entries == MAX_ATTEMPTS - 1)


# Deadline emails that no longer hold are dropped with this reason.
NO_LONGER_DUE = "no longer due"
# Student emails of a run whose version is disabled are dropped with this reason.
VERSION_DISABLED = "version disabled"
STUDENT_RUN_KINDS = ("evaluation_received", "mini_project_published", "run_enrolled")


def skip_reason(db, row: NotificationLogEntry, now: datetime) -> str | None:
    """Why a queued row should not be sent any more, or None (D5).

    A deadline email is asked again whether it is due.

    A student's run email is dropped while the run's version is disabled; enabling
    the version again does not bring back an email dropped meanwhile.

    Of the rest, only the two course emails are checked (main admin, co-admin): they read
    the course's current state at send time, so a person who no longer holds
    that role, a disabled account or a deleted course gets no mail.

    Rev 11: a reason is checked again under the course's row lock, which the
    panel's assign and a co-admin add hold while they look for a pending email
    (`course_admin_email.pending`), so a skip can't cross a re-assign: the person put
    back gets this email. A row still to send holds no lock while it is sent:
    the first look takes none, and a second look that clears the row ends its
    transaction, so a slow mail server never holds up the panel. Enabling an
    account takes no course lock, so an enable just after the second look
    still loses that email, as D5's skip at send time says."""
    if row.kind in deadline_emails.KINDS:
        return None if deadline_emails.still_due(db, row, now) else NO_LONGER_DUE
    if row.kind in STUDENT_RUN_KINDS:
        return VERSION_DISABLED if _version_disabled(db, row) else None
    if row.kind not in COURSE_KINDS:
        return None
    reason = _skip_check(db, row, fresh=False)
    if reason is None or reason == "course gone":
        return reason
    _lock_course(db, row.payload["course_id"])
    reason = _skip_check(db, row, fresh=True)
    if reason is None:
        db.commit()  # nothing to write: only lets go of the course lock
    return reason


def _version_disabled(db, row: NotificationLogEntry) -> bool:
    """True when the payload's run is on a disabled version; a missing run or bad payload is left to the send."""
    run_id = row.payload.get("run_id") if isinstance(row.payload, dict) else None
    if type(run_id) is not int:
        return False
    run = db.get(Run, run_id, populate_existing=True)
    if run is None:
        return False
    version = db.get(CourseVersion, run.version_id, populate_existing=True)
    return version is not None and version.is_disabled


def _lock_course(db, course_id: int) -> None:
    db.execute(select(Course.id).where(Course.id == course_id).with_for_update())


def _skip_check(db, row: NotificationLogEntry, *, fresh: bool) -> str | None:
    # `fresh` reloads what the first look cached, since the lock may have
    # waited out a commit that changed it.
    course = db.get(Course, (row.payload or {}).get("course_id"), populate_existing=fresh)
    if course is None:
        return "course gone"
    user = db.get(User, row.user_id, populate_existing=fresh)
    if user is None or user.is_disabled:
        return "recipient disabled"
    role, gone = COURSE_KINDS[row.kind]
    holds = db.execute(
        select(CourseAdmin.id).where(CourseAdmin.course_id == course.id,
                                     CourseAdmin.user_id == row.user_id,
                                     CourseAdmin.role == role)
    ).first()
    return gone if holds is None else None


def _actor_name(db, row: NotificationLogEntry) -> str | None:
    """Who acted, read now; none for an old row, a deleted account, or the recipient themselves."""
    actor_id = (row.payload or {}).get("actor_id")
    if actor_id is None or actor_id == row.user_id:
        return None
    actor = db.get(User, actor_id)
    return actor.full_name if actor is not None else None


# The run emails that list the run's teachers.
_LISTS_TEACHERS = ("run_enrolled", "run_teacher_assigned")


def _teacher_names(db, run_id: int, recipient_id: int) -> list[str]:
    """The run's other active teachers with a name, in the order they were added."""
    names = db.execute(
        select(User.full_name).join(RunTeacher, RunTeacher.user_id == User.id)
        .where(RunTeacher.run_id == run_id, RunTeacher.user_id != recipient_id, User.is_disabled.is_(False))
        .order_by(RunTeacher.id)
    ).scalars().all()
    return [n for n in names if n]


def _deadline_fields(db, row: NotificationLogEntry, now: datetime) -> dict:
    """The date an email names, read now, with what the reminders say about it."""
    if row.kind in deadline_emails.KINDS:
        due = datetime.fromisoformat(row.payload["deadline"])
        if row.kind == deadline_emails.MINI_PROJECT_SUMMARY:
            return dict(due=due, summary=deadline_emails.summary(db, row.payload["mini_project_id"], due))
        return dict(due=due, moved=deadline_emails.told_another_date(db, row),
                    rejected=deadline_emails.last_rejected(db, row))
    return dict(due=deadline_emails.deadline_to_name(db, row, now))


def _build_render_context(db, row: NotificationLogEntry, site_name: str = "Mathion", time_zone: str = "", *,
                          now: datetime) -> RenderContext:
    payload = row.payload or {}
    if row.kind in COURSE_KINDS:
        course = db.get(Course, payload["course_id"])
        if course is None:
            raise LookupError(f"referent missing: course:{payload['course_id']}")
        user = db.get(User, row.user_id)
        if user is None:
            raise LookupError(f"referent missing: user:{row.user_id}")
        return RenderContext(user=user, base_url=settings.base_url, course=course, site_name=site_name,
                             actor_name=_actor_name(db, row))
    if "run_id" not in payload:
        raise KeyError(f"payload missing run_id for kind={row.kind!r}")

    # (1) Run — eager-load the version+course chain so the @property doesn't fan out.
    run = db.execute(
        select(Run)
        .options(joinedload(Run.version).joinedload(CourseVersion.course))
        .where(Run.id == payload["run_id"])
    ).scalar_one_or_none()
    if run is None:
        raise LookupError(f"referent missing: run:{payload['run_id']}")

    # (2) User — the recipient.
    user = db.get(User, row.user_id)
    if user is None:
        raise LookupError(f"referent missing: user:{row.user_id}")

    # (3) MiniProject if present in payload.
    mp = None
    if "mini_project_id" in payload:
        mp = db.execute(
            select(MiniProject)
            .options(joinedload(MiniProject.block))
            .where(MiniProject.id == payload["mini_project_id"])
        ).scalar_one_or_none()
        if mp is None:
            raise LookupError(f"referent missing: mini_project:{payload['mini_project_id']}")

    # (4) Submission if present in payload.
    sub = None
    if "submission_id" in payload:
        sub = db.get(Submission, payload["submission_id"])
        if sub is None:
            raise LookupError(f"referent missing: submission:{payload['submission_id']}")

    # (5) The run's other teachers, only for the emails that list them.
    teachers = _teacher_names(db, run.id, row.user_id) if row.kind in _LISTS_TEACHERS else []

    # (6) The evaluation's current result, else the one queued.
    result = payload.get("result")
    if "evaluation_id" in payload:
        result = db.scalar(select(Evaluation.result).where(Evaluation.id == payload["evaluation_id"])) or result

    return RenderContext(user=user, run=run, base_url=settings.base_url, mp=mp, sub=sub, site_name=site_name,
                         actor_name=_actor_name(db, row), teacher_names=teachers,
                         result=result, time_zone=time_zone, **_deadline_fields(db, row, now))


@dataclass
class TickResult:
    processed: int = 0
    sent: int = 0
    failure: SmtpFailure | None = None  # D9c: a failure on the server's side stopped the batch
    refused: SmtpFailure | None = None  # D9c, extended: a message was refused after the body
    connected: bool = False  # the session opened (and logged in, when one happens): the server's side works
    past_sender: bool = False  # a message got past the sender: the server takes the From


# D9d: the start of the card's refusal sentences (refusal_on_card).
REFUSED_PREFIX = "The mail server refused a message: "

# D9c, extended (the user's sentence, 2026-11-12): a relay that takes no mail
# for other addresses refuses every recipient.
EVERYONE_REFUSED = ("The mail server refused every recipient: check that it lets Mathion send to "
                    "other addresses.")


def off_interval_for(view) -> tuple[datetime, datetime | None] | None:
    """D10a: `[email_off_at, email_on_at)`, or None when there is none (a
    copied "on" has both times NULL)."""
    if view.email_off_at is None:
        return None
    return (view.email_off_at, view.email_on_at)


def _where(mailer, view=None) -> dict:
    """What `describe` says a failure was about: the saved settings when the
    loop has them, else the mailer's own."""
    if view is not None:
        return dict(host=view.smtp_host, port=view.smtp_port, sender=view.email_from,
                    encryption=view.smtp_encryption, timeout=getattr(mailer, "timeout", 20))
    return dict(host=getattr(mailer, "host", ""), port=getattr(mailer, "port", 0),
                sender=getattr(mailer, "sender", ""), encryption=getattr(mailer, "encryption", ""),
                timeout=getattr(mailer, "timeout", 20))


def _passed_over(row_id: int) -> None:
    """A row deleted while it was handled (its account deleted, which cascades)
    has nothing left to send or retry: one info line, whichever step found it.
    With no version counter on any model, a StaleDataError at a commit means
    exactly this: the UPDATE found the row gone."""
    logger.info("notification id=%s is gone; passed over", row_id)


def _database_trouble(exc: BaseException) -> str | None:
    """"stop" for a lost connection or a full pool, "wait" for a passing database error, else None."""
    if isinstance(exc, PoolTimeout) or (isinstance(exc, DBAPIError) and exc.connection_invalidated):
        return "stop"
    if isinstance(exc, (OperationalError, InterfaceError)):
        return "wait"
    return None


def _charge(db, row_id: int, send_exc: BaseException, failure: SmtpFailure | None,
            now: datetime) -> None:
    """Charge one failed message: a retry with its back-off, or a permanent
    error. A mail-server failure is stored and logged only as its class, code
    and sentence (D9b: servers can echo credentials); Mathion's own errors (a
    missing referent) keep their text."""
    db.rollback()                       # clear any partial in-memory state
    row_db = db.get(NotificationLogEntry, row_id)
    if row_db is None:
        _passed_over(row_id)
        return
    row_db.retry_count = (row_db.retry_count or 0) + 1

    kind = classify(send_exc)
    exhausted = row_db.retry_count >= MAX_ATTEMPTS
    if kind == 'permanent' or exhausted:
        error_msg = failure.text() if failure is not None else str(send_exc)[:500]
        if exhausted and kind != 'permanent':
            row_db.error = f"max attempts: {error_msg[:480]}"
        else:
            row_db.error = error_msg
        row_db.next_attempt_at = None
        logger.warning("notification id=%s flagged permanently: %s",
                       row_id, row_db.error)
        if failure is None:
            # The class only: an error's text or traceback can quote what it
            # failed on (the row's error above keeps Mathion's own text).
            logger.error("notification id=%s permanent-error detail: %s", row_id, type(send_exc).__name__)
    else:
        idx = min(row_db.retry_count - 1, len(BACKOFF_SECONDS) - 1)
        row_db.next_attempt_at = now + timedelta(seconds=BACKOFF_SECONDS[idx])
    try:
        db.commit()
    except StaleDataError:
        db.rollback()
        _passed_over(row_id)
    except SQLAlchemyError:
        # The id comes from the caller: after a failed flush the row can't be read.
        logger.exception("commit failed updating retry state: id=%s", row_id)
        db.rollback()


def refusal_on_card(send_exc: BaseException, failure: SmtpFailure | None, sender: str, *,
                    has_login: bool) -> SmtpFailure | None:
    """D9c, extended (user 2026-11-05): a 5xx refusal after the message body,
    as the Email card says it. Microsoft 365 refuses a From the login may not
    send as only here; each such message is retried on its own (`classify`).
    A content filter refuses here too, so the login's sentence is hedged; a
    server without a login is asked about the From (the user's, 2026-11-12)."""
    if (failure is None or not isinstance(send_exc, smtplib.SMTPDataError)
            or failure.code is None or not 500 <= failure.code <= 599):
        return None
    if has_login:
        sentence = (f"{REFUSED_PREFIX}check that the login may send as {sender} "
                    "and that it accepts Mathion's messages.")
    else:
        sentence = f"{REFUSED_PREFIX}check that it accepts mail from {sender} without a login."
    return SmtpFailure(failure.cls, failure.code, sentence, False)


def _run(db, mailer, *, now: datetime, off_interval=None, log_failures: bool = True,
         view=None, site_name: str = "Mathion", time_zone: str = "") -> TickResult:
    """One batch. Each row's success-path and error-path commit are wrapped in
    separate try blocks with explicit rollback on commit failure, so a poisoned
    session never blocks the batch.

    `off_interval` (D10a) leaves out rows born while email was off, and
    closes them once email is back on. A failure on the mail server's side
    (D9c) stops the batch without charging any message (a 421 charges its
    own) and comes back in the result;
    `log_failures` logs it here (direct `tick()` callers), otherwise the loop
    logs it once per change (D9d)."""
    query = (
        select(NotificationLogEntry)
        .where(NotificationLogEntry.sent_at.is_(None))
        .where(NotificationLogEntry.error.is_(None))
        .where((NotificationLogEntry.next_attempt_at.is_(None)) |
               (NotificationLogEntry.next_attempt_at <= now))
    )
    if off_interval is not None and off_interval[0] is not None:
        off_at, on_at = off_interval
        born_off = NotificationLogEntry.created_at >= off_at
        if on_at is not None:
            born_off = and_(born_off, NotificationLogEntry.created_at < on_at)
        # created_at is the transaction's start, so a row begun while off and
        # committed after the turn-on is left out and closed too. After a later
        # turn-off (on_at < off_at) this matches nothing.
        query = query.where(not_(born_off))
        if on_at is not None:
            # A late commit from the off interval is closed, not left open.
            closed = db.execute(
                update(NotificationLogEntry)
                .where(NotificationLogEntry.sent_at.is_(None), NotificationLogEntry.error.is_(None), born_off)
                .values(error=SKIPPED_OFF)
            )
            if closed.rowcount:
                db.commit()
                logger.info("closed %d messages queued while email was off", closed.rowcount)
    rows = db.execute(
        query.order_by(NotificationLogEntry.created_at.asc(),
                       NotificationLogEntry.id.asc())  # PK tie-breaker for stable ordering
        .limit(BATCH_SIZE)
    ).scalars().all()

    result = TickResult()
    if not rows:
        return result

    # Acquire SMTP session for the whole batch. If acquisition itself fails
    # (server down, AUTH error, TLS, an unreadable password), it is the server's
    # side (D9c): return without touching row state, so these failures do NOT
    # consume per-row retry budget.
    #
    # Defensive __exit__ call: SMTPMailer.session() today is a @contextmanager
    # generator whose try/finally cleans up on __enter__ failure (the exception
    # unwinds through the generator). But the Mailer.session() ABC is typed
    # AbstractContextManager[None] — a future class-based Mailer subclass with
    # an __enter__ that raises mid-init would NOT have Python call __exit__ on
    # it (the `with`-statement contract). Explicit __exit__ here is the belt-
    # and-suspenders for that future case.
    session_cm = None
    try:
        session_cm = mailer.session()
        session_cm.__enter__()
    except Exception as session_exc:
        if session_cm is not None:
            try:
                session_cm.__exit__(type(session_exc), session_exc, session_exc.__traceback__)
            except Exception:
                # No exc_info: the cleanup error can carry the server's reply (D9b).
                logger.warning("notifications: session __exit__ raised during acquire-failure cleanup")
        failure = describe(session_exc, recipient="", **_where(mailer, view))
        result.failure = replace(failure, batch_level=True)
        if log_failures:
            logger.warning("notifications: failed to acquire mailer session (%s rows queued): %s",
                           len(rows), result.failure.text())
        return result
    result.connected = True
    sender = _where(mailer, view)["sender"]
    # Only a tick with saved settings records its result (_record).
    has_login = view is not None and logs_in(view.smtp_username, view.smtp_encryption)
    # D9c, extended: messages that reached the server, and the addresses it
    # refused at the recipient with a 5xx. Two or more addresses, every
    # message refused: the relay is refusing everyone.
    attempts, rcpt_refusals, refused_to, first_rcpt = 0, 0, set(), None
    cut_short = False

    # The ids are taken while the rows are loaded: a commit expires them, and
    # a row deleted meanwhile can't be read again to name it.
    batch = [(r.id, r) for r in rows]
    try:
        for row_id, row in batch:
            result.processed += 1
            # D5: a row that should no longer be sent is closed here, not via
            # the error path (no retry count, no "flagged permanently" warning).
            try:
                reason = skip_reason(db, row, now)
            except ObjectDeletedError:
                db.rollback()
                _passed_over(row_id)
                continue
            except SQLAlchemyError:
                logger.exception("skip check failed (will retry): id=%s", row_id)
                db.rollback()
                continue
            if reason is not None:
                row.error = f"skipped: {reason}"
                try:
                    db.commit()
                    logger.info("notification id=%s skipped: %s", row_id, reason)
                except StaleDataError:
                    db.rollback()
                    _passed_over(row_id)
                except SQLAlchemyError:
                    logger.exception("commit failed marking skip (will retry): id=%s", row_id)
                    db.rollback()
                continue
            send_exc: BaseException | None = None
            recipient = ""
            reached = False  # the server heard of this message
            try:
                ctx = _build_render_context(db, row, site_name, time_zone, now=now)
                recipient = ctx.user.email or ""
                subject, body = render(row.kind, ctx)
                msg = _build_email_message(subject, body, ctx, kind=row.kind, sender=mailer.sender)
                reached = True
                mailer.send(msg)
            except Exception as exc:
                trouble = _database_trouble(exc)
                if trouble is not None:
                    # The database, not the message: left for the next tick.
                    logger.exception("building the email failed (will retry): id=%s", row_id)
                    db.rollback()
                    if trouble == "stop":
                        break
                    continue
                send_exc = exc
                if isinstance(exc, smtplib.SMTPNotSupportedError) or not isinstance(exc, SMTP_FAILURES):
                    # smtplib stopped it, or it broke while being built.
                    reached = False
            attempts += reached

            if send_exc is None or isinstance(send_exc, (smtplib.SMTPRecipientsRefused, smtplib.SMTPDataError)):
                # smtplib names the recipients and the body only after the
                # server took the sender (D9d, rev 8).
                result.past_sender = True
            if send_exc is None:
                # Success branch — stamp sent_at + commit; on commit failure
                # rollback and treat as transient (row stays unsent, retried next tick).
                row.sent_at = now
                if row.kind in (deadline_emails.NEW_MINI_PROJECT, deadline_emails.NEW_EVALUATION) and ctx.due:
                    # The date it named, so a reminder for the same date is not sent.
                    row.payload = {**row.payload, "deadline": ctx.due.isoformat()}
                try:
                    db.commit()
                    result.sent += 1
                except StaleDataError:
                    # Sent, then deleted before its commit: nothing to send
                    # again, and it went, so the server works (Set up D6).
                    db.rollback()
                    result.sent += 1
                    _passed_over(row_id)
                except SQLAlchemyError as cexc:
                    logger.exception("commit failed after successful send (will retry): id=%s", row_id)
                    db.rollback()
                    # We can't un-send the email; on next tick we re-claim and re-send (at-least-once).
                    # Leave row's in-memory state to be expired by the rollback.
                continue

            failure = (describe(send_exc, recipient=recipient, **_where(mailer, view))
                       if isinstance(send_exc, SMTP_FAILURES) else None)
            if failure is not None and closing(send_exc):
                # A 421 (the user's call): charged, so a message the server
                # always closes on fails out; the batch stops and backs off.
                _charge(db, row_id, send_exc, failure, now)
                result.failure = failure
                if log_failures:
                    logger.warning("notifications: sending stopped (%s): %s", row_id, failure.text())
                break
            if failure is not None and stops_the_batch(send_exc, sender=sender):
                # D9c: the server's side (login, TLS, the sender, the password).
                # No message is charged; the loop retries after its back-off.
                db.rollback()
                result.processed -= 1
                result.failure = failure
                if log_failures:
                    logger.warning("notifications: sending stopped (%s): %s", row_id, failure.text())
                break

            # Error branch — failure path.
            if (isinstance(send_exc, smtplib.SMTPRecipientsRefused) and failure is not None
                    and failure.code is not None and 500 <= failure.code <= 599):
                rcpt_refusals += 1
                refused_to.add(recipient)   # stored lowercased
                first_rcpt = first_rcpt or failure
            result.refused = refusal_on_card(send_exc, failure, sender, has_login=has_login) or result.refused
            _charge(db, row_id, send_exc, failure, now)
            after = closed_after(send_exc)
            if isinstance(after, smtplib.SMTPResponseException):
                # A 421 at the reset: the message keeps its refusal; the batch backs off.
                result.failure = describe(after, recipient=recipient, **_where(mailer, view))
                if log_failures:
                    logger.warning("notifications: sending stopped (%s): %s", row_id, result.failure.text())
                break
            if isinstance(send_exc, smtplib.SMTPServerDisconnected) or after is not None:
                # D9c: a disconnect or a hang-up at the reset ends the batch.
                result.connected = False
                cut_short = True
                break
        if first_rcpt is not None and len(refused_to) >= 2 and rcpt_refusals == attempts and not cut_short:
            result.refused = SmtpFailure(first_rcpt.cls, first_rcpt.code, EVERYONE_REFUSED, False)
    finally:
        try:
            session_cm.__exit__(None, None, None)
        except Exception:
            logger.exception("notifications: session close raised (ignored)")
    return result


def tick(db, mailer, *, now: datetime, off_interval=None) -> int:
    """Run one dispatch tick with this mailer. Returns rows processed. With no
    `off_interval` it behaves as before the panel's Settings (D10's seam)."""
    return _run(db, mailer, now=now, off_interval=off_interval).processed


BACKOFF_FIRST_MINUTES = 5    # D9c: after a failure on the server's side, wait
BACKOFF_MAX_MINUTES = 60     # 5 min, doubling up to an hour


# What the tick's mailer was built from, and the failure state it read: a
# panel save that changed any of these during the attempt wins over the tick.
_TICK_FIELDS = ("email_on", "smtp_host", "smtp_port", "smtp_encryption", "smtp_skip_cert_check",
                "smtp_username", "smtp_password_sealed", "email_from",
                "send_failure_message", "send_failure_at", "send_retry_at", "send_backoff_step")


def _fresh_row(db, view):
    """The settings row, locked and re-read; None when a save changed it since
    `view` was loaded."""
    db.commit()  # end the tick's transaction, so the read below is fresh
    get_row(db)
    row = db.execute(select(SiteSettings).where(SiteSettings.id == 1).with_for_update()
                     .execution_options(populate_existing=True)).scalar_one()
    if any(getattr(row, f) != getattr(view, f) for f in _TICK_FIELDS):
        db.rollback()
        return None
    return row


def _record(db, view, result: TickResult, now: datetime) -> None:
    """D9c, D9d: store a failure on the server's side with its back-off, or
    record a successful send (Set up D6) and clear the stored failure."""
    if result.failure is not None:
        row = _fresh_row(db, view)
        if row is None:
            return
        sentence = result.failure.sentence
        if row.send_failure_message != sentence:
            logger.warning("notifications: sending is failing: %s", result.failure.text())
            row.send_failure_at = now
        row.send_failure_message = sentence
        step = row.send_backoff_step or 0
        wait = min(BACKOFF_FIRST_MINUTES * 2 ** min(step, 6), BACKOFF_MAX_MINUTES)
        row.send_retry_at = now + timedelta(minutes=wait)
        row.send_backoff_step = min(step + 1, 6)
        db.commit()
    elif result.sent:
        _record_sent(db, view, now)
    elif result.refused is not None:
        # Refusals and nothing through: the card says so, the queue goes on.
        record_send_outcome(db, view, result.refused, now)
    elif result.connected:
        record_connected(db, view, past_sender=result.past_sender)


def _clear_failure(row) -> None:
    # D9c, D9d: the red line and the queue's back-off go together.
    row.send_failure_message = row.send_failure_at = row.send_retry_at = None
    row.send_backoff_step = 0


def _nothing_stored(view) -> bool:
    return view.send_failure_message is None and view.send_retry_at is None and not view.send_backoff_step


def _refusal_line(message: str | None) -> bool:
    # D9d: the card's lines for refusals (refusal_on_card, EVERYONE_REFUSED).
    return message is not None and (message == EVERYONE_REFUSED or message.startswith(REFUSED_PREFIX))


def record_connected(db, view, *, past_sender: bool) -> None:
    """The session opened (and logged in, when one happens), but nothing
    went out (every row was skipped, or failed on its own): the server's
    side works, so a stored failure on that side and the back-off go. A
    line about the sender stays unless a message got past the sender: a
    login doesn't show the server takes the From. A refusal's line stays
    until a message gets through, so a retried refusal doesn't flicker. No
    send happened, so the time of the last send stays (Set up D6). Nothing
    to clear takes no lock."""
    message = view.send_failure_message
    if (_nothing_stored(view) or _refusal_line(message)
            or (sender_side(message) and not past_sender)):
        return
    row = _fresh_row(db, view)
    if row is None:
        return
    _clear_failure(row)
    db.commit()


def _record_sent(db, view, now: datetime) -> None:
    """A message went out, so the server works: note when (Set up D6), and
    drop the stored failure and the back-off. Skipped when a save changed
    the settings since `view` was read: the send says nothing about them.
    Nothing to write (a send already recorded, no failure stored, no failed
    test newer than that send) takes no lock, so a burst of sends never
    queues on the row. The card test is read again for that check: a test
    can fail after `view` was read. The PIN email's time is taken after its
    send, so it then counts; the queue's is the batch's start, so a test that
    failed during the batch stays newer and wins (Set up D6)."""
    if view.last_sent_at is not None and _nothing_stored(view):
        ok, at = db.execute(select(SiteSettings.card_test_ok, SiteSettings.card_test_at)
                            .where(SiteSettings.id == 1)).one()
        if not (ok is False and at is not None and at > view.last_sent_at):
            return
    row = _fresh_row(db, view)
    if row is None:
        return
    row.last_sent_at = now
    _clear_failure(row)
    db.commit()


def record_send_outcome(db, view, failure: SmtpFailure | None, now: datetime) -> None:
    """A send outside the queue (the login PIN, whole-branch review), or the
    queue's refusals: a failure shows on the Email card, without starting the
    queue's back-off; a sent message is recorded and clears a stored failure.
    A refusal (not the server's side: it came after the login) also ends a
    back-off still in place, so the queue tries again."""
    if failure is None:
        _record_sent(db, view, now)
        return
    row = _fresh_row(db, view)
    if row is None:
        return
    if row.send_failure_message != failure.sentence:
        logger.warning("notifications: sending is failing: %s", failure.text())
        row.send_failure_at = now
    row.send_failure_message = failure.sentence
    if not failure.batch_level:
        row.send_retry_at = None
        row.send_backoff_step = 0
    db.commit()


def _tick_once(app_state, now: datetime) -> int:
    """One turn of the loop (D10's seam): read the mode and the saved settings,
    build the mailer, pass `tick` the off interval, keep the back-off."""
    s = app_state.settings
    # Branding D3, D13: the site name, once per tick, before this tick's own
    # session takes a connection. The read never fails.
    site_name = load_branding().name
    with SessionLocal() as db:
        view = load_site(db)
        if s.email_mode in DEV_MODES:
            # D10c: a developer outbox ignores the switch and the off interval.
            return _run(db, app_state.mailer, now=now, site_name=site_name, time_zone=view.time_zone).processed
        if not view.email_on:
            return 0  # D10a: while email is off, nothing is sent and nothing is marked
        if view.send_retry_at is not None and now < view.send_retry_at:
            return 0  # D9c: backing off after a failure on the server's side
        mailer = build_mailer(view, s.secret_key, s.email_mode)
        if mailer is None:
            return 0
        result = _run(db, mailer, now=now, off_interval=off_interval_for(view), log_failures=False, view=view,
                      site_name=site_name, time_zone=view.time_zone)
        _record(db, view, result, now)
        return result.processed


SHUTDOWN_TIMEOUT_SECONDS = 30
TICK_SLEEP_SECONDS = 30


def _cleanup_unless_stopping(app_state, shutdown) -> None:
    # Checked again in the worker: shutdown may come while it waits for a thread.
    if not shutdown.is_set():
        auth_cleanup.cleanup_if_due(app_state, datetime.now(timezone.utc))
    if not shutdown.is_set():
        deadline_emails.queue_if_due(app_state, datetime.now(timezone.utc))


async def run_forever(app):
    """Lifespan-launched loop. Wraps the sync tick() in asyncio.to_thread so
    smtplib does not block the FastAPI event loop."""
    shutdown: asyncio.Event = app.state.shutdown
    while not shutdown.is_set():
        try:
            await asyncio.to_thread(_tick_once, app.state, datetime.now(timezone.utc))
        except Exception:
            logger.exception("dispatcher tick failed; continuing")
        # Expired sign-ins, PINs and rate-limit rows, and the deadline emails, once an hour.
        if not shutdown.is_set():
            await asyncio.to_thread(_cleanup_unless_stopping, app.state, shutdown)
        try:
            await asyncio.wait_for(shutdown.wait(), timeout=TICK_SLEEP_SECONDS)
        except asyncio.TimeoutError:
            pass
