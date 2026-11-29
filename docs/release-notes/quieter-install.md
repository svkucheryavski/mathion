# Quieter install, HTTPS and self-update

`sudo mathion install` and `sudo mathion tls enable` no longer print Docker's
download and start-up progress or the database migration log. Install shows one
progress line while it starts Mathion, and `tls enable` one while it turns on
HTTPS. Docker's own output appears only when a step fails.

`sudo mathion tls enable` now waits for the certificate, up to 2 minutes, the
way install does, and then says whether HTTPS works yet. A script that runs it
may take that much longer. Pressing Ctrl-C during the wait stops the command;
HTTPS stays turned on, and running the command again checks the certificate.

`sudo mathion self-update` prints the version change once.
