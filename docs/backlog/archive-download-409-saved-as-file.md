---
worth: yes
where: frontend/src/lib/versionArchive.ts:14
added: 2026-11-27
---
# a refused archive download may be saved as a file

Download checks first (`/archive/check`), then hands `/archive` to an `<a download>` link. If the archive GET is refused after a passed check — a file deleted in between, or the session expired — the browser gets a 409/401 JSON body instead of the `.tar.gz`. Chrome shows a failed download; Safari may save the small JSON body as a file. Unknown that settles the value: what Safari actually does on that answer (try it on the beta: delete a version's file on disk between check and download). If it saves a file, a fix is to make the GET answer an HTML-free empty body with `Content-Disposition` absent, or to fetch the archive as a blob. Rare race; surfaced in the course-archive final review (2026-11-27).

Settled 2026-11-29: Safari saved the refusal as `archive.json` in Downloads (a download link to a refused archive address, dev servers). Owner: fix in the pre-beta round. Big courses rule out reading the whole archive into memory.
