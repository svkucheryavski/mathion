"""Convert an Open edX drag-and-drop-v2 component into a drag-and-drop question."""
import json
import math
import re
import xml.etree.ElementTree as ET
from collections.abc import Mapping

from mathion.dnd.board import (
    IMAGE_EXTENSIONS, MAX_ITEMS, MAX_ZONES, NEW_FRAME, BoardError, check_board, new_key, normalise_zone,
)
from mathion.image_size import Picture
from mathion.olx.html_md import parse_html, text_only
from mathion.olx.links import LinkTargets, classify_link
from mathion.olx.quiz import PlanQuestion, option_text
from mathion.olx.report import Report
from mathion.olx.tree import _clean as clean_name

_FULL = 10000                                          # hundredths of a percent
_MAX_FRAME = 2**31 - 1
_NUMBER = re.compile(r"[ \t\n\r]*[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)[ \t\n\r]*")
# controls, direction overrides and lone halves from JSON escapes
_UNSAFE = re.compile("[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ud800-\udfff]")
_SHOWN = 120                                           # longest address quoted in a report line


class _Skip(Exception):
    """The component is not imported; the message is the reason."""


def _unreadable() -> _Skip:
    return _Skip("its data could not be read")


def _str(value: object, default: str = "") -> str:
    if value is None:
        return default
    if not isinstance(value, str):
        raise _unreadable()
    return value


def _list(value: object) -> list:
    if value is None:
        return []
    if not isinstance(value, list):
        raise _unreadable()
    return value


def _pixels(value: object) -> float:
    if type(value) is int:
        return float(value) if abs(value) < 2**63 else (1e18 if value > 0 else -1e18)
    if type(value) is float and math.isfinite(value):
        return value
    if type(value) is str and _NUMBER.fullmatch(value):
        number = float(value)
        if math.isfinite(number):
            return number
    raise _Skip("a zone's position or size could not be read")


def _plain(html: str) -> str:
    # cleaned after parsing, so characters written as HTML references are caught too
    return re.sub(" {2,}", " ", _UNSAFE.sub("", text_only(parse_html(html)))).strip()


def _hundredths(pixels: float, side: int) -> int:
    share = pixels * _FULL / side
    return round(max(min(share, 1e9), -1e9))           # min/max also tame an infinite product


def _extent(values: list[float]) -> int:
    far = max(values)
    if far > _MAX_FRAME:                               # also +inf
        return _MAX_FRAME
    if far < 1:                                        # also -inf
        return 1
    return math.ceil(far)                              # up, so no zone reaches past it


def _shown(address: str) -> str:
    return address if len(address) <= _SHOWN else address[:_SHOWN] + "…"


def _one_per_zone(node: ET.Element, report: Report, where: str) -> bool:
    raw = (node.get("max_items_per_zone") or "").strip()
    if not raw.isascii() or not raw.isdigit():
        return False
    digits = raw.lstrip("0") or "0"
    if digits == "1":
        return True
    if digits != "0":
        shown = digits if len(digits) <= 9 else digits[:9] + "…"
        report.add("changed", where, f"It allowed {shown} items per zone; Mathion allows one or any number, "
                                     "so it now allows any number")
    return False


def _zones(raw: list) -> tuple[list[dict], dict[str, str], list[str], list[str]]:
    """Zones with pixel geometry, their key by id, their titles and keys in order."""
    zones, by_id, titles, keys = [], {}, [], []
    taken: set[str] = set()
    for z in raw:
        if not isinstance(z, dict):
            raise _unreadable()
        title = _str(z.get("title"))
        description = _str(z.get("description"))
        uid = z.get("uid")
        zone_id = uid if isinstance(uid, str) and uid else title
        if zone_id in by_id:
            raise _Skip("two zones have the same id")
        key = new_key("z", taken)
        by_id[zone_id] = key
        titles.append(title)
        keys.append(key)
        zones.append({"key": key, "label": _plain(title), "description": _plain(description),
                      "px": [_pixels(z.get(k)) for k in ("x", "y", "width", "height")]})
    return zones, by_id, titles, keys


def _item_zones(item: dict, by_id: dict[str, str], titles: list[str], keys: list[str]) -> list[str]:
    refs = item.get("zones")
    if refs is not None:
        out = []
        for ref in _list(refs):
            if not isinstance(ref, str):
                raise _unreadable()
            if ref not in by_id:
                raise _Skip("an item names a zone that does not exist")
            if by_id[ref] not in out:
                out.append(by_id[ref])
        return out
    old = item.get("zone", "none")
    if not isinstance(old, str):                       # null too: only an absent zone or "none" is a decoy
        raise _unreadable()
    if old == "none":
        return []
    found = [k for t, k in zip(titles, keys) if t == old]
    if len(found) != 1:
        raise _Skip("an item names a zone that does not exist")
    return found


def _background(data: dict, targets: LinkTargets, pictures: Mapping[str, Picture | None]) -> tuple[str | None, Picture | None, str | None]:
    """(file, picture, why it is missing); a file with no picture is not in the draft yet."""
    address = _str(data.get("targetImg"))
    if not any(c.isprintable() and not c.isspace() for c in address):
        return None, None, "it has none"
    link = classify_link(address, targets, image=True)
    if link.kind == "web":
        return None, None, f"it is on another website: {_shown(link.url)}"
    if link.kind == "text":
        if link.missing and link.missing[0] == "skipped":
            return None, None, f"“{_shown(link.missing[1])}” was not uploaded"
        return None, None, f"“{_shown(link.missing[1] if link.missing else address.strip())}” is not in the export"
    target = link.url
    if "." not in target or target.rsplit(".", 1)[1].lower() not in IMAGE_EXTENSIONS:
        return None, None, f"“{_shown(target)}” is not a PNG, JPEG or GIF picture"
    if target not in pictures:
        return target, None, None
    if pictures[target] is None or min(pictures[target][:2]) <= 0:
        return None, None, f"“{_shown(target)}” could not be read as a picture"
    return target, pictures[target], None


def _edge_line(moved: list[int]) -> str:
    if len(moved) == 1:
        return f"Zone {moved[0]} reached past the picture's edge and was moved inside it; check its position"
    return (f"Zones {', '.join(map(str, moved))} reached past the picture's edge and were moved inside it; "
            "check their positions")


def _board(node: ET.Element, targets: LinkTargets, pictures: Mapping[str, Picture | None],
           report: Report, where: str, the: str) -> dict:
    raw = node.get("data")
    if raw is None or not raw.strip():
        raise _Skip("it has no data, so Open edX showed its built-in demo")
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError):
        raise _unreadable() from None
    if not isinstance(data, dict):
        raise _unreadable()
    raw_zones, raw_items = _list(data.get("zones")), _list(data.get("items"))
    if len(raw_zones) > MAX_ZONES:
        raise _Skip(f"it has more than {MAX_ZONES} zones")
    if len(raw_items) > MAX_ITEMS:
        raise _Skip(f"it has more than {MAX_ITEMS} items")
    zones, by_id, titles, keys = _zones(raw_zones)
    taken = set(keys)
    items = []
    for item in raw_items:
        if not isinstance(item, dict):
            raise _unreadable()
        text = option_text(_plain(_str(item.get("displayName"))), report, where)
        items.append({"key": new_key("i", taken), "text": text, "zones": _item_zones(item, by_id, titles, keys),
                      "right": "", "wrong": ""})
    file, picture, why = _background(data, targets, pictures)
    description = _plain(_str(data.get("targetImgDescription")))
    if picture is not None:
        frame = {"width": picture.width, "height": picture.height}
    elif zones:
        frame = {"width": _extent([z["px"][0] + z["px"][2] for z in zones]),
                 "height": _extent([z["px"][1] + z["px"][3] for z in zones])}
    else:
        frame = dict(NEW_FRAME)
    moved = []
    for n, zone in enumerate(zones, 1):
        x, y, w, h = zone.pop("px")
        # edges rounded on their own, so neighbouring zones keep no gap and no overlap
        left, right = _hundredths(x, frame["width"]), _hundredths(x + w, frame["width"])
        top, bottom = _hundredths(y, frame["height"]), _hundredths(y + h, frame["height"])
        fixed = normalise_zone({**zone, "x": left, "y": top, "w": right - left, "h": bottom - top})
        if (fixed["x"], fixed["y"]) != (left, top) or fixed["x"] + fixed["w"] < right or fixed["y"] + fixed["h"] < bottom:
            moved.append(n)                            # moved or cut short; a zone that only grew is not reported
        zone.update(fixed)
    board = {"frame": frame, "background": {"file": file, "description": description} if file else None,
             "zones": zones, "items": items, "one_per_zone": False,
             "show_labels": data.get("displayLabels") is True, "show_borders": data.get("displayBorders") is True}
    try:
        board = check_board(board)
    except BoardError as exc:
        raise _Skip(f"it could not be converted ({exc})") from None
    board["one_per_zone"] = _one_per_zone(node, report, where)
    if moved:
        report.add("changed", where, _edge_line(moved))
    if why:
        report.add("changed", where, f"{the} was imported without its background picture ({why}); add a PNG, JPEG "
                                     "or GIF picture in the editor and check the zone positions. Publishing asks for a picture")
    return board


def convert_board(node: ET.Element, targets: LinkTargets, pictures: Mapping[str, Picture | None],
                  report: Report, where: str) -> PlanQuestion | None:
    """A drag-and-drop question, or None after a skipped line."""
    name = clean_name(node.get("display_name") or "")
    the = f"The drag-and-drop exercise “{name}”" if name else "This drag-and-drop exercise"
    lines = Report()                                   # kept only when the exercise imports
    try:
        board = _board(node, targets, pictures, lines, where, the)
    except _Skip as skip:
        report.add("skipped", where, f"{the} was not imported: {skip}; add it by hand")
        return None
    for line in lines.lines():
        report.add(line.level, line.where, line.text)
    return PlanQuestion("drag_and_drop", "", None, board=board)
