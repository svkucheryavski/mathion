# A successful update keeps the newest 3 backups

Every `mathion update` makes a backup in `/var/lib/mathion/backups` before it
updates the database. Until now nothing deleted them, and the update ended with
"prune old backups manually".

From this CLI on, a successful update keeps the 3 newest backups in that folder,
counting the one it just made, and deletes the older ones. It lists each file it
removed. A failed or rolled-back update deletes nothing, and `mathion backup`
and `mathion restore` never delete backups themselves. A backup made with
`sudo mathion backup` lands in the same folder, so it counts among the 3 and a
later successful update can remove it.

Before the first update with this CLI: if that folder holds an older backup you
want to keep, copy it somewhere else first. That first successful update removes
every backup beyond the newest 3. A copy made with
`sudo mathion backup --out <path>`, or any file outside the folder, is never
touched.

The update says this before it starts, also with `--yes`.

When two backups were made in the same second, the one whose name ends in `-2`
is the newer one. `sudo mathion restore --latest` now uses the same rule, so it
still picks the right one after the folder was copied to another disk.
