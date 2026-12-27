from datetime import datetime, timezone

from sqlalchemy import Boolean, CheckConstraint, DateTime, Index, Integer, JSON, LargeBinary, String, Text, ForeignKey, UniqueConstraint, false, func, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from mathion.database import Base


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    email: Mapped[str] = mapped_column(String(254), unique=True, nullable=False, index=True)
    full_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    is_superuser: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_disabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # The short hash of the stored photo; null without one.
    photo_hash: Mapped[str | None] = mapped_column(String(16), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    # D22: survives logout (sessions don't); set at sign-in and on the throttled session bump.
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    sessions: Mapped[list["Session"]] = relationship(back_populates="user", cascade="all, delete-orphan")


class UserPhoto(Base):
    """A person's profile photo: a cleaned 64-512 px square JPEG."""
    __tablename__ = "user_photos"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)


class Session(Base):
    __tablename__ = "sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    last_active_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())

    user: Mapped["User"] = relationship(back_populates="sessions")


class SuperuserPanelToken(Base):
    __tablename__ = "superuser_panel_tokens"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    last_active_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class LoginPIN(Base):
    __tablename__ = "login_pins"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    pin_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    is_used: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())

    user: Mapped["User"] = relationship()


class StudentEnrollment(Base):
    __tablename__ = "student_enrollments"
    __table_args__ = (
        UniqueConstraint("user_id", "version_id", name="uq_student_enrollment"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    version_id: Mapped[int] = mapped_column(ForeignKey("course_versions.id", ondelete="CASCADE"), nullable=False, index=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # The student's current run; an ended enrolment keeps the run it was for.
    run_id: Mapped[int | None] = mapped_column(ForeignKey("runs.id", ondelete="SET NULL"), nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())

    user: Mapped["User"] = relationship()


class RateLimitEntry(Base):
    __tablename__ = "rate_limit_entries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    key: Mapped[str] = mapped_column(String(300), nullable=False, index=True)  # e.g., "pin_request:alice@example.com"
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class UserItemState(Base):
    __tablename__ = "user_item_states"
    __table_args__ = (
        Index("uq_user_item_state_run", "user_id", "item_id", "run_id", unique=True),
        Index("uq_user_item_state_no_run", "user_id", "item_id", unique=True, postgresql_where=text("run_id IS NULL")),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    item_id: Mapped[int] = mapped_column(ForeignKey("items.id", ondelete="CASCADE"), nullable=False, index=True)
    # The run the progress belongs to; null for admins and enrolments without a run.
    run_id: Mapped[int | None] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), nullable=True, index=True)
    is_covered: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    time_spent: Mapped[int] = mapped_column(Integer, nullable=False, default=0)  # seconds
    last_visited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # Quiz-specific fields
    attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_answers: Mapped[list | dict | None] = mapped_column(JSON, nullable=True)
    last_score_correct: Mapped[int | None] = mapped_column(Integer, nullable=True)
    last_score_total: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Question id -> "correct" / "partial" / "incorrect", saved with the answers.
    last_marks: Mapped[dict | None] = mapped_column(JSON, nullable=True)

    user: Mapped["User"] = relationship()


class NotificationLogEntry(Base):
    __tablename__ = "notification_log"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    kind: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    payload: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    retry_count: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, default=None)
    error: Mapped[str | None] = mapped_column(String(500), nullable=True, default=None)

    user: Mapped["User"] = relationship()


# D10a: a row that wasn't copied as "on" is off since the start of time.
OFF_SINCE_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


class SiteSettings(Base):
    """The panel's Settings (superuser Settings spec): one row, id 1. A missing
    row means the defaults with email off (`mathion.site_settings.load`)."""
    __tablename__ = "site_settings"
    __table_args__ = (CheckConstraint("id = 1", name="ck_site_settings_one_row"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    # D7, D7a, D8: email.
    email_on: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    smtp_host: Mapped[str] = mapped_column(String(253), nullable=False, default="")
    smtp_port: Mapped[int] = mapped_column(Integer, nullable=False, default=587)
    smtp_encryption: Mapped[str] = mapped_column(String(10), nullable=False, default="starttls")
    smtp_skip_cert_check: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    smtp_username: Mapped[str] = mapped_column(String(254), nullable=False, default="")
    smtp_password_sealed: Mapped[str | None] = mapped_column(Text, nullable=True)
    email_from: Mapped[str] = mapped_column(String(320), nullable=False, default="")
    # D11: whole MB of 1,048,576 bytes.
    max_file_mb: Mapped[int] = mapped_column(Integer, nullable=False, default=20)
    max_total_mb: Mapped[int] = mapped_column(Integer, nullable=False, default=500)
    # D12.
    pin_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=10)
    pin_requests_per_hour: Mapped[int] = mapped_column(Integer, nullable=False, default=3)
    pin_failures_per_hour: Mapped[int] = mapped_column(Integer, nullable=False, default=5)
    longest_sign_in_days: Mapped[int] = mapped_column(Integer, nullable=False, default=30)
    # D10a: the off interval is [email_off_at, email_on_at); both NULL means none.
    email_off_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, default=OFF_SINCE_EPOCH)
    email_on_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # D9a: the latest test of any values, and the card's test.
    test_fp: Mapped[str | None] = mapped_column(String(64), nullable=True)
    test_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    test_ok: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    test_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    card_test_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    card_test_ok: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    card_test_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    # D9c, D9d: a stuck queue and its backoff.
    send_failure_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    send_failure_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    send_retry_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    send_backoff_step: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Set up D7, D9: the site's name and the sign-in values were kept on purpose.
    site_name_kept: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    sign_in_kept: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    # Set up D6: a send went out with the saved settings since they were saved.
    last_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The zone of the dates in emails; empty means not set.
    time_zone: Mapped[str] = mapped_column(String(64), nullable=False, default="", server_default="")


class SiteBranding(Base):
    """The panel's Branding (superuser Branding spec D12): one row, id 1. A
    missing row means the defaults (`mathion.branding.load_branding`)."""
    __tablename__ = "site_branding"
    __table_args__ = (CheckConstraint("id = 1", name="ck_site_branding_one_row"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    site_name: Mapped[str] = mapped_column(String(60), nullable=False, default="Mathion")
    # D5, D6: the stored image's size and short hash; NULL when there's none.
    logo_width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    logo_height: Mapped[int | None] = mapped_column(Integer, nullable=True)
    logo_hash: Mapped[str | None] = mapped_column(String(16), nullable=True)
    icon_width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    icon_height: Mapped[int | None] = mapped_column(Integer, nullable=True)
    icon_hash: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # D9, D10: variable name -> value, only the ones that differ from the default.
    # Assign a new dict to save; a change made in place isn't tracked.
    theme_changes: Mapped[dict[str, str]] = mapped_column(JSONB, nullable=False, default=dict)


class SiteBrandingImage(Base):
    """The logo's and the tab icon's bytes, apart from the row every page reads."""
    __tablename__ = "site_branding_images"
    __table_args__ = (CheckConstraint("kind IN ('logo', 'icon')", name="ck_site_branding_images_kind"),)

    kind: Mapped[str] = mapped_column(String(4), primary_key=True)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)


class SiteSetup(Base):
    """The panel's Set up wizard (superuser Set up spec D4, D10): one row, id 1.
    A missing row means the wizard is over."""
    __tablename__ = "site_setup"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_site_setup_one_row"),
        CheckConstraint("step BETWEEN 1 AND 4", name="ck_site_setup_step"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    wizard_on: Mapped[bool] = mapped_column(Boolean, nullable=False)
    step: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    # D4: bit 1 << (n - 1) is set once step n is passed (skipped, saved or done).
    passed_mask: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
