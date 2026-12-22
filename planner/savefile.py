"""Your game's save (supply.read): the nodes it mines, what it has unlocked, the
factories its nodes and machines make, and how far each plan is built in it."""
import json
import math
import time

import network
import supply
from planner import chain, clean, files, plans, store, unlocks
from planner.api import BadRequest, answers
from planner.clean import key_of, valid_key
from planner.game import ALL_ITEMS, ALL_RECIPES, ITEM_DISPLAY, MACHINE_META

# ── The last one read ────────────────────────────────────────────────────────

def last_read() -> dict:
    """What it said: {nodes, file, when, unknown, unlocks, machines, logistics, stock}. Not to be changed."""
    try:
        return files.parsed(files.SAVE_NODES, json.loads)
    except Exception:
        return {"nodes": []}


def _keep(sv: dict) -> None:
    files.put(files.SAVE_NODES, json.dumps(sv).encode())


@answers("WRITE", "/api/save-file")
def read(req):
    """The raw .sav: mark the nodes it already mines."""
    try:
        sv = supply.read(req.body())
    except Exception as e:
        raise BadRequest(str(e))
    known, recipe = supply.map_nodes(), supply.recipe_keys()
    stock: dict = {}
    for c, n in sv["stock"].items():
        k = supply.item_key(c, ALL_ITEMS)
        if k and n > 0:
            stock[k] = stock.get(k, 0) + n
    _keep({"file": req.headers.get("X-File-Name", ""), "when": int(time.time()),
           "nodes": [i for i in sv["nodes"] if i in known],
           "unknown": len([i for i in sv["nodes"] if i not in known]),
           "unlocks": supply.unlocks(sv["recipes"]) if sv["recipes"] else None,
           # a short row a machine: [machine, recipe, x, y, z, which way it faces°]
           "machines": [[supply.MACHINES[b["c"]], recipe.get(b["r"]), b["x"], b["y"], b.get("z", 0), b.get("yaw", 0)]
                        for b in sv["machines"] if b["c"] in supply.MACHINES],
           # splitters, mergers, pumps…: [part, x, y]
           "logistics": [[b["c"], b["x"], b["y"]] for b in sv.get("logistics") or []],
           "stock": stock})
    return shown()


@answers("GET", "/api/save-nodes")
def shown():
    """What it says, but for its machines, splitters and storage: build_progress uses those."""
    sv = last_read()
    return {**{k: v for k, v in sv.items() if k not in ("machines", "stock", "logistics")},
            "built": len(sv.get("machines") or []), "changes": _unlock_changes(sv.get("unlocks"))}


@answers("DELETE", "/api/save-nodes")
def forget_nodes(req):
    """Forget nodes it marks (ids; none: every one) — its machines and storage stay."""
    ids, sv = req.obj().get("ids"), last_read()
    had = sv.get("nodes") or []
    drop = set(had) if ids is None else {i for i in ids if isinstance(i, str)} if isinstance(ids, list) else set()
    left = [i for i in had if i not in drop]
    if files.SAVE_NODES.exists():
        _keep({**sv, "nodes": left})
    return {"nodes": left, "forgot": len(drop)}


# ── Its unlocks ──────────────────────────────────────────────────────────────

def _unlock_changes(u) -> dict:
    """How a save's unlocks differ from the planner's: {alts: {add, drop},
    machines: {add, drop}, schematics: {add, drop}, miner|belt: [planner, save]}
    (only what differs)."""
    if not u:
        return {}
    prog, out = unlocks.progress(), {}
    for k, ours, its in (("alts", unlocks.alternates(), u["alts"]), ("machines", prog["machines"], u["machines"]),
                         ("schematics", prog.get("schematics"), u.get("schematics"))):
        if its is None:
            continue
        ours, its = set(ours or []), set(its)
        if ours != its:
            out[k] = {"add": sorted(its - ours), "drop": sorted(ours - its)}
    for k in ("miner", "belt"):
        if u.get(k) and u[k] != prog[k]:
            out[k] = [prog[k], u[k]]
    return out


@answers("WRITE", "/api/save-unlocks")
def take_unlocks():
    """Make the planner's shared unlocks match its."""
    u = last_read().get("unlocks")
    if not u:
        raise BadRequest("No save with unlocks read yet")
    now = lambda: {"progress": unlocks.progress(), "unlocked": unlocks.alternates()}
    before = now()   # to undo it
    unlocks.save_progress({"machines": u["machines"], **{k: u[k] for k in ("miner", "belt", "pipe", "schematics") if u.get(k)}})
    unlocks.save_alternates(u["alts"])
    return {**now(), "before": before}


# ── Factories from it ────────────────────────────────────────────────────────
# The nodes a save mines that no factory here has, grouped into sites (each
# within SITE_GAP of another of its nodes); each machine built goes to the
# nearest site, within _SITE_REACH, and what those make says what it's for.
SITE_GAP, _SITE_REACH = 350.0, 1000.0


def _grouped(ids: list, known: dict) -> list:
    """Nodes in groups, each within SITE_GAP of another in its group; the biggest first."""
    group = {i: i for i in ids}

    def root(i):
        while group[i] != i:
            group[i] = group[group[i]]
            i = group[i]
        return i
    for n, a in enumerate(ids):
        for b in ids[n + 1:]:
            if math.hypot(known[a]["x"] - known[b]["x"], known[a]["y"] - known[b]["y"]) <= SITE_GAP:
                group[root(a)] = root(b)
    out: dict = {}
    for i in ids:
        out.setdefault(root(i), []).append(i)
    return sorted(out.values(), key=lambda g: (-len(g), min(g)))


def sites() -> list:
    """The factories it makes, each with the scenario to save it as."""
    sv, known, saved = last_read(), supply.map_nodes(), store.factories()
    owned = {i for _, d in saved for i in supply.nodes_of(d)}
    groups = _grouped([i for i in sv.get("nodes") or [] if i in known and i not in owned and known[i]["r"] != "Geyser"
                       and (known[i]["r"] != "Water" or known[i].get("w"))], known)
    # each machine to the nearest site
    made = [{} for _ in groups]       # item → [made, used] a minute, a machine of each recipe at 100%
    main = [set() for _ in groups]    # what a recipe is for (its first output), not its byproducts
    count = [0 for _ in groups]
    for m in sv.get("machines") or []:
        if len(m) < 4 or not m[1]:
            continue
        best, bd = None, _SITE_REACH
        for k, g in enumerate(groups):
            d = min(math.hypot(known[i]["x"] - m[2], known[i]["y"] - m[3]) for i in g)
            if d <= bd:
                best, bd = k, d
        r = ALL_RECIPES.get(m[1])
        if best is None or r is None:
            continue
        count[best] += 1
        main[best].add(next(iter(r.outputs), None))
        for side, flows in enumerate((r.outputs, r.inputs)):
            for it, q in flows.items():
                made[best].setdefault(it, [0.0, 0.0])[side] += q
    out, names, have = [], set(), {k for k, _ in saved}
    for k, g in enumerate(groups):
        ours = {it: io for it, io in made[k].items() if it in main[k] and it not in network.NODE}
        ends = sorted(((it, a) for it, (a, b) in ours.items() if a > 0 and b == 0), key=lambda x: -x[1])
        if not ends:   # every product used on site: the one most left over
            ends = sorted(((it, a - b) for it, (a, b) in ours.items() if a - b > 1e-6), key=lambda x: -x[1])[:1]
        goals = {it: 1 for it, _ in ends[:3]}
        res: dict = {}
        rows: dict = {}
        wells: dict = {}
        for i in g:
            n = known[i]
            res[n["r"]] = res.get(n["r"], 0) + 1
            if n.get("w"):
                wells.setdefault((n["r"], n["w"]), []).append(i)
            else:
                rows.setdefault((n["r"], "Oil_Extractor" if n["r"] == "Crude_Oil" else "Miner"), []).append(i)
        nodes = [{"resource": r, "extractor": ex, "nodes": sorted(v), "node_shards": {i: 0 for i in sorted(v)}}
                 for (r, ex), v in sorted(rows.items())]
        nodes += [{"resource": r, "extractor": "Resource_Well", "nodes": sorted(v)} for (r, _w), v in sorted(wells.items())]
        top = ends[0][0] if ends else max(res, key=res.get)
        base = f"{ITEM_DISPLAY.get(top, top.replace('_', ' '))} site"
        name, n2 = base, 2
        while name in names or key_of(name) in have:
            name, n2 = f"{base} {n2}", n2 + 1
        names.add(name)
        out.append({"key": key_of(name), "name": name, "nodes": len(g), "resources": res, "machines": count[k], "goals": goals,
                    "at": [round(sum(known[i][c] for i in g) / len(g)) for c in "xy"],
                    "scenario": {"name": name, "resource_nodes": nodes, "objective": dict(goals),
                                 "description": f"From {sv.get('file') or 'your save'}: {len(g)} nodes, {count[k]} machines"}})
    return out


@answers("GET", "/api/save-sites")
def proposed():
    return {"file": last_read().get("file"), "sites": [{k: v for k, v in x.items() if k != "scenario"} for x in sites()]}


@answers("WRITE", "/api/save-sites")
def make_sites(req):
    """Make the ones asked for (keys; names: as you named them), then solve them."""
    b = req.obj()
    want = {k for k in (b.get("keys") or []) if isinstance(k, str)}
    names = b.get("names") if isinstance(b.get("names"), dict) else {}
    made = []
    with store.lock:
        for x in sites():
            if x["key"] not in want:
                continue
            name = str(names.get(x["key"]) or x["name"]).strip()[:120] or x["name"]
            key = key_of(name)
            if not valid_key(key) or store.path(key).exists():
                continue
            store.write(key, clean.scenario({**x["scenario"], "name": name}))
            made.append(key)
    return {"made": made, **(chain.start(made) if made else {"todo": []})}


# ── How far each plan is built ───────────────────────────────────────────────

def _stand(lines: list, rows: list) -> None:
    """Each machine in the save (rows) to the nearest factory's line that runs its
    recipe (a generator: its kind) and still needs one: into the line's `at`."""
    by: dict = {}
    for li, ln in enumerate(lines):
        by.setdefault(("r", ln["r"]), []).append(li)
        by.setdefault(("m", ln["m"]), []).append(li)
    pairs = []
    for bi, (m, r, x, y, *_) in enumerate(rows):
        for li in by.get(("r", r) if r else ("m", m), ()):
            pairs.append((min((math.hypot(x - px, y - py) for px, py in lines[li]["pts"]), default=1e9), bi, li))
    used = set()
    for _, bi, li in sorted(pairs):
        if bi not in used and len(lines[li]["at"]) < lines[li]["need"]:
            lines[li]["at"].append(rows[bi])
            used.add(bi)


def _parts_near(lines: list, parts: list) -> dict:
    """{factory: {part: how many}}: each splitter, merger, pump… in the save counts for
    the factory whose machines stand nearest, within 150 m."""
    stand, out = [(m[2], m[3], ln["key"]) for ln in lines for m in ln["at"]], {}
    for part, x, y in parts:
        near = min(stand, key=lambda m: math.hypot(m[0] - x, m[1] - y), default=None)
        if near and math.hypot(near[0] - x, near[1] - y) <= 150:
            by = out.setdefault(near[2], {})
            by[part] = by.get(part, 0) + 1
    return out


def build_progress(at: str = None) -> dict:
    """What the last save read has built of each saved factory's plan — with
    machines_at for the factory `at`: where each of its machines stands."""
    sv = last_read()
    if "machines" not in sv:
        return {"read": False}
    nodes, mined = supply.map_nodes(), set(sv.get("nodes") or [])
    saved, _ = plans.of_all(stale_ok=True)
    lines, out = [], {}

    def still(f, cost, n):
        for it, a in cost.items():
            f["materials_left"][it] = f["materials_left"].get(it, 0) + a * n
    for key, data, result in saved:
        pts = [(nodes[i]["x"], nodes[i]["y"]) for i in supply.nodes_of(data) if i in nodes]
        f = out[key] = {"name": data.get("name", key), "lines": {}, "machines_left": {}, "extractors_left": {},
                        "materials_left": {}, "located": bool(pts)}
        for fl in (result or {}).get("flows", []):
            n = int(fl.get("machines_final") or 0)
            if n:
                lines.append({"key": key, "r": fl["recipe_key"], "m": fl["machine"], "need": n, "pts": pts, "at": []})
        # extractors: the nodes it lists that the save doesn't mine
        ex, miner = supply.extractor_build(data), supply.miner_of(data)
        for row in data.get("resource_nodes") or []:
            name = f"Miner_{miner}" if row.get("extractor") == "Miner" else row.get("extractor")
            left = len([i for i in row.get("nodes") or [] if i not in mined])
            if left and name in ex:
                f["extractors_left"][name] = f["extractors_left"].get(name, 0) + left
                still(f, ex[name]["cost"], left / max(1, ex[name]["count"]))
    # a row a machine: older saves' were {m, r, x, y}, or had no height or facing
    rows = [list(b) if isinstance(b, list) else [b["m"], b["r"], b["x"], b["y"]] for b in sv["machines"]]
    rows = [r + [None] * (6 - len(r)) for r in rows]
    _stand(lines, rows)
    got = _parts_near(lines, sv.get("logistics") or [])
    for key, data, _ in saved:
        f, floor = out[key], data.get("floor_layout") or {}
        done = floor.get("done") or {}                          # belts, lifts, pipes and foundations: as you tick them
        f["parts"], f["parts_got"] = {}, got.get(key, {})       # against its plan's parts; and all the save has near it
        for k, r in ((floor.get("parts") or {}).get("rows") or {}).items():
            need = r.get("n", 0)
            built = need if done.get(k) else min(need, f["parts_got"].get(k, 0))
            f["parts"][k] = [need, built]
            still(f, r.get("cost") or {}, need - built)
    for ln in lines:
        f, left = out[ln["key"]], ln["need"] - len(ln["at"])
        need, built = f["lines"].get(ln["r"], [0, 0])
        f["lines"][ln["r"]] = [need + ln["need"], built + len(ln["at"])]
        if left > 0:
            f["machines_left"][ln["m"]] = f["machines_left"].get(ln["m"], 0) + left
            still(f, (MACHINE_META.get(ln["m"]) or {}).get("build_cost") or {}, left)
    for f in out.values():
        f["materials_left"] = {k: math.ceil(v - 1e-9) for k, v in f["materials_left"].items() if v > 1e-9}
    if at in out:
        out[at]["machines_at"] = [{"line": ln["r"], "m": m[0], "x": m[2], "y": m[3], "z": m[4], "yaw": m[5]}
                                  for ln in lines if ln["key"] == at for m in ln["at"]]
    return {"read": True, "file": sv.get("file", ""), "when": sv.get("when"), "factories": out,
            "spare": len(rows) - sum(len(ln["at"]) for ln in lines), "stock": sv.get("stock") or {}}


@answers("GET", "/api/build-progress")
def progress():
    return build_progress()


@answers("GET", "/api/save-layout")
def machines_of(req):
    """Where a factory's machines stand in the save: its floor plan from what's built."""
    key = req.arg("factory")
    p = build_progress(key)
    if not p["read"]:
        return {"read": False, "machines": []}
    ms = p["factories"].get(key, {}).get("machines_at", [])
    return {"read": True, "file": p["file"], "machines": ms, "old": any(m["z"] is None for m in ms)}
