"""The world map: its nodes, and the picture under them — your own (nudged as you set
it), or else the game's, fetched once into data/."""
import hashlib
import json
import shutil
import threading
from pathlib import Path

import supply
from planner import files
from planner.api import BadRequest, NotFound, answers
from planner.clean import number

TYPES = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}      # your own picture's, and a tile's
_CTYPE = {**{ext: t for t, ext in TYPES.items()}, "avif": "image/avif"}


@answers("GET", "/api/map-nodes")
def nodes(req):
    req.send_tagged("map", '"map-%x"' % supply.GAME_PATH.stat().st_mtime_ns,
                    lambda: json.dumps(supply.GAME["map"], separators=(",", ":")).encode(), "application/json")


# ── The game's picture ───────────────────────────────────────────────────────
# The in-game map, from the open-source satisfactorymap project; lined up with the
# map's edges as it is.
GAME_MAP_URL = ("https://raw.githubusercontent.com/Tjark-Kuehl/satisfactorymap/"
                "44bfb29f85b998c36740cdbbafe13d76db8d1d41/public/assets/Map-HQ.avif")
_SHA256 = "204a3735a6b134a4bcef9c4a30f75b7012f72e19613cd75518cc8558209057ba"
_game = {"state": "idle", "error": None}
_game_lock = threading.Lock()


def _game_path() -> Path:
    return files.DATA / "map_game.avif"


def _fetch() -> None:
    import urllib.request
    try:
        with urllib.request.urlopen(GAME_MAP_URL, timeout=60) as r:
            body = r.read()
        if hashlib.sha256(body).hexdigest() != _SHA256:
            raise ValueError("the downloaded map isn't the expected picture")
        files.put(_game_path(), body)
        _game.update(state="ready", error=None)
    except Exception as e:
        _game.update(state="failed", error=str(e)[:200])


def _game_state() -> str:
    """ready, downloading, failed or off; starts the download the first time it's wanted."""
    if _game_path().exists():
        return "ready"
    if not GAME_MAP_URL:
        return "off"
    with _game_lock:
        if _game["state"] in ("idle", "ready"):
            _game.update(state="downloading", error=None)
            threading.Thread(target=_fetch, daemon=True).start()
    return _game["state"]


@answers("WRITE", "/api/map-game")
def fetch_again():
    with _game_lock:
        if _game["state"] == "failed":
            _game.update(state="idle", error=None)
    return settings()


# ── The picture on now ───────────────────────────────────────────────────────

def _own() -> dict:
    """Your own picture's settings (what's saved); ext: None when there's no picture."""
    try:
        d = json.loads(files.MAP_SETTINGS.read_text(encoding="utf-8"))
    except Exception:
        d = {}
    ext = d.get("ext")
    return {"ext": ext if ext in TYPES.values() and (files.DATA / f"map_image.{ext}").exists() else None,
            "dx": number(d.get("dx"), 0.0), "dy": number(d.get("dy"), 0.0),
            "scale": number(d.get("scale"), 1.0, 0.05), "opacity": min(1.0, number(d.get("opacity"), 0.7, 0.0))}


def _keep_settings(d: dict) -> None:
    files.put(files.MAP_SETTINGS, json.dumps({**_own(), **d}).encode())


def _picture():
    """The picture on the map now (yours, else the game's), or None."""
    ext = _own()["ext"]
    f = files.DATA / f"map_image.{ext}" if ext else _game_path()
    return f if f.exists() else None


@answers("GET", "/api/map-settings")
def settings() -> dict:
    """The picture under the map: yours (nudged as you set it) or else the game's
    (exactly on the map's edges); tiles: how many levels of them there are."""
    own = _own()
    if own["ext"]:
        return {**own, "source": "own", "game": "ready" if _game_path().exists() else _game["state"], **_tiles(_picture())}
    game = _game_state()
    if game != "ready":
        return {**own, "source": None, "game": game, "game_error": _game["error"], "tiles": 0}
    return {**own, "ext": "avif", "dx": 0.0, "dy": 0.0, "scale": 1.0, "source": "game", "game": game, **_tiles(_game_path())}


@answers("WRITE", "/api/map-settings")
def set_settings(req):
    sent = {k: number(v, None) for k, v in req.obj().items() if k in ("dx", "dy", "scale", "opacity")}
    _keep_settings({k: v for k, v in sent.items() if v is not None})
    return settings()


@answers("GET", "/api/map-image")
def image(req):
    f = _picture()
    if not f:
        raise NotFound("No map image")
    req.send_file(f, _CTYPE[f.suffix[1:]], compress=False)


@answers("WRITE", "/api/map-image")
def set_image(req):
    if req.ctype not in TYPES:
        raise BadRequest("PNG, JPEG or WebP only")
    _drop_own()
    files.put(files.DATA / f"map_image.{TYPES[req.ctype]}", req.body())
    _keep_settings({"ext": TYPES[req.ctype]})
    return settings()


@answers("DELETE", "/api/map-image")
def forget_image():
    """Your own picture goes: back to the game's map."""
    _drop_own()
    return settings()


def _drop_own() -> None:
    shutil.rmtree(files.DATA / "map_tiles" / "map_image", ignore_errors=True)
    for old in files.DATA.glob("map_image.*"):
        if old.suffix != ".json":
            old.unlink()


# ── Its tiles ────────────────────────────────────────────────────────────────
# The picture is big (the game's: 8192 × 8192 — seconds to decode), so the map
# shows it as tiles, like an online map: level 0 the whole picture in one
# 2048-pixel tile, level 1 in 2 × 2, level 2 in 4 × 4 — only those in view are
# loaded. The browser cuts them, the first time (blackboard.js), and they're kept here.
_LEVELS = 3


def _tile_path(src: Path, z: int, x: int, y: int):
    """A tile of the picture, if it's there and not older than the picture."""
    for p in (files.DATA / "map_tiles" / src.stem).glob(f"{z}-{x}-{y}.*"):
        if p.suffix[1:] in ("webp", "jpg") and p.stat().st_mtime_ns >= src.stat().st_mtime_ns:
            return p
    return None


def _tiles(src: Path) -> dict:
    """{tiles: how many levels are complete, tiles_v: when the last was made}."""
    n, v = 0, 0
    while n < _LEVELS:
        ps = [_tile_path(src, n, x, y) for x in range(2 ** n) for y in range(2 ** n)]
        if not all(ps):
            break
        v = max([v] + [p.stat().st_mtime_ns for p in ps])
        n += 1
    return {"tiles": n, "tiles_v": v // 1_000_000}


def _tile_asked(req):
    """?z, x, y: (the picture on now, z, x, y) — no picture when there's no such tile of it."""
    z, x, y = (int(number(req.arg(k), -1)) for k in "zxy")
    return _picture() if 0 <= z < _LEVELS and 0 <= x < 2 ** z and 0 <= y < 2 ** z else None, z, x, y


@answers("GET", "/api/map-tile")
def tile(req):
    f, z, x, y = _tile_asked(req)
    t = f and _tile_path(f, z, x, y)
    if not t:
        raise NotFound("No such tile")
    req.send_file(t, _CTYPE[t.suffix[1:]], compress=False)


@answers("WRITE", "/api/map-tile")
def keep_tile(req):
    f, z, x, y = _tile_asked(req)
    if not (f and req.ctype in ("image/webp", "image/jpeg") and 0 < req.length <= 4 << 20):
        raise BadRequest("A tile: z 0–2, x and y in range, WebP or JPEG up to 4 MB")
    d = files.DATA / "map_tiles" / f.stem
    for old in d.glob(f"{z}-{x}-{y}.*"):
        old.unlink()
    files.put(d / f"{z}-{x}-{y}.{TYPES[req.ctype]}", req.body())
    return {"ok": True}
