"""The site's time zone: a site that updates starts with none."""
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import text

from mathion.database import engine
from mathion.site_settings import get_row, load

BEFORE = "b4d8f2a6c1e9"


def test_an_updated_site_has_no_zone_and_keeps_the_rest(db):
    get_row(db).max_file_mb = 33
    db.commit()
    db.close()
    cfg = Config(str(Path(__file__).resolve().parent.parent / "alembic.ini"))
    command.downgrade(cfg, BEFORE)
    try:
        with engine.connect() as conn:
            assert "time_zone" not in conn.execute(text("SELECT * FROM site_settings")).keys()
    finally:
        command.upgrade(cfg, "head")
    assert (load(db).time_zone, load(db).max_file_mb) == ("", 33)
