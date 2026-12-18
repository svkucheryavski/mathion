"""ETag checks shared by the routes that answer 304."""
import hashlib
import re

from fastapi import Request

_ENTITY_TAG = re.compile(r'(?:W/)?"([^"]*)"')


def _members(value: str) -> list[str]:
    """Split a list header on commas outside quotes."""
    out, cur, quoted = [], [], False
    for ch in value:
        if ch == '"':
            quoted = not quoted
        if ch == "," and not quoted:
            out.append("".join(cur).strip())
            cur = []
        else:
            cur.append(ch)
    out.append("".join(cur).strip())
    return [m for m in out if m]


def matches(request: Request, etag: str) -> bool:
    """If-None-Match names this ETag (weak comparison), or is "*" alone."""
    value = ", ".join(request.headers.getlist("if-none-match"))
    if value.strip(" \t") == "*":
        return True
    members = _members(value)
    want = _ENTITY_TAG.fullmatch(etag).group(1)
    return any((m := _ENTITY_TAG.fullmatch(member)) and m.group(1) == want for member in members)


def body_etag(body: bytes) -> str:
    """A weak ETag from the bytes: the gzip and plain bodies share it."""
    return f'W/"{hashlib.sha256(body).hexdigest()[:32]}"'
