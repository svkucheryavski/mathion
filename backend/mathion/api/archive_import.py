"""Upload of a course archive: check it before a draft is made."""
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from mathion.api.olx_import import _limits, _parse, course_body
from mathion.archive.importing import ImportBody, check_archive
from mathion.database import get_db
from mathion.schemas import ArchiveCheckResponse

router = APIRouter(tags=["archive-import"])


@router.post("/api/courses/{course_id}/archive-import/check", response_model=ArchiveCheckResponse)
def check(raw: bytes = Depends(course_body), db: Session = Depends(get_db)):
    body = _parse(ImportBody, raw)
    limits = _limits(db)
    db.rollback()
    c = check_archive(body, limits)
    return ArchiveCheckResponse(blocking=bool(c.reasons), reasons=c.reasons, summary=c.summary,
                                course_name=c.course_name, label=c.label, made_by=c.made_by,
                                max_quiz_attempts=c.max_quiz_attempts)
