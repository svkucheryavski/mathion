"""Upload of a course archive: check it, then build it into an empty draft."""
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from mathion.api.olx_import import _limits, _parse, course_body, version_body
from mathion.archive.importing import ImportBody, check_archive, lock_archive_draft, write_archive
from mathion.assets import commit_delete
from mathion.database import get_db
from mathion.olx.apply import ApplyRefused
from mathion.schemas import ArchiveCheckResponse

router = APIRouter(tags=["archive-import"])


@router.post("/api/courses/{course_id}/archive-import/check", response_model=ArchiveCheckResponse)
def check(raw: bytes = Depends(course_body), db: Session = Depends(get_db)):
    body = _parse(ImportBody, raw)
    limits = _limits(db)
    db.rollback()
    c = check_archive(body, limits)
    return ArchiveCheckResponse(blocking=bool(c.reasons), reasons=c.reasons, notes=c.notes, summary=c.summary,
                                course_name=c.course_name, label=c.label, made_by=c.made_by,
                                max_quiz_attempts=c.max_quiz_attempts)


@router.post("/api/versions/{version_id}/archive-import/build")
def build(admin_body: tuple[int, bytes] = Depends(version_body), db: Session = Depends(get_db)) -> dict:
    version_id, raw = admin_body
    body = _parse(ImportBody, raw)
    try:
        limits = _limits(db)
        version = lock_archive_draft(db, version_id)     # held during the check, so a status call says running
        c = check_archive(body, limits)
        if c.reasons or c.doc is None:
            db.rollback()
            return JSONResponse(status_code=409, content={"detail": f"The import is blocked: {c.reasons[0]}"})
        removed = write_archive(db, version, c.doc, body.files)
        commit_delete(db, removed)                       # commits; files go only after the commit
    except ApplyRefused as exc:
        db.rollback()
        raise HTTPException(status_code=exc.status, detail=exc.detail) from None
    except BaseException:
        db.rollback()
        raise
    return {"label": c.doc.version.label.strip()}
