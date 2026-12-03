"""Round trip Task 5: every version Download makes uploads again, from every source."""
import io
import json
import os
import tarfile

from mathion.archive.format import ARCHIVE_UNFINISHED, ASSET_DIR, DOC_NAME
from mathion.config import settings
from mathion.models import AnswerOption, Asset, Block, CourseVersion, Item, Question, Sequence
from tests.conftest import set_site
from tests.test_archive_import_build import _content, _course, _draft
from tests.test_olx_routes import _admin_course, _upload_all
from tests.test_olx_routes import _build as _olx_build
from tests.test_version_clone import _build_full_source

MB = 1024 * 1024


def _read(body: bytes) -> tuple[dict, dict[str, bytes]]:
    """The document and the files of a downloaded archive."""
    doc, files = None, {}
    with tarfile.open(fileobj=io.BytesIO(body), mode="r:gz") as tar:
        for m in tar.getmembers():
            if not m.isfile():
                continue
            data = tar.extractfile(m).read()
            if m.name == DOC_NAME:
                doc = json.loads(data)
            else:
                assert m.name.startswith(ASSET_DIR), m.name
                files[m.name[len(ASSET_DIR):]] = data
    assert doc is not None
    return doc, files


def _round_trip(client, source_vid: int, target_course: int, notes: list | None = None) -> int:
    """Download, check, fill an archive draft through the file route and build it, as the browser does."""
    r = client.get(f"/api/versions/{source_vid}/archive")
    assert r.status_code == 200, r.text
    doc, files = _read(r.content)
    body = {"document": doc, "files": [{"name": n, "size": len(b)} for n, b in sorted(files.items())]}
    c = client.post(f"/api/courses/{target_course}/archive-import/check", json=body)
    assert c.status_code == 200, c.text
    assert c.json()["reasons"] == [] and c.json()["blocking"] is False
    if notes is None:
        assert c.json()["notes"] == []                   # content the editor makes today gets no notes
    else:
        notes.extend(c.json()["notes"])
    vid = _draft(client, target_course, ARCHIVE_UNFINISHED + doc["version"]["label"], attempts=1)
    for name, data in sorted(files.items()):
        f = client.post(f"/api/versions/{vid}/archive-import/files",
                        files={"file": (name, io.BytesIO(data), "application/octet-stream")})
        assert f.status_code == 201, f.text
    b = client.post(f"/api/versions/{vid}/archive-import/build", json=body)
    assert b.status_code == 200, b.text
    assert b.json()["label"] == doc["version"]["label"]
    return vid


def _duplicate(client, vid: int) -> int:
    r = client.post(f"/api/versions/{vid}/duplicate", json={"label": "dup"})
    assert r.status_code in (200, 201), r.text
    return r.json()["id"]


def _markdown(c: dict) -> dict:
    """_content without the rendered HTML, which an editor-planted row never had."""
    def opts(os_):
        return [(t, ok, order) for t, _, ok, order in os_]

    def qs(q):
        return [(md, typ, order, ex, num, prec, txt, opts(o)) for md, _, typ, order, ex, _, num, prec, txt, o in q]

    def items(i):
        return [(t, s, order, typ, md, video, script, qs(q)) for t, s, order, typ, md, _, video, script, q in i]

    blocks = [(t, s, order, info, [(st, ss, so, items(i)) for st, ss, so, i in seqs])
              for t, s, order, info, _, seqs in c["blocks"]]
    return {"info": (c["info"][0], c["info"][2]), "blocks": blocks, "assets": c["assets"]}


def test_editor_version(admin_client, db):
    _, v, _ = _build_full_source(admin_client, db)
    got = _round_trip(admin_client, v["id"], _course(admin_client))
    want = _duplicate(admin_client, v["id"])
    c = _content(db, got)
    assert c["blocks"] and c["refs"] and c["assets"]
    assert c == _content(db, want)


def test_open_edx_version(admin_client, db, superuser):
    _, version = _admin_course(db, superuser)
    _upload_all(admin_client, version.id)
    assert _olx_build(admin_client, version.id).status_code == 200
    got = _round_trip(admin_client, version.id, _course(admin_client))
    want = _duplicate(admin_client, version.id)
    c = _content(db, got)
    assert c["blocks"] and c["refs"] and c["assets"]
    assert c == _content(db, want)


def test_duplicated_version(admin_client, db):
    _, v, _ = _build_full_source(admin_client, db)
    dup = _duplicate(admin_client, v["id"])
    got = _round_trip(admin_client, dup, _course(admin_client))
    c = _content(db, got)
    assert c["blocks"] and c["refs"] and c["assets"]
    assert c == _content(db, _duplicate(admin_client, dup))


def test_archive_imported_version(admin_client, db):
    _, v, _ = _build_full_source(admin_client, db)
    first = _round_trip(admin_client, v["id"], _course(admin_client, "second"))
    again = _round_trip(admin_client, first, _course(admin_client, "third"))
    c = _content(db, first)
    assert c["blocks"] and c["refs"] and c["assets"]
    assert c == _content(db, _duplicate(admin_client, v["id"]))
    assert _content(db, again) == c


def test_sixteen_sequences_round_trip(admin_client, db):
    _, v, _ = _build_full_source(admin_client, db)
    first = db.query(Block).filter(Block.version_id == v["id"], Block.order == 1).one()
    for i in range(2, 17):
        r = admin_client.post(f"/api/blocks/{first.id}/sequences", json={"title": f"S{i}"})
        assert r.status_code == 201, r.text
    got = _round_trip(admin_client, v["id"], _course(admin_client))
    db.expire_all()
    block = db.query(Block).filter(Block.version_id == got, Block.order == 1).one()
    assert db.query(Sequence).filter(Sequence.block_id == block.id).count() == 16
    assert _content(db, got) == _content(db, _duplicate(admin_client, v["id"]))


def test_old_rows(admin_client, db):
    """Rows the platform once stored: Check notes each one, and Build keeps them as they are."""
    _, v, _ = _build_full_source(admin_client, db)
    vid = v["id"]
    r = admin_client.post(f"/api/versions/{vid}/assets", files={"file": ("big.csv", io.BytesIO(b"1," * MB), "text/csv")})
    assert r.status_code == 201, r.text
    long = "a" * 250 + "-.png"                           # what sanitize_filename cut before 87a60388
    with open(os.path.join(settings.asset_path, "courses", str(vid), long), "wb") as fh:
        fh.write(b"png")
    db.add(Asset(version_id=vid, filename=long, file_size=3, mime_type="image/png"))
    first = db.query(Block).filter(Block.version_id == vid).one()
    first.info = "![x](data:image/png;base64,AAAA)"
    for i in range(2, 10):
        db.add(Block(version_id=vid, title=f"B{i}", slug=f"b{i}", order=i, info="", info_html=""))
    for i in range(2, 18):
        db.add(Sequence(block_id=first.id, title=f"S{i}", slug=f"s{i}", order=i))
    page = db.query(Item).join(Sequence).filter(Sequence.block_id == first.id, Item.type == "static_page").one()
    page.content_md = f"Page ![x](sp.png) ![y]({long})"
    single = db.query(Question).join(Item).join(Sequence).filter(Sequence.block_id == first.id,
                                                                 Question.type == "single_choice").one()
    for o in db.query(AnswerOption).filter(AnswerOption.question_id == single.id):
        o.is_correct = True
    db.get(CourseVersion, vid).label = "Archive (unfinished): Old"
    db.commit()
    set_site(db, max_file_mb=1, max_total_mb=1)

    notes: list[str] = []
    got = _round_trip(admin_client, vid, _course(admin_client), notes)

    text = "\n".join(notes)
    for part in ("has a name an upload today would change; it keeps its name.",
                 "1 file is over this site's limit of 1 MB per file; it will be imported anyway.",
                 "The archive's files add up to more than this site's limit of 1 MB per course version; they will "
                 "be imported anyway, but the version cannot be duplicated, and no file can be added to it, until "
                 "the limit is raised or files are removed.",
                 "The course has 9 blocks; the editor allows 8 per version, so a block can be added only once "
                 "fewer than 8 remain.",
                 "Block 1: it has 17 sequences; the editor allows 16 per block, so a sequence can be added to it only "
                 "once fewer than 16 remain",
                 "Block 1: info — holds an image pasted as a data: URL",
                 "a single-choice question with several correct options; publishing asks for one",
                 "The label “Archive (unfinished): Old” starts like an unfinished import; the draft keeps it."):
        assert part in text, (part, notes)
    assert len(notes) == 8, notes
    db.expire_all()
    assert db.get(CourseVersion, got).label == "Archive (unfinished): Old"
    built, source = _content(db, got), _content(db, vid)
    assert built["assets"][long] == (3, "image/png", b"png")
    assert _markdown(built) == _markdown(source)
    # the old name keeps its link, which the source's planted rows never rendered
    page = db.query(Item).join(Sequence).join(Block).filter(Block.version_id == got, Block.order == 1,
                                                            Item.type == "static_page").one()
    assert f"/assets/{got}/{long}" in page.content_html and f"/assets/{got}/sp.png" in page.content_html
    assert (long, (1, 1, page.order)) in built["refs"]
    info = db.query(Block).filter(Block.version_id == got, Block.order == 1).one().info_html
    assert "data:" not in info


def test_archive_with_notebook_round_trips(admin_client, db):
    course = admin_client.post("/api/courses", json={"slug": "nb", "name": "NB", "description": ""}).json()
    v = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    nb = b'{"cells": [], "nbformat": 4}'
    up = admin_client.post(f"/api/versions/{v['id']}/assets",
                           files={"file": ("lab.ipynb", io.BytesIO(nb), "application/octet-stream")})
    assert up.status_code == 201, up.text
    block = admin_client.post(f"/api/versions/{v['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    it = admin_client.post(f"/api/sequences/{seq['id']}/items",
                           json={"title": "P", "type": "static_page", "content_md": "Get [the lab](lab.ipynb)"})
    assert it.status_code == 201, it.text
    got = _round_trip(admin_client, v["id"], _course(admin_client))
    db.expire_all()
    asset = db.query(Asset).filter(Asset.version_id == got, Asset.filename == "lab.ipynb").one()
    assert asset.mime_type == "application/x-ipynb+json"
    with open(os.path.join(settings.asset_path, "courses", str(got), "lab.ipynb"), "rb") as f:
        assert f.read() == nb
    page = db.query(Item).join(Sequence).join(Block).filter(Block.version_id == got).one()
    assert f"/assets/{got}/lab.ipynb" in page.content_html
