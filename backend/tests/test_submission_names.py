"""A new submission or feedback file never replaces a file already stored (Codex C1)."""
import io
import os

import pytest

from sqlalchemy import select

from mathion.api.submission_files import build_feedback_filename, build_submission_filename, submission_storage_dir
from tests.conftest import FAR_DEADLINE_ISO, NEAR_DEADLINE_ISO

OLD = b"%PDF-1.4 old work"


def _setup(admin_client, db, seed_run_with_groups):
    from mathion.models import Block, Run
    run, ga, _ = seed_run_with_groups()
    block = db.scalars(select(Block).where(Block.version_id == db.get(Run, run["id"]).version_id)).first()
    mp = admin_client.post(f"/api/runs/{run['id']}/mini-projects", json={
        "block_id": block.id, "assignment_md": "x",
        "hard_deadline": NEAR_DEADLINE_ISO, "resubmission_deadline": FAR_DEADLINE_ISO,
    }).json()
    assert admin_client.post(f"/api/mini-projects/{mp['id']}/publish").status_code == 200
    folder = submission_storage_dir(run["id"], ga["id"])
    os.makedirs(folder, exist_ok=True)
    return run, ga, mp, block, folder


def _plant(folder, name):
    """A file left by an earlier submission under the name the next one would get."""
    with open(os.path.join(folder, name), "wb") as f:
        f.write(OLD)


def test_submission_keeps_an_existing_file(admin_client, student_client_for, db, seed_run_with_groups):
    run, ga, mp, block, folder = _setup(admin_client, db, seed_run_with_groups)
    taken = build_submission_filename(block.order, ga["name"], 1)
    _plant(folder, taken)
    r = student_client_for("alice@example.com").post(
        f"/api/mini-projects/{mp['id']}/submissions",
        data={"group_id": ga["id"]}, files={"file": ("r.pdf", io.BytesIO(b"%PDF-1.4 new work"), "application/pdf")})
    assert r.status_code == 201, r.text
    assert open(os.path.join(folder, taken), "rb").read() == OLD
    from mathion.models import Submission
    stored = db.get(Submission, r.json()["id"]).file_path
    assert stored != taken
    assert open(os.path.join(folder, stored), "rb").read() == b"%PDF-1.4 new work"


def test_feedback_keeps_an_existing_file(admin_client, student_client_for, db, seed_run_with_groups):
    run, ga, mp, block, folder = _setup(admin_client, db, seed_run_with_groups)
    sub = student_client_for("alice@example.com").post(
        f"/api/mini-projects/{mp['id']}/submissions",
        data={"group_id": ga["id"]}, files={"file": ("r.pdf", io.BytesIO(b"%PDF-1.4 work"), "application/pdf")}).json()
    taken = build_feedback_filename(block.order, ga["name"], 1)
    _plant(folder, taken)
    r = admin_client.post(f"/api/submissions/{sub['id']}/evaluation",
                          data={"result": "minor_revision", "feedback_text": "See notes"},
                          files={"file": ("f.pdf", io.BytesIO(b"%PDF-1.4 notes"), "application/pdf")})
    assert r.status_code == 201, r.text
    assert open(os.path.join(folder, taken), "rb").read() == OLD
    from mathion.models import Evaluation
    stored = db.scalar(select(Evaluation.feedback_file).where(Evaluation.submission_id == sub["id"]))
    assert stored != taken
    assert open(os.path.join(folder, stored), "rb").read() == b"%PDF-1.4 notes"


def _tmp(folder, body=b"new"):
    path = os.path.join(folder, ".upload-x.tmp")
    with open(path, "wb") as f:
        f.write(body)
    return path


@pytest.mark.parametrize("links", [True, False])
def test_place_new_never_overwrites(tmp_path, monkeypatch, links):
    from mathion.api import submission_files
    if not links:
        def no_link(src, dst):
            raise PermissionError("no hard links")
        monkeypatch.setattr(submission_files.os, "link", no_link)
    folder = str(tmp_path)
    _plant(folder, "a.pdf")
    tmp = _tmp(folder)
    with pytest.raises(FileExistsError):
        submission_files.place_new(tmp, os.path.join(folder, "a.pdf"))
    assert open(os.path.join(folder, "a.pdf"), "rb").read() == OLD
    submission_files.place_new(tmp, os.path.join(folder, "b.pdf"))
    assert open(os.path.join(folder, "b.pdf"), "rb").read() == b"new"
    assert not os.path.exists(tmp)


def test_free_name_counts_up(tmp_path):
    from mathion.api.submission_files import free_name
    folder = str(tmp_path)
    assert free_name(folder, "a.pdf") == "a.pdf"
    _plant(folder, "a.pdf")
    _plant(folder, "a-2.pdf")
    assert free_name(folder, "a.pdf") == "a-3.pdf"


def test_name_taken_meanwhile_is_409(admin_client, student_client_for, db, seed_run_with_groups, monkeypatch):
    from mathion.api import submissions
    run, ga, mp, block, folder = _setup(admin_client, db, seed_run_with_groups)

    def taken(src, dst):
        raise FileExistsError(dst)
    monkeypatch.setattr(submissions, "place_new", taken)
    r = student_client_for("alice@example.com").post(
        f"/api/mini-projects/{mp['id']}/submissions",
        data={"group_id": ga["id"]}, files={"file": ("r.pdf", io.BytesIO(b"%PDF-1.4 w"), "application/pdf")})
    assert (r.status_code, r.json()) == (409, {"detail": "Please submit again."})
    assert [f for f in os.listdir(folder) if f.endswith(".tmp")] == []    # no temp left
    from mathion.models import Submission
    db.rollback()                                      # as closing the request's session does
    assert db.scalar(select(Submission.id).where(Submission.mini_project_id == mp["id"])) is None


def test_name_taken_once_takes_the_next(admin_client, student_client_for, db, seed_run_with_groups, monkeypatch):
    from mathion.api import submissions
    from mathion.models import Submission
    run, ga, mp, block, folder = _setup(admin_client, db, seed_run_with_groups)
    real, calls = submissions.place_new, []

    def first_taken(src, dst):
        calls.append(os.path.basename(dst))
        if len(calls) == 1:
            _plant(folder, os.path.basename(dst))                   # another upload won the name
            raise FileExistsError(dst)
        real(src, dst)
    monkeypatch.setattr(submissions, "place_new", first_taken)
    r = student_client_for("alice@example.com").post(
        f"/api/mini-projects/{mp['id']}/submissions",
        data={"group_id": ga["id"]}, files={"file": ("r.pdf", io.BytesIO(b"%PDF-1.4 mine"), "application/pdf")})
    assert r.status_code == 201, r.text
    stored = db.get(Submission, r.json()["id"]).file_path
    assert stored == calls[1] != calls[0]
    assert open(os.path.join(folder, calls[0]), "rb").read() == OLD
    assert open(os.path.join(folder, stored), "rb").read() == b"%PDF-1.4 mine"


def test_feedback_name_always_taken_saves_nothing(admin_client, student_client_for, db, seed_run_with_groups,
                                                   monkeypatch):
    from mathion.api import evaluations
    from mathion.models import Evaluation
    run, ga, mp, block, folder = _setup(admin_client, db, seed_run_with_groups)
    sub = student_client_for("alice@example.com").post(
        f"/api/mini-projects/{mp['id']}/submissions",
        data={"group_id": ga["id"]}, files={"file": ("r.pdf", io.BytesIO(b"%PDF-1.4 work"), "application/pdf")}).json()

    def taken(src, dst):
        raise FileExistsError(dst)
    monkeypatch.setattr(evaluations, "place_new", taken)
    r = admin_client.post(f"/api/submissions/{sub['id']}/evaluation",
                          data={"result": "minor_revision", "feedback_text": "See notes"},
                          files={"file": ("f.pdf", io.BytesIO(b"%PDF-1.4 notes"), "application/pdf")})
    assert r.status_code == 500, r.text
    assert db.scalar(select(Evaluation.id).where(Evaluation.submission_id == sub["id"])) is None
    assert [f for f in os.listdir(folder) if f.endswith(".tmp")] == []


def test_free_name_skips_stored_names(tmp_path):
    from mathion.api.submission_files import free_name
    assert free_name(str(tmp_path), "a.pdf", {"a.pdf", "a-2.pdf"}) == "a-3.pdf"


def _legacy_row(admin_client, db, run, ga, file_path, feedback=None):
    """A row of another mini-project of the group that holds `file_path` (its file lost)."""
    from datetime import datetime, timezone
    from mathion.models import Block, Evaluation, Run, Submission, User
    b2 = Block(version_id=db.get(Run, run["id"]).version_id, title="B2", slug="b2", order=2,
               published_at=datetime.now(timezone.utc))
    db.add(b2)
    db.commit()
    mp2 = admin_client.post(f"/api/runs/{run['id']}/mini-projects", json={
        "block_id": b2.id, "assignment_md": "y",
        "hard_deadline": NEAR_DEADLINE_ISO, "resubmission_deadline": FAR_DEADLINE_ISO}).json()
    alice = db.scalar(select(User.id).where(User.email == "alice@example.com"))
    row = Submission(mini_project_id=mp2["id"], group_id=ga["id"], submission_number=1, submitted_by=alice,
                     file_path=file_path, file_size=1)
    db.add(row)
    db.flush()
    if feedback:
        db.add(Evaluation(submission_id=row.id, evaluated_by=alice, result="minor_revision", feedback_file=feedback))
    db.commit()
    return mp2


def test_submission_skips_a_name_a_row_holds(admin_client, student_client_for, db, seed_run_with_groups):
    from mathion.models import Submission
    run, ga, mp, block, folder = _setup(admin_client, db, seed_run_with_groups)
    held = build_submission_filename(block.order, ga["name"], 1)
    _legacy_row(admin_client, db, run, ga, held)
    r = student_client_for("alice@example.com").post(
        f"/api/mini-projects/{mp['id']}/submissions",
        data={"group_id": ga["id"]}, files={"file": ("r.pdf", io.BytesIO(b"%PDF-1.4 new"), "application/pdf")})
    assert r.status_code == 201, r.text
    assert db.get(Submission, r.json()["id"]).file_path != held


def test_feedback_skips_a_name_a_row_holds(admin_client, student_client_for, db, seed_run_with_groups):
    from mathion.models import Evaluation
    run, ga, mp, block, folder = _setup(admin_client, db, seed_run_with_groups)
    held = build_feedback_filename(block.order, ga["name"], 1)
    _legacy_row(admin_client, db, run, ga, "other.pdf", feedback=held)
    sub = student_client_for("alice@example.com").post(
        f"/api/mini-projects/{mp['id']}/submissions",
        data={"group_id": ga["id"]}, files={"file": ("r.pdf", io.BytesIO(b"%PDF-1.4 work"), "application/pdf")}).json()
    r = admin_client.post(f"/api/submissions/{sub['id']}/evaluation",
                          data={"result": "minor_revision", "feedback_text": "x"},
                          files={"file": ("f.pdf", io.BytesIO(b"%PDF-1.4 notes"), "application/pdf")})
    assert r.status_code == 201, r.text
    assert db.scalar(select(Evaluation.feedback_file).where(Evaluation.submission_id == sub["id"])) != held


def test_place_new_keeps_a_placed_file_when_the_temp_cannot_go(tmp_path, monkeypatch):
    from mathion.api import submission_files
    folder = str(tmp_path)
    tmp = _tmp(folder)

    def stuck(path):
        raise PermissionError(path)
    monkeypatch.setattr(submission_files.os, "remove", stuck)
    submission_files.place_new(tmp, os.path.join(folder, "b.pdf"))   # no error
    assert open(os.path.join(folder, "b.pdf"), "rb").read() == b"new"


def test_force_delete_keeps_a_file_another_row_stores(admin_client, student_client_for, db, seed_run_with_groups):
    from mathion.models import Submission
    run, ga, mp, block, folder = _setup(admin_client, db, seed_run_with_groups)
    sub = student_client_for("alice@example.com").post(
        f"/api/mini-projects/{mp['id']}/submissions",
        data={"group_id": ga["id"]}, files={"file": ("r.pdf", io.BytesIO(b"%PDF-1.4 kept"), "application/pdf")}).json()
    name = db.get(Submission, sub["id"]).file_path
    mp2 = _legacy_row(admin_client, db, run, ga, name)          # an old overwrite left two rows on one name
    assert admin_client.delete(f"/api/mini-projects/{mp2['id']}", params={"force": "true"}).status_code == 204
    assert open(os.path.join(folder, name), "rb").read() == b"%PDF-1.4 kept"


def test_feedback_name_taken_once_takes_the_next(admin_client, student_client_for, db, seed_run_with_groups,
                                                  monkeypatch):
    from mathion.api import evaluations
    from mathion.models import Evaluation
    run, ga, mp, block, folder = _setup(admin_client, db, seed_run_with_groups)
    sub = student_client_for("alice@example.com").post(
        f"/api/mini-projects/{mp['id']}/submissions",
        data={"group_id": ga["id"]}, files={"file": ("r.pdf", io.BytesIO(b"%PDF-1.4 work"), "application/pdf")}).json()
    real, calls = evaluations.place_new, []

    def first_taken(src, dst):
        calls.append(os.path.basename(dst))
        if len(calls) == 1:
            _plant(folder, os.path.basename(dst))
            raise FileExistsError(dst)
        real(src, dst)
    monkeypatch.setattr(evaluations, "place_new", first_taken)
    r = admin_client.post(f"/api/submissions/{sub['id']}/evaluation",
                          data={"result": "minor_revision", "feedback_text": "x"},
                          files={"file": ("f.pdf", io.BytesIO(b"%PDF-1.4 notes"), "application/pdf")})
    assert r.status_code == 201, r.text
    stored = db.scalar(select(Evaluation.feedback_file).where(Evaluation.submission_id == sub["id"]))
    assert stored == calls[1] != calls[0]
    assert open(os.path.join(folder, calls[0]), "rb").read() == OLD
    assert open(os.path.join(folder, stored), "rb").read() == b"%PDF-1.4 notes"
