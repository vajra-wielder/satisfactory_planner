"""What you've unlocked, shared by every factory: the alternates, and your progress
(machines, miner, belt, milestones: supply.load_progress). And what the page starts with."""
import hashlib
import json

import network
import supply
from planner import files, store
from planner.api import BadRequest, answers
from planner.game import ALL_ITEMS, ALL_RECIPES, ITEM_DISPLAY, MACHINE_META, logistics


def alternates() -> list:
    """The alternate recipes you've unlocked."""
    try:
        return list(files.read(files.UNLOCKED).get("unlocked") or [])
    except Exception:
        return []


def save_alternates(keys: list) -> None:
    # by hand, to keep the lines on top
    rows = "".join(f"  - {k}\n" for k in sorted(set(keys))) or "  []\n"
    files.put(files.UNLOCKED, ("# unlocked_alts.yaml — Permanent alternate recipe unlocks\n"
                                "# Edit this file or use the in-app 'Manage Unlocked Alts' button.\n"
                                "unlocked:\n" + rows).encode())


@answers("GET", "/api/unlocked-alts")
def unlocked_alts():
    return {"unlocked": alternates()}


@answers("WRITE", "/api/unlocked-alts")
def set_unlocked_alts(req):
    keys = req.obj().get("unlocked", [])
    if not isinstance(keys, list):
        raise BadRequest("unlocked is a list of recipe keys")
    save_alternates([k for k in keys if isinstance(k, str) and k in ALL_RECIPES])
    return unlocked_alts()


@answers("GET", "/api/progress")
def progress() -> dict:
    """The shared progress. The first time, the machines every saved factory had
    switched on become the shared list."""
    p = supply.load_progress()
    if p["machines"] is None:
        ms, every = set(), False
        for _, d in store.factories():
            em = d.get("enabled_machines") or []
            every = every or not em
            ms |= set(em)
        if every or not ms:
            ms = set(MACHINE_META) | {r.machine for r in ALL_RECIPES.values()}
        p = supply.save_progress({"machines": sorted(ms)})
    return p


def save_progress(p: dict) -> dict:
    """p into the shared progress; built factories keep the miners they have."""
    old = supply.load_progress()["miner"]
    if p.get("miner") in supply.MINER_TIERS and p["miner"] != old:
        store.stamp_miner(old)
    return supply.save_progress(p)


@answers("WRITE", "/api/progress")
def set_progress(req):
    return save_progress(req.obj())


@answers("GET", "/api/boot")
def boot(req):
    """Everything the page needs that doesn't change while it's open, in one go."""
    b = json.dumps({
        "items":        ALL_ITEMS,
        "recipes":      {k: {"display": r.display, "machine": r.machine,
                             "alternate": r.alternate, "inputs": r.inputs, "outputs": r.outputs}
                         for k, r in ALL_RECIPES.items()},
        "item_display": ITEM_DISPLAY,
        "unlocked_alts": alternates(),
        "extractors":   supply.EXTRACTORS,
        "purity":       supply.PURITY,
        "miner_tiers":  supply.MINER_TIERS,
        "max_shards":   supply.MAX_SHARDS,
        "progress":     progress(),
        "unlocks":      supply.UNLOCKS,
        "transport":    network.TRANSPORT,
        "fluids":       sorted(network.FLUIDS),
        "machine_size": {m: v.get("size_m") for m, v in MACHINE_META.items() if v.get("size_m")},
        "head_lift":    {m: v["head_lift_m"] for m, v in MACHINE_META.items() if v.get("head_lift_m")},
        "stacks":       network.STACK,
        "cycles":       network.CYCLE,          # a recipe's batch time: its first output comes out this long after it starts
        "logistics":    logistics(),            # belts, lifts, pipes, splitters, pumps: what they take to build, how fast belts run
    }, default=str).encode()
    req.send_tagged("boot", f'"{hashlib.sha1(b).hexdigest()[:16]}"', lambda: b, "application/json")
