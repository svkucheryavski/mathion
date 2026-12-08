"""Students get files of published blocks and the version info only (block publishing B5)."""
from datetime import date

from sqlalchemy import select

from mathion.models import Asset, Run, RunTeacher
from mathion.models_auth import StudentEnrollment

NOT_FOUND = (404, {"detail": "Asset not found"})


def _upload(c, v, name, body=b"x1"):
    r = c.post(f"/api/versions/{v}/assets", files={"file": (name, body, "application/octet-stream")})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _page(c, v, title, md, info=""):
    """A block with one sequence and one page holding `md`."""
    b = c.post(f"/api/versions/{v}/blocks", json={"title": title, "info": info})
    assert b.status_code == 201, b.text
    s = c.post(f"/api/blocks/{b.json()['id']}/sequences", json={"title": "S"}).json()["id"]
    i = c.post(f"/api/sequences/{s}/items", json={"title": "P", "type": "static_page", "content_md": md})
    assert i.status_code == 201, i.text
    return b.json()["id"]


def _publish(c, block_id):
    r = c.post(f"/api/blocks/{block_id}/publish")
    assert r.status_code == 200, r.text


def _world(w, db, make_user, student_client_for):
    """Block 1 published (a.png, c.png), block 2 not (b.png, c.png); d.pdf used by nothing."""
    c = w.main_client
    v = c.post(f"/api/courses/{w.course.id}/versions", json={"label": "F", "info_md": ""}).json()["id"]
    for name in ("a.png", "b.png", "c.png", "d.pdf"):
        _upload(c, v, name)
    b1 = _page(c, v, "One", "![](a.png) ![](c.png)")
    b2 = _page(c, v, "Two", "![](b.png) ![](c.png)")
    _publish(c, b1)
    student = make_user()
    teacher = make_user()
    run = Run(version_id=v, title="R", start_date=date(2026, 1, 1), end_date=date(2026, 12, 31))
    db.add_all([StudentEnrollment(user_id=student.id, version_id=v, is_active=True), run])
    db.flush()
    db.add(RunTeacher(run_id=run.id, user_id=teacher.id))
    db.commit()
    return dict(v=v, b1=b1, b2=b2, sc=student_client_for(student.email), tc=student_client_for(teacher.email))


def _get(client, v, name):
    r = client.get(f"/assets/{v}/{name}")
    return r.status_code, (r.json() if r.status_code != 200 else None)


def test_unpublished_only_file_refused(co_admin_course, db, make_user, student_client_for):
    t = _world(co_admin_course, db, make_user, student_client_for)
    assert _get(t["sc"], t["v"], "b.png") == NOT_FOUND


def test_unreferenced_file_refused(co_admin_course, db, make_user, student_client_for):
    t = _world(co_admin_course, db, make_user, student_client_for)
    assert _get(t["sc"], t["v"], "d.pdf") == NOT_FOUND


def test_shared_file_served(co_admin_course, db, make_user, student_client_for):
    t = _world(co_admin_course, db, make_user, student_client_for)
    assert [_get(t["sc"], t["v"], n)[0] for n in ("a.png", "c.png")] == [200, 200]


def test_reuploaded_file_served(co_admin_course, db, make_user, student_client_for):
    w = co_admin_course
    t = _world(w, db, make_user, student_client_for)
    aid = db.scalar(select(Asset.id).where(Asset.version_id == t["v"], Asset.filename == "a.png"))
    assert w.main_client.delete(f"/api/assets/{aid}", params={"force": "true"}).status_code == 204
    _upload(w.main_client, t["v"], "a.png", b"new picture")
    assert _get(t["sc"], t["v"], "a.png")[0] == 200


def test_own_address_link_served(co_admin_course, db, make_user, student_client_for):
    w = co_admin_course
    c = w.main_client
    t = _world(w, db, make_user, student_client_for)
    v = t["v"]
    _upload(c, v, "e.pdf")
    _upload(c, v, "f.pdf")
    b3 = _page(c, v, "Three", f"[notes](https://mathion.example/assets/{v}/e.pdf)")
    r = c.patch(f"/api/blocks/{b3}", json={"info": f"Read [this](https://mathion.example/assets/{v}/f.pdf)."})
    assert r.status_code == 200, r.text
    used = {a["filename"]: a["is_referenced"] for a in c.get(f"/api/versions/{v}/assets").json()}
    assert (used["e.pdf"], used["f.pdf"]) == (True, True)         # the info edit records its link
    assert [_get(t["sc"], v, n) for n in ("e.pdf", "f.pdf")] == [NOT_FOUND] * 2
    _publish(c, t["b2"])
    _publish(c, b3)
    assert [_get(t["sc"], v, n)[0] for n in ("e.pdf", "f.pdf")] == [200, 200]
    _upload(c, v, "late.png")                                      # the rebuild keeps both
    assert [_get(t["sc"], v, n)[0] for n in ("e.pdf", "f.pdf")] == [200, 200]


def test_block_info_reference_from_create(co_admin_course, db, make_user, student_client_for):
    w = co_admin_course
    c = w.main_client
    t = _world(w, db, make_user, student_client_for)
    v = t["v"]
    _upload(c, v, "g.pdf")
    _publish(c, t["b2"])
    b3 = _page(c, v, "Three", "Text.", info=f"See [the sheet](/assets/{v}/g.pdf).")
    used = {a["filename"]: a["is_referenced"] for a in c.get(f"/api/versions/{v}/assets").json()}
    assert used["g.pdf"] is True                                   # marked as used before any publish
    _publish(c, b3)
    assert _get(t["sc"], v, "g.pdf")[0] == 200


def test_app_script_survives_rebuild(co_admin_course, db, make_user, student_client_for):
    w = co_admin_course
    c = w.main_client
    t = _world(w, db, make_user, student_client_for)
    v = t["v"]
    _publish(c, t["b2"])
    b3 = c.post(f"/api/versions/{v}/blocks", json={"title": "App", "info": ""}).json()["id"]
    s = c.post(f"/api/blocks/{b3}/sequences", json={"title": "S"}).json()["id"]
    app = c.post(f"/api/sequences/{s}/items", json={"title": "App", "type": "interactive_app"}).json()["id"]
    script = _upload(c, v, "app.js", b"console.log(1)")
    assert c.patch(f"/api/items/{app}", json={"script_url": "app.js"}).status_code == 200
    _publish(c, b3)
    _upload(c, v, "other.png")                                     # an unrelated upload rebuilds the references
    assert _get(t["sc"], v, "app.js")[0] == 200
    assert c.delete(f"/api/assets/{script}", params={"force": "true"}).status_code == 204
    _upload(c, v, "app.js", b"console.log(2)")
    assert _get(t["sc"], v, "app.js")[0] == 200


def test_admin_and_teacher_get_any_file(co_admin_course, db, make_user, student_client_for, admin_client):
    w = co_admin_course
    t = _world(w, db, make_user, student_client_for)
    for client in (w.main_client, w.co_client, admin_client, t["tc"]):
        assert [_get(client, t["v"], n)[0] for n in ("b.png", "d.pdf")] == [200, 200]


def test_refusal_is_404(co_admin_course, db, make_user, student_client_for):
    t = _world(co_admin_course, db, make_user, student_client_for)
    assert _get(t["sc"], t["v"], "b.png") == _get(t["sc"], t["v"], "no-such-file.png")


def test_bare_name_in_block_info_not_a_reference(co_admin_course, db, make_user, student_client_for):
    w = co_admin_course
    c = w.main_client
    t = _world(w, db, make_user, student_client_for)
    v = t["v"]
    _upload(c, v, "h.pdf")
    _publish(c, t["b2"])
    _publish(c, _page(c, v, "Three", "Text.", info="See [h](h.pdf)."))   # block info links files by address only
    assert _get(t["sc"], v, "h.pdf") == NOT_FOUND
    _upload(c, v, "late.png")                                      # the rebuild agrees
    assert _get(t["sc"], v, "h.pdf") == NOT_FOUND


BAD_HOSTS = "![x](http://[foo]/y.png) ![y](//[server]/z.png) ![z](http://[foo/w.png)"


def test_odd_image_address_saves_everywhere(co_admin_course, db, make_user, student_client_for):
    w = co_admin_course
    c = w.main_client
    t = _world(w, db, make_user, student_client_for)
    v = t["v"]
    _publish(c, t["b2"])
    b3 = _page(c, v, "Odd", BAD_HOSTS, info=BAD_HOSTS)
    _upload(c, v, "late.png")                                      # the rebuild reads every text
    _publish(c, b3)


def test_question_files_follow_their_block(co_admin_course, db, make_user, student_client_for):
    from mathion.models import AssetReference, Item, Question, Sequence
    w = co_admin_course
    c = w.main_client
    t = _world(w, db, make_user, student_client_for)
    v = t["v"]
    _upload(c, v, "q1.png")
    _upload(c, v, "q2.png")
    seq2 = db.scalar(select(Sequence.id).where(Sequence.block_id == t["b2"]))
    quiz = c.post(f"/api/sequences/{seq2}/items", json={"title": "Q", "type": "quiz"}).json()["id"]
    r = c.post(f"/api/items/{quiz}/questions", json={"text_md": "Q?", "explanation_md": "![](q2.png)",
                                                     "type": "numeric_answer", "correct_numeric": "1", "precision": 2})
    assert r.status_code == 201, r.text
    # Block 1 is published, so its question goes in through the database.
    seq1 = db.scalar(select(Sequence.id).where(Sequence.block_id == t["b1"]))
    q = Question(item_id=db.scalar(select(Item.id).where(Item.sequence_id == seq1)), order=1,
                 type="text_answer", text_md="![](q1.png)", text_html="")
    db.add(q)
    db.flush()
    db.add(AssetReference(asset_id=db.scalar(select(Asset.id).where(Asset.version_id == v, Asset.filename == "q1.png")),
                          question_id=q.id))
    db.commit()
    assert _get(t["sc"], v, "q1.png")[0] == 200
    assert _get(t["sc"], v, "q2.png") == NOT_FOUND
    _upload(c, v, "late.png")                                      # the rebuild keeps question rows
    assert _get(t["sc"], v, "q1.png")[0] == 200
    assert _get(t["sc"], v, "q2.png") == NOT_FOUND


def test_version_info_file_served(co_admin_course, db, make_user, student_client_for):
    w = co_admin_course
    c = w.main_client
    v = c.post(f"/api/courses/{w.course.id}/versions", json={"label": "I", "info_md": ""}).json()["id"]
    _upload(c, v, "intro.png")
    assert c.patch(f"/api/versions/{v}", json={"info_md": "![](intro.png)"}).status_code == 200
    _upload(c, v, "unused.png")
    _publish(c, _page(c, v, "One", "Text."))
    student = make_user()
    db.add(StudentEnrollment(user_id=student.id, version_id=v, is_active=True))
    db.commit()
    sc = student_client_for(student.email)
    _upload(c, v, "late.png")                                      # the rebuild keeps the info row
    assert _get(sc, v, "intro.png")[0] == 200
    assert _get(sc, v, "unused.png") == NOT_FOUND


def test_mini_project_course_links_served(co_admin_course, db, make_user, student_client_for):
    from mathion.models import MiniProject, RunStudent
    w = co_admin_course
    c = w.main_client
    t = _world(w, db, make_user, student_client_for)
    v = t["v"]
    for name in ("m1.pdf", "m2.pdf", "m3.pdf"):
        _upload(c, v, name)
    v2 = c.post(f"/api/courses/{w.course.id}/versions", json={"label": "G", "info_md": ""}).json()["id"]
    v2_block = _page(c, v2, "Other", "Text.")
    _publish(c, v2_block)
    run = Run(version_id=v, title="R2", start_date=date(2026, 1, 1), end_date=date(2026, 12, 31), is_published=True)
    other = make_user()
    db.add_all([run, StudentEnrollment(user_id=other.id, version_id=v, is_active=True)])
    db.flush()
    student_id = db.scalar(select(StudentEnrollment.user_id).where(
        StudentEnrollment.version_id == v, StudentEnrollment.user_id != other.id))
    run2 = Run(version_id=v2, title="R3", start_date=date(2026, 1, 1), end_date=date(2026, 12, 31), is_published=True)
    db.add(run2)
    db.flush()
    db.add_all([RunStudent(run_id=run.id, user_id=student_id), RunStudent(run_id=run2.id, user_id=student_id)])
    db.add(MiniProject(run_id=run2.id, block_id=v2_block, is_published=True, assignment_html="",
                       assignment_md=f"Use [the data](https://mathion.example/assets/{v}/m3.pdf)."))
    mp1 = MiniProject(run_id=run.id, block_id=t["b1"], is_published=True, assignment_html="",
                      assignment_md=f"Use [the data](https://mathion.example/assets/{v}/m1.pdf).")
    mp2 = MiniProject(run_id=run.id, block_id=t["b2"], is_published=True, assignment_html="",
                      assignment_md=f"Use [the data](https://mathion.example/assets/{v}/m2.pdf).")
    db.add_all([mp1, mp2])
    db.commit()
    assert _get(t["sc"], v, "m1.pdf")[0] == 200                     # published block, visible mini-project
    assert _get(t["sc"], v, "m2.pdf") == NOT_FOUND                  # its block is not published
    assert _get(t["sc"], v, "m3.pdf") == NOT_FOUND                  # a run of another version
    assert _get(student_client_for(other.email), v, "m1.pdf") == NOT_FOUND   # not in this run
    mp1.is_published = False
    db.commit()
    assert _get(t["sc"], v, "m1.pdf") == NOT_FOUND                  # mini-project not published
    mp1.is_published = True
    run.is_published = False
    db.commit()
    assert _get(t["sc"], v, "m1.pdf") == NOT_FOUND                  # run not published
