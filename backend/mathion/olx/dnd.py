"""Convert an Open edX drag-and-drop-v2 component into a drag-and-drop question."""
import json
import math
import re
import xml.etree.ElementTree as ET
from collections.abc import Mapping

from mathion.dnd.board import (
    IMAGE_EXTENSIONS, MAX_ITEMS, MAX_ZONES, NEW_FRAME, BoardError, blank_text, check_board, new_key, normalise_zone,
)
from mathion.dnd.score import one_per_zone_solvable
from mathion.image_size import Picture
from mathion.olx.html_md import Node, html_to_markdown, parse_html, script_kept_line, script_math, text_only
from mathion.olx.links import LinkTargets, classify_link
from mathion.olx.mdtext import Seg, split_math
from mathion.olx.quiz import PlanQuestion, option_segments
from mathion.olx.report import Report
from mathion.olx.tree import _clean as clean_name

_FULL = 10000                                          # hundredths of a percent
_MAX_FRAME = 2**31 - 1
_NUMBER = re.compile(r"[ \t\n\r]*[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)[ \t\n\r]*")
# controls, direction overrides and lone halves from JSON escapes
_UNSAFE = re.compile("[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ud800-\udfff]")
# characters an XML page cannot hold, which JSON strings can
_NOT_XML = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")
_SLOT = re.compile("\ufffc([0-9]+)\ufffc")           # where a sub/sup stood, while math is split
_SHOWN = 120                                           # longest address quoted in a report line

DEFAULT_FINISH = "Good work! You have completed this drag and drop problem."
NO_TEXT = "Place the items on the picture."
_DEFAULT_START = "Drag the items onto the image above."
_ONCE = {
    "dnd-submit": ("changed", "Drag-and-drop exercises now check on Submit, with the course's attempts; in Open edX "
                              "each drop was checked"),
    "dnd-assessment": ("changed", "Drag-and-drop exercises in assessment mode now use the course's attempts instead "
                                  "of their own"),
    "dnd-score": ("changed", "Drag-and-drop scoring follows Mathion's rule: a placed decoy costs a point, and the "
                             "maximum counts only items that belong in a zone"),
    "dnd-looks": ("note", "Start messages, item colours and item widths of drag-and-drop exercises were not imported"),
    "dnd-labels": ("note", "Hidden zone labels are still read aloud to screen reader users"),
    "dnd-one": ("changed", "With one item per zone, not every item can get its own zone; publishing will ask for a fix"),
    "dnd-twins": ("note", "Some items have the same text but belong in different zones"),
    "dnd-rotated": ("changed", "A JPEG background carries a rotation and shows unrotated; Open edX showed it rotated, "
                               "so check the zone positions"),
    "dnd-item-picture": ("changed", "Item pictures were dropped; their description became the item text, or their "
                                    "name when there was no description"),
    "dnd-weight": ("note", "Exercise weights were not used"),
}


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


def _dict(value: object) -> dict:
    if value is None:
        return {}
    if not isinstance(value, dict):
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
    return _plain_text(text_only(parse_html(html)))


def _cut(text: str, limit: int, cut: list[bool]) -> str:
    if len(text) <= limit:
        return text
    cut.append(True)
    return text[:limit].rstrip()


def _blank(value: object) -> bool:
    return value is None or (isinstance(value, str) and not value.strip())


def _given(value: object) -> bool:
    """Set, as Open edX's JavaScript reads it; blank text counts as unset."""
    if isinstance(value, str):
        return bool(value.strip())
    return value is not None and value is not False and value == value and value != 0


def item_text(html: str, report: Report, where: str) -> str:
    """Choice text from HTML, with sub/sup turned into formula scripts."""
    root = parse_html(html)
    scripts: list[tuple[str, bool]] = []
    stack = [root]
    while stack:
        node = stack.pop()
        for i, child in enumerate(node.children):
            if child.tag in ("sub", "sup"):
                node.children[i] = Node(None, {}, [], f"\ufffc{len(scripts)}\ufffc")
                scripts.append((_plain_text(text_only(child).replace("\ufffc", "")), child.tag == "sup"))
            elif child.tag is None:
                child.text = child.text.replace("\ufffc", "")
            else:
                stack.append(child)
    segs: list[Seg] = []
    for seg in split_math(_plain_text(text_only(root))):
        if seg.kind != "text":                         # inside a formula a script reads as its text
            segs.append(Seg(seg.kind, _SLOT.sub(lambda m: scripts[int(m[1])][0], seg.text), seg.display))
            continue
        pos = 0
        for m in _SLOT.finditer(seg.text):
            segs.append(Seg("text", seg.text[pos:m.start()]))
            text, sup = scripts[int(m[1])]
            math = script_math(text, sup) if text else None
            if text and math is None:
                report.add("changed", where, script_kept_line(text, sup))
            segs.extend([Seg("math", math)] if math else split_math(text))   # kept text may hold a formula
            pos = m.end()
        segs.append(Seg("text", seg.text[pos:]))
    return option_segments(segs, report, where)


def _plain_text(text: str) -> str:
    return re.sub(" {2,}", " ", _UNSAFE.sub("", text)).strip()


def _markdown(html: str, targets: LinkTargets, report: Report, where: str) -> str:
    html = _NOT_XML.sub("", html)                      # JSON texts can hold what a page cannot
    return html_to_markdown(parse_html(html), targets, report, where).markdown.strip()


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


def _zones(raw: list, cut: list[bool]) -> tuple[list[dict], dict[str, str], list[str], list[str]]:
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
        zones.append({"key": key, "label": _cut(_plain(title), 200, cut),
                      "description": _cut(_plain(description), 500, cut),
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


def _question(node: ET.Element, targets: LinkTargets, pictures: Mapping[str, Picture | None],
              report: Report, where: str, the: str) -> tuple[PlanQuestion, set[str]]:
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
    cut: list[bool] = []
    flags = {"dnd-assessment" if node.get("mode") == "assessment" else "dnd-submit", "dnd-score"}
    zones, by_id, titles, keys = _zones(raw_zones, cut)
    taken = set(keys)
    items = []
    for item in raw_items:
        if not isinstance(item, dict):
            raise _unreadable()
        name, description = _str(item.get("displayName")), _str(item.get("imageDescription"))
        if not _blank(_str(item.get("imageURL"))):
            flags.add("dnd-item-picture")              # Open edX showed the picture, with its description as alt text
            text = item_text(description, report, where)
            if blank_text(text):
                text = item_text(name, report, where)
        else:
            text = item_text(name, report, where)
        if blank_text(text):
            raise _Skip("an item has neither text nor a picture description")
        if len(text) > 500:
            raise _Skip("an item text is longer than 500 characters")
        feedback = _dict(item.get("feedback"))
        right = item_text(_str(feedback.get("correct")), report, where)
        wrong = item_text(_str(feedback.get("incorrect")), report, where)
        if max(len(right), len(wrong)) > 1000:
            raise _Skip("an item message is longer than 1000 characters")
        if _given(item.get("widthPercent")):
            flags.add("dnd-looks")
        items.append({"key": new_key("i", taken), "text": text, "zones": _item_zones(item, by_id, titles, keys),
                      "right": right, "wrong": wrong})
    file, picture, why = _background(data, targets, pictures)
    description = _str(data.get("targetImgDescription"))
    description = _cut(_plain(description), 1000, cut) if file else ""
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
    if cut:
        report.add("changed", where, "Some labels or descriptions were longer than Mathion allows and were cut")
    if moved:
        report.add("changed", where, _edge_line(moved))
    if why:
        report.add("changed", where, f"{the} was imported without its background picture ({why}); add a PNG, JPEG "
                                     "or GIF picture in the editor and check the zone positions. Publishing asks for a picture")
    feedback = _dict(data.get("feedback"))
    text_md = _markdown(node.get("question_text") or "", targets, report, where) or NO_TEXT
    explanation = [_markdown(_str(data.get("explanation")), targets, report, where)]
    finish = _NOT_XML.sub("", _str(feedback.get("finish")))          # cleaned before it is compared
    if text_only(parse_html(finish)) != DEFAULT_FINISH and (finish_md := _markdown(finish, targets, report, where)):
        explanation.append(finish_md)
        report.add("changed", where, "Its finish message was added to the explanation")
    explanation_md = "\n\n".join(part for part in explanation if part) or None
    flags |= _flags(node, board, picture, feedback)
    return PlanQuestion("drag_and_drop", text_md, explanation_md, board=board), flags


def _flags(node: ET.Element, board: dict, picture: Picture | None, feedback: dict) -> set[str]:
    """The once-lines this exercise counts for, besides those set while reading items."""
    flags = set()
    start = text_only(parse_html(_str(feedback.get("start"))))
    colours = (node.get("item_background_color"), node.get("item_text_color"))
    if start not in ("", _DEFAULT_START) or not all(map(_blank, colours)):
        flags.add("dnd-looks")
    if not board["show_labels"]:
        flags.add("dnd-labels")
    if board["one_per_zone"] and not one_per_zone_solvable(board):
        flags.add("dnd-one")
    zones_of: dict[str, set] = {}
    for item in board["items"]:
        if zones_of.setdefault(item["text"], set(item["zones"])) != set(item["zones"]):
            flags.add("dnd-twins")
    if picture is not None and picture.rotated:
        flags.add("dnd-rotated")
    weight = node.get("weight")
    if not _blank(weight) and not (_NUMBER.fullmatch(weight) and float(weight) == 1):
        flags.add("dnd-weight")
    return flags


def convert_board(node: ET.Element, targets: LinkTargets, pictures: Mapping[str, Picture | None],
                  report: Report, where: str) -> PlanQuestion | None:
    """A drag-and-drop question, or None after a skipped line."""
    name = clean_name(node.get("display_name") or "")
    the = f"The drag-and-drop exercise “{name}”" if name else "This drag-and-drop exercise"
    lines = Report()                                   # kept only when the exercise imports
    try:
        question, flags = _question(node, targets, pictures, lines, where, the)
    except _Skip as skip:
        report.add("skipped", where, f"{the} was not imported: {skip}; add it by hand")
        return None
    report.merge(lines)
    for key, (level, text) in _ONCE.items():
        if key in flags:
            report.once(key, level, text, "exercise|exercises")
    return question
