"""Backups: everything that's yours in one zip — the factories, their history and plans,
the board, progress, unlocks, your save's nodes and your map picture."""
import io
import os
import re
import shutil
import zipfile
from pathlib import Path

from planner import files, maps, plans, store
from planner.api import BadRequest, NotFound, answers

_MOST = 300 * 2**20          # unpacked, at most
_BEFORE_KEPT = 3             # the automatic "before restore" ones kept
_KEY = "[A-Za-z0-9_-]{1,120}"
_ZIP = re.compile(rf"{_KEY}\.zip")
_FACTORY = re.compile(rf"scenarios/{_KEY}\.yaml")
_NAME = re.compile(rf"scenarios/({_KEY}\.yaml|\.history/{_KEY}/({_KEY}\.yaml|confirmed\.json)|\.results/{_KEY}\.json(\.gz)?)"
                   r"|data/(blackboard\.yaml|progress\.yaml|unlocked_alts\.yaml|save_nodes\.json|map_image\.(json|png|jpg|webp))")


def _single() -> dict:
    """{name in the zip: where it is}: the files that aren't a factory's."""
    return {"data/blackboard.yaml": files.BOARD, "data/progress.yaml": files.PROGRESS,
            "data/unlocked_alts.yaml": files.UNLOCKED, "data/save_nodes.json": files.SAVE_NODES,
            "data/map_image.json": files.MAP_SETTINGS,
            **{f"data/map_image.{ext}": files.DATA / f"map_image.{ext}" for ext in maps.TYPES.values()}}


def _folders() -> tuple:
    """(what names in the zip start with, the folder that is): the one a name is in comes first."""
    return ("scenarios/.history/", files.HISTORY), ("scenarios/.results/", files.RESULTS), ("scenarios/", files.SCENARIOS)


def _yours() -> dict:
    """{name in the zip: path} of what's yours now."""
    out = {f"scenarios/{p.name}": p for p in sorted(files.SCENARIOS.glob("*.yaml"))}
    for base, d in _folders()[:2]:
        out.update({base + p.relative_to(d).as_posix(): p for p in sorted(d.rglob("*")) if p.is_file() and p.suffix != ".tmp"})
    out.update({name: p for name, p in _single().items() if p.exists()})
    return out


def _target(name: str) -> Path:
    """Where a file in a backup goes (its name already checked)."""
    return _single().get(name) or next(d / name[len(base):] for base, d in _folders() if name.startswith(base))


def make(why: str = "planner") -> Path:
    files.BACKUPS.mkdir(parents=True, exist_ok=True)
    p = files.dated(files.BACKUPS, f"{why}-", ".zip")
    tmp = p.with_suffix(".tmp")
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for name, f in _yours().items():
            z.write(f, name)
    os.replace(tmp, p)
    if why == "before-restore":
        for old in sorted(files.BACKUPS.glob("before-restore-*.zip"))[:-_BEFORE_KEPT]:
            old.unlink()
    return p


def made() -> list:
    """The backups there are, newest first."""
    out = []
    for p in sorted(files.BACKUPS.glob("*.zip"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            with zipfile.ZipFile(p) as z:
                n = sum(1 for i in z.namelist() if _FACTORY.fullmatch(i))
        except Exception:
            continue
        out.append({"file": p.name, "factories": n, "size": p.stat().st_size,
                    "auto": p.name.startswith("before-restore-")})
    return out


def restore(raw: bytes) -> dict:
    """Put a backup back: what's yours now is replaced by what's in it (and
    first backed up itself)."""
    try:
        z = zipfile.ZipFile(io.BytesIO(raw))
        infos = [i for i in z.infolist() if not i.is_dir()]
    except Exception:
        raise BadRequest("That isn't a zip file")
    bad = [i.filename for i in infos if not _NAME.fullmatch(i.filename)]
    if bad:
        raise BadRequest(f"Not a planner backup — it has {bad[0]}")
    if not infos:
        raise BadRequest("That backup is empty")
    if sum(i.file_size for i in infos) > _MOST:
        raise BadRequest("That backup is too big")
    back = {i.filename: z.read(i) for i in infos}
    before = make("before-restore")
    for p in _yours().values():
        p.unlink(missing_ok=True)
    for d in (files.HISTORY, files.RESULTS):
        shutil.rmtree(d, ignore_errors=True)
    for name, data in back.items():
        files.put(_target(name), data)
    plans.forget()
    return {"factories": sum(1 for n in back if _FACTORY.fullmatch(n)), "files": len(back), "before": before.name}


# ── Asked for ────────────────────────────────────────────────────────────────

def _named(name):
    """A backup in backups/ by its name, or None."""
    p = files.BACKUPS / name if isinstance(name, str) and _ZIP.fullmatch(name) else None
    return p if p and p.exists() else None


@answers("GET", "/api/backups")
def listed():
    return {"backups": made(), "folder": str(files.BACKUPS)}


@answers("WRITE", "/api/backup")
def make_one():
    with store.lock:
        p = make()
    return {"file": p.name, **listed()}


@answers("GET", "/api/backup/")
def download(req):
    p = _named(req.rest)
    if not p:
        raise NotFound("No such backup")
    req.reply(200, {"Content-Type": "application/zip", "Content-Disposition": f'attachment; filename="{p.name}"'}, p.read_bytes())


@answers("WRITE", "/api/restore")
def put_back(req):
    """A backup: one from backups/ by name ({"file"}), or the zip itself."""
    if req.ctype == "application/json":
        p = _named(req.obj().get("file"))
        if not p:
            raise BadRequest("No such backup")
        raw = p.read_bytes()
    else:
        if not req.length or req.length > _MOST:
            raise BadRequest("No backup sent" if not req.length else "That backup is too big")
        raw = req.body()
    with store.lock:
        out = restore(raw)
    return {**out, "backups": made()}
