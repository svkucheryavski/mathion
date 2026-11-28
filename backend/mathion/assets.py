import os
import re
import secrets
import unicodedata

ALLOWED_EXTENSIONS = {
    "png", "jpg", "jpeg", "gif",
    "pdf", "csv", "xls", "xlsx", "ppt", "pptx",
    "r", "py", "m",
    "js",
    "ipynb", "txt", "md", "json", "zip",
    "doc", "docx", "odt", "ods", "odp",
    "rmd", "qmd", "tex", "bib", "mat",
}

_EXTENSION_TO_MIME = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "gif": "image/gif",
    "pdf": "application/pdf",
    "csv": "text/csv",
    "xls": "application/vnd.ms-excel",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "ppt": "application/vnd.ms-powerpoint",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "r": "text/plain",
    "py": "text/plain",
    "m": "text/plain",
    "js": "application/javascript",
    "ipynb": "application/x-ipynb+json",
    "txt": "text/plain",
    "md": "text/markdown",
    "json": "application/json",
    "zip": "application/zip",
    "doc": "application/msword",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "odt": "application/vnd.oasis.opendocument.text",
    "ods": "application/vnd.oasis.opendocument.spreadsheet",
    "odp": "application/vnd.oasis.opendocument.presentation",
    "rmd": "text/plain",
    "qmd": "text/plain",
    "tex": "text/plain",
    "bib": "text/plain",
    "mat": "application/octet-stream",
}


def sanitize_filename(name: str) -> str:
    """Sanitize filename: lowercase, spaces to hyphens, strip special chars."""
    if "." in name:
        base, ext = name.rsplit(".", 1)
        ext = ext.lower()
    else:
        base = name
        ext = ""

    base = unicodedata.normalize("NFKD", base)
    base = base.encode("ascii", "ignore").decode("ascii")
    base = base.lower()
    base = re.sub(r"[\s_]+", "-", base)
    base = re.sub(r"[^a-z0-9-]", "", base)
    base = re.sub(r"-+", "-", base)
    base = base.strip("-")

    if not base:
        base = "file"

    # Cap the full name at Postgres String(255): truncate the base, keep the
    # extension (a derived name — truncation beats rejecting the upload).
    ext_part = f".{ext}" if ext else ""
    keep = 255 - len(ext_part)
    if keep <= 0:  # pathological: the extension alone exceeds the column width
        return ext_part[:255]
    return (base[:keep].rstrip("-") or "file") + ext_part


def validate_extension(filename: str) -> str | None:
    """Return the lowercase extension if allowed, None otherwise."""
    if "." not in filename:
        return None
    ext = filename.rsplit(".", 1)[1].lower()
    return ext if ext in ALLOWED_EXTENSIONS else None


def get_mime_type(ext: str) -> str:
    """Get MIME type for a file extension."""
    return _EXTENSION_TO_MIME.get(ext, "application/octet-stream")


PDF_MAGIC = b"%PDF-"


def looks_like_pdf(content: bytes) -> bool:
    """True if the bytes begin with the PDF file-header signature (%PDF-).

    A header screen, not a full PDF parse: it rejects obviously non-PDF
    content but does not guarantee structural validity.
    """
    return content.startswith(PDF_MAGIC)


def commit_delete(db, filepaths: list[str]) -> None:
    """Commit flushed asset-row deletes; their files move aside first and go only after the commit."""
    db.flush()                                         # a same-name upload now waits for this commit
    moved: list[tuple[str, str]] = []
    for path in filepaths:
        folder, name = os.path.split(path)
        aside = os.path.join(folder, f".delete-{secrets.token_hex(4)}-{name}"[:255])   # the name kept for recovery
        try:
            os.replace(path, aside)
        except OSError:
            continue                                   # no file: nothing to restore or remove
        moved.append((path, aside))
    try:
        db.commit()
    except BaseException:
        for path, aside in moved:
            try:
                os.link(aside, path)                   # never over a newer file
            except FileExistsError:
                pass
            except OSError:
                try:
                    os.replace(aside, path)            # no hard links here: move it back
                except OSError:
                    pass                               # keep the hidden copy
                continue
            try:
                os.remove(aside)
            except OSError:
                pass
        raise
    for _path, aside in moved:
        try:
            os.remove(aside)
        except OSError:
            pass
