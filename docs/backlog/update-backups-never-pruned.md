---
worth: yes
where: cli/cmd/update.go:507
added: 2026-11-29
---
# old backups in /var/lib/mathion/backups are never pruned

Every `mathion update` and `mathion backup` adds a `mathion-backup-<ts>-<ver>.tar.gz` to `/var/lib/mathion/backups/`, and nothing ever deletes one. The update only prints "prune old backups manually". On a small server the folder grows with every release until the disk fills. The owner saw the message on the 2026-11-29 update to v0.4.0 and wants the CLI to handle it.

Two possible shapes, to settle in the design:
- the update keeps the newest N managed backups (for example 3) and deletes older ones after a successful update;
- a `mathion backup prune [--keep N]` command, which the update's message names instead of "manually".

Constraints: never delete the backup the current update just made (the rollback and `restore --latest` rely on it); prune only managed `mathion-backup-*.tar.gz` files, never `--out` copies or other files; take the same operation lock as backup and restore; print what was deleted. Update `docs/self-hosting.md` (backups section) to match.
