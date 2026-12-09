"""Part 2 Task 1: checking an uploaded course archive."""
import copy
import json
from contextlib import contextmanager

import pytest

import mathion.api.olx_import as olx_import
from mathion.archive.export import build_document
from mathion.archive.format import FORMAT
from mathion.archive.importing import ImportBody, check_archive
from mathion.models import Asset, Course, CourseAdmin, CourseVersion
from mathion.olx.files import Limits
from mathion.site_settings import load as load_site
from tests.conftest import set_site
from tests.test_version_clone import _build_full_source

NEWER = "This archive was made by a newer Mathion. Update this server first."
NOT_ARCHIVE = "This file is not a Mathion course archive."
UNFINISHED_ARCHIVE = "This archive holds an unfinished import, not a course."
UNFINISHED_LABEL = "The label “{label}” starts like an unfinished import; the draft keeps it."
LIMITS = Limits(20 * 1024 * 1024, 500 * 1024 * 1024)
MB = 1024 * 1024


def _source(admin_client, db):
    """The full source's archive body: (course id, body)."""
    course, v, _ = _build_full_source(admin_client, db)
    version = db.get(CourseVersion, v["id"])
    doc = build_document(db, version).model_dump(mode="json")
    files = [{"name": a.filename, "size": a.file_size}
             for a in db.query(Asset).filter(Asset.version_id == version.id).order_by(Asset.filename)]
    db.rollback()
    return course["id"], {"document": doc, "files": files}


def _check(client, course_id, body):
    # json.dumps escapes a lone surrogate, as a browser's JSON.stringify does
    return client.post(f"/api/courses/{course_id}/archive-import/check", content=json.dumps(body),
                       headers={"Content-Type": "application/json"})


def _reasons(client, course_id, body):
    r = _check(client, course_id, body)
    assert r.status_code == 200, r.text
    return r.json()["reasons"]


def _item(body, n=0):
    return body["document"]["blocks"][0]["sequences"][0]["items"][n]


def _notes(client, course_id, body):
    r = _check(client, course_id, body)
    assert r.status_code == 200, r.text
    assert r.json()["reasons"] == [], r.json()["reasons"]
    return r.json()["notes"]


@contextmanager
def _limits_of(db, file_mb, total_mb):
    """This site's limits inside the with body."""
    site = load_site(db)
    old = (site.max_file_bytes // MB, site.max_total_bytes // MB)
    db.rollback()
    set_site(db, max_file_mb=file_mb, max_total_mb=total_mb)
    try:
        yield
    finally:
        set_site(db, max_file_mb=old[0], max_total_mb=old[1])


def _old_content_body(admin_client, db):
    """Content the platform once stored and today's editor refuses."""
    cid, body = _source(admin_client, db)
    first = body["document"]["blocks"][0]
    seq = first["sequences"][0]
    blocks = [dict(copy.deepcopy(first), slug=f"b{i}") for i in range(9)]
    blocks[0]["sequences"] = [dict(copy.deepcopy(seq), slug=f"s{i}") for i in range(17)]
    blocks[1]["info"] = "![x](data:image/png;base64,AAAA)"
    body["document"]["blocks"] = blocks
    single = next(q for q in _item(body, 2)["questions"] if q["type"] == "single_choice")
    for o in single["options"][:2]:
        o["is_correct"] = True
    body["document"]["version"]["label"] = "Archive (unfinished): L"
    return cid, body


def test_check_summarises_a_good_archive(admin_client, db):
    cid, body = _source(admin_client, db)
    r = _check(admin_client, cid, body)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["blocking"] is False and out["reasons"] == [] and out["notes"] == []
    assert out["summary"] == {"blocks": 1, "sequences": 1, "items": 4, "videos": 1, "pages": 1, "apps": 1,
                              "quizzes": 1, "files": 7, "bytes": sum(f["size"] for f in body["files"])}
    assert out["label"] == "L" and out["course_name"] == "F"
    assert out["made_by"] == body["document"]["made_by"]
    assert out["max_quiz_attempts"] == body["document"]["version"]["max_quiz_attempts"]


def test_check_refuses_newer_format(admin_client, db):
    cid, body = _source(admin_client, db)
    body["document"]["format"] = FORMAT + 1
    out = _check(admin_client, cid, body).json()
    assert out["blocking"] is True and out["reasons"] == [NEWER]


def test_check_refuses_not_an_archive(admin_client, db):
    cid, body = _source(admin_client, db)
    for value in ("1", True, 0, -1, None):
        b = copy.deepcopy(body)
        b["document"]["format"] = value
        assert _reasons(admin_client, cid, b) == [NOT_ARCHIVE], value
    del body["document"]["format"]
    assert _reasons(admin_client, cid, body) == [NOT_ARCHIVE]


def test_check_refuses_unknown_key(admin_client, db):
    cid, body = _source(admin_client, db)
    _item(body)["colour"] = "red"
    reasons = _reasons(admin_client, cid, body)
    assert len(reasons) == 1 and reasons[0].startswith("Block 1 › Sequence 1 › Item 1"), reasons


def test_check_refuses_nul_and_lone_surrogate(admin_client, db):
    cid, body = _source(admin_client, db)
    _item(body, 2)["questions"][0]["text_md"] = "a\x00b"
    reasons = _reasons(admin_client, cid, body)
    assert len(reasons) == 1 and reasons[0].startswith("Block 1 › Sequence 1 › Item 3 › Question 1") and "NUL" in reasons[0]
    _item(body, 2)["questions"][0]["text_md"] = "fine"
    body["document"]["blocks"][0]["title"] = "x\ud800y"
    assert _check(admin_client, cid, body).status_code == 422          # the JSON parser refuses it
    direct = check_archive(ImportBody.model_validate(body), LIMITS)
    assert len(direct.reasons) == 1 and direct.reasons[0].startswith("Block 1: title — holds text that is not valid")


def test_check_refuses_editor_rules(admin_client, db):
    cid, body = _source(admin_client, db)
    cases = {
        "used twice": lambda b: _item(b, 1).update(slug="sp"),
        "http://": lambda b: _item(b, 1).update(video_url="javascript:alert(1)"),
        "“sp.png” is not a .js file": lambda b: _item(b, 3).update(script="sp.png"),
        "“missing.js” is not in the archive": lambda b: _item(b, 3).update(script="missing.js"),
        "precision — must be 0 to 10": lambda b: _item(b, 2)["questions"][1].update(precision=11),
        "Option 1: text": lambda b: _item(b, 2)["questions"][0]["options"][0].update(text=""),
        "Version: label": lambda b: b["document"]["version"].update(label="   "),
        "Version: max_quiz_attempts": lambda b: b["document"]["version"].update(max_quiz_attempts=11),
        "Block 1: slug — is not a valid slug": lambda b: b["document"]["blocks"][0].update(slug="Not A Slug"),
        "“essay” is not an item type": lambda b: _item(b, 0).update(type="essay"),
        "an interactive app holds no text": lambda b: _item(b, 3).update(content_md="hi"),
        "correct_numeric": lambda b: _item(b, 2)["questions"][1].update(correct_numeric="12345678901.5"),
        "10 after the point": lambda b: _item(b, 2)["questions"][1].update(correct_numeric="1.00000000001"),
        "Item 1: title": lambda b: _item(b, 0).update(title=""),
        "Item 2: title": lambda b: _item(b, 1).update(title="t" * 201),
        "Item 1: slug — is not a valid slug": lambda b: _item(b, 0).update(slug="a" * 81),
        "Item 1: slug — is not a valid slug ": lambda b: _item(b, 0).update(slug="intro\n"),
        "“essay” is not a question type": lambda b: _item(b, 2)["questions"][0].update(type="essay"),
        "text_md — must not be empty": lambda b: _item(b, 2)["questions"][0].update(text_md=""),
        "correct_text": lambda b: _item(b, 2)["questions"][2].update(correct_text="c" * 501),
        "only an interactive app has a script": lambda b: _item(b, 0).update(script="app.js"),
        "Item 2: video_url": lambda b: _item(b, 1).update(video_url="https://e.com/" + "v" * 500),
        "Option 2: text": lambda b: _item(b, 2)["questions"][0]["options"][1].update(text="o" * 501),
        "Version: label ": lambda b: b["document"]["version"].update(label="l" * 201),
        "Version: max_quiz_attempts ": lambda b: b["document"]["version"].update(max_quiz_attempts=0),
        "Course: name": lambda b: b["document"]["course"].update(name="n" * 201),
        "made_by": lambda b: b["document"].update(made_by="m" * 101),
        "Item 2: video_url — a video needs its link": lambda b: _item(b, 1).update(video_url=None),
        "Item 1: content_md — a page needs its text": lambda b: _item(b, 0).update(content_md=None),
        "Question 2: precision": lambda b: _item(b, 2)["questions"][1].update(precision=True),
        "Option 1: is_correct": lambda b: _item(b, 2)["questions"][0]["options"][0].update(is_correct="yes"),
        "Version: max_quiz_attempts  ": lambda b: b["document"]["version"].update(max_quiz_attempts="3"),
    }
    for expected, change in cases.items():
        b = copy.deepcopy(body)
        change(b)
        reasons = _reasons(admin_client, cid, b)
        assert len(reasons) == 1 and expected.rstrip() in reasons[0], (expected, reasons)


def test_check_refuses_files(admin_client, db):
    cid, body = _source(admin_client, db)
    cases = {
        "Fig 1.PNG": lambda b: b["files"].append({"name": "Fig 1.PNG", "size": 3}),
        "a.exe": lambda b: b["files"].append({"name": "a.exe", "size": 3}),
        "sp.png": lambda b: b["files"].append({"name": "sp.png", "size": 3}),
        "empty.png": lambda b: b["files"].append({"name": "empty.png", "size": 0}),
        "huge.png": lambda b: b["files"].append({"name": "huge.png", "size": 55 * MB + 1}),
        "exp.png": lambda b: b["files"].remove(next(f for f in b["files"] if f["name"] == "exp.png")),
    }
    for name, change in cases.items():
        b = copy.deepcopy(body)
        change(b)
        reasons = _reasons(admin_client, cid, b)
        assert len(reasons) == 1 and f"“{name}”" in reasons[0], (name, reasons)


def test_check_accepts_half_written_draft(admin_client, db):
    cid, body = _source(admin_client, db)
    _item(body, 2)["questions"][1]["correct_numeric"] = None
    _item(body, 3)["script"] = None
    _item(body, 2)["questions"][3]["options"] = []
    seqs = body["document"]["blocks"][0]["sequences"]
    seqs.append({"title": "Empty", "slug": "empty", "items": []})
    seqs[0]["items"].append({"title": "Q2", "slug": "q2", "type": "quiz", "content_md": None, "video_url": None,
                             "script": None, "questions": []})
    out = _check(admin_client, cid, body).json()
    assert out["blocking"] is False, out["reasons"]


def test_check_unfinished_import_label(admin_client, db):
    cid, body = _source(admin_client, db)
    for label in ("Archive (unfinished): X", "Open edX (unfinished): X"):
        b = copy.deepcopy(body)
        b["document"]["version"]["label"] = label
        # with blocks the build keeps the label as a built draft
        assert _notes(admin_client, cid, b) == [UNFINISHED_LABEL.format(label=label)], label
        b["document"]["blocks"] = []
        b["document"]["version"]["info_md"] = ""
        assert _reasons(admin_client, cid, b) == [UNFINISHED_ARCHIVE], label


def test_check_needs_course_admin(auth_client, client, db, test_user):
    course = Course(slug="other", name="O", description="")
    db.add(course)
    db.commit()
    body = {"document": {}, "files": []}
    assert _check(auth_client, course.id, body).status_code == 403
    assert _check(client, course.id, body).status_code == 401
    assert _check(auth_client, 999999, body).status_code == 404
    db.add(CourseAdmin(course_id=course.id, user_id=test_user.id))
    db.commit()
    assert _check(auth_client, course.id, body).status_code == 200


def test_check_body_cap(admin_client, db, monkeypatch):
    cid, body = _source(admin_client, db)
    monkeypatch.setattr(olx_import, "MAX_BODY", 100)
    assert _check(admin_client, cid, body).status_code == 413


def test_check_accepts_real_rows(admin_client, db):
    """Rows the editor can hold: an app with a video link, a page with empty text, one slug reused in sibling sequences."""
    cid, body = _source(admin_client, db)
    _item(body, 3)["video_url"] = "https://e.com/x"
    _item(body, 0)["content_md"] = ""
    seqs = body["document"]["blocks"][0]["sequences"]
    seqs.append({"title": "Two", "slug": "two", "items": [copy.deepcopy(_item(body, 1))]})
    out = _check(admin_client, cid, body).json()
    assert out["blocking"] is False, out["reasons"]


def test_check_notes_blocks_and_sequences_over_the_caps(admin_client, db):
    cid, body = _source(admin_client, db)
    blocks = body["document"]["blocks"]
    first = blocks[0]
    b = copy.deepcopy(body)
    b["document"]["blocks"] = [dict(copy.deepcopy(first), slug=f"b{i}") for i in range(9)]
    assert _notes(admin_client, cid, b) == [
        "The course has 9 blocks; the editor allows 8 per version, so a block can be added only once fewer than 8 remain."]
    seq = first["sequences"][0]
    first["sequences"] = [dict(copy.deepcopy(seq), slug=f"s{i}") for i in range(17)]
    assert _notes(admin_client, cid, body) == ["Block 1: it has 17 sequences; the editor allows 16 per block, "
                                               "so a sequence can be added to it only once fewer than 16 remain"]


def test_check_many_shape_errors_give_one_line(admin_client, db):
    cid, body = _source(admin_client, db)
    body["document"]["blocks"] = [{} for _ in range(30)]
    reasons = _reasons(admin_client, cid, body)
    assert len(reasons) == 1 and reasons[0].endswith("problems in mathion-course.json, so it cannot be imported."), reasons


def test_check_cuts_long_reasons(admin_client, db):
    cid, body = _source(admin_client, db)
    b = copy.deepcopy(body)
    _item(b)["k" * 5000] = 1
    reasons = _reasons(admin_client, cid, b)
    assert len(reasons) == 1 and len(reasons[0]) < 400, reasons
    b = copy.deepcopy(body)
    _item(b)["type"] = "t" * 5000
    reasons = _reasons(admin_client, cid, b)
    assert len(reasons) == 1 and len(reasons[0]) < 400, reasons
    b = copy.deepcopy(body)
    _item(b)["content_md"] = " ".join(f"![x](m{i:02}.png)" for i in range(30))
    reasons = _reasons(admin_client, cid, b)
    assert len(reasons) == 1 and "“m19.png”" in reasons[0] and "“m20.png”" not in reasons[0], reasons
    assert reasons[0].endswith("and 10 more."), reasons
    b = copy.deepcopy(body)
    _item(b)["content_md"] = "![x](data:image/png;base64," + "A" * 5000 + ")"
    reasons = _reasons(admin_client, cid, b)
    assert len(reasons) == 1 and "data: URL" in reasons[0] and len(reasons[0]) < 400, reasons


def test_check_cuts_the_reason_list(admin_client, db):
    cid, body = _source(admin_client, db)
    items = body["document"]["blocks"][0]["sequences"][0]["items"]
    items += [dict(copy.deepcopy(items[0]), slug=f"x{i}", title="") for i in range(25)]
    reasons = _reasons(admin_client, cid, body)
    assert len(reasons) == 21 and reasons[-1] == "… and 5 more problems", reasons


def test_check_reads_on_past_the_block_caps(admin_client, db):
    cid, body = _source(admin_client, db)
    first = body["document"]["blocks"][0]
    body["document"]["blocks"] = [dict(copy.deepcopy(first), slug=f"b{i}", title="") for i in range(9)]
    out = _check(admin_client, cid, body).json()
    assert out["blocking"] is True and len(out["reasons"]) == 9 and out["reasons"][8].startswith("Block 9: title"), out
    assert out["notes"] == [
        "The course has 9 blocks; the editor allows 8 per version, so a block can be added only once fewer than 8 remain."]


def test_check_counts_bad_text_past_the_shown_lines(admin_client, db):
    cid, body = _source(admin_client, db)
    _item(body)["questions"] = [dict(copy.deepcopy(_item(body, 2)["questions"][2]), text_md="\x00") for _ in range(30)]
    reasons = _reasons(admin_client, cid, body)
    assert len(reasons) == 21 and reasons[-1] == "… and 10 more problems", reasons


def test_check_file_list_is_strict(admin_client, db):
    cid, body = _source(admin_client, db)
    body["files"][0]["size"] = str(body["files"][0]["size"])
    assert _check(admin_client, cid, body).status_code == 422


def test_check_names_a_huge_exponent_instead_of_failing(admin_client, db):
    cid, body = _source(admin_client, db)
    qs = [q for it in body["document"]["blocks"][0]["sequences"][0]["items"] for q in it["questions"]]
    numeric = next(q for q in qs if q["type"] == "numeric_answer")
    for value in ("1e1000000", "-9E+999999998", "0E+2000000000", "0E-2000000000"):
        numeric["correct_numeric"] = value
        reasons = _reasons(admin_client, cid, body)
        assert len(reasons) == 1 and reasons[0].endswith("correct_numeric — must have at most 10 digits before and 10 after the point"), reasons


def test_check_refuses_an_absurd_file_size(admin_client, db):
    cid, body = _source(admin_client, db)
    body["files"][0]["size"] = 10 ** 30
    r = _check(admin_client, cid, body)
    assert r.status_code == 422


def test_check_question_rules_and_the_single_choice_note(admin_client, db):
    cid, body = _source(admin_client, db)
    items = body["document"]["blocks"][0]["sequences"][0]["items"]
    quiz = next(it for it in items if it["type"] == "quiz")
    page = next(it for it in items if it["type"] == "static_page")
    page["questions"] = [copy.deepcopy(quiz["questions"][0])]
    numeric = next(q for q in quiz["questions"] if q["type"] == "numeric_answer")
    numeric["options"] = [{"text": "x", "is_correct": False}]
    single = next(q for q in quiz["questions"] if q["type"] == "single_choice")
    for o in single["options"]:
        o["is_correct"] = True
    out = _check(admin_client, cid, body).json()
    reasons = " | ".join(out["reasons"])
    assert "questions — only a quiz holds questions" in reasons
    assert "options — only a choice question has options" in reasons
    assert "single-choice" not in reasons
    assert any(n.endswith("options — a single-choice question with several correct options; publishing asks for one")
               for n in out["notes"]), out["notes"]


def test_old_content_is_a_note_not_a_reason(admin_client, db):
    cid, body = _old_content_body(admin_client, db)
    out = _check(admin_client, cid, body).json()
    assert out["blocking"] is False and out["reasons"] == [], out["reasons"]
    notes = " | ".join(out["notes"])
    assert "The course has 9 blocks; the editor allows 8 per version" in notes
    assert "Block 1: it has 17 sequences; the editor allows 16 per block" in notes
    assert "Block 2: info — holds an image pasted as a data: URL, which is kept in the text but not shown" in notes
    assert "options — a single-choice question with several correct options; publishing asks for one" in notes
    assert "The label “Archive (unfinished): L” starts like an unfinished import; the draft keeps it." in notes
    assert out["summary"]["blocks"] == 9


def test_site_limits_are_notes(admin_client, db):
    cid, body = _source(admin_client, db)
    with _limits_of(db, file_mb=1, total_mb=1):
        body["files"][0]["size"] = 2 * MB
        out = _check(admin_client, cid, body).json()
    assert out["reasons"] == [], out["reasons"]
    assert "1 file is over this site's limit of 1 MB per file; it will be imported anyway." in out["notes"]
    assert ("The archive's files add up to more than this site's limit of 1 MB per course version; they will be "
            "imported anyway, but the version cannot be duplicated, and no file can be added to it, "
            "until the limit is raised or files are removed.") in out["notes"]
    body["files"][1]["size"] = 2 * MB
    with _limits_of(db, file_mb=1, total_mb=500):
        notes = _notes(admin_client, cid, body)
    assert notes == ["2 files are over this site's limit of 1 MB per file; they will be imported anyway."]


def test_trailing_dash_name_is_a_note(admin_client, db):
    cid, body = _source(admin_client, db)
    name = "a" * 250 + "-.png"                           # 255: what sanitize_filename cut before 87a60388
    body["files"].append({"name": name, "size": 3})
    _item(body)["content_md"] += f"\n\n![old]({name})"
    notes = _notes(admin_client, cid, body)
    assert len(notes) == 1 and notes[0].startswith("The file “aaaa") and notes[0].endswith(
        "has a name an upload today would change; it keeps its name."), notes


@pytest.mark.parametrize("name", ["A.png", "fig 1.png", ".delete-x.js", "x.PNG", "é" * 251 + ".png", "a/b.png",
                                  "n\x00.png", "a.png\n", "a.b.png", "a" * 252 + ".png", "noext", ""])
def test_names_outside_the_shape_are_reasons(admin_client, db, name):
    cid, body = _source(admin_client, db)
    body["files"].append({"name": name, "size": 3})
    out = _check(admin_client, cid, body).json()
    assert out["blocking"] is True and len(out["reasons"]) == 1, out
    assert out["reasons"][0].endswith(
        "has a name Mathion never stores (lowercase letters, digits and hyphens, then a dot and an extension)."), out


def test_a_shaped_name_with_a_refused_extension_is_a_reason(admin_client, db):
    cid, body = _source(admin_client, db)
    body["files"].append({"name": "a.exe", "size": 3})
    assert _reasons(admin_client, cid, body) == ["The file “a.exe” is of a type the server does not accept."]


def test_file_over_55_mb_is_a_reason(admin_client, db):
    cid, body = _source(admin_client, db)
    body["files"].append({"name": "big.png", "size": 55 * MB + 1})
    out = _check(admin_client, cid, body).json()
    assert out["reasons"] == ["The file “big.png” is 56 MB; an archive can carry files up to 55 MB."], out
    assert out["notes"] == [], out["notes"]              # refused, so never "imported anyway"
    body["files"][-1]["size"] = 55 * MB
    site = load_site(db)
    db.rollback()
    assert _notes(admin_client, cid, body) == [
        f"1 file is over this site's limit of {site.max_file_bytes // MB} MB per file; it will be imported anyway."]


def test_a_refused_file_is_not_counted_against_the_site_limits(admin_client, db):
    cid, body = _source(admin_client, db)
    body["files"] += [{"name": "Big.png", "size": 2 * MB}, {"name": "b.exe", "size": 2 * MB},
                      {"name": "twice.png", "size": 2 * MB}, {"name": "twice.png", "size": 2 * MB}]
    with _limits_of(db, file_mb=1, total_mb=1):
        out = _check(admin_client, cid, body).json()
    assert len(out["reasons"]) == 3 and out["notes"] == [], out


def test_a_very_long_name_is_a_reason_not_a_422(admin_client, db):
    cid, body = _source(admin_client, db)
    body["files"].append({"name": "a" * 5000 + ".png", "size": 3})
    reasons = _reasons(admin_client, cid, body)
    assert len(reasons) == 1 and reasons[0].startswith("The file “aaaa") and len(reasons[0]) < 250, reasons


def test_notes_are_cut_like_reasons(admin_client, db):
    cid, body = _source(admin_client, db)
    body["files"] += [{"name": f"a{i}-.png", "size": 3} for i in range(25)]
    notes = _notes(admin_client, cid, body)
    assert len(notes) == 21 and notes[-1] == "… and 5 more notes", notes
