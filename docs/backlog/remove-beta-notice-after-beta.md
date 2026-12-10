---
worth: yes
added: 2026-12-10
---
# remove the beta notice when Mathion leaves beta

The site and README say Mathion is a beta and must not run in production (design
`docs/superpowers/specs/2026-12-10-beta-notice-design.md`). When the beta ends, remove all of it in one change:
the `<aside class="beta-note">` strip after `</header>` on all six `site/*.html` pages, `--gold-soft` and the
`.beta-note` rules in `site/assets/site.css`, the quote line under the title in `README.md`, the `BETA` constant and
the three beta tests in `site/tests/pages.test.mjs` (keep `aside` in the aria-label allowlist there only if
something else uses it), the check "running.html carries the beta notice" in `site/tests/publish.test.sh`, then
republish the site. The owner asked for this item on 2026-12-10 so the notice is not forgotten.
