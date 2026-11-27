---
worth: yes
where: cli/cmd/install.go
added: 2026-11-26
---
# Install and tls enable print Docker and database noise

Seen on the rented server (2026-11-26). A re-run of `sudo mathion install` prints Docker's `[+] pull` and `[+] up` progress lines and two `INFO [alembic.runtime.migration]` lines before its ending; `sudo mathion tls enable` prints the same `[+] up` lines. An admin needs none of them: show them only when a step fails.

`tls enable`'s closing text also predates the install texts: it writes `mathion tls status` / `mathion logs` without `sudo` and in backticks, says "this host" instead of "this server", and does not say whether the certificate arrived (install waits for it and says so).

`sudo mathion self-update` prints `cli-v0.9.0 → cli-v0.9.1` twice: once before `Proceed? [y/N]` and again after the answer (`cli/internal/selfupdate/run_linux.go:121` and `:155`). Seen on the server 2026-11-27; the second line can go when the question was asked.
