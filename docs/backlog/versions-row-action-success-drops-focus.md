---
worth: yes
where: frontend/src/pages/editor/VersionsPage.svelte:307
added: 2026-12-06
---
# A successful Disable, Enable or Delete on the versions page drops focus to the body

Confirm Disable, Enable or Delete on a version row, then press Shift+Tab onto a row title while the
request runs. When it succeeds, `settleTo` returns null (focus left the question), the reload's Skeleton
removes the focused link, and `moveOn` runs only when `settleTo` returned a target, so keyboard focus ends
on `<body>`. Same at the delete site (`:388`).

Fix: after `load()`, when `interim` is null, `repairFocus` to the row's title (or the next row, then the
`<h1>`), as `reloadAfterRefusal` already does for the refused case (co-admins fix pass, `dfa49d5c`).
Found by Fable reviewing that fix, 2026-12-06; older than the co-admins branch. Owner: fix before the beta.
