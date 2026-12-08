import os
import re
from urllib.parse import unquote

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session


DATA_URL_REFUSAL = ("Images pasted as data: URLs are not supported. "
                    "Upload the file under Assets and link it by name.")
BLOCK_DATA_URL_REFUSAL = ("Images pasted as data: URLs are not supported in block info. "
                          "Link an image by its full web address.")


_ESCAPE = re.compile(r"%([0-9A-Fa-f]{2})")
_ESCAPED_ESCAPE = re.compile(r"%25[0-9A-Fa-f]{2}")


def _shown(name: str) -> str:
    """A missing name as typed: decoded, unless decoding would read as another escape or letter."""
    if _ESCAPED_ESCAPE.search(name) or any(chr(int(h, 16)).isascii() and chr(int(h, 16)).isalnum()
                                           for h in _ESCAPE.findall(name)):
        return name
    return unquote(name)


def _names(missing: set[str]) -> str:
    """Missing names as the author typed them (markdown-it percent-encodes targets)."""
    return ", ".join(sorted({_shown(n) for n in missing}))


def _checked_refs(content_md: str) -> set[str]:
    """Asset names the text refers to; a pasted data: image is refused."""
    from mathion.markdown import extract_asset_filenames, is_data_url

    refs = extract_asset_filenames(content_md)
    if any(is_data_url(r) for r in refs):
        raise HTTPException(status_code=422, detail=DATA_URL_REFUSAL)
    return refs


def render_without_assets(content_md: str | None) -> str:
    """Render text that cannot hold assets (block info); a pasted data: image is still refused."""
    from mathion.markdown import extract_asset_filenames, is_data_url, render_markdown

    if any(is_data_url(r) for r in extract_asset_filenames(content_md or "")):
        raise HTTPException(status_code=422, detail=BLOCK_DATA_URL_REFUSAL)
    return render_markdown(content_md or "")


def render_with_assets(db: Session, version_id: int, content_md: str | None) -> str:
    """Render markdown, validating and resolving asset references.

    Validates every referenced asset filename exists in the version (raises
    422 with the missing names if any) and rewrites bare filenames in src/href
    attributes to /assets/{version_id}/{filename} paths.

    Use everywhere that markdown is saved as HTML for a course version:
    item content, question text/explanation, version info_md.
    """
    from mathion.markdown import render_markdown
    from mathion.models import Asset

    if not content_md:
        return render_markdown(content_md)

    ref_filenames = _checked_refs(content_md)
    if not ref_filenames:
        return render_markdown(content_md)

    existing = set(db.execute(
        select(Asset.filename).where(
            Asset.version_id == version_id,
            Asset.filename.in_(ref_filenames),
        )
    ).scalars().all())
    missing = ref_filenames - existing
    if missing:
        raise HTTPException(
            status_code=422,
            detail=f"Referenced assets not found in version: {_names(missing)}",
        )
    return render_markdown(content_md, asset_url=lambda name: f"/assets/{version_id}/{name}")


def sync_asset_references(
    db: Session,
    version_id: int,
    content_mds: list[str | None],
    owner: dict,
) -> None:
    """Sync AssetReference rows for a single owner (item/question/version-info).

    `content_mds` is a list of markdown strings (e.g., a question's text_md
    plus explanation_md). All referenced filenames across the list are
    aggregated, with links to the version's own addresses. `owner` is one of
    `{"item_id": x}`, `{"question_id": x}`, `{"info_version_id": x}` or
    `{"block_id": x}` (block info: own addresses only) and selects the rows to
    delete + the column to set on new rows.

    Call after `render_with_assets` has already validated that all referenced
    assets exist in the version.
    """
    from sqlalchemy import delete as sa_delete
    from mathion.api.asset_refs import referenced_names
    from mathion.models import Asset, AssetReference

    if list(owner.keys()) != [next(iter(owner))]:
        raise ValueError("owner must contain exactly one key")
    col_name = next(iter(owner))
    col_value = owner[col_name]

    all_filenames = referenced_names(content_mds, version_id, own_only=col_name == "block_id")

    db.execute(
        sa_delete(AssetReference).where(
            getattr(AssetReference, col_name) == col_value,
        )
    )

    if not all_filenames:
        return

    asset_ids = db.execute(
        select(Asset.id).where(
            Asset.version_id == version_id,
            Asset.filename.in_(all_filenames),
        )
    ).scalars().all()
    for aid in asset_ids:
        db.add(AssetReference(asset_id=aid, **owner))


def sync_script_reference(
    db: Session,
    version_id: int,
    item_id: int,
    filename: str | None,
) -> list[str]:
    """Maintain the single AssetReference for an interactive_app item's script,
    and garbage-collect the backing JS asset once it is no longer referenced.

    Deletes any existing reference for the item, then (when `filename` is given)
    points a fresh reference at the matching Asset in this version. Repoint-on-
    replace and clear-on-remove both fall out of delete-then-optional-add. This
    is the interactive_app counterpart to the markdown-driven
    `sync_asset_references` — kept separate because an interactive_app item has
    no content_md to extract filenames from.

    Unlike `sync_asset_references`, which leaves an unreferenced asset in place
    so it can be re-referenced from the asset sidebar, an interactive_app script
    asset has NO reuse path — upload is the only way to attach one — so a script
    asset that loses its last reference here is deleted: the row now, the file
    after the caller commits. Deletion is guarded on ref_count == 0, so an asset
    still referenced by another item/question/info page is never removed.

    Returns the filesystem paths of any asset FILES whose rows were deleted, for
    the caller to unlink AFTER commit (best-effort — same rule as delete_asset:
    a leftover file is harmless; a row pointing at a missing file is worse).

    Raises 422 when `filename` names an asset that doesn't exist in the version.
    """
    from sqlalchemy import delete as sa_delete, func
    from mathion.api.assets import _asset_dir
    from mathion.models import Asset, AssetReference

    # Capture the asset(s) this item's script currently references before the
    # reference rows are dropped, so any that become unreferenced can be GC'd.
    prev_asset_ids = set(
        db.scalars(select(AssetReference.asset_id).where(AssetReference.item_id == item_id)).all()
    )

    db.execute(sa_delete(AssetReference).where(AssetReference.item_id == item_id))

    new_asset_id: int | None = None
    if filename is not None:
        new_asset_id = db.scalar(
            select(Asset.id).where(Asset.version_id == version_id, Asset.filename == filename)
        )
        if new_asset_id is None:
            raise HTTPException(
                status_code=422,
                detail=f"No uploaded asset named '{filename}' in this version",
            )
        db.add(AssetReference(asset_id=new_asset_id, item_id=item_id))

    # GC previously-referenced script assets that are now unreferenced (and are
    # not the asset we just re-pointed at). db.scalar autoflushes the pending
    # AssetReference insert, so the count reflects the new reference.
    removed_files: list[str] = []
    for aid in prev_asset_ids:
        if aid == new_asset_id:
            continue
        still_referenced = db.scalar(
            select(func.count()).where(AssetReference.asset_id == aid)
        )
        if still_referenced:
            continue
        gone = db.execute(
            sa_delete(Asset).where(Asset.id == aid).returning(Asset.version_id, Asset.filename)
        ).first()
        if gone is not None:                           # only a row this call deleted gives up its file
            removed_files.append(os.path.join(_asset_dir(gone.version_id), gone.filename))

    return removed_files


def render_with_run_assets(db: Session, run_id: int, content_md: str | None) -> str:
    """Render markdown for mini-project assignment, validating asset refs.

    Mirrors `render_with_assets` but resolves filenames
    against `RunAsset` (filtered by run_id) instead of `Asset`. Rewrites bare
    filenames to `/api/runs/{run_id}/assets/{filename}` paths in the rendered HTML.
    Raises 422 if any referenced filename is missing from this run's assets.
    """
    from mathion.markdown import render_markdown
    from mathion.models import RunAsset

    if not content_md:
        return render_markdown(content_md)

    ref_filenames = _checked_refs(content_md)
    if not ref_filenames:
        return render_markdown(content_md)

    existing = set(db.execute(
        select(RunAsset.filename).where(
            RunAsset.run_id == run_id,
            RunAsset.filename.in_(ref_filenames),
        )
    ).scalars().all())
    missing = ref_filenames - existing
    if missing:
        raise HTTPException(
            status_code=422,
            detail=f"Referenced run-assets not found: {_names(missing)}",
        )
    return render_markdown(content_md, asset_url=lambda name: f"/api/runs/{run_id}/assets/{name}")


def reference_new_run_asset(db: Session, asset, mp_ids: list[int]) -> None:
    """Link a just-added run asset to the mini-projects whose text names it; caller holds their locks."""
    from mathion.markdown import extract_asset_filenames
    from mathion.models import MiniProject, RunAssetReference

    for mp_id in mp_ids:
        mp = db.get(MiniProject, mp_id, populate_existing=True)
        if mp is None or not mp.assignment_md:
            continue
        if asset.filename in extract_asset_filenames(mp.assignment_md):
            db.add(RunAssetReference(run_asset_id=asset.id, mini_project_id=mp_id))


def sync_run_asset_references(db: Session, run_id: int, content_md: str | None, mini_project_id: int) -> None:
    """Sync RunAssetReference rows for a single mini-project.

    Mirrors `sync_asset_references`: deletes all
    RunAssetReference rows for this mini_project_id, then re-inserts rows for
    filenames currently referenced in the markdown. This handles markdown edits
    that remove references — the deleted-rows pass cleans them up.

    Call after `render_with_run_assets` has validated that all referenced
    filenames exist in the run's assets.
    """
    from sqlalchemy import delete as sa_delete
    from mathion.markdown import extract_asset_filenames
    from mathion.models import RunAsset, RunAssetReference

    db.execute(sa_delete(RunAssetReference).where(
        RunAssetReference.mini_project_id == mini_project_id,
    ))

    if not content_md:
        return
    ref_filenames = extract_asset_filenames(content_md)
    if not ref_filenames:
        return

    asset_ids = db.execute(
        select(RunAsset.id).where(
            RunAsset.run_id == run_id,
            RunAsset.filename.in_(ref_filenames),
        )
    ).scalars().all()
    for aid in asset_ids:
        db.add(RunAssetReference(run_asset_id=aid, mini_project_id=mini_project_id))
