"""Students get only the run files a mini-project they see uses (Codex I2, owner 2026-12-08)."""
import io

from sqlalchemy import select

from mathion.models import Block, MiniProject, Run, RunAsset, RunAssetReference
from tests.conftest import FAR_DEADLINE_ISO, NEAR_DEADLINE_ISO
from tests.test_run_assets import _client_for

NOT_FOUND = (404, {"detail": "Asset not found"})


def _upload(admin_client, run_id, name):
    r = admin_client.post(f"/api/runs/{run_id}/assets", files={"file": (name, io.BytesIO(b"data"), "text/csv")})
    assert r.status_code == 201, r.text


def _mp(admin_client, run_id, block_id, md, publish):
    r = admin_client.post(f"/api/runs/{run_id}/mini-projects", json={
        "block_id": block_id, "assignment_md": md,
        "hard_deadline": NEAR_DEADLINE_ISO, "resubmission_deadline": FAR_DEADLINE_ISO})
    assert r.status_code == 201, r.text
    if publish:
        assert admin_client.post(f"/api/mini-projects/{r.json()['id']}/publish").status_code == 200
    return r.json()["id"]


def _get(client, run_id, name):
    r = client.get(f"/api/runs/{run_id}/assets/{name}")
    return r.status_code, (r.json() if r.status_code != 200 else None)


def _world(admin_client, db, seed_run_with_groups):
    """shown.csv: published mini-project; draft.csv: unpublished one; hidden.csv: one on an unpublished block."""
    run, _, _ = seed_run_with_groups()
    rid = run["id"]
    for name in ("shown.csv", "draft.csv", "hidden.csv", "unused.csv"):
        _upload(admin_client, rid, name)
    vid = db.get(Run, rid).version_id
    b1 = db.scalars(select(Block).where(Block.version_id == vid)).first()
    _mp(admin_client, rid, b1.id, "[data](shown.csv)", publish=True)
    b2 = Block(version_id=vid, title="B2", slug="b2", order=2, published_at=b1.published_at)
    db.add(b2)
    db.commit()
    _mp(admin_client, rid, b2.id, "[data](draft.csv)", publish=False)
    # Old data only: a published mini-project on a block that is no longer published.
    b3 = Block(version_id=vid, title="B3", slug="b3", order=3)
    db.add(b3)
    db.flush()
    mp3 = MiniProject(run_id=rid, block_id=b3.id, assignment_md="[d](hidden.csv)", assignment_html="",
                      is_published=True)
    db.add(mp3)
    db.flush()
    hidden = db.scalar(select(RunAsset.id).where(RunAsset.run_id == rid, RunAsset.filename == "hidden.csv"))
    db.add(RunAssetReference(run_asset_id=hidden, mini_project_id=mp3.id))
    db.commit()
    return rid


def test_student_gets_files_of_visible_mini_projects_only(admin_client, db, seed_run_with_groups):
    rid = _world(admin_client, db, seed_run_with_groups)
    alice = _client_for(db, "alice@example.com")
    assert _get(alice, rid, "shown.csv")[0] == 200
    assert _get(alice, rid, "draft.csv") == NOT_FOUND
    assert _get(alice, rid, "hidden.csv") == NOT_FOUND
    assert _get(alice, rid, "unused.csv") == NOT_FOUND


def test_teacher_and_admin_get_every_run_file(admin_client, db, seed_run_with_groups):
    rid = _world(admin_client, db, seed_run_with_groups)
    teach = _client_for(db, "teach@example.com")
    for client in (teach, admin_client):
        assert [_get(client, rid, n)[0] for n in ("shown.csv", "draft.csv", "hidden.csv", "unused.csv")] == [200] * 4


def test_file_shown_after_publish(admin_client, db, seed_run_with_groups):
    rid = _world(admin_client, db, seed_run_with_groups)
    mp = db.scalar(select(MiniProject.id).where(MiniProject.run_id == rid, MiniProject.is_published.is_(False)))
    alice = _client_for(db, "alice@example.com")
    assert _get(alice, rid, "draft.csv") == NOT_FOUND
    assert admin_client.post(f"/api/mini-projects/{mp}/publish").status_code == 200
    assert _get(alice, rid, "draft.csv")[0] == 200


def _visible_mp(admin_client, db, rid, md):
    vid = db.get(Run, rid).version_id
    b1 = db.scalars(select(Block).where(Block.version_id == vid)).first()
    return _mp(admin_client, rid, b1.id, md, publish=True)


def test_full_address_link_served(admin_client, db, seed_run_with_groups):
    run, _, _ = seed_run_with_groups()
    rid = run["id"]
    _upload(admin_client, rid, "d.csv")
    _visible_mp(admin_client, db, rid, f"[data](https://mathion.example/api/runs/{rid}/assets/d.csv)")
    assert _get(_client_for(db, "alice@example.com"), rid, "d.csv")[0] == 200


def test_old_text_without_a_reference_served(admin_client, db, seed_run_with_groups):
    run, _, _ = seed_run_with_groups()
    rid = run["id"]
    _upload(admin_client, rid, "d.csv")
    mp = _visible_mp(admin_client, db, rid, "[data](d.csv)")
    db.execute(RunAssetReference.__table__.delete().where(RunAssetReference.mini_project_id == mp))
    db.commit()                                         # data from before upload re-linked a file
    assert _get(_client_for(db, "alice@example.com"), rid, "d.csv")[0] == 200


def test_link_removed_from_the_text_refused(admin_client, db, seed_run_with_groups):
    run, _, _ = seed_run_with_groups()
    rid = run["id"]
    _upload(admin_client, rid, "d.csv")
    mp = _visible_mp(admin_client, db, rid, "[data](d.csv)")
    alice = _client_for(db, "alice@example.com")
    assert _get(alice, rid, "d.csv")[0] == 200
    assert admin_client.patch(f"/api/mini-projects/{mp}", json={"assignment_md": "No file."}).status_code == 200
    assert _get(alice, rid, "d.csv") == NOT_FOUND


def test_file_uploaded_again_after_the_text_named_it(admin_client, db, seed_run_with_groups):
    run, _, _ = seed_run_with_groups()
    rid = run["id"]
    _upload(admin_client, rid, "d.csv")
    _visible_mp(admin_client, db, rid, "[data](d.csv)")
    aid = db.scalar(select(RunAsset.id).where(RunAsset.run_id == rid, RunAsset.filename == "d.csv"))
    assert admin_client.delete(f"/api/runs/{rid}/assets/{aid}", params={"force": "true"}).status_code == 204
    _upload(admin_client, rid, "d.csv")
    assert _get(_client_for(db, "alice@example.com"), rid, "d.csv")[0] == 200


def test_another_runs_mini_project_does_not_count(admin_client, db, seed_run_with_groups):
    from datetime import date
    run, _, _ = seed_run_with_groups()
    rid = run["id"]
    _upload(admin_client, rid, "d.csv")
    vid = db.get(Run, rid).version_id
    b1 = db.scalars(select(Block).where(Block.version_id == vid)).first()
    other = Run(version_id=vid, title="Other", start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
                is_published=True)
    db.add(other)
    db.flush()
    db.add(MiniProject(run_id=other.id, block_id=b1.id, assignment_md="[d](d.csv)", assignment_html="",
                       is_published=True))
    db.commit()
    assert _get(_client_for(db, "alice@example.com"), rid, "d.csv") == NOT_FOUND
