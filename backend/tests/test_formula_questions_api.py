"""Text kinds and formula settings through the authoring API."""
from sqlalchemy import text

from mathion.formula.check import default_formula
from tests.publishing import publish_all

GOOD = {"variables": [{"name": "x", "low": 1, "high": 10}], "samples": 20, "tolerance": "0.001%",
        "case_sensitive": False}


def _quiz(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "fx", "name": "Fx", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B1", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S1"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={"title": "Quiz", "type": "quiz"}).json()
    return version, item


def _new(admin_client, item, **body):
    return admin_client.post(f"/api/items/{item['id']}/questions",
                             json={"text_md": "Q", "type": "text_answer", **body})


def test_existing_and_default_kind_is_plain(admin_client, db):
    _, item = _quiz(admin_client)
    r = _new(admin_client, item, correct_text="cat")
    assert r.status_code == 201
    assert r.json()["text_kind"] == "plain" and r.json()["formula"] is None
    db.execute(text("INSERT INTO questions (item_id, text_md, text_html, type, \"order\") "
                    "VALUES (:i, 'Old', 'Old', 'text_answer', 9)"), {"i": item["id"]})
    db.commit()
    assert db.execute(text("SELECT text_kind FROM questions WHERE text_md = 'Old'")).scalar() == "plain"


def test_create_math_with_and_without_settings(admin_client):
    _, item = _quiz(admin_client)
    r = _new(admin_client, item, text_kind="math", correct_text="x^2", formula=GOOD)
    assert r.status_code == 201, r.text
    assert r.json()["formula"]["variables"] == [{"name": "x", "low": 1.0, "high": 10.0}]
    r = _new(admin_client, item, text_kind="math", correct_text="a*b")
    assert r.status_code == 201, r.text
    assert r.json()["formula"] == default_formula("a*b")
    r = _new(admin_client, item, text_kind="math")
    assert r.status_code == 201, r.text                # an empty draft is allowed
    assert r.json()["formula"] == default_formula("")


def test_kind_rules(admin_client):
    _, item = _quiz(admin_client)
    assert admin_client.post(f"/api/items/{item['id']}/questions",
                             json={"text_md": "Q", "type": "single_choice", "text_kind": "math"}).status_code == 422
    assert _new(admin_client, item, text_kind="chem", correct_text="H2O", formula=GOOD).status_code == 422
    assert _new(admin_client, item, correct_text="cat", formula=GOOD).status_code == 422
    assert _new(admin_client, item, text_kind="bio", correct_text="cat").status_code == 422
    assert _new(admin_client, item, text_kind="chem", correct_text="H2O").status_code == 201


def test_shape_checked_even_when_empty(admin_client):
    _, item = _quiz(admin_client)
    bad = {**GOOD, "samples": 0}
    r = _new(admin_client, item, text_kind="math", formula=bad)
    assert r.status_code == 422
    assert "Samples" in r.json()["detail"]
    r = _new(admin_client, item, text_kind="math", correct_text="x+y", formula=GOOD)
    assert r.status_code == 422
    assert "y is not a variable" in r.json()["detail"]


def test_patch_kind_switch(admin_client):
    _, item = _quiz(admin_client)
    q = _new(admin_client, item, text_kind="math", correct_text="x^2", formula=GOOD).json()
    r = admin_client.patch(f"/api/questions/{q['id']}", json={"text_kind": "plain"})
    assert r.status_code == 200, r.text
    assert r.json()["formula"] is None
    r = admin_client.patch(f"/api/questions/{q['id']}", json={"text_kind": "math"})
    assert r.status_code == 200, r.text
    assert r.json()["formula"] == default_formula("x^2")
    assert admin_client.patch(f"/api/questions/{q['id']}", json={"text_kind": None}).status_code == 422
    assert admin_client.patch(f"/api/questions/{q['id']}", json={"correct_text": " "}).status_code == 422
    r = admin_client.patch(f"/api/questions/{q['id']}", json={"correct_text": "x+y"})
    assert r.status_code == 422
    r = admin_client.patch(f"/api/questions/{q['id']}",
                           json={"correct_text": "x+y", "formula": {**GOOD, "variables": [
                               {"name": "x", "low": 1, "high": 2}, {"name": "y", "low": 1, "high": 2}]}})
    assert r.status_code == 200, r.text


def test_published_block_rules(admin_client):
    version, item = _quiz(admin_client)
    q = _new(admin_client, item, text_kind="math", correct_text="x^2", formula=GOOD).json()
    publish_all(admin_client, version["id"])
    assert admin_client.patch(f"/api/questions/{q['id']}", json={"text_kind": "plain"}).status_code == 409
    r = admin_client.patch(f"/api/questions/{q['id']}", json={"formula": {**GOOD, "samples": 30}})
    assert r.status_code == 200, r.text
    assert r.json()["formula"]["samples"] == 30
    r = admin_client.patch(f"/api/questions/{q['id']}", json={"formula": {**GOOD, "samples": 300}})
    assert r.status_code == 422


def test_publish_check(admin_client, db):
    version, item = _quiz(admin_client)
    q = _new(admin_client, item, text_kind="math").json()
    r = publish_all(admin_client, version["id"], expect_ok=False)
    assert r.status_code == 409 and "correct_text" in r.json()["detail"]
    db.execute(text("UPDATE questions SET correct_text = 'x+y' WHERE id = :i"), {"i": q["id"]})
    db.execute(text("UPDATE questions SET formula = CAST(:f AS json) WHERE id = :i"),
               {"i": q["id"], "f": '{"variables": [{"name": "x", "low": 1.0, "high": 10.0}], "samples": 20, '
                                    '"tolerance": "0.001%", "case_sensitive": false}'})
    db.commit()
    r = publish_all(admin_client, version["id"], expect_ok=False)
    assert r.status_code == 409 and "y is not a variable" in r.json()["detail"]


def test_patch_with_text_checks_formula_first(admin_client, db):
    _, item = _quiz(admin_client)
    q = _new(admin_client, item, text_kind="math", correct_text="x^2", formula=GOOD).json()
    r = admin_client.patch(f"/api/questions/{q['id']}", content=(
        '{"text_md": "New $x$", "formula": {"variables": [{"name": "x", "low": 1, "high": 1e999}], '
        '"samples": 20, "tolerance": "0.001%", "case_sensitive": false}}'), headers={"Content-Type": "application/json"})
    assert r.status_code == 422, r.text
    db.rollback()                                      # tests share one session; a real request gets a fresh one
    r = admin_client.patch(f"/api/questions/{q['id']}", json={"text_md": "New $x$", "formula": GOOD})
    assert r.status_code == 200 and isinstance(r.json()["formula"]["variables"][0]["low"], float)


def test_blank_check_uses_the_grammar_spaces(admin_client):
    _, item = _quiz(admin_client)
    # U+2003 is not grammar whitespace: it is a formula that cannot be read, not a blank draft.
    r = _new(admin_client, item, text_kind="math", correct_text="\u2003", formula=GOOD)
    assert r.status_code == 422, r.text
