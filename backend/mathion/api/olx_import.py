"""Open edX import: check a bundle, build it into a draft, report on and discard an unfinished draft."""
import base64
import os
import shutil

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from starlette.requests import ClientDisconnect
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ValidationError
from sqlalchemy import exists, func, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from mathion.api.dnd_files import draft_pictures
from mathion.api.draft_lock import lock_draft
from mathion.archive.format import ARCHIVE_UNFINISHED
from mathion.assets import commit_delete
from mathion.api.authz import require_course_admin
from mathion.api.lookups import get_or_404
from mathion.config import settings
from mathion.database import get_db
from mathion.dependencies import get_current_user
from mathion.models import Asset, Block, Course, CourseVersion
from mathion.api.change_marks import TREE, changed_after, mark_json, names_for, person_name
from mathion.models_auth import User
from mathion.olx.apply import NOT_IN_DRAFT, ApplyRefused, apply, check_importer
from mathion.olx.bundle import BuildBody, CheckBody
from mathion.olx.convert import UNFINISHED, convert, final_label
from mathion.olx.files import site_limits
from mathion.olx.report import ReportLine, _clean_line
from mathion.schemas import OlxBuildResponse, OlxCheckResponse

router = APIRouter(tags=["olx-import"])

MAX_BODY = 45 * 1024 * 1024
KEPT = "This import finished; the draft was kept."
LOCK_NOT_AVAILABLE = "55P03"
UNFINISHED_PREFIXES = (UNFINISHED, ARCHIVE_UNFINISHED)
MAX_ERRORS = 20
MAX_LOC = 100


def olx_course_admin(course_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> Course:
    try:
        course = get_or_404(db, Course, course_id)
        require_course_admin(db, user, course.id)
        db.expunge(course)
        return course
    finally:
        db.rollback()                                    # no connection held while the body streams


def olx_version_admin(version_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> int:
    try:
        version = get_or_404(db, CourseVersion, version_id)
        require_course_admin(db, user, version.course_id)
        if version.is_disabled:
            raise HTTPException(status_code=403, detail="Version is disabled")
        return version.id
    finally:
        db.rollback()


async def capped_body(request: Request) -> bytes:
    length = request.headers.get("content-length")
    if length is not None and not (length.isascii() and length.isdigit()):
        raise HTTPException(status_code=400, detail="Bad Content-Length")
    if length is not None and int(length) > MAX_BODY:
        raise HTTPException(status_code=413, detail="The import request is too large")
    data = bytearray()
    try:
        async for chunk in request.stream():
            data += chunk
            if len(data) > MAX_BODY:
                raise HTTPException(status_code=413, detail="The import request is too large")
    except ClientDisconnect:
        raise HTTPException(status_code=400, detail="The request ended early") from None
    return bytes(data)


async def course_body(request: Request, course: Course = Depends(olx_course_admin)) -> bytes:
    return await capped_body(request)                    # runs only after the admin check passed


async def version_body(request: Request, version_id: int = Depends(olx_version_admin)) -> tuple[int, bytes]:
    return version_id, await capped_body(request)


def _parse(model: type[BaseModel], raw: bytes):
    try:
        return model.model_validate_json(raw)
    except ValidationError as exc:
        count = exc.error_count()
        if count > MAX_ERRORS:                           # never expand millions of errors
            raise HTTPException(status_code=422, detail=[
                {"type": "too_many_errors", "loc": ["body"], "msg": f"{count} problems in the request body"}]) from None
        # no input and short locations: the answer stays small whatever was sent
        errors = exc.errors(include_url=False, include_context=False, include_input=False)
        cut = lambda part: part[:MAX_LOC] if isinstance(part, str) else part  # noqa: E731
        raise HTTPException(status_code=422, detail=[{**e, "loc": ["body", *map(cut, e["loc"])]} for e in errors]) from None


def _quoted(text: str) -> list[str]:
    """Each “…” from an opening quote to the next closing one, in one linear pass."""
    out, pos = [], 0
    while (start := text.find("“", pos)) >= 0 and (end := text.find("”", start + 1)) >= 0:
        out.append(text[start:end + 1])
        pos = end + 1
    return out


def _name(ln: ReportLine) -> str:
    found = _quoted(ln.text)
    return found[0] if found else "\0"


def _merged(server: list[ReportLine], browser: list[ReportLine], missing: set[str]) -> list[ReportLine]:
    """Drop server lines about a missing file that the browser already reported or that say it was uploaded."""
    told = {name for ln in browser for name in _quoted(ln.text)}
    gone = {_name(_clean_line(ReportLine("note", "", f"“{source}”"))) for source in missing}

    def drop(ln: ReportLine) -> bool:
        if ln.text.endswith(NOT_IN_DRAFT):
            return _name(ln) in told
        return " was uploaded as " in ln.text and _name(ln) in gone
    return [ln for ln in server if not drop(ln)]


def _lines(lines: list[ReportLine]) -> list[dict]:
    return [{"level": ln.level, "where": ln.where, "text": ln.text} for ln in lines]


@router.post("/api/courses/{course_id}/olx-import/check", response_model=OlxCheckResponse)
def check(raw: bytes = Depends(course_body), db: Session = Depends(get_db)):
    body = _parse(CheckBody, raw)
    limits = site_limits(db)
    db.rollback()
    plan = convert(body, limits)
    blockers = plan.report.blockers
    return OlxCheckResponse(
        summary=plan.summary, report=_lines(plan.report.lines()), blockers=_lines(blockers),
        uploads=[{"source": u.source, "target": u.target, "kind": u.kind, "size": u.size} for u in plan.uploads],
        linked=sorted(plan.linked_assets | plan.used_app_targets), max_quiz_attempts=plan.max_quiz_attempts,
        label=plan.label, blocking=bool(blockers),
        generated=[] if blockers else [{"target": name, "data": base64.b64encode(data).decode("ascii")}
                                       for name, data in plan.generated.items()],
    )


@router.post("/api/versions/{version_id}/olx-import/build", response_model=OlxBuildResponse)
def build(admin_body: tuple[int, bytes] = Depends(version_body), user: User = Depends(get_current_user),
          db: Session = Depends(get_db)):
    version_id, raw = admin_body
    user_id = user.id                                    # read before the rollback below
    body = _parse(BuildBody, raw)
    limits = site_limits(db)
    draft = draft_pictures(db, version_id)             # apply checks the files again under the lock
    db.rollback()
    plan = convert(body, limits, draft)
    check_importer(db, get_or_404(db, CourseVersion, version_id), user_id)   # after the conversion, before its 409
    db.rollback()
    if plan.report.blockers:
        blockers = _lines(plan.report.blockers)
        return JSONResponse(status_code=409, content={"detail": f"The import is blocked: {blockers[0]['text']}",
                                                      "blockers": blockers})
    try:
        removed = apply(plan, version_id, db, body.date, user_id)
        commit_delete(db, removed)                       # files go only after the commit
    except ApplyRefused as exc:
        db.rollback()
        raise HTTPException(status_code=exc.status, detail=exc.detail) from None
    except BaseException:
        db.rollback()
        raise
    browser = [_clean_line(ReportLine(ln.level, ln.where, ln.text)) for ln in body.report]
    kept = set(_merged(plan.report.lines(), browser, plan.not_uploaded)) | set(browser)
    report = [ln for ln in plan.report.lines(browser) if ln in kept]
    return OlxBuildResponse(report=_lines(report), label=final_label(plan.course_name, body.date))


def _course_admin_version(db: Session, user: User, version_id: int) -> None:
    version = get_or_404(db, CourseVersion, version_id)
    require_course_admin(db, user, version.course_id)


def _lock_nowait(db: Session, version_id: int) -> CourseVersion | None:
    """The version under a no-wait lock; None when it is gone."""
    return db.execute(select(CourseVersion).where(CourseVersion.id == version_id)
                      .with_for_update(nowait=True, key_share=True)
                      .execution_options(populate_existing=True)).scalar_one_or_none()


def _built(version: CourseVersion) -> bool:
    """Built: no longer a draft, or the unfinished prefix is gone (a build removes it)."""
    return version.state != "created" or not version.label.startswith(UNFINISHED_PREFIXES)


def _changed_mark(db: Session, version: CourseVersion, user_id: int) -> dict:
    """Who changed the draft since it was made: someone else first, then the caller, else nobody."""
    changer = changed_after(version, 0, user_id, TREE)
    if changer is not None:
        name = person_name(db.get(User, changer.by_id)) if changer.by_id is not None else None
        return {"no": changer.no, "by_id": changer.by_id, "by": name,
                "at": changer.at.isoformat() if changer.at else None}
    if not version.tree_change_no:
        return {"no": 0, "by_id": None, "by": None, "at": None}
    return mark_json(version, names_for(db, [version], [TREE]), TREE)


def _files_mark(db: Session, version: CourseVersion, user_id: int) -> dict | None:
    """A file uploaded by someone other than the draft's creator: its latest such uploader, else None."""
    creator = version.tree_changed_by_id               # at change number 0 the creator is the last writer
    rows = db.execute(select(Asset.uploaded_by, func.max(Asset.uploaded_at))
                      .where(Asset.version_id == version.id).group_by(Asset.uploaded_by)).all()
    if creator is None:                                # no creator known: files from two or more people
        others = [(b, a) for b, a in rows if b != user_id] if len(rows) > 1 else []
    else:
        others = [(b, a) for b, a in rows if b != creator]
    if not others:
        return None
    by, at = max(others, key=lambda r: r[1])
    name = person_name(db.get(User, by)) if by is not None else None
    return {"no": version.tree_change_no or 0, "by_id": by, "by": name, "at": at.isoformat() if at else None}


@router.get("/api/versions/{version_id}/olx-import/status")
def status(version_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    try:
        _course_admin_version(db, user, version_id)
        try:
            version = _lock_nowait(db, version_id)
        except OperationalError as exc:
            if getattr(exc.orig, "sqlstate", None) != LOCK_NOT_AVAILABLE:
                raise
            return {"state": "running"}
        if version is None:                              # discarded after the admin check
            raise HTTPException(status_code=404, detail="Version not found")
        # a build sets the final label, so a built draft with no blocks is still built
        if _built(version):
            return {"state": "built"}
        if changed_after(version, 0, user.id, TREE) is not None:
            return {"state": "changed", "change": _changed_mark(db, version, user.id)}
        has_block = db.scalar(select(exists().where(Block.version_id == version_id)))
        return {"state": "built" if has_block else "empty"}
    finally:
        db.rollback()


@router.post("/api/versions/{version_id}/olx-import/discard", status_code=204)
def discard(version_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> Response:
    lock_draft(db, version_id)                         # as authoring writes, before any row
    _course_admin_version(db, user, version_id)
    version = db.execute(
        select(CourseVersion).where(CourseVersion.id == version_id)
        .with_for_update().execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if version is None:
        db.rollback()
        raise HTTPException(status_code=404, detail="Version not found")
    if version.is_disabled:
        db.rollback()
        raise HTTPException(status_code=403, detail="Version is disabled")
    built = _built(version)
    # another admin's upload is kept too; after a tree change the changer is named instead
    files = None if built or version.tree_change_no else _files_mark(db, version, user.id)
    if built or files or version.tree_change_no or db.scalar(select(exists().where(Block.version_id == version_id))):
        change = mark_json(version, names_for(db, [version], [TREE]), TREE) if built else files or _changed_mark(db, version, user.id)
        db.rollback()
        return JSONResponse(status_code=409, content={"detail": KEPT, "error_code": "import_kept",
                                                      "reason": "built" if built else "changed", "change": change})
    db.delete(version)
    db.commit()
    shutil.rmtree(os.path.join(settings.asset_path, "courses", str(version_id)), ignore_errors=True)
    return Response(status_code=204)
