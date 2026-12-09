"""A copied or imported version's own file addresses point at the new version (backlog item 1)."""
import io

from sqlalchemy import select

from mathion.config import settings
from mathion.markdown import move_own_addresses
from mathion.models import Asset, AssetReference, Block, CourseVersion, Item, Question, Sequence
from tests.test_archive_import_build import _course
from tests.test_archive_roundtrip import _read, _round_trip

A, B = "https://a.example", "https://b.example"


def test_move_own_addresses():
    text = ("![a](/assets/12/p.png) [b](https://a.example/assets/12/p.png) <img src=\"/assets/12/q.png\"> "
            "[c](HTTPS://A.example/assets/12/p.png) "
            "![d](/assets/123/p.png) [e](/foo/assets/12/p.png) [f](//cdn.example/assets/12/p.png) "
            "[g](https://other.example/assets/12/p.png) [h](/login?next=/assets/12/p.png)")
    assert move_own_addresses(text, 12, 40, A, B) == (
        "![a](/assets/40/p.png) [b](https://b.example/assets/40/p.png) <img src=\"/assets/40/q.png\"> "
        "[c](https://b.example/assets/40/p.png) "
        "![d](/assets/123/p.png) [e](/foo/assets/12/p.png) [f](//cdn.example/assets/12/p.png) "
        "[g](https://other.example/assets/12/p.png) [h](/login?next=/assets/12/p.png)")
    assert move_own_addresses("[f][p]\n\n[p]:https://a.example/assets/12/p.png\n[q]: /assets/12/q.png", 12, 40,
                              A, B) == "[f][p]\n\n[p]:https://b.example/assets/40/p.png\n[q]: /assets/40/q.png"
    kept = "[f](https://other.example/path(/assets/12/p.png)) x(/assets/12/p.png)"
    assert move_own_addresses(kept, 12, 40, A, B) == kept    # inside another address or word
    assert move_own_addresses("(https://a.example/assets/12/p.pdf) see (/assets/12/p.pdf)", 12, 40, A, B) == \
        "(https://b.example/assets/40/p.pdf) see (/assets/40/p.pdf)"    # pasted in brackets
    assert move_own_addresses("[b](https://a.example/assets/12/p.png)", 12, 40, None, B) == \
        "[b](https://a.example/assets/12/p.png)"                 # no known source site: hosts stay
    assert move_own_addresses("[b](https://a.example/assets/12/p.png)", 12, 12, A, B) == \
        "[b](https://b.example/assets/12/p.png)"                 # the same number on another site
    assert move_own_addresses("[b](https://a.example/assets/12/p.png) ![a](/assets/12/p.png)", 12, 40,
                              "http://[", B) == "[b](https://a.example/assets/12/p.png) ![a](/assets/40/p.png)"
    assert move_own_addresses(None, 12, 40, A, B) is None
    assert move_own_addresses("", 12, 40, A, B) == ""


def _source(client, db, site: str):
    """A version whose texts link its own file by full address on `site`, plus links that are not its own."""
    course = client.post("/api/courses", json={"slug": "own", "name": "O", "description": ""}).json()
    vid = client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()["id"]
    client.post(f"/api/versions/{vid}/assets", files={"file": ("p.png", io.BytesIO(b"png" * 4), "image/png")})
    own, other = f"{site}/assets/{vid}/p.png", f"/assets/{vid + 1000}/p.png"
    version = db.get(CourseVersion, vid)
    version.info_md = f"Hi ![a]({own}) [cdn](https://cdn.example/assets/{vid}/p.png)"
    block = Block(version_id=vid, title="B", slug="b", order=1,
                  info=f"![b](/assets/{vid}/p.png) ![x]({other})", info_html="")
    db.add(block); db.flush()
    seq = Sequence(block_id=block.id, title="S", slug="s", order=1)
    db.add(seq); db.flush()
    page = Item(sequence_id=seq.id, title="P", slug="p", order=1, type="static_page",
                content_md=f"[c]({own})", content_html="")
    quiz = Item(sequence_id=seq.id, title="Q", slug="q", order=2, type="quiz", content_md="", content_html="")
    db.add_all([page, quiz]); db.flush()
    db.add(Question(item_id=quiz.id, text_md=f"![d]({own})", text_html="", type="text_answer", order=1,
                    explanation_md=f"[e]({own})", explanation_html="", correct_text="x"))
    db.commit()
    return vid, other


def _texts(db, vid: int) -> dict[str, str]:
    db.expire_all()
    v = db.get(CourseVersion, vid)
    out = {"info": v.info_md, "info_html": v.info_html}
    for b in db.scalars(select(Block).where(Block.version_id == vid)):
        out |= {"block": b.info, "block_html": b.info_html}
        for s in db.scalars(select(Sequence).where(Sequence.block_id == b.id)):
            for i in db.scalars(select(Item).where(Item.sequence_id == s.id, Item.type == "static_page")):
                out |= {"page": i.content_md, "page_html": i.content_html}
            for i in db.scalars(select(Item).where(Item.sequence_id == s.id, Item.type == "quiz")):
                for q in db.scalars(select(Question).where(Question.item_id == i.id)):
                    out |= {"q": q.text_md, "q_html": q.text_html, "exp": q.explanation_md,
                            "exp_html": q.explanation_html}
    return out


def _moved(db, vid: int, old: int, other: str, site: str) -> None:
    texts = _texts(db, vid)
    assert len(texts) == 10, sorted(texts)
    cdn = f"https://cdn.example/assets/{old}/p.png"                       # another host keeps the old id
    assert all(cdn in texts[k] for k in ("info", "info_html"))
    assert [k for k, t in texts.items() if f"/assets/{old}/" in t.replace(cdn, "")] == []
    for k in ("info", "info_html", "page", "page_html", "q", "q_html", "exp", "exp_html"):
        assert f"{site}/assets/{vid}/p.png" in texts[k], k              # what students get, too
    for k in ("block", "block_html"):
        assert f"/assets/{vid}/p.png" in texts[k] and other in texts[k]  # root-relative; another version's kept
    p_id = db.scalar(select(Asset.id).where(Asset.version_id == vid, Asset.filename == "p.png"))
    refs = db.scalars(select(AssetReference).where(AssetReference.asset_id == p_id)).all()
    assert sum(r.info_version_id == vid for r in refs) == 1             # the copy's file counts as used
    assert sum(r.item_id is not None for r in refs) == 1 and sum(r.question_id is not None for r in refs) == 1


def test_duplicate_moves_own_addresses(admin_client, db, monkeypatch):
    monkeypatch.setattr(settings, "base_url", A)
    vid, other = _source(admin_client, db, A)
    r = admin_client.post(f"/api/versions/{vid}/duplicate", json={"label": "dup"})
    assert r.status_code == 201, r.text
    _moved(db, r.json()["id"], vid, other, A)


def test_archive_records_its_version_and_site(admin_client, db, monkeypatch):
    monkeypatch.setattr(settings, "base_url", A)
    vid, _ = _source(admin_client, db, A)
    doc, _ = _read(admin_client.get(f"/api/versions/{vid}/archive").content)
    assert doc["format"] == 2
    assert (doc["version"]["source_version_id"], doc["version"]["source_site"]) == (vid, A)


def test_archive_upload_on_another_site_moves_own_addresses(admin_client, db, monkeypatch):
    monkeypatch.setattr(settings, "base_url", A)
    vid, other = _source(admin_client, db, A)
    real_get = admin_client.get

    def download_on_a_then_move_to_b(url, *a, **k):
        r = real_get(url, *a, **k)
        monkeypatch.setattr(settings, "base_url", B)          # the upload runs on site B
        return r
    monkeypatch.setattr(admin_client, "get", download_on_a_then_move_to_b)
    got = _round_trip(admin_client, vid, _course(admin_client))
    _moved(db, got, vid, other, B)


def test_format_1_archive_still_uploads(admin_client, db, monkeypatch):
    """An archive made before format 2 has no source id: it uploads as before, its texts unchanged."""
    from tests.test_archive_golden import GOLDEN
    from tests.test_archive_import_build import _draft
    from mathion.archive.format import ARCHIVE_UNFINISHED
    doc, files = _read((GOLDEN / "course-format1.tar.gz").read_bytes())
    assert doc["format"] == 1 and "source_version_id" not in doc["version"]
    monkeypatch.setattr(settings, "base_url", A)
    link = "[a](https://a.example/assets/77/logo.png)"   # full addresses an old archive may hold: never guessed at
    items = doc["blocks"][0]["sequences"][0]["items"]
    doc["version"]["info_md"] += " " + link
    doc["blocks"][0]["info"] = "![b](/assets/77/logo.png)"
    items[0]["content_md"] += " " + link
    for q in items[2]["questions"]:
        q["text_md"] += " " + link
    target = _course(admin_client)
    body = {"document": doc, "files": [{"name": n, "size": len(b)} for n, b in sorted(files.items())]}
    c = admin_client.post(f"/api/courses/{target}/archive-import/check", json=body)
    assert c.status_code == 200 and c.json()["blocking"] is False, c.text
    vid = _draft(admin_client, target, ARCHIVE_UNFINISHED + doc["version"]["label"], attempts=1)
    for name, data in sorted(files.items()):
        assert admin_client.post(f"/api/versions/{vid}/archive-import/files",
                                 files={"file": (name, io.BytesIO(data), "application/octet-stream")}).status_code == 201
    assert admin_client.post(f"/api/versions/{vid}/archive-import/build", json=body).status_code == 200
    db.expire_all()
    assert db.get(CourseVersion, vid).info_md == doc["version"]["info_md"]
    assert db.scalar(select(Block.info).where(Block.version_id == vid)) == doc["blocks"][0]["info"]
    texts = _texts(db, vid)
    assert vid != 77 and [k for k in ("info", "page", "q") if link not in texts[k]] == []


def test_archive_mover_changes_the_site_when_the_number_is_the_same(monkeypatch):
    from mathion.archive.format import ArchiveCourse, ArchiveDoc, ArchiveVersion
    from mathion.archive.importing import _moved
    monkeypatch.setattr(settings, "base_url", B)
    doc = ArchiveDoc(format=2, made_by="x", course=ArchiveCourse(name="C", slug="c", description=""),
                     version=ArchiveVersion(label="L", info_md="[a](https://a.example/assets/7/p.png)",
                                            max_quiz_attempts=1, source_version_id=7, source_site=A), blocks=[])
    assert _moved(doc, 7).version.info_md == "[a](https://b.example/assets/7/p.png)"
    assert doc.version.info_md == "[a](https://a.example/assets/7/p.png)"   # the checked document is untouched
