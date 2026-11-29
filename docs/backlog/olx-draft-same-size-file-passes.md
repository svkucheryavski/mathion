---
worth: no
where: frontend/src/lib/olx/run.ts:62
added: 2026-11-28
---
# Open edX import: a same-name, same-size file from another tab passes as imported

The upload's 409 check (`present()`) and Retry (`markPresent`) treat a file listed with the planned name and size as the one the import uploaded. A different file of the same name and size, uploaded into the unfinished "Open edX (unfinished): " draft from another tab, is then kept and the import reports success. The archive import closed this by refusing the ordinary upload into its draft (`api/assets.py`), but the Open edX import uploads through that same ordinary route, so the same refusal would stop it. Surfaced by the Codex review of the archive, 2026-11-28. Unknown that settles it: whether a hash of the stored file (or an import-only upload route like the archive's) is worth adding for a case that needs the admin's own second tab mid-import.

Owner 2026-11-29: not fixed. It needs the admin's own hand upload into the unfinished draft mid-import, and a fix means a hash column or a second upload route on the path every author uses.
