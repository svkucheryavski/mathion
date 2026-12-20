from dataclasses import dataclass, field
from datetime import datetime
from typing import Optional, Callable

from email.message import EmailMessage

from mathion.course_links import course_sign_in_url
from mathion.models import Course, Run, MiniProject, Submission
from mathion.models_auth import User
from mathion.deadline_emails import (
    MINI_PROJECT_DUE, MINI_PROJECT_REVISION_DUE, MINI_PROJECT_SUMMARY, Summary,
)
from mathion.site_time import MONTHS, when

from .mailer import DEFAULT_FROM


# The two course-scoped kinds (payload {"course_id": …}); every other kind is run-scoped.
COURSE_ADMIN_ASSIGNED = "course_admin_assigned"
COURSE_CO_ADMIN_ADDED = "course_co_admin_added"


@dataclass
class RenderContext:
    user: User
    base_url: str
    run: Optional[Run] = None
    course: Optional[Course] = None  # set instead of `run` for a course-scoped kind
    mp: Optional[MiniProject] = None
    sub: Optional[Submission] = None
    site_name: str = "Mathion"  # superuser Branding D3: read once per batch
    actor_name: Optional[str] = None  # who did it, read at send time
    teacher_names: list[str] = field(default_factory=list)  # the run's other teachers, recipient left out
    result: Optional[str] = None  # the evaluation's current result
    due: Optional[datetime] = None  # the deadline the email names, if any
    moved: bool = False  # this person was sent another date for it
    rejected: bool = False  # the group's last report was rejected
    time_zone: str = ""  # the site's; empty shows UTC
    summary: Optional[Summary] = None  # the teachers' counts, read at sending

    @property
    def course_slug(self) -> str:
        if self.run is not None:
            return self.run.version.course.slug
        return self.course.slug


def _greeting(u) -> str:
    """The email's first line: "Hi <name>," or, with no name, "Hi," (the
    user's call 2026-11-12: never the address)."""
    name = (u.full_name or "").strip()
    return f"Hi {name}," if name else "Hi,"


def _student_url(ctx) -> str:
    """Student-facing URL — lands on the course view they can access."""
    return f"{ctx.base_url}/courses/{ctx.course_slug}"


def _staff_url(ctx) -> str:
    """Teacher/admin-facing URL — lands on the run detail page (Polish 3 C9:
    the /teaching address; the old /courses/… route still redirects)."""
    return f"{ctx.base_url}/teaching/{ctx.course_slug}/runs/{ctx.run.id}"


RESULT_LABEL = {
    "accepted": "Accepted",
    "minor_revision": "Minor revision",
    "major_revision": "Major revision",
    "rejected": "Rejected",
}


def _named(name) -> Optional[str]:
    """A name to show, or None for a missing or blank one."""
    name = (name or "").strip()
    return name or None


def _course_name(ctx) -> str:
    return (ctx.course.name if ctx.run is None else ctx.run.version.course.name).strip()


def _one_line(name: str) -> str:
    """A name for a subject line: a line break there would fail the email for good."""
    return " ".join(name.split())


def _mp_name(ctx) -> str:
    # Students see "Mini-project: <block title>".
    return (ctx.mp.block.title or "").strip() or "Untitled block"


def _run_dates(run) -> str:
    a, b = run.start_date, run.end_date
    start = f"{a.day} {MONTHS[a.month - 1]}" + ("" if a.year == b.year else f" {a.year}")
    return f"{start} – {b.day} {MONTHS[b.month - 1]} {b.year}"


def _result_label(result: str) -> str:
    return RESULT_LABEL.get(result, result)


def _in_run(ctx) -> str:
    return f'"{ctx.run.title.strip()}", a run of the course "{_course_name(ctx)}"'


def _dated_run(ctx) -> str:
    return f'"{ctx.run.title.strip()}" ({_run_dates(ctx.run)}), a run of the course "{_course_name(ctx)}"'


def _names(names) -> list[str]:
    return [n for n in (_named(x) for x in names) if n]


def _listed(label: str, names: list[str]) -> str:
    """ "Your teacher: A." or "Your teachers: A, B." """
    return f" {label}{'s' if len(names) > 1 else ''}: {', '.join(names)}."


def _email(ctx, sentence: str, url: str, link: str = "Open it") -> str:
    return (f"{_greeting(ctx.user)}\n\n{sentence}\n\n{link}: {url}\n\n— {ctx.site_name}\n")


def _due(ctx, what: str) -> str:
    """ " The report is due on …." or nothing, when there is no date to name."""
    return f" {what} is due on {when(ctx.due, ctx.time_zone)}." if ctx.due is not None else ""


def _mini_project_url(ctx) -> str:
    return f"{_student_url(ctx)}/blocks/{ctx.mp.block.slug}/mini-project"


def _reminder(ctx, subject: str, sentence: str):
    date = when(ctx.due, ctx.time_zone)
    sentence += (f" The deadline has moved: it is now due on {date}." if ctx.moved else f" It is due on {date}.")
    return f'{subject} in "{_one_line(_course_name(ctx))}"', _email(ctx, sentence, _mini_project_url(ctx))


def _mini_project_due(ctx):
    mp = f'the mini-project "{_mp_name(ctx)}" in {_in_run(ctx)}'
    sentence = (f"Your group needs to hand in a new report for {mp}." if ctx.rejected
                else f"Your group hasn't handed in the report for {mp}.")
    return _reminder(ctx, "Report due soon", sentence)


def _mini_project_revision_due(ctx):
    mp = f'the mini-project "{_mp_name(ctx)}" in {_in_run(ctx)}'
    sentence = f"Your group hasn't handed in the revised report for {mp}."
    return _reminder(ctx, "Revised report due soon", sentence)


def _count(n: int, one: str, many: str) -> str:
    return f"{n} {one if n == 1 else many}"


def _mini_project_summary(ctx):
    s = ctx.summary
    lines = []
    if s.missing:
        lines.append(f"Not handed in by the deadline ({len(s.missing)}): {', '.join(map(_one_line, s.missing))}")
    if s.rejected:
        lines.append(f"Rejected, no new report ({len(s.rejected)}): {', '.join(map(_one_line, s.rejected))}")
    lines.append(f"Handed in: {_count(s.handed_in, 'group', 'groups')}")
    if s.waiting:
        lines.append(f"Waiting for an evaluation: {_count(s.waiting, 'report', 'reports')}")
    if s.ungrouped:
        lines.append(f"Students without a group: {s.ungrouped}")
    sentence = (f'The deadline for the mini-project "{_mp_name(ctx)}" in {_in_run(ctx)}, was '
                f"{when(ctx.due, ctx.time_zone)}.\n\n" + "\n".join(lines))
    return (f'Mini-project deadline passed in "{_one_line(_course_name(ctx))}"',
            _email(ctx, sentence, f"{_staff_url(ctx)}?tab=submissions"))


def _evaluation_received(ctx):
    actor = _named(ctx.actor_name)
    mp = f'the mini-project "{_mp_name(ctx)}" in {_in_run(ctx)}'
    sentence = (f"{actor} evaluated your submission to {mp}." if actor
                else f"Your submission to {mp}, has been evaluated.")
    if ctx.result:
        sentence += f" Result: {_result_label(ctx.result)}."
    sentence += _due(ctx, "The revised report")
    return f'New evaluation in "{_one_line(_course_name(ctx))}"', _email(ctx, sentence, _student_url(ctx), "View it")


def _run_enrolled(ctx):
    actor = _named(ctx.actor_name)
    where = f"{_dated_run(ctx)}."
    sentence = f"{actor} enrolled you in {where}" if actor else f"You've been enrolled in {where}"
    teachers = _names(ctx.teacher_names)
    if teachers:
        sentence += _listed("Your teacher", teachers)
    return f'You\'ve been enrolled in "{_one_line(_course_name(ctx))}"', _email(ctx, sentence, _student_url(ctx))


def _run_teacher_assigned(ctx):
    actor = _named(ctx.actor_name)
    where = f"{_dated_run(ctx)}."
    sentence = (f"{actor} added you as a teacher on {where}" if actor
                else f"You've been added as a teacher on {where}")
    others = _names(ctx.teacher_names)
    if others:
        sentence += _listed("Other teacher", others)
    return f'You\'re teaching "{_one_line(_course_name(ctx))}"', _email(ctx, sentence, _staff_url(ctx))


def _mini_project_published(ctx):
    sentence = f'A new mini-project "{_mp_name(ctx)}" is available in {_in_run(ctx)}.' + _due(ctx, "The report")
    return f'New mini-project in "{_one_line(_course_name(ctx))}"', _email(ctx, sentence, _student_url(ctx))


def _course_role(ctx, subject_role: str, by_actor: str, plain: str):
    actor = _named(ctx.actor_name)
    course = f'the course "{_course_name(ctx)}" on {ctx.site_name}.'
    sentence = (f"{actor} {by_actor} {course}" if actor else f"{plain} {course}")
    sentence += " You can work on it in the course editor."
    url = course_sign_in_url(ctx.course_slug, ctx.base_url)
    return f'You are now {subject_role} "{_one_line(_course_name(ctx))}"', _email(ctx, sentence, url)


def _course_admin_assigned(ctx):
    return _course_role(ctx, "the admin of", "made you the admin of", "You are now the admin of")


def _course_co_admin_added(ctx):
    return _course_role(ctx, "a co-admin of", "added you as a co-admin of", "You are now a co-admin of")


TEMPLATES: dict[str, Callable[[RenderContext], tuple[str, str]]] = {
    "evaluation_received":     _evaluation_received,
    "run_enrolled":            _run_enrolled,
    "run_teacher_assigned":    _run_teacher_assigned,
    "mini_project_published":  _mini_project_published,
    COURSE_ADMIN_ASSIGNED:     _course_admin_assigned,
    COURSE_CO_ADMIN_ADDED:     _course_co_admin_added,
    MINI_PROJECT_DUE:          _mini_project_due,
    MINI_PROJECT_REVISION_DUE: _mini_project_revision_due,
    MINI_PROJECT_SUMMARY:      _mini_project_summary,
}


def render(kind, ctx):
    if kind not in TEMPLATES:
        raise KeyError(f"unknown notification kind: {kind!r}")
    return TEMPLATES[kind](ctx)


def _build_email_message(subject, body, ctx, *, kind: str, sender: str = DEFAULT_FROM) -> EmailMessage:
    if not ctx.user.email:
        raise ValueError("recipient has no email")  # → permanent
    msg = EmailMessage()
    msg["From"] = sender  # the panel's From, through the mailer (superuser Settings D10b)
    msg["To"] = ctx.user.email
    msg["Subject"] = subject  # EmailMessage default policy raises ValueError on CR/LF → permanent
    msg["X-Mathion-Kind"] = kind  # FileMailer reads this to name the .eml file
    msg.set_content(body, charset="utf-8")
    return msg


LOGIN_PIN_KIND = "login_pin"


def build_login_pin_message(email: str, pin: str, *, minutes: int, sender: str = DEFAULT_FROM,
                            site_name: str = "Mathion") -> EmailMessage:
    """Standalone login-PIN email. Not a TEMPLATES entry (those are
    RenderContext -> (subject, body) callables). The raw PIN lives only in this
    in-memory message — never persisted or logged."""
    if not email:
        raise ValueError("recipient has no email")
    msg = EmailMessage()
    msg["From"] = sender
    msg["To"] = email  # EmailMessage default policy rejects CR/LF-injected headers
    msg["Subject"] = f"Your {site_name} sign-in PIN"
    msg["X-Mathion-Kind"] = LOGIN_PIN_KIND
    msg.set_content(
        f"Your {site_name} sign-in PIN is {pin}. "
        f"It expires in {minutes} minutes.",
        charset="utf-8",
    )
    return msg
