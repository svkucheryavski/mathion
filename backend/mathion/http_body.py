"""Reads a raw request body with a size limit and, optionally, a time limit."""
import asyncio

from fastapi import HTTPException, Request
from starlette.requests import ClientDisconnect

TOO_SLOW = "The upload took too long."


async def _read(request: Request, limit: int, too_large: str) -> bytes:
    data = bytearray()
    try:
        async for chunk in request.stream():
            data += chunk
            if len(data) > limit:
                raise HTTPException(status_code=413, detail=too_large)
    except ClientDisconnect:
        raise HTTPException(status_code=400, detail="The request ended early") from None
    return bytes(data)


async def capped_body(request: Request, limit: int, too_large: str, *, deadline: float | None = None) -> bytes:
    """The body, refused with 413 past `limit` bytes and 408 past `deadline` seconds."""
    length = request.headers.get("content-length")
    if length is not None and not (length.isascii() and length.isdigit()):
        raise HTTPException(status_code=400, detail="Bad Content-Length")
    if length is not None and int(length) > limit:
        raise HTTPException(status_code=413, detail=too_large)
    if deadline is None:
        return await _read(request, limit, too_large)
    try:
        async with asyncio.timeout(deadline):
            return await _read(request, limit, too_large)
    except TimeoutError:
        raise HTTPException(status_code=408, detail=TOO_SLOW) from None
