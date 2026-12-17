"""Saving one part of a board: the before-check, the merge, and what a published block may change."""
from typing import Annotated, Literal

from pydantic import AfterValidator, Field, StrictBool, StrictStr, model_validator

from mathion.dnd.board import (
    ITEM_KEY, MAX_ITEMS, MAX_ZONES, NEW_FRAME, ZONE_KEY, BoardError, _Background, _file_name, _ItemCore, _Strict,
    _text, _Zone, check_board, normalise_zone,
)

_SETTINGS = ("one_per_zone", "show_labels", "show_borders")
PUBLISHED_PICTURE = "The picture of a published question cannot be removed, only replaced."


class Stale(Exception):
    """The stored part differs from the one the dialog loaded."""


class OutOfDate(Exception):
    """A removal from a page that cannot say which zones it would remove."""


class _Settings(_Strict):
    one_per_zone: StrictBool
    show_labels: StrictBool
    show_borders: StrictBool


class _ItemZones(_Strict):
    key: Annotated[StrictStr, Field(pattern=f"^{ITEM_KEY.pattern}$")]
    zones: Annotated[list[Annotated[StrictStr, Field(pattern=f"^{ZONE_KEY.pattern}$")]], Field(max_length=MAX_ZONES)]


class _PictureRef(_Strict):
    file: Annotated[_text(255, 1), AfterValidator(_file_name)] | None


class BackgroundWrite(_Strict):
    part: Literal["background"]
    before: _Background | None
    value: _Background | None
    # What a removal removes, as the page saw it; old pages omit it.
    zones: Annotated[list[_Zone], Field(max_length=MAX_ZONES)] | None = None
    items: Annotated[list[_ItemZones], Field(max_length=MAX_ITEMS)] | None = None

    @model_validator(mode="after")
    def _both_or_neither(self):
        given = {"zones", "items"} & self.model_fields_set
        if given and (given != {"zones", "items"} or self.zones is None or self.items is None):
            raise ValueError("A removal names its zones and items together.")
        return self


class SettingsWrite(_Strict):
    part: Literal["settings"]
    before: _Settings
    value: _Settings


class ZonesWrite(_Strict):
    part: Literal["zones"]
    before: Annotated[list[_Zone], Field(max_length=MAX_ZONES)]
    value: Annotated[list[_Zone], Field(max_length=MAX_ZONES)]
    picture: _PictureRef | None = None   # the picture the zones were drawn on

    @model_validator(mode="after")
    def _picture_not_null(self):
        if "picture" in self.model_fields_set and self.picture is None:
            raise ValueError("A zone write names its picture or leaves the field out.")
        return self


class ItemWrite(_Strict):
    part: Literal["item"]
    before: _ItemCore | None
    value: _ItemCore

    @model_validator(mode="after")
    def _same_key(self):
        if self.before is not None and self.before.key != self.value.key:
            raise ValueError("before and value must be the same item")
        return self


class DeleteItem(_Strict):
    part: Literal["delete_item"]
    key: StrictStr
    before: _ItemCore

    @model_validator(mode="after")
    def _same_key(self):
        if self.before.key != self.key:
            raise ValueError("before must be the item deleted")
        return self


class DeleteZone(_Strict):
    part: Literal["delete_zone"]
    key: StrictStr
    before: _Zone
    decoys: Annotated[list[StrictStr], Field(max_length=MAX_ITEMS)]

    @model_validator(mode="after")
    def _same_key(self):
        if self.before.key != self.key:
            raise ValueError("before must be the zone deleted")
        return self


BoardWrite = Annotated[
    BackgroundWrite | SettingsWrite | ZonesWrite | ItemWrite | DeleteItem | DeleteZone,
    Field(discriminator="part"),
]


def _zones(models: list[_Zone]) -> list[dict]:
    return [normalise_zone(z.model_dump()) for z in models]


def _dump(model):
    return None if model is None else model.model_dump()


def _file(board: dict) -> str | None:
    return (board["background"] or {}).get("file")


def _pairs(items: list[dict]) -> list[dict]:
    return [{"key": i["key"], "zones": i["zones"]} for i in items]


def _by_key(rows: list[dict], key: str) -> dict | None:
    return next((r for r in rows if r["key"] == key), None)


def _merge_zones(stored: list[dict], sent: list[dict]) -> list[dict]:
    keys = [z["key"] for z in sent]
    if len(set(keys)) != len(keys):
        raise BoardError("a key appears twice in the board")
    by_key = {z["key"]: z for z in sent}
    merged = [by_key.pop(z["key"], z) for z in stored]
    return merged + [z for z in sent if z["key"] in by_key]


def apply_write(stored: dict, w) -> dict | None:
    """The new board without HTML; None when the part is already saved. Raises Stale, OutOfDate or BoardError."""
    board = check_board(stored)
    if isinstance(w, BackgroundWrite):
        value, before = _dump(w.value), _dump(w.before)
        if board["background"] == value:
            return None
        removal = value is None
        if removal and w.zones is None and board["zones"]:
            raise OutOfDate
        if board["background"] != before:
            raise Stale
        board["background"] = value
        if removal:
            seen_items = [i.model_dump() for i in w.items or []]
            if w.zones is not None and (_zones(w.zones) != board["zones"] or seen_items != _pairs(board["items"])):
                raise Stale
            board["zones"] = []
            board["items"] = [{**i, "zones": []} for i in board["items"]]
            board["frame"] = dict(NEW_FRAME)
    elif isinstance(w, SettingsWrite):
        current = {k: board[k] for k in _SETTINGS}
        if current == w.value.model_dump():
            return None
        if current != w.before.model_dump():
            raise Stale
        board.update(w.value.model_dump())
    elif isinstance(w, ZonesWrite):
        merged = _merge_zones(board["zones"], _zones(w.value))
        if merged == board["zones"]:
            return None
        if w.picture is not None and w.picture.file != _file(board):
            raise Stale
        if board["zones"] != _zones(w.before):
            raise Stale
        old_keys = {z["key"] for z in board["zones"]}
        if _file(board) is None and any(z["key"] not in old_keys for z in merged):
            raise Stale                                    # a new zone needs a picture
        board["zones"] = merged
    elif isinstance(w, ItemWrite):
        value = w.value.model_dump()
        current = _by_key(board["items"], value["key"])
        if current == value:
            return None
        if current != _dump(w.before):
            raise Stale
        if current is None and _file(board) is None:
            raise Stale                                    # a new item needs a picture
        if current is None:
            board["items"].append(value)
        else:
            board["items"] = [value if i["key"] == value["key"] else i for i in board["items"]]
    elif isinstance(w, DeleteItem):
        current = _by_key(board["items"], w.key)
        if current is None:
            return None
        if current != w.before.model_dump():
            raise Stale
        board["items"] = [i for i in board["items"] if i["key"] != w.key]
    elif isinstance(w, DeleteZone):
        current = _by_key(board["zones"], w.key)
        if current is None:
            return None
        decoys = {i["key"] for i in board["items"] if i["zones"] == [w.key]}
        if current != normalise_zone(w.before.model_dump()) or decoys != set(w.decoys):
            raise Stale
        board["zones"] = [z for z in board["zones"] if z["key"] != w.key]
        board["items"] = [{**i, "zones": [k for k in i["zones"] if k != w.key]} for i in board["items"]]
    else:
        raise BoardError("unknown board part")
    return check_board(board)


def published_problem(old: dict, new: dict) -> str | None:
    """Why a published block cannot take this change, or None."""
    if old["background"] is not None and new["background"] is None:
        return PUBLISHED_PICTURE
    if [z["key"] for z in new["zones"]] != [z["key"] for z in old["zones"]]:
        return "Zones can be added, deleted or reordered only in a draft block."
    if [i["key"] for i in new["items"]] != [i["key"] for i in old["items"]]:
        return "Items can be added, deleted or reordered only in a draft block."
    if new["one_per_zone"] != old["one_per_zone"]:
        return "Items per zone can be changed only in a draft block."
    return None
