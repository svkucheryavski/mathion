"""Teacher views list mini-projects of published blocks only (Codex I3, owner 2026-12-08)."""
from sqlalchemy import select

from mathion.models import Block, MiniProject, Run
from tests.conftest import FAR_DEADLINE_ISO, NEAR_DEADLINE_ISO
from tests.test_run_assets import _client_for


def _world(admin_client, db, seed_run_with_groups):
    """One mini-project on the published block; one, from old data, on a block no longer published."""
    run, _, _ = seed_run_with_groups()
    rid = run["id"]
    vid = db.get(Run, rid).version_id
    b1 = db.scalars(select(Block).where(Block.version_id == vid).order_by(Block.order)).first()
    shown = admin_client.post(f"/api/runs/{rid}/mini-projects", json={
        "block_id": b1.id, "assignment_md": "x",
        "hard_deadline": NEAR_DEADLINE_ISO, "resubmission_deadline": FAR_DEADLINE_ISO}).json()["id"]
    b2 = Block(version_id=vid, title="Hidden", slug="hidden", order=2)
    db.add(b2)
    db.flush()
    hidden = MiniProject(run_id=rid, block_id=b2.id, assignment_md="y", assignment_html="", is_published=True)
    db.add(hidden)
    db.commit()
    return rid, shown, hidden.id


def _hidden_block(db, mp_id):
    return db.get(Block, db.get(MiniProject, mp_id).block_id)


def test_mini_projects_tab_lists_published_blocks_only(admin_client, db, seed_run_with_groups):
    rid, shown, hidden = _world(admin_client, db, seed_run_with_groups)
    for client in (_client_for(db, "teach@example.com"), admin_client):
        r = client.get(f"/api/runs/{rid}/mini-projects")
        assert r.status_code == 200, r.text
        assert [m["id"] for m in r.json()] == [shown]


def test_dashboard_lists_published_blocks_only(admin_client, db, seed_run_with_groups):
    rid, shown, hidden = _world(admin_client, db, seed_run_with_groups)
    for client in (_client_for(db, "teach@example.com"), admin_client):
        r = client.get(f"/api/runs/{rid}/dashboard/mini-projects")
        assert r.status_code == 200, r.text
        assert [m["id"] for m in r.json()["mini_projects"]] == [shown]


def test_hidden_mini_project_still_opens_by_id(admin_client, db, seed_run_with_groups):
    rid, shown, hidden = _world(admin_client, db, seed_run_with_groups)
    r = _client_for(db, "teach@example.com").get(f"/api/mini-projects/{hidden}")
    assert r.status_code == 200 and r.json()["id"] == hidden


def test_listed_again_once_its_block_is_published(admin_client, db, seed_run_with_groups):
    rid, shown, hidden = _world(admin_client, db, seed_run_with_groups)
    _hidden_block(db, hidden).published_at = db.get(Block, db.get(MiniProject, shown).block_id).published_at
    db.commit()
    teach = _client_for(db, "teach@example.com")
    assert sorted(m["id"] for m in teach.get(f"/api/runs/{rid}/mini-projects").json()) == [shown, hidden]
    listed = teach.get(f"/api/runs/{rid}/dashboard/mini-projects").json()["mini_projects"]
    assert sorted(m["id"] for m in listed) == [shown, hidden]


def test_publish_refused_on_an_unpublished_block(admin_client, db, seed_run_with_groups):
    from mathion.api.mini_projects import MP_NEEDS_PUBLISHED
    rid, shown, hidden = _world(admin_client, db, seed_run_with_groups)
    mp, ok = db.get(MiniProject, hidden), db.get(MiniProject, shown)
    mp.is_published = False
    mp.hard_deadline, mp.resubmission_deadline = ok.hard_deadline, ok.resubmission_deadline
    db.commit()
    r = _client_for(db, "teach@example.com").post(f"/api/mini-projects/{hidden}/publish")
    assert (r.status_code, r.json()) == (409, {"detail": MP_NEEDS_PUBLISHED})
    db.rollback()
    assert db.get(MiniProject, hidden).is_published is False
