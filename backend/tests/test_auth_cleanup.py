from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from sqlalchemy import select

from mathion.models_auth import LoginPIN, RateLimitEntry, Session, User


def _user(db):
    u = User(email="clean@example.com")
    db.add(u); db.commit()
    return u


def test_expired_rows_go_and_live_ones_stay(db):
    from mathion.auth_cleanup import delete_expired
    now = datetime.now(timezone.utc)
    u = _user(db)
    db.add_all([
        Session(user_id=u.id, token_hash="old-session", expires_at=now - timedelta(days=8, seconds=1),
                last_active_at=now - timedelta(days=9)),
        Session(user_id=u.id, token_hash="recent-session", expires_at=now - timedelta(days=7)),
        # Valid but idle for nine days: still kept.
        Session(user_id=u.id, token_hash="live-session", expires_at=now + timedelta(days=1),
                last_active_at=now - timedelta(days=9)),
        LoginPIN(user_id=u.id, pin_hash="old-pin", expires_at=now - timedelta(minutes=6), is_used=False),
        LoginPIN(user_id=u.id, pin_hash="just-expired-pin", expires_at=now - timedelta(minutes=1), is_used=False),
        LoginPIN(user_id=u.id, pin_hash="used-live-pin", expires_at=now + timedelta(minutes=5), is_used=True),
        LoginPIN(user_id=u.id, pin_hash="live-pin", expires_at=now + timedelta(minutes=5), is_used=False),
        RateLimitEntry(key="25h", created_at=now - timedelta(hours=25)),
        RateLimitEntry(key="23h", created_at=now - timedelta(hours=23)),
        RateLimitEntry(key="30min", created_at=now - timedelta(minutes=30)),
    ])
    db.commit()
    assert delete_expired(db, now) == (1, 1, 1)
    db.rollback()
    from mathion.database import SessionLocal
    with SessionLocal() as fresh:  # saved, not only flushed
        assert sorted(fresh.scalars(select(Session.token_hash)).all()) == ["live-session", "recent-session"]
        assert sorted(fresh.scalars(select(LoginPIN.pin_hash)).all()) == [
            "just-expired-pin", "live-pin", "used-live-pin"]
        assert sorted(fresh.scalars(select(RateLimitEntry.key)).all()) == ["23h", "30min"]


def test_the_dashboard_still_counts_a_week_of_expired_sign_ins(db):
    from mathion.api.superuser import _count_active_since
    from mathion.auth_cleanup import delete_expired
    now = datetime.now(timezone.utc)
    u = _user(db)
    edge = now - timedelta(days=7) + timedelta(minutes=1)
    db.add(Session(user_id=u.id, token_hash="one-day-sign-in", expires_at=edge, last_active_at=edge))
    db.commit()
    delete_expired(db, now)
    assert _count_active_since(db, now - timedelta(days=7)) == 1


def test_a_long_expired_sign_in_active_this_week_stays(db):
    from mathion.auth_cleanup import delete_expired
    now = datetime.now(timezone.utc)
    u = _user(db)
    db.add(Session(user_id=u.id, token_hash="odd", expires_at=now - timedelta(days=30),
                   last_active_at=now - timedelta(days=1)))
    db.commit()
    assert delete_expired(db, now) == (0, 0, 0)


def test_a_row_another_request_holds_is_skipped_not_waited_for(db):
    from sqlalchemy import text
    from mathion.auth_cleanup import delete_expired
    from mathion.database import SessionLocal
    now = datetime.now(timezone.utc)
    u = _user(db)
    old = now - timedelta(days=9)
    held = Session(user_id=u.id, token_hash="held", expires_at=old, last_active_at=old)
    free = Session(user_id=u.id, token_hash="free", expires_at=old, last_active_at=old)
    pin = LoginPIN(user_id=u.id, pin_hash="held-pin", expires_at=now - timedelta(days=9), is_used=False)
    db.add_all([held, free, pin]); db.commit()
    held_id, pin_id = held.id, pin.id
    with SessionLocal() as other:
        # As the Users page's email change does: rows locked in its own transaction.
        other.execute(select(Session).where(Session.id == held_id).with_for_update())
        other.execute(select(LoginPIN).where(LoginPIN.id == pin_id).with_for_update())
        db.execute(text("SET LOCAL lock_timeout = '1s'"))  # ends with the cleanup's commit
        assert delete_expired(db, now) == (1, 0, 0)
        other.rollback()
    with SessionLocal() as fresh:
        assert fresh.scalars(select(Session.token_hash)).all() == ["held"]


def test_nothing_to_delete(db):
    from mathion.auth_cleanup import delete_expired
    assert delete_expired(db, datetime.now(timezone.utc)) == (0, 0, 0)


def test_runs_at_start_then_once_an_hour(monkeypatch):
    from mathion import auth_cleanup
    runs = []
    monkeypatch.setattr(auth_cleanup, "_delete_in_new_session", lambda now: runs.append(now))
    state = SimpleNamespace()
    t0 = datetime(2027, 1, 1, 12, 0, tzinfo=timezone.utc)
    auth_cleanup.cleanup_if_due(state, t0)
    auth_cleanup.cleanup_if_due(state, t0 + timedelta(minutes=59))
    auth_cleanup.cleanup_if_due(state, t0 + timedelta(minutes=60))
    assert runs == [t0, t0 + timedelta(minutes=60)]


def test_a_failed_cleanup_is_logged_and_tried_next_hour(monkeypatch, caplog):
    from mathion import auth_cleanup
    calls = []

    def boom(now):
        calls.append(now)
        raise RuntimeError("database down")

    monkeypatch.setattr(auth_cleanup, "_delete_in_new_session", boom)
    state = SimpleNamespace()
    t0 = datetime(2027, 1, 1, 12, 0, tzinfo=timezone.utc)
    auth_cleanup.cleanup_if_due(state, t0)
    auth_cleanup.cleanup_if_due(state, t0 + timedelta(minutes=1))
    auth_cleanup.cleanup_if_due(state, t0 + timedelta(minutes=61))
    assert len(calls) == 2
    assert "cleanup of expired sign-ins failed" in caplog.text


def test_no_cleanup_once_shutdown_is_asked(monkeypatch):
    import asyncio
    from mathion import auth_cleanup
    from mathion.notifications import dispatcher
    state = SimpleNamespace()
    app = SimpleNamespace(state=state)
    seen = []

    def one_tick(st, now):
        seen.append("tick")
        st.shutdown.set()
        return 0

    monkeypatch.setattr(dispatcher, "_tick_once", one_tick)
    monkeypatch.setattr(auth_cleanup, "cleanup_if_due", lambda st, now: seen.append(st))

    async def go():
        state.shutdown = asyncio.Event()
        await dispatcher.run_forever(app)

    asyncio.run(go())
    assert seen == ["tick"]


def test_the_loop_runs_the_cleanup_between_ticks(monkeypatch):
    import asyncio
    from mathion import auth_cleanup, deadline_emails
    from mathion.notifications import dispatcher
    state = SimpleNamespace()
    app = SimpleNamespace(state=state)
    seen = []
    monkeypatch.setattr(dispatcher, "TICK_SLEEP_SECONDS", 0)

    def tick(st, now):
        seen.append("tick")
        if seen.count("tick") == 2:
            st.shutdown.set()
        return 0

    monkeypatch.setattr(dispatcher, "_tick_once", tick)
    monkeypatch.setattr(auth_cleanup, "cleanup_if_due", lambda st, now: seen.append("cleanup"))
    monkeypatch.setattr(deadline_emails, "queue_if_due", lambda st, now: None)

    async def go():
        state.shutdown = asyncio.Event()
        await dispatcher.run_forever(app)

    asyncio.run(go())
    assert seen == ["tick", "cleanup", "tick"]


def test_the_counts_are_logged_where_a_server_shows_them(db, caplog):
    import logging
    from mathion import auth_cleanup
    now = datetime.now(timezone.utc)
    db.add(RateLimitEntry(key="pin_request:x@example.com", created_at=now - timedelta(days=2)))
    db.commit()
    with caplog.at_level(logging.INFO, logger="uvicorn.error"):
        auth_cleanup._delete_in_new_session(now)
    assert [r.name for r in caplog.records if "rate-limit rows" in r.getMessage()] == ["uvicorn.error"]


def test_a_new_pin_leaves_expired_pins_to_the_cleanup(db):
    from mathion.auth import request_pin
    now = datetime.now(timezone.utc)
    u = _user(db)
    old = LoginPIN(user_id=u.id, pin_hash="expired", expires_at=now - timedelta(days=2), is_used=False)
    live = LoginPIN(user_id=u.id, pin_hash="still-live", expires_at=now + timedelta(minutes=5), is_used=False)
    db.add_all([old, live]); db.commit()
    assert request_pin(db, u.email, operator=True)
    db.refresh(old); db.refresh(live)
    assert (old.is_used, live.is_used) == (False, True)


def test_a_cleanup_queued_before_shutdown_does_not_start(monkeypatch):
    import asyncio
    from mathion import auth_cleanup
    from mathion.notifications import dispatcher
    runs = []
    monkeypatch.setattr(auth_cleanup, "cleanup_if_due", lambda st, now: runs.append(now))
    stop = asyncio.Event()
    stop.set()
    dispatcher._cleanup_unless_stopping(SimpleNamespace(), stop)
    assert runs == []
