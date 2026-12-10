from datetime import date, datetime, timedelta, timezone

from sqlalchemy import select

from mathion.models import Block, Group, MiniProject, Run, RunTeacher, Submission
from mathion.models_auth import User

from tests.conftest import NEAR_DEADLINE_ISO, FAR_DEADLINE_ISO, RUN_END_DATE_FAR
from tests.publishing import new_run


def test_create_mini_project(admin_client, db, seed_run_with_groups):
    run, _, _ = seed_run_with_groups()
    run_obj = db.get(Run, run["id"])
    block = db.execute(
        select(Block).where(Block.version_id == run_obj.version_id)
    ).scalars().first()

    response = admin_client.post(
        f"/api/runs/{run['id']}/mini-projects",
        json={
            "block_id": block.id,
            "assignment_md": "Write a report about descriptive statistics.",
            "hard_deadline": NEAR_DEADLINE_ISO,
            "resubmission_deadline": FAR_DEADLINE_ISO,
        },
    )
    assert response.status_code == 201
    body = response.json()
    assert body["block_id"] == block.id
    assert body["is_published"] is False
    assert body["title"] == f"Mini project for Block {block.order}"
    assert "<p>" in body["assignment_html"]


def _create_mp(admin_client, db, seed_run_with_groups, **overrides):
    """Helper: create a mini-project with sensible defaults, return (run, mp)."""
    run, _, _ = seed_run_with_groups()
    run_obj = db.get(Run, run["id"])
    block = db.execute(select(Block).where(Block.version_id == run_obj.version_id)).scalars().first()
    payload = {
        "block_id": block.id,
        "assignment_md": "Write a report.",
        "hard_deadline": NEAR_DEADLINE_ISO,
        "resubmission_deadline": FAR_DEADLINE_ISO,
    }
    payload.update(overrides)
    mp = admin_client.post(f"/api/runs/{run['id']}/mini-projects", json=payload).json()
    return run, mp


def test_duplicate_block_409(admin_client, db, seed_run_with_groups):
    run, mp = _create_mp(admin_client, db, seed_run_with_groups)
    response = admin_client.post(
        f"/api/runs/{run['id']}/mini-projects",
        json={"block_id": mp["block_id"], "assignment_md": "x", "hard_deadline": NEAR_DEADLINE_ISO, "resubmission_deadline": FAR_DEADLINE_ISO},
    )
    assert response.status_code == 409


def test_create_requires_groups_enabled(admin_client, db, seed_publishable_version):
    course, _ = seed_publishable_version()
    run = new_run(admin_client, course['id'], **{"title": "R", "start_date": "2026-01-01", "end_date": RUN_END_DATE_FAR, "groups_enabled": False}).json()
    block = db.execute(select(Block).where(Block.version_id == run["version_id"])).scalars().first()
    response = admin_client.post(
        f"/api/runs/{run['id']}/mini-projects",
        json={"block_id": block.id, "assignment_md": "x", "hard_deadline": NEAR_DEADLINE_ISO, "resubmission_deadline": FAR_DEADLINE_ISO},
    )
    assert response.status_code == 409


def test_publish_gate_requires_resubmission_deadline(admin_client, db, seed_run_with_groups):
    run, mp = _create_mp(admin_client, db, seed_run_with_groups, resubmission_deadline=None)
    response = admin_client.post(f"/api/mini-projects/{mp['id']}/publish")
    assert response.status_code == 409
    assert "resubmission_deadline" in response.json()["detail"]


def test_publish_succeeds(admin_client, db, seed_run_with_groups):
    run, mp = _create_mp(admin_client, db, seed_run_with_groups)
    response = admin_client.post(f"/api/mini-projects/{mp['id']}/publish")
    assert response.status_code == 200
    assert response.json()["is_published"] is True


def test_non_teacher_gets_403_published_or_not(auth_client, admin_client, db, seed_run_with_groups):
    # D81 (user): these endpoints carry all three deadlines, so they are for
    # the run's admins and teachers only; students read their one deadline
    # from /api/courses/{slug}/mini-projects.
    run, mp = _create_mp(admin_client, db, seed_run_with_groups)
    assert auth_client.get(f"/api/runs/{run['id']}/mini-projects").status_code == 403
    assert auth_client.get(f"/api/mini-projects/{mp['id']}").status_code == 403
    admin_client.post(f"/api/mini-projects/{mp['id']}/publish")
    assert auth_client.get(f"/api/runs/{run['id']}/mini-projects").status_code == 403
    assert auth_client.get(f"/api/mini-projects/{mp['id']}").status_code == 403


def test_delete_unpublished_no_force(admin_client, db, seed_run_with_groups):
    run, mp = _create_mp(admin_client, db, seed_run_with_groups)
    response = admin_client.delete(f"/api/mini-projects/{mp['id']}")
    assert response.status_code == 204


def test_patch_locked_assignment_md_409(admin_client, db, seed_run_with_groups):
    """Once first_submitted_at is set, assignment_md cannot change."""
    run, mp = _create_mp(admin_client, db, seed_run_with_groups)
    mp_obj = db.get(MiniProject, mp["id"])
    mp_obj.first_submitted_at = datetime.now(timezone.utc)
    db.commit()
    response = admin_client.patch(
        f"/api/mini-projects/{mp['id']}",
        json={"assignment_md": "Changed after lock"},
    )
    assert response.status_code == 409
    assert "assignment_md is locked" in response.json()["detail"]


def test_patch_locked_deadline_can_only_extend(admin_client, db, seed_run_with_groups):
    """After lock, deadlines may only be extended (new > old) and not nulled."""
    run, mp = _create_mp(admin_client, db, seed_run_with_groups)
    mp_obj = db.get(MiniProject, mp["id"])
    mp_obj.first_submitted_at = datetime.now(timezone.utc)
    db.commit()
    response = admin_client.patch(
        f"/api/mini-projects/{mp['id']}",
        json={"hard_deadline": f"{(date.today() + timedelta(days=30)).isoformat()}T23:59:00Z"},
    )
    assert response.status_code == 409
    assert "hard_deadline" in response.json()["detail"]


def test_force_delete_with_submissions(admin_client, db, seed_run_with_groups):
    """force=true deletes mini-project, cascades submissions, returns 204."""
    run, mp = _create_mp(admin_client, db, seed_run_with_groups)
    group = db.execute(select(Group).where(Group.run_id == run["id"])).scalars().first()
    user = db.execute(select(User).where(User.email == "alice@example.com")).scalar_one()
    mp_obj = db.get(MiniProject, mp["id"])
    mp_obj.first_submitted_at = datetime.now(timezone.utc)
    db.add(Submission(
        mini_project_id=mp["id"],
        group_id=group.id,
        submitted_by=user.id,
        submission_number=1,
        file_path="x.zip",
        file_size=1,
        is_late=False,
    ))
    db.commit()
    response = admin_client.delete(f"/api/mini-projects/{mp['id']}")
    assert response.status_code == 409
    response = admin_client.delete(f"/api/mini-projects/{mp['id']}?force=true")
    assert response.status_code == 204
    assert db.get(MiniProject, mp["id"]) is None
    assert db.execute(select(Submission).where(Submission.mini_project_id == mp["id"])).first() is None


def test_patch_soft_deadline_recomputes_is_late(admin_client, db, seed_run_with_groups):
    """Changing soft_deadline updates is_late on existing submissions."""
    run, mp = _create_mp(admin_client, db, seed_run_with_groups)
    group = db.execute(select(Group).where(Group.run_id == run["id"])).scalars().first()
    user = db.execute(select(User).where(User.email == "alice@example.com")).scalar_one()
    submitted = datetime(2026, 5, 10, 12, 0, tzinfo=timezone.utc)
    sub = Submission(
        mini_project_id=mp["id"],
        group_id=group.id,
        submitted_by=user.id,
        submission_number=1,
        submitted_at=submitted,
        file_path="x.zip",
        file_size=1,
        is_late=False,
    )
    db.add(sub); db.commit()
    new_soft = (submitted - timedelta(days=1)).isoformat().replace("+00:00", "Z")
    response = admin_client.patch(
        f"/api/mini-projects/{mp['id']}",
        json={"soft_deadline": new_soft},
    )
    assert response.status_code == 200
    db.refresh(sub)
    assert sub.is_late is True


def test_patch_soft_deadline_never_marks_a_resubmission_late(admin_client, db, seed_run_with_groups):
    """D81 (user): a resubmission is never late -- also when a teacher moves
    the soft deadline before it (review r1 I1)."""
    run, mp = _create_mp(admin_client, db, seed_run_with_groups)
    group = db.execute(select(Group).where(Group.run_id == run["id"])).scalars().first()
    user = db.execute(select(User).where(User.email == "alice@example.com")).scalar_one()
    first_at = datetime(2026, 5, 10, 12, 0, tzinfo=timezone.utc)
    rows = [
        Submission(mini_project_id=mp["id"], group_id=group.id, submitted_by=user.id,
                   submission_number=n, submitted_at=first_at + timedelta(days=n - 1),
                   file_path=f"x{n}.zip", file_size=1, is_late=False, is_resubmission=(n == 2))
        for n in (1, 2)
    ]
    db.add_all(rows); db.commit()
    new_soft = (first_at - timedelta(days=1)).isoformat().replace("+00:00", "Z")
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}", json={"soft_deadline": new_soft})
    assert response.status_code == 200
    for r in rows:
        db.refresh(r)
    assert [r.is_late for r in rows] == [True, False]


def test_disabled_version_allows_historical_read(admin_client, teacher_client, teacher_user, db, seed_run_with_groups):
    """Disabled version still allows reading historical mini-projects.

    Under Semantics 2 ("no new work; reads still allowed"), a disabled version
    must preserve the academic record. The run's end_date is set to a past
    date so the version can be disabled (no active runs invariant). D81: the
    reader is the run's teacher -- this endpoint is for admins and teachers.
    """
    run, mp = _create_mp(admin_client, db, seed_run_with_groups)
    if db.query(RunTeacher).filter_by(run_id=run["id"], user_id=teacher_user.id).first() is None:
        db.add(RunTeacher(run_id=run["id"], user_id=teacher_user.id))
        db.commit()
    admin_client.post(f"/api/mini-projects/{mp['id']}/publish")
    # Make run inactive (past end_date) so the version can be disabled
    admin_client.patch(f"/api/runs/{run['id']}", json={"end_date": "2026-01-01"})
    disable_resp = admin_client.post(f"/api/versions/{run['version_id']}/disable")
    assert disable_resp.status_code == 200
    response = teacher_client.get(f"/api/runs/{run['id']}/mini-projects")
    assert response.status_code == 200
    body = response.json()
    assert len(body) == 1
    assert body[0]["id"] == mp["id"]
    assert body[0]["is_published"] is True


def test_mini_project_save_refuses_data_image(admin_client, db, seed_run_with_groups):
    run, _, _ = seed_run_with_groups()
    block = db.execute(
        select(Block).where(Block.version_id == db.get(Run, run["id"]).version_id)
    ).scalars().first()
    response = admin_client.post(
        f"/api/runs/{run['id']}/mini-projects",
        json={
            "block_id": block.id,
            "assignment_md": "![a](data:image/png;base64,AAAA)",
            "hard_deadline": NEAR_DEADLINE_ISO,
            "resubmission_deadline": FAR_DEADLINE_ISO,
        },
    )
    assert response.status_code == 422
    assert response.json()["detail"] == ("Images pasted as data: URLs are not supported. "
                                         "Upload the file under Assets and link it by name.")


# --- Beta pass F3: a published mini-project's saves re-check the date rules ---

def _published_mp(admin_client, db, seed_run_with_groups):
    run, mp = _create_mp(admin_client, db, seed_run_with_groups)
    assert admin_client.post(f"/api/mini-projects/{mp['id']}/publish").status_code == 200
    return run, admin_client.get(f"/api/mini-projects/{mp['id']}").json()


def _iso(d: date) -> str:
    return f"{d.isoformat()}T12:00:00Z"


def _run_end(db, run) -> date:
    return db.get(Run, run["id"]).end_date


def _end_run_before_resub(db, run) -> date:
    """Run ends at +90 days, between the default hard (+60) and resubmission (+120)."""
    run_obj = db.get(Run, run["id"])
    run_obj.end_date = date.today() + timedelta(days=90)
    db.commit()
    return run_obj.end_date


def _refused(field: str, msg: str) -> list[dict]:
    """A date refusal as the dialog reads it: the field it is about and the sentence."""
    return [{"loc": ["body", field], "msg": msg, "type": "value_error"}]


def test_patch_order_refusal_marks_the_field_that_changed(admin_client, db, seed_run_with_groups):
    run, mp = _published_mp(admin_client, db, seed_run_with_groups)
    stored = admin_client.get(f"/api/mini-projects/{mp['id']}").json()
    hard = datetime.fromisoformat(stored["hard_deadline"])
    early_resub = admin_client.patch(f"/api/mini-projects/{mp['id']}",
                                     json={"resubmission_deadline": (hard - timedelta(days=1)).isoformat()})
    assert early_resub.status_code == 422
    assert early_resub.json()["detail"] == _refused("resubmission_deadline",
                                                    "Hard deadline must be before resubmission deadline")
    soft = hard - timedelta(days=1)
    assert admin_client.patch(f"/api/mini-projects/{mp['id']}",
                              json={"soft_deadline": soft.isoformat()}).status_code == 200
    early_hard = admin_client.patch(f"/api/mini-projects/{mp['id']}",
                                    json={"hard_deadline": (soft - timedelta(hours=1)).isoformat()})
    assert early_hard.status_code == 422
    assert early_hard.json()["detail"] == _refused("hard_deadline", "Soft deadline must be before hard deadline")


def test_patch_two_refusals_of_one_field_come_as_one_entry(admin_client, db, seed_run_with_groups):
    run, mp = _published_mp(admin_client, db, seed_run_with_groups)
    end = date.today() - timedelta(days=5)
    db.get(Run, run["id"]).end_date = end
    db.commit()
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}",
                                  json={"hard_deadline": (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()})
    assert response.status_code == 422
    assert response.json()["detail"] == _refused(
        "hard_deadline", f"Hard deadline must be in the future; Hard deadline must be before run end ({end.isoformat()})")


def test_patch_two_refused_fields_come_as_two_entries(admin_client, db, seed_run_with_groups):
    run, mp = _published_mp(admin_client, db, seed_run_with_groups)
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}",
                                  json={"hard_deadline": None, "resubmission_deadline": None})
    assert response.status_code == 422
    assert response.json()["detail"] == (_refused("hard_deadline", "Hard deadline must be set")
                                         + _refused("resubmission_deadline", "Resubmission deadline must be set"))


def test_create_with_both_dates_out_of_order_marks_the_soft_one(admin_client, db, seed_run_with_groups):
    run, _, _ = seed_run_with_groups()
    block = db.execute(select(Block).where(Block.version_id == db.get(Run, run["id"]).version_id)).scalars().first()
    response = admin_client.post(f"/api/runs/{run['id']}/mini-projects", json={
        "block_id": block.id, "assignment_md": "x",
        "soft_deadline": _iso(date.today() + timedelta(days=90)),
        "hard_deadline": _iso(date.today() + timedelta(days=60)),
        "resubmission_deadline": _iso(date.today() + timedelta(days=120)),
    })
    assert response.status_code == 422
    assert response.json()["detail"] == _refused("soft_deadline", "Soft deadline must be before hard deadline")


def test_patch_published_hard_past_run_end_422(admin_client, db, seed_run_with_groups):
    run, mp = _published_mp(admin_client, db, seed_run_with_groups)
    end = _end_run_before_resub(db, run)
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}",
                                  json={"hard_deadline": _iso(end + timedelta(days=10))})
    assert response.status_code == 422
    assert response.json()["detail"] == _refused("hard_deadline", f"Hard deadline must be before run end ({end.isoformat()})")
    db.expire_all()
    assert admin_client.get(f"/api/mini-projects/{mp['id']}").json()["hard_deadline"] == mp["hard_deadline"]


def test_patch_published_resub_past_run_end_422(admin_client, db, seed_run_with_groups):
    run, mp = _published_mp(admin_client, db, seed_run_with_groups)
    end = _run_end(db, run)
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}",
                                  json={"resubmission_deadline": _iso(end + timedelta(days=10))})
    assert response.status_code == 422
    assert response.json()["detail"] == _refused("resubmission_deadline", f"Resubmission deadline must be before run end ({end.isoformat()})")


def test_patch_published_soft_after_hard_422(admin_client, db, seed_run_with_groups):
    run, mp = _published_mp(admin_client, db, seed_run_with_groups)
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}",
                                  json={"soft_deadline": _iso(date.today() + timedelta(days=90))})
    assert response.status_code == 422
    assert response.json()["detail"] == _refused("soft_deadline", "Soft deadline must be before hard deadline")


def test_patch_published_hard_after_resub_422(admin_client, db, seed_run_with_groups):
    run, mp = _published_mp(admin_client, db, seed_run_with_groups)
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}",
                                  json={"hard_deadline": _iso(date.today() + timedelta(days=150))})
    assert response.status_code == 422
    assert response.json()["detail"] == _refused("hard_deadline", "Hard deadline must be before resubmission deadline")


def test_patch_published_hard_in_past_422(admin_client, db, seed_run_with_groups):
    run, mp = _published_mp(admin_client, db, seed_run_with_groups)
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}",
                                  json={"hard_deadline": (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()})
    assert response.status_code == 422
    assert response.json()["detail"] == _refused("hard_deadline", "Hard deadline must be in the future")


def test_patch_published_null_hard_422(admin_client, db, seed_run_with_groups):
    run, mp = _published_mp(admin_client, db, seed_run_with_groups)
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}", json={"hard_deadline": None})
    assert response.status_code == 422
    assert response.json()["detail"] == _refused("hard_deadline", "Hard deadline must be set")


def test_patch_published_unchanged_dates_after_deadline_saves(admin_client, db, seed_run_with_groups):
    run, mp = _published_mp(admin_client, db, seed_run_with_groups)
    past = datetime.now(timezone.utc) - timedelta(days=2)
    mp_obj = db.get(MiniProject, mp["id"])
    mp_obj.soft_deadline = past - timedelta(days=1)
    mp_obj.hard_deadline = past
    db.commit()
    stored = admin_client.get(f"/api/mini-projects/{mp['id']}").json()
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}", json={
        "assignment_md": "Fixed a typo.",
        "soft_deadline": stored["soft_deadline"],
        "hard_deadline": stored["hard_deadline"],
        "resubmission_deadline": stored["resubmission_deadline"],
    })
    assert response.status_code == 200
    assert response.json()["assignment_md"] == "Fixed a typo."


def test_patch_locked_extension_past_run_end_422(admin_client, db, seed_run_with_groups):
    run, mp = _published_mp(admin_client, db, seed_run_with_groups)
    end = _end_run_before_resub(db, run)
    mp_obj = db.get(MiniProject, mp["id"])
    mp_obj.first_submitted_at = datetime.now(timezone.utc)
    db.commit()
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}",
                                  json={"hard_deadline": _iso(end + timedelta(days=10))})
    assert response.status_code == 422
    assert response.json()["detail"] == _refused("hard_deadline", f"Hard deadline must be before run end ({end.isoformat()})")
    shorter = admin_client.patch(f"/api/mini-projects/{mp['id']}",
                                 json={"hard_deadline": _iso(date.today() + timedelta(days=30))})
    assert shorter.status_code == 409
    assert "can only be extended" in shorter.json()["detail"]


def test_patch_draft_dates_stay_free(admin_client, db, seed_run_with_groups):
    run, mp = _create_mp(admin_client, db, seed_run_with_groups)
    end = _run_end(db, run)
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}",
                                  json={"hard_deadline": _iso(end + timedelta(days=10)),
                                        "resubmission_deadline": _iso(end + timedelta(days=20))})
    assert response.status_code == 200


def test_patch_draft_out_of_order_422_not_500(admin_client, db, seed_run_with_groups):
    run, mp = _create_mp(admin_client, db, seed_run_with_groups)
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}",
                                  json={"hard_deadline": _iso(date.today() + timedelta(days=150))})
    assert response.status_code == 422
    assert response.json()["detail"] == _refused("hard_deadline", "Hard deadline must be before resubmission deadline")


def test_patch_published_same_instant_other_offset_saves(admin_client, db, seed_run_with_groups):
    run, mp = _published_mp(admin_client, db, seed_run_with_groups)
    past = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(days=2)
    mp_obj = db.get(MiniProject, mp["id"])
    mp_obj.soft_deadline = None
    mp_obj.hard_deadline = past
    db.commit()
    plus2 = past.astimezone(timezone(timedelta(hours=2))).isoformat()
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}",
                                  json={"assignment_md": "Same time.", "hard_deadline": plus2})
    assert response.status_code == 200


def test_patch_published_soft_only_with_past_hard_saves(admin_client, db, seed_run_with_groups):
    run, mp = _published_mp(admin_client, db, seed_run_with_groups)
    now = datetime.now(timezone.utc)
    mp_obj = db.get(MiniProject, mp["id"])
    mp_obj.soft_deadline = None
    mp_obj.hard_deadline = now - timedelta(days=2)
    db.commit()
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}",
                                  json={"soft_deadline": (now - timedelta(days=3)).isoformat()})
    assert response.status_code == 200


def test_patch_published_clear_soft_saves(admin_client, db, seed_run_with_groups):
    run, mp = _published_mp(admin_client, db, seed_run_with_groups)
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}", json={"soft_deadline": None})
    assert response.status_code == 200
    assert response.json()["soft_deadline"] is None


def test_patch_published_null_resub_422(admin_client, db, seed_run_with_groups):
    run, mp = _published_mp(admin_client, db, seed_run_with_groups)
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}", json={"resubmission_deadline": None})
    assert response.status_code == 422
    assert response.json()["detail"] == _refused("resubmission_deadline", "Resubmission deadline must be set")


def test_patch_locked_shortened_and_past_run_end_is_409(admin_client, db, seed_run_with_groups):
    run, mp = _published_mp(admin_client, db, seed_run_with_groups)
    end = _end_run_before_resub(db, run)
    mp_obj = db.get(MiniProject, mp["id"])
    mp_obj.first_submitted_at = datetime.now(timezone.utc)
    db.commit()
    response = admin_client.patch(f"/api/mini-projects/{mp['id']}", json={
        "hard_deadline": _iso(date.today() + timedelta(days=30)),
        "resubmission_deadline": _iso(end + timedelta(days=200)),
    })
    assert response.status_code == 409
    assert "can only be extended" in response.json()["detail"]


def test_create_out_of_order_422_not_500(admin_client, db, seed_run_with_groups):
    run, _, _ = seed_run_with_groups()
    block = db.execute(select(Block).where(Block.version_id == db.get(Run, run["id"]).version_id)).scalars().first()
    response = admin_client.post(f"/api/runs/{run['id']}/mini-projects", json={
        "block_id": block.id, "assignment_md": "x",
        "hard_deadline": _iso(date.today() + timedelta(days=150)),
        "resubmission_deadline": _iso(date.today() + timedelta(days=120)),
    })
    assert response.status_code == 422
    assert response.json()["detail"] == _refused("hard_deadline", "Hard deadline must be before resubmission deadline")
