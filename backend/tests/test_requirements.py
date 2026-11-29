"""pyproject.toml keeps out the versions with known advisories and the fastapi hold."""
import tomllib
from pathlib import Path

import pytest
from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

ROOT = Path(__file__).resolve().parents[1]


def _declared(dev: bool = False) -> dict[str, Requirement]:
    project = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]
    deps = project["dependencies"] + (project["optional-dependencies"]["dev"] if dev else [])
    return {canonicalize_name(r.name): r for r in map(Requirement, deps)}


def _pins() -> dict[str, str]:
    lines = (ROOT / "constraints.txt").read_text().splitlines()
    return {canonicalize_name(n): v for n, v in (ln.split("==") for ln in lines if "==" in ln and not ln.startswith("#"))}


@pytest.mark.parametrize("name, below_fix", [
    ("starlette", "1.3.0"), ("pydantic-settings", "2.14.1"), ("python-multipart", "0.0.30"), ("nh3", "0.3.7"),
])
def test_floors_exclude_versions_with_advisories(name, below_fix):
    assert not _declared()[name].specifier.contains(below_fix)


def test_fastapi_held_below_the_opentelemetry_release():
    assert not _declared()["fastapi"].specifier.contains("0.142.0")


def test_constraints_satisfy_the_declared_ranges():
    declared = _declared(dev=True)
    for name, version in _pins().items():
        req = declared.get(name)
        assert req is None or req.specifier.contains(version), f"{name}=={version}"


def test_testclient_uses_httpx2():
    assert "httpx2" in _declared(dev=True) and "httpx" not in _declared(dev=True)
    assert "httpx2" in _pins() and "httpx" not in _pins()
    import starlette.testclient
    assert starlette.testclient.httpx.__name__ == "httpx2"                # what the client really loads
