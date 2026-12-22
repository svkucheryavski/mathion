"""Upload of a course archive: check its document and file list, then write it into an empty draft."""
import contextlib
import json
import math
import os
import re
import tempfile
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, BinaryIO

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import exists, func, select
from sqlalchemy.orm import Session

from mathion.api import advisory
from mathion.api.asset_render import render_with_assets, sync_asset_references, sync_script_reference
from mathion.api.blocks import MAX_BLOCKS, MAX_SEQUENCES
from mathion.api.change_marks import TREE, raise_numbers, record_creation
from mathion.api.olx_import import MAX_ERRORS
from mathion.api.text_utils import bump_content_updated_at
from mathion.api.dnd_files import refresh_frame, sync_question_references
from mathion.archive.format import ARCHIVE_UNFINISHED, FORMAT, ArchiveDoc, ArchiveItem, ArchiveQuestion
from mathion.assets import ALLOWED_EXTENSIONS, get_mime_type, sanitize_filename
from mathion.config import settings
from mathion.formula.calc import _SPACE
from mathion.formula.check import clean_formula, settings_problem, shape_problem
from mathion.dnd.board import IMAGE_EXTENSIONS, BoardError, check_board, render_board
from mathion.markdown import extract_asset_filenames, is_data_url, move_own_addresses, render_markdown
from mathion.models import AnswerOption, Asset, Block, CourseVersion, Item, Question, Sequence
from mathion.olx.apply import ApplyRefused, check_importer, lock_draft_row, refuse_unless_empty
from mathion.olx.convert import UNFINISHED as OLX_UNFINISHED
from mathion.olx.files import Limits

MAX_FILES = 20000
MAX_ECHO = 100
NEWER = "This archive was made by a newer Mathion. Update this server first."
NOT_ARCHIVE = "This file is not a Mathion course archive."
DATA_URLS = "The course holds images pasted as data: URLs, which an upload cannot keep; upload them as files instead."
UNFINISHED_ARCHIVE = "This archive holds an unfinished import, not a course."
NOT_ARCHIVE_DRAFT = "This draft is not an unfinished archive import."
DRAFT_TOO_LARGE = "The draft's files would add up to more than 5 GB."
WRITE_FAILED = "Failed to write asset to disk"
SLUG = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
ITEM_TYPES = {"static_page", "video", "quiz", "interactive_app"}
QUESTION_TYPES = {"single_choice", "multiple_choice", "numeric_answer", "text_answer", "drag_and_drop"}
TEN_PLACES = Decimal(1).scaleb(-10)
MB = 1024 * 1024
ARCHIVE_FILE_MAX = 55 * MB                                 # above the Settings maximum, below the bundled proxy's limit
UNPACKED_MAX = 5 * 1024 * MB
TEXT_MAX = 40 * MB
_NAME_SHAPE = re.compile(r"[a-z0-9-]+\.[a-z0-9]+")       # use fullmatch; file_name_reason is the one door
EMPTY_FILE = "The file {name} is empty."
_LEVELS = {"blocks": "Block", "sequences": "Sequence", "items": "Item", "questions": "Question", "options": "Option"}


class ArchiveFileEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    name: str                                               # any other name becomes a reason; MAX_BODY bounds it
    size: int = Field(ge=0, le=2 ** 53 - 1)                # what a browser can count exactly


class ImportBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    document: dict[str, Any]
    files: list[ArchiveFileEntry] = Field(max_length=MAX_FILES)


@dataclass
class Checked:
    doc: ArchiveDoc | None
    reasons: list[str]
    notes: list[str] = field(default_factory=list)
    summary: dict[str, int] = field(default_factory=lambda: dict.fromkeys(
        ("blocks", "sequences", "items", "videos", "pages", "apps", "quizzes", "files", "bytes"), 0))
    course_name: str = ""
    label: str = ""
    made_by: str = ""
    max_quiz_attempts: int = 1


def _q(value: object) -> str:
    """A value quoted for a reason, never longer than MAX_ECHO."""
    text = str(value)
    return f"“{text if len(text) <= MAX_ECHO else text[:MAX_ECHO - 1] + '…'}”"


def _where(loc: tuple) -> tuple[str, str]:
    """('blocks', 1, 'title') → ('Block 2', 'title')."""
    parts, rest, i = [], [], 0
    while i < len(loc):
        key = loc[i]
        if key in _LEVELS and not rest and i + 1 < len(loc) and isinstance(loc[i + 1], int):
            parts.append(f"{_LEVELS[key]} {loc[i + 1] + 1}")
            i += 2
            continue
        if not parts and not rest and key in ("version", "course"):
            parts.append(key.capitalize())
        else:
            rest.append(str(key)[:MAX_ECHO])
        i += 1
    return " › ".join(parts) or "The archive", ".".join(rest)


def _line(loc: tuple, text: str) -> str:
    where, name = _where(loc)
    return f"{where}: {name} — {text}" if name else f"{where}: {text}"


class _Reasons:
    """Keeps the first MAX_ERRORS lines and only counts the rest."""

    def __init__(self, word: str = "problems") -> None:
        self.lines: list[str] = []
        self.total = 0
        self.word = word

    def append(self, line: str) -> None:
        self.total += 1
        if len(self.lines) < MAX_ERRORS:
            self.lines.append(line)

    def __bool__(self) -> bool:
        return self.total > 0

    def shown(self) -> list[str]:
        extra = self.total - len(self.lines)
        return self.lines + ([f"… and {extra} more {self.word}"] if extra else [])


def _bad_text(value: Any, loc: tuple, out: _Reasons) -> None:
    """NUL characters and lone surrogates, which the database cannot hold."""
    if isinstance(value, str):
        if "\x00" in value:
            out.append(_line(loc, "holds a NUL character"))
        try:
            value.encode("utf-8")
        except UnicodeEncodeError:
            out.append(_line(loc, "holds text that is not valid"))
    elif isinstance(value, dict):
        for k, v in value.items():
            _bad_text(v, (*loc, k), out)
    elif isinstance(value, list):
        for n, v in enumerate(value):
            _bad_text(v, (*loc, n), out)


def _title(title: str, loc: tuple, out: _Reasons) -> None:
    if not 1 <= len(title) <= 200:
        out.append(_line((*loc, "title"), "must be 1 to 200 characters"))


def _slug(slug: str, loc: tuple, seen: set[str], out: _Reasons) -> None:
    if len(slug) > 80 or not SLUG.fullmatch(slug):
        out.append(_line((*loc, "slug"), "is not a valid slug"))
    elif slug in seen:
        out.append(_line((*loc, "slug"), f"{_q(slug)} is used twice at this level"))
    seen.add(slug)


def _item(item: ArchiveItem, loc: tuple, names: set[str], out: _Reasons, notes: _Reasons, fmt: int) -> None:
    if item.type not in ITEM_TYPES:
        out.append(_line((*loc, "type"), f"{_q(item.type)} is not an item type"))
    app = item.type == "interactive_app"
    if app and item.content_md is not None:
        out.append(_line((*loc, "content_md"), "an interactive app holds no text"))
    if item.type == "video" and item.video_url is None:
        out.append(_line((*loc, "video_url"), "a video needs its link"))
    if item.type == "static_page" and item.content_md is None:
        out.append(_line((*loc, "content_md"), "a page needs its text"))
    if not app and item.script is not None:
        out.append(_line((*loc, "script"), "only an interactive app has a script"))
    if item.video_url is not None and (len(item.video_url) > 500
                                       or not item.video_url.startswith(("http://", "https://"))):
        out.append(_line((*loc, "video_url"), "must start with http:// or https:// and be at most 500 characters"))
    if item.script is not None:
        if not item.script.endswith(".js"):
            out.append(_line((*loc, "script"), f"{_q(item.script)} is not a .js file"))
        elif item.script not in names:
            out.append(_line((*loc, "script"), f"{_q(item.script)} is not in the archive"))
    if item.questions and item.type != "quiz":
        out.append(_line((*loc, "questions"), "only a quiz holds questions"))
    for qn, q in enumerate(item.questions):
        qloc = (*loc, "questions", qn)
        if q.type not in QUESTION_TYPES:
            out.append(_line((*qloc, "type"), f"{_q(q.type)} is not a question type"))
        if not q.text_md:
            out.append(_line((*qloc, "text_md"), "must not be empty"))
        if q.correct_text is not None and len(q.correct_text) > 500:
            out.append(_line((*qloc, "correct_text"), "must be at most 500 characters"))
        if q.precision is not None and not 0 <= q.precision <= 10:
            out.append(_line((*qloc, "precision"), "must be 0 to 10"))
        v = q.correct_numeric
        # adjusted() first: quantize() of a huge exponent overflows the decimal context; Postgres refuses a zero's
        if v is not None and (not -20 <= v.as_tuple().exponent <= 20 if v == 0
                              else v.adjusted() >= 10 or v != v.quantize(TEN_PLACES)):
            out.append(_line((*qloc, "correct_numeric"), "must have at most 10 digits before and 10 after the point"))
        if q.options and q.type in ("numeric_answer", "text_answer", "drag_and_drop"):
            out.append(_line((*qloc, "options"), "only a choice question has options"))
        _board(q, qloc, out)
        _kind(q, qloc, out, fmt)
        if q.type == "single_choice" and sum(o.is_correct for o in q.options) > 1:
            notes.append(_line((*qloc, "options"),
                               "a single-choice question with several correct options; publishing asks for one"))
        for on, o in enumerate(q.options):
            if not 1 <= len(o.text) <= 500:
                out.append(_line((*qloc, "options", on, "text"), "must be 1 to 500 characters"))


def _kind(q: ArchiveQuestion, qloc: tuple, out: _Reasons, fmt: int) -> None:
    """Format 4 carries text_kind and formula on every question; older formats never do."""
    sent = q.model_fields_set & {"text_kind", "formula"}
    if fmt < 4:
        for key in sorted(sent):
            out.append(_line((*qloc, key), f"is not part of archive format {fmt}"))
        return
    for key in ("text_kind", "formula"):
        if key not in sent:
            out.append(_line((*qloc, key), "is missing"))
    if q.text_kind not in ("plain", "math", "chem"):
        out.append(_line((*qloc, "text_kind"), f"{_q(q.text_kind)} is not a kind of text answer"))
        return
    if q.text_kind != "plain" and q.type != "text_answer":
        out.append(_line((*qloc, "text_kind"), "only a text answer can be a formula"))
    if q.text_kind != "math":
        if q.formula is not None:
            out.append(_line((*qloc, "formula"), "only a maths formula question has formula settings"))
        return
    problem = shape_problem(q.formula)
    if problem is None and (q.correct_text or "").strip(_SPACE):
        problem = settings_problem(q.correct_text, q.formula)
    if problem is not None:
        out.append(_line((*qloc, "formula"), problem))


def _board(q: ArchiveQuestion, qloc: tuple, out: _Reasons) -> None:
    """The draft API's board checks; the background's presence is checked with the other linked files."""
    if q.type != "drag_and_drop":
        if q.board is not None:
            out.append(_line((*qloc, "board"), "only a drag-and-drop question has a board"))
        return
    if q.board is None:
        out.append(_line((*qloc, "board"), "a drag-and-drop question needs its board"))
        return
    try:
        check_board(q.board.model_dump())
    except BoardError as exc:
        out.append(_line((*qloc, "board"), str(exc)))
    picture = q.board.background
    if picture is not None and picture.file.rsplit(".", 1)[-1] not in IMAGE_EXTENSIONS:
        out.append(_line((*qloc, "board", "background", "file"),
                         f"{_q(picture.file)} must be a png, jpg, jpeg or gif file"))


def _rules(doc: ArchiveDoc, names: set[str], out: _Reasons, notes: _Reasons) -> None:
    """The save rules of a draft, not of publishing; editor policy the platform once let through is a note."""
    if not 1 <= len(doc.version.label.strip()) <= 200:
        out.append(_line(("version", "label"), "must be 1 to 200 characters"))
    if not 1 <= doc.version.max_quiz_attempts <= 10:
        out.append(_line(("version", "max_quiz_attempts"), "must be 1 to 10"))
    if len(doc.course.name) > 200:
        out.append(_line(("course", "name"), "must be at most 200 characters"))
    if len(doc.made_by) > 100:
        out.append(_line(("made_by",), "must be at most 100 characters"))
    if len(doc.blocks) > MAX_BLOCKS:
        notes.append(f"The course has {len(doc.blocks)} blocks; the editor allows {MAX_BLOCKS} per version, "
                     f"so a block can be added only once fewer than {MAX_BLOCKS} remain.")
    for bn, b in enumerate(doc.blocks):
        if len(b.sequences) > MAX_SEQUENCES:
            notes.append(_line(("blocks", bn), f"it has {len(b.sequences)} sequences; the editor allows "
                               f"{MAX_SEQUENCES} per block, so a sequence can be added to it only once fewer than "
                               f"{MAX_SEQUENCES} remain"))
    block_slugs: set[str] = set()
    for bn, b in enumerate(doc.blocks):
        bloc = ("blocks", bn)
        _title(b.title, bloc, out)
        _slug(b.slug, bloc, block_slugs, out)
        if any(is_data_url(r) for r in extract_asset_filenames(b.info)):
            notes.append(_line((*bloc, "info"),
                               "holds an image pasted as a data: URL, which is kept in the text but not shown"))
        seq_slugs: set[str] = set()
        for sn, s in enumerate(b.sequences):
            sloc = (*bloc, "sequences", sn)
            _title(s.title, sloc, out)
            _slug(s.slug, sloc, seq_slugs, out)
            item_slugs: set[str] = set()
            for n, item in enumerate(s.items):
                iloc = (*sloc, "items", n)
                _title(item.title, iloc, out)
                _slug(item.slug, iloc, item_slugs, out)
                _item(item, iloc, names, out, notes, doc.format)


def file_name_reason(name: str) -> str | None:
    """Why a file name cannot be stored: every stored name has had this shape."""
    if len(name) > 255 or not _NAME_SHAPE.fullmatch(name):
        return (f"The file {_q(name)} has a name Mathion never stores "
                "(lowercase letters, digits and hyphens, then a dot and an extension).")
    if name.rsplit(".", 1)[1] not in ALLOWED_EXTENSIONS:
        return f"The file {_q(name)} is of a type the server does not accept."
    return None


def file_size_reason(name: str, size: int) -> str | None:
    """Why a file of this size cannot be in an archive."""
    if size == 0:
        return EMPTY_FILE.format(name=_q(name))
    if size > ARCHIVE_FILE_MAX:
        return (f"The file {_q(name)} is {math.ceil(size / MB)} MB; "
                f"an archive can carry files up to {ARCHIVE_FILE_MAX // MB} MB.")
    return None


def _files(files: list[ArchiveFileEntry], limits: Limits, out: _Reasons, notes: _Reasons) -> None:
    seen: set[str] = set()
    twice = {n for n, c in Counter(f.name for f in files).items() if c > 1}
    over = total = 0
    for f in files:
        refused = [r for r in (file_name_reason(f.name), file_size_reason(f.name, f.size)) if r]
        if f.name in seen:
            refused.append(f"The file {_q(f.name)} is listed twice.")
        seen.add(f.name)
        for r in refused:
            out.append(r)
        if refused or f.name in twice:                   # never "imported anyway" beside a refusal
            continue
        if sanitize_filename(f.name) != f.name:
            notes.append(f"The file {_q(f.name)} has a name an upload today would change; it keeps its name.")
        over += f.size > limits.max_file_bytes
        total += f.size
    if over:
        mb = limits.max_file_bytes // MB
        notes.append(f"1 file is over this site's limit of {mb} MB per file; it will be imported anyway." if over == 1
                     else f"{over} files are over this site's limit of {mb} MB per file; they will be imported anyway.")
    if total > limits.max_total_bytes:
        notes.append(f"The archive's files add up to more than this site's limit of {limits.max_total_bytes // MB} MB "
                     "per course version; they will be imported anyway, but the version cannot be duplicated, "
                     "and no file can be added to it, until the limit is raised or files are removed.")


def _linked(doc: ArchiveDoc) -> set[str]:
    names = extract_asset_filenames(doc.version.info_md or "")
    for b in doc.blocks:
        for s in b.sequences:
            for item in s.items:
                names |= extract_asset_filenames(item.content_md or "")
                for q in item.questions:
                    names |= extract_asset_filenames(q.text_md or "")
                    names |= extract_asset_filenames(q.explanation_md or "")
                    if q.board is not None and q.board.background is not None:
                        names.add(q.board.background.file)
    return names


def _summary(doc: ArchiveDoc, files: list[ArchiveFileEntry]) -> dict[str, int]:
    items = [i for b in doc.blocks for s in b.sequences for i in s.items]
    kinds = {"video": "videos", "static_page": "pages", "interactive_app": "apps", "quiz": "quizzes"}
    out = {"blocks": len(doc.blocks), "sequences": sum(len(b.sequences) for b in doc.blocks), "items": len(items),
           "videos": 0, "pages": 0, "apps": 0, "quizzes": 0, "files": len(files), "bytes": sum(f.size for f in files)}
    for i in items:
        if i.type in kinds:
            out[kinds[i.type]] += 1
    return out


def check_archive(body: ImportBody, limits: Limits) -> Checked:
    """What would break the draft as reasons, editor policy as notes; no database."""
    fmt = body.document.get("format")
    if type(fmt) is not int or fmt < 1:
        return Checked(None, [NOT_ARCHIVE])
    if fmt > FORMAT:
        return Checked(None, [NEWER])
    reasons = _Reasons()
    _bad_text(body.document, (), reasons)
    if reasons:
        return Checked(None, reasons.shown())
    try:
        # strict JSON: true is not 1 and "3" is not 3, while a numeric string keeps its digits
        doc = ArchiveDoc.model_validate_json(json.dumps(body.document), strict=True)
    except ValidationError as exc:
        if exc.error_count() > MAX_ERRORS:               # never expand millions of errors
            return Checked(None, [f"There are {exc.error_count()} problems in mathion-course.json, so it cannot be imported."])
        errors = exc.errors(include_url=False, include_context=False, include_input=False)
        return Checked(None, [_line(tuple(e["loc"]), e["msg"]) for e in errors])
    names = {f.name for f in body.files}
    notes = _Reasons("notes")
    _rules(doc, names, reasons, notes)
    _files(body.files, limits, reasons, notes)
    linked = _linked(doc)
    if any(is_data_url(n) for n in linked):
        reasons.append(DATA_URLS)
    missing = sorted(n for n in linked - names if not is_data_url(n))
    if missing:
        more = f", and {len(missing) - MAX_ERRORS} more" if len(missing) > MAX_ERRORS else ""
        reasons.append("The course links to files the archive does not hold: "
                       + ", ".join(_q(n) for n in missing[:MAX_ERRORS]) + more + ".")
    label = doc.version.label.strip()
    if label.startswith((ARCHIVE_UNFINISHED, OLX_UNFINISHED)):
        if doc.blocks:                                   # a draft with blocks reads as built
            notes.append(f"The label {_q(label)} starts like an unfinished import; the draft keeps it.")
        else:
            reasons.append(UNFINISHED_ARCHIVE)
    return Checked(doc, reasons.shown(), notes.shown(), _summary(doc, body.files), doc.course.name[:200],
                   doc.version.label.strip()[:200], doc.made_by[:100], doc.version.max_quiz_attempts)


def _write_item(db: Session, version_id: int, sequence_id: int, order: int, p: ArchiveItem,
                user_id: int, now: datetime) -> list[str]:
    """One item with its questions, written as duplicate writes them."""
    item = Item(sequence_id=sequence_id, title=p.title, slug=p.slug, order=order, type=p.type,
                video_url=p.video_url, content_md=None, content_html="", script_url=None)
    record_creation(item, user_id, now)
    db.add(item)
    db.flush()
    removed: list[str] = []
    if p.type == "interactive_app":
        item.script_url = p.script
        removed = sync_script_reference(db, version_id, item.id, p.script)
    else:
        item.content_md = p.content_md
        item.content_html = render_with_assets(db, version_id, p.content_md)
        sync_asset_references(db, version_id, [p.content_md], {"item_id": item.id})
    for qn, q in enumerate(p.questions, 1):
        question = Question(item_id=item.id, text_md=q.text_md, text_html=render_with_assets(db, version_id, q.text_md),
                            type=q.type, order=qn, explanation_md=q.explanation_md,
                            explanation_html=render_with_assets(db, version_id, q.explanation_md),
                            correct_numeric=q.correct_numeric, precision=q.precision, correct_text=q.correct_text)
        if q.board is not None:
            question.board = render_board(check_board(q.board.model_dump()))
        question.text_kind = q.text_kind
        question.formula = None if q.formula is None else clean_formula(q.formula)
        db.add(question)
        db.flush()
        refresh_frame(db, version_id, question)
        sync_question_references(db, version_id, question)
        for on, o in enumerate(q.options, 1):
            db.add(AnswerOption(question_id=question.id, text=o.text, is_correct=o.is_correct, order=on))
    return removed


def lock_archive_draft(db: Session, version_id: int, importer: int | None = None) -> CourseVersion:
    """Lock the empty archive draft as authoring writes do: the advisory lock, then the row; the build names its importer."""
    advisory.advisory_xact_lock(db, advisory.LOCK_NS_VERSION_INFO, version_id)
    version = lock_draft_row(db, version_id)
    if importer is not None:
        check_importer(db, version, importer)
    refuse_unless_empty(db, version)
    if not version.label.startswith(ARCHIVE_UNFINISHED):
        raise ApplyRefused(409, NOT_ARCHIVE_DRAFT)
    return version


def store_archive_file(db: Session, version_id: int, name: str, src: BinaryIO, user_id: int) -> Asset:
    """Store one archive file under its own name in the locked draft; written to disk before the commit."""
    src.seek(0, os.SEEK_END)
    size = src.tell()
    src.seek(0)
    reason = file_name_reason(name) or file_size_reason(name, size)
    if reason:
        raise ApplyRefused(400, reason)
    lock_archive_draft(db, version_id)
    if db.scalar(select(exists().where(Asset.version_id == version_id, Asset.filename == name))):
        raise ApplyRefused(409, f"Asset '{name}' already exists in this version")
    held = db.scalar(select(func.coalesce(func.sum(Asset.file_size), 0)).where(Asset.version_id == version_id))
    if held + size > UNPACKED_MAX:
        raise ApplyRefused(400, DRAFT_TOO_LARGE)
    folder = os.path.join(settings.asset_path, "courses", str(version_id))
    tmp = None
    try:
        try:
            os.makedirs(folder, exist_ok=True)
            fd, tmp = tempfile.mkstemp(dir=folder, prefix=".upload-", suffix=".tmp")
            written, solid = 0, False
            with os.fdopen(fd, "wb") as out:
                while chunk := src.read(MB):
                    written += len(chunk)
                    if written > ARCHIVE_FILE_MAX:        # the spooled file grew after it was measured
                        raise ApplyRefused(400, file_size_reason(name, written))
                    solid = solid or bool(chunk.strip())
                    out.write(chunk)
        except OSError:
            raise ApplyRefused(500, WRITE_FAILED) from None
        if not solid:
            raise ApplyRefused(400, EMPTY_FILE.format(name=_q(name)))
        asset = Asset(version_id=version_id, filename=name, file_size=written,
                      mime_type=get_mime_type(name.rsplit(".", 1)[1]), uploaded_by=user_id)
        db.add(asset)
        db.flush()                                       # the row lock keeps other inserts out until the commit
        try:
            os.replace(tmp, os.path.join(folder, name))
        except OSError:
            raise ApplyRefused(500, WRITE_FAILED) from None
        tmp = None
    finally:
        if tmp is not None:
            with contextlib.suppress(OSError):
                os.remove(tmp)
    asset_id = asset.id
    db.commit()
    db.expire_all()
    if db.get(CourseVersion, version_id) is None:        # deleted right after the commit
        raise ApplyRefused(404, "Version not found")
    fresh = db.get(Asset, asset_id)
    if fresh is None:
        raise ApplyRefused(404, "Asset not found")
    return fresh


def _moved(doc: ArchiveDoc, new_id: int) -> ArchiveDoc:
    """The document with its source version's own file addresses pointing at the new version."""
    old = doc.version.source_version_id
    if old is None:
        return doc
    doc = doc.model_copy(deep=True)

    def move(text):
        return move_own_addresses(text, old, new_id, doc.version.source_site, settings.base_url)
    doc.version.info_md = move(doc.version.info_md)
    for b in doc.blocks:
        b.info = move(b.info)
        for s in b.sequences:
            for i in s.items:
                i.content_md = move(i.content_md)
                for q in i.questions:
                    q.text_md = move(q.text_md)
                    q.explanation_md = move(q.explanation_md)
    return doc


def write_archive(db: Session, version: CourseVersion, doc: ArchiveDoc, files: list[ArchiveFileEntry],
                  user_id: int) -> list[str]:
    """Write a checked archive into the locked empty draft; returns script files to unlink after the commit."""
    version_id = version.id
    doc = _moved(doc, version_id)
    stored = dict(db.execute(select(Asset.filename, Asset.file_size).where(Asset.version_id == version_id)).all())
    missing = [f.name for f in files if stored.get(f.name) != f.size]
    if missing:
        more = f", and {len(missing) - MAX_ERRORS} more" if len(missing) > MAX_ERRORS else ""
        raise ApplyRefused(409, "These files of the archive are not in the draft as checked: "
                           + ", ".join(_q(n) for n in missing[:MAX_ERRORS]) + more + ".")
    removed: list[str] = []
    now = datetime.now(timezone.utc)
    for bn, pb in enumerate(doc.blocks, 1):
        block = Block(version_id=version_id, title=pb.title, slug=pb.slug, order=bn,
                      info=pb.info, info_html=render_markdown(pb.info or ""))
        record_creation(block, user_id, now)
        record_creation(block, user_id, now, TREE)
        db.add(block)
        db.flush()
        for sn, ps in enumerate(pb.sequences, 1):
            seq = Sequence(block_id=block.id, title=ps.title, slug=ps.slug, order=sn)
            record_creation(seq, user_id, now)
            db.add(seq)
            db.flush()
            for n, p in enumerate(ps.items, 1):
                removed += _write_item(db, version_id, seq.id, n, p, user_id, now)
    version.info_md = doc.version.info_md
    version.info_html = render_with_assets(db, version_id, doc.version.info_md)
    sync_asset_references(db, version_id, [doc.version.info_md], {"info_version_id": version_id})
    version.max_quiz_attempts = doc.version.max_quiz_attempts
    version.label = doc.version.label.strip()
    bump_content_updated_at(version)
    raise_numbers(version, version, user_id, now)
    db.flush()
    return removed
