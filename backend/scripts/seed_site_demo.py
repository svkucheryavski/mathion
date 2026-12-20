"""A made-up Applied statistics course, its people and their progress, for the
project site's screenshots. Rerunning deletes the course and the made-up users
and builds them again. Refuses any database but `mathion_site`. The app must
run with the same MATHION_SECRET_KEY, or the saved mail password won't open.

Run from the backend dir:
    PYTHONPATH=. MATHION_DATABASE_URL=…/mathion_site MATHION_ASSET_PATH=<dir> \\
        .venv/bin/python scripts/seed_site_demo.py --apps <dir>
"""

import argparse
import os
import shutil
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

from sqlalchemy import delete, or_, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from mathion.api.asset_render import (
    render_with_assets, render_with_run_assets, sync_asset_references, sync_run_asset_references,
    sync_script_reference,
)
from mathion.api.submission_files import build_feedback_filename, build_submission_filename
from mathion.api.text_utils import slugify
from mathion.assets import get_mime_type
from mathion.config import settings
from mathion.secret_box import seal
from mathion.markdown import render_markdown
from mathion.models import (
    ROLE_CO, ROLE_MAIN, AnswerOption, Asset, Block, Course, CourseAdmin, CourseVersion, Evaluation, Group, Item,
    MiniProject, Question, Run, RunAsset, RunStudent, RunTeacher, Sequence, Submission,
)
from mathion.models_auth import RateLimitEntry, SiteSettings, SiteSetup, StudentEnrollment, User, UserItemState
from mathion.quiz import evaluate_question

SITE_DB_NAME = "mathion_site"
ASSET_MARKER = ".mathion-site"
COURSE_SLUG = "applied-statistics"
VIDEO_URL = "https://www.youtube.com/embed/f6bx7KPz0oU"
APP_FILES = ("asta-b101.js", "asta-b102.js", "asta-b204.js")

SUPERUSER = ("Nils Eriksen", "nils.eriksen@example.org")
ADMIN = ("Ingrid Halvorsen", "ingrid.halvorsen@example.org")
CO_ADMIN = ("Jonas Dahl", "jonas.dahl@example.org")   # writes the course with Ingrid; teaches nothing
TEACHERS = [
    ("Tomas Berg", "tomas.berg@example.org"),
    ("Amara Okafor", "amara.okafor@example.org"),
    ("Lucia Romano", "lucia.romano@example.org"),
]
STUDENTS = [
    ("Aiko Tanaka", "aiko.tanaka@example.org"),
    ("Ben Fischer", "ben.fischer@example.org"),
    ("Chloé Martin", "chloe.martin@example.org"),
    ("Daniel Kowalski", "daniel.kowalski@example.org"),
    ("Elif Yilmaz", "elif.yilmaz@example.org"),
    ("Finn Larsen", "finn.larsen@example.org"),
    ("Grace Mensah", "grace.mensah@example.org"),
    ("Hugo Silva", "hugo.silva@example.org"),
    ("Isla Murray", "isla.murray@example.org"),
    ("Jonas Weber", "jonas.weber@example.org"),
    ("Kira Novak", "kira.novak@example.org"),
    ("Leo Moreau", "leo.moreau@example.org"),
]
# Share of the course each student has covered, so progress differs.
COVERAGE = [1.0, 0.95, 0.9, 0.8, 0.75, 0.7, 0.6, 0.5, 0.45, 0.35, 0.2, 0.1]


@dataclass
class SiteDemo:
    course_slug: str
    admin_email: str
    co_admin_email: str
    teacher_emails: list[str]
    student_emails: list[str]
    superuser_email: str
    run_id: int


def require_site_database(url: str) -> None:
    """Stop unless the URL names the site database, so dev or test data is never touched."""
    parsed = make_url(url)
    if parsed.database != SITE_DB_NAME or parsed.query:
        raise SystemExit(f"Refusing to seed database '{parsed.database}': only '{SITE_DB_NAME}' "
                         "is allowed, with no query options.")


def require_site_assets(root: Path) -> None:
    """Stop unless the asset folder is new, empty, or already the site's; then mark it."""
    marker = root / ASSET_MARKER
    if root.is_dir() and any(root.iterdir()) and not marker.is_file():
        raise SystemExit(f"Refusing to use asset folder {root}: it holds other files and no {ASSET_MARKER}.")
    root.mkdir(parents=True, exist_ok=True)
    marker.touch()


def make_pdf(line: str) -> bytes:
    """A one-page PDF showing one line of text."""
    safe = line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    stream = f"BT /F1 14 Tf 72 720 Td ({safe}) Tj ET".encode("latin-1", "replace")
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for n, body in enumerate(objs, start=1):
        offsets.append(len(out))
        out += f"{n} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


# ---- course content -------------------------------------------------------

def _page(title: str, body: str) -> dict:
    return {"type": "static_page", "title": title, "md": body}


def _quiz(title: str, questions: list[dict]) -> dict:
    return {"type": "quiz", "title": title, "questions": questions}


def _app(title: str, script: str) -> dict:
    return {"type": "interactive_app", "title": title, "script": script}


VIDEO = {"type": "video", "title": "How much sugar in apples?", "url": VIDEO_URL}

BLOCKS = [
    {
        "title": "Descriptive statistics",
        "info": "Describe a sample with numbers and plots: location, spread, quantiles.",
        "sequences": [
            ("Quantiles and percentiles", [
                _page("Introduction", (
                    "A **quantile** splits ordered data so that a given share of the values lies below it. "
                    "The median is the 0.5 quantile.\n\n"
                    "For a sample $x_1, \\dots, x_n$ the mean is\n\n"
                    "$$\\bar{x} = \\frac{1}{n}\\sum_{i=1}^{n} x_i$$\n\n"
                    "and the sample standard deviation is\n\n"
                    "$$s = \\sqrt{\\frac{1}{n-1}\\sum_{i=1}^{n}(x_i - \\bar{x})^2}.$$\n\n"
                    "Slides for this lesson: [lecture-1-quantiles.pdf](lecture-1-quantiles.pdf)."
                )),
                VIDEO,
                _app("Quantiles, quartiles, percentiles", APP_FILES[0]),
                _quiz("Check yourself", [
                    {"text": "Which quantile is the median?", "type": "single_choice",
                     "options": [("0.25", False), ("0.5", True), ("0.75", False)]},
                    {"text": "The values are 2, 4, 4, 5, 7. What is their mean?", "type": "numeric_answer",
                     "numeric": Decimal("4.4"), "precision": 1},
                ]),
            ]),
            ("Distributions and histograms", [
                _page("Histograms", (
                    "A histogram counts how many values fall in each interval (bin). "
                    "The choice of bin width changes how the shape looks."
                )),
                _quiz("Shapes of distributions", [
                    {"text": "Which statistics are measures of spread?", "type": "multiple_choice",
                     "options": [("Variance", True), ("Median", False), ("Interquartile range", True),
                                 ("Mode", False)]},
                ]),
            ]),
        ],
    },
    {
        "title": "Inferential statistics",
        "info": "From a sample to the population: sampling distributions, intervals and tests.",
        "sequences": [
            ("Sampling distributions", [
                _page("The central limit theorem", (
                    "The mean of $n$ independent values with mean $\\mu$ and standard deviation $\\sigma$ "
                    "has standard error\n\n$$SE = \\frac{\\sigma}{\\sqrt{n}}.$$"
                )),
                _app("Samples and populations", APP_FILES[1]),
                _quiz("Standard error", [
                    {"text": "If $\\sigma = 10$ and $n = 25$, what is the standard error?",
                     "type": "numeric_answer", "numeric": Decimal("2"), "precision": 0},
                ]),
            ]),
            ("Confidence intervals", [
                _page("Confidence intervals", (
                    "A 95% confidence interval for the mean is\n\n"
                    "$$\\bar{x} \\pm t_{0.975,\\,n-1}\\,\\frac{s}{\\sqrt{n}}.$$"
                )),
                _app("Confidence interval for the mean", APP_FILES[2]),
                _quiz("Interpreting an interval", [
                    {"text": "A wider interval comes from…", "type": "single_choice",
                     "options": [("a larger sample", False), ("a higher confidence level", True),
                                 ("a smaller standard deviation", False)]},
                ]),
            ]),
            ("Hypothesis tests", [
                _page("The t-test", (
                    "The one-sample t statistic is $t = \\dfrac{\\bar{x} - \\mu_0}{s / \\sqrt{n}}$."
                )),
            ]),
        ],
    },
    {
        "title": "Regression",
        "info": "Relationships between two variables: correlation and the straight-line model.",
        "sequences": [
            ("Correlation", [
                _page("Pearson correlation", (
                    "$$r = \\frac{\\sum (x_i - \\bar{x})(y_i - \\bar{y})}"
                    "{\\sqrt{\\sum (x_i - \\bar{x})^2 \\sum (y_i - \\bar{y})^2}}$$"
                )),
                _quiz("Correlation", [
                    {"text": "Which value of $r$ shows the strongest linear relationship?", "type": "single_choice",
                     "options": [("0.3", False), ("-0.9", True), ("0.6", False)]},
                ]),
            ]),
            ("Simple linear regression", [
                _page("The model", "The model is $y = b_0 + b_1 x + e$, fitted by least squares."),
                _quiz("Terms", [
                    {"text": "What is the usual name of the differences between observed and fitted values? "
                             "(one word)", "type": "text_answer", "text_answer": "residuals"},
                ]),
            ]),
        ],
    },
]


def _archived_blocks() -> list[dict]:
    """The old version: the first lesson's page and video only."""
    title, items = BLOCKS[0]["sequences"][0]
    kept = [i for i in items if i["type"] in ("static_page", "video")]
    return [{**BLOCKS[0], "sequences": [(title, kept)]}]


def _write(path: str, data: bytes) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)


def _course_file(db: Session, asset_root: Path, version: CourseVersion, filename: str, data: bytes,
                 uploader: User) -> None:
    _write(os.path.join(asset_root, "courses", str(version.id), filename), data)
    db.add(Asset(version_id=version.id, filename=filename, file_size=len(data),
                 mime_type=get_mime_type(filename.rsplit(".", 1)[1]), uploaded_by=uploader.id))
    db.flush()


def _build_version(db: Session, version: CourseVersion, blocks: list[dict],
                   asset_root: Path, apps_dir: Path, admin: User) -> None:
    _course_file(db, asset_root, version, "lecture-1-quantiles.pdf",
                 make_pdf("Applied statistics - lecture 1: quantiles"), admin)
    for script in {i["script"] for b in blocks for s in b["sequences"] for i in s[1]
                   if i["type"] == "interactive_app"}:
        _course_file(db, asset_root, version, script, (apps_dir / script).read_bytes(), admin)

    for b_order, b in enumerate(blocks, start=1):
        block = Block(version_id=version.id, title=b["title"], slug=slugify(b["title"]), order=b_order,
                      info=b["info"], info_html=render_markdown(b["info"]),
                      published_at=version.published_at)   # published and archived versions: every block
        db.add(block)
        db.flush()
        for s_order, (s_title, items) in enumerate(b["sequences"], start=1):
            seq = Sequence(block_id=block.id, title=s_title, slug=slugify(s_title), order=s_order)
            db.add(seq)
            db.flush()
            for i_order, spec in enumerate(items, start=1):
                item = Item(sequence_id=seq.id, title=spec["title"], slug=slugify(spec["title"]), order=i_order,
                            type=spec["type"])
                if spec["type"] == "static_page":
                    item.content_md = spec["md"]
                    item.content_html = render_with_assets(db, version.id, spec["md"])
                elif spec["type"] == "video":
                    item.video_url = spec["url"]
                elif spec["type"] == "interactive_app":
                    item.script_url = spec["script"]
                db.add(item)
                db.flush()
                if spec["type"] == "static_page":
                    sync_asset_references(db, version.id, [spec["md"]], {"item_id": item.id})
                elif spec["type"] == "interactive_app":
                    sync_script_reference(db, version.id, item.id, spec["script"])
                elif spec["type"] == "quiz":
                    _add_questions(db, item, spec["questions"])


def _add_questions(db: Session, item: Item, questions: list[dict]) -> None:
    for q_order, q in enumerate(questions, start=1):
        question = Question(item_id=item.id, text_md=q["text"], text_html=render_markdown(q["text"]),
                            type=q["type"], order=q_order, correct_numeric=q.get("numeric"),
                            precision=q.get("precision"), correct_text=q.get("text_answer"))
        db.add(question)
        db.flush()
        for o_order, (label, correct) in enumerate(q.get("options", []), start=1):
            db.add(AnswerOption(question_id=question.id, text=label, is_correct=correct, order=o_order))
        db.flush()


# ---- clean-up ----------------------------------------------------------------

def _clear(db: Session, asset_root: Path) -> None:
    course = db.scalar(select(Course).where(Course.slug == COURSE_SLUG))
    if course:
        version_ids = [v.id for v in course.versions]
        run_ids = db.scalars(select(Run.id).where(Run.version_id.in_(version_ids))).all()
        if run_ids:
            mp_ids = db.scalars(select(MiniProject.id).where(MiniProject.run_id.in_(run_ids))).all()
            db.execute(delete(Submission).where(Submission.mini_project_id.in_(mp_ids)))
            db.execute(delete(Run).where(Run.id.in_(run_ids)))
        db.delete(course)
        db.flush()
        for vid in version_ids:
            shutil.rmtree(os.path.join(asset_root, "courses", str(vid)), ignore_errors=True)
        for rid in run_ids:
            shutil.rmtree(os.path.join(asset_root, "runs", str(rid)), ignore_errors=True)
    emails = [e for _, e in [SUPERUSER, ADMIN, CO_ADMIN, *TEACHERS, *STUDENTS]]
    db.execute(delete(User).where(User.email.in_(emails)))
    db.execute(delete(RateLimitEntry).where(or_(*[RateLimitEntry.key.endswith(f":{e}") for e in emails])))
    db.flush()
    db.expire_all()


# ---- people, run and progress -----------------------------------------------

def _users(db: Session, people: list[tuple[str, str]], since: datetime, superuser: bool = False) -> list[User]:
    users = [User(email=e, full_name=n, is_superuser=superuser, created_at=since) for n, e in people]
    db.add_all(users)
    db.flush()
    return users


def _items_in_order(db: Session, version: CourseVersion) -> list[Item]:
    return db.scalars(
        select(Item).join(Sequence).join(Block).where(Block.version_id == version.id)
        .order_by(Block.order, Sequence.order, Item.order)
    ).all()


def _answers(item: Item, right: bool) -> dict:
    """Answers for every question: all right, or the first one wrong."""
    answers: dict[str, list[int] | str] = {}
    for n, q in enumerate(item.questions):
        wrong = not right and n == 0
        if q.type in ("single_choice", "multiple_choice"):
            picks = [o.id for o in q.options if o.is_correct != wrong]
            answers[str(q.id)] = picks[:1] if q.type == "single_choice" else picks
        elif q.type == "numeric_answer":
            answers[str(q.id)] = format((q.correct_numeric + (1 if wrong else 0)).normalize(), "f")
        else:
            answers[str(q.id)] = "errors" if wrong else q.correct_text
    return answers


def _score(item: Item, answers: dict) -> tuple[int, int]:
    got = total = 0
    for q in item.questions:
        ids = {o.id for o in q.options}
        right = {o.id for o in q.options if o.is_correct}
        p, t = evaluate_question(q_type=q.type, student_answer=answers[str(q.id)], correct_option_ids=right,
                                 all_option_ids=ids, correct_numeric=q.correct_numeric, precision=q.precision,
                                 correct_text=q.correct_text)
        got, total = got + p, total + t
    return got, total


def _progress(db: Session, run: Run, students: list[User], items: list[Item], now: datetime) -> None:
    for k, (student, share) in enumerate(zip(students, COVERAGE)):
        for n, item in enumerate(items[: round(len(items) * share)]):
            state = UserItemState(user_id=student.id, item_id=item.id, run_id=run.id, is_covered=True,
                                  time_spent=60 + 17 * n, last_visited_at=now - timedelta(days=40 - n))
            if item.type == "quiz":
                answers = _answers(item, right=(k + n) % 3 != 0)
                state.attempt_count = 1
                state.last_answers = answers
                state.last_score_correct, state.last_score_total = _score(item, answers)
            db.add(state)
    db.flush()


def _run_file(asset_root: Path, run: Run, *parts: str) -> str:
    return os.path.join(asset_root, "runs", str(run.id), *parts)


def _mini_projects(db: Session, asset_root: Path, run: Run, blocks: list[Block], groups: list[Group],
                   submitters: list[User], teachers: list[User], now: datetime) -> None:
    days = [(-20, -15, 10), (7, 10, 20), (40, 45, 60)]
    for block, (soft, hard, resub) in zip(blocks, days):
        filename = f"project-{block.order}-assignment.pdf"
        data = make_pdf(f"Mini-project {block.order}: {block.title}")
        _write(_run_file(asset_root, run, "assets", filename), data)
        asset = RunAsset(run_id=run.id, filename=filename, file_size=len(data), mime_type="application/pdf",
                         uploaded_by=teachers[0].id)
        db.add(asset)
        db.flush()
        md = (f"Work in your group on a short analysis for **{block.title}**. "
              f"The assignment and the data are in [{filename}]({filename}). "
              "Upload your report as one PDF file.")
        mp = MiniProject(run_id=run.id, block_id=block.id, assignment_md=md,
                         assignment_html=render_with_run_assets(db, run.id, md),
                         soft_deadline=now + timedelta(days=soft), hard_deadline=now + timedelta(days=hard),
                         resubmission_deadline=now + timedelta(days=resub), is_published=block.order <= 2)
        db.add(mp)
        db.flush()
        sync_run_asset_references(db, run.id, md, mp.id)

    first, second = db.scalars(select(MiniProject).where(MiniProject.run_id == run.id)
                               .join(Block).order_by(Block.order)).all()[:2]
    plan: list[tuple[MiniProject, int, int, tuple[str, str] | None]] = [  # mini-project, group, days ago, evaluation
        (first, 0, 22, ("minor_revision", "Good analysis. Please add a boxplot of the data and "
                                          "explain why you chose the median.")),
        (first, 1, 21, ("accepted", "Clear report, well done.")),
        (second, 0, 2, None),
    ]
    for mp, g, ago, evaluation in plan:
        group, block = groups[g], db.get(Block, mp.block_id)
        name = build_submission_filename(block.order, group.name, 1)
        data = make_pdf(f"Report, mini-project {block.order}, {group.name}")
        _write(_run_file(asset_root, run, "submissions", str(group.id), name), data)
        sub = Submission(mini_project_id=mp.id, group_id=group.id, submission_number=1,
                         submitted_by=submitters[g].id, submitted_at=now - timedelta(days=ago),
                         file_path=name, file_size=len(data))
        db.add(sub)
        db.flush()
        mp.first_submitted_at = mp.first_submitted_at or sub.submitted_at
        if evaluation:
            result, note = evaluation
            feedback = None
            if result != "accepted":
                feedback = build_feedback_filename(block.order, group.name, 1)
                _write(_run_file(asset_root, run, "submissions", str(group.id), feedback),
                       make_pdf(f"Feedback, mini-project {block.order}, {group.name}"))
            db.add(Evaluation(submission_id=sub.id, evaluated_by=teachers[g].id, result=result,
                              feedback_text=note, feedback_file=feedback,
                              evaluated_at=now - timedelta(days=ago - 3)))
    db.flush()


def _site_settings(db: Session, now: datetime) -> None:
    row = db.get(SiteSettings, 1) or SiteSettings(id=1)
    row.email_on = True
    row.time_zone = "Europe/Copenhagen"
    row.smtp_host = "smtp.example.org"
    row.smtp_port = 587
    row.smtp_username = "mathion@example.org"
    row.email_from = "mathion@example.org"
    row.smtp_password_sealed = seal("made-up-password", settings.secret_key)
    row.email_on_at = now - timedelta(days=90)
    row.email_off_at = None
    row.card_test_at = now - timedelta(days=90)
    row.card_test_ok = True
    row.last_sent_at = now - timedelta(days=1)
    row.site_name_kept = True
    row.sign_in_kept = True
    db.add(row)
    db.execute(delete(SiteSetup))
    db.flush()


def seed(db: Session, asset_root: Path, apps_dir: Path) -> SiteDemo:
    """Build the made-up course, people, run and progress from scratch (flushes, does not commit)."""
    now = datetime.now(timezone.utc)
    _clear(db, asset_root)

    [superuser] = _users(db, [SUPERUSER], now - timedelta(days=450), superuser=True)
    [admin] = _users(db, [ADMIN], now - timedelta(days=440))
    [co_admin] = _users(db, [CO_ADMIN], now - timedelta(days=60))
    teachers = _users(db, TEACHERS, now - timedelta(days=100))
    students = _users(db, STUDENTS, now - timedelta(days=76))

    course = Course(slug=COURSE_SLUG, name="Applied statistics",
                    description="Descriptive and inferential statistics and simple regression.")
    db.add(course)
    db.flush()
    db.add(CourseAdmin(course_id=course.id, user_id=admin.id, role=ROLE_MAIN))
    db.add(CourseAdmin(course_id=course.id, user_id=co_admin.id, role=ROLE_CO))

    info = ("An introduction to applied statistics: describing data, drawing conclusions from samples, "
            "and simple regression. Each block ends with a mini-project done in groups.")
    old = CourseVersion(course_id=course.id, state="archived", label="2025", info_md=info,
                        created_at=now - timedelta(days=430),
                        info_html=render_markdown(info), published_at=now - timedelta(days=420),
                        archived_at=now - timedelta(days=100))
    new = CourseVersion(course_id=course.id, state="published", label="2026", info_md=info,
                        created_at=now - timedelta(days=110),
                        info_html=render_markdown(info), published_at=now - timedelta(days=95))
    db.add_all([old, new])
    db.flush()
    _build_version(db, old, _archived_blocks(), asset_root, apps_dir, admin)
    _build_version(db, new, BLOCKS, asset_root, apps_dir, admin)

    today = now.date()
    run = Run(version_id=new.id, title="Autumn 2026", start_date=today - timedelta(days=75),
              end_date=today + timedelta(days=70), groups_enabled=True, is_published=True, created_by=admin.id,
              created_at=now - timedelta(days=80))
    db.add(run)
    db.flush()
    db.add_all([RunTeacher(run_id=run.id, user_id=t.id) for t in teachers])
    groups = [Group(run_id=run.id, name="A"), Group(run_id=run.id, name="B")]
    db.add_all(groups)
    db.flush()
    for n, student in enumerate(students):
        db.add(StudentEnrollment(user_id=student.id, version_id=new.id, is_active=True, run_id=run.id))
        db.add(RunStudent(run_id=run.id, user_id=student.id, group_id=groups[n % 2].id))
    db.flush()

    blocks = db.scalars(select(Block).where(Block.version_id == new.id).order_by(Block.order)).all()
    _mini_projects(db, asset_root, run, blocks, groups, students[:2], teachers, now)
    _progress(db, run, students, _items_in_order(db, new), now)
    _site_settings(db, now)

    return SiteDemo(course_slug=COURSE_SLUG, admin_email=ADMIN[1], co_admin_email=CO_ADMIN[1],
                    teacher_emails=[e for _, e in TEACHERS],
                    student_emails=[e for _, e in STUDENTS], superuser_email=SUPERUSER[1], run_id=run.id)


def main() -> None:
    from mathion.database import SessionLocal

    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--apps", type=Path, required=True, help="folder holding the built Graasta apps")
    args = parser.parse_args()
    require_site_database(settings.database_url)
    require_site_assets(Path(settings.asset_path))
    missing = [a for a in APP_FILES if not (args.apps / a).is_file()]
    if missing:
        raise SystemExit(f"Missing app files in {args.apps}: {', '.join(missing)}")
    db = SessionLocal()
    try:
        if db.scalar(text("select current_database()")) != SITE_DB_NAME:
            raise SystemExit(f"Refusing to seed: the connected database is not '{SITE_DB_NAME}'.")
        demo = seed(db, Path(settings.asset_path), args.apps)
        db.commit()
    finally:
        db.close()
    print(f"Course: /courses/{demo.course_slug}  run id {demo.run_id}")
    print(f"Superuser: {demo.superuser_email}\nMain admin: {demo.admin_email}\nCo-admin: {demo.co_admin_email}")
    print("Teachers: " + ", ".join(demo.teacher_emails))
    print("Students: " + ", ".join(demo.student_emails))


if __name__ == "__main__":
    main()
