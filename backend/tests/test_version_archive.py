import gzip
import io
import json
import os
import tarfile
import time

import pytest
from sqlalchemy import text

from mathion.api import version_archive
import mathion.archive.importing as importing
from mathion.archive import export
from mathion.archive.export import ArchiveFile, _Sink, stream_archive, unpacked_size
from mathion.models import AnswerOption, Asset, Block, CourseVersion, Question, Sequence
from tests.test_version_clone import _build_full_source

UPLOADED = {name: name.encode() * 4 for name in ("logo.png", "sp.png", "vid.png", "quiz.png", "tq.png", "exp.png")}
UPLOADED["app.js"] = b"console.log(1)"


def _tar(body: bytes) -> tarfile.TarFile:
    return tarfile.open(fileobj=io.BytesIO(body), mode="r:gz")


def test_download_contains_document_and_every_file(admin_client, db):
    _, v, _ = _build_full_source(admin_client, db)
    r = admin_client.get(f"/api/versions/{v['id']}/archive")
    assert r.status_code == 200, r.text
    tar = _tar(r.content)
    members = tar.getmembers()
    assert members[0].name == "mathion-course.json"
    assert {m.name for m in members} == {"mathion-course.json"} | {f"assets/{n}" for n in UPLOADED}
    for name, data in UPLOADED.items():
        assert tar.extractfile(f"assets/{name}").read() == data
    doc = json.loads(tar.extractfile("mathion-course.json").read())
    assert doc["version"]["label"] == "L"
    assert all(m.uid == 0 and m.gid == 0 and m.uname == "" and m.gname == "" for m in members)
    assert all(m.mode == 0o644 for m in members)
    logo = db.query(Asset).filter(Asset.version_id == v["id"], Asset.filename == "logo.png").one()
    assert tar.getmember("assets/logo.png").mtime == int(logo.uploaded_at.timestamp())


def test_download_headers(admin_client, db):
    _, v, _ = _build_full_source(admin_client, db)
    r = admin_client.get(f"/api/versions/{v['id']}/archive")
    assert r.headers["content-type"].startswith("application/gzip")
    assert r.headers["content-disposition"] == f'attachment; filename="full-v{v["id"]}.tar.gz"'


def test_check_returns_filename(admin_client, db):
    _, v, _ = _build_full_source(admin_client, db)
    r = admin_client.get(f"/api/versions/{v['id']}/archive/check")
    assert r.status_code == 200
    assert r.json() == {"filename": f"full-v{v['id']}.tar.gz"}


@pytest.mark.parametrize("state, disabled", [("published", True), ("archived", True), ("created", True), ("published", False)])
def test_any_state_downloads(admin_client, db, state, disabled):
    _, v, _ = _build_full_source(admin_client, db)
    version = db.get(CourseVersion, v["id"])
    version.state, version.is_disabled = state, disabled
    db.commit()
    assert admin_client.get(f"/api/versions/{v['id']}/archive/check").status_code == 200
    assert admin_client.get(f"/api/versions/{v['id']}/archive").status_code == 200


def test_needs_course_admin(admin_client, auth_client, db):
    _, v, _ = _build_full_source(admin_client, db)
    for path in ("archive/check", "archive"):
        assert auth_client.get(f"/api/versions/{v['id']}/{path}").status_code == 403
        assert admin_client.get(f"/api/versions/999999/{path}").status_code == 404


def test_refusals_are_json_before_any_byte(admin_client, db):
    _, v, _ = _build_full_source(admin_client, db)
    logo = db.query(Asset).filter(Asset.version_id == v["id"], Asset.filename == "logo.png").one()
    assert admin_client.delete(f"/api/assets/{logo.id}?force=true").status_code == 204
    for path in ("archive/check", "archive"):
        r = admin_client.get(f"/api/versions/{v['id']}/{path}")
        assert r.status_code == 409
        assert r.json() == {"detail": "This version links to files it does not hold: logo.png"}


def _read_names(chunks):
    names = []
    try:
        with tarfile.open(fileobj=io.BytesIO(b"".join(chunks)), mode="r|gz") as tar:
            for m in tar:
                names.append(m.name)
    except (tarfile.TarError, EOFError, OSError):
        pass
    return names


def _not_whole(chunks):
    with pytest.raises((tarfile.TarError, EOFError, OSError)):
        tarfile.open(fileobj=io.BytesIO(b"".join(chunks)), mode="r:gz").getmembers()


def test_stream_stops_when_a_file_vanishes(tmp_path):
    a = tmp_path / "a.png"
    a.write_bytes(os.urandom(256 * 1024))  # big enough for zlib to let it out
    chunks = []
    gen = stream_archive(b"{}", [ArchiveFile("a.png", str(a), 0.0), ArchiveFile("b.png", str(tmp_path / "gone.png"), 0.0)])
    with pytest.raises(FileNotFoundError):
        for chunk in gen:
            chunks.append(chunk)
    names = _read_names(chunks)
    assert "mathion-course.json" in names
    assert "assets/b.png" not in names
    _not_whole(chunks)


def test_stream_stops_when_a_file_shrinks(tmp_path, monkeypatch):
    a = tmp_path / "a.png"
    a.write_bytes(os.urandom(1024))
    real = os.fstat
    monkeypatch.setattr(export.os, "fstat", lambda fd: os.stat_result((*real(fd)[:6], real(fd).st_size + 100, *real(fd)[7:])))
    chunks = []
    with pytest.raises(OSError):
        for chunk in stream_archive(b"{}", [ArchiveFile("a.png", str(a), 0.0)]):
            chunks.append(chunk)
    _not_whole(chunks)


def test_stream_has_no_empty_chunks(tmp_path):
    files = []
    for name in ("a.png", "b.png"):
        p = tmp_path / name
        p.write_bytes(b"tiny")
        files.append(ArchiveFile(name, str(p), 0.0))
    chunks = list(stream_archive(b"{}", files))
    assert chunks and all(len(c) > 0 for c in chunks)


def test_sink_hands_over_without_copying():
    sink = _Sink()
    sink.write(b"ab")
    original = sink.buf
    out = sink.take()
    assert isinstance(out, memoryview) and bytes(out) == b"ab"
    assert out.obj is original
    assert len(sink.buf) == 0


def test_reads_share_one_repeatable_read_snapshot(admin_client, db, monkeypatch):
    _, v, _ = _build_full_source(admin_client, db)
    seen = []

    def spy(real):
        def run(session, version):
            seen.append(session.execute(text("SHOW transaction_isolation")).scalar())
            return real(session, version)
        return run

    monkeypatch.setattr(version_archive, "preflight", spy(version_archive.preflight))
    monkeypatch.setattr(version_archive, "build_document", spy(version_archive.build_document))
    assert admin_client.get(f"/api/versions/{v['id']}/archive/check").status_code == 200
    assert seen == ["repeatable read", "repeatable read"]
    assert db.execute(text("SHOW transaction_isolation")).scalar() == "read committed"


def test_stream_yields_per_entry(tmp_path):
    files = []
    for name in ("a.png", "b.png"):
        p = tmp_path / name
        p.write_bytes(os.urandom(256 * 1024))  # gzip keeps small writes to itself
        files.append(ArchiveFile(name, str(p), 0.0))
    chunks = [c for c in stream_archive(b"{}", files) if c]
    assert len(chunks) > 1
    tar = _tar(b"".join(chunks))
    assert [m.name for m in tar.getmembers()] == ["mathion-course.json", "assets/a.png", "assets/b.png"]


def test_a_failed_stream_never_looks_finished(admin_client, db, monkeypatch):
    """Through the whole app: after a mid-stream failure no final body message is sent."""
    import asyncio
    from mathion.main import app

    _, v, _ = _build_full_source(admin_client, db)

    def broken(doc, files):
        yield memoryview(b"partial")
        raise FileNotFoundError("gone")

    monkeypatch.setattr(version_archive, "stream_archive", broken)
    token = admin_client.cookies["session_token"]
    scope = {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "GET",
        "scheme": "http", "path": f"/api/versions/{v['id']}/archive", "raw_path": b"",
        "query_string": b"", "root_path": "", "client": ("127.0.0.1", 1), "server": ("127.0.0.1", 80),
        "headers": [(b"host", b"testserver"), (b"cookie", f"session_token={token}".encode())],
    }
    sent = []
    asked = []

    async def receive():
        if not asked:
            asked.append(1)
            return {"type": "http.request", "body": b"", "more_body": False}
        await asyncio.Event().wait()  # the client stays connected

    async def send(message):
        sent.append(message)

    with pytest.raises(FileNotFoundError):
        asyncio.run(app(scope, receive, send))
    assert sent[0]["type"] == "http.response.start" and sent[0]["status"] == 200
    bodies = [m for m in sent if m["type"] == "http.response.body"]
    assert bodies and bytes(bodies[0]["body"]) == b"partial"
    assert not [m for m in bodies if not m.get("more_body", False)]


def test_superuser_paths_still_get_no_store(client):
    r = client.get("/api/superuser/not-a-token/nothing")
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["referrer-policy"] == "no-referrer"
    assert "referrer-policy" not in client.get("/health").headers


def _refusal(client, vid):
    r = client.get(f"/api/versions/{vid}/archive/check")
    assert r.status_code == 409, r.text
    return r.json()["detail"]


def test_download_cuts_a_long_missing_name(admin_client, db):
    from mathion.models import Item
    _, v, _ = _build_full_source(admin_client, db)
    item = db.query(Item).filter(Item.type == "static_page").first()
    ref = "data:image/png;base64," + "A" * 500
    item.content_md = f"![x]({ref})"
    db.commit()
    assert _refusal(admin_client, v["id"]) == "This version links to files it does not hold: " + ref[:100] + "…"


def _folder(vid):
    return os.path.join(export.settings.asset_path, "courses", str(vid))


def _download(client, vid):
    r = client.get(f"/api/versions/{vid}/archive")
    assert r.status_code == 200, r.text
    return r.content


def test_unpacked_size_matches_the_real_tar(tmp_path):
    files = []
    for n, size in enumerate((0, 1, 511, 512, 513, 1023, 1024, 1025)):
        for name in (f"f{n}.png", "a" * 250 + f"{n}.png"[-5:]):
            p = tmp_path / name
            p.write_bytes(os.urandom(size))
            files.append(ArchiveFile(name, str(p), 0.0 if n % 2 else time.time(), size))
    for doc in (b"{}", b"x" * (8 * 1024 * 1024 + 7)):
        real = len(gzip.decompress(b"".join(stream_archive(doc, files))))
        assert unpacked_size(len(doc), [(f.filename, f.size) for f in files]) == real
    assert unpacked_size(2, []) == len(gzip.decompress(b"".join(stream_archive(b"{}", []))))


def test_old_content_downloads(admin_client, db):
    """What the platform once stored: notes at Check, never a refusal at Download."""
    _, v, _ = _build_full_source(admin_client, db)
    vid = v["id"]
    first = db.query(Block).filter(Block.version_id == vid).one()
    for i in range(2, 10):
        db.add(Block(version_id=vid, title=f"B{i}", slug=f"b{i}", order=i, info="", info_html=""))
    for i in range(2, 10):
        db.add(Sequence(block_id=first.id, title=f"S{i}", slug=f"s{i}", order=i))
    first.info = "![x](data:image/png;base64,AAAA)"
    single = db.query(Question).filter(Question.type == "single_choice").first()
    for o in db.query(AnswerOption).filter(AnswerOption.question_id == single.id):
        o.is_correct = True
    db.get(CourseVersion, vid).label = "Archive (unfinished): Old"
    name = "a" * 250 + "-.png"
    with open(os.path.join(_folder(vid), name), "wb") as fh:
        fh.write(b"png")
    db.add(Asset(version_id=vid, filename=name, file_size=3, mime_type="image/png"))
    db.commit()
    assert admin_client.get(f"/api/versions/{vid}/archive/check").status_code == 200
    assert f"assets/{name}" in _tar(_download(admin_client, vid)).getnames()


def test_an_emptied_file_comes_after_the_checks_first_reason(admin_client, db):
    """The spec's order: dangling, missing, then the shared check's first reason, then an emptied file."""
    _, v, _ = _build_full_source(admin_client, db)
    with open(os.path.join(_folder(v["id"]), "sp.png"), "wb") as fh:
        fh.write(b"   ")
    db.query(Block).filter(Block.version_id == v["id"]).one().slug = "Bad"
    db.commit()
    assert _refusal(admin_client, v["id"]) == "Block 1: slug — is not a valid slug"


def test_download_refuses_what_check_blocks_with_its_sentence(admin_client, db):
    _, v, _ = _build_full_source(admin_client, db)
    db.query(Block).filter(Block.version_id == v["id"]).one().slug = "Bad"
    db.commit()
    assert _refusal(admin_client, v["id"]) == "Block 1: slug — is not a valid slug"
    assert admin_client.get(f"/api/versions/{v['id']}/archive").status_code == 409


def test_download_refuses_an_unfinished_import(admin_client, db):
    course = admin_client.post("/api/courses", json={"slug": "e", "name": "E", "description": ""}).json()["id"]
    r = admin_client.post(f"/api/courses/{course}/versions",
                          json={"label": "Archive (unfinished): X", "info_md": "", "max_quiz_attempts": 1})
    assert _refusal(admin_client, r.json()["id"]) == "This version is an unfinished import; finish it or delete it first."
    assert admin_client.get(f"/api/versions/{r.json()['id']}/archive").json()["detail"] == (
        "This version is an unfinished import; finish it or delete it first.")


@pytest.mark.parametrize("data", [b"", b"  \n\t"])
def test_download_refuses_an_emptied_file(admin_client, db, data):
    _, v, _ = _build_full_source(admin_client, db)
    with open(os.path.join(_folder(v["id"]), "logo.png"), "wb") as fh:
        fh.write(data)
    assert _refusal(admin_client, v["id"]) == "The file “logo.png” is empty."
    assert admin_client.get(f"/api/versions/{v['id']}/archive").status_code == 409


def test_a_file_scanned_past_its_first_chunk_is_not_empty(admin_client, db):
    _, v, _ = _build_full_source(admin_client, db)
    with open(os.path.join(_folder(v["id"]), "logo.png"), "wb") as fh:
        fh.write(b" " * (3 * 1024 * 1024) + b"x")
    assert admin_client.get(f"/api/versions/{v['id']}/archive/check").status_code == 200


def _real_sizes(admin_client, vid):
    """The document entry, the compact body and the unpacked tar, as the reader measures them."""
    body = _download(admin_client, vid)
    tar = _tar(body)
    doc = tar.extractfile("mathion-course.json").read()
    files = sorted((m.name[len("assets/"):], m.size) for m in tar.getmembers() if m.name.startswith("assets/"))
    compact = json.dumps({"document": json.loads(doc), "files": [{"name": n, "size": z} for n, z in files]},
                         separators=(",", ":"), ensure_ascii=False).encode()
    return len(doc), len(compact), len(gzip.decompress(body)), len(files)


@pytest.mark.parametrize("cap, sentence", [
    ("UNPACKED_MAX", "This version is too large for one archive: it unpacks to more than 5 GB."),
    ("MAX_FILES", "This version is too large for one archive: it holds more than 20 000 files."),
    ("TEXT_MAX", "This version is too large for one archive: its course text is over 40 MB."),
])
def test_download_applies_the_browser_caps(admin_client, db, monkeypatch, cap, sentence):
    _, v, _ = _build_full_source(admin_client, db)
    pretty, compact, unpacked, count = _real_sizes(admin_client, v["id"])
    at = {"UNPACKED_MAX": unpacked, "MAX_FILES": count, "TEXT_MAX": max(pretty, compact)}[cap]
    monkeypatch.setattr(importing, cap, at)
    assert admin_client.get(f"/api/versions/{v['id']}/archive/check").status_code == 200
    monkeypatch.setattr(importing, cap, at - 1)
    assert _refusal(admin_client, v["id"]) == sentence


def test_the_compact_body_counts_the_file_list(admin_client, db, monkeypatch):
    _, v, _ = _build_full_source(admin_client, db)
    pretty, compact, _, _ = _real_sizes(admin_client, v["id"])
    folder = _folder(v["id"])
    for i in range(40):                                  # long names grow the file list, not the document
        name = f"{i:02}" + "n" * 240 + ".csv"
        with open(os.path.join(folder, name), "wb") as fh:
            fh.write(b"1")
        db.add(Asset(version_id=v["id"], filename=name, file_size=1, mime_type="text/csv"))
    db.commit()
    pretty, compact, _, _ = _real_sizes(admin_client, v["id"])
    assert compact > pretty
    monkeypatch.setattr(importing, "TEXT_MAX", compact - 1)
    assert _refusal(admin_client, v["id"]) == "This version is too large for one archive: its course text is over 40 MB."


def test_a_56_mb_file_is_refused_at_download(admin_client, db, monkeypatch):
    _, v, _ = _build_full_source(admin_client, db)
    monkeypatch.setattr(importing, "ARCHIVE_FILE_MAX", 20)
    assert _refusal(admin_client, v["id"]) == importing.file_size_reason("exp.png", len(UPLOADED["exp.png"]))


def test_the_disk_size_is_what_counts(admin_client, db, monkeypatch):
    _, v, _ = _build_full_source(admin_client, db)
    monkeypatch.setattr(importing, "ARCHIVE_FILE_MAX", 100)
    with open(os.path.join(_folder(v["id"]), "logo.png"), "wb") as fh:
        fh.write(b"x" * 101)                             # the row still says 32 bytes
    assert _refusal(admin_client, v["id"]).startswith("The file “logo.png” is ")


def test_dangling_links_come_before_the_check(admin_client, db):
    _, v, _ = _build_full_source(admin_client, db)
    db.query(Block).filter(Block.version_id == v["id"]).one().slug = "Bad"
    db.commit()
    logo = db.query(Asset).filter(Asset.version_id == v["id"], Asset.filename == "logo.png").one()
    assert admin_client.delete(f"/api/assets/{logo.id}?force=true").status_code == 204
    assert _refusal(admin_client, v["id"]) == "This version links to files it does not hold: logo.png"


def test_the_course_text_cap_comes_before_the_check(admin_client, db, monkeypatch):
    _, v, _ = _build_full_source(admin_client, db)
    db.query(Block).filter(Block.version_id == v["id"]).one().slug = "Bad"
    db.commit()
    monkeypatch.setattr(importing, "TEXT_MAX", 10)
    calls = []
    monkeypatch.setattr(importing, "check_archive", lambda *a: calls.append(a))
    assert _refusal(admin_client, v["id"]) == "This version is too large for one archive: its course text is over 40 MB."
    assert calls == []                                   # never parsed and checked


def test_a_file_gone_after_the_listing_is_missing(admin_client, db, monkeypatch):
    _, v, _ = _build_full_source(admin_client, db)
    real = export._empty

    def vanish(path):
        if path.endswith("logo.png"):
            raise FileNotFoundError(path)
        return real(path)
    monkeypatch.setattr(export, "_empty", vanish)
    assert _refusal(admin_client, v["id"]) == "These files of the version are missing on the server: logo.png"


def test_stream_stops_when_a_file_changed_after_the_check(tmp_path):
    a = tmp_path / "a.png"
    a.write_bytes(os.urandom(256 * 1024))
    chunks = []
    with pytest.raises(OSError):
        for chunk in stream_archive(b"{}", [ArchiveFile("a.png", str(a), 0.0, 256 * 1024 - 1)]):
            chunks.append(chunk)
    _not_whole(chunks)
