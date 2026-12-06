"""Upload of a course archive: check it, then build it into an empty draft."""
from fastapi import APIRouter, Depends, HTTPException, UploadFile
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from mathion.api.olx_import import _parse, course_body, olx_version_admin, version_body
from mathion.archive.importing import ImportBody, check_archive, lock_archive_draft, store_archive_file, write_archive
from mathion.assets import commit_delete
from mathion.database import get_db
from mathion.dependencies import get_current_user
from mathion.olx.files import site_limits
from mathion.models_auth import User
from mathion.olx.apply import ApplyRefused
from mathion.schemas import ArchiveCheckResponse, AssetResponse

router = APIRouter(tags=["archive-import"])


@router.post("/api/courses/{course_id}/archive-import/check", response_model=ArchiveCheckResponse)
def check(raw: bytes = Depends(course_body), db: Session = Depends(get_db)):
    body = _parse(ImportBody, raw)
    limits = site_limits(db)
    db.rollback()
    c = check_archive(body, limits)
    return ArchiveCheckResponse(blocking=bool(c.reasons), reasons=c.reasons, notes=c.notes, summary=c.summary,
                                course_name=c.course_name, label=c.label, made_by=c.made_by,
                                max_quiz_attempts=c.max_quiz_attempts)


@router.post("/api/versions/{version_id}/archive-import/build")
def build(admin_body: tuple[int, bytes] = Depends(version_body), user: User = Depends(get_current_user),
          db: Session = Depends(get_db)) -> dict:
    version_id, raw = admin_body
    body = _parse(ImportBody, raw)
    try:
        limits = site_limits(db)
        version = lock_archive_draft(db, version_id, user.id)   # held during the check, so a status call says running
        c = check_archive(body, limits)
        if c.reasons or c.doc is None:
            db.rollback()
            return JSONResponse(status_code=409, content={"detail": f"The import is blocked: {c.reasons[0]}"})
        removed = write_archive(db, version, c.doc, body.files, user.id)
        commit_delete(db, removed)                       # commits; files go only after the commit
    except ApplyRefused as exc:
        db.rollback()
        raise HTTPException(status_code=exc.status, detail=exc.detail) from None
    except BaseException:
        db.rollback()
        raise
    return {"label": c.doc.version.label.strip()}


@router.post("/api/versions/{version_id}/archive-import/files", status_code=201, response_model=AssetResponse)
def upload_file(file: UploadFile, version_id: int = Depends(olx_version_admin),
                user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """One archive file, kept under its own name and outside this site's limits."""
    try:
        return store_archive_file(db, version_id, file.filename or "", file.file, user.id)
    except ApplyRefused as exc:
        db.rollback()
        raise HTTPException(status_code=exc.status, detail=exc.detail) from None
    except BaseException:
        db.rollback()
        raise
