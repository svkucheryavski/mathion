"""Round trip Task 2: archive files stored under their own names."""
import io
import os
import shutil
import threading
import time

import pytest

import mathion.archive.importing as importing
from mathion.api import advisory
from mathion.archive.format import ARCHIVE_DRAFT_COPY, ARCHIVE_DRAFT_UPLOAD
from mathion.config import settings
from mathion.database import SessionLocal
from mathion.models import Asset, Block, CourseVersion
from mathion.olx.apply import ApplyRefused
from tests.conftest import set_site

MB = 1024 * 1024
PREFIX = "Archive (unfinished): L"


def _folder(vid: int) -> str:
    return os.path.join(settings.asset_path, "courses", str(vid))


def _course(client, slug="target"):
    r = client.post("/api/courses", json={"slug": slug, "name": "Target", "description": ""})
    assert r.status_code in (200, 201), r.text
    return r.json()["id"]


def _draft(client, course_id, label=PREFIX):
    r = client.post(f"/api/courses/{course_id}/versions", json={"label": label, "info_md": "", "max_quiz_attempts": 1})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _post(client, vid, name, data):
    return client.post(f"/api/versions/{vid}/archive-import/files",
                       files={"file": (name, io.BytesIO(data), "application/octet-stream")})


def _on_disk(vid: int) -> list[str]:
    return sorted(os.listdir(_folder(vid))) if os.path.isdir(_folder(vid)) else []


def _rows(db, vid: int) -> list[str]:
    db.expire_all()
    return sorted(a.filename for a in db.query(Asset).filter(Asset.version_id == vid))


def test_stores_an_old_style_name_as_it_is(admin_client, db):
    vid = _draft(admin_client, _course(admin_client))
    name = "a" * 250 + "-.png"                           # what sanitize_filename cut before 87a60388
    r = _post(admin_client, vid, name, b"PNG")
    assert r.status_code == 201, r.text
    assert r.json()["filename"] == name and r.json()["mime_type"] == "image/png" and r.json()["file_size"] == 3
    with open(os.path.join(_folder(vid), name), "rb") as fh:
        assert fh.read() == b"PNG"
    assert _rows(db, vid) == [name] and _on_disk(vid) == [name]


def test_ignores_site_limits_but_not_55_mb(admin_client, db):
    vid = _draft(admin_client, _course(admin_client))
    set_site(db, max_file_mb=1, max_total_mb=1)
    assert _post(admin_client, vid, "big.png", b"x" * (2 * MB)).status_code == 201
    assert _post(admin_client, vid, "big2.png", b"x" * (2 * MB)).status_code == 201
    r = _post(admin_client, vid, "huge.png", b"x" * (55 * MB + 1))
    assert r.status_code == 400 and r.json()["detail"] == "The file “huge.png” is 56 MB; an archive can carry files up to 55 MB."
    assert _rows(db, vid) == ["big.png", "big2.png"] and _on_disk(vid) == ["big.png", "big2.png"]


@pytest.mark.parametrize("name, data, detail", [
    ("A.png", b"P", "The file “A.png” has a name Mathion never stores"),
    ("fig 1.png", b"P", "The file “fig 1.png” has a name Mathion never stores"),
    (".delete-x.js", b"P", "The file “.delete-x.js” has a name Mathion never stores"),
    ("x.exe", b"P", "The file “x.exe” is of a type the server does not accept."),
    ("e.csv", b" \n\t", "The file “e.csv” is empty."),
    ("e.csv", b"", "The file “e.csv” is empty."),
])
def test_refuses_what_the_check_blocks(admin_client, db, name, data, detail):
    vid = _draft(admin_client, _course(admin_client))
    r = _post(admin_client, vid, name, data)
    assert r.status_code == 400 and r.json()["detail"].startswith(detail), r.text
    assert _rows(db, vid) == [] and _on_disk(vid) == []


def test_a_large_whitespace_file_is_empty(admin_client, db):
    vid = _draft(admin_client, _course(admin_client))
    r = _post(admin_client, vid, "w.csv", b" " * (2 * MB) + b"\n")
    assert r.status_code == 400 and r.json()["detail"] == "The file “w.csv” is empty."
    assert _on_disk(vid) == []


def test_a_name_already_present_is_409_as_the_asset_upload(admin_client, db):
    vid = _draft(admin_client, _course(admin_client))
    assert _post(admin_client, vid, "a.png", b"one").status_code == 201
    r = _post(admin_client, vid, "a.png", b"two")
    assert r.status_code == 409 and r.json()["detail"] == "Asset 'a.png' already exists in this version"
    with open(os.path.join(_folder(vid), "a.png"), "rb") as fh:
        assert fh.read() == b"one"
    assert _on_disk(vid) == ["a.png"]


def test_only_an_empty_archive_draft_of_an_admin(admin_client, auth_client, db):
    course = _course(admin_client)
    plain = _draft(admin_client, course, "My draft")
    r = _post(admin_client, plain, "a.png", b"P")
    assert r.status_code == 409 and r.json()["detail"] == "This draft is not an unfinished archive import."
    full = _draft(admin_client, course)
    db.add(Block(version_id=full, title="B", slug="b", order=1, info="", info_html=""))
    db.commit()
    r = _post(admin_client, full, "a.png", b"P")
    assert r.status_code == 409 and r.json()["detail"] == "This draft already has content; import into a new draft"
    pub = _draft(admin_client, course)
    db.get(CourseVersion, pub).state = "published"
    db.commit()
    r = _post(admin_client, pub, "a.png", b"P")
    assert r.status_code == 409 and r.json()["detail"] == "Can only import into a draft version"
    off = _draft(admin_client, course)
    db.get(CourseVersion, off).is_disabled = True
    db.commit()
    assert _post(admin_client, off, "a.png", b"P").status_code == 403
    other = _draft(admin_client, course)
    assert _post(auth_client, other, "a.png", b"P").status_code == 403
    assert _post(admin_client, 999999, "a.png", b"P").status_code == 404
    for vid in (plain, full, pub, off, other):
        assert _rows(db, vid) == [] and _on_disk(vid) == []


def _while_locked(vid, change, post):
    """Hold the draft lock in another session, post meanwhile, then let go."""
    holder = SessionLocal()
    result = []
    try:
        advisory.advisory_xact_lock(holder, advisory.LOCK_NS_VERSION_INFO, vid)
        change(holder)
        t = threading.Thread(target=lambda: result.append(post()))
        t.start()
        time.sleep(0.5)
        assert t.is_alive() and result == []
        holder.commit()
        t.join(30)
    finally:
        holder.close()
    return result[0]


def test_waits_for_the_draft_lock(admin_client, db):
    vid = _draft(admin_client, _course(admin_client))

    def add_block(holder):
        holder.add(Block(version_id=vid, title="B", slug="b", order=1, info="", info_html=""))
        holder.flush()
    r = _while_locked(vid, add_block, lambda: _post(admin_client, vid, "a.png", b"P"))
    assert r.status_code == 409 and r.json()["detail"] == "This draft already has content; import into a new draft"
    assert _rows(db, vid) == [] and _on_disk(vid) == []


def test_waits_for_the_advisory_lock_alone(admin_client, db):
    vid = _draft(admin_client, _course(admin_client))
    r = _while_locked(vid, lambda holder: None, lambda: _post(admin_client, vid, "a.png", b"P"))
    assert r.status_code == 201, r.text
    assert _rows(db, vid) == ["a.png"]


def test_delete_and_upload_serialise(admin_client, db):
    vid = _draft(admin_client, _course(admin_client))
    assert _post(admin_client, vid, "first.png", b"P").status_code == 201

    def discard(holder):                                 # as olx-import/discard: delete, commit, then the folder
        holder.delete(holder.get(CourseVersion, vid))
        holder.flush()
    r = _while_locked(vid, discard, lambda: _post(admin_client, vid, "late.png", b"P"))
    assert r.status_code == 404
    assert _on_disk(vid) == ["first.png"]                # nothing landed in the deleted draft's folder
    shutil.rmtree(_folder(vid), ignore_errors=True)
    db.expire_all()
    assert db.get(CourseVersion, vid) is None and not os.path.exists(_folder(vid))


def test_the_draft_cap_is_5_gb(admin_client, db, monkeypatch):
    vid = _draft(admin_client, _course(admin_client))
    monkeypatch.setattr(importing, "UNPACKED_MAX", 10)
    assert _post(admin_client, vid, "a.csv", b"123456").status_code == 201
    r = _post(admin_client, vid, "b.csv", b"123456")
    assert r.status_code == 400 and r.json()["detail"] == "The draft's files would add up to more than 5 GB."
    assert _rows(db, vid) == ["a.csv"] and _on_disk(vid) == ["a.csv"]


def test_build_refuses_a_draft_without_the_archive_prefix(admin_client, db):
    vid = _draft(admin_client, _course(admin_client), "Mine")
    r = admin_client.post(f"/api/versions/{vid}/archive-import/build", json={"document": {}, "files": []})
    assert r.status_code == 409 and r.json()["detail"] == "This draft is not an unfinished archive import."
    db.expire_all()
    assert db.get(CourseVersion, vid).label == "Mine" and db.query(Block).filter(Block.version_id == vid).count() == 0


def test_a_version_deleted_right_after_the_commit_is_404(admin_client, db, monkeypatch):
    vid = _draft(admin_client, _course(admin_client))
    real = db.commit

    def commit_then_delete():                            # a plain version delete runs once the row lock is free
        real()
        with SessionLocal() as other:
            other.delete(other.get(CourseVersion, vid))
            other.commit()
    monkeypatch.setattr(db, "commit", commit_then_delete)
    r = _post(admin_client, vid, "a.png", b"P")
    monkeypatch.undo()
    assert r.status_code == 404 and r.json()["detail"] == "Version not found"


def test_a_failed_write_leaves_no_row_and_no_file(admin_client, db, monkeypatch):
    vid = _draft(admin_client, _course(admin_client))

    def broken(*args):
        raise OSError("disk full")
    monkeypatch.setattr(importing.os, "replace", broken)
    r = _post(admin_client, vid, "a.png", b"P")
    monkeypatch.undo()
    assert r.status_code == 500 and r.json()["detail"] == "Failed to write asset to disk"
    assert _rows(db, vid) == [] and _on_disk(vid) == []


def test_an_asset_deleted_right_after_the_commit_is_404(admin_client, db, monkeypatch):
    vid = _draft(admin_client, _course(admin_client))
    real = db.commit

    def commit_then_delete():                            # an ordinary asset delete right after the commit
        real()
        with SessionLocal() as other:
            other.query(Asset).filter(Asset.version_id == vid).delete()
            other.commit()
    monkeypatch.setattr(db, "commit", commit_then_delete)
    r = _post(admin_client, vid, "a.png", b"P")
    monkeypatch.undo()
    assert r.status_code == 404 and r.json()["detail"] == "Asset not found"


def test_a_failed_copy_leaves_no_row_and_no_file(admin_client, db, monkeypatch):
    vid = _draft(admin_client, _course(admin_client))
    real = importing.os.fdopen

    class Full:
        def __init__(self, f):
            self.f = f

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            self.f.close()

        def write(self, data):
            raise OSError("disk full")
    monkeypatch.setattr(importing.os, "fdopen", lambda fd, mode: Full(real(fd, mode)))
    r = _post(admin_client, vid, "a.png", b"P")
    monkeypatch.undo()
    assert r.status_code == 500 and r.json()["detail"] == "Failed to write asset to disk"
    assert _rows(db, vid) == [] and _on_disk(vid) == []


class _Understated(io.BytesIO):
    """A stream that measures smaller than it reads."""

    def tell(self):
        return 3


def test_the_copy_stops_past_55_mb_whatever_was_measured(admin_client, db, superuser, monkeypatch):
    vid = _draft(admin_client, _course(admin_client))
    monkeypatch.setattr(importing, "ARCHIVE_FILE_MAX", 10)
    with pytest.raises(ApplyRefused) as exc:
        importing.store_archive_file(db, vid, "a.csv", _Understated(b"x" * 11), superuser.id)
    db.rollback()
    assert exc.value.status == 400 and exc.value.detail.startswith("The file “a.csv” is ")
    assert _rows(db, vid) == [] and _on_disk(vid) == []


def _asset_upload(client, vid, name, data):
    return client.post(f"/api/versions/{vid}/assets", files={"file": (name, io.BytesIO(data), "text/csv")})


def test_the_ordinary_upload_refuses_an_unfinished_archive_draft(admin_client, db):
    vid = _draft(admin_client, _course(admin_client))
    r = _asset_upload(admin_client, vid, "a.csv", b"3,4\n")
    assert r.status_code == 409 and r.json()["detail"] == ARCHIVE_DRAFT_UPLOAD
    assert _rows(db, vid) == [] and _on_disk(vid) == []


def test_the_ordinary_upload_still_fills_an_open_edx_draft_and_a_built_version(admin_client, db):
    cid = _course(admin_client)
    olx = _draft(admin_client, cid, label="Open edX (unfinished): L")
    assert _asset_upload(admin_client, olx, "a.csv", b"1,2\n").status_code == 201
    built = _draft(admin_client, cid, label="Archive L")
    assert _asset_upload(admin_client, built, "a.csv", b"1,2\n").status_code == 201


def test_the_ordinary_upload_fills_a_prefixed_version_that_is_not_an_empty_draft(admin_client, db):
    cid = _course(admin_client)
    built = _draft(admin_client, cid)                    # old content keeps the prefix label after Build
    db.add(Block(version_id=built, title="B", slug="b", order=1, info="", info_html=""))
    pub = _draft(admin_client, cid)
    db.get(CourseVersion, pub).state = "published"
    db.commit()
    assert _asset_upload(admin_client, built, "a.csv", b"1,2\n").status_code == 201
    assert _asset_upload(admin_client, pub, "a.csv", b"1,2\n").status_code == 201


def test_a_prefixed_version_cannot_start_with_copied_files(admin_client, db):
    cid = _course(admin_client)
    src = _draft(admin_client, cid, label="Source")
    assert _asset_upload(admin_client, src, "a.csv", b"1,2\n").status_code == 201
    r = admin_client.post(f"/api/courses/{cid}/versions",
                          json={"label": PREFIX, "info_md": "", "max_quiz_attempts": 1, "copy_assets_from": src})
    assert r.status_code == 400 and r.json()["detail"] == ARCHIVE_DRAFT_COPY
