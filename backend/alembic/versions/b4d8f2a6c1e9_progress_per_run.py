"""progress per run

An enrolment stores the student's current run, and progress belongs to a run:
each run of a version gets its own copy of the progress it shows today.

Revision ID: b4d8f2a6c1e9
Revises: a7c3e9f1b5d2
Create Date: 2026-12-20 09:00:00.000000

"""
from datetime import date
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'b4d8f2a6c1e9'
down_revision: Union[str, Sequence[str], None] = 'a7c3e9f1b5d2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# The published run that has not ended, for students enrolled in its course: the one their pages show today.
RUNNING = """
CREATE TEMP TABLE running_run AS
SELECT DISTINCT ON (rs.user_id, v.course_id) rs.user_id, v.course_id, v.id AS version_id, r.id AS run_id
FROM run_students rs
JOIN runs r ON r.id = rs.run_id
JOIN course_versions v ON v.id = r.version_id
WHERE r.is_published AND NOT v.is_disabled AND r.end_date >= :today
  AND EXISTS (SELECT 1 FROM student_enrollments e JOIN course_versions ev ON ev.id = e.version_id
              WHERE e.user_id = rs.user_id AND ev.course_id = v.course_id AND e.is_active)
ORDER BY rs.user_id, v.course_id, r.start_date DESC, r.id DESC
"""

END_OTHERS = """
UPDATE student_enrollments e SET is_active = false
FROM running_run x, course_versions v
WHERE v.id = e.version_id AND v.course_id = x.course_id AND e.user_id = x.user_id
  AND e.version_id <> x.version_id AND e.is_active
"""

ENROL_IN_RUNNING = """
INSERT INTO student_enrollments (user_id, version_id, is_active, run_id)
SELECT user_id, version_id, true, run_id FROM running_run
ON CONFLICT (user_id, version_id) DO UPDATE SET is_active = true, run_id = excluded.run_id
"""

# Two active enrolments in one course: the newest on an enabled version stays, the one shown today.
END_EXTRA = """
UPDATE student_enrollments e SET is_active = false
FROM (SELECT en.id, row_number() OVER (PARTITION BY en.user_id, v.course_id
                                       ORDER BY v.is_disabled, en.created_at DESC, en.id DESC) AS place
      FROM student_enrollments en JOIN course_versions v ON v.id = en.version_id
      WHERE en.is_active) ranked
WHERE ranked.id = e.id AND ranked.place > 1
"""

OTHER_RUNS = """
UPDATE student_enrollments e SET run_id = picked.run_id
FROM (SELECT DISTINCT ON (rs.user_id, r.version_id) rs.user_id, r.version_id, r.id AS run_id
      FROM run_students rs JOIN runs r ON r.id = rs.run_id
      ORDER BY rs.user_id, r.version_id, r.is_published DESC, r.end_date DESC, r.start_date DESC, r.id DESC) picked
WHERE picked.user_id = e.user_id AND picked.version_id = e.version_id AND e.run_id IS NULL
"""

# Each progress row with every run of its version that the student is on, numbered.
PROGRESS_RUNS = """
CREATE TEMP TABLE progress_run AS
SELECT s.id AS state_id, r.id AS run_id, row_number() OVER (PARTITION BY s.id ORDER BY r.id) AS place
FROM user_item_states s
JOIN items i ON i.id = s.item_id
JOIN sequences q ON q.id = i.sequence_id
JOIN blocks b ON b.id = q.block_id
JOIN runs r ON r.version_id = b.version_id
JOIN run_students rs ON rs.run_id = r.id AND rs.user_id = s.user_id
"""

FIRST_RUN = """
UPDATE user_item_states s SET run_id = p.run_id
FROM progress_run p WHERE p.state_id = s.id AND p.place = 1
"""

COPIES = """
INSERT INTO user_item_states (user_id, item_id, run_id, is_covered, time_spent, last_visited_at,
                              attempt_count, last_answers, last_score_correct, last_score_total)
SELECT s.user_id, s.item_id, p.run_id, s.is_covered, s.time_spent, s.last_visited_at,
       s.attempt_count, s.last_answers, s.last_score_correct, s.last_score_total
FROM user_item_states s JOIN progress_run p ON p.state_id = s.id
WHERE p.place > 1
"""


def upgrade() -> None:
    op.add_column("student_enrollments", sa.Column("run_id", sa.Integer(), nullable=True))
    op.create_foreign_key(None, "student_enrollments", "runs",
                          ["run_id"], ["id"], ondelete="SET NULL")
    op.add_column("user_item_states", sa.Column("run_id", sa.Integer(), nullable=True))
    op.create_foreign_key(None, "user_item_states", "runs",
                          ["run_id"], ["id"], ondelete="CASCADE")
    op.drop_constraint("uq_user_item_state", "user_item_states", type_="unique")

    conn = op.get_bind()
    conn.execute(sa.text(RUNNING).bindparams(today=date.today()))
    for step in (END_OTHERS, ENROL_IN_RUNNING, "DROP TABLE running_run", END_EXTRA, OTHER_RUNS,
                 PROGRESS_RUNS, FIRST_RUN, COPIES, "DROP TABLE progress_run"):
        conn.execute(sa.text(step))

    op.create_index("ix_student_enrollments_run_id", "student_enrollments", ["run_id"])
    op.create_index("ix_user_item_states_run_id", "user_item_states", ["run_id"])
    op.create_index("uq_user_item_state_run", "user_item_states", ["user_id", "item_id", "run_id"], unique=True)
    op.create_index("uq_user_item_state_no_run", "user_item_states", ["user_id", "item_id"], unique=True,
                    postgresql_where=sa.text("run_id IS NULL"))


def downgrade() -> None:
    split = op.get_bind().execute(sa.text(
        "SELECT 1 FROM user_item_states GROUP BY user_id, item_id HAVING count(*) > 1 LIMIT 1")).first()
    if split:
        raise RuntimeError("Progress is kept per run and cannot be joined again. "
                           "Restore the backup taken before the update.")
    op.drop_index("uq_user_item_state_no_run", table_name="user_item_states")
    op.drop_index("uq_user_item_state_run", table_name="user_item_states")
    op.drop_column("user_item_states", "run_id")
    op.create_unique_constraint("uq_user_item_state", "user_item_states", ["user_id", "item_id"])
    op.drop_column("student_enrollments", "run_id")
