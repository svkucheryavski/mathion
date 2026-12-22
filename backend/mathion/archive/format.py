"""The course archive's document: mathion-course.json beside assets/<filename>."""
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, field_serializer

from mathion.dnd.board import BoardShape as ArchiveBoard

FORMAT = 4                                             # 2: source_version_id and source_site; 3: board; 4: text_kind
DOC_NAME = "mathion-course.json"
ASSET_DIR = "assets/"
ARCHIVE_UNFINISHED = "Archive (unfinished): "
# Its files come only from the archive (its own route), so another file cannot pass as one of them.
ARCHIVE_DRAFT_UPLOAD = "This draft is an unfinished archive import; finish it or delete it first."
ARCHIVE_DRAFT_COPY = "An unfinished archive import starts empty; its files come from the archive."


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ArchiveOption(_Strict):
    text: str
    is_correct: bool


class ArchiveQuestion(_Strict):
    type: str
    text_md: str
    explanation_md: str | None
    correct_numeric: Decimal | None
    precision: int | None
    correct_text: str | None
    options: list[ArchiveOption]
    board: ArchiveBoard | None = None                  # drag_and_drop only (format 3)
    text_kind: str = "plain"                           # format 4: both keys on every question
    formula: dict | None = None

    @field_serializer("correct_numeric")
    def _plain(self, v: Decimal | None) -> str | None:
        """Plain digits, never E-notation."""
        return None if v is None else format(v, "f")


class ArchiveItem(_Strict):
    title: str
    slug: str
    type: str
    content_md: str | None
    video_url: str | None
    script: str | None
    questions: list[ArchiveQuestion]


class ArchiveSequence(_Strict):
    title: str
    slug: str
    items: list[ArchiveItem]


class ArchiveBlock(_Strict):
    title: str
    slug: str
    info: str
    sequences: list[ArchiveSequence]


class ArchiveCourse(_Strict):
    name: str
    slug: str
    description: str


class ArchiveVersion(_Strict):
    label: str
    info_md: str
    max_quiz_attempts: int
    source_version_id: int | None = None               # its own file addresses name this id (format 2)
    source_site: str | None = None                     # and this site (format 2)


class ArchiveDoc(_Strict):
    format: int
    made_by: str
    course: ArchiveCourse
    version: ArchiveVersion
    blocks: list[ArchiveBlock]
