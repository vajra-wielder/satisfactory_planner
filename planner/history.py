"""Earlier versions of each factory: a save that changes it keeps the version it
replaces (scenarios/.history/<key>/<time>.yaml) — the latest _KEEP, plus up to
_CONFIRMED you've confirmed, which stay until you unconfirm them."""
import json
import time

import supply
from planner import files, store
from planner.api import BadRequest, NotFound, answers
from planner.clean import valid_key

_KEEP = 5
_CONFIRMED = 5
GAP = 600    # s: a save by itself this soon after the last save keeps no version (one per spell of work)


def _confirmed(key: str) -> list:
    try:
        v = json.loads((files.HISTORY / key / "confirmed.json").read_text())
        return [x for x in v if isinstance(x, str) and valid_key(x)]
    except Exception:
        return []


def _newest(key: str):
    return max((files.HISTORY / key).glob("*.yaml"), default=None)


def _prune(key: str) -> None:
    kept = set(_confirmed(key))
    for old in [f for f in sorted((files.HISTORY / key).glob("*.yaml")) if f.stem not in kept][:-_KEEP]:
        old.unlink()


def _version(key: str) -> str:
    """The factory as saved now, as a version: the newest kept when it's that already, else a new one."""
    raw, newest = store.path(key).read_bytes(), _newest(key)
    if newest and newest.read_bytes() == raw:
        return newest.stem
    p = files.dated(files.HISTORY / key, "", ".yaml")
    files.put(p, raw)
    return p.stem


def _same(a: dict, b: dict) -> bool:
    return json.dumps(a, sort_keys=True, default=str) == json.dumps(b, sort_keys=True, default=str)


def keep(key: str, new: dict, auto: bool = False) -> str:
    """Keep the saved version of key before new replaces it, and say which it is —
    "" when there's nothing to keep: it's the same as new, or (auto: saved by itself
    as you work) it was itself saved in the last few minutes."""
    p = store.path(key)
    if not p.exists():
        return ""
    try:
        if _same(store.read(key), new):
            return ""
    except Exception:
        pass               # not readable: kept as it is
    if auto and time.time() - p.stat().st_mtime < GAP:
        return ""          # saved by itself moments ago: the same spell of work
    vid = _version(key)
    _prune(key)
    return vid


def save(key: str, data: dict, auto: bool = False) -> str:
    """Save a factory, keeping the version it replaces (keep says which that is)."""
    vid = keep(key, data, auto)
    store.write(key, data)
    return vid


def confirm(key: str, vid: str, on: bool) -> None:
    """Confirm (keep for good) or unconfirm a version; "current" confirms the
    factory as it is now (kept as a version)."""
    if vid == "current":
        if not on:
            raise BadRequest("Nothing to unconfirm")
        if not store.path(key).exists():
            raise BadRequest("Save it first")
        vid = _version(key)
    if not (files.HISTORY / key / f"{vid}.yaml").exists():
        raise BadRequest("No such version")
    c = [x for x in _confirmed(key) if x != vid]
    if on:
        if len(c) >= _CONFIRMED:
            raise BadRequest(f"{_CONFIRMED} versions are confirmed already — unconfirm one first")
        c.append(vid)
    files.put(files.HISTORY / key / "confirmed.json", json.dumps(sorted(c)).encode())
    _prune(key)


# ── What restoring one changes ───────────────────────────────────────────────

def _nice(x) -> str:
    return str(x).replace("_", " ")


def _rate(v) -> str:
    v = float(v or 0)
    return f"{v:g}" if v == int(v) else f"{v:.4g}"


def diff(cur: dict, old: dict, most: int = 8) -> list:
    """What restoring old over cur changes, a short line each (cur → old)."""
    cur, old = cur or {}, old or {}
    out = []

    def nums(label, a, b, unit=""):
        for k in sorted(set(a) | set(b), key=str):
            x, y = a.get(k), b.get(k)
            if x is None:
                out.append(f"+ {label}{_nice(k)} {_rate(y)}{unit}")
            elif y is None:
                out.append(f"− {label}{_nice(k)}")
            elif abs(float(x) - float(y)) > 1e-6:
                out.append(f"{label}{_nice(k)}: {_rate(x)} → {_rate(y)}{unit}")

    if (cur.get("name") or "") != (old.get("name") or ""):
        out.append(f"name: {cur.get('name')} → {old.get('name')}")
    for k, label in (("objective", "goal "), ("must_produce", "exactly "), ("min_produce", "at least "),
                     ("max_produce", "at most ")):
        nums(label, cur.get(k) or {}, old.get(k) or {}, "" if k == "objective" else "/min")
    bare = lambda d: supply.available({**d, "from_factories": []}) if d.get("resource_nodes") is not None \
        else {k: v for k, v in (d.get("available_resources") or {}).items()
              if k not in {f.get("item") for f in d.get("from_factories") or []}}
    nums("supply ", bare(cur), bare(old), "/min")
    imp = lambda d: {f"{f.get('item')} from {f.get('factory')}": f.get("rate") for f in d.get("from_factories") or []}
    nums("", imp(cur), imp(old), "/min")
    sto = lambda d: {f"{t.get('item')} to storage": t.get("rate") for t in d.get("to_storage") or []}
    nums("", sto(cur), sto(old), "/min")
    for k, label in (("alternate_recipes_enabled", ""), ("enabled_machines", "machine "), ("unlimited_resources", "unlimited ")):
        a, b = set(cur.get(k) or []), set(old.get(k) or [])
        out += [f"+ {label}{_nice(x)}" for x in sorted(b - a)] + [f"− {label}{_nice(x)}" for x in sorted(a - b)]
    for k, label in (("max_power_mw", "power cap"), ("max_machines", "machine cap"), ("power_shards_available", "shards"),
                     ("somersloops_available", "sloops"), ("minimize_new_alts", "min new alts"),
                     ("machines_first", "min machines"), ("sloop_search", "sloop search")):
        if cur.get(k) != old.get(k) and not (not cur.get(k) and not old.get(k)):
            show = lambda v: "—" if v in (None, "") else ("on" if v is True else "off" if v is False
                                                          else _rate(v) if isinstance(v, (int, float)) else v)
            out.append(f"{label}: {show(cur.get(k))} → {show(old.get(k))}")
    for k in ("description", "notes"):
        if (cur.get(k) or "") != (old.get(k) or ""):
            out.append(f"{k} differ")
    if len(out) > most:
        out = out[:most] + [f"and {len(out) - most} more"]
    return out


def versions(key: str) -> list:
    """Kept versions, newest first: when, confirmed, and what restoring each changes."""
    try:
        cur = store.read(key)
    except Exception:
        cur = {}
    conf = set(_confirmed(key))
    out = []
    for f in sorted((files.HISTORY / key).glob("*.yaml"), reverse=True):
        try:
            data = files.read(f)
        except Exception:
            continue
        out.append({"id": f.stem, "name": data.get("name", key), "confirmed": f.stem in conf,
                    "changes": diff(cur, data)})
    return out


@answers("GET", "/api/history/")
def listed(req):
    if not valid_key(req.rest):
        raise BadRequest("Bad key")
    return {"versions": versions(req.rest)}


@answers("WRITE", "/api/history/")
def change(req):
    """…/<factory>/<version>/confirm ({on}) or /restore."""
    *which, what = req.rest.split("/")
    if what not in ("confirm", "restore"):
        raise NotFound("Not found")
    if len(which) != 2 or not all(valid_key(x) for x in which):
        raise BadRequest("Bad key")
    key, vid = which
    if what == "confirm":
        on = bool(req.obj().get("on", True))
        with store.lock:
            confirm(key, vid, on)
        return {"versions": versions(key)}
    p = files.HISTORY / key / f"{vid}.yaml"
    if not p.exists():
        raise NotFound("No such version")
    with store.lock:
        raw = p.read_bytes()           # before keeping the current one can prune it
        keep(key, files.read(p))
        files.put(store.path(key), raw)
    return {"restored": vid}
