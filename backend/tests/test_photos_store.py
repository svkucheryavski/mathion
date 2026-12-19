"""Profile photos: upload, remove and send (spec section 8)."""
import asyncio
import threading
from pathlib import Path

import pytest
from fastapi import HTTPException
from sqlalchemy import delete
from starlette.requests import Request

from mathion import http_body
from mathion.api import photos
from mathion.branding import short_hash
from mathion.database import SessionLocal
from mathion.dependencies import locked_account
from mathion.models_auth import Session, User, UserPhoto
from mathion.photo_jpeg import clean_jpeg
from mathion.superuser import service as panel_service

CHROME = (Path(__file__).parent / "fixtures" / "photos" / "chrome-canvas.jpg").read_bytes()
WEBKIT = (Path(__file__).parent / "fixtures" / "photos" / "webkit-canvas.jpg").read_bytes()
OTHER = {"detail": "You are signed in as someone else now.", "error_code": "other_account"}


def _upload(c, for_id, data=CHROME):
    return c.post(f"/api/auth/me/photo?for={for_id}", content=data, headers={"Content-Type": "image/jpeg"})


def _fresh(db, user):
    db.expire_all()
    return db.get(User, user.id)


# --- upload -----------------------------------------------------------------

def test_upload_saves_cleaned_photo(auth_client, db, test_user):
    r = _upload(auth_client, test_user.id, WEBKIT)
    assert r.status_code == 200, r.text
    cleaned, _ = clean_jpeg(WEBKIT)
    user = _fresh(db, test_user)
    assert user.photo_hash == short_hash(cleaned)
    assert db.get(UserPhoto, test_user.id).data == cleaned
    body = r.json()
    assert body["photo"] == f"/api/users/{test_user.id}/photo?v={short_hash(cleaned)}"
    assert {"has_course_admin", "has_run_teacher", "has_main_admin"} <= body.keys()


def test_upload_replaces_photo(auth_client, db, test_user):
    _upload(auth_client, test_user.id, WEBKIT)
    r = _upload(auth_client, test_user.id, CHROME)
    assert r.status_code == 200
    assert db.get(UserPhoto, test_user.id).data == clean_jpeg(CHROME)[0]
    assert db.query(UserPhoto).count() == 1


def test_upload_refuses_non_photo(auth_client, db, test_user):
    r = _upload(auth_client, test_user.id, b"\x89PNG\r\n\x1a\n" + bytes(64))
    assert r.status_code == 422
    assert r.json()["detail"] == "This file isn't a photo the app can use. Choose a JPEG or PNG photo."
    assert _fresh(db, test_user).photo_hash is None
    assert db.get(UserPhoto, test_user.id) is None


def test_upload_too_large(auth_client, db, test_user):
    r = _upload(auth_client, test_user.id, CHROME + bytes(200_000))
    assert r.status_code == 413
    assert r.json()["detail"] == "The photo is too large."
    assert db.get(UserPhoto, test_user.id) is None


def test_upload_for_another_account_refused_before_the_body(auth_client, db, test_user, monkeypatch):
    read = []

    async def spy(*args, **kwargs):
        read.append(1)
        return b""
    monkeypatch.setattr(photos, "capped_body", spy)
    r = _upload(auth_client, test_user.id + 1)
    assert r.status_code == 409
    assert read == []


def test_upload_needs_for(auth_client, db, test_user):
    r = auth_client.post("/api/auth/me/photo", content=CHROME, headers={"Content-Type": "image/jpeg"})
    assert r.status_code == 422
    assert db.get(UserPhoto, test_user.id) is None


def test_upload_for_another_account(auth_client, db, test_user):
    r = _upload(auth_client, test_user.id + 1)
    assert r.status_code == 409
    assert r.json() == OTHER
    assert db.get(UserPhoto, test_user.id) is None


def test_upload_needs_csrf(auth_client, db, test_user):
    r = auth_client.post(f"/api/auth/me/photo?for={test_user.id}", content=CHROME,
                         headers={"Content-Type": "image/jpeg", "X-Requested-With": ""})
    assert r.status_code == 403


def test_upload_signed_out(client):
    assert _upload(client, 1).status_code == 401


def _elsewhere(act):
    """Runs `act` on another connection and commits, as another request would."""
    with SessionLocal() as other:
        act(other)
        other.commit()


def _sign_out(user_id):
    return lambda other: other.execute(delete(Session).where(Session.user_id == user_id))


def _disable(user_id):
    def act(other):
        other.get(User, user_id).is_disabled = True
    return act


def _during_stream(monkeypatch, db, act):
    """Runs `act` elsewhere while the body streams; records whether the request held a transaction."""
    real = photos.capped_body
    held = []

    async def streaming(request, *args, **kwargs):
        held.append(db.in_transaction())
        data = await real(request, *args, **kwargs)
        _elsewhere(act)
        return data
    monkeypatch.setattr(photos, "capped_body", streaming)
    return held


def test_upload_releases_connection_while_streaming(auth_client, db, test_user, monkeypatch):
    held = _during_stream(monkeypatch, db, lambda other: None)
    assert _upload(auth_client, test_user.id).status_code == 200
    assert held == [False]


def test_upload_session_ended_while_streaming(auth_client, db, test_user, monkeypatch):
    _during_stream(monkeypatch, db, _sign_out(test_user.id))
    assert _upload(auth_client, test_user.id).status_code == 401
    assert db.get(UserPhoto, test_user.id) is None


def test_upload_account_disabled_while_streaming(auth_client, db, test_user, monkeypatch):
    _during_stream(monkeypatch, db, _disable(test_user.id))
    assert _upload(auth_client, test_user.id).status_code == 401
    assert db.get(UserPhoto, test_user.id) is None


def _after_session_check(monkeypatch, module, act):
    """Runs `act` elsewhere right after the route's session check passed."""
    real = module.validate_session

    def then_act(session, token):
        user = real(session, token)
        _elsewhere(act)
        return user
    monkeypatch.setattr(module, "validate_session", then_act)


def test_upload_signed_out_after_session_check(auth_client, db, test_user, monkeypatch):
    _after_session_check(monkeypatch, photos, _sign_out(test_user.id))
    assert _upload(auth_client, test_user.id).status_code == 401
    assert db.get(UserPhoto, test_user.id) is None


def test_remove_signed_out_after_session_check(auth_client, db, test_user, monkeypatch):
    from mathion import dependencies
    _upload(auth_client, test_user.id)
    _after_session_check(monkeypatch, dependencies, _sign_out(test_user.id))
    r = auth_client.delete(f"/api/auth/me/photo?for={test_user.id}")
    assert r.status_code == 401
    db.expire_all()
    assert db.get(UserPhoto, test_user.id) is not None


@pytest.mark.parametrize("act", [_sign_out, _disable])
def test_name_refused_when_the_sign_in_ends_after_the_check(auth_client, db, test_user, monkeypatch, act):
    from mathion import dependencies
    _after_session_check(monkeypatch, dependencies, act(test_user.id))
    r = auth_client.patch(f"/api/auth/me?for={test_user.id}", json={"full_name": "Late Name"})
    assert r.status_code == 401
    assert _fresh(db, test_user).full_name == "Test User"


def test_name_waits_for_the_panel_and_is_then_refused(auth_client, db, test_user, monkeypatch, concurrency):
    """The panel holds the account, renames it and ends its sign-ins: the late name must not win."""
    from sqlalchemy import text
    from mathion import dependencies
    from mathion.api import superuser_users
    panel = concurrency.make_sessions(1)[0]
    superuser_users._locked_user(panel, test_user.id).full_name = "Set By Panel"
    panel.execute(delete(Session).where(Session.user_id == test_user.id))
    panel.flush()
    real = dependencies.locked_account

    def panel_commits_while_waiting(session, user_id, token):
        session.execute(text("SET LOCAL lock_timeout = '10s'"))
        threading.Timer(0.3, panel.commit).start()
        return real(session, user_id, token)
    monkeypatch.setattr("mathion.api.auth.locked_account", panel_commits_while_waiting)
    r = auth_client.patch(f"/api/auth/me?for={test_user.id}", json={"full_name": "Late Name"})
    assert r.status_code == 401
    assert _fresh(db, test_user).full_name == "Set By Panel"


def test_upload_account_deleted_after_commit(auth_client, db, test_user, monkeypatch):
    uid = test_user.id
    from sqlalchemy import event
    real = photos.store_photo

    def then_delete_after_commit(session, user, cleaned):
        real(session, user, cleaned)
        event.listen(session, "after_commit",
                     lambda s: _elsewhere(lambda other: other.execute(delete(User).where(User.id == uid))),
                     once=True)
    monkeypatch.setattr(photos, "store_photo", then_delete_after_commit)
    r = _upload(auth_client, uid)
    assert r.status_code == 200
    assert r.json()["id"] == uid


def test_upload_account_disabled_after_session_check(auth_client, db, test_user, monkeypatch):
    _after_session_check(monkeypatch, photos, _disable(test_user.id))
    assert _upload(auth_client, test_user.id).status_code == 401
    assert db.get(UserPhoto, test_user.id) is None


def test_upload_reads_with_limit_and_deadline(auth_client, test_user, monkeypatch):
    seen = {}
    real = photos.capped_body

    async def spy(request, limit, too_large, *, deadline=None):
        seen.update(limit=limit, too_large=too_large, deadline=deadline)
        return await real(request, limit, too_large, deadline=deadline)
    monkeypatch.setattr(photos, "capped_body", spy)
    assert _upload(auth_client, test_user.id).status_code == 200
    assert seen == {"limit": 200_000, "too_large": "The photo is too large.", "deadline": 30}


# --- the shared body reader --------------------------------------------------

def _request(chunks, headers=(), pause=0.0):
    async def receive():
        if pause:
            await asyncio.sleep(pause)
        if chunks:
            return {"type": "http.request", "body": chunks.pop(0), "more_body": bool(chunks)}
        return {"type": "http.disconnect"}
    scope = {"type": "http", "method": "POST", "path": "/", "headers": list(headers), "query_string": b""}
    return Request(scope, receive)


def _status(coro) -> tuple[int, str]:
    with pytest.raises(HTTPException) as e:
        asyncio.run(coro)
    return e.value.status_code, e.value.detail


def test_body_reader_returns_bytes():
    assert asyncio.run(http_body.capped_body(_request([b"ab", b"cd"]), 10, "big")) == b"abcd"


def test_body_reader_declared_size_over_limit():
    assert _status(http_body.capped_body(_request([b"x"], [(b"content-length", b"11")]), 10, "big")) == (413, "big")


def test_body_reader_streamed_size_over_limit():
    assert _status(http_body.capped_body(_request([b"x" * 6, b"x" * 6]), 10, "big")) == (413, "big")


@pytest.mark.parametrize("declared", [True, False])
def test_body_reader_exact_limit(declared):
    headers = [(b"content-length", b"10")] if declared else []
    assert asyncio.run(http_body.capped_body(_request([b"x" * 4, b"x" * 6], headers), 10, "big")) == b"x" * 10


@pytest.mark.parametrize("declared", [True, False])
def test_body_reader_one_over_limit(declared):
    headers = [(b"content-length", b"11")] if declared else []
    assert _status(http_body.capped_body(_request([b"x" * 5, b"x" * 6], headers), 10, "big")) == (413, "big")


def test_body_reader_bad_length():
    assert _status(http_body.capped_body(_request([b"x"], [(b"content-length", b"1e3")]), 10, "big"))[0] == 400


def test_body_reader_disconnect():
    async def receive():
        return {"type": "http.disconnect"}
    scope = {"type": "http", "method": "POST", "path": "/", "headers": [], "query_string": b""}
    assert _status(http_body.capped_body(Request(scope, receive), 10, "big"))[0] == 400


def test_body_reader_deadline_covers_the_whole_body():
    # each chunk is well inside the deadline; together they are not
    slow = _request([b"x"] * 6, pause=0.02)
    assert _status(http_body.capped_body(slow, 10, "big", deadline=0.07)) == (408, "The upload took too long.")


def test_body_reader_deadline():
    slow = _request([b"x", b"y"], pause=0.2)
    assert _status(http_body.capped_body(slow, 10, "big", deadline=0.05)) == (408, "The upload took too long.")


# --- remove -----------------------------------------------------------------

def test_remove_own_photo(auth_client, db, test_user):
    _upload(auth_client, test_user.id)
    r = auth_client.delete(f"/api/auth/me/photo?for={test_user.id}", headers={"X-Requested-With": "mathion"})
    assert r.status_code == 200
    assert r.json()["photo"] is None
    assert _fresh(db, test_user).photo_hash is None
    assert db.get(UserPhoto, test_user.id) is None


def test_remove_own_photo_for_another_account(auth_client, db, test_user):
    _upload(auth_client, test_user.id)
    r = auth_client.delete(f"/api/auth/me/photo?for={test_user.id + 1}", headers={"X-Requested-With": "mathion"})
    assert r.status_code == 409
    assert r.json() == OTHER
    assert db.get(UserPhoto, test_user.id) is not None


def test_remove_own_photo_needs_csrf(auth_client, db, test_user):
    _upload(auth_client, test_user.id)
    r = auth_client.delete(f"/api/auth/me/photo?for={test_user.id}", headers={"X-Requested-With": ""})
    assert r.status_code == 403
    assert db.get(UserPhoto, test_user.id) is not None


@pytest.fixture
def panel(admin_client, db):
    return admin_client, f"/api/superuser/{panel_service.mint(db)}"


def test_panel_removes_a_photo(panel, auth_client, db, test_user):
    _upload(auth_client, test_user.id)
    c, base = panel
    r = c.delete(f"{base}/users/{test_user.id}/photo", headers={"X-Requested-With": "mathion"})
    assert r.status_code == 200, r.text
    assert r.json()["id"] == test_user.id
    assert _fresh(db, test_user).photo_hash is None
    assert db.get(UserPhoto, test_user.id) is None


def test_panel_remove_needs_csrf(panel, auth_client, db, test_user):
    _upload(auth_client, test_user.id)
    c, base = panel
    assert c.delete(f"{base}/users/{test_user.id}/photo", headers={"X-Requested-With": ""}).status_code == 403
    assert db.get(UserPhoto, test_user.id) is not None


def test_panel_remove_needs_panel(auth_client, db, test_user):
    _upload(auth_client, test_user.id)
    token = panel_service.mint(db)
    r = auth_client.delete(f"/api/superuser/{token}/users/{test_user.id}/photo", headers={"X-Requested-With": "mathion"})
    assert r.status_code == 404
    assert db.get(UserPhoto, test_user.id) is not None


def test_panel_remove_missing_account(panel):
    c, base = panel
    assert c.delete(f"{base}/users/999999/photo", headers={"X-Requested-With": "mathion"}).status_code == 409


def test_panel_remove_locks_the_account(panel, auth_client, test_user, monkeypatch):
    from mathion.api import superuser_users
    locked = []
    real = superuser_users._locked_user
    monkeypatch.setattr(superuser_users, "_locked_user", lambda db, uid: locked.append(uid) or real(db, uid))
    _upload(auth_client, test_user.id)
    c, base = panel
    c.delete(f"{base}/users/{test_user.id}/photo", headers={"X-Requested-With": "mathion"})
    assert locked == [test_user.id]


def test_panel_remove_sees_an_upload_committed_meanwhile(panel, admin_client, db, superuser, monkeypatch):
    from mathion.api import superuser_users
    real = superuser_users._locked_user
    cleaned = clean_jpeg(CHROME)[0]

    def upload_first(session, uid):
        def act(other):
            other.add(UserPhoto(user_id=uid, data=cleaned))
            other.get(User, uid).photo_hash = short_hash(cleaned)
        _elsewhere(act)
        return real(session, uid)
    monkeypatch.setattr(superuser_users, "_locked_user", upload_first)
    c, base = panel
    assert c.delete(f"{base}/users/{superuser.id}/photo").status_code == 200
    db.expire_all()
    assert db.get(User, superuser.id).photo_hash is None
    assert db.get(UserPhoto, superuser.id) is None


def test_panel_remove_account_deleted_after_commit(panel, auth_client, db, test_user, monkeypatch):
    uid = test_user.id
    from sqlalchemy import event
    from mathion.api import superuser_users
    _upload(auth_client, uid)
    real = superuser_users.drop_photo

    def then_delete_after_commit(session, user):
        real(session, user)
        event.listen(session, "after_commit",
                     lambda s: _elsewhere(lambda other: other.execute(delete(User).where(User.id == uid))),
                     once=True)
    monkeypatch.setattr(superuser_users, "drop_photo", then_delete_after_commit)
    c, base = panel
    r = c.delete(f"{base}/users/{uid}/photo")
    assert r.status_code == 200
    assert r.json()["id"] == uid


def test_account_deletion_removes_photo(panel, db):
    u = User(email="gone@x", full_name="Gone")
    db.add(u)
    db.commit()
    db.add(UserPhoto(user_id=u.id, data=clean_jpeg(CHROME)[0]))
    u.photo_hash = "x"
    db.commit()
    c, base = panel
    assert c.delete(f"{base}/users/{u.id}", headers={"X-Requested-With": "mathion"}).status_code == 204
    db.expire_all()
    assert db.query(UserPhoto).count() == 0


def test_disabling_keeps_photo(panel, auth_client, db, test_user):
    _upload(auth_client, test_user.id)
    c, base = panel
    assert c.post(f"{base}/users/{test_user.id}/disable").status_code == 200
    db.expire_all()
    assert db.get(UserPhoto, test_user.id) is not None


# --- send -------------------------------------------------------------------

SAFE = {"content-type": "image/jpeg", "x-content-type-options": "nosniff", "content-security-policy": "sandbox"}


def test_send_own_photo(auth_client, db, test_user):
    _upload(auth_client, test_user.id)
    r = auth_client.get(f"/api/users/{test_user.id}/photo?v=x")
    assert r.status_code == 200
    assert r.content == clean_jpeg(CHROME)[0]
    for k, v in SAFE.items():
        assert r.headers[k] == v
    assert r.headers["cache-control"] == "private, no-cache"
    assert r.headers["vary"] == "Accept-Encoding"
    assert r.headers["etag"] == f'W/"{_fresh(db, test_user).photo_hash}"'


@pytest.mark.parametrize("tag", ["same", "*", "strong"])
def test_send_not_modified(auth_client, db, test_user, tag):
    _upload(auth_client, test_user.id)
    etag = f'W/"{_fresh(db, test_user).photo_hash}"'
    value = {"same": etag, "*": "*", "strong": etag.removeprefix("W/")}[tag]
    r = auth_client.get(f"/api/users/{test_user.id}/photo", headers={"If-None-Match": value})
    assert r.status_code == 304
    assert r.content == b""
    assert r.headers["etag"] == etag
    assert r.headers["cache-control"] == "private, no-cache"
    assert r.headers["vary"] == "Accept-Encoding"
    for k, v in SAFE.items():
        assert r.headers[k] == v


def test_send_etag_matches_bytes_sent(auth_client, db, test_user, monkeypatch):
    _upload(auth_client, test_user.id, WEBKIT)
    newer = clean_jpeg(CHROME)[0]
    real = photos.matches

    def upload_meanwhile(request, etag):
        def act(other):
            other.get(UserPhoto, test_user.id).data = newer
            other.get(User, test_user.id).photo_hash = short_hash(newer)
        _elsewhere(act)
        return real(request, etag)
    monkeypatch.setattr(photos, "matches", upload_meanwhile)
    r = auth_client.get(f"/api/users/{test_user.id}/photo")
    assert r.status_code == 200
    assert r.headers["etag"] == f'W/"{short_hash(r.content)}"'


def test_send_other_tag_sends_photo(auth_client, test_user):
    _upload(auth_client, test_user.id)
    assert auth_client.get(f"/api/users/{test_user.id}/photo", headers={"If-None-Match": 'W/"0"'}).status_code == 200


def test_send_without_photo_is_404_no_store(auth_client, test_user):
    r = auth_client.get(f"/api/users/{test_user.id}/photo")
    assert r.status_code == 404
    assert r.headers["cache-control"] == "no-store"


def test_send_someone_else_is_404(auth_client, admin_client, superuser, test_user):
    _upload(admin_client, superuser.id)
    r = auth_client.get(f"/api/users/{superuser.id}/photo")
    assert r.status_code == 404
    assert r.headers["cache-control"] == "no-store"


def test_send_signed_out(client, auth_client, test_user):
    _upload(auth_client, test_user.id)
    assert client.get(f"/api/users/{test_user.id}/photo").status_code == 401


def test_send_after_removal_is_404(auth_client, test_user):
    _upload(auth_client, test_user.id)
    auth_client.delete(f"/api/auth/me/photo?for={test_user.id}", headers={"X-Requested-With": "mathion"})
    assert auth_client.get(f"/api/users/{test_user.id}/photo").status_code == 404


def test_panel_sends_photo(panel, auth_client, test_user):
    _upload(auth_client, test_user.id)
    c, base = panel
    r = c.get(f"{base}/users/{test_user.id}/photo")
    assert r.status_code == 200
    assert r.content == clean_jpeg(CHROME)[0]
    for k, v in SAFE.items():
        assert r.headers[k] == v
    assert "no-store" in r.headers["cache-control"]


def test_panel_photo_missing_is_404(panel, test_user):
    c, base = panel
    assert c.get(f"{base}/users/{test_user.id}/photo").status_code == 404


def test_panel_photo_needs_panel(auth_client, db, test_user):
    _upload(auth_client, test_user.id)
    token = panel_service.mint(db)
    assert auth_client.get(f"/api/superuser/{token}/users/{test_user.id}/photo").status_code == 404


def test_me_carries_photo(auth_client, test_user):
    assert auth_client.get("/api/auth/me").json()["photo"] is None
    photo = _upload(auth_client, test_user.id).json()["photo"]
    assert auth_client.get("/api/auth/me").json()["photo"] == photo


# --- locks (two real connections) ------------------------------------------

def _token(db, user):
    from mathion.auth import request_pin, verify_pin
    return verify_pin(db, user.email, request_pin(db, user.email), duration_days=7)


def _refused_now(session, sql: str, **params) -> bool:
    """True when the statement cannot take its lock at once (55P03: another transaction holds it)."""
    from sqlalchemy import text
    from sqlalchemy.exc import OperationalError
    try:
        session.execute(text(sql), params)
        return False
    except OperationalError as e:
        assert e.orig.sqlstate == "55P03"
        return True
    finally:
        session.rollback()


def test_write_holds_account_and_session_locks(db, test_user, concurrency):
    from mathion.auth import hash_token
    token = _token(db, test_user)
    a, b = concurrency.make_sessions(2)
    locked_account(a, test_user.id, token)
    # the account lock is exclusive: even a shared lock waits
    assert _refused_now(b, "SELECT id FROM users WHERE id = :u FOR SHARE NOWAIT", u=test_user.id)
    # the session lock is shared: a sign-out (delete) waits until the photo write commits
    assert _refused_now(b, "SELECT id FROM sessions WHERE token_hash = :h FOR UPDATE NOWAIT", h=hash_token(token))
    assert not _refused_now(b, "SELECT id FROM sessions WHERE token_hash = :h FOR SHARE NOWAIT", h=hash_token(token))
    a.rollback()
    assert not _refused_now(b, "SELECT id FROM users WHERE id = :u FOR UPDATE NOWAIT", u=test_user.id)


def test_panel_lock_holds_the_account(db, test_user, concurrency):
    from mathion.api import superuser_users
    a, b = concurrency.make_sessions(2)
    superuser_users._locked_user(a, test_user.id)
    assert _refused_now(b, "SELECT id FROM users WHERE id = :u FOR SHARE NOWAIT", u=test_user.id)
    a.rollback()


def test_send_reads_one_snapshot(auth_client, db, test_user, monkeypatch):
    """An upload committed mid-request is not seen: the answer is the photo as the request began."""
    _upload(auth_client, test_user.id, WEBKIT)
    older = clean_jpeg(WEBKIT)[0]
    newer = clean_jpeg(CHROME)[0]
    real = photos.matches

    def upload_meanwhile(request, etag):
        def act(other):
            other.get(UserPhoto, test_user.id).data = newer
            other.get(User, test_user.id).photo_hash = short_hash(newer)
        _elsewhere(act)
        return real(request, etag)
    monkeypatch.setattr(photos, "matches", upload_meanwhile)
    r = auth_client.get(f"/api/users/{test_user.id}/photo", headers={"If-None-Match": f'W/"{short_hash(newer)}"'})
    assert r.status_code == 200
    assert r.content == older
    assert r.headers["etag"] == f'W/"{short_hash(older)}"'
