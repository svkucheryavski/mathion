from dataclasses import dataclass
from typing import Optional, Callable

from email.message import EmailMessage

from mathion.course_links import course_sign_in_url
from mathion.models import Course, Run, MiniProject, Submission
from mathion.models_auth import User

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


def _evaluation_received(ctx):
    from mathion.api.mini_projects import mini_project_title
    subject = f"New evaluation in {ctx.run.title}"
    body = (
        f"{_greeting(ctx.user)}\n\n"
        f'Your submission to "{mini_project_title(ctx.mp.block)}" has been evaluated.\n\n'
        f"View it: {_student_url(ctx)}\n\n"
        f"— {ctx.site_name}\n")
    return subject, body


def _run_enrolled(ctx):
    subject = f"You've been enrolled in {ctx.run.title}"
    body = (
        f"{_greeting(ctx.user)}\n\n"
        f'You\'ve been enrolled in "{ctx.run.title}".\n\n'
        f"Open it: {_student_url(ctx)}\n\n"
        f"— {ctx.site_name}\n")
    return subject, body


def _run_teacher_assigned(ctx):
    subject = f"You're teaching {ctx.run.title}"
    body = (
        f"{_greeting(ctx.user)}\n\n"
        f'You\'ve been assigned as a teacher on "{ctx.run.title}".\n\n'
        f"Open it: {_staff_url(ctx)}\n\n"
        f"— {ctx.site_name}\n")
    return subject, body


def _mini_project_published(ctx):
    from mathion.api.mini_projects import mini_project_title
    subject = f"New mini-project in {ctx.run.title}"
    body = (
        f"{_greeting(ctx.user)}\n\n"
        f'A new mini-project "{mini_project_title(ctx.mp.block)}" is available in "{ctx.run.title}".\n\n'
        f"Open it: {_student_url(ctx)}\n\n"
        f"— {ctx.site_name}\n")
    return subject, body


def _course_admin_assigned(ctx):
    subject = f"You are now the admin of {ctx.course.name}"
    body = (
        f"{_greeting(ctx.user)}\n\n"
        f'You are now the admin of "{ctx.course.name}" on {ctx.site_name}. '
        "You can work on it in the course editor.\n\n"
        f"Open it: {course_sign_in_url(ctx.course_slug, ctx.base_url)}\n\n"
        f"— {ctx.site_name}\n")
    return subject, body


def _course_co_admin_added(ctx):
    subject = f"You are now a co-admin of {ctx.course.name}"
    body = (
        f"{_greeting(ctx.user)}\n\n"
        f'You are now a co-admin of "{ctx.course.name}" on {ctx.site_name}. '
        "You can work on it in the course editor.\n\n"
        f"Open it: {course_sign_in_url(ctx.course_slug, ctx.base_url)}\n\n"
        f"— {ctx.site_name}\n")
    return subject, body


TEMPLATES: dict[str, Callable[[RenderContext], tuple[str, str]]] = {
    "evaluation_received":     _evaluation_received,
    "run_enrolled":            _run_enrolled,
    "run_teacher_assigned":    _run_teacher_assigned,
    "mini_project_published":  _mini_project_published,
    COURSE_ADMIN_ASSIGNED:     _course_admin_assigned,
    COURSE_CO_ADMIN_ADDED:     _course_co_admin_added,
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
