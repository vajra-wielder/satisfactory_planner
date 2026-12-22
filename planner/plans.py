"""Each factory's plan: its last solve, kept in scenarios/.results/<key>.json.gz with
a signature of everything that determines it — so a factory opens with its plan,
and solving it again unchanged is answered from here."""
import gzip
import hashlib
import json
import threading
import traceback
from collections import OrderedDict
from dataclasses import asdict

import supply
from planner import files, store, trade, unlocks
from planner.clean import key_of
from planner.game import ALL_RECIPES
from solver import Scenario

_KEEP = 64        # plans kept in the folder: the oldest go first
_RECENT = 32      # and in memory, by signature, whichever factory they were for
_CODE = hashlib.sha256((files.ROOT / "solver.py").read_bytes()
                       + (files.ROOT / "data" / "recipes_complete.yaml").read_bytes()).hexdigest()[:16]
_recent: "OrderedDict[str, dict]" = OrderedDict()
_lock = threading.Lock()


# ── What a factory asks of the solver ────────────────────────────────────────

def build_scenario(b: dict) -> Scenario:
    """The solver's Scenario from a factory's data and what you've unlocked."""
    prog = unlocks.progress()
    return Scenario(
        name=b.get("name", "Scenario"),
        description=b.get("description", ""),
        # with the recipes picked on the goal tree: offered to the solver, used if they're better
        alternate_recipes_enabled=sorted(set(b.get("alternate_recipes_enabled") or [])
                                         | {k for k in (b.get("recipe_picks") or {}).values()
                                            if k in ALL_RECIPES and ALL_RECIPES[k].alternate}),
        enabled_machines=list(prog["machines"] or []),
        available_resources=supply.available(b),
        unlimited_resources=list(b.get("unlimited_resources") or []),
        must_produce={k: float(v) for k, v in (b.get("must_produce") or {}).items()},
        min_produce={k: float(v) for k, v in (b.get("min_produce") or {}).items()},
        max_produce={k: float(v) for k, v in (b.get("max_produce") or {}).items()},
        objective={k: float(v) for k, v in (b.get("objective") or {}).items()},
        power_shards_available=int(b.get("power_shards_available") or 0),
        somersloops_available=int(b.get("somersloops_available") or 0),
        max_power_mw=float(b["max_power_mw"]) + supply.geothermal_mw(b) if b.get("max_power_mw") else None,
        max_machines=int(b["max_machines"]) if b.get("max_machines") not in (None, "") else None,
        notes=b.get("notes", "") or "",
        unlocked_alt_recipes=unlocks.alternates(),
        locked_recipes=supply.locked_recipes(prog),
        minimize_new_alts=bool(b.get("minimize_new_alts", False)),
        sloop_search="exact" if b.get("sloop_search") == "exact" else "dive",
        machines_first=bool(b.get("machines_first", False)),
    )


def signature(s: Scenario, styles=()) -> str:
    """Of all that determines a plan: the settings, the solver and its recipes."""
    d = asdict(s)
    for f in ("name", "description", "notes"):
        d.pop(f, None)
    d["unlocked_alt_recipes"] = sorted(d.get("unlocked_alt_recipes") or [])
    blob = json.dumps({"s": d, "styles": sorted(styles), "code": _CODE},
                      sort_keys=True, default=str)
    return hashlib.sha256(blob.encode()).hexdigest()


# ── Kept ─────────────────────────────────────────────────────────────────────

def paths(key: str) -> tuple:
    """Where a plan is kept: compressed (≈10× smaller) — or plain, as they once were:
    still read, and replaced when the factory is next solved."""
    return files.RESULTS / f"{key}.json.gz", files.RESULTS / f"{key}.json"


def cached(key: str):
    """The plan kept for a factory: {sig, base_sig, styles, result, owed…}, or None. Not to be changed."""
    for p in paths(key):
        try:
            return files.parsed(p, lambda raw: json.loads(gzip.decompress(raw) if p.suffix == ".gz" else raw))
        except Exception:
            continue
    return None


def write(key: str, entry: dict) -> None:
    try:
        gz, plain = paths(key)
        files.put(gz, gzip.compress(json.dumps(entry, separators=(",", ":"), default=str).encode(), 6))
        plain.unlink(missing_ok=True)
        kept = [p for p in files.RESULTS.iterdir() if p.name.endswith((".json", ".json.gz"))]
        for p in sorted(kept, key=lambda p: p.stat().st_mtime, reverse=True)[_KEEP:]:
            p.unlink(missing_ok=True)
    except Exception:
        traceback.print_exc()


def keep(key: str, sig: str, base_sig: str, styles, result: dict, owed: dict = None, dropped: bool = False) -> None:
    """Keep a factory's plan. sig / base_sig are of the settings as given (styled /
    before styles), without what's owed — that's kept beside them (trade.still_serves);
    dropped: it couldn't be made, and the plan is without it."""
    entry = {"sig": sig, "base_sig": base_sig, "styles": list(styles), "result": result,
             "owed": owed or {}, **({"owed_dropped": True} if dropped else {})}
    # what its machines drew before, so the grid can say whose draw rose
    old = cached(key)
    if old and old.get("result") and old.get("sig") != sig:
        entry["prev_draw_mw"] = draw(old["result"])
    elif old and "prev_draw_mw" in old:
        entry["prev_draw_mw"] = old["prev_draw_mw"]
    with _lock:
        _recent[sig] = entry
        _recent.move_to_end(sig)
        while len(_recent) > _RECENT:
            _recent.popitem(last=False)
    write(key, entry)


def reuse(key: str, sig: str, base_sig: str, styles, owed: dict, base: Scenario, data: dict):
    """The plan kept for exactly these settings, when it still serves what's owed
    — now this factory's last solve too: it may have been another's. Or None."""
    with _lock:
        hit = _recent.get(sig)
        if hit:
            _recent.move_to_end(sig)
    if not hit or not trade.still_serves(hit, owed, base.available_resources):
        hit = cached(key)
        if not (hit and hit.get("result") and hit.get("sig") == sig and trade.still_serves(hit, owed, base.available_resources)):
            return None
    if cached(key) != hit:
        keep(key, sig, base_sig, styles, hit["result"], hit.get("owed"), hit.get("owed_dropped", False))
    return as_shown(hit["result"], owed, data)


def forget() -> None:
    """Nothing in memory: what's kept was replaced (a backup put back)."""
    _recent.clear()
    files.forget()


# ── Each saved factory's ─────────────────────────────────────────────────────

def is_fresh(entry: dict, key: str, data: dict, claims: dict = None) -> bool:
    """A kept plan is what solving this factory now would give."""
    base = build_scenario(data)
    if entry.get("base_sig") != signature(base, entry.get("styles") or []):
        return False
    if claims is None:
        claims = trade.all_claims(store.factories())
    return trade.still_serves(entry, trade.owed_by(key, claims, base), base.available_resources)


def of_factory(key: str, stale_ok: bool = False, claims: dict = None, data: dict = None):
    """(its data, its current plan or None) for a saved factory.
    stale_ok: its last plan even when the factory changed since."""
    if data is None:
        data = store.read(key)
    entry = cached(key_of(data.get("name", key)))
    if entry and entry.get("result"):
        try:
            if is_fresh(entry, key, data, claims):
                return data, entry["result"]
        except Exception:
            pass
        if stale_ok:
            return data, {**entry["result"], "_stale": True}
    return data, None


def of_all(stale_ok: bool = False):
    """([(key, its data, its plan or None)], claims) for every saved factory."""
    saved = store.factories()
    claims = trade.all_claims(saved)
    out = []
    for key, data in saved:
        try:
            out.append((key, *of_factory(key, stale_ok, claims, data)))
        except Exception:
            continue
    return out, claims


def as_shown(result: dict, owed: dict, data: dict) -> dict:
    """A plan as the page shows it: with what's owed now beside it, any of that it
    falls short of, and what it doesn't cover — the factory's extractors and geysers."""
    d = {k: v for k, v in result.items() if k not in ("owed", "owed_unmet")}
    d.update({"extractor_power_mw": supply.extractor_power(data),
              "geothermal_mw": round(supply.geothermal_mw(data), 3),
              "extractor_build": supply.extractor_build(data)})
    if owed:
        d["owed"] = owed
        d["owed_unmet"] = trade.falls_short(d, owed, supply.available(data))
    return d


def draw(result) -> float:
    """MW a plan's machines draw (generators not counted)."""
    return round(sum(max(0.0, float(f.get("power_mw") or 0)) for f in (result or {}).get("flows", [])), 1)
