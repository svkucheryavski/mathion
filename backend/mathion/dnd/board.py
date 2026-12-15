"""A drag-and-drop question's board: its shape, limits, keys and geometry."""
import copy
import math
import re
import secrets
import string
import unicodedata
from typing import Annotated, Literal

from pydantic import (
    AfterValidator, BaseModel, ConfigDict, Field, StrictBool, StrictFloat, StrictInt, StrictStr, ValidationError,
)

from mathion.markdown import render_option_text

MAX_ZONES = 30
MAX_ITEMS = 40
# Use fullmatch: a key is exactly this, with no trailing newline.
ZONE_KEY = re.compile(r"z[a-z0-9]{8}")
ITEM_KEY = re.compile(r"i[a-z0-9]{8}")
NEW_FRAME = {"width": 800, "height": 600}
IMAGE_EXTENSIONS = {"png", "jpg", "jpeg", "gif"}
# frontend/src/lib/dnd/boardSave.ts matches this text; change both together.
ZONE_GONE = "zone no longer exists"

_FULL = 10000                                          # hundredths of a percent
_MAX_FRAME = 2**31 - 1
_MIN_SIDE = 100
_HTML = ("text_html", "right_html", "wrong_html")


class BoardError(ValueError):
    """A board that cannot be stored; the message is the 422 detail."""


def _no_nul(value: str) -> str:
    if "\x00" in value:
        raise ValueError("must not contain a NUL character")
    return value


def _file_name(value: str) -> str:
    if "/" in value or "\\" in value or value in (".", ".."):
        raise ValueError("must be a file name of this version")
    return value


def _text(limit: int, min_length: int = 0):
    return Annotated[StrictStr, Field(min_length=min_length, max_length=limit), AfterValidator(_no_nul)]


_Number = StrictInt | StrictFloat


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _Frame(_Strict):
    width: Annotated[StrictInt, Field(gt=0, le=_MAX_FRAME)]
    height: Annotated[StrictInt, Field(gt=0, le=_MAX_FRAME)]


class _Background(_Strict):
    file: Annotated[_text(255, 1), AfterValidator(_file_name)]
    description: _text(1000) = ""


class _Zone(_Strict):
    key: Annotated[StrictStr, Field(pattern=f"^{ZONE_KEY.pattern}$")]
    label: _text(200) = ""
    description: _text(500) = ""
    x: _Number
    y: _Number
    w: _Number
    h: _Number


class _ItemCore(_Strict):
    key: Annotated[StrictStr, Field(pattern=f"^{ITEM_KEY.pattern}$")]
    text: _text(500, 1)
    zones: list[StrictStr]
    right: _text(1000) = ""
    wrong: _text(1000) = ""


class _Item(_ItemCore):
    text_html: StrictStr | None = None                 # a stored board's HTML is ignored
    right_html: StrictStr | None = None
    wrong_html: StrictStr | None = None


class BoardShape(_Strict):
    """A board without the items' HTML, as the course archive carries it."""
    frame: _Frame
    background: _Background | None
    zones: Annotated[list[_Zone], Field(max_length=MAX_ZONES)]
    items: Annotated[list[_ItemCore], Field(max_length=MAX_ITEMS)]
    one_per_zone: StrictBool
    show_labels: StrictBool
    show_borders: StrictBool


class _Board(BoardShape):
    items: Annotated[list[_Item], Field(max_length=MAX_ITEMS)]


def new_key(prefix: Literal["z", "i"], taken: set[str]) -> str:
    """A random zone or item key not in taken, added to it."""
    while True:
        key = prefix + "".join(secrets.choice(string.ascii_lowercase + string.digits) for _ in range(8))
        if key not in taken:
            taken.add(key)
            return key


def new_board() -> dict:
    return {"frame": dict(NEW_FRAME), "background": None, "zones": [], "items": [],
            "one_per_zone": False, "show_labels": True, "show_borders": True}


def _number(value: object) -> int:
    if type(value) is int:
        return value
    if type(value) is not float or not math.isfinite(value):
        raise BoardError("zone sizes and positions must be numbers")
    return round(value)


def normalise_zone(zone: dict) -> dict:
    """A copy whose geometry is whole and lies inside the picture, each side at least 1 %."""
    x, y, w, h = (_number(zone.get(k)) for k in ("x", "y", "w", "h"))
    x = min(max(x, 0), _FULL - _MIN_SIDE)
    y = min(max(y, 0), _FULL - _MIN_SIDE)
    w = min(max(w, _MIN_SIDE), _FULL - x)
    h = min(max(h, _MIN_SIDE), _FULL - y)
    return {**zone, "x": x, "y": y, "w": w, "h": h}


def _message(exc: ValidationError) -> str:
    err = exc.errors()[0]
    where = ".".join(str(p) for p in err["loc"])
    return f"{where}: {err['msg']}" if where else err["msg"]


def check_board(board: dict) -> dict:
    """The board checked and normalised, as a new dict without HTML; BoardError when it cannot be stored."""
    try:
        model = _Board.model_validate(board)
    except ValidationError as exc:
        raise BoardError(_message(exc)) from None
    out = without_html(model.model_dump())
    out["zones"] = [normalise_zone(z) for z in out["zones"]]
    keys = [z["key"] for z in out["zones"]] + [i["key"] for i in out["items"]]
    if len(set(keys)) != len(keys):
        raise BoardError("a key appears twice in the board")
    zone_keys = set(keys[:len(out["zones"])])
    for item in out["items"]:
        if blank_text(item["text"]):
            raise BoardError("an item's text must not be empty")
        if len(set(item["zones"])) != len(item["zones"]):
            raise BoardError("an item names a zone twice")
        if any(k not in zone_keys for k in item["zones"]):
            raise BoardError(ZONE_GONE)
    return out


def blank_text(text: str) -> bool:
    """Only spaces, control characters and invisible format characters, such as a zero-width space."""
    return all(ch.isspace() or unicodedata.category(ch) in ("Cc", "Cf") for ch in text)


def render_board(board: dict) -> dict:
    """A copy whose items carry their text and messages as HTML; the board has passed check_board."""
    out = copy.deepcopy(board)
    for item in out["items"]:
        item["text_html"] = render_option_text(item["text"])
        item["right_html"] = render_option_text(item.get("right") or "")
        item["wrong_html"] = render_option_text(item.get("wrong") or "")
    return out


def without_html(board: dict) -> dict:
    """A copy without the items' HTML; the board has passed check_board."""
    out = copy.deepcopy(board)
    for item in out["items"]:
        for key in _HTML:
            item.pop(key, None)
    return out


def real_items(board: dict) -> list[dict]:
    return [i for i in board["items"] if i["zones"]]


def frame_of(size: tuple[int, int] | None, fallback: dict) -> dict:
    """The frame of a picture of this size, or a copy of the fallback when the size is unknown."""
    if size is None:
        return dict(fallback)
    return {"width": size[0], "height": size[1]}
