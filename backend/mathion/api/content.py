from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload

from mathion.api.change_marks import TREE, mark_json, names_for
from mathion.api.dnd_files import picture_url
from mathion.database import get_db
from mathion.dnd.score import student_board
from mathion.dependencies import get_current_user, snapshot_user
from mathion.http_cache import body_etag, matches
from mathion.models import Block, CourseAdmin, CourseVersion, Item, Question, Run, Sequence
from mathion.models_auth import StudentEnrollment, User

router = APIRouter(tags=["content"])


@router.get("/api/versions/{version_id}/content")
def get_content_json(version_id: int, request: Request, db: Session = Depends(get_db),
                     user: User = Depends(get_current_user)):
    # C5: eager-load version.course using select() style
    version = db.execute(
        select(CourseVersion)
        .options(joinedload(CourseVersion.course))
        .where(CourseVersion.id == version_id)
    ).scalar_one_or_none()

    if not version:
        raise HTTPException(status_code=404, detail="Version not found")

    if version.is_disabled:
        raise HTTPException(status_code=403, detail="This version is disabled")

    if version.state not in ("published", "archived"):
        raise HTTPException(status_code=403, detail="This version is not published")

    # Check access: superuser OR course admin OR enrolled student with active enrollment
    if not user.is_superuser:
        is_admin = db.execute(
            select(CourseAdmin).where(
                CourseAdmin.course_id == version.course_id,
                CourseAdmin.user_id == user.id,
            )
        ).scalar_one_or_none()

        if not is_admin:
            # Allow any enrollment (active or inactive) on this specific version.
            # Inactive enrollments preserve read access per spec.
            is_enrolled = db.execute(
                select(StudentEnrollment).where(
                    StudentEnrollment.version_id == version_id,
                    StudentEnrollment.user_id == user.id,
                )
            ).scalar_one_or_none()

            if not is_enrolled:
                raise HTTPException(status_code=403, detail="Access denied")

    # Same for everyone who may read it; checked again on every load, 304 when unchanged.
    response = JSONResponse(build_version_content(db, version))
    headers = {"ETag": body_etag(response.body), "Cache-Control": "private, no-cache",
               "Vary": "Accept-Encoding"}
    if matches(request, headers["ETag"]):
        return Response(status_code=304, headers=headers)
    response.headers.update(headers)
    return response


def build_version_content(db: Session, version: CourseVersion, published_only: bool = True) -> dict:
    """The student content tree of a version whose course is loaded; the preview passes published_only=False."""
    shown = [Block.version_id == version.id]
    if published_only:
        shown.append(Block.published_at.is_not(None))
    blocks = db.execute(
        select(Block)
        .where(*shown)
        .options(
            joinedload(Block.sequences)
            .joinedload(Sequence.items)
            .joinedload(Item.questions)
            .joinedload(Question.options)
        )
        .order_by(Block.order, Block.id)
    ).unique().scalars().all()

    return {
        "course": {
            "name": version.course.name,
            "slug": version.course.slug,
        },
        "version": {
            "id": version.id,
            "state": version.state,
            "info_html": version.info_html,
            "max_quiz_attempts": version.max_quiz_attempts,
        },
        "blocks": [
            {
                "id": block.id,
                "title": block.title,
                "slug": block.slug,
                "order": block.order,
                "info": block.info,
                "info_html": block.info_html,
                "published_at": block.published_at.isoformat() if block.published_at else None,
                "sequences": sorted(
                    [
                        {
                            "id": seq.id,
                            "title": seq.title,
                            "slug": seq.slug,
                            "order": seq.order,
                            "items": sorted(
                                [_serialize_item(item, version.id) for item in seq.items],
                                key=lambda x: x["order"],
                            ),
                        }
                        for seq in block.sequences
                    ],
                    key=lambda x: x["order"],
                ),
            }
            for block in blocks
        ],
    }


@router.get("/api/versions/{version_id}/admin-tree")
def get_admin_tree(version_id: int, db: Session = Depends(get_db), user: User = Depends(snapshot_user)):
    from mathion.api.authz import is_main_admin, require_course_admin
    version = db.execute(
        select(CourseVersion)
        .options(joinedload(CourseVersion.course))
        .where(CourseVersion.id == version_id)
    ).scalar_one_or_none()
    if not version:
        raise HTTPException(status_code=404, detail="Version not found")
    require_course_admin(db, user, version.course_id)

    # the version is read before the blocks: its numbers are never newer than the content shown
    blocks = db.execute(
        select(Block)
        .where(Block.version_id == version_id)
        .options(
            joinedload(Block.sequences)
            .joinedload(Sequence.items)
            .joinedload(Item.questions)
        )
        .order_by(Block.order, Block.id)
    ).unique().scalars().all()
    seqs = [s for b in blocks for s in b.sequences]
    names = names_for(db, [version, *blocks, *seqs, *(it for s in seqs for it in s.items)], ["", TREE])
    main = is_main_admin(db, user, version.course_id)
    run_count = db.scalar(select(func.count()).select_from(Run).where(Run.version_id == version.id)) if main else None

    return {
        "course": {"id": version.course.id, "name": version.course.name, "slug": version.course.slug,
                   "is_main_admin": main},
        "version": {
            "id": version.id,
            "course_id": version.course_id,
            "state": version.state,
            "is_disabled": version.is_disabled,
            "info_md": version.info_md,
            "info_html": version.info_html,
            "label": version.label,
            "max_quiz_attempts": version.max_quiz_attempts,
            "created_at": version.created_at.isoformat(),
            "published_at": version.published_at.isoformat() if version.published_at else None,
            "archived_at": version.archived_at.isoformat() if version.archived_at else None,
            "content_updated_at": version.content_updated_at.isoformat(),
            "change": mark_json(version, names),
            "tree_change": mark_json(version, names, TREE),
            "run_count": run_count,                    # the main admin only (call 9)
        },
        "blocks": [
            {
                "id": b.id,
                "version_id": b.version_id,
                "title": b.title,
                "slug": b.slug,
                "order": b.order,
                "info": b.info,
                "info_html": b.info_html,
                "published_at": b.published_at.isoformat() if b.published_at else None,
                "change": mark_json(b, names),
                "tree_change": mark_json(b, names, TREE),
                "sequences": sorted(
                    [
                        {
                            "id": s.id,
                            "block_id": s.block_id,
                            "title": s.title,
                            "slug": s.slug,
                            "order": s.order,
                            "change": mark_json(s, names),
                            "items": sorted(
                                [
                                    {
                                        "id": it.id,
                                        "sequence_id": it.sequence_id,
                                        "title": it.title,
                                        "slug": it.slug,
                                        "order": it.order,
                                        "type": it.type,
                                        "content_md": it.content_md,
                                        "content_html": it.content_html,
                                        "video_url": it.video_url,
                                        "script_url": it.script_url,
                                        "questions_count": len(it.questions) if it.questions is not None else 0,
                                        "change": mark_json(it, names),
                                    }
                                    for it in s.items
                                ],
                                key=lambda x: x["order"],
                            ),
                        }
                        for s in b.sequences
                    ],
                    key=lambda x: x["order"],
                ),
            }
            for b in blocks
        ],
    }


def _question(q, version_id: int) -> dict:
    out = {
        "id": q.id,
        "text_html": q.text_html,
        "type": q.type,
        "order": q.order,
        "options": [
            {"id": o.id, "text": o.text, "text_html": o.text_html, "order": o.order}
            for o in sorted(q.options, key=lambda o: o.order)
        ]
        if q.type in ("single_choice", "multiple_choice")
        else [],
    }
    if q.type == "text_answer":
        out["text_kind"] = q.text_kind
        if q.text_kind == "math" and q.formula is not None:
            out["formula"] = {"names": [v["name"] for v in q.formula["variables"]],
                              "case_sensitive": q.formula["case_sensitive"]}
    if q.type == "drag_and_drop":
        picture = q.board["background"]
        out["board"] = student_board(q.board, picture and picture_url(version_id, picture["file"]))
    return out


def _serialize_item(item, version_id: int):
    result = {
        "id": item.id,
        "title": item.title,
        "slug": item.slug,
        "order": item.order,
        "type": item.type,
    }

    if item.type == "static_page":
        result["content_html"] = item.content_html or ""
    elif item.type == "video":
        result["video_url"] = item.video_url
    elif item.type == "interactive_app":
        result["script_url"] = item.script_url
    elif item.type == "quiz":
        result["questions"] = [_question(q, version_id) for q in sorted(item.questions, key=lambda q: q.order)]

    return result
