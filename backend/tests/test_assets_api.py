import io

import pytest
from tests.publishing import publish_all


def frontend_name_taken():
    """The editors' pattern for a taken name (frontend/src/lib/assets.ts)."""
    from pathlib import Path
    import re
    ts = (Path(__file__).resolve().parents[2] / "frontend" / "src" / "lib" / "assets.ts").read_text(encoding="utf-8")
    m = re.search(r"export const NAME_TAKEN = /(.*)/;", ts)
    assert m
    return re.compile(m.group(1))


def _create_published_version(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "asset-course", "name": "AC", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    admin_client.post(f"/api/sequences/{seq['id']}/items", json={
        "title": "Page", "type": "static_page", "content_md": "# Hi",
    })
    publish_all(admin_client, version['id'])
    return course, version


def test_upload_asset(admin_client, asset_tmpdir):
    course, version = _create_published_version(admin_client)
    file_content = b"fake png content"
    response = admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("My Diagram.PNG", io.BytesIO(file_content), "image/png")},
    )
    assert response.status_code == 201
    data = response.json()
    assert data["filename"] == "my-diagram.png"
    assert data["file_size"] == len(file_content)
    assert data["mime_type"] == "image/png"
    # File exists on disk
    path = asset_tmpdir / "courses" / str(version["id"]) / "my-diagram.png"
    assert path.exists()
    assert path.read_bytes() == file_content


def test_upload_duplicate_filename_rejected(admin_client, asset_tmpdir):
    course, version = _create_published_version(admin_client)
    admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("test.png", io.BytesIO(b"a"), "image/png")},
    )
    response = admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("test.png", io.BytesIO(b"b"), "image/png")},
    )
    assert response.status_code == 409
    assert frontend_name_taken().search(response.json()["detail"])   # the editors add their rename hint


def test_upload_svg_rejected(admin_client, asset_tmpdir):
    course, version = _create_published_version(admin_client)
    response = admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("hack.svg", io.BytesIO(b"<svg></svg>"), "image/svg+xml")},
    )
    assert response.status_code == 400
    assert "extension" in response.json()["detail"].lower()


def test_upload_non_admin_rejected(admin_client, auth_client, asset_tmpdir):
    course, version = _create_published_version(admin_client)
    response = auth_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("test.png", io.BytesIO(b"a"), "image/png")},
    )
    assert response.status_code == 403


def test_upload_disk_failure_rolls_back_db(admin_client, db, asset_tmpdir):
    """If disk write fails, no asset row may exist in the DB.

    Simulates failure by placing a regular file where the version asset
    directory should be created — os.makedirs will raise NotADirectoryError.
    """
    import os as _os
    from mathion.models import Asset
    course, version = _create_published_version(admin_client)
    courses_dir = asset_tmpdir / "courses"
    courses_dir.mkdir(parents=True, exist_ok=True)
    # Block the version dir creation by putting a file there
    (courses_dir / str(version["id"])).write_bytes(b"")

    response = admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("test.png", io.BytesIO(b"data"), "image/png")},
    )
    assert response.status_code >= 500

    rows = db.execute(
        __import__("sqlalchemy").select(Asset).where(Asset.version_id == version["id"])
    ).scalars().all()
    assert len(rows) == 0


def test_upload_disabled_version_rejected(admin_client, asset_tmpdir):
    course, version = _create_published_version(admin_client)
    admin_client.post(f"/api/versions/{version['id']}/disable")
    response = admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("test.png", io.BytesIO(b"a"), "image/png")},
    )
    assert response.status_code == 403


def test_list_assets(admin_client, asset_tmpdir):
    course, version = _create_published_version(admin_client)
    admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("a.png", io.BytesIO(b"aaa"), "image/png")},
    )
    admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("b.pdf", io.BytesIO(b"bbb"), "application/pdf")},
    )
    response = admin_client.get(f"/api/versions/{version['id']}/assets")
    assert response.status_code == 200
    assets = response.json()
    assert len(assets) == 2
    filenames = {a["filename"] for a in assets}
    assert filenames == {"a.png", "b.pdf"}


def test_list_assets_non_admin_rejected(admin_client, auth_client, asset_tmpdir):
    course, version = _create_published_version(admin_client)
    response = auth_client.get(f"/api/versions/{version['id']}/assets")
    assert response.status_code == 403


# ----- Task 5: serve endpoint -----


def _enroll_user(db, user_id, version_id):
    from mathion.models_auth import StudentEnrollment
    enrollment = StudentEnrollment(user_id=user_id, version_id=version_id, is_active=True)
    db.add(enrollment)
    db.commit()


def test_serve_asset_as_admin(admin_client, asset_tmpdir):
    course, version = _create_published_version(admin_client)
    admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("test.png", io.BytesIO(b"png-content"), "image/png")},
    )
    response = admin_client.get(f"/assets/{version['id']}/test.png")
    assert response.status_code == 200
    assert response.content == b"png-content"
    assert response.headers["content-type"] == "image/png"


def test_serve_asset_as_enrolled_student(admin_client, auth_client, db, test_user, asset_tmpdir):
    course, version = _create_published_version(admin_client)
    admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("doc.pdf", io.BytesIO(b"pdf-bytes"), "application/pdf")},
    )
    # Students get a file a published block uses.
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B2", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    admin_client.post(f"/api/sequences/{seq['id']}/items",
                      json={"title": "P", "type": "static_page", "content_md": "[doc](doc.pdf)"})
    assert admin_client.post(f"/api/blocks/{block['id']}/publish").status_code == 200
    _enroll_user(db, test_user.id, version["id"])
    response = auth_client.get(f"/assets/{version['id']}/doc.pdf")
    assert response.status_code == 200
    assert response.content == b"pdf-bytes"


def test_serve_asset_unenrolled_rejected(admin_client, auth_client, asset_tmpdir):
    course, version = _create_published_version(admin_client)
    admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("test.png", io.BytesIO(b"data"), "image/png")},
    )
    response = auth_client.get(f"/assets/{version['id']}/test.png")
    assert response.status_code == 403


def test_serve_asset_disabled_version_blocked(admin_client, auth_client, db, test_user, asset_tmpdir):
    course, version = _create_published_version(admin_client)
    admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("test.png", io.BytesIO(b"data"), "image/png")},
    )
    _enroll_user(db, test_user.id, version["id"])
    admin_client.post(f"/api/versions/{version['id']}/disable")
    response = auth_client.get(f"/assets/{version['id']}/test.png")
    assert response.status_code == 403


def test_serve_asset_disabled_version_blocks_admin(admin_client, asset_tmpdir):
    """Disabled versions block all access — superusers and admins included.

    Consistent with upload/delete which also reject 403 for admins on
    disabled versions.
    """
    course, version = _create_published_version(admin_client)
    admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("test.png", io.BytesIO(b"data"), "image/png")},
    )
    admin_client.post(f"/api/versions/{version['id']}/disable")
    response = admin_client.get(f"/assets/{version['id']}/test.png")
    assert response.status_code == 403


def test_serve_asset_not_found(admin_client, asset_tmpdir):
    course, version = _create_published_version(admin_client)
    response = admin_client.get(f"/assets/{version['id']}/nonexistent.png")
    assert response.status_code == 404


# ----- Task 6: delete endpoint -----


def test_delete_asset(admin_client, db, asset_tmpdir):
    course, version = _create_published_version(admin_client)
    upload = admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("del.png", io.BytesIO(b"data"), "image/png")},
    ).json()
    path = asset_tmpdir / "courses" / str(version["id"]) / "del.png"
    assert path.exists()

    response = admin_client.delete(f"/api/assets/{upload['id']}")
    assert response.status_code == 204
    assert not path.exists()

    response = admin_client.get(f"/api/versions/{version['id']}/assets")
    assert len(response.json()) == 0


def test_delete_referenced_asset_warns(admin_client, db, asset_tmpdir):
    from sqlalchemy import select as sa_select
    from mathion.models import Asset, AssetReference, Block, Item, Sequence
    course, version = _create_published_version(admin_client)
    upload = admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("ref.png", io.BytesIO(b"data"), "image/png")},
    ).json()

    asset = db.get(Asset, upload["id"])
    items = db.execute(
        sa_select(Item)
        .join(Sequence, Sequence.id == Item.sequence_id)
        .join(Block, Block.id == Sequence.block_id)
        .where(Block.version_id == version["id"])
    ).scalars().all()
    db.add(AssetReference(asset_id=asset.id, item_id=items[0].id))
    db.commit()

    response = admin_client.delete(f"/api/assets/{upload['id']}")
    assert response.status_code == 409
    assert "referenced" in response.json()["detail"].lower()


def test_delete_referenced_asset_force(admin_client, db, asset_tmpdir):
    from sqlalchemy import select as sa_select
    from mathion.models import Asset, AssetReference, Block, Item, Sequence
    course, version = _create_published_version(admin_client)
    upload = admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("ref2.png", io.BytesIO(b"data"), "image/png")},
    ).json()

    asset = db.get(Asset, upload["id"])
    items = db.execute(
        sa_select(Item)
        .join(Sequence, Sequence.id == Item.sequence_id)
        .join(Block, Block.id == Sequence.block_id)
        .where(Block.version_id == version["id"])
    ).scalars().all()
    db.add(AssetReference(asset_id=asset.id, item_id=items[0].id))
    db.commit()

    response = admin_client.delete(f"/api/assets/{upload['id']}?force=true")
    assert response.status_code == 204


def test_delete_asset_non_admin_rejected(admin_client, auth_client, asset_tmpdir):
    course, version = _create_published_version(admin_client)
    upload = admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("x.png", io.BytesIO(b"data"), "image/png")},
    ).json()
    response = auth_client.delete(f"/api/assets/{upload['id']}")
    assert response.status_code == 403


def test_delete_asset_disabled_version_rejected(admin_client, asset_tmpdir):
    course, version = _create_published_version(admin_client)
    upload = admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("x.png", io.BytesIO(b"data"), "image/png")},
    ).json()
    admin_client.post(f"/api/versions/{version['id']}/disable")
    response = admin_client.delete(f"/api/assets/{upload['id']}")
    assert response.status_code == 403


def test_archived_version_files_are_read_only(admin_client, asset_tmpdir):
    course, version = _create_published_version(admin_client)
    upload = admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("x.png", io.BytesIO(b"data"), "image/png")},
    ).json()                                           # published: files may still change
    assert admin_client.post(f"/api/versions/{version['id']}/archive").status_code == 200
    up = admin_client.post(f"/api/versions/{version['id']}/assets",
                           files={"file": ("y.png", io.BytesIO(b"data"), "image/png")})
    assert (up.status_code, up.json()["detail"]) == (409, "Cannot change files in archived versions")
    assert not frontend_name_taken().search(up.json()["detail"])
    gone = admin_client.delete(f"/api/assets/{upload['id']}?force=true")
    assert (gone.status_code, gone.json()["detail"]) == (409, "Cannot change files in archived versions")
    names = [a["filename"] for a in admin_client.get(f"/api/versions/{version['id']}/assets").json()]
    assert names == ["x.png"]
    assert (asset_tmpdir / "courses" / str(version["id"]) / "x.png").exists()
    assert not (asset_tmpdir / "courses" / str(version["id"]) / "y.png").exists()


@pytest.mark.parametrize("change, expected", [
    ("delete", (404, "CourseVersion not found")),
    ("disable", (403, "Version is disabled")),
    ("archive", (409, "Cannot change files in archived versions")),
])
def test_file_delete_reads_the_version_after_the_lock(admin_client, asset_tmpdir, monkeypatch, change, expected):
    from mathion.api import assets as assets_api
    from mathion.database import SessionLocal
    from mathion.models import CourseVersion
    course, version = _create_published_version(admin_client)
    upload = admin_client.post(f"/api/versions/{version['id']}/assets",
                               files={"file": ("x.png", io.BytesIO(b"data"), "image/png")}).json()
    real_lock = assets_api.lock_draft

    def lock_after_change(db, version_id):              # the change lands while the delete waits
        with SessionLocal() as s:
            v = s.get(CourseVersion, version_id)
            if change == "delete":
                s.delete(v)
            elif change == "disable":
                v.is_disabled = True
            else:
                v.state = "archived"
            s.commit()
        return real_lock(db, version_id)

    monkeypatch.setattr(assets_api, "lock_draft", lock_after_change)
    response = admin_client.delete(f"/api/assets/{upload['id']}?force=true")
    assert (response.status_code, response.json()["detail"]) == expected


def test_upload_reads_the_state_after_the_lock(admin_client, asset_tmpdir, monkeypatch):
    from mathion.api import assets as assets_api
    from mathion.database import SessionLocal
    from mathion.models import CourseVersion
    course, version = _create_published_version(admin_client)
    real_lock = assets_api.lock_draft

    def lock_after_archive(db, version_id):              # archived while the upload waits
        with SessionLocal() as s:
            s.get(CourseVersion, version_id).state = "archived"
            s.commit()
        return real_lock(db, version_id)

    monkeypatch.setattr(assets_api, "lock_draft", lock_after_archive)
    response = admin_client.post(f"/api/versions/{version['id']}/assets",
                                 files={"file": ("y.png", io.BytesIO(b"data"), "image/png")})
    assert (response.status_code, response.json()["detail"]) == (409, "Cannot change files in archived versions")
    assert admin_client.get(f"/api/versions/{version['id']}/assets").json() == []
    assert not (asset_tmpdir / "courses" / str(version["id"]) / "y.png").exists()


# ----- Task 8: item save integration -----


def test_item_save_resolves_asset_refs(admin_client, db, asset_tmpdir):
    course = admin_client.post("/api/courses", json={"slug": "md-course", "name": "M", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("chart.png", io.BytesIO(b"png"), "image/png")},
    )
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={
        "title": "Page", "type": "static_page",
        "content_md": "See ![chart](chart.png) for details",
    }).json()
    assert f'/assets/{version["id"]}/chart.png' in item["content_html"]


def test_item_save_rejects_missing_asset(admin_client, asset_tmpdir):
    course = admin_client.post("/api/courses", json={"slug": "md2", "name": "M", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    response = admin_client.post(f"/api/sequences/{seq['id']}/items", json={
        "title": "Page", "type": "static_page",
        "content_md": "See ![chart](nonexistent.png) here",
    })
    assert response.status_code == 422
    assert "nonexistent.png" in response.json()["detail"]


def test_missing_asset_message_shows_names_as_typed(admin_client, asset_tmpdir):
    course = admin_client.post("/api/courses", json={"slug": "md2b", "name": "M", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    response = admin_client.post(f"/api/sequences/{seq['id']}/items", json={
        "title": "Page", "type": "static_page",
        "content_md": "See ![chart](café.png) and [notes](<my notes.pdf>)",
    })
    assert response.status_code == 422
    assert "café.png" in response.json()["detail"] and "my notes.pdf" in response.json()["detail"]


def _seq(admin_client, slug, upload=None):
    course = admin_client.post("/api/courses", json={"slug": slug, "name": "M", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    if upload:
        admin_client.post(f"/api/versions/{version['id']}/assets",
                          files={"file": (upload, io.BytesIO(b"png"), "image/png")})
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    return version, seq


def _page(admin_client, seq, md):
    return admin_client.post(f"/api/sequences/{seq['id']}/items",
                             json={"title": "Page", "type": "static_page", "content_md": md})


def test_item_asset_rewrite_skips_code_and_math(admin_client, asset_tmpdir):
    version, seq = _seq(admin_client, "md-rw", upload="pic.png")
    r = _page(admin_client, seq, '![p](pic.png) and `src="pic.png"` and $\\text{src="pic.png"}$')
    assert r.status_code in (200, 201), r.text
    assert r.json()["content_html"].count(f'/assets/{version["id"]}/pic.png') == 1


@pytest.mark.parametrize("target", ["data:image/png;base64,AAAA", "DATA:image/png;base64,AAAA"])
def test_data_image_refused_with_short_message(admin_client, asset_tmpdir, target):
    from mathion.api import asset_render
    _, seq = _seq(admin_client, "md-data")
    r = _page(admin_client, seq, f"![a]({target})")
    assert r.status_code == 422
    assert r.json()["detail"] == ("Images pasted as data: URLs are not supported. "
                                  "Upload the file under Assets and link it by name.")
    assert r.json()["detail"] == asset_render.DATA_URL_REFUSAL


def test_data_link_text_is_not_refused(admin_client, asset_tmpdir):
    _, seq = _seq(admin_client, "md-datalink")
    assert _page(admin_client, seq, "[x](data:text/html,hi)").status_code in (200, 201)


def test_missing_names_keep_typed_spelling(admin_client, asset_tmpdir):
    _, seq = _seq(admin_client, "md-typed")
    r = _page(admin_client, seq, "![a](p%69c.png) ![b](pic.png) ![c](pic.png)")
    assert r.status_code == 422
    assert r.json()["detail"].endswith(": p%69c.png, pic.png")


def test_missing_names_keep_escaped_percent(admin_client, asset_tmpdir):
    _, seq = _seq(admin_client, "md-typed2")
    r = _page(admin_client, seq, "![a](a%2541.png) ![b](a%41.png)")
    assert r.status_code == 422
    assert r.json()["detail"].endswith(": a%2541.png, a%41.png")


def test_missing_names_show_a_plain_percent(admin_client, asset_tmpdir):
    _, seq = _seq(admin_client, "md-typed3")
    r = _page(admin_client, seq, "![a](100%.png)")
    assert r.status_code == 422
    assert r.json()["detail"].endswith(": 100%.png")


def test_item_update_tracks_references(admin_client, db, asset_tmpdir):
    course = admin_client.post("/api/courses", json={"slug": "md3", "name": "M", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("a.png", io.BytesIO(b"a"), "image/png")},
    )
    admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("b.png", io.BytesIO(b"b"), "image/png")},
    )
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={
        "title": "P", "type": "static_page",
        "content_md": "![img](a.png)",
    }).json()

    assets = admin_client.get(f"/api/versions/{version['id']}/assets").json()
    a_asset = [x for x in assets if x["filename"] == "a.png"][0]
    b_asset = [x for x in assets if x["filename"] == "b.png"][0]
    assert a_asset["is_referenced"] is True
    assert b_asset["is_referenced"] is False

    admin_client.patch(f"/api/items/{item['id']}", json={"content_md": "![img](b.png)"})
    assets = admin_client.get(f"/api/versions/{version['id']}/assets").json()
    a_asset = [x for x in assets if x["filename"] == "a.png"][0]
    b_asset = [x for x in assets if x["filename"] == "b.png"][0]
    assert a_asset["is_referenced"] is False
    assert b_asset["is_referenced"] is True


def test_item_no_asset_refs_works(admin_client, asset_tmpdir):
    course = admin_client.post("/api/courses", json={"slug": "md4", "name": "M", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={
        "title": "P", "type": "static_page",
        "content_md": "Just text with [external](https://example.com)",
    }).json()
    assert item["content_html"]


# ----- Task 9: version copy with assets -----


def test_version_copy_assets(admin_client, db, asset_tmpdir):
    course = admin_client.post("/api/courses", json={"slug": "copy-course", "name": "C", "description": ""}).json()
    v1 = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()

    admin_client.post(
        f"/api/versions/{v1['id']}/assets",
        files={"file": ("a.png", io.BytesIO(b"aaa"), "image/png")},
    )
    admin_client.post(
        f"/api/versions/{v1['id']}/assets",
        files={"file": ("b.pdf", io.BytesIO(b"bbb"), "application/pdf")},
    )

    v2 = admin_client.post(
        f"/api/courses/{course['id']}/versions",
        json={"label": "L", "info_md": "", "copy_assets_from": v1["id"]},
    ).json()

    assets = admin_client.get(f"/api/versions/{v2['id']}/assets").json()
    assert len(assets) == 2
    filenames = {a["filename"] for a in assets}
    assert filenames == {"a.png", "b.pdf"}

    v2_dir = asset_tmpdir / "courses" / str(v2["id"])
    assert (v2_dir / "a.png").read_bytes() == b"aaa"
    assert (v2_dir / "b.pdf").read_bytes() == b"bbb"


def test_version_copy_assets_failure_leaves_nothing(admin_client, db, asset_tmpdir, monkeypatch):
    import shutil
    from mathion.models import CourseVersion
    course = admin_client.post("/api/courses", json={"slug": "copy-fail", "name": "C", "description": ""}).json()
    v1 = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    for name in ("a.png", "b.png"):
        admin_client.post(f"/api/versions/{v1['id']}/assets", files={"file": (name, io.BytesIO(b"x"), "image/png")})
    real, calls = shutil.copy2, []

    def flaky(src, dst):
        calls.append(dst)
        if len(calls) == 2:
            raise FileNotFoundError(src)                  # the source vanished mid-copy
        return real(src, dst)

    monkeypatch.setattr(shutil, "copy2", flaky)
    with pytest.raises(FileNotFoundError):
        admin_client.post(f"/api/courses/{course['id']}/versions",
                          json={"label": "L2", "info_md": "", "copy_assets_from": v1["id"]})
    assert sorted(p.name for p in (asset_tmpdir / "courses").iterdir()) == [str(v1["id"])]
    db.expire_all()
    assert [v.id for v in db.query(CourseVersion).filter_by(course_id=course["id"])] == [v1["id"]]


def test_version_copy_assets_refused_info_leaves_nothing(admin_client, asset_tmpdir):
    course = admin_client.post("/api/courses", json={"slug": "copy-422", "name": "C", "description": ""}).json()
    v1 = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    admin_client.post(f"/api/versions/{v1['id']}/assets", files={"file": ("a.png", io.BytesIO(b"x"), "image/png")})
    r = admin_client.post(f"/api/courses/{course['id']}/versions",
                          json={"label": "L2", "info_md": "![n](nope.png)", "copy_assets_from": v1["id"]})
    assert r.status_code == 422
    assert sorted(p.name for p in (asset_tmpdir / "courses").iterdir()) == [str(v1["id"])]


def test_version_copy_assets_wrong_course_rejected(admin_client, asset_tmpdir):
    c1 = admin_client.post("/api/courses", json={"slug": "c1", "name": "C1", "description": ""}).json()
    c2 = admin_client.post("/api/courses", json={"slug": "c2", "name": "C2", "description": ""}).json()
    v1 = admin_client.post(f"/api/courses/{c1['id']}/versions", json={"label": "L", "info_md": ""}).json()

    response = admin_client.post(
        f"/api/courses/{c2['id']}/versions",
        json={"label": "L", "info_md": "", "copy_assets_from": v1["id"]},
    )
    assert response.status_code == 400


def test_version_copy_no_assets_is_noop(admin_client, asset_tmpdir):
    course = admin_client.post("/api/courses", json={"slug": "empty", "name": "E", "description": ""}).json()
    v1 = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    v2 = admin_client.post(
        f"/api/courses/{course['id']}/versions",
        json={"label": "L", "info_md": "", "copy_assets_from": v1["id"]},
    ).json()
    assets = admin_client.get(f"/api/versions/{v2['id']}/assets").json()
    assert len(assets) == 0


def test_question_asset_marks_referenced(admin_client, asset_tmpdir):
    """An asset used only in a question's text_md must show is_referenced=True
    on the asset list, and force-delete must be required to remove it.
    """
    course = admin_client.post("/api/courses", json={"slug": "qref", "name": "Q", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    asset = admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("chart.png", io.BytesIO(b"png"), "image/png")},
    ).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={
        "title": "Q", "type": "quiz", "content_md": None,
    }).json()
    admin_client.post(f"/api/items/{item['id']}/questions", json={
        "type": "single_choice",
        "text_md": "Inspect ![chart](chart.png)",
    })

    assets = admin_client.get(f"/api/versions/{version['id']}/assets").json()
    chart = next(a for a in assets if a["filename"] == "chart.png")
    assert chart["is_referenced"] is True

    # Delete without force should be rejected
    no_force = admin_client.delete(f"/api/assets/{asset['id']}")
    assert no_force.status_code == 409


def test_publish_rerenders_and_fails_on_missing_asset(admin_client, asset_tmpdir):
    """If an asset referenced by item content was force-deleted after the item
    was saved, publishing the version must re-render and fail because the
    referenced asset no longer exists.
    """
    course = admin_client.post("/api/courses", json={"slug": "rerender", "name": "R", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    upload = admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("chart.png", io.BytesIO(b"png"), "image/png")},
    ).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    admin_client.post(f"/api/sequences/{seq['id']}/items", json={
        "title": "P", "type": "static_page",
        "content_md": "![chart](chart.png)",
    })

    # Force-delete the asset (cascades AssetReference rows but leaves item.content_md text alone)
    force_resp = admin_client.delete(f"/api/assets/{upload['id']}?force=true")
    assert force_resp.status_code == 204

    # Publish must now fail because re-render of item content_md would 422
    publish_resp = publish_all(admin_client, version['id'], expect_ok=False)
    assert publish_resp.status_code == 422
    assert "chart.png" in publish_resp.json()["detail"]


def test_publish_bumps_content_updated_at(admin_client, db, asset_tmpdir):
    course = admin_client.post("/api/courses", json={"slug": "bump", "name": "B", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    admin_client.post(f"/api/sequences/{seq['id']}/items", json={
        "title": "P", "type": "static_page", "content_md": "hi",
    })

    from mathion.models import CourseVersion
    before = db.get(CourseVersion, version["id"]).content_updated_at

    publish_all(admin_client, version['id'])
    db.expire_all()
    after = db.get(CourseVersion, version["id"]).content_updated_at
    assert after > before


def test_item_save_bumps_content_updated_at(admin_client, db, asset_tmpdir):
    course = admin_client.post("/api/courses", json={"slug": "ibump", "name": "I", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()

    from mathion.models import CourseVersion
    before = db.get(CourseVersion, version["id"]).content_updated_at

    import time; time.sleep(0.01)
    admin_client.post(f"/api/sequences/{seq['id']}/items", json={
        "title": "P", "type": "static_page", "content_md": "hi",
    })
    db.expire_all()
    after = db.get(CourseVersion, version["id"]).content_updated_at
    assert after > before


def test_version_info_asset_marks_referenced(admin_client, asset_tmpdir):
    """An asset only used in a version's info_md must also block non-force delete."""
    course = admin_client.post("/api/courses", json={"slug": "vref", "name": "V", "description": ""}).json()
    v1 = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    admin_client.post(
        f"/api/versions/{v1['id']}/assets",
        files={"file": ("logo.png", io.BytesIO(b"png"), "image/png")},
    )
    v2 = admin_client.post(
        f"/api/courses/{course['id']}/versions",
        json={"label": "L", "info_md": "Welcome ![logo](logo.png)", "copy_assets_from": v1["id"]},
    ).json()

    assets = admin_client.get(f"/api/versions/{v2['id']}/assets").json()
    logo = next(a for a in assets if a["filename"] == "logo.png")
    assert logo["is_referenced"] is True

    no_force = admin_client.delete(f"/api/assets/{logo['id']}")
    assert no_force.status_code == 409


def test_question_save_resolves_asset_refs(admin_client, asset_tmpdir):
    course = admin_client.post("/api/courses", json={"slug": "qmd", "name": "Q", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": ("chart.png", io.BytesIO(b"png"), "image/png")},
    )
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={
        "title": "Q", "type": "quiz", "content_md": None,
    }).json()
    q = admin_client.post(f"/api/items/{item['id']}/questions", json={
        "type": "single_choice",
        "text_md": "What is shown? ![chart](chart.png)",
        "explanation_md": "See ![chart](chart.png) again",
    }).json()
    assert f'/assets/{version["id"]}/chart.png' in q["text_html"]
    assert f'/assets/{version["id"]}/chart.png' in q["explanation_html"]


def test_question_save_rejects_missing_asset(admin_client, asset_tmpdir):
    course = admin_client.post("/api/courses", json={"slug": "qmd2", "name": "Q", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={
        "title": "Q", "type": "quiz", "content_md": None,
    }).json()
    response = admin_client.post(f"/api/items/{item['id']}/questions", json={
        "type": "single_choice",
        "text_md": "Use ![missing](nope.png) here",
    })
    assert response.status_code == 422
    assert "nope.png" in response.json()["detail"]


def test_version_info_resolves_asset_refs(admin_client, asset_tmpdir):
    """info_md on a version resolves asset references too. Since info_md
    needs an asset to validate, the version is created empty, an asset is
    uploaded, then info_md is set via patch... but there's no PATCH endpoint
    yet for info_md. Cover at create-time using copy_assets_from."""
    course = admin_client.post("/api/courses", json={"slug": "vimg", "name": "V", "description": ""}).json()
    v1 = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    admin_client.post(
        f"/api/versions/{v1['id']}/assets",
        files={"file": ("logo.png", io.BytesIO(b"png"), "image/png")},
    )
    # A new version copies the assets, then references one in its info_md
    v2 = admin_client.post(
        f"/api/courses/{course['id']}/versions",
        json={"label": "L",
            "info_md": "Welcome ![logo](logo.png)",
            "copy_assets_from": v1["id"],
        },
    ).json()
    assert f'/assets/{v2["id"]}/logo.png' in v2["info_html"]


def test_version_info_rejects_missing_asset(admin_client, asset_tmpdir):
    course = admin_client.post("/api/courses", json={"slug": "vimg2", "name": "V", "description": ""}).json()
    response = admin_client.post(
        f"/api/courses/{course['id']}/versions",
        json={"label": "L", "info_md": "Use ![x](nope.png)"},
    )
    assert response.status_code == 422
    assert "nope.png" in response.json()["detail"]


def test_version_copy_fails_if_source_file_missing(admin_client, asset_tmpdir):
    """If source DB rows reference files missing on disk, copy must fail
    rather than silently create dangling registry rows in the new version.
    """
    import os
    course = admin_client.post("/api/courses", json={"slug": "miss", "name": "M", "description": ""}).json()
    v1 = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    admin_client.post(
        f"/api/versions/{v1['id']}/assets",
        files={"file": ("a.png", io.BytesIO(b"data"), "image/png")},
    )
    # Simulate disk-only loss: remove the source file but keep the DB row
    os.remove(asset_tmpdir / "courses" / str(v1["id"]) / "a.png")

    response = admin_client.post(
        f"/api/courses/{course['id']}/versions",
        json={"label": "L", "info_md": "", "copy_assets_from": v1["id"]},
    )
    assert response.status_code == 500
    assert "missing" in response.json()["detail"].lower()


# Polish 3 D84, C12: the browser shows a PDF or an image in the tab; every
# other type downloads. Both file endpoints send nosniff.
_INLINE_CASES = [
    ("doc.pdf", b"%PDF-1.4\n", "application/pdf"),
    ("pic.png", b"png-bytes", "image/png"),
    ("pic.jpg", b"jpeg-bytes", "image/jpeg"),
    ("pic.gif", b"gif-bytes", "image/gif"),
]


def _upload_course_file(admin_client, version, name, content, mime):
    r = admin_client.post(
        f"/api/versions/{version['id']}/assets",
        files={"file": (name, io.BytesIO(content), mime)},
    )
    assert r.status_code == 201, r.text
    return r.json()


@pytest.mark.parametrize("name,content,mime", _INLINE_CASES)
def test_inline_types_are_inline(admin_client, asset_tmpdir, name, content, mime):
    _, version = _create_published_version(admin_client)
    _upload_course_file(admin_client, version, name, content, mime)
    response = admin_client.get(f"/assets/{version['id']}/{name}")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith(mime)
    disposition = response.headers["content-disposition"]
    assert disposition.startswith("inline;")
    assert f'filename="{name}"' in disposition


# A guard: green before Task 9 too (attachment was the default); pins that
# only the four inline types change.
@pytest.mark.parametrize("name,content,mime", [
    ("data.csv", b"a,b\n1,2\n", "text/csv"),
    ("app.js", b"console.log(1)", "text/javascript"),
])
def test_csv_and_js_download(admin_client, asset_tmpdir, name, content, mime):
    _, version = _create_published_version(admin_client)
    _upload_course_file(admin_client, version, name, content, mime)
    response = admin_client.get(f"/assets/{version['id']}/{name}")
    assert response.status_code == 200
    assert response.headers["content-disposition"].startswith("attachment;")


def test_pdf_with_uppercase_extension_is_inline(admin_client, asset_tmpdir):
    _, version = _create_published_version(admin_client)
    asset = _upload_course_file(admin_client, version, "Notes.PDF", b"%PDF-1.4\n", "application/pdf")
    assert asset["filename"] == "notes.pdf"
    response = admin_client.get(f"/assets/{version['id']}/notes.pdf")
    assert response.status_code == 200
    assert response.headers["content-disposition"].startswith("inline;")


def test_asset_file_response_has_nosniff(admin_client, asset_tmpdir):
    _, version = _create_published_version(admin_client)
    _upload_course_file(admin_client, version, "data.csv", b"a,b\n", "text/csv")
    _upload_course_file(admin_client, version, "pic.png", b"png-bytes", "image/png")
    for name in ("data.csv", "pic.png"):
        response = admin_client.get(f"/assets/{version['id']}/{name}")
        assert response.status_code == 200
        assert response.headers["x-content-type-options"] == "nosniff"


def _after_upload_commit(sql, version_id, written):
    """Run sql in a second session right after the commit that follows the file write."""
    from sqlalchemy import event, text
    from sqlalchemy.orm import Session
    from mathion.database import SessionLocal
    fired = []

    def run(session):
        if fired or not written.exists():
            return
        fired.append(True)
        with SessionLocal() as s:
            s.execute(text(sql), {"id": version_id})
            s.commit()

    event.listen(Session, "after_commit", run)
    return lambda: event.remove(Session, "after_commit", run)


def test_upload_into_a_version_deleted_meanwhile_leaves_no_folder(admin_client, asset_tmpdir):
    _course, version = _create_published_version(admin_client)
    folder = asset_tmpdir / "courses" / str(version["id"])
    stop = _after_upload_commit("DELETE FROM course_versions WHERE id = :id", version["id"], folder / "a.png")
    try:
        response = admin_client.post(
            f"/api/versions/{version['id']}/assets",
            files={"file": ("a.png", io.BytesIO(b"x"), "image/png")},
        )
    finally:
        stop()
    assert (response.status_code, response.json()["detail"]) == (404, "CourseVersion not found")
    assert not folder.exists()


def test_upload_into_a_version_deleted_before_the_insert_is_404(admin_client, monkeypatch):
    from mathion.api import assets as assets_api
    from mathion.database import SessionLocal
    from mathion.models import CourseVersion
    _course, version = _create_published_version(admin_client)
    real_load = assets_api.load_site

    def load_after_delete(db):
        with SessionLocal() as s:
            s.delete(s.get(CourseVersion, version["id"]))
            s.commit()
        return real_load(db)

    monkeypatch.setattr(assets_api, "load_site", load_after_delete)
    response = admin_client.post(f"/api/versions/{version['id']}/assets",
                                 files={"file": ("a.png", io.BytesIO(b"x"), "image/png")})
    assert (response.status_code, response.json()["detail"]) == (404, "CourseVersion not found")


def test_upload_whose_asset_row_is_deleted_meanwhile_is_404(admin_client, asset_tmpdir):
    _course, version = _create_published_version(admin_client)
    written = asset_tmpdir / "courses" / str(version["id"]) / "a.png"
    stop = _after_upload_commit("DELETE FROM assets WHERE version_id = :id", version["id"], written)
    try:
        response = admin_client.post(f"/api/versions/{version['id']}/assets",
                                     files={"file": ("a.png", io.BytesIO(b"x"), "image/png")})
    finally:
        stop()
    assert (response.status_code, response.json()["detail"]) == (404, "Asset not found")


def test_version_delete_waits_for_the_upload(admin_client, asset_tmpdir, monkeypatch):
    import os
    from sqlalchemy import text
    from sqlalchemy.exc import OperationalError
    from mathion.database import SessionLocal
    _course, version = _create_published_version(admin_client)
    outcome = []
    real_replace = os.replace

    def replace(src, dst):
        with SessionLocal() as s:
            s.execute(text("SET LOCAL lock_timeout = '200ms'"))
            try:
                s.execute(text("DELETE FROM course_versions WHERE id = :id"), {"id": version["id"]})
                outcome.append("deleted")
            except OperationalError:
                outcome.append("waited")
            s.rollback()
        real_replace(src, dst)

    monkeypatch.setattr(os, "replace", replace)
    r = admin_client.post(f"/api/versions/{version['id']}/assets",
                          files={"file": ("a.png", io.BytesIO(b"x"), "image/png")})
    assert outcome == ["waited"] and r.status_code == 201


# ----- beta gate Task 2: the file is on disk before its row is committed -----


def _draft(admin_client, slug):
    course = admin_client.post("/api/courses", json={"slug": slug, "name": "M", "description": ""}).json()
    return admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()


def _upload(admin_client, version, name="pic.png"):
    return admin_client.post(f"/api/versions/{version['id']}/assets",
                             files={"file": (name, io.BytesIO(b"png"), "image/png")})


def test_upload_row_invisible_until_file_written(admin_client, asset_tmpdir, monkeypatch):
    import os
    from sqlalchemy import func, select
    from mathion.database import SessionLocal
    from mathion.models import Asset
    version = _draft(admin_client, "up-order")
    seen = []
    real_replace = os.replace

    def replace(src, dst):
        with SessionLocal() as s:
            seen.append(s.scalar(select(func.count(Asset.id)).where(Asset.version_id == version["id"])))
        real_replace(src, dst)

    monkeypatch.setattr(os, "replace", replace)
    assert _upload(admin_client, version).status_code == 201
    assert seen == [0]


def test_upload_disk_failure_leaves_no_row_and_no_file(admin_client, asset_tmpdir, db, monkeypatch):
    import os
    from sqlalchemy import select
    from mathion.models import Asset
    version = _draft(admin_client, "up-fail")

    def replace(src, dst):
        raise OSError("disk full")

    monkeypatch.setattr(os, "replace", replace)
    r = _upload(admin_client, version)
    assert r.status_code == 500 and r.json()["detail"] == "Failed to write asset to disk"
    db.expire_all()
    assert db.scalars(select(Asset).where(Asset.version_id == version["id"])).all() == []
    folder = asset_tmpdir / "courses" / str(version["id"])
    left = [p.name for p in folder.iterdir()] if folder.exists() else []
    assert left == []


def test_upload_duplicate_name_still_409(admin_client, asset_tmpdir):
    version = _draft(admin_client, "up-dup")
    assert _upload(admin_client, version).status_code == 201
    r = _upload(admin_client, version)
    assert r.status_code == 409 and "already exists" in r.json()["detail"]


def test_upload_notebook_downloads_as_attachment(admin_client, asset_tmpdir):
    _, version = _create_published_version(admin_client)
    nb = b'{"cells": [], "nbformat": 4}'
    r = admin_client.post(f"/api/versions/{version['id']}/assets",
                          files={"file": ("Lab 1.IPYNB", io.BytesIO(nb), "application/octet-stream")})
    assert r.status_code == 201, r.text
    assert r.json()["filename"] == "lab-1.ipynb"
    assert r.json()["mime_type"] == "application/x-ipynb+json"
    got = admin_client.get(f"/assets/{version['id']}/lab-1.ipynb")
    assert got.status_code == 200 and got.content == nb
    assert got.headers["content-disposition"].startswith("attachment")
    assert got.headers["x-content-type-options"] == "nosniff"
