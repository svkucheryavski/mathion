"""Scoring a drag-and-drop answer (rule A), what students receive, and the publish rules.

Publish problems are phrases that follow a subject: "Question '...' needs ..." or "This question needs ...".
"""
from mathion.dnd.board import real_items
from mathion.markdown import render_option_text

NO_PICTURE = "needs a background picture"
NO_ZONE = "needs at least one zone"
NO_REAL_ITEM = "needs at least one item that belongs in a zone"
NO_ONE_PER_ZONE = "needs a correct zone of its own for every item, because one item per zone is on"


def _picture_missing(name: str) -> str:
    return f"needs its picture '{name}', which is not among the course files"


def _placements(board: dict, answer: object) -> dict[str, str] | None:
    """The answer as item key -> zone key, or None when it is malformed."""
    if not isinstance(answer, dict) or len(answer) > len(board["items"]):
        return None
    items = {i["key"] for i in board["items"]}
    zones = {z["key"] for z in board["zones"]}
    for item, zone in answer.items():
        if item not in items or not isinstance(zone, str) or zone not in zones:
            return None
    if board["one_per_zone"] and len(set(answer.values())) != len(answer):
        return None
    return answer


def score_board(board: dict, answer: object) -> tuple[int, int]:
    """Rule A: a real item in one of its zones +1, a decoy placed -1, never below 0."""
    total = len(real_items(board))
    placed = _placements(board, answer)
    if placed is None:
        return 0, total
    points = 0
    for item in board["items"]:
        zone = placed.get(item["key"])
        if zone is None:
            continue
        if not item["zones"]:
            points -= 1
        elif zone in item["zones"]:
            points += 1
    return max(points, 0), total


def _html(item: dict, field: str) -> str:
    html = item.get(f"{field}_html")
    return html if html is not None else render_option_text(item.get(field) or "")


def student_board(board: dict, picture_url: str | None) -> dict:
    """Built from allowed fields only: never the items' zones, messages or the author's order."""
    background = board["background"]
    return {
        "frame": {"width": board["frame"]["width"], "height": board["frame"]["height"]},
        "background": None if background is None else {"url": picture_url, "description": background["description"]},
        "zones": [
            {"key": z["key"], "number": n, "label": z["label"], "description": z["description"],
             "x": z["x"], "y": z["y"], "w": z["w"], "h": z["h"]}
            for n, z in enumerate(board["zones"], 1)
        ],
        "items": [{"key": i["key"], "text_html": _html(i, "text")}
                  for i in sorted(board["items"], key=lambda i: i["key"])],
        "one_per_zone": board["one_per_zone"],
        "show_labels": board["show_labels"],
        "show_borders": board["show_borders"],
    }


def answer_key(board: dict) -> list[dict]:
    """Each item's correct zones and messages, in the author's order, for the reveal."""
    return [{"key": i["key"], "zones": list(i["zones"]), "right_html": _html(i, "right"),
             "wrong_html": _html(i, "wrong")} for i in board["items"]]


def one_per_zone_solvable(board: dict) -> bool:
    """Every real item can get its own correct zone (augmenting-path matching)."""
    owner: dict[str, int] = {}
    items = real_items(board)

    def place(n: int, seen: set[str]) -> bool:
        for zone in items[n]["zones"]:
            if zone in seen:
                continue
            seen.add(zone)
            if zone not in owner or place(owner[zone], seen):
                owner[zone] = n
                return True
        return False

    return all(place(n, set()) for n in range(len(items)))


def publish_problem(board: dict, file_exists: bool) -> str | None:
    """The first publish rule the board breaks, as a sentence, or None."""
    if board["background"] is None:
        return NO_PICTURE
    if not file_exists:
        return _picture_missing(board["background"]["file"])
    if not board["zones"]:
        return NO_ZONE
    if not real_items(board):
        return NO_REAL_ITEM
    if board["one_per_zone"] and not one_per_zone_solvable(board):
        return NO_ONE_PER_ZONE
    return None
