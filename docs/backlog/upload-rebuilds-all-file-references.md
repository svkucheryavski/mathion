---
worth: later
where: backend/mathion/api/assets.py:91
added: 2026-12-09
---
# every course-file upload re-reads the whole version

Since publishing by block, each upload in the editor calls `rebuild_version_references`
(`backend/mathion/api/asset_refs.py:19`): it parses the version info, every block info, item and question to
re-create the "which text uses which file" rows, while holding the version's write lock. Uploads go one at a
time (`MarkdownEditor.svelte`), so dropping ten pictures re-reads the version ten times, and other admins'
saves wait meanwhile. Surfaced by the final whole-branch review of `feat/block-publishing` (Fable, 2026-12-09).

Unknown that settles it: the time of one upload on the largest real course (an Open edX import with several
hundred pages). If it is well under a second, drop this item. If not, rebuild only the texts that contain the
uploaded file's name (only that name can gain references).
