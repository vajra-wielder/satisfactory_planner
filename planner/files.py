"""Your files: where each is kept, read again only when it changes, written whole.
Say files.BOARD when it's used (never `from planner.files import BOARD`): the tests
put the lot in a throwaway folder."""
import copy
import os
import tempfile
import time
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
LOG = ROOT / "planner.log"


def use(scenarios: Path, data: Path, backups: Path) -> None:
    """Keep the factories, everything else that's yours and the backups in these folders."""
    global SCENARIOS, RESULTS, HISTORY, DATA, BOARD, PROGRESS, UNLOCKED, SAVE_NODES, LOGISTICS, MAP_SETTINGS, BACKUPS
    SCENARIOS, RESULTS, HISTORY = scenarios, scenarios / ".results", scenarios / ".history"
    DATA, BOARD = data, data / "blackboard.yaml"
    PROGRESS, UNLOCKED = data / "progress.yaml", data / "unlocked_alts.yaml"
    SAVE_NODES = data / "save_nodes.json"         # what your last save read says
    LOGISTICS = data / "logistics_costs.json"     # build costs read from your game's own files
    MAP_SETTINGS = data / "map_image.json"        # your own map picture's: it is beside it, map_image.png…
    BACKUPS = backups


def yours() -> None:
    use(ROOT / "scenarios", ROOT / "data", ROOT / "backups")


yours()

_YAML = getattr(yaml, "CSafeLoader", yaml.SafeLoader)   # libyaml's when it's there: seven times as fast
_read: dict = {}   # path → ((when it changed, its size), what it says)


def parsed(p: Path, parse):
    """parse(a file's bytes), worked out again only when the file changes. Shared: not to be changed."""
    st = p.stat()
    stamp, hit = (st.st_mtime_ns, st.st_size), _read.get(p)
    if not hit or hit[0] != stamp:
        hit = _read[p] = (stamp, parse(p.read_bytes()))
    return hit[1]


def read(p: Path):
    """What a YAML file says ({} when it's empty): a copy, yours to change."""
    return copy.deepcopy(parsed(p, lambda raw: yaml.load(raw, Loader=_YAML) or {}))


def put(p: Path, raw: bytes) -> None:
    """raw as the file p, by way of a file beside it: never half a file, even if
    the planner is stopped as it writes."""
    p.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=p.parent, prefix=f".{p.stem}_", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(raw)
        for wait in (0.02, 0.1, 0.3, None):      # Windows: not while a virus scanner or another request has it open
            try:
                os.replace(tmp, p)
                break
            except PermissionError:
                if wait is None:
                    raise
                time.sleep(wait)
    except Exception:
        Path(tmp).unlink(missing_ok=True)
        raise
    _read.pop(p, None)      # two writes in one tick of the clock look the same


def write(p: Path, data) -> None:
    """data as the YAML file p."""
    put(p, yaml.dump(data, default_flow_style=False, sort_keys=False).encode())


def forget() -> None:
    """Read every file afresh from now on."""
    _read.clear()


def dated(folder: Path, before: str, after: str) -> Path:
    """A new file in the folder, named by the time now — with -1, -2… when that's taken."""
    stem = before + time.strftime("%Y%m%d-%H%M%S")
    n, p = 0, folder / f"{stem}{after}"
    while p.exists():
        n += 1
        p = folder / f"{stem}-{n}{after}"
    return p
