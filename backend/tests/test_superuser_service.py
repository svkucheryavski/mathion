import logging
import re
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select

from mathion.auth import hash_token, verify_pin
from mathion.models_auth import RateLimitEntry, SuperuserPanelToken, User
from mathion.superuser import service as panel_service


def _token_count(db):
    return db.scalar(select(func.count()).select_from(SuperuserPanelToken))


def test_mint_stores_only_hash(db):
    raw = panel_service.mint(db)
    row = db.execute(select(SuperuserPanelToken)).scalar_one()
    assert row.token_hash != raw
    assert row.token_hash == hash_token(raw)
    assert len(row.token_hash) == 64


def test_validate_accepts_fresh_token(db):
    raw = panel_service.mint(db)
    row = panel_service.validate(db, raw)
    assert row.token_hash == hash_token(raw)


def test_validate_rejects_absent_token(db):
    with pytest.raises(HTTPException) as exc:
        panel_service.validate(db, "nope")
    assert exc.value.status_code == 404


def test_mint_replaces_previous_token(db):
    old = panel_service.mint(db)
    new = panel_service.mint(db)
    assert _token_count(db) == 1
    with pytest.raises(HTTPException) as exc:
        panel_service.validate(db, old)
    assert exc.value.status_code == 404
    assert panel_service.validate(db, new).token_hash == hash_token(new)


def test_validate_expires_and_deletes_stale_token(db):
    raw = panel_service.mint(db)
    row = db.execute(select(SuperuserPanelToken)).scalar_one()
    row.last_active_at = datetime.now(timezone.utc) - timedelta(minutes=31)
    db.commit()
    with pytest.raises(HTTPException) as exc:
        panel_service.validate(db, raw)
    assert exc.value.status_code == 404
    assert _token_count(db) == 0


def test_validate_bump_is_throttled(db):
    raw = panel_service.mint(db)
    row = db.execute(select(SuperuserPanelToken)).scalar_one()
    # 10 min ago -> inside window, older than the 5-min throttle -> first validate bumps.
    row.last_active_at = datetime.now(timezone.utc) - timedelta(minutes=10)
    db.commit()
    panel_service.validate(db, raw)
    db.refresh(row)
    bumped = row.last_active_at
    # Second validate within the throttle window -> no re-write.
    panel_service.validate(db, raw)
    db.refresh(row)
    assert row.last_active_at == bumped


def test_destroy_active_removes_token(db):
    panel_service.mint(db)
    panel_service.destroy_active(db)
    assert _token_count(db) == 0


def test_bootstrap_pin_skips_request_limit_and_clears_failures(db):
    # D12: with email off, `mathion pin` is always a way back in.
    db.add(User(email="su@example.com", is_superuser=True))
    for _ in range(5):
        db.add(RateLimitEntry(key="pin_request:su@example.com"))
        db.add(RateLimitEntry(key="pin_failure:su@example.com"))
    db.add(RateLimitEntry(key="pin_failure:other@example.com"))
    db.commit()
    result = panel_service.issue_bootstrap_pin(db, "su@example.com")
    assert isinstance(result, panel_service.PinIssued)
    assert result.minutes == 10
    keys = db.scalars(select(RateLimitEntry.key)).all()
    assert "pin_failure:su@example.com" not in keys
    assert keys.count("pin_request:su@example.com") == 5  # the operator's PIN isn't counted
    assert "pin_failure:other@example.com" in keys       # only this email's tries
    assert verify_pin(db, "su@example.com", result.pin, 1) is not None


# --- The server log says why a panel link stopped working (never the link itself) ---

def _panel_lines(caplog) -> list[str]:
    records = [r for r in caplog.records if r.name == "uvicorn.error" and "panel link" in r.getMessage()]
    assert all(r.levelno == logging.INFO for r in records)
    return [r.getMessage() for r in records]


def _no_secret(caplog, raw: str) -> None:
    # The whole captured log, not just the panel lines.
    assert raw not in caplog.text and hash_token(raw) not in caplog.text


def test_expired_link_logs_its_age_and_idle_time(db, caplog):
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    raw = panel_service.mint(db)
    row = db.execute(select(SuperuserPanelToken)).scalar_one()
    row.created_at = datetime.now(timezone.utc) - timedelta(minutes=40)
    row.last_active_at = datetime.now(timezone.utc) - timedelta(minutes=31)
    db.commit()
    with pytest.raises(HTTPException):
        panel_service.validate(db, raw)
    lines = _panel_lines(caplog)
    assert len(lines) == 1
    assert re.fullmatch(r"Superuser panel link expired: made 24\d\d s ago, idle 18[6-9]\d s "
                        r"\(limit 1800 s\); it is removed\.", lines[0]), lines[0]
    _no_secret(caplog, raw)


def test_unknown_link_is_logged(db, caplog):
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    raw = panel_service.mint(db)
    with pytest.raises(HTTPException):
        panel_service.validate(db, raw + "x")
    assert _panel_lines(caplog) == [
        "Superuser panel link not found: unknown, replaced by a newer link, or already removed."]
    _no_secret(caplog, raw + "x")


def test_fresh_link_logs_nothing(db, caplog):
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    raw = panel_service.mint(db)
    panel_service.validate(db, raw)
    assert _panel_lines(caplog) == []
    _no_secret(caplog, raw)


def test_sign_out_closing_the_link_is_logged_once(db, caplog):
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    raw = panel_service.mint(db)
    panel_service.destroy_active(db)
    assert _panel_lines(caplog) == ["Superuser panel link closed by a superuser sign-out."]
    _no_secret(caplog, raw)
    caplog.clear()
    panel_service.destroy_active(db)
    assert _panel_lines(caplog) == []
