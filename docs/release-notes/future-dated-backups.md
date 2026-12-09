# Backups dated in the future are kept aside

A backup's name carries the date and time it was made. If the server's clock was
once ahead, or a backup was copied in from a machine whose clock was, that name
is dated in the future. Until now such a backup counted as the newest forever:
every successful `mathion update` kept it among the 3 newest, so a real backup
was deleted in its place, and `sudo mathion restore --latest` picked it.

From this CLI on, a backup dated more than an hour later than the server's clock
is set aside:

- `mathion update` does not delete it and keeps the 3 newest of the other
  backups. After the update it lists each such file, so you can check the clock
  and delete the file yourself if you do not need it.
- `sudo mathion restore --latest` skips it and restores the newest of the other
  backups. It lists each skipped file; to restore one of them, give its path:
  `sudo mathion restore <path>`.

The same happens when the server's clock is more than an hour behind: recent
backups made while the clock was right, or copied in from another server (for
example to a new server), are then set aside too. Nothing is deleted, but
`restore --latest` restores an older backup, so set the clock right first and
read the list it prints.

Once the server's clock comes within an hour of a backup's date, the backup
counts again like any other.
