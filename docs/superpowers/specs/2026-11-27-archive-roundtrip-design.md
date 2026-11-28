# Course archive round trip: every downloaded course uploads again

Status: approved by the owner (2026-11-27), rev 3 after the builder check (Opus) and Fable reviews; rev 4 (2026-11-28) records the whole-branch review: note wording, the Download sentence, the refusal order, the reader's file rules, and the owner's rulings on truncated files and null item fields. Rev 5 (2026-11-28) records the Codex review: an unfinished archive draft takes files only from the archive's own route (the ordinary upload refuses it with "This draft is an unfinished archive import; finish it or delete it first."), so a same-name, same-size file from another tab cannot pass as an archived one; the draft label is trimmed exactly as the server's Python `strip` trims it; the browser reads an archive to its end, so the gzip checksum is checked and the whole tar is counted, as Download counts it. Builds on `2026-11-27-course-archive-design.md` (merged `05580dbb`).

## Why

The owner (2026-11-27): "any course which can be downloaded from the platform should be uploaded without any problem". The archive exists for backups, moving courses between servers and sharing; an archive that Download makes and Upload refuses fails all three, and is found out only at restore time.

Today the round trip holds for ordinary courses (editor, Open edX import, Duplicate) but not for content the platform once stored and now refuses (first release `v0.1.1`, 2026-07-28; anything allowed after that can be on a server):

- a single-choice question with two or more correct options (the editor allowed it until 2026-10-08, `6cd35817`);
- files over a per-file or per-version limit a superuser lowered later, or set through `.env` before the Settings page (2026-11-05, `1637f049`; the settings migration clamps the setting, not the stored files);
- a stored file name ending in `-` before its extension (a 255-character name cut before 2026-11-24, `87a60388`);
- block info holding a pasted `data:` image (accepted until 2026-11-25, `f9548830`);
- more than 8 blocks, or 8 sequences in a block (the caps apply only when a block or sequence is created);
- a label starting with an unfinished-import prefix.

Upload's check (`backend/mathion/archive/importing.py`) refuses all of these, and Download's preflight (`backend/mathion/archive/export.py`) copies some of its rules by hand, so the two can drift apart.

## Goals

- Upload accepts whatever the platform itself can hold (owner's choice A).
- Download and Upload share one rule set: Download runs Upload's own check on the archive it is about to make, with sizes read from disk. An archive Download makes always passes Check, and the same server's browser reader, on the same server.
- What Upload accepts but today's editor rules would not is shown as a **note** at Check; Import still goes ahead.
- One test proves the round trip for versions from every source, including planted old rows.

## Non-goals

- Duplicate, the editor and the Open edX import keep their rules. Only the archive import becomes lenient. (Duplicate refuses a version over the per-version limit, `api/versions.py:87-93`; after this work the archive import accepts it with a note, so Upload is more lenient than Duplicate there.)
- Another server with an older Mathion still refuses a newer archive ("Update this server first"); another server with smaller limits imports with notes.
- No change to the archive format (`format: 1`).
- The browser keeps reading the whole archive into memory (owner, 2026-11-27: very large courses are refused at Download, not streamed).

## Anti-goals

- An archive from Download refused at Check, by the reader or at Build on the same server.
- Upload silently changing content to make it fit (renaming files, dropping images, clearing correct marks, splitting blocks).
- The leniency storing a file no Mathion server could have stored or could serve safely.

## Approaches (owner chose A)

- **A. Upload refuses only what would actually break (chosen).** The check is split into blocking rules (cannot be stored, unsafe, or would not work) and notes (editor policy the platform has held content against). Download runs the same check. One rule set, so no drift. Cost: an admin can bring in files over this site's limits (see "The new file route").
- **B. Keep the strict check plus a list of exceptions.** Every future rule needs a matching exception, which is the drift this work removes. Rejected.
- **C. Download refuses old content (today's state).** No backup for such a course until someone fixes it by hand. Rejected by the owner.

## The rules

### Blocking (an archive with any of these is not imported, and Download refuses to make it)

Unchanged from today:

- not an archive, or `format` newer than this server;
- NUL characters or text that is not valid anywhere in the document;
- the document's shape (unknown keys, wrong types);
- column lengths the database enforces: titles 1-200, label 1-200 (trimmed), course name ≤ 200, `made_by` ≤ 100, slug ≤ 80, `video_url` ≤ 500, `correct_text` ≤ 500, option text 1-500; `max_quiz_attempts` 1-10; `precision` 0-10; `correct_numeric` at most 10 digits before and 10 after the point (any exponent); non-empty question text;
- slug shape and a slug used twice at one level;
- item and question types; a video item needs its link, a page item needs its text (an app without a script is accepted, as today);
- a script that is not `.js` or not in the archive; a video link not starting with `http://` or `https://`;
- questions on a non-quiz item; options on a numeric or text question;
- a pasted `data:` image in item, question or version text, and a linked file the archive does not hold;
- an archive of an unfinished import: no blocks and a label with an unfinished prefix.

File entries (reasons at Check, never a bare 422; the same rules in the new file route and Download; the reader applies the 55 MB cap, the doubled name, the 255-character name length and the empty file, and Check gives the name shape and extension reasons before anything is uploaded):

- a name outside the shape every stored name has had since `8ef6e77a`: `^[a-z0-9-]+\.[a-z0-9]+$`, at most 255 characters, extension (lowercase) in `ALLOWED_EXTENSIONS`;
- a name listed twice;
- a file over **55 MB**: above the Settings maximum (50 MB), so every file a site can allow today passes, and below the bundled proxy's 60 MB body limit (`docker-compose.prod.yml:78`), so every file that passes can be uploaded on a default install. A larger file exists only on a site set up through `.env` with its own proxy before 2026-11-05; Download refuses it with a plain sentence, as for a course too large for one archive.

Caps Check cannot see (it gets names and sizes only), so the reader, the new file route and Download apply them:

- an empty file: no bytes, or only whitespace, at any size (as the ordinary upload, `assets.py:56`); every check stops at the first non-whitespace byte, so it costs a few bytes per real file. The reader's "under 1 MB" condition (`readArchive.ts:136`) goes. (Check still refuses a listed size of 0.)
- more than **20 000 files**;
- course text over **40 MB**, by both of the reader's measures: the `mathion-course.json` entry as written (Download writes it with `indent=2`), and the compact body `{document, files}` in UTF-8 (`JSON.stringify`; on the server `json.dumps(..., separators=(",", ":"), ensure_ascii=False)`);
- the archive unpacking to more than **5 GB**, counted as the reader counts the tar stream (`readExport.ts:19,134-139`): document, a 512-byte header per entry, pax headers for long names, padding to 512 bytes, end blocks, and the stream's padding to 10 240-byte records (`export.py:136`, `w|gz`). Download knows every entry and computes the same number; the new file route caps the draft's files at the same 5 GB.

### Notes (shown at Check; Import goes ahead; content is imported as it is)

- a single-choice question with more than one correct option (publishing asks for one; the import keeps the marks as stored);
- a file over this site's per-file limit, or files adding up to more than this site's per-version limit;
- a file name an ordinary upload would rename (`sanitize_filename(name) != name`, inside the shape above, in practice the trailing-dash names): the file keeps its name and its links keep working;
- more than 8 blocks, or more than 8 sequences in a block (no early stop: the rest of the archive is still checked and built);
- block info holding a pasted `data:` image: kept, rendered with `render_markdown` as Duplicate does (the sanitiser drops the image from the HTML, `markdown.py:477`);
- a label with an unfinished prefix on an archive that has blocks: imported with that label as a built draft (status and discard already key on blocks, `api/olx_import.py:201,221-224`).

Each note names its place and what it means, for example "3 files are over this site's limit of 20 MB per file; they will be imported anyway." The block and sequence notes say a block or sequence can be added only once fewer than 8 remain (the editor refuses at 8). The per-version note adds that the version cannot be duplicated, and no file can be added to it, until the limit is raised or files are removed. Notes are cut and counted like reasons (at most 20 shown, then "… and N more").

## Download

- Download builds its document and file list as now, takes each file's size from disk (`os.stat`, and it reads up to the first non-whitespace byte to tell an empty file), then runs the upload check with this site's limits and the caps Check cannot see (file count, both text measures, the unpacked size).
- Notes never stop a download. A blocking reason stops it with HTTP 409 and that reason, before any byte is sent. When several apply, the existing refusals come first in this order: links to files it does not hold, files missing on the server, then the shared check's first reason, then a file emptied on disk. For an empty unfinished-import version Download says "This version is an unfinished import; finish it or delete it first." (Check keeps its own sentence).
- The size caps give one sentence each, for example: "This version is too large for one archive: it unpacks to more than 5 GB." and "The file “x.mp4” is 80 MB; an archive can carry files up to 55 MB."
- A file shorter on disk than its recorded size but not empty is packed as it is (owner, 2026-11-28): refusing it could block healthy versions whose recorded size differs.
- A page without text or a video without a link cannot be stored: the item update already refuses both (`api/items.py:253-256`), so that blocking rule never meets a row the editor or the API made (owner, 2026-11-28).
- The three refusals added on 2026-11-27 (unfinished label, block-info `data:` image, old file names) are removed: they become notes, or, for an empty unfinished-import version, the blocking "unfinished import" reason.
- Known limit, unchanged: a version whose text links to a file it does not hold (a force-deleted file, or a reference-style link saved before 2026-11-20 when links were matched by a regex) cannot be downloaded, as it cannot be duplicated. The refusal names the link.

## Upload

- **Check** returns `notes` beside `reasons`. The window lists them under the summary, styled as information, not as an error. Import is enabled when there are no reasons.
- **Reader** (`frontend/src/lib/archive/readArchive.ts`) applies the size caps above, the 55 MB cap per file and the empty-file rule; the name shape and extension come back from Check as reasons. A file over this site's per-file limit is kept and uploaded; files over this site's per-version limit no longer stop the reader. Both become notes from Check.
- **Build** writes notes as they are: single-choice marks as stored, over-cap blocks and sequences, block info through `render_markdown`, file names as stored.
- The Open edX import keeps the ordinary asset upload and its own rules.

### The new file route

Files no longer go through the ordinary asset upload, which renames old names and enforces this site's limits.

- `POST /api/versions/{version_id}/archive-import/files`, multipart, one file; course admin of the version's course.
- Order, as Build and discard: the advisory lock `LOCK_NS_VERSION_INFO`, then the version row lock; then it re-reads the version and requires a created draft, not disabled, labelled with the archive prefix (`Archive (unfinished): `), with no blocks.
- Copies the upload (which FastAPI has already spooled to a temporary file) in chunks, counting bytes, and refuses past 55 MB, never holding the whole file in memory; how much the server receives is bounded by the proxy, as for the ordinary asset upload (`assets.py:53`). A test posting 56 MB expects the route's refusal; applies the blocking file rules (name shape, extension, 55 MB, empty) and the 5 GB version cap; the name already present in the draft answers 409 as the asset upload does. The name is stored exactly as sent, `mime_type` from the extension as the asset upload sets it.
- Writes the file before committing its row (as `87a60388`). Answers `AssetResponse`, so the browser's retry and "already uploaded" logic is reused.
- Consequence the owner accepted with approach A: any course admin can store files over this site's limits in a draft through this route, with or without a real archive, and rename the draft afterwards. The 5 GB per version cap and the name rules still hold.

## Tests the owner should be able to rely on

- **Round trip from every source.** For each, Download → Check gives no reasons → upload through the new route → Build. The draft equals what Duplicate makes from the same source (content, rendered HTML, references, files and their bytes and types); where Duplicate refuses (over the per-version limit), the draft equals the source's markdown and files.
  - a version made in the editor (`_build_full_source`);
  - a version made by the Open edX import;
  - a duplicated version;
  - a version made by an earlier archive import;
  - planted old rows: a single-choice question with two correct options, a 255-character trailing-dash file name linked from text, block info with a `data:` image, 9 blocks and a block with 9 sequences, a label with the archive prefix on a version with blocks, files over a per-file and a per-version limit lowered after upload.
- **Download refuses only what Upload blocks.** A planted row that breaks a blocking rule (a slug with a capital letter) and a file truncated to 0 bytes on disk make Download answer 409 with the sentence Check gives.
- **Hand-made archives** with a name outside the shape (`A.png`, `fig 1.png`, `.delete-x.js`, 255 non-ASCII characters), a refused extension or a file over 55 MB are refused at Check (as reasons) and by the new file route (the reader refuses the 55 MB file); an empty or whitespace-only file (also over 1 MB), more than 20 000 files, or text over either 40 MB measure are refused by the reader, and the empty file by the route.
- **Download's measures match the reader's:** a version just over each cap (unpacked size, pretty document entry, compact body, file count, a 56 MB file, a whitespace-only file on disk) is refused at Download, and one just under each passes both Download and the reader. A golden archive written by Download (`frontend/src/tests/fixtures/archive-golden`, refreshed with `GOLDEN_UPDATE=1`) pins that the reader's file list and compact body length equal Download's.
- **The route's guard:** refused for a draft without the archive prefix, with a block, published, disabled, or of another admin's course; a file posted during Build waits for its lock and is then refused.
- The notes are listed at Check and do not disable Import (component test).

## Constraints

- MB means 1 048 576 bytes throughout (as `site_settings.MB`); GB means 1024 MB.

- No new dependencies. Postgres only. Python through `backend/.venv`.
- One-line code comments.
- Reasons keep today's wording; notes follow the same "<where>: <field> — <text>" form when they have a place.

## Left to the builder

- The exact note sentences and the size-cap sentences.
- Whether `_rules` returns notes through a second `_Reasons` or a tagged list.
- How the window's unfinished-drafts list treats a built draft that still carries the archive prefix (it must not offer Delete for a draft with content).
- Where the shared "check this version" call sits so Download and Upload use the same function.
- A line in `docs/release-notes/settings-release-order.md` (or the upload docs) that a self-managed proxy must allow bodies as large as the largest file a course holds, since imported files may exceed this site's limit.

## Calls I made (for the owner to check)

1. File extensions and the name shape stay blocking: they are serving and disk-safety rules (case-only or Unicode twins overwrite each other on some disks; other characters break links), and every name the platform ever stored fits them.
2. The caps are the browser's (5 GB unpacked, 20 000 files, 40 MB text) plus 55 MB per file (between the Settings maximum and the bundled proxy's limit), and Download applies them all, so a course too large for one archive is refused at Download with a plain sentence (owner's answer).
3. A course linking to a deleted or never-stored file still cannot be downloaded: Upload could not rebuild that link, and Duplicate refuses it too.
4. A single-choice question with several correct options imports as stored, with a note; nothing is changed for the author.
5. Empty or whitespace-only files stay blocking: the platform has refused them since 2026-07-01, before the first release.
