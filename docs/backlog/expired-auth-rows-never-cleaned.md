---
worth: yes
added: 2026-12-18
---
# expired sessions, PINs and rate-limit rows are never deleted

The April design (§3, line 194) cleans up expired sessions periodically. Nothing deletes expired Session,
LoginPIN or RateLimitEntry rows; the only deletes are per user (superuser_users.py, superuser/service.py).
Harmless for sign-in (validate_session filters on expires_at), but the tables only grow. The dev DB already
holds about 96 sessions for one dev account. Found by the 2026-12-18 audit; owner: build before the beta.
