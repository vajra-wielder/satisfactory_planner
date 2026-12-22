"""The saved factories: listed, opened, saved, renamed and deleted — and what each
makes, who takes it, and what is left for another."""
import os

import network
import supply
from planner import clean, files, history, plans, solving, store
from planner.api import BadRequest, NotFound, answers
from planner.clean import key_of, number, valid_key
from planner.game import ALL_ITEMS
from planner.trade import STORAGE

# ── What each makes, and who takes it ────────────────────────────────────────

def where(data: dict):
    """Where a factory is: the middle of the nodes it mines and its pins (m), or None."""
    known = supply.map_nodes()
    pts = [(known[i]["x"], known[i]["y"]) for i in supply.nodes_of(data) if i in known]
    pts += [(float(n["at"][0]), float(n["at"][1])) for n in data.get("resource_nodes") or []
            if isinstance(n.get("at"), (list, tuple)) and len(n["at"]) == 2]
    if not pts:
        return None
    return [round(sum(p[0] for p in pts) / len(pts)), round(sum(p[1] for p in pts) / len(pts))]


def power(data: dict, result) -> dict:
    """A factory's power: what its machines draw and its generators make (from
    its plan), its extractors' draw and its geysers' power (from its nodes)."""
    use = gen = 0.0
    for f in (result or {}).get("flows", []):
        pw = float(f.get("power_mw") or 0)
        if pw >= 0:
            use += pw
        else:
            gen -= pw
    return {"machines": round(use, 1), "generators": round(gen, 1),
            "extractors": supply.extractor_power(data), "geothermal": round(supply.geothermal_mw(data), 1),
            "cap": float(data["max_power_mw"]) if data.get("max_power_mw") else None,
            "solved": result is not None}


@answers("GET", "/api/factory-outputs")
def outputs() -> dict:
    """What each saved factory makes (from its last plan — stale: the scenario
    changed since), who already takes it, which map nodes each mines, and
    alerts: imports or storage more than their source has left."""
    saved, claims = plans.of_all(stale_ok=True)
    facs, made, nodes = [], {}, {}
    for key, data, result in saved:
        io = network.factory_io(data, result and {k: v for k, v in result.items() if k != "_stale"})
        # power goes over the grid, not to another factory or into storage
        # what others can take: its goals, its surplus, and what its nodes give that it doesn't use
        made[key] = {it: r for it, r in {**io["spare"], **io["surplus"], **io["exports"]}.items() if r and it != "Power"}
        p = power(data, result)
        facs.append({"key": key, "name": data.get("name", key), "solved": io["solved"],
                     "stale": bool(result and result.get("_stale")), "made": made[key],
                     "exports": {k: v for k, v in io["exports"].items() if v},
                     "power": {"use": round(p["machines"] + p["extractors"], 1), "made": round(p["generators"] + p["geothermal"], 1)},
                     "spare": io["spare"], "at": where(data),
                     "uses": sorted(k for k in supply.available(data) if k in network.NODE)})
        for i in supply.nodes_of(data):
            nodes[i] = key
    alerts: dict = {}
    names = {f["key"]: f["name"] for f in facs}
    for src, items in claims.items():
        for it, by in items.items():
            have = made.get(src, {}).get(it)
            if have is None:
                continue
            for who, r in by.items():
                left = have - sum(v for k, v in by.items() if k != who)
                if r > left + 1e-3:
                    alerts.setdefault(src if who == STORAGE else who, []).append(
                        {"item": it, "factory": src, "factory_name": names.get(src, src), "storage": who == STORAGE,
                         "rate": round(r, 3), "left": round(max(0.0, left), 3)})
    pins = [{"x": n["at"][0], "y": n["at"][1], "count": int(n.get("count") or 1), "factory": key}
            for key, data, _ in saved for n in data.get("resource_nodes") or [] if n.get("at")]
    return {"factories": facs, "claims": claims, "nodes": nodes, "alerts": alerts, "pins": pins}


# ── Held to what's free ──────────────────────────────────────────────────────

def hold_claims(key: str, data: dict) -> list:
    """Hold a factory to what's free as it's saved: each import at what its source
    has left (what it makes, less what the other saved factories take), its storage
    at what it makes less what others take from it, its map nodes to those no other
    mines. In place; gives back what was cut."""
    out = outputs()
    made = {f["key"]: f["made"] for f in out["factories"]}
    left: dict = {}        # (factory, item) → what's free of it still
    cut = []

    def held(row: dict, kind: str, src: str, but: set) -> dict:
        it, asked = row.get("item"), max(0.0, float(row.get("rate") or 0))
        if it not in made.get(src, {}):             # unknown sources (not solved, "max") aren't capped
            return row
        if (src, it) not in left:
            by = out["claims"].get(src, {}).get(it, {})
            left[src, it] = max(0.0, made[src][it] - sum(v for k, v in by.items() if k not in but))
        rate = min(asked, left[src, it])
        left[src, it] -= rate
        if asked - rate > 1e-6:
            cut.append({"kind": kind, "item": it, "factory": src, "asked": asked, "rate": round(rate, 6)})
        return {**row, "rate": round(rate, 6)}

    if data.get("from_factories") is not None:
        data["from_factories"] = [held(r, "import", r.get("factory"), {key}) for r in data["from_factories"]
                                  if r.get("factory") != key]
    if data.get("to_storage") is not None:
        data["to_storage"] = [held(t, "storage", key, {key, STORAGE}) for t in data["to_storage"]]
    if data.get("resource_nodes") is not None:
        taken = {i: k for i, k in out["nodes"].items() if k != key}
        rows = []
        for n in data["resource_nodes"]:
            if n.get("nodes"):
                cut += [{"kind": "node", "node": i, "item": n.get("resource"), "factory": taken[i]} for i in n["nodes"] if i in taken]
                n = {**n, "nodes": [i for i in n["nodes"] if i not in taken]}
                if not n["nodes"]:
                    continue
            rows.append(n)
        data["resource_nodes"] = rows
    if data.get("resource_nodes") is not None or data.get("from_factories") is not None:
        data["available_resources"] = supply.available(data)
    return cut


def _set_stored(data: dict, item: str, rate: float) -> None:
    """A factory's To storage of `item` set to `rate` (0: none), in place."""
    rows = [t for t in data.get("to_storage") or [] if t.get("item") != item]
    if rate > 1e-6:
        rows.append({"item": item, "rate": round(rate, 6)})
    data["to_storage"] = rows


def draw_storage(key: str, data: dict) -> list:
    """Imports beyond what their source has free come out of its storage: the
    source's To storage drops by the difference, and it's saved so — what it
    makes doesn't change, it goes to this factory instead of storage."""
    want: dict = {}
    for r in data.get("from_factories") or []:
        src, it = r.get("factory"), r.get("item")
        if src and it and src != key:
            want[src, it] = want.get((src, it), 0.0) + max(0.0, float(r.get("rate") or 0))
    if not want:
        return []
    out = outputs()
    made = {f["key"]: f["made"] for f in out["factories"]}
    moved = []
    for (src, it), asked in want.items():
        if it not in made.get(src, {}):
            continue
        by = out["claims"].get(src, {}).get(it, {})
        free = made[src][it] - sum(v for k, v in by.items() if k != key)
        take = min(asked - max(0.0, free), by.get(STORAGE, 0.0))
        if take > 1e-6:
            sd = store.read(src)
            stored = sum(float(t.get("rate") or 0) for t in sd.get("to_storage") or [] if t.get("item") == it)
            _set_stored(sd, it, stored - take)
            history.save(src, sd)
            moved.append({"item": it, "factory": src, "factory_name": sd.get("name", src), "rate": round(take, 6)})
    return moved


@answers("WRITE", "/api/storage")
def set_storage(req):
    """One factory's To storage of an item, changed from elsewhere (the Blackboard)."""
    b = req.obj()
    key, item = b.get("key"), b.get("item")
    if not isinstance(key, str) or not valid_key(key) or not isinstance(item, str) or item not in ALL_ITEMS:
        raise BadRequest("Bad factory or item")
    if not store.path(key).exists():
        raise BadRequest("No such factory")
    rate = number(b.get("rate"), 0.0, lo=0.0)
    with store.lock:
        data, out = store.read(key), outputs()
        made = next((f["made"] for f in out["factories"] if f["key"] == key), {})
        if item in made:      # no more than it has free of what it makes
            by = out["claims"].get(key, {}).get(item, {})
            rate = min(rate, max(0.0, made[item] - sum(v for k, v in by.items() if k not in (key, STORAGE))))
        _set_stored(data, item, rate)
        history.save(key, data)
    return {"key": key, "item": item, "rate": round(rate, 6)}


# ── Listed, opened, saved, deleted ───────────────────────────────────────────

@answers("GET", "/api/scenarios")
def listed():
    """Every saved factory, for the overview: what it's built on, what it makes for its
    goals, its power, whether its plan is current, and its alerts (outputs)."""
    try:
        out = outputs()
        alerts, by = out["alerts"], {f["key"]: f for f in out["factories"]}
    except Exception:
        alerts, by = {}, {}
    rows = []
    for p in sorted(files.SCENARIOS.glob("*.yaml")):
        key, f = p.stem, by.get(p.stem, {})
        try:
            d = store.read(key)
            row = {"key": key, "name": d.get("name", key), "description": d.get("description") or "",
                   "miner": supply.miner_of(d), "miners": supply.miner_count(d),
                   "resources": list(d.get("available_resources") or {}), "objectives": list(d.get("objective") or {}),
                   "mtime": p.stat().st_mtime}
        except Exception as e:
            row = {"key": key, "name": key, "error": str(e)}
        solved, stale = f.get("solved", False), f.get("stale", False)
        rows.append({**row, "alerts": alerts.get(key, []), "solved": solved, "stale": stale, "fresh": solved and not stale,
                     "exports": f.get("exports", {}), "power": f.get("power")})
    return rows


def _key(req) -> str:
    if not valid_key(req.rest):
        raise BadRequest("A factory key is letters, digits, _ and - only")
    return req.rest


@answers("GET", "/api/scenarios/")
def opened(req):
    """A factory, with its last plan: _last_solve when that's made from these exact
    settings, else _stale_solve, shown while it's solved afresh."""
    key = _key(req)
    if not store.path(key).exists():
        raise NotFound("Not found")
    data = store.read(key)
    entry = plans.cached(key_of(data.get("name", key)))
    if not (entry and entry.get("result")):
        return data
    try:
        kept = {"result": entry["result"], "styles": entry.get("styles") or []}
        if plans.is_fresh(entry, key, data):
            kept["result"] = solving.reopened(key, data, entry["result"])
            return {**data, "_last_solve": kept}
        return {**data, "_stale_solve": kept}
    except Exception:
        return data


@answers("WRITE", "/api/scenarios/")
def save(req):
    """Saves a factory, held to what's free, and says what that changed. Sent with it:
    _auto (it saves by itself), _renamed_from (its key until now)."""
    key, sent = _key(req), req.obj()
    if not sent:
        raise BadRequest("No data")
    data, was = clean.scenario(sent), str(sent.get("_renamed_from") or "")
    with store.lock:
        moved = draw_storage(key, data)
        cut = hold_claims(key, data)
        history.save(key, data, auto=bool(sent.get("_auto")))
        if was != key and valid_key(was) and store.path(was).exists():
            _rename(was, key, data["name"])
    return {"status": "saved", "key": key, "cut": cut, "moved": moved,
            **{k: data.get(k) for k in ("from_factories", "to_storage", "resource_nodes",
                                        "power_shards_available", "somersloops_available")}}


def _rename(old: str, new: str, new_name: str) -> None:
    """A factory saved under a new name: its links follow it — other factories' imports
    from it, its place and paths on the Blackboard, its plan and its earlier versions."""
    try:
        old_name = store.read(old).get("name", old)
    except Exception:
        return
    for key, data in store.factories():
        rows = data.get("from_factories") or []
        if key not in (old, new) and any(r.get("factory") == old for r in rows):
            data["from_factories"] = [{**r, "factory": new} if r.get("factory") == old else r for r in rows]
            store.write(key, data)
    board = store.load_board()
    if board:
        if old in board["positions"]:
            board["positions"][new] = board["positions"].pop(old)
        for r in board["routes"]:
            r["stops"] = [new if k == old else k for k in r["stops"]]
        store.save_board(board)
    for was, now in (*zip(plans.paths(key_of(old_name)), plans.paths(key_of(new_name))),
                     (files.HISTORY / old, files.HISTORY / new)):
        if was.exists() and not now.exists():
            os.replace(was, now)
    store.path(old).unlink(missing_ok=True)


@answers("DELETE", "/api/scenarios/")
def delete(req):
    key = _key(req)
    if not store.path(key).exists():
        raise NotFound("Not found")
    try:
        name = store.read(key).get("name", key)
    except Exception:
        name = key
    for p in (*plans.paths(key_of(name)), store.path(key)):       # its plan goes with it
        p.unlink(missing_ok=True)
    return {"status": "deleted"}
