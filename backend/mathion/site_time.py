"""The site's time zone (the panel's Settings) and the date text in emails."""
from datetime import datetime, timezone
from functools import cache
from zoneinfo import ZoneInfo, available_timezones

MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
# Places only: no Etc/GMT+1, no old country names.
_REGIONS = ("Africa/", "America/", "Antarctica/", "Arctic/", "Asia/", "Atlantic/", "Australia/", "Europe/",
            "Indian/", "Pacific/")


@cache
def known_zones() -> list[str]:
    """The time zones this server knows, as the Settings list shows them."""
    return sorted(z for z in available_timezones() if z == "UTC" or z.startswith(_REGIONS))


def when(at: datetime, zone: str) -> str:
    """ "14 Jan 2027 at 23:59" in the site's zone; in UTC, and saying so, without a known one."""
    local = zone != "UTC" and zone in known_zones()
    t = at.astimezone(ZoneInfo(zone) if local else timezone.utc)
    return f"{t.day} {MONTHS[t.month - 1]} {t.year} at {t:%H:%M}" + ("" if local else " UTC")
