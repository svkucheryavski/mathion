"""A number in an address that the database cannot hold names nothing: 404, never a server error."""
import io

import pytest

BIG, LOW = 3_000_000_000, -3_000_000_000


@pytest.mark.parametrize("method, path", [
    ("get", f"/api/courses/{BIG}"),
    ("get", f"/api/courses/{LOW}"),
    ("get", f"/api/courses/{BIG}.0"),                   # the route reads "N.0" as N
    ("get", f"/api/courses/{2**31}"),
    ("get", f"/api/courses/{-2**31 - 1}"),
    ("get", f"/api/versions/{BIG}/admin-tree"),
    ("patch", f"/api/items/{BIG}"),
    ("get", f"/api/runs/{BIG}"),
    ("get", f"/assets/{BIG}/x.png"),
])
def test_out_of_range_id_is_not_found(admin_client, method, path):
    kw = {"json": {}} if method == "patch" else {}
    r = getattr(admin_client, method)(path, **kw)
    assert (r.status_code, r.json()["detail"]) == (404, "Not found")


def test_out_of_range_user_id_of_a_real_course_is_not_found(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "big-ids", "name": "B", "description": ""}).json()
    r = admin_client.delete(f"/api/courses/{course['id']}/co-admins/{BIG}")
    assert (r.status_code, r.json()["detail"]) == (404, "Not found")


def test_an_id_read_only_by_a_dependency_is_checked_too(admin_client):
    r = admin_client.post(f"/api/versions/{BIG}/archive-import/build", json={})   # the id sits in a dependency
    assert (r.status_code, r.json()["detail"]) == (404, "Not found")


def test_out_of_range_id_in_an_upload_is_not_found(admin_client):
    r = admin_client.post(f"/api/versions/{BIG}/assets", files={"file": ("a.png", io.BytesIO(b"x"), "image/png")})
    assert (r.status_code, r.json()["detail"]) == (404, "Not found")


@pytest.mark.parametrize("n", [2**31 - 1, -2**31])
def test_ends_of_the_database_range_are_ordinary_misses(admin_client, n):
    r = admin_client.get(f"/api/courses/{n}")
    assert (r.status_code, r.json()["detail"]) == (404, "Course not found")


def test_the_check_runs_before_sign_in(client):
    r = client.get(f"/api/courses/{BIG}")
    assert (r.status_code, r.json()["detail"]) == (404, "Not found")


@pytest.mark.parametrize("raw", ["abc", "9" * 5000])
def test_what_the_route_does_not_read_as_a_number_is_still_a_422(admin_client, raw):
    assert admin_client.get(f"/api/courses/{raw}").status_code == 422
