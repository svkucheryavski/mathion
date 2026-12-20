"""A course's admins (co-admins R3): the list, and the main admin's add and
remove of co-admins."""
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from mathion.api.authz import require_course_admin, require_main_admin
from mathion.api.lookups import get_or_404, get_or_create_user
from mathion.course_admin_email import queue as queue_email
from mathion.database import get_db
from mathion.dependencies import get_current_user, snapshot_user
from mathion.models import ROLE_CO, ROLE_MAIN, Course, CourseAdmin
from mathion.models_auth import User
from mathion.notifications.templates import COURSE_CO_ADMIN_ADDED
from mathion.schemas import BAD_EMAIL, CoAdminCreate, CourseAdminPerson, CourseAdminsResponse, email_shape_ok

router = APIRouter(tags=["course_admins"])

MAX_CO_ADMINS = 20
_IS_MAIN = "This person is the course's main admin"
_IS_CO = "This person is already a co-admin"
_FULL = f"A course can have at most {MAX_CO_ADMINS} co-admins"
ACCOUNT_GONE = "This account was deleted"


def _locked_course(db: Session, course_id: int) -> Course:
    """The course under its row lock, which the panel's assign takes too."""
    course = db.execute(select(Course).where(Course.id == course_id).with_for_update()).scalar_one_or_none()
    if course is None:
        raise HTTPException(status_code=404, detail="Course not found")
    return course


def _person(user: User) -> CourseAdminPerson:
    return CourseAdminPerson(id=user.id, email=user.email, full_name=user.full_name,
                             is_disabled=user.is_disabled, has_signed_in=user.last_seen_at is not None)


def co_admin_order(user: User) -> tuple[str, int]:
    """Co-admins are listed by name (full name or email), then id."""
    return (user.full_name or user.email).lower(), user.id


def _admins(db: Session, course_id: int) -> CourseAdminsResponse:
    people = db.execute(
        select(CourseAdmin.role, User).join(User, User.id == CourseAdmin.user_id)
        .where(CourseAdmin.course_id == course_id)
    ).all()
    main = next((user for role, user in people if role == ROLE_MAIN), None)
    co = sorted((user for role, user in people if role == ROLE_CO), key=co_admin_order)
    return CourseAdminsResponse(main=_person(main) if main is not None else None,
                                co_admins=[_person(u) for u in co], max_co_admins=MAX_CO_ADMINS)


@router.get("/api/courses/{course_id}/admins", response_model=CourseAdminsResponse)
def list_admins(course_id: int, db: Session = Depends(get_db), user: User = Depends(snapshot_user)):
    get_or_404(db, Course, course_id)
    require_course_admin(db, user, course_id)
    return _admins(db, course_id)


@router.post("/api/courses/{course_id}/co-admins", status_code=201, response_model=CourseAdminsResponse)
def add_co_admin(course_id: int, data: CoAdminCreate, db: Session = Depends(get_db),
                 user: User = Depends(get_current_user)):
    # The lock comes before the check, so a main admin replaced a moment earlier is refused.
    course = _locked_course(db, course_id)
    require_main_admin(db, user, course.id)
    if not email_shape_ok(data.email):
        raise HTTPException(status_code=422, detail=BAD_EMAIL)
    target = get_or_create_user(db, data.email)
    roles = dict(db.execute(
        select(CourseAdmin.user_id, CourseAdmin.role).where(CourseAdmin.course_id == course.id)
    ).all())
    if roles.get(target.id) == ROLE_MAIN:
        raise HTTPException(status_code=409, detail=_IS_MAIN)
    if target.id in roles:
        raise HTTPException(status_code=409, detail=_IS_CO)
    if sum(role == ROLE_CO for role in roles.values()) >= MAX_CO_ADMINS:
        raise HTTPException(status_code=409, detail=_FULL)
    try:
        # Reading the email switch flushes the new row, so the add sits inside the try too.
        db.add(CourseAdmin(course_id=course.id, user_id=target.id, role=ROLE_CO))
        email_result = queue_email(db, target, course.id, COURSE_CO_ADMIN_ADDED, changed=True, actor_id=user.id)
        db.commit()
    except IntegrityError:
        # The course is locked, so the only key this can break is the person's account.
        db.rollback()
        raise HTTPException(status_code=409, detail=ACCOUNT_GONE)
    return _admins(db, course_id).model_copy(update={"email_result": email_result})


@router.delete("/api/courses/{course_id}/co-admins/{user_id}", status_code=204)
def remove_co_admin(course_id: int, user_id: int, db: Session = Depends(get_db),
                    user: User = Depends(get_current_user)):
    course = _locked_course(db, course_id)
    require_main_admin(db, user, course.id)
    # A co row only, so the main admin can never be removed here; no such row is done.
    db.execute(delete(CourseAdmin).where(
        CourseAdmin.course_id == course.id, CourseAdmin.user_id == user_id, CourseAdmin.role == ROLE_CO))
    db.commit()
