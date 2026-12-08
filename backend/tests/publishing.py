"""Test helpers for publishing by block."""
from datetime import datetime, timezone

from sqlalchemy import update

from mathion.models import Block, CourseVersion


def mark_published(db, version: CourseVersion) -> None:
    """Stamp every block of a version set to published directly, as publishing them would."""
    at = version.published_at or datetime.now(timezone.utc)
    db.execute(update(Block).where(Block.version_id == version.id).values(published_at=at))
    db.commit()


ALREADY = "This block is already published."


def publish_all(client, version_id: int, *, expect_ok: bool = True):
    """Publish every unpublished block in order; the last answer, or the first refusal.
    A refusal fails the test unless the caller expects one (expect_ok=False)."""
    listed = client.get(f"/api/versions/{version_id}/blocks")
    assert listed.status_code == 200, listed.text
    blocks = listed.json()
    assert blocks, "publish_all needs a version with at least one block"
    last = None
    for block in blocks:
        r = client.post(f"/api/blocks/{block['id']}/publish")
        if r.status_code == 409 and r.json().get("detail") == ALREADY:
            continue
        if r.status_code != 200:
            assert not expect_ok, r.text
            return r
        last = r
    return last if last is not None else r            # all published already: the 409


def add_block(client, version_id: int, title: str = "B") -> int:
    """A publishable block: one sequence with one page."""
    b = client.post(f"/api/versions/{version_id}/blocks", json={"title": title, "info": ""}).json()["id"]
    s = client.post(f"/api/blocks/{b}/sequences", json={"title": "S"}).json()["id"]
    client.post(f"/api/sequences/{s}/items", json={"title": "P", "type": "static_page", "content_md": "x"})
    return b
