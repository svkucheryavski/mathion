# The server log says why a panel link stopped working

A link from `sudo mathion panel` stops working after 30 minutes without use,
when the command is run again, or when a superuser signs out. It also does not
open while you are signed in as an account that is not a superuser. Until now
the panel then only said the link was not valid or had expired, and nothing
showed which of these happened.

From this version on, the app writes a line to its log when such a link is
opened, or when a sign-out closes it, without the link itself:

- `Superuser panel link expired: made … s ago, idle … s (limit 1800 s); it is removed.`
- `Superuser panel link not found: unknown, replaced by a newer link, or already removed.`
- `Superuser panel link opened by an account that is not a superuser.`
- `Superuser panel link closed by a superuser sign-out.`

Read them with `sudo mathion logs app`.
