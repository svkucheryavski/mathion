import os
import shutil
import tempfile

from fastapi import APIRouter, Depends, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import delete as sa_delete, exists, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from mathion.api.asset_refs import mini_project_links, rebuild_version_references, student_may_get
from mathion.api.draft_lock import lock_draft
from mathion.api.lookups import get_or_404
from mathion.api.authz import has_run_pinned_to_version, require_course_admin
from mathion.archive.format import ARCHIVE_DRAFT_UPLOAD, ARCHIVE_UNFINISHED
from mathion.assets import commit_delete, get_mime_type, sanitize_filename, validate_extension
from mathion.config import settings
from mathion.database import get_db
from mathion.dependencies import get_current_user
from mathion.models import Asset, AssetReference, Block, CourseAdmin, CourseVersion
from mathion.models_auth import StudentEnrollment, User
from mathion.schemas import AssetResponse
from mathion.site_settings import file_over_limit, load as load_site, total_over_limit

router = APIRouter(tags=["assets"])

# Polish 3 D84: the course-file types the browser shows in the tab.
INLINE_MIME = frozenset({"application/pdf", "image/png", "image/jpeg", "image/gif"})

ARCHIVED_FILES = "Cannot change files in archived versions"


def _asset_dir(version_id: int) -> str:
    return os.path.join(settings.asset_path, "courses", str(version_id))


@router.post("/api/versions/{version_id}/assets", status_code=201, response_model=AssetResponse)
def upload_asset(
    version_id: int,
    file: UploadFile,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    version = get_or_404(db, CourseVersion, version_id)
    require_course_admin(db, user, version.course_id)
    lock_draft(db, version_id)                         # saves wait, so the rebuilt references hold
    version = get_or_404(db, CourseVersion, version_id)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    if version.state == "archived":
        raise HTTPException(status_code=409, detail=ARCHIVED_FILES)
    if version.label.startswith(ARCHIVE_UNFINISHED) and version.state == "created" \
            and not db.scalar(select(exists().where(Block.version_id == version_id))):
        raise HTTPException(status_code=409, detail=ARCHIVE_DRAFT_UPLOAD)

    if not file.filename:
        raise HTTPException(status_code=400, detail="No filename provided")

    ext = validate_extension(file.filename)
    if ext is None:
        raise HTTPException(status_code=400, detail=f"File extension not allowed: {file.filename}")

    site = load_site(db)
    content = file.file.read(site.max_file_bytes + 1)  # bounded, like the other upload paths (D11)
    if len(content) > site.max_file_bytes:
        raise HTTPException(status_code=400, detail=file_over_limit(site))
    if not content.strip():
        raise HTTPException(status_code=400, detail="Uploaded file is empty")

    # Check total version size
    current_total = db.scalar(
        select(func.coalesce(func.sum(Asset.file_size), 0)).where(Asset.version_id == version_id)
    )
    if current_total + len(content) > site.max_total_bytes:
        raise HTTPException(status_code=400, detail=total_over_limit(site, "version"))

    filename = sanitize_filename(file.filename)
    mime_type = get_mime_type(ext)

    asset = Asset(
        version_id=version_id,
        filename=filename,
        file_size=len(content),
        mime_type=mime_type,
        uploaded_by=user.id,
    )
    db.add(asset)
    try:
        db.flush()
        asset_id = asset.id
    except IntegrityError:
        db.rollback()
        get_or_404(db, CourseVersion, version_id)
        raise HTTPException(status_code=409, detail=f"Asset '{filename}' already exists in this version")
    rebuild_version_references(db, version_id)         # a replaced file is used again where its name is

    # Row flushed, not committed: the file goes on disk first (temp + rename), then the commit.
    dirpath = _asset_dir(version_id)
    filepath = os.path.join(dirpath, filename)
    tmp_path: str | None = None
    try:
        os.makedirs(dirpath, exist_ok=True)
        fd, tmp_path = tempfile.mkstemp(dir=dirpath, prefix=".upload-", suffix=".tmp")
        with os.fdopen(fd, "wb") as f:
            f.write(content)
        os.replace(tmp_path, filepath)
        tmp_path = None
    except Exception:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        db.rollback()
        raise HTTPException(status_code=500, detail="Failed to write asset to disk")
    from mathion.api.dnd_files import refresh_frames_for_file   # here: dnd_files imports this module
    refresh_frames_for_file(db, version_id, filename)  # read after the new bytes are in place
    db.commit()

    # A version deleted right after the commit leaves no folder behind.
    db.expire_all()
    if db.get(CourseVersion, version_id) is None:
        shutil.rmtree(dirpath, ignore_errors=True)
        raise HTTPException(status_code=404, detail="CourseVersion not found")
    fresh = db.get(Asset, asset_id)
    if fresh is None:
        raise HTTPException(status_code=404, detail="Asset not found")
    return fresh


@router.get("/api/versions/{version_id}/assets", response_model=list[AssetResponse])
def list_assets(
    version_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    version = get_or_404(db, CourseVersion, version_id)
    require_course_admin(db, user, version.course_id)

    assets = db.execute(
        select(Asset).where(Asset.version_id == version_id).order_by(Asset.filename)
    ).scalars().all()

    # Annotate with reference status
    result = []
    for a in assets:
        ref_count = db.scalar(
            select(func.count()).where(AssetReference.asset_id == a.id)
        )
        resp = AssetResponse.model_validate(a)
        resp.is_referenced = ref_count > 0
        result.append(resp)
    return result


@router.get("/assets/{version_id}/{filename}")
def serve_asset(
    version_id: int,
    filename: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    version = get_or_404(db, CourseVersion, version_id)

    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")

    student = False
    if not user.is_superuser:
        is_admin = db.execute(
            select(CourseAdmin).where(
                CourseAdmin.course_id == version.course_id,
                CourseAdmin.user_id == user.id,
            )
        ).scalar_one_or_none()
        # Run-teachers pinned to this exact version read like admins; never a write-path gate.
        if not is_admin and not has_run_pinned_to_version(db, user, version_id):
            is_enrolled = db.execute(
                select(StudentEnrollment).where(
                    StudentEnrollment.version_id == version_id,
                    StudentEnrollment.user_id == user.id,
                    StudentEnrollment.is_active == True,  # noqa: E712
                )
            ).scalar_one_or_none()
            if not is_enrolled:
                raise HTTPException(status_code=403, detail="No access to this version")
            student = True

    asset = db.execute(
        select(Asset).where(
            Asset.version_id == version_id,
            Asset.filename == filename,
        )
    ).scalar_one_or_none()
    # A file no published block, visible mini-project or the version info uses answers as a missing one.
    if not asset or (student and not student_may_get(db, version_id, asset.id)
                     and not mini_project_links(db, user.id, version_id, asset.filename)):
        raise HTTPException(status_code=404, detail="Asset not found")

    dirpath = _asset_dir(version_id)
    filepath = os.path.join(dirpath, filename)
    # Defense in depth: ensure the resolved path stays inside the version's
    # asset directory. Sanitization at upload already enforces this, but a
    # belt-and-suspenders check costs one realpath call and prevents arbitrary
    # file read if any future codepath persists a non-sanitized filename.
    real_dir = os.path.realpath(dirpath)
    real_path = os.path.realpath(filepath)
    if os.path.commonpath([real_dir, real_path]) != real_dir:
        raise HTTPException(status_code=404, detail="Asset not found")
    if not os.path.isfile(filepath):
        raise HTTPException(status_code=404, detail="Asset file missing")

    # Polish 3 D84: a PDF or an image opens in the browser's own viewer; every
    # other type downloads. C12: no type sniffing on any file.
    return FileResponse(
        filepath,
        media_type=asset.mime_type,
        filename=filename,
        content_disposition_type="inline" if asset.mime_type in INLINE_MIME else "attachment",
        headers={"X-Content-Type-Options": "nosniff"},
    )


@router.delete("/api/assets/{asset_id}", status_code=204)
def delete_asset(
    asset_id: int,
    force: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    asset = get_or_404(db, Asset, asset_id)
    version = get_or_404(db, CourseVersion, asset.version_id)
    require_course_admin(db, user, version.course_id)
    version_id, filename = asset.version_id, asset.filename
    lock_draft(db, version_id)                         # as publish, before links
    version = get_or_404(db, CourseVersion, version_id)   # disabling and archiving take the same lock
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    if version.state == "archived":
        raise HTTPException(status_code=409, detail=ARCHIVED_FILES)

    if not force:
        ref_count = db.scalar(
            select(func.count()).where(AssetReference.asset_id == asset_id)
        )
        if ref_count > 0:
            raise HTTPException(
                status_code=409,
                detail=f"Asset '{filename}' is referenced by {ref_count} item(s). Use ?force=true to delete.",
            )

    filepath = os.path.join(_asset_dir(version_id), filename)
    # links before the asset row, the order every save takes
    db.execute(sa_delete(AssetReference).where(AssetReference.asset_id == asset_id))
    if db.execute(sa_delete(Asset).where(Asset.id == asset_id).returning(Asset.id)).first() is None:
        db.rollback()                                  # deleted meanwhile: the file may be a new upload's
        raise HTTPException(status_code=404, detail="Asset not found")
    commit_delete(db, [filepath])
