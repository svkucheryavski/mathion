"""Live preview: a version's student content for its course admins, any state, nothing saved."""
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from mathion.api.content import build_version_content
from mathion.database import get_db
from mathion.dependencies import get_current_user
from mathion.models import CourseAdmin, CourseVersion
from mathion.models_auth import User

router = APIRouter(tags=["preview"])


def preview_version(db: Session, user: User, version_id: int) -> CourseVersion:
    """The version if this user may preview it; access is checked before the disabled state."""
    version = db.execute(
        select(CourseVersion).options(joinedload(CourseVersion.course)).where(CourseVersion.id == version_id)
    ).scalar_one_or_none()
    if not version:
        raise HTTPException(status_code=404, detail="Version not found")
    if not user.is_superuser and db.execute(
        select(CourseAdmin).where(CourseAdmin.course_id == version.course_id, CourseAdmin.user_id == user.id)
    ).scalar_one_or_none() is None:
        raise HTTPException(status_code=403, detail="Access denied")
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="This version is disabled")
    return version


@router.get("/api/preview/versions/{version_id}/content")
def get_preview_content(version_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    version = preview_version(db, user, version_id)
    return {**build_version_content(db, version), "preview_label": version.label or f"v. {version.id}"}
