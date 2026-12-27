"""Dashboard smoke seed: a quiz row's count, answers and marks agree with its score, also on a rerun."""
from sqlalchemy import text

from mathion.models_auth import UserItemState
from scripts.seed_teaching_dashboards_smoke import _get_or_create_user_item_state
from tests.test_quiz_api import _setup_quiz


def _fields(row):
    return (row.attempt_count, row.last_score_correct, row.last_score_total, row.last_answers, row.last_marks)


def test_smoke_seed_quiz_fields(admin_client, db):
    data = _setup_quiz(admin_client, db)
    user, item = data["student"].id, data["item"]["id"]
    row = _get_or_create_user_item_state(db, None, user, item, is_covered=True, last_score_correct=1, last_score_total=2)
    assert _fields(row) == (1, 1, 2, None, None)

    row.attempt_count, row.last_answers, row.last_marks = 3, {"1": "x"}, {"1": "correct"}   # an earlier run's leftovers
    db.flush()
    row = _get_or_create_user_item_state(db, None, user, item, is_covered=True, last_score_correct=None, last_score_total=None)
    assert _fields(row) == (0, None, None, None, None)
    assert db.query(UserItemState).filter_by(user_id=user, item_id=item).count() == 1
    nulls = db.execute(text("SELECT last_answers IS NULL AND last_marks IS NULL FROM user_item_states WHERE id = :i"),
                       {"i": row.id}).scalar()
    assert nulls is True                                  # SQL NULL, not JSON null
