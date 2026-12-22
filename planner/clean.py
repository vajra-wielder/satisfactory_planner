"""What comes in from the browser, made safe to save and solve: every field the
kind of thing it should be, the rest dropped."""
import math
import re

import network
import supply
from planner.api import BadRequest
from planner.game import ALL_RECIPES

_KEY = re.compile(r"[A-Za-z0-9_-]{1,120}")


def number(v, default=0.0, lo=None):
    """A finite number from user input, else the default (and never below lo)."""
    try:
        x = float(v)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(x):
        return default
    return max(lo, x) if lo is not None else x


def key_of(name: str) -> str:
    """The key a factory is saved under (and its plan with it), as the page works it
    out too (state.js, keyOf): its name with spaces as _, lower case, ASCII letters,
    digits, _ and - only, so it's a filename on any system."""
    return re.sub(r"[^a-z0-9_-]", "", "_".join(str(name).split()).lower()) or "factory"


def valid_key(key: str) -> bool:
    """A factory or version key from a URL: nothing that could leave its folder."""
    return bool(_KEY.fullmatch(key or ""))


# ── A factory ────────────────────────────────────────────────────────────────

def scenario(d) -> dict:
    """A scenario, made safe: numbers are numbers, rows without an item are dropped,
    rates and counts never negative, lists are lists of strings."""
    if not isinstance(d, dict):
        raise BadRequest("A scenario is a JSON object")
    out = {k: v for k, v in d.items() if k not in ("_auto", "_renamed_from")}   # how it was sent, not what it is
    out["name"] = str(d.get("name") or "Factory").strip()[:120] or "Factory"
    for k in ("description", "notes"):
        if k in d:
            out[k] = str(d.get(k) or "")
    for k in ("available_resources", "must_produce", "min_produce", "max_produce", "objective"):
        v = d.get(k)
        out[k] = {str(i): number(x) for i, x in v.items() if i} if isinstance(v, dict) else {}
    for k in ("alternate_recipes_enabled", "enabled_machines", "unlimited_resources"):
        v = d.get(k)
        out[k] = [x for x in v if isinstance(x, str)] if isinstance(v, list) else []
    for k in ("power_shards_available", "somersloops_available"):
        if d.get(k) is not None:
            out[k] = int(number(d.get(k), 0, 0))
    if "recipe_picks" in d:   # the goal tree: {item: recipe} offered to the solver
        v = d.get("recipe_picks")
        out["recipe_picks"] = {str(i): k for i, k in v.items() if isinstance(k, str) and k in ALL_RECIPES} if isinstance(v, dict) else {}
    if "miner" in d and d.get("miner") not in supply.MINER_TIERS:
        out.pop("miner")                 # the tier its miners are built at, or none (the one unlocked)
    if "floor_layout" in d:              # the floor planner's: floors in foundations, blocks of lines on them
        out["floor_layout"] = layout(d.get("floor_layout"))
    if d.get("max_power_mw") not in (None, ""):
        out["max_power_mw"] = number(d["max_power_mw"], None, 0.0)
    if d.get("max_machines") not in (None, ""):
        most = number(d["max_machines"], None, 0.0)
        out["max_machines"] = None if most is None else int(most)

    def rows(k, *names):
        """The rows sent under k that have every one of these names."""
        v = d.get(k)
        return [r for r in v if isinstance(r, dict) and all(isinstance(r.get(f), str) and r[f] for f in names)] if isinstance(v, list) else []
    if d.get("resource_nodes") is not None:
        out["resource_nodes"] = [_node(n) for n in rows("resource_nodes", "resource")]
    if d.get("from_factories") is not None:
        out["from_factories"] = [{"item": r["item"], "factory": r["factory"], "rate": number(r.get("rate"), 0.0, 0.0)}
                                 for r in rows("from_factories", "item", "factory") if valid_key(r["factory"])]
    if d.get("to_storage") is not None:
        out["to_storage"] = [{"item": r["item"], "rate": number(r.get("rate"), 0.0, 0.0)} for r in rows("to_storage", "item")]
    if out.get("resource_nodes") is not None or out.get("from_factories") is not None:
        out["available_resources"] = supply.available(out)
    return out


def _node(n: dict) -> dict:
    """A row of the supply: counts and shards whole, its rate a number, its nodes ids."""
    n = dict(n)
    for f, default in (("count", 1), ("shards", 0)):
        if f in n:
            n[f] = int(number(n[f], default, 0))
    if "shards" in n:
        n["shards"] = min(n["shards"], supply.MAX_SHARDS)
    if "rate" in n:
        n["rate"] = number(n["rate"], 0.0, 0.0)
    if "nodes" in n:
        n["nodes"] = [x for x in n["nodes"] if isinstance(x, str)] if isinstance(n["nodes"], list) else []
    if isinstance(n.get("node_shards"), dict):
        n["node_shards"] = {str(i): min(supply.MAX_SHARDS, int(number(v, 0, 0))) for i, v in n["node_shards"].items()}
    return n


# ── Its floor plan ───────────────────────────────────────────────────────────

def _few(d, most: int, long: int = 200) -> list:
    """The first `most` entries of an object that came in, those with keys no longer than `long`."""
    return [(k, x) for k, x in list(d.items())[:most] if isinstance(k, str) and len(k) <= long] if isinstance(d, dict) else []


def _point(a):
    """[x, y] m, to 10 cm — None when it isn't one."""
    ok = isinstance(a, list) and len(a) == 2 and all(isinstance(c, (int, float)) for c in a)
    return [round(float(c), 1) for c in a] if ok else None


def layout(v):
    """The floor planner's layout, kept to what it is: floors [{w, d}] (1–60
    foundations each, at most 20 floors) and blocks of a line's machines on
    them (whole metres, a quarter turn 0–3)."""
    if not isinstance(v, dict):
        return None
    rows = lambda k: [r for r in v[k] if isinstance(r, dict)] if isinstance(v.get(k), list) else []
    side = lambda x: int(min(60, number(x, 12, 1)))
    floors = [{"w": side(f.get("w")), "d": side(f.get("d")),
               **({"outside": True} if f.get("outside") is True else {})} for f in rows("floors")[:20]]      # opens to the outside: docks on its edges
    if not floors:
        return None
    blocks = []
    for b in rows("blocks"):
        if not isinstance(b.get("line"), str):
            continue
        blocks.append({"id": int(number(b.get("id"), len(blocks) + 1, 0)), "line": b["line"],
                       "floor": int(min(len(floors) - 1, number(b.get("floor"), 0, 0))),
                       "x": int(round(number(b.get("x"), 0))), "y": int(round(number(b.get("y"), 0))),
                       "count": int(number(b.get("count"), 1, 1)),
                       **({"cols": int(number(b.get("cols"), 1, 1))} if b.get("cols") is not None else {}),
                       **({"sushi": True} if b.get("sushi") is True else {}),
                       **({"pin": True} if b.get("pin") is True else {}),       # Tidy leaves it where it is
                       # a dedicated line: its own clock, all it makes of an item for one line
                       **({"clock": round(min(250.0, number(b.get("clock"), 100, 1.0)), 4)} if b.get("clock") is not None else {}),
                       **({"ded": {k: t if isinstance(t, str) else [str(x) for x in t[:8]] for k, t in _few(b["ded"], 8)
                                   if isinstance(t, (str, list))}} if isinstance(b.get("ded"), dict) else {}),
                       **({"tag": b["tag"][:40]} if isinstance(b.get("tag"), str) else {}),
                       "rot": int(number(b.get("rot"), 0, 0)) % 4})
    out = {"floors": floors, "blocks": blocks[:500]}
    parts = v.get("parts")                       # what the layout takes to build besides the machines
    if isinstance(parts, dict) and isinstance(parts.get("materials"), dict):
        out["parts"] = {"materials": {k: math.ceil(number(a)) for k, a in _few(parts["materials"], 200) if number(a) > 0},
                        "mw": round(number(parts.get("mw"), 0, 0), 1)}
        each = {k: {"n": round(number(r.get("n")), 1), "cost": {i: number(a) for i, a in _few(r.get("cost"), 12) if number(a) > 0}}
                for k, r in _few(parts.get("rows"), 60, 40) if isinstance(r, dict) and number(r.get("n")) > 0}
        if each:                                 # each part: how many (or metres), and what one takes
            out["parts"]["rows"] = each
    kept = {
        # where you've put a lift: [x, y] m
        "lift_at": {k: _point(a) for k, a in _few(v.get("lift_at"), 100, 120) if _point(a)},
        # points you've dragged a belt through
        "via": {k: {"floor": int(number(x.get("floor"), 0, 0)), "at": _point(x.get("at"))}
                for k, x in _few(v.get("via"), 200, 160) if isinstance(x, dict) and _point(x.get("at"))},
        # what stands at each dock
        "docks": {k: x for k, x in _few(v.get("docks"), 60, 80) if x in ("belt", "truck", "train")},
        # the parts you've ticked as built
        "done": {k: True for k, x in _few(v.get("done"), 60, 40) if x is True},
    }
    out.update({k: d for k, d in kept.items() if d})
    if number(v.get("fill_limit")) > 0:          # seconds a manifold may take to reach 100%
        out["fill_limit"] = round(number(v["fill_limit"]), 1)
    return out


# ── The Blackboard ───────────────────────────────────────────────────────────

def routes(raw, have=None) -> list:
    """Paths [{stops, loop, mode, trip_min}] from what came in — [{a, b, …}]
    is a path of two stops."""
    out = []
    for r in raw if isinstance(raw, list) else []:
        if not isinstance(r, dict):
            continue
        st = r.get("stops") if isinstance(r.get("stops"), list) else [r.get("a"), r.get("b")]
        st = [k for k in st if isinstance(k, str) and valid_key(k) and (have is None or k in have)]
        st = [k for i, k in enumerate(st) if k not in st[:i]]          # each factory once on a path
        if len(st) < 2:
            continue
        out.append({"stops": st, "loop": bool(r.get("loop")) and len(st) > 2,
                    "mode": r.get("mode") if r.get("mode") in network.VEHICLES else "train",   # belts: trains now
                    "trip_min": number(r.get("trip_min"), 4.0, 0.1)})
    return out


def board(v) -> dict:
    """Card positions {key: {x, y}}, paths, and the geysers the grid's geothermal
    generators sit on — nothing else."""
    v = v if isinstance(v, dict) else {}
    pos = v.get("positions") if isinstance(v.get("positions"), dict) else {}
    geysers = v.get("geysers") if isinstance(v.get("geysers"), list) else []
    known = supply.map_nodes()
    return {
        "geysers": sorted({g for g in geysers if isinstance(g, str) and known.get(g, {}).get("r") == "Geyser"}),
        "positions": {k: {"x": number(p.get("x"), 0.0, 0.0), "y": number(p.get("y"), 0.0, 0.0)}
                      for k, p in pos.items() if valid_key(str(k)) and isinstance(p, dict)},
        "routes": routes(v.get("routes")),
    }
