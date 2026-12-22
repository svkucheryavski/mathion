"""Export a course version: its archive document, its files, and the archive's name."""
import io
import json
import os
import tarfile
import time
from collections.abc import Iterator
from dataclasses import dataclass

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from mathion.api.version_clone import collect_referenced_filenames
from mathion.archive import importing
from mathion.archive.format import (
    ASSET_DIR, DOC_NAME, FORMAT, ArchiveBlock, ArchiveCourse, ArchiveDoc, ArchiveItem, ArchiveOption,
    ArchiveQuestion, ArchiveSequence, ArchiveVersion,
)
from mathion.config import settings
from mathion.dnd.board import without_html
from mathion.models import Asset, Block, CourseVersion, Item, Question, Sequence
from mathion.olx.files import site_limits

TOO_LARGE = "This version is too large for one archive: "
UNFINISHED_VERSION = "This version is an unfinished import; finish it or delete it first."


@dataclass(frozen=True)
class ArchiveFile:
    filename: str
    path: str
    mtime: float
    size: int | None = None                              # as checked; the stream stops if the disk differs
    empty: bool = False


def _question(q: Question) -> ArchiveQuestion:
    return ArchiveQuestion(
        type=q.type, text_md=q.text_md, explanation_md=q.explanation_md,
        correct_numeric=q.correct_numeric, precision=q.precision, correct_text=q.correct_text,
        options=[ArchiveOption(text=o.text, is_correct=o.is_correct) for o in q.options],
        board=None if q.board is None else without_html(q.board),
        text_kind=q.text_kind, formula=q.formula,
    )


def _item(i: Item) -> ArchiveItem:
    app = i.type == "interactive_app"
    return ArchiveItem(
        title=i.title, slug=i.slug, type=i.type,
        content_md=None if app else i.content_md, video_url=i.video_url,
        script=i.script_url if app else None,
        questions=[_question(q) for q in i.questions],
    )


def build_document(db: Session, version: CourseVersion) -> ArchiveDoc:
    blocks = db.execute(
        select(Block).where(Block.version_id == version.id).order_by(Block.order, Block.id)
        .options(selectinload(Block.sequences).selectinload(Sequence.items)
                 .selectinload(Item.questions).selectinload(Question.options))
    ).scalars().all()
    course = version.course
    return ArchiveDoc(
        format=FORMAT, made_by=settings.version,
        course=ArchiveCourse(name=course.name, slug=course.slug, description=course.description),
        version=ArchiveVersion(label=version.label, info_md=version.info_md,
                               max_quiz_attempts=version.max_quiz_attempts, source_version_id=version.id,
                               source_site=settings.base_url),
        blocks=[
            ArchiveBlock(title=b.title, slug=b.slug, info=b.info, sequences=[
                ArchiveSequence(title=s.title, slug=s.slug, items=[_item(i) for i in s.items])
                for s in b.sequences
            ])
            for b in blocks
        ],
    )


def document_bytes(doc: ArchiveDoc) -> bytes:
    return json.dumps(doc.model_dump(mode="json"), ensure_ascii=False, indent=2).encode("utf-8")


def _empty(path: str) -> bool:
    """Only whitespace, read up to the first other byte."""
    with open(path, "rb") as fh:
        size = 512                                       # a real file answers in its first block
        while chunk := fh.read(size):
            if chunk.strip():
                return False
            size = 64 * 1024
    return True


def _on_disk(f: ArchiveFile) -> ArchiveFile | None:
    try:
        return ArchiveFile(f.filename, f.path, f.mtime, os.stat(f.path).st_size, _empty(f.path))
    except OSError:                                      # gone or unreadable since it was listed
        return None


def preflight(db: Session, version: CourseVersion) -> list[ArchiveFile]:
    """Every file of the version with its size and emptiness on disk, or 409 when the text or the disk lacks one."""
    # sorted in Python: the database's collation may order hyphens differently
    assets = sorted(db.execute(select(Asset).where(Asset.version_id == version.id)).scalars().all(),
                    key=lambda a: a.filename)
    dangling = collect_referenced_filenames(db, version) - {a.filename for a in assets}
    if dangling:
        raise HTTPException(status_code=409,
                            detail="This version links to files it does not hold: "
                            + ", ".join(n if len(n) <= 100 else n[:100] + "…" for n in sorted(dangling)))
    folder = os.path.join(settings.asset_path, "courses", str(version.id))
    files = [ArchiveFile(a.filename, os.path.join(folder, a.filename), a.uploaded_at.timestamp()) for a in assets]
    found = {f.filename: _on_disk(f) if os.path.isfile(f.path) else None for f in files}
    missing = [n for n, f in found.items() if f is None]
    if missing:
        raise HTTPException(status_code=409,
                            detail="These files of the version are missing on the server: " + ", ".join(missing))
    return list(found.values())


def unpacked_size(doc_len: int, files: list[tuple[str, int]]) -> int:
    """The tar stream's length before gzip, as stream_archive writes it and the browser counts it."""
    total = 0
    for name, size in [(DOC_NAME, doc_len), *((ASSET_DIR + n, z) for n, z in files)]:
        header = _info(name, size, 0).tobuf(tarfile.PAX_FORMAT, tarfile.ENCODING, "surrogateescape")
        total += len(header) + -(-size // tarfile.BLOCKSIZE) * tarfile.BLOCKSIZE
    total += 2 * tarfile.BLOCKSIZE                       # the end blocks
    return -(-total // tarfile.RECORDSIZE) * tarfile.RECORDSIZE


def refuse_unless_uploadable(db: Session, doc: bytes, files: list[ArchiveFile]) -> None:
    """409 with Upload's own sentence unless this archive passes Check and the browser's caps."""
    def refuse(detail: str) -> None:
        raise HTTPException(status_code=409, detail=detail)

    if len(files) > importing.MAX_FILES:                 # first: the check's body model caps the list
        refuse(TOO_LARGE + "it holds more than 20 000 files.")
    if len(doc) > importing.TEXT_MAX:                    # before parsing it again
        refuse(TOO_LARGE + "its course text is over 40 MB.")
    entries = [{"name": f.filename, "size": f.size} for f in files]
    document = json.loads(doc)
    c = importing.check_archive(importing.ImportBody(document=document, files=entries), site_limits(db))
    if c.reasons:                                        # Download names the version, not an archive
        refuse(UNFINISHED_VERSION if c.reasons[0] == importing.UNFINISHED_ARCHIVE else c.reasons[0])
    for f in files:
        if f.empty:
            refuse(importing.file_size_reason(f.filename, 0))
    compact = json.dumps({"document": document, "files": entries}, separators=(",", ":"), ensure_ascii=False)
    if len(compact.encode("utf-8")) > importing.TEXT_MAX:
        refuse(TOO_LARGE + "its course text is over 40 MB.")
    if unpacked_size(len(doc), [(f.filename, f.size) for f in files]) > importing.UNPACKED_MAX:
        refuse(TOO_LARGE + "it unpacks to more than 5 GB.")


def archive_filename(course_slug: str, version_id: int) -> str:
    return f"{course_slug}-v{version_id}.tar.gz"


class _Sink:
    """Collects what tarfile writes until the stream hands it on."""

    def __init__(self) -> None:
        self.buf = bytearray()

    def write(self, data: bytes) -> int:
        self.buf += data
        return len(data)

    def take(self) -> memoryview:
        out, self.buf = self.buf, bytearray()
        return memoryview(out)


def _info(name: str, size: int, mtime: float) -> tarfile.TarInfo:
    info = tarfile.TarInfo(name)
    info.size, info.mtime, info.mode = size, int(mtime), 0o644
    return info


def stream_archive(doc: bytes, files: list[ArchiveFile]) -> Iterator[memoryview]:
    """The tar.gz, one entry at a time; a file that cannot be opened, or changed size since the check, stops it."""
    sink = _Sink()
    # level 6: level 9 is much slower and gains almost nothing on images and scripts
    with tarfile.open(fileobj=sink, mode="w|gz", compresslevel=6) as tar:
        tar.addfile(_info(DOC_NAME, len(doc), time.time()), io.BytesIO(doc))
        if chunk := sink.take():
            yield chunk
        for f in files:
            with open(f.path, "rb") as fh:
                size = os.fstat(fh.fileno()).st_size
                if f.size is not None and size != f.size:
                    raise OSError(f"{f.filename} changed after the check")
                tar.addfile(_info(ASSET_DIR + f.filename, size, f.mtime), fh)
            if chunk := sink.take():
                yield chunk
    if chunk := sink.take():
        yield chunk
