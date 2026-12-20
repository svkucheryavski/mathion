from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

NAME_WITH_EMOJI = 'Riverside \U0001f3eb Sk\u00f8le'

from mathion.deadline_emails import Summary
from mathion.notifications.templates import (
    TEMPLATES, RenderContext, render, _greeting, _student_url, _staff_url, _build_email_message, _run_dates,
)


DUE = datetime(2027, 1, 14, 22, 59, tzinfo=timezone.utc)


def _ctx(**overrides):
    user = SimpleNamespace(full_name="Alice", email="alice@example.com")
    course = SimpleNamespace(slug="calc-101", name="Linear Algebra")
    version = SimpleNamespace(course=course)
    run = SimpleNamespace(id=42, title="Spring 2027", version=version,
                          start_date=date(2027, 2, 1), end_date=date(2027, 6, 30))
    mp = SimpleNamespace(block=SimpleNamespace(title="Vectors", order=3, slug="vectors"), id=7)
    sub = SimpleNamespace(id=99)
    base = dict(user=user, run=run, base_url="http://localhost:8000", mp=mp, sub=sub, due=DUE,
                summary=Summary(["Group C"], ["Group E"], 3, 2, 1))
    base.update(overrides)
    return RenderContext(**base)


def test_greeting_uses_full_name():
    user = SimpleNamespace(full_name="Bob", email="b@x")
    assert _greeting(user) == "Hi Bob,"


def test_greeting_without_a_name_is_plain_hi():
    # The user's call 2026-11-12: never "Hi b@x,".
    assert _greeting(SimpleNamespace(full_name=None, email="b@x")) == "Hi,"
    assert _greeting(SimpleNamespace(full_name="", email="b@x")) == "Hi,"
    assert _greeting(SimpleNamespace(full_name="   ", email="b@x")) == "Hi,"
    assert _greeting(SimpleNamespace(full_name=" Bob ", email="b@x")) == "Hi Bob,"


@pytest.mark.parametrize("kind", sorted(TEMPLATES))
def test_every_kind_greets_without_the_email(kind):
    ctx = _ctx(user=SimpleNamespace(full_name=None, email="alice@example.com"),
               course=SimpleNamespace(name="Statistics 101", slug="calc-101"))
    _subject, body = render(kind, ctx)
    named = render(kind, replace(ctx, user=SimpleNamespace(full_name="Anna Berg", email="alice@example.com")))[1]
    assert body.startswith("Hi,\n\n")
    assert named.startswith("Hi Anna Berg,\n\n")


def test_student_url_no_query():
    ctx = _ctx()
    url = _student_url(ctx)
    assert url == "http://localhost:8000/courses/calc-101"
    assert "?" not in url and "#" not in url


def test_staff_url_no_query():
    ctx = _ctx()
    url = _staff_url(ctx)
    assert url == "http://localhost:8000/teaching/calc-101/runs/42"  # Polish 3 C9
    assert "?" not in url and "#" not in url


def test_course_slug_property_derives_live():
    ctx = _ctx()
    assert ctx.course_slug == "calc-101"
    ctx.run.version.course.slug = "new-slug"
    assert ctx.course_slug == "new-slug"


@pytest.mark.parametrize("kind,expected_link", [
    ("evaluation_received",   "\n\nView it: http://localhost:8000/courses/calc-101\n\n"),
    ("run_enrolled",          "\n\nOpen it: http://localhost:8000/courses/calc-101\n\n"),
    ("run_teacher_assigned",  "\n\nOpen it: http://localhost:8000/teaching/calc-101/runs/42\n\n"),
    ("mini_project_published", "\n\nOpen it: http://localhost:8000/courses/calc-101\n\n"),
    ("mini_project_due", "\n\nOpen it: http://localhost:8000/courses/calc-101/blocks/vectors/mini-project\n\n"),
    ("mini_project_revision_due", "\n\nOpen it: http://localhost:8000/courses/calc-101/blocks/vectors/mini-project\n\n"),
    ("mini_project_summary", "\n\nOpen it: http://localhost:8000/teaching/calc-101/runs/42?tab=submissions\n\n"),
])
def test_each_kind_renders(kind, expected_link):
    ctx = _ctx()
    subject, body = render(kind, ctx)
    assert "Alice" in body
    assert expected_link in body
    assert subject and not subject.endswith("\n")


def test_mini_project_emails_use_the_block_title():
    # Students see "Mini-project: <block title>"; a blank title reads as in the app.
    _s, b = render("evaluation_received", _ctx())
    assert 'the mini-project "Vectors"' in b
    ctx = _ctx()
    ctx.mp.block.title = "  "
    _s, b = render("mini_project_published", ctx)
    assert 'A new mini-project "Untitled block" is available' in b


def test_render_unknown_kind_raises():
    with pytest.raises(KeyError):
        render("not_a_real_kind", _ctx())


def test_templates_dict_has_every_kind():
    assert set(TEMPLATES.keys()) == {
        "evaluation_received", "run_enrolled",
        "run_teacher_assigned", "mini_project_published",
        "course_admin_assigned", "course_co_admin_added",
        "mini_project_due", "mini_project_revision_due", "mini_project_summary",
    }


def test_course_admin_assigned_renders():
    # D5: a course-scoped email; no run in the context.
    ctx = RenderContext(
        user=SimpleNamespace(full_name=None, email="a@x"),
        base_url="https://m.x",
        course=SimpleNamespace(name="Statistics 101", slug="stat"),
    )
    subject, body = render("course_admin_assigned", ctx)
    assert subject == 'You are now the admin of "Statistics 101"'
    assert body.startswith("Hi,\n\n")
    assert "\n\nOpen it: https://m.x/courses/stat/edit\n\n" in body


def test_build_email_message_raises_on_missing_email():
    user_no_email = SimpleNamespace(full_name="X", email="")
    ctx = _ctx()
    ctx.user = user_no_email
    with pytest.raises(ValueError, match="recipient has no email"):
        _build_email_message("subj", "body", ctx, kind="run_enrolled")


def test_build_email_message_sets_headers():
    ctx = _ctx()
    msg = _build_email_message("Hi", "Body text", ctx, kind="run_enrolled")
    assert msg["To"] == "alice@example.com"
    assert msg["Subject"] == "Hi"
    assert msg["X-Mathion-Kind"] == "run_enrolled"
    assert "Body text" in msg.get_content()


def test_build_email_message_set_content_uses_utf8():
    ctx = _ctx()
    msg = _build_email_message("Hi", "héllo wörld", ctx, kind="run_enrolled")
    # set_content(..., charset="utf-8") writes a 7bit-friendly representation;
    # round-tripping via get_content() should decode the unicode losslessly.
    assert "héllo wörld" in msg.get_content()


# --- superuser Branding D3: the site name signs every email ---

@pytest.mark.parametrize("kind", sorted(TEMPLATES))
def test_sign_off_uses_the_site_name(kind):
    ctx = _ctx(course=SimpleNamespace(name="Statistics 101", slug="stat"))
    subject, body = render(kind, replace(ctx, site_name="Riverside"))
    default_subject, default_body = render(kind, ctx)
    assert body.endswith("\n\n— Riverside\n")
    assert default_body.endswith("\n\n— Mathion\n")
    assert subject == default_subject  # subjects name the course
    assert "Mathion" not in body


def test_admin_note_names_the_site():
    ctx = RenderContext(user=SimpleNamespace(full_name=None, email="a@x"), base_url="https://m.x",
                        course=SimpleNamespace(name="Statistics 101", slug="stat"), site_name="Riverside")
    _subject, body = render("course_admin_assigned", ctx)
    assert 'You are now the admin of the course "Statistics 101" on Riverside. ' in body


def test_render_context_defaults_to_mathion():
    assert _ctx().site_name == "Mathion"


def test_pin_email_uses_the_site_name():
    from mathion.notifications.templates import build_login_pin_message
    msg = build_login_pin_message("a@x.dk", "123456", minutes=15, site_name="Riverside")
    assert msg["Subject"] == "Your Riverside sign-in PIN"
    assert msg.get_content() == "Your Riverside sign-in PIN is 123456. It expires in 15 minutes.\n"
    default = build_login_pin_message("a@x.dk", "123456", minutes=15)
    assert default["Subject"] == "Your Mathion sign-in PIN"


def test_pin_email_subject_keeps_emoji_and_accents():
    from email import message_from_bytes, policy
    from mathion.notifications.templates import build_login_pin_message
    name = NAME_WITH_EMOJI
    msg = build_login_pin_message("a@x.dk", "123456", minutes=15, site_name=name)
    back = message_from_bytes(msg.as_bytes(), policy=policy.default)
    assert back["Subject"] == f"Your {name} sign-in PIN"
    assert back.get_content().startswith(f"Your {name} sign-in PIN is 123456.")


# --- informative emails (2026-12-18): who did it, which course and run, names quoted ---

def _mp(kind, **kw):
    return render(kind, _ctx(**kw))


RUN_OF = '"Spring 2027" (1 Feb – 30 Jun 2027), a run of the course "Linear Algebra"'
IN_RUN = '"Spring 2027", a run of the course "Linear Algebra"'


def test_enrolled_names_actor_course_dates_and_teachers():
    s, b = render("run_enrolled", _ctx(actor_name="Anna Berg", teacher_names=["Anna Berg", "Ole Hansen"]))
    assert s == 'You\'ve been enrolled in "Linear Algebra"'
    assert f"Anna Berg enrolled you in {RUN_OF}." in b
    assert "Your teachers: Anna Berg, Ole Hansen." in b


def test_enrolled_without_actor_or_teachers():
    s, b = render("run_enrolled", _ctx())
    assert f"You've been enrolled in {RUN_OF}." in b
    assert "teacher:" not in b and "teachers:" not in b


def test_blank_names_count_as_no_name():
    _s, b = render("run_enrolled", _ctx(actor_name="  ", teacher_names=["", "  ", "Ole Hansen "]))
    assert f"You've been enrolled in {RUN_OF}" in b
    assert "Your teacher: Ole Hansen." in b
    _s, b = render("run_enrolled", _ctx(teacher_names=["", " "]))
    assert "teacher:" not in b and "teachers:" not in b


def test_teacher_assigned_lists_other_teachers():
    # teacher_names never holds the recipient (the dispatcher leaves them out by id).
    s, b = render("run_teacher_assigned", _ctx(actor_name="Anna Berg", teacher_names=["Bo Lund", "Ole Hansen"]))
    assert s == 'You\'re teaching "Linear Algebra"'
    assert f"Anna Berg added you as a teacher on {RUN_OF}." in b
    assert "Other teachers: Bo Lund, Ole Hansen." in b


def test_teacher_assigned_alone_and_without_actor():
    _s, b = render("run_teacher_assigned", _ctx())
    assert f"You've been added as a teacher on {RUN_OF}." in b
    assert "teacher:" not in b and "teachers:" not in b


def test_evaluation_names_evaluator_and_result():
    s, b = _mp("evaluation_received", actor_name="Anna Berg", result="minor_revision")
    assert s == 'New evaluation in "Linear Algebra"'
    assert f'Anna Berg evaluated your submission to the mini-project "Vectors" in {IN_RUN}.' in b
    assert "Result: Minor revision." in b


def test_evaluation_without_actor_and_unknown_result():
    _s, b = _mp("evaluation_received", result="odd")
    assert f'Your submission to the mini-project "Vectors" in {IN_RUN}, has been evaluated.' in b
    assert "Result: odd." in b
    _s, b = _mp("evaluation_received")
    assert "Result" not in b


def test_mini_project_names_course():
    s, b = _mp("mini_project_published")
    assert s == 'New mini-project in "Linear Algebra"'
    assert f'A new mini-project "Vectors" is available in {IN_RUN}.' in b


def _course_ctx(**kw):
    return RenderContext(user=SimpleNamespace(full_name="Alice", email="a@x"), base_url="https://m.x",
                         course=SimpleNamespace(name="Linear Algebra", slug="la"), **kw)


def test_course_admin_names_actor():
    s, b = render("course_admin_assigned", _course_ctx(actor_name="Sergey K"))
    assert s == 'You are now the admin of "Linear Algebra"'
    assert ('Sergey K made you the admin of the course "Linear Algebra" on Mathion. '
            "You can work on it in the course editor.") in b
    _s, b = render("course_admin_assigned", _course_ctx())
    assert 'You are now the admin of the course "Linear Algebra" on Mathion.' in b


def test_co_admin_names_actor():
    s, b = render("course_co_admin_added", _course_ctx(actor_name="Anna Berg"))
    assert s == 'You are now a co-admin of "Linear Algebra"'
    assert 'Anna Berg added you as a co-admin of the course "Linear Algebra" on Mathion.' in b
    _s, b = render("course_co_admin_added", _course_ctx())
    assert 'You are now a co-admin of the course "Linear Algebra" on Mathion.' in b


def test_run_dates_same_and_across_years():
    assert _run_dates(SimpleNamespace(start_date=date(2027, 2, 1), end_date=date(2027, 6, 30))) == "1 Feb – 30 Jun 2027"
    assert _run_dates(SimpleNamespace(start_date=date(2026, 9, 1), end_date=date(2027, 6, 30))) == "1 Sep 2026 – 30 Jun 2027"


def test_non_ascii_names_build_a_valid_message():
    from email import message_from_bytes, policy
    ctx = _ctx(actor_name="Søren Ågård")
    ctx.run.version.course.name = NAME_WITH_EMOJI
    s, b = render("run_enrolled", ctx)
    back = message_from_bytes(_build_email_message(s, b, ctx, kind="run_enrolled").as_bytes(), policy=policy.default)
    assert back["Subject"] == f'You\'ve been enrolled in "{NAME_WITH_EMOJI}"'
    assert "Søren Ågård enrolled you in" in back.get_content()


@pytest.mark.parametrize("result,label", [
    ("accepted", "Accepted"), ("minor_revision", "Minor revision"),
    ("major_revision", "Major revision"), ("rejected", "Rejected"),
])
def test_every_result_label(result, label):
    assert f"Result: {label}." in render("evaluation_received", _ctx(result=result))[1]


@pytest.mark.parametrize("kind", sorted(TEMPLATES))
def test_blank_actor_never_starts_a_sentence(kind):
    ctx = _ctx(actor_name="   ", course=SimpleNamespace(name="Linear Algebra", slug="la"))
    if kind.startswith("course_"):
        ctx = replace(ctx, run=None)
    assert render(kind, ctx) == render(kind, replace(ctx, actor_name=None))


def test_subject_names_lose_line_breaks():
    # A name with a line break must not fail the email for good.
    ctx = _ctx()
    ctx.run.version.course.name = "Linear\r\nAlgebra"
    s, b = render("run_enrolled", ctx)
    assert s == 'You\'ve been enrolled in "Linear Algebra"'
    _build_email_message(s, b, ctx, kind="run_enrolled")


def test_body_names_are_trimmed():
    ctx = _ctx(actor_name="Anna Berg")
    ctx.run.title = "  Spring 2027 "
    ctx.run.version.course.name = " Linear Algebra  "
    _s, b = render("run_enrolled", ctx)
    assert 'enrolled you in "Spring 2027" (1 Feb – 30 Jun 2027), a run of the course "Linear Algebra".' in b
    cctx = RenderContext(user=SimpleNamespace(full_name="A", email="a@x"), base_url="https://m.x",
                         course=SimpleNamespace(name=" Stats ", slug="s"))
    assert 'the course "Stats" on' in render("course_admin_assigned", cctx)[1]


# --- the deadlines ---

ZONE = "Europe/Copenhagen"
WHERE = 'the mini-project "Vectors" in "Spring 2027", a run of the course "Linear Algebra"'


def _sentence(kind, **overrides):
    subject, body = render(kind, _ctx(time_zone=ZONE, **overrides))
    return subject, body.split("\n\n", 1)[1].split("\n\nOpen it: ")[0].split("\n\nView it: ")[0]


def test_report_due():
    assert _sentence("mini_project_due") == (
        'Report due soon in "Linear Algebra"',
        f"Your group hasn't handed in the report for {WHERE}. It is due on 14 Jan 2027 at 23:59.")


def test_report_due_after_a_rejected_one():
    assert _sentence("mini_project_due", rejected=True)[1] == (
        f"Your group needs to hand in a new report for {WHERE}. It is due on 14 Jan 2027 at 23:59.")


def test_revised_report_due():
    assert _sentence("mini_project_revision_due") == (
        'Revised report due soon in "Linear Algebra"',
        f"Your group hasn't handed in the revised report for {WHERE}. It is due on 14 Jan 2027 at 23:59.")


@pytest.mark.parametrize("kind", ["mini_project_due", "mini_project_revision_due"])
def test_a_moved_deadline_is_named_as_moved(kind):
    assert _sentence(kind, moved=True)[1].endswith(
        f"{WHERE}. The deadline has moved: it is now due on 14 Jan 2027 at 23:59.")


def test_dates_are_utc_without_a_zone():
    assert "It is due on 14 Jan 2027 at 22:59 UTC." in render("mini_project_due", _ctx())[1]


def test_the_summary():
    assert _sentence("mini_project_summary") == (
        'Mini-project deadline passed in "Linear Algebra"',
        f"""The deadline for {WHERE}, was 14 Jan 2027 at 23:59.

Not handed in by the deadline (1): Group C
Rejected, no new report (1): Group E
Handed in: 3 groups
Waiting for an evaluation: 2 reports
Students without a group: 1""")


def test_the_summary_leaves_out_empty_lines():
    lines = _sentence("mini_project_summary", summary=Summary([], [], 0, 0, 0))[1].split("\n\n")[1]
    assert lines == "Handed in: 0 groups"


def test_the_summary_counts_one_and_lists_many():
    lines = _sentence("mini_project_summary", summary=Summary(["A", " Two\nlines "], [], 1, 1, 12))[1].split("\n\n")[1]
    assert lines == ("Not handed in by the deadline (2): A, Two lines\nHanded in: 1 group\n"
                     "Waiting for an evaluation: 1 report\nStudents without a group: 12")


def test_the_two_old_emails_name_the_date_when_there_is_one():
    assert _sentence("mini_project_published")[1] == (
        'A new mini-project "Vectors" is available in "Spring 2027", a run of the course "Linear Algebra". '
        "The report is due on 14 Jan 2027 at 23:59.")
    assert _sentence("evaluation_received", result="minor_revision")[1].endswith(
        " Result: Minor revision. The revised report is due on 14 Jan 2027 at 23:59.")
    for kind in ("mini_project_published", "evaluation_received"):
        assert " due on " not in _sentence(kind, due=None)[1]
