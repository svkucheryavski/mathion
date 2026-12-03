"""course admins get a role, main or co

Co-admins R1 (owner, 2026-12-03): a course has one main admin and any number
of co-admins. Every existing row becomes a main admin, so a course with one
admin behaves as before. One main admin per course and one row per person and
course are enforced in the database.

The downgrade removes the co-admin rows, one printed line each, because the
old shape allows one admin per course.

Revision ID: b3f7c1a9e5d2
Revises: 308aba5de73e
Create Date: 2026-12-03 22:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'b3f7c1a9e5d2'
down_revision: Union[str, Sequence[str], None] = '308aba5de73e'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Add the role; one main admin per course, one row per person and course."""
    op.add_column('course_admins', sa.Column('role', sa.String(length=8), nullable=False, server_default='main'))
    op.create_check_constraint('ck_course_admins_role', 'course_admins', "role IN ('main', 'co')")
    op.drop_constraint('uq_course_admins_course_id', 'course_admins', type_='unique')
    op.create_unique_constraint('uq_course_admins_course_user', 'course_admins', ['course_id', 'user_id'])
    op.create_index('uq_course_admins_one_main', 'course_admins', ['course_id'], unique=True,
                    postgresql_where=sa.text("role = 'main'"))


def downgrade() -> None:
    """Restore one admin per course. Co-admin rows are removed and not restored."""
    conn = op.get_bind()
    gone = conn.execute(sa.text(
        "SELECT ca.id, u.email, c.slug FROM course_admins ca "
        "JOIN users u ON u.id = ca.user_id JOIN courses c ON c.id = ca.course_id "
        "WHERE ca.role = 'co' ORDER BY ca.id"
    )).all()
    # Flushed and printable ASCII only, as the one-admin-per-course lines are.
    def shown(text: str) -> str:
        return text if text.isascii() and text.isprintable() else ascii(text)
    for row_id, email, slug in gone:
        print(f"co-admins: removed {shown(email)} as co-admin of {shown(slug)} "
              f"(course_admins id={row_id})", flush=True)
    conn.execute(sa.text("DELETE FROM course_admins WHERE role = 'co'"))

    op.drop_index('uq_course_admins_one_main', table_name='course_admins')
    op.drop_constraint('uq_course_admins_course_user', 'course_admins', type_='unique')
    op.drop_constraint('ck_course_admins_role', 'course_admins', type_='check')
    op.drop_column('course_admins', 'role')
    op.create_unique_constraint('uq_course_admins_course_id', 'course_admins', ['course_id'])
