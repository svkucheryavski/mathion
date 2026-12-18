---
worth: yes
where: backend/mathion/notifications/dispatcher.py:424
added: 2026-12-18
---
# a database error while an email is built fails it for good

`tick()` builds each email inside one `except Exception`, and `classify` (notifications/errors.py) counts
only network and SMTP errors as transient. A dropped database connection or a deadlock while
`_build_render_context` reads the run, the actor, the teachers or the evaluation therefore marks the row
permanently failed: that email is never retried. Found by review of the informative-emails work
(2026-12-18); it was already true before that change, which only added three more reads. Fix: catch
`SQLAlchemyError` around the build, roll back and leave the row for the next tick, as the skip check
already does, or count it as transient in `classify`.
