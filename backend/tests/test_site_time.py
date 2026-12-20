"""The site's time zone: the names it can be, and the date text in emails."""
import subprocess
import sys
from datetime import datetime, timedelta, timezone

import pytest

from mathion.site_time import known_zones, when

AT = datetime(2027, 1, 14, 22, 59, tzinfo=timezone.utc)


def test_when():
    assert when(AT, "Europe/Copenhagen") == "14 Jan 2027 at 23:59"
    assert when(AT, "") == "14 Jan 2027 at 22:59 UTC"
    assert when(AT, "UTC") == "14 Jan 2027 at 22:59 UTC"


@pytest.mark.parametrize("zone", ["Mars/Base", "../etc/passwd", "Europe", "Europe/Copenhagen\x00"])
def test_a_zone_the_server_does_not_know_shows_utc(zone):
    assert when(AT, zone) == "14 Jan 2027 at 22:59 UTC"


def test_when_follows_summer_time():
    assert when(datetime(2027, 3, 28, 0, 30, tzinfo=timezone.utc), "Europe/Copenhagen") == "28 Mar 2027 at 01:30"
    assert when(datetime(2027, 3, 28, 1, 30, tzinfo=timezone.utc), "Europe/Copenhagen") == "28 Mar 2027 at 03:30"


def test_when_reads_the_moment_whatever_its_offset():
    assert when(AT.astimezone(timezone(timedelta(hours=-5))), "Europe/Copenhagen") == "14 Jan 2027 at 23:59"


def test_known_zones():
    zones = known_zones()
    assert zones == sorted(zones) and len(zones) == len(set(zones)) > 300
    assert "Europe/Copenhagen" in zones and "America/Argentina/Buenos_Aires" in zones and "UTC" in zones
    assert not [z for z in zones if z.startswith(("Etc/", "posix", "right"))]


@pytest.mark.parametrize("module", ["mathion.site_time", "mathion.notifications.templates"])
def test_imports_on_its_own(module):
    done = subprocess.run([sys.executable, "-c", f"import {module}"], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
