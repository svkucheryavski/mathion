"""Part 2 Task 2: building an uploaded course archive into a draft."""
import copy
import io
import json
import os

import pytest

import mathion.archive.importing as importing
from mathion.archive.export import build_document
from mathion.archive.format import FORMAT
from mathion.config import settings
from mathion.models import (AnswerOption, Asset, AssetReference, Block, Course, CourseVersion, Item, Question,
                            Sequence)
from tests.conftest import set_site
from tests.test_version_clone import _build_full_source

NEWER = "This archive was made by a newer Mathion. Update this server first."


def _folder(vid: int) -> str:
    return os.path.join(settings.asset_path, "courses", str(vid))


def _archive(admin_client, db, extra: dict[str, bytes] | None = None):
    """The full source with extra files: (source version id, document, {name: bytes})."""
    _, v, _ = _build_full_source(admin_client, db)
    for name, data in (extra or {}).items():
        r = admin_client.post(f"/api/versions/{v['id']}/assets", files={"file": (name, io.BytesIO(data), "text/csv")})
        assert r.status_code == 201, r.text
    version = db.get(CourseVersion, v["id"])
    doc = build_document(db, version).model_dump(mode="json")
    blobs = {}
    for a in db.query(Asset).filter(Asset.version_id == version.id):
        with open(os.path.join(_folder(version.id), a.filename), "rb") as fh:
            blobs[a.filename] = fh.read()
    db.rollback()
    return v["id"], doc, blobs


def _course(admin_client, slug="second"):
    return admin_client.post("/api/courses", json={"slug": slug, "name": "Second", "description": ""}).json()["id"]


def _draft(client, course_id, label, attempts=3):
    r = client.post(f"/api/courses/{course_id}/versions", json={"label": label, "info_md": "", "max_quiz_attempts": attempts})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _upload(client, vid, blobs, route="archive-import/files"):
    for name, data in blobs.items():
        r = client.post(f"/api/versions/{vid}/{route}",
                        files={"file": (name, io.BytesIO(data), "application/octet-stream")})
        assert r.status_code == 201, r.text


def _body(doc, blobs):
    return {"document": doc, "files": [{"name": n, "size": len(b)} for n, b in sorted(blobs.items())]}


def _build(client, vid, body):
    return client.post(f"/api/versions/{vid}/archive-import/build", content=json.dumps(body),
                       headers={"Content-Type": "application/json"})


def _import(client, course_id, doc, blobs):
    vid = _draft(client, course_id, "Archive (unfinished): " + doc["version"]["label"], attempts=1)   # the build sets them
    _upload(client, vid, blobs)
    return vid, _build(client, vid, _body(doc, blobs))


def _norm(vid: int, html: str | None) -> str | None:
    return None if html is None else html.replace(f"/assets/{vid}/", "/assets/V/")


def _content(db, vid: int) -> dict:
    """Everything a version holds, with its own id taken out of file URLs."""
    db.expire_all()
    v = db.get(CourseVersion, vid)
    where: dict[tuple[str, int], tuple] = {}
    blocks = []
    for b in db.query(Block).filter(Block.version_id == vid).order_by(Block.order):
        seqs = []
        for s in db.query(Sequence).filter(Sequence.block_id == b.id).order_by(Sequence.order):
            items = []
            for i in db.query(Item).filter(Item.sequence_id == s.id).order_by(Item.order):
                where[("item", i.id)] = (b.order, s.order, i.order)
                qs = []
                for q in db.query(Question).filter(Question.item_id == i.id).order_by(Question.order):
                    where[("question", q.id)] = (b.order, s.order, i.order, q.order)
                    opts = [(o.text, o.text_html, o.is_correct, o.order)
                            for o in db.query(AnswerOption).filter(AnswerOption.question_id == q.id).order_by(AnswerOption.order)]
                    qs.append((q.text_md, _norm(vid, q.text_html), q.type, q.order, q.explanation_md,
                               _norm(vid, q.explanation_html), q.correct_numeric, q.precision, q.correct_text, opts))
                items.append((i.title, i.slug, i.order, i.type, i.content_md, _norm(vid, i.content_html),
                              i.video_url, i.script_url, qs))
            seqs.append((s.title, s.slug, s.order, items))
        blocks.append((b.title, b.slug, b.order, b.info, b.info_html, seqs))
    assets = {}
    for a in db.query(Asset).filter(Asset.version_id == vid):
        with open(os.path.join(_folder(vid), a.filename), "rb") as fh:
            assets[a.filename] = (a.file_size, a.mime_type, fh.read())
    refs = set()
    for r, name in db.query(AssetReference, Asset.filename).join(Asset, Asset.id == AssetReference.asset_id).filter(Asset.version_id == vid):
        owner = ("version",) if r.info_version_id else where[("item", r.item_id)] if r.item_id else where[("question", r.question_id)]
        refs.add((name, owner))
    return {"info": (v.info_md, _norm(vid, v.info_html), v.max_quiz_attempts), "blocks": blocks,
            "assets": assets, "refs": refs}


def test_round_trip_equals_duplicate(admin_client, db):
    src, doc, blobs = _archive(admin_client, db, {"unused.csv": b"a,b\n1,2\n"})
    target = _course(admin_client)
    vid, r = _import(admin_client, target, doc, blobs)
    assert r.status_code == 200, r.text
    assert r.json() == {"label": "L"}
    dup = admin_client.post(f"/api/versions/{src}/duplicate", json={"label": "dup"}).json()["id"]
    got, want = _content(db, vid), _content(db, dup)
    assert got["blocks"] and got["refs"] and got["assets"]["unused.csv"][2] == b"a,b\n1,2\n"
    assert got == want
    v = db.get(CourseVersion, vid)
    assert v.label == "L" and v.state == "created" and v.course_id == target


def test_build_refuses_blocked_document(admin_client, db):
    _, doc, blobs = _archive(admin_client, db)
    target = _course(admin_client)
    doc["format"] = FORMAT + 1
    vid, r = _import(admin_client, target, doc, blobs)
    assert r.status_code == 409
    assert r.json()["detail"] == f"The import is blocked: {NEWER}"
    assert db.query(Block).filter(Block.version_id == vid).count() == 0


def test_build_refuses_a_missing_or_resized_file(admin_client, db):
    _, doc, blobs = _archive(admin_client, db)
    target = _course(admin_client)
    vid = _draft(admin_client, target, "Archive (unfinished): L")
    _upload(admin_client, vid, {n: b for n, b in blobs.items() if n != "tq.png"})
    r = _build(admin_client, vid, _body(doc, blobs))
    assert r.status_code == 409 and "“tq.png”" in r.json()["detail"], r.text
    _upload(admin_client, vid, {"tq.png": b"other bytes, other size"})
    r = _build(admin_client, vid, _body(doc, blobs))
    assert r.status_code == 409 and "“tq.png”" in r.json()["detail"], r.text
    db.expire_all()
    assert db.query(Block).filter(Block.version_id == vid).count() == 0
    assert db.get(CourseVersion, vid).label == "Archive (unfinished): L"


def test_build_refuses_non_empty_or_published(admin_client, db):
    _, doc, blobs = _archive(admin_client, db)
    target = _course(admin_client)
    vid, r = _import(admin_client, target, doc, blobs)
    assert r.status_code == 200, r.text
    r = _build(admin_client, vid, _body(doc, blobs))
    assert r.status_code == 409 and r.json()["detail"] == "This draft already has content; import into a new draft"
    pub = _draft(admin_client, target, "P")
    _upload(admin_client, pub, blobs, route="assets")                 # not an archive draft
    version = db.get(CourseVersion, pub)
    version.state = "published"
    db.commit()
    r = _build(admin_client, pub, _body(doc, blobs))
    assert r.status_code == 409 and r.json()["detail"] == "Can only import into a draft version"


def test_build_needs_course_admin_and_enabled(admin_client, auth_client, client, db):
    _, doc, blobs = _archive(admin_client, db)
    target = _course(admin_client)
    vid = _draft(admin_client, target, "Archive (unfinished): L")
    body = _body(doc, blobs)
    assert _build(auth_client, vid, body).status_code == 403
    assert _build(client, vid, body).status_code == 401
    assert _build(auth_client, 999999, body).status_code == 404
    version = db.get(CourseVersion, vid)
    version.is_disabled = True
    db.commit()
    assert _build(admin_client, vid, body).status_code == 403


def test_status_built_archive_without_blocks(admin_client, db):
    _, doc, _ = _archive(admin_client, db)
    target = _course(admin_client)
    doc["blocks"] = []
    doc["version"]["info_md"] = ""
    doc["version"]["label"] = "Kept"
    vid, r = _import(admin_client, target, doc, {})
    assert r.status_code == 200, r.text
    assert admin_client.get(f"/api/versions/{vid}/olx-import/status").json() == {"state": "built"}
    assert admin_client.post(f"/api/versions/{vid}/olx-import/discard").status_code == 409
    assert db.get(CourseVersion, vid) is not None


def test_status_and_discard_unfinished_archive_draft(admin_client, db):
    target = _course(admin_client)
    vid = _draft(admin_client, target, "Archive (unfinished): X")
    _upload(admin_client, vid, {"a.csv": b"1,2\n"})
    assert os.path.isdir(_folder(vid))
    assert admin_client.get(f"/api/versions/{vid}/olx-import/status").json() == {"state": "empty"}
    assert admin_client.post(f"/api/versions/{vid}/olx-import/discard").status_code == 204
    db.expire_all()
    assert db.get(CourseVersion, vid) is None and not os.path.exists(_folder(vid))


def test_discard_keeps_a_relabelled_draft(admin_client, db):
    target = _course(admin_client)
    vid = _draft(admin_client, target, "My own draft")
    assert admin_client.get(f"/api/versions/{vid}/olx-import/status").json() == {"state": "built"}
    assert admin_client.post(f"/api/versions/{vid}/olx-import/discard").status_code == 409
    assert db.query(Course).filter(Course.id == target).count() == 1


def test_build_names_at_most_twenty_missing_files(admin_client, db):
    _, doc, blobs = _archive(admin_client, db)
    target = _course(admin_client)
    vid = _draft(admin_client, target, "Archive (unfinished): L")
    extra = {f"f{i:02}.csv": b"1,2\n" for i in range(25)}
    _upload(admin_client, vid, blobs)
    r = _build(admin_client, vid, _body(doc, {**blobs, **extra}))
    detail = r.json()["detail"]
    assert r.status_code == 409 and "“f19.csv”" in detail and "“f20.csv”" not in detail, detail
    assert detail.endswith(", and 5 more."), detail


def test_build_leaves_extra_draft_files_alone(admin_client, db):
    _, doc, blobs = _archive(admin_client, db)
    target = _course(admin_client)
    vid = _draft(admin_client, target, "Archive (unfinished): L")
    _upload(admin_client, vid, {**blobs, "extra.csv": b"x,y\n"})
    assert _build(admin_client, vid, _body(doc, blobs)).status_code == 200
    names = {a.filename for a in db.query(Asset).filter(Asset.version_id == vid)}
    assert "extra.csv" in names and os.path.exists(os.path.join(_folder(vid), "extra.csv"))


def test_a_failed_build_leaves_the_draft_empty_and_unfinished(admin_client, db, monkeypatch):
    _, doc, blobs = _archive(admin_client, db)
    target = _course(admin_client)
    vid = _draft(admin_client, target, "Archive (unfinished): L")
    _upload(admin_client, vid, blobs)
    calls = []

    def boom(*args):
        calls.append(1)
        if len(calls) == 2:
            raise RuntimeError("disk")
        return real(*args)

    real = importing._write_item
    monkeypatch.setattr(importing, "_write_item", boom)
    with pytest.raises(RuntimeError):
        _build(admin_client, vid, _body(doc, blobs))
    db.expire_all()
    assert db.query(Block).filter(Block.version_id == vid).count() == 0
    assert db.get(CourseVersion, vid).label == "Archive (unfinished): L"
    assert admin_client.get(f"/api/versions/{vid}/olx-import/status").json() == {"state": "empty"}


def test_a_prefixed_label_with_blocks_builds(admin_client, db):
    _, doc, blobs = _archive(admin_client, db)
    target = _course(admin_client)
    doc["version"]["label"] = "Archive (unfinished): Old"
    vid, r = _import(admin_client, target, doc, blobs)
    assert r.status_code == 200, r.text
    db.expire_all()
    assert db.get(CourseVersion, vid).label == "Archive (unfinished): Old"
    assert db.query(Block).filter(Block.version_id == vid).count() == 1
    assert admin_client.get(f"/api/versions/{vid}/olx-import/status").json() == {"state": "built"}


def test_old_content_builds_as_it_is(admin_client, db):
    """What Check notes, Build writes unchanged."""
    _, doc, blobs = _archive(admin_client, db)
    first = doc["blocks"][0]
    blocks = [dict(copy.deepcopy(first), slug=f"b{i}") for i in range(9)]
    blocks[0]["sequences"] = [dict(copy.deepcopy(first["sequences"][0]), slug=f"s{i}") for i in range(17)]
    blocks[1]["info"] = "![x](data:image/png;base64,AAAA)"
    doc["blocks"] = blocks
    quiz = next(i for i in blocks[0]["sequences"][0]["items"] if i["type"] == "quiz")
    single = next(q for q in quiz["questions"] if q["type"] == "single_choice")
    for o in single["options"][:2]:
        o["is_correct"] = True
    target = _course(admin_client)
    vid, r = _import(admin_client, target, doc, blobs)
    assert r.status_code == 200, r.text
    db.expire_all()
    rows = db.query(Block).filter(Block.version_id == vid).order_by(Block.order).all()
    assert len(rows) == 9 and db.query(Sequence).filter(Sequence.block_id == rows[0].id).count() == 17
    assert rows[1].info == "![x](data:image/png;base64,AAAA)" and "data:" not in rows[1].info_html
    q = (db.query(Question).join(Item).join(Sequence).filter(Sequence.block_id == rows[0].id, Sequence.order == 1,
                                                             Question.type == "single_choice").first())
    options = db.query(AnswerOption).filter(AnswerOption.question_id == q.id).order_by(AnswerOption.order)
    marks = [o.is_correct for o in options]
    assert marks[:2] == [True, True]
    assert admin_client.get(f"/api/versions/{vid}/olx-import/status").json() == {"state": "built"}


def test_build_ignores_site_limits(admin_client, db):
    """Files uploaded under the limits, then limits lowered: the build still goes ahead."""
    _, doc, blobs = _archive(admin_client, db, {"big.csv": b"1," * (1024 * 1024)})
    target = _course(admin_client)
    vid = _draft(admin_client, target, "Archive (unfinished): " + doc["version"]["label"], attempts=1)
    _upload(admin_client, vid, blobs)
    set_site(db, max_file_mb=1, max_total_mb=1)
    r = _build(admin_client, vid, _body(doc, blobs))
    assert r.status_code == 200, r.text
    assert db.query(Block).filter(Block.version_id == vid).count() == 1


def test_build_holds_the_draft_lock_while_it_checks(admin_client, db, monkeypatch):
    """A status call during the build's check answers running, not empty."""
    import mathion.api.archive_import as archive_import
    from sqlalchemy import text
    from sqlalchemy.exc import OperationalError
    from sqlalchemy.orm import Session

    _, doc, blobs = _archive(admin_client, db)
    target = _course(admin_client)
    vid = _draft(admin_client, target, "Archive (unfinished): L")
    _upload(admin_client, vid, blobs)
    seen = []
    real = archive_import.check_archive

    def probe(*args):
        with Session(db.get_bind()) as other:
            try:
                other.execute(text("SELECT id FROM course_versions WHERE id = :v FOR KEY SHARE NOWAIT"), {"v": vid})
                seen.append("free")
            except OperationalError:
                seen.append("locked")
            other.rollback()
        return real(*args)

    monkeypatch.setattr(archive_import, "check_archive", probe)
    assert _build(admin_client, vid, _body(doc, blobs)).status_code == 200
    assert seen == ["locked"]
