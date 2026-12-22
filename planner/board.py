"""The Blackboard: every saved factory a black box, showing only what it takes in and
sends out (network.factory_io) — with the power grid, what's to build, the paths
between them planned as one network, and that plan written into the factories."""
import json
import math

import network
import supply
from planner import chain, clean, history, plans, store, trade
from planner.api import answers
from planner.clean import key_of, number, valid_key
from planner.factories import power, where
from planner.game import ALL_RECIPES

# ── The cards ────────────────────────────────────────────────────────────────

def _gross(result) -> dict:
    """Everything a plan's machines put out, per minute, before its own use."""
    out: dict = {}
    for f in (result or {}).get("flows", []):
        for it, q in (f.get("outputs") or {}).items():
            if it != "Power":
                out[it] = out.get(it, 0.0) + q
    return {k: round(v, 3) for k, v in out.items() if v > 1e-4}


def cards() -> list:
    saved, claims = plans.of_all()
    out = []
    for key, data, result in saved:
        taken = claims.get(key, {})
        out.append({"key": key, "name": data.get("name", key), **network.factory_io(data, result), "at": where(data),
                    "sources": [f for f in data.get("from_factories") or [] if f.get("factory")],
                    "storage": {t["item"]: float(t.get("rate") or 0) for t in data.get("to_storage") or [] if t.get("item")},
                    "taken": {it: round(sum(by.values()), 3) for it, by in taken.items()},
                    "taken_by": taken,
                    "inside": _gross(result),
                    "recipes": sorted({f["recipe_key"] for f in (result or {}).get("flows", []) if f.get("machines_final")}),
                    "power": power(data, result)})
    return out


@answers("GET", "/api/blackboard")
def shown():
    return {"factories": cards(), "layout": store.load_board(), "grid": geothermal(),
            "fluids": sorted(network.FLUIDS), "transport": network.TRANSPORT,
            "stacks": network.STACK, "vehicles": network.VEHICLES}


@answers("WRITE", "/api/blackboard")
def save(req):
    store.save_board(req.obj())
    return {"ok": True}


# ── The power grid, and what's to build ──────────────────────────────────────

def geothermal() -> dict:
    """The power grid's own geothermal generators (on the Blackboard's map):
    their average MW, and the range a geyser's swing (½× to 1½×) spans."""
    known = supply.map_nodes()
    gs = [{"id": g, "p": known[g]["p"], "mw": supply.GEOTHERMAL_MW[known[g]["p"]]}
          for g in store.load_board().get("geysers", []) if g in known]
    mw = sum(g["mw"] for g in gs)
    cost = {it: a * len(gs) for it, a in supply.BUILD[supply.GEOTHERMAL].items()}
    return {"geysers": gs, "count": len(gs), "mw": mw, "low": mw * 0.5, "high": mw * 1.5, "cost": cost}


@answers("GET", "/api/grid-status")
def grid_status() -> dict:
    """The grid's balance as the Power tab has it (factories with a current
    plan, extractors, generators, geothermal) — on average and with every
    geyser at its low — and, when it's short, the factories whose machines
    draw more than they did before their last solve."""
    saved, _ = plans.of_all()
    grid = geothermal()
    used, made, geo = 0.0, grid["mw"], grid["mw"]
    rose, net = [], {}
    for key, data, result in saved:
        p = power(data, result)
        draws, makes = p["machines"] + p["extractors"], p["generators"] + p["geothermal"]
        used += draws
        made += makes
        geo += p["geothermal"]
        net[key] = round(makes - draws, 1)
        was = (plans.cached(key_of(data.get("name", key))) or {}).get("prev_draw_mw") if result else None
        if was is not None and p["machines"] > was + 0.5:
            rose.append({"key": key, "name": data.get("name", key), "was": was, "now": p["machines"]})
    spare = made - used
    low = spare - geo / 2
    short = spare < -1e-6 or low < -1e-6
    return {"made": round(made, 1), "used": round(used, 1), "spare": round(spare, 1),
            "spare_low": round(low, 1), "spare_high": round(spare + geo / 2, 1), "geothermal": round(geo, 1),
            "net": net,   # each factory's own: made less drawn
            "rose": sorted(rose, key=lambda r: r["was"] - r["now"]) if short else []}


@answers("GET", "/api/build-list")
def build_list() -> dict:
    """Per saved factory: the machines its plan needs, its extractors, and what
    they take to build (with what its floor plan lays: belts, lifts, splitters,
    pumps, poles, foundations; no stations)."""
    saved, _ = plans.of_all(stale_ok=True)
    out = []
    for key, data, result in saved:
        plan = result or {}
        machines: dict = {}
        for f in plan.get("flows", []):
            machines[f["machine"]] = machines.get(f["machine"], 0) + int(f.get("machines_final") or 0)
        ex = supply.extractor_build(data)
        cost = dict(plan.get("build_cost") or {})
        floor = ((data.get("floor_layout") or {}).get("parts") or {}).get("materials") or {}
        for more in (floor, *(e["cost"] for e in ex.values())):
            for it, a in more.items():
                cost[it] = cost.get(it, 0) + a
        out.append({"key": key, "name": data.get("name", key), "solved": result is not None,
                    "stale": bool(plan.get("_stale")),
                    "machines": machines, "extractors": {k: v["count"] for k, v in ex.items()},
                    "materials": cost,
                    "shards": int(plan.get("build_cost_shards") or 0) + supply.shards_used(data)
                              - int(data.get("power_shards_available") or 0),
                    "sloops": int(plan.get("build_cost_sloops") or 0)})
    g = geothermal()
    if g["count"]:   # the grid's geothermal generators, as one more thing to build
        out.append({"key": "@grid", "name": "Power grid", "solved": True, "stale": False, "machines": {},
                    "extractors": {supply.GEOTHERMAL: g["count"]}, "materials": g["cost"], "shards": 0, "sloops": 0})
    return {"factories": out}


# ── One network ──────────────────────────────────────────────────────────────

def network_sites(keys) -> list:
    """Each factory for network planning: its scenario, what its plan makes (held),
    the recipes it runs, and what it draws from its supply."""
    sites = []
    claims = trade.all_claims(store.factories())
    for key in keys:
        data, result = plans.of_factory(key, claims=claims)
        sc = plans.build_scenario(data)
        held, own, drawn, made = {}, {}, {}, {}
        if result:
            held = {k: v for k, v in (result.get("sink_nodes") or {}).items() if v > 1e-6}
            made = dict(held)          # all it makes now — kept here, or shipped on
            # What the other factories in this network take from it is theirs —
            # the network routes it — so it isn't also held here (its plan's
            # output counts it once already)
            for it, by in (claims.get(key) or {}).items():
                taken = sum(r for who, r in by.items() if who in keys and who != key)
                if taken and it in held:
                    held[it] = max(0.0, held[it] - taken)
            for t in data.get("to_storage") or []:      # what it stores it must keep making
                if t.get("item"):
                    held[t["item"]] = max(held.get(t["item"], 0.0), float(t.get("rate") or 0))
            for f in result.get("flows", []):
                own[f["recipe_key"]] = own.get(f["recipe_key"], 0.0) + f["machines_float"]
                for it, q in f["inputs"].items():
                    drawn[it] = drawn.get(it, 0.0) + q
                for it, q in f["outputs"].items():
                    drawn[it] = drawn.get(it, 0.0) - q
        else:
            held = {**{k: float(v) for k, v in sc.min_produce.items()},
                    **{k: float(v) for k, v in sc.must_produce.items()}}
        sites.append({"key": key, "name": data.get("name", key), "scenario": sc, "held": held, "made": made,
                      "own": own, "own_draw": {k: v for k, v in drawn.items() if v > 1e-6},
                      "solved": result is not None})
    return sites


def _nearby(keys, saved: dict, km: float):
    """Free nodes within km of each factory's own nodes, as more it could mine:
    ({key: {resource: /min at its miner, 100%}}, {key: {resource: [node ids, nearest first]}})."""
    nodes = supply.map_nodes()
    taken = {i for d in saved.values() for i in supply.nodes_of(d)}
    caps, ids = {}, {}
    for k in keys:
        pts = [(nodes[i]["x"], nodes[i]["y"]) for i in supply.nodes_of(saved[k]) if i in nodes]
        if not pts:
            continue
        miner = supply.miner_of(saved[k])
        near = []
        for i, n in nodes.items():
            if i in taken or n.get("w") or n["r"] in ("Geyser", "Water", "Nitrogen_Gas"):
                continue
            dist = min(math.hypot(n["x"] - x, n["y"] - y) for x, y in pts)
            if dist <= km * 1000:
                near.append((dist, i, n))
        for _, i, n in sorted(near):
            ex = "Oil_Extractor" if n["r"] == "Crude_Oil" else "Miner"
            rate = supply.node_rate({"resource": n["r"], "extractor": ex, "nodes": [i]}, miner)
            caps.setdefault(k, {})[n["r"]] = round(caps.get(k, {}).get(n["r"], 0.0) + rate, 3)
            ids.setdefault(k, {}).setdefault(n["r"], []).append(i)
    return caps, ids


def _on_paths(b: dict, saved: dict):
    """(the paths sent, of saved factories only; the factories on them)."""
    routes = clean.routes(b.get("routes"), saved)
    return routes, sorted({k for r in routes for k in r["stops"]})


@answers("WRITE", "/api/network")
def plan_network(req):
    routes, keys = _on_paths(req.obj(), dict(store.factories()))
    sites = network_sites(keys)
    return {**network.plan_network(sites, routes, ALL_RECIPES), "unsolved": [s["name"] for s in sites if not s["solved"]]}


@answers("WRITE", "/api/trades")
def trades(req):
    """What each trade between factories on a path is worth (network.compare_trades)."""
    b, saved = req.obj(), dict(store.factories())
    routes, keys = _on_paths(b, saved)
    if not routes:
        return {"ok": False, "error": "Join two factories with a path first."}
    declared = [(f["factory"], k, f["item"]) for k in keys for f in saved[k].get("from_factories") or []
                if f.get("factory") in keys and f.get("item")]
    km = number(b.get("nearby_km"), 0.0, 0.0)
    near, ids = _nearby(keys, saved, km) if km > 0 else ({}, {})
    sites = network_sites(keys)
    return {**network.compare_trades(sites, routes, ALL_RECIPES, declared, nearby=near),
            "ok": True, "nearby_nodes": ids, "names": {k: saved[k].get("name", k) for k in keys},
            "unsolved": [x["name"] for x in sites if not x["solved"]]}


def apply_network(flows, alts) -> dict:
    """Write a network plan into the factories: each factory's imports from the
    others in the plan become what the plan sends it (a typed fixed rate for
    an item it now imports goes), and the alternates the plan has it run are
    switched on. {factory changed: the version to undo to}."""
    sites = {f["from"] for f in flows} | {f["to"] for f in flows} | set(alts)
    into: dict = {}
    for f in flows:
        by = into.setdefault(f["to"], {})
        by[f["from"], f["item"]] = by.get((f["from"], f["item"]), 0.0) + float(f["rate"])
    changed = {}
    with store.lock:
        for key, data in store.factories():
            if key not in sites:
                continue
            was = json.dumps(data, sort_keys=True, default=str)
            if key in into or any(r.get("factory") in sites for r in data.get("from_factories") or []):
                new = [{"item": it, "factory": src, "rate": round(r, 3)} for (src, it), r in sorted(into.get(key, {}).items())]
                data["from_factories"] = [r for r in data.get("from_factories") or [] if r.get("factory") not in sites] + new
                got = {r["item"] for r in new}
                if data.get("resource_nodes") is not None:
                    data["resource_nodes"] = [n for n in data["resource_nodes"]
                                              if not (n.get("extractor") == "fixed" and n.get("resource") in got
                                                      and n.get("resource") not in network.NODE)]
                elif data.get("available_resources"):   # saved before nodes: imports replace the typed rates
                    data["resource_nodes"] = [{"resource": r, "extractor": "fixed", "rate": float(v)}
                                              for r, v in data["available_resources"].items()
                                              if not (r in got and r not in network.NODE)]
                data["available_resources"] = supply.available(data)
            if alts.get(key):
                data["alternate_recipes_enabled"] = sorted(set(data.get("alternate_recipes_enabled") or []) | set(alts[key]))
            if json.dumps(data, sort_keys=True, default=str) != was:
                changed[key] = history.save(key, data)
    return changed


@answers("WRITE", "/api/apply-network")
def apply(req):
    b = req.obj()
    flows = [{**{k: f[k] for k in ("from", "to", "item")}, "rate": number(f.get("rate"), 0.0, 0.0)}
             for f in (b.get("flows") if isinstance(b.get("flows"), list) else [])
             if isinstance(f, dict) and all(isinstance(f.get(k), str) and f[k] for k in ("from", "to", "item"))
             and valid_key(f["from"]) and valid_key(f["to"])]
    alts = {k: [a for a in v if isinstance(a, str)] for k, v in
            (b.get("alts").items() if isinstance(b.get("alts"), dict) else []) if valid_key(k) and isinstance(v, list)}
    before = apply_network([f for f in flows if f["rate"] > 0], alts)
    return {"changed": list(before), "before": before, **(chain.start(list(before)) if before else {"todo": []})}
