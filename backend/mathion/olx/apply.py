"""Write a converted plan into a draft version, inside the caller's transaction."""
import hmac
from datetime import date, datetime, timezone

from sqlalchemy import exists, select
from sqlalchemy.orm import Session

from mathion.api import advisory
from mathion.api.change_marks import TREE, check_base, raise_numbers, record_creation
from mathion.api.asset_render import render_with_assets, sync_asset_references, sync_script_reference
from mathion.api.dnd_files import asset_path, draft_picture, refresh_frame, sync_question_references
from mathion.api.text_utils import bump_content_updated_at
from mathion.dnd.board import render_board
from mathion.models import AnswerOption, Asset, Block, CourseVersion, Item, Question, Sequence
from mathion.olx.convert import Plan, PlanItem, final_label


NOT_IN_DRAFT = "was not uploaded, so it is not in the draft"
OTHER_IN_DRAFT = "was not used: the draft holds another file under its name"


class ApplyRefused(Exception):
    def __init__(self, status: int, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.detail = detail


def _before_lock() -> None:
    """Test seam: runs after authorisation, before the version lock."""


def lock_draft_row(db: Session, version_id: int) -> CourseVersion:
    version = db.execute(
        select(CourseVersion).where(CourseVersion.id == version_id)
        .with_for_update().execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if version is None:
        raise ApplyRefused(404, "Version not found")
    return version


def check_importer(db: Session, version: CourseVersion, user_id: int) -> None:
    """A build is refused when someone else changed the draft since it was made."""
    check_base(db, version, 0, user_id, "version", TREE)


def refuse_unless_empty(db: Session, version: CourseVersion) -> None:
    version_id = version.id
    if version.is_disabled:
        raise ApplyRefused(403, "Version is disabled")
    if version.state != "created":
        raise ApplyRefused(409, "Can only import into a draft version")
    if db.scalar(select(exists().where(Block.version_id == version_id))):
        raise ApplyRefused(409, "This draft already has content; import into a new draft")


def _read_start(path: str, n: int) -> bytes | None:
    try:
        with open(path, "rb") as f:
            return f.read(n)
    except (OSError, ValueError):
        return None


def _drawn_ok(version_id: int, name: str, size: int | None, expected: bytes) -> bool:
    """The draft holds exactly the picture the check drew; only a file of its size is read."""
    if size != len(expected):
        return False
    data = _read_start(asset_path(version_id, name), len(expected) + 1)
    return data is not None and hmac.compare_digest(data, expected)


def _files(plan: Plan, version_id: int, db: Session) -> None:
    rows = db.execute(select(Asset.filename, Asset.file_size).where(Asset.version_id == version_id)).all()
    stored = {name: size for name, size in rows}
    drawn = sorted(name for name, data in plan.generated.items() if not _drawn_ok(version_id, name, stored.get(name), data))
    if drawn:
        raise ApplyRefused(409, "These pictures changed in the draft while the import was being built: "
                                + ", ".join(drawn) + "; delete the unfinished draft and import again")
    planned = {u.target: u.size for u in plan.uploads}
    # a file of another size is not the one the check planned
    present = {name for name, size in stored.items() if planned.get(name, size) == size}
    # a background that arrived after the conversion read the draft was converted without its size
    missing = sorted(((plan.linked_assets | plan.used_app_targets) - present) | plan.unread_backgrounds)
    if missing:
        raise ApplyRefused(409, "These files are linked from the course but are not in the draft as checked: " + ", ".join(missing))
    for upload in plan.uploads:
        if upload.target not in present:
            plan.not_uploaded.add(upload.source)
            why = NOT_IN_DRAFT if upload.target not in stored else OTHER_IN_DRAFT
            plan.report.add("skipped", "", f"The file “{upload.source}” {why}")


def _pictures(plan: Plan, version_id: int, db: Session) -> None:
    """Refuse when a picture the boards were made from changed in the draft since it was read."""
    asked = set(plan.pictures_read) | plan.pictures_absent
    if not asked:
        return
    ids = dict(db.execute(select(Asset.filename, Asset.id).where(Asset.version_id == version_id,
                                                               Asset.filename.in_(asked))).all())
    changed = sorted({name for name, seen in plan.pictures_read.items()
                      if name not in ids or plan.picture_ids.get(name, ids[name]) != ids[name]   # replaced by another file
                      or draft_picture(version_id, name) != seen} | (plan.pictures_absent & set(ids)))
    if changed:
        raise ApplyRefused(409, "These pictures changed in the draft while the import was being built: "
                                + ", ".join(changed) + "; delete the unfinished draft and import again")


def _item(db: Session, version_id: int, sequence_id: int, order: int, p: PlanItem, user_id: int, now: datetime,
          drawn: dict[str, bytes]) -> list[str]:
    item = Item(sequence_id=sequence_id, title=p.title, slug=p.slug, order=order, type=p.type,
                content_md=p.content_md, content_html="", video_url=p.video_url, script_url=p.app_target)
    record_creation(item, user_id, now)
    db.add(item)
    db.flush()
    # the same steps as the item and question editors
    item.content_html = render_with_assets(db, version_id, p.content_md)
    sync_asset_references(db, version_id, [p.content_md], {"item_id": item.id})
    removed = sync_script_reference(db, version_id, item.id, p.app_target) if p.app_target else []
    for qn, q in enumerate(p.questions, 1):
        question = Question(item_id=item.id, text_md=q.text_md, text_html=render_with_assets(db, version_id, q.text_md),
                            type=q.type, order=qn, explanation_md=q.explanation_md,
                            explanation_html=render_with_assets(db, version_id, q.explanation_md),
                            correct_numeric=q.correct_numeric, precision=q.precision, correct_text=q.correct_text,
                            board=render_board(q.board) if q.board is not None else None,
                            text_kind=q.text_kind, formula=q.formula)
        db.add(question)
        db.flush()
        if not (q.board and q.board["background"] and q.board["background"]["file"] in drawn):
            refresh_frame(db, version_id, question)    # a drawn picture was checked by content above
        sync_question_references(db, version_id, question)
        for on, o in enumerate(q.options, 1):
            db.add(AnswerOption(question_id=question.id, text=o.text, is_correct=o.is_correct, order=on))
    return removed


def apply(plan: Plan, version_id: int, db: Session, day: date, user_id: int) -> list[str]:
    """Create the plan's content; returns script files to unlink after the caller commits."""
    _before_lock()
    advisory.advisory_xact_lock(db, advisory.LOCK_NS_VERSION_INFO, version_id)   # as authoring writes, before the row
    version = lock_draft_row(db, version_id)
    check_importer(db, version, user_id)
    refuse_unless_empty(db, version)
    _files(plan, version_id, db)
    _pictures(plan, version_id, db)
    removed: list[str] = []
    now = datetime.now(timezone.utc)
    for bn, pb in enumerate(plan.blocks, 1):
        block = Block(version_id=version_id, title=pb.title, slug=pb.slug, order=bn, info="", info_html="")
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
                removed += _item(db, version_id, seq.id, n, p, user_id, now, plan.generated)
    version.label = final_label(plan.course_name, day)
    bump_content_updated_at(version)
    raise_numbers(version, version, user_id, now)
    db.flush()
    return removed
