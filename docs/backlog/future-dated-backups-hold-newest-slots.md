---
worth: yes
where: cli/internal/archive/latest.go:48
added: 2026-11-29
---
# future-dated backups hold the "newest 3" slots

Backups are ranked by the timestamp in their names. If the server clock was once ahead (or a backup was copied in from a machine whose clock was), those files rank newest forever: every `mathion update` keeps them among the newest 3, so real older backups get pruned first, and `sudo mathion restore --latest` picks the future-dated file instead of the newest real one. The update's own backup is always protected, so it is never lost.

Surfaced as a deferred minor in the pre-beta round's Task 1 review (2026-11-29); the same weakness was in `restore --latest` before pruning existed. Owner: fix before the beta (empty-backlog rule). A fix could ignore or warn about names dated later than now, or rank by file time when a name is in the future.
