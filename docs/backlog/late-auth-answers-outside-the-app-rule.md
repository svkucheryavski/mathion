---
worth: yes
where: frontend/src/lib/superuser.ts:465
added: 2026-12-18
---
# two late sign-in answers still escape the session-number rule

Item 5 of backlog round 4 (profile photos + name step) adds a session number that makes the app ignore a late
"signed out" answer from an earlier sign-in. Codex's last design round found two older paths it does not reach:

- The superuser panel's own 401 callback (`superuser.ts:465`, `SuperuserShell.svelte:55-63`) does not go
  through `emitUnauthorized`: a slow panel read that returns 401 after Log out and a new sign-in still
  rewrites `superuser_return_path` and goes to `/login`. Fix: read the number when the shell mounts and guard
  the callback with it.
- A PIN verification still running when the person logs out (possible only from `/login/` while signed in)
  can restore the session after Log out. Fix: make verification and Log out wait for each other, and drop a
  superseded verification's session update.

Both are rare and older than item 5; they were left out of it to keep that item about photos and names.
