---
worth: yes
added: 2026-12-04
---
# an id above 2^31 in an address answers 500, not "not found"

Every request with an integer id in its address accepts any integer, and the database refuses one
above 2147483647 with "integer out of range" (`psycopg.errors.NumericValueOutOfRange`, raised as
SQLAlchemy's `DataError`). The app has no handler for it, so the answer is a server error. For example
`GET /api/courses/3000000000` answers 500 where 404 is meant, and so does
`DELETE /api/courses/1/co-admins/3000000000` where 204 is meant. Nothing is written; only a hand-typed
or scripted address reaches it.

It is the whole app's behaviour, not one route's: `get_or_404` (`backend/mathion/api/lookups.py`) and
every direct query on an id from the address. Two shapes of a fix: one exception handler in
`backend/mathion/main.py` that answers this error as "not found", or an upper bound on the id
parameters. Surfaced by the review of the co-admin routes (roles plan, Task 4, 2026-12-04) and left
out of that work because the fix is not about co-admins.
