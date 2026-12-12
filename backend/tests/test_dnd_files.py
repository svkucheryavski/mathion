"""A drag-and-drop question's picture stays linked and framed at every other door."""
from mathion.models_auth import StudentEnrollment
from tests.publishing import publish_all
from tests.test_dnd_api import IA, ZA, _board_of, _dnd, _in_use, _item, _upload, _w, _zone
from tests.test_image_size import _png


def _setup(client):
    """A draft quiz whose drag-and-drop question shows pic.png (200 x 100), one zone and one item."""
    ids, q = _dnd(client)
    vid = ids["version"]["id"]
    _upload(client, vid, "pic.png", _png(200, 100))
    assert _w(client, q["id"], {"part": "background", "before": None, "value": {"file": "pic.png"}}).status_code == 200
    _w(client, q["id"], {"part": "zones", "before": [], "value": [_zone(ZA)]})
    _w(client, q["id"], {"part": "item", "before": None, "value": _item(IA, [ZA])})
    return ids, q, vid


def _student(db, make_user, student_client_for, vid):
    student = make_user()
    db.add(StudentEnrollment(user_id=student.id, version_id=vid, is_active=True))
    db.commit()
    return student_client_for(student.email)


def _force_delete(client, vid, name):
    asset = next(a for a in client.get(f"/api/versions/{vid}/assets").json() if a["filename"] == name)
    assert client.delete(f"/api/assets/{asset['id']}?force=true").status_code == 204


def test_new_question_syncs_with_board_rule(admin_client):
    ids, q = _dnd(admin_client)
    vid = ids["version"]["id"]
    _upload(admin_client, vid, "a.png", _png(5, 5))
    r = admin_client.post(f"/api/items/{ids['item']['id']}/questions",
                          json={"text_md": "See ![](a.png)", "type": "drag_and_drop"})
    assert r.status_code == 201
    assert _in_use(admin_client, vid) == {"a.png": True}


def test_picture_survives_text_edit(admin_client):
    ids, q, vid = _setup(admin_client)
    assert admin_client.patch(f"/api/questions/{q['id']}", json={"explanation_md": "Why."}).status_code == 200
    assert _in_use(admin_client, vid) == {"pic.png": True}


def test_picture_survives_publish(admin_client, db, make_user, student_client_for):
    ids, q, vid = _setup(admin_client)
    publish_all(admin_client, vid)
    assert _in_use(admin_client, vid) == {"pic.png": True}
    board = _board_of(admin_client, ids)
    assert board["items"][0]["text_html"] and board["frame"] == {"width": 200, "height": 100}
    sc = _student(db, make_user, student_client_for, vid)
    assert sc.get(f"/assets/{vid}/pic.png").status_code == 200


def test_publish_renders_board_and_reads_frame(admin_client, db):
    from mathion.models import Question
    ids, q, vid = _setup(admin_client)
    row = db.get(Question, q["id"])
    items = [{**row.board["items"][0], "text": "`x`", "text_html": "<b>old</b>"}]
    row.board = {**row.board, "frame": {"width": 7, "height": 7}, "items": items}
    db.commit()
    publish_all(admin_client, vid)
    board = _board_of(admin_client, ids)
    assert board["frame"] == {"width": 200, "height": 100}
    assert board["items"][0]["text_html"] == "<code>x</code>"


def test_picture_survives_other_upload(admin_client):
    ids, q, vid = _setup(admin_client)
    _upload(admin_client, vid, "other.png", _png(5, 5))
    assert _in_use(admin_client, vid) == {"other.png": False, "pic.png": True}


def test_reupload_other_size_refreshes_frame(admin_client):
    ids, q, vid = _setup(admin_client)
    _force_delete(admin_client, vid, "pic.png")
    assert _board_of(admin_client, ids)["frame"] == {"width": 200, "height": 100}
    _upload(admin_client, vid, "pic.png", _png(300, 300))
    assert _board_of(admin_client, ids)["frame"] == {"width": 300, "height": 300}
    assert _in_use(admin_client, vid) == {"pic.png": True}


def test_unreadable_reupload_keeps_frame(admin_client):
    ids, q, vid = _setup(admin_client)
    _force_delete(admin_client, vid, "pic.png")
    _upload(admin_client, vid, "pic.png", b"not a picture")
    assert _board_of(admin_client, ids)["frame"] == {"width": 200, "height": 100}


def test_version_copy_keeps_board_and_link(admin_client):
    ids, q, vid = _setup(admin_client)
    source = _board_of(admin_client, ids)
    r = admin_client.post(f"/api/versions/{vid}/duplicate", json={"label": "Copy"})
    assert r.status_code in (200, 201), r.text
    copy_id = r.json()["id"]
    tree = admin_client.get(f"/api/versions/{copy_id}/blocks").json()
    seq = admin_client.get(f"/api/blocks/{tree[0]['id']}/sequences").json()[0]
    item = admin_client.get(f"/api/sequences/{seq['id']}/items").json()[0]
    board = admin_client.get(f"/api/items/{item['id']}/questions").json()[0]["board"]
    assert board == source
    assert _in_use(admin_client, copy_id) == {"pic.png": True}


def test_version_copy_reads_frame_from_its_own_file(admin_client, db):
    from mathion.models import Question
    ids, q, vid = _setup(admin_client)
    row = db.get(Question, q["id"])
    row.board = {**row.board, "frame": {"width": 7, "height": 7}}   # a frame out of step with the file
    db.commit()
    copy_id = admin_client.post(f"/api/versions/{vid}/duplicate", json={"label": "Copy"}).json()["id"]
    tree = admin_client.get(f"/api/versions/{copy_id}/blocks").json()
    seq = admin_client.get(f"/api/blocks/{tree[0]['id']}/sequences").json()[0]
    item = admin_client.get(f"/api/sequences/{seq['id']}/items").json()[0]
    board = admin_client.get(f"/api/items/{item['id']}/questions").json()[0]["board"]
    assert board["frame"] == {"width": 200, "height": 100}


def test_copy_preflight_counts_background(admin_client):
    ids, q, vid = _setup(admin_client)
    _force_delete(admin_client, vid, "pic.png")
    r = admin_client.post(f"/api/versions/{vid}/duplicate", json={"label": "Copy"})
    assert r.status_code == 409 and "pic.png" in r.json()["detail"]


def test_deleting_question_frees_picture(admin_client):
    ids, q, vid = _setup(admin_client)
    assert admin_client.delete(f"/api/questions/{q['id']}").status_code == 204
    assert _in_use(admin_client, vid) == {"pic.png": False}


def _copy_board(client, copy_id):
    block = client.get(f"/api/versions/{copy_id}/blocks").json()[0]
    seq = client.get(f"/api/blocks/{block['id']}/sequences").json()[0]
    item = client.get(f"/api/sequences/{seq['id']}/items").json()[0]
    return client.get(f"/api/items/{item['id']}/questions").json()[0]["board"]


def test_reupload_in_a_copy_leaves_the_source_alone(admin_client):
    ids, q, vid = _setup(admin_client)
    copy_id = admin_client.post(f"/api/versions/{vid}/duplicate", json={"label": "Copy"}).json()["id"]
    _force_delete(admin_client, copy_id, "pic.png")
    _upload(admin_client, copy_id, "pic.png", _png(300, 300))
    assert _copy_board(admin_client, copy_id)["frame"] == {"width": 300, "height": 300}
    assert _board_of(admin_client, ids)["frame"] == {"width": 200, "height": 100}


def test_reupload_reaches_every_question_with_the_picture(admin_client):
    ids, q, vid = _setup(admin_client)
    q2 = admin_client.post(f"/api/items/{ids['item']['id']}/questions",
                           json={"text_md": "Again.", "type": "drag_and_drop"}).json()
    _w(admin_client, q2["id"], {"part": "background", "before": None, "value": {"file": "pic.png"}})
    _force_delete(admin_client, vid, "pic.png")
    _upload(admin_client, vid, "pic.png", _png(300, 300))
    boards = [x["board"] for x in admin_client.get(f"/api/items/{ids['item']['id']}/questions").json()]
    assert [b["frame"] for b in boards] == [{"width": 300, "height": 300}] * 2


def test_version_copy_renders_board_html_again(admin_client, db):
    from mathion.models import Question
    ids, q, vid = _setup(admin_client)
    row = db.get(Question, q["id"])
    row.board = {**row.board, "items": [{**row.board["items"][0], "text": "`x`", "text_html": "<b>old</b>"}]}
    db.commit()
    copy_id = admin_client.post(f"/api/versions/{vid}/duplicate", json={"label": "Copy"}).json()["id"]
    assert _copy_board(admin_client, copy_id)["items"][0]["text_html"] == "<code>x</code>"


def test_version_copy_reads_the_copys_file(admin_client, monkeypatch):
    import os
    from mathion.api import dnd_files
    ids, q, vid = _setup(admin_client)
    read = []
    real = dnd_files.file_image_size

    def spy(path):
        read.append(path)
        return real(path)

    monkeypatch.setattr(dnd_files, "file_image_size", spy)
    copy_id = admin_client.post(f"/api/versions/{vid}/duplicate", json={"label": "Copy"}).json()["id"]
    assert read and all(os.path.basename(os.path.dirname(p)) == str(copy_id) for p in read)
