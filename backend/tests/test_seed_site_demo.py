import os
from collections import Counter

import pytest
from sqlalchemy import func, select

from mathion.models import (
    Asset, AssetReference, Block, Course, CourseAdmin, CourseVersion, Evaluation, Group, Item, MiniProject, Run,
    RunAsset, RunStudent, RunTeacher, Sequence, Submission,
)
from mathion.models_auth import RateLimitEntry, User, UserItemState
from mathion import setup_state
from mathion.api.text_utils import slugify
from mathion.quiz import grade_quiz
from mathion.student_runs import current_run_ids
from scripts.seed_site_demo import require_site_assets, require_site_database, seed

VIDEO = "https://www.youtube.com/embed/f6bx7KPz0oU"
APPS = ("asta-b101.js", "asta-b102.js", "asta-b204.js")


@pytest.fixture
def apps_dir(tmp_path_factory):
    d = tmp_path_factory.mktemp("apps")
    for name in APPS:
        (d / name).write_text("document.getElementById('app-root').textContent = 'app';\n")
    return d


def _published(db):
    course = db.scalar(select(Course).where(Course.slug == "applied-statistics"))
    return db.scalar(select(CourseVersion).where(
        CourseVersion.course_id == course.id, CourseVersion.state == "published"))


def test_refuses_any_database_but_mathion_site():
    for url in ("postgresql+psycopg://u:p@127.0.0.1:5432/mathion",
                "postgresql+psycopg://u:p@127.0.0.1:5432/mathion_test"):
        with pytest.raises(SystemExit):
            require_site_database(url)
    assert require_site_database("postgresql+psycopg://u:p@127.0.0.1:5432/mathion_site") is None


def test_refuses_a_query_that_picks_another_database():
    with pytest.raises(SystemExit):
        require_site_database("postgresql+psycopg://u:p@127.0.0.1:5432/mathion_site?dbname=mathion")


def test_refuses_an_asset_folder_with_other_files(tmp_path):
    (tmp_path / "courses").mkdir()
    with pytest.raises(SystemExit):
        require_site_assets(tmp_path)


def test_accepts_a_new_or_marked_asset_folder(tmp_path):
    new = tmp_path / "new"
    require_site_assets(new)
    assert (new / ".mathion-site").is_file()
    (new / "courses").mkdir()
    require_site_assets(new)


def test_seed_builds_the_course(db, asset_tmpdir, apps_dir):
    seed(db, asset_tmpdir, apps_dir)
    course = db.scalar(select(Course).where(Course.slug == "applied-statistics"))
    assert course.name == "Applied statistics"
    states = sorted(v.state for v in course.versions)
    assert states == ["archived", "published"]
    version = _published(db)
    assert db.scalar(select(func.count(Block.id)).where(Block.version_id == version.id)) == 3
    items = db.scalars(select(Item).join(Sequence).join(Block).where(Block.version_id == version.id)).all()
    assert {"static_page", "video", "quiz", "interactive_app"} <= {i.type for i in items}
    assert [i.video_url for i in items if i.type == "video"] and all(
        i.video_url == VIDEO for i in items if i.type == "video")
    apps = [i for i in items if i.type == "interactive_app"]
    assert 2 <= len(apps) <= 3
    for item in apps:
        assert db.scalar(select(Asset).where(Asset.version_id == version.id, Asset.filename == item.script_url))
        assert os.path.isfile(os.path.join(asset_tmpdir, "courses", str(version.id), item.script_url))


def test_seed_course_has_a_main_admin_and_one_co_admin(db, asset_tmpdir, apps_dir):
    demo = seed(db, asset_tmpdir, apps_dir)
    course = db.scalar(select(Course).where(Course.slug == demo.course_slug))
    rows = db.execute(select(User.email, CourseAdmin.role).join(CourseAdmin, CourseAdmin.user_id == User.id)
                      .where(CourseAdmin.course_id == course.id)).all()
    assert sorted(rows) == sorted([(demo.admin_email, "main"), (demo.co_admin_email, "co")])
    co = db.scalar(select(User.id).where(User.email == demo.co_admin_email))
    assert db.scalar(select(func.count()).select_from(RunTeacher).where(RunTeacher.user_id == co)) == 0
    assert db.scalar(select(func.count()).select_from(RunStudent).where(RunStudent.user_id == co)) == 0


def test_seed_people_are_made_up(db, asset_tmpdir, apps_dir):
    demo = seed(db, asset_tmpdir, apps_dir)
    assert len(demo.teacher_emails) == 3
    assert len(demo.student_emails) == 12
    superusers = db.scalars(select(User).where(User.is_superuser.is_(True))).all()
    assert [u.email for u in superusers] == [demo.superuser_email]
    emails = db.scalars(select(User.email)).all()
    assert len(emails) == 1 + 3 + 12 + 1 + 1
    assert all(e.endswith("@example.org") for e in emails)
    run_groups = Counter(db.scalars(select(RunStudent.group_id).where(RunStudent.run_id == demo.run_id)).all())
    assert sorted(run_groups.values()) == [6, 6]


def test_seed_run_has_groups_and_progress(db, asset_tmpdir, apps_dir):
    demo = seed(db, asset_tmpdir, apps_dir)
    run = db.get(Run, demo.run_id)
    assert run.groups_enabled and run.is_published
    assert db.scalar(select(func.count(RunTeacher.id)).where(RunTeacher.run_id == run.id)) == 3
    assert db.scalar(select(func.count(RunStudent.id)).where(RunStudent.run_id == run.id)) == 12
    assert db.scalar(select(func.count(Group.id)).where(Group.run_id == run.id)) == 2
    assert db.scalar(select(func.count(MiniProject.id)).where(MiniProject.run_id == run.id)) == 3
    subs = db.scalars(select(Submission).join(MiniProject).where(MiniProject.run_id == run.id)).all()
    assert subs
    for sub in subs:
        group_dir = os.path.join(asset_tmpdir, "runs", str(run.id), "submissions", str(sub.group_id))
        assert os.path.isfile(os.path.join(group_dir, sub.file_path))
    evals = db.scalars(select(Evaluation).where(Evaluation.submission_id.in_([s.id for s in subs]))).all()
    assert any(e.feedback_text for e in evals)
    covered = Counter(db.scalars(select(UserItemState.user_id).where(UserItemState.is_covered.is_(True))).all())
    student_ids = db.scalars(select(User.id).where(User.email.in_(demo.student_emails))).all()
    assert set(db.scalars(select(UserItemState.run_id))) == {run.id}
    assert all(current_run_ids(db, uid) == {run.version.course_id: run.id} for uid in student_ids)
    assert len({covered.get(uid, 0) for uid in student_ids}) > 1


def test_seed_leaves_setup_done(db, asset_tmpdir, apps_dir):
    seed(db, asset_tmpdir, apps_dir)
    state = setup_state.read(db)
    assert not state.wizard_on
    assert [(s.done, s.reason) for s in state.steps] == [(True, None)] * 4


def test_seed_quiz_attempts_and_feedback_file(db, asset_tmpdir, apps_dir):
    demo = seed(db, asset_tmpdir, apps_dir)
    tried = db.scalars(select(UserItemState).where(UserItemState.attempt_count > 0)).all()
    assert tried and all(s.last_answers and s.last_score_total for s in tried)
    assert {s.last_score_correct == s.last_score_total for s in tried} == {True, False}
    for s in tried:
        item = db.get(Item, s.item_id)
        assert s.last_marks == grade_quiz(item.questions, s.last_answers).marks
    ev = db.scalar(select(Evaluation).where(Evaluation.feedback_file.is_not(None)))
    sub = db.get(Submission, ev.submission_id)
    assert os.path.isfile(os.path.join(asset_tmpdir, "runs", str(demo.run_id), "submissions",
                                       str(sub.group_id), ev.feedback_file))


def test_reseed_spares_other_data_and_old_folders_go(db, asset_tmpdir, apps_dir):
    other = Course(slug="other", name="Other")
    db.add_all([other, User(email="someone@example.org"), RateLimitEntry(key="pin_request:someone@example.org")])
    db.flush()
    (asset_tmpdir / "courses" / "999").mkdir(parents=True)
    first = seed(db, asset_tmpdir, apps_dir)
    old_versions = [v.id for v in db.scalars(select(CourseVersion).join(Course)
                                             .where(Course.slug == "applied-statistics")).all()]
    seed(db, asset_tmpdir, apps_dir)
    assert db.get(Course, other.id) is not None
    assert db.scalar(select(User).where(User.email == "someone@example.org")) is not None
    assert db.scalar(select(func.count(RateLimitEntry.id))) == 1
    assert (asset_tmpdir / "courses" / "999").is_dir()
    assert not (asset_tmpdir / "runs" / str(first.run_id)).exists()
    assert not any((asset_tmpdir / "courses" / str(v)).exists() for v in old_versions)


def test_seed_slugs_are_what_the_app_writes(db, asset_tmpdir, apps_dir):
    seed(db, asset_tmpdir, apps_dir)
    rows = [*db.scalars(select(Block)).all(), *db.scalars(select(Sequence)).all(), *db.scalars(select(Item)).all()]
    assert rows and all(r.slug == slugify(r.title) for r in rows)


def test_seed_dates_are_in_order(db, asset_tmpdir, apps_dir):
    seed(db, asset_tmpdir, apps_dir)
    for v in db.scalars(select(CourseVersion)).all():
        assert v.created_at <= v.published_at
        assert v.archived_at is None or v.published_at <= v.archived_at


def test_seed_twice_gives_the_same_result(db, asset_tmpdir, apps_dir):
    def counts():
        models = (Course, User, Run, Asset, AssetReference, RunAsset, Submission, Evaluation, UserItemState)
        return [db.scalar(select(func.count(m.id))) for m in models]

    seed(db, asset_tmpdir, apps_dir)
    first = counts()
    seed(db, asset_tmpdir, apps_dir)
    assert counts() == first


def test_seed_blocks_are_published(db, asset_tmpdir, apps_dir):
    seed(db, asset_tmpdir, apps_dir)
    course = db.scalar(select(Course).where(Course.slug == "applied-statistics"))
    assert sorted(v.state for v in course.versions) == ["archived", "published"]
    for version in course.versions:
        blocks = db.scalars(select(Block).where(Block.version_id == version.id)).all()
        assert version.published_at is not None
        assert blocks and all(b.published_at == version.published_at for b in blocks)
    mps = db.scalars(select(MiniProject).join(Run).where(Run.version_id == _published(db).id)).all()
    assert mps and all(mp.block.published_at is not None for mp in mps)
