# Upload more file types — short design

Approved by the owner 2026-11-28.

**Why.** Some courses hand out Jupyter notebooks (`.ipynb`) and other teaching files; uploads refuse them today.

**Approaches.** (1) A wider allowed list — picked by the owner. (2) Anything except a block list of programs — rejected: a program type missing from the block list gets through. (3) Only add `.ipynb` — too narrow.

**Decided.**
- New allowed extensions: `ipynb, txt, md, json, zip, doc, docx, odt, ods, odp, rmd, qmd, tex, bib, mat`, each with its proper file type (MIME).
- One list (`backend/mathion/assets.py` `ALLOWED_EXTENSIONS`) serves course files, run files, the Open edX import and the course archive Upload; the two browser copies (`lib/runAssets.ts`, `lib/olx/readExport.ts`) match it. Download and Upload share the list, so every downloaded course still uploads again.
- Unchanged: submissions and feedback stay PDF-only; `html`, `svg` and programs stay refused; course files other than PDF and pictures still download when clicked (attachment), so a notebook link hands the student the file.
- Run files follow the same rule (owner, after review): PDFs and pictures open in the browser, every other run file downloads — including `.py`, `.csv`, `.r`, which opened as text before.

**Non-goals.** No block list, no per-site setting, no change to size limits.

**Left to the builder.** MIME choice for the plain-text types (`text/plain` where no standard type is better).
