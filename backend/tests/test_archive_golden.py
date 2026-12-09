"""Golden contract of the course archive: the server's side of frontend/src/tests/archiveGolden.test.ts.

GOLDEN_UPDATE=1 rewrites course.tar.gz (a real Download) and numbers.json (Download's own measures of it);
an update run always fails, so run it again without GOLDEN_UPDATE, then the vitest file.
"""
import io
import json
import os
import tarfile
from pathlib import Path

import pytest

from mathion.archive.export import unpacked_size
from mathion.archive.format import ASSET_DIR, DOC_NAME
from mathion.config import settings
from mathion.models import Asset, CourseVersion
from tests.test_version_clone import _build_full_source

GOLDEN = Path(__file__).resolve().parents[2] / "frontend" / "src" / "tests" / "fixtures" / "archive-golden"
LONG = "a" * 250 + "-.png"                               # what sanitize_filename cut before 87a60388


def _members(body: bytes) -> tuple[bytes, dict[str, bytes]]:
    """The raw document entry and the files of an archive."""
    doc, files = b"", {}
    with tarfile.open(fileobj=io.BytesIO(body), mode="r:gz") as tar:
        for m in tar.getmembers():
            if m.isfile():
                data = tar.extractfile(m).read()
                if m.name == DOC_NAME:
                    doc = data
                else:
                    files[m.name[len(ASSET_DIR):]] = data
    return doc, files


def _numbers(body: bytes) -> dict:
    """What Download measures for this archive, the way refuse_unless_uploadable does."""
    doc, files = _members(body)
    entries = [{"name": n, "size": len(b)} for n, b in sorted(files.items())]
    compact = json.dumps({"document": json.loads(doc), "files": entries}, separators=(",", ":"), ensure_ascii=False)
    return {"doc": len(doc), "compact": len(compact.encode("utf-8")),
            "unpacked": unpacked_size(len(doc), [(e["name"], e["size"]) for e in entries]), "files": entries}


def _download(admin_client, db) -> bytes:
    """A version with the shapes most likely to measure differently in Python and the browser."""
    _, v, _ = _build_full_source(admin_client, db)
    vid = v["id"]
    folder = os.path.join(settings.asset_path, "courses", str(vid))
    for name, data, mime in ((LONG, b"png", "image/png"), ("ws.csv", b" \n\t1,2\n", "text/csv")):
        with open(os.path.join(folder, name), "wb") as fh:
            fh.write(data)
        db.add(Asset(version_id=vid, filename=name, file_size=len(data), mime_type=mime))
    db.get(CourseVersion, vid).info_md = "Welcome ![logo](logo.png) — Привет “é” 😀\ttab line \\ \"q\" </script>"
    db.commit()
    r = admin_client.get(f"/api/versions/{vid}/archive")
    assert r.status_code == 200, r.text
    return r.content


def test_golden_archive_is_what_download_makes(admin_client, db):
    body = _download(admin_client, db)
    if os.environ.get("GOLDEN_UPDATE") == "1":
        GOLDEN.mkdir(parents=True, exist_ok=True)
        (GOLDEN / "course.tar.gz").write_bytes(body)
        (GOLDEN / "numbers.json").write_text(json.dumps(_numbers(body), indent=2) + "\n", "utf-8")
        pytest.fail("course.tar.gz and numbers.json rewritten: run again without GOLDEN_UPDATE")
    committed = (GOLDEN / "course.tar.gz").read_bytes()
    fresh_doc, fresh_files = _members(body)
    old_doc, old_files = _members(committed)
    fresh, old = json.loads(fresh_doc), json.loads(old_doc)
    for doc in (fresh, old):
        doc.pop("made_by")                               # the release changes; the format may not
        assert type(doc["version"].pop("source_version_id")) is int   # the id changes per run
        assert type(doc["version"].pop("source_site")) is str         # and the site per machine
    assert fresh == old and fresh_files == old_files, "Download changed: rewrite the golden archive"
    assert _numbers(committed) == json.loads((GOLDEN / "numbers.json").read_text("utf-8"))
    assert LONG in old_files and old_files["ws.csv"].startswith(b" ")
