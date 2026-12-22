"""Solving: each solve is a job of its own. What the last one says besides its plan
(what it was short of, alternates worth unlocking), the sliders and the goal tree —
and what more would add across every factory: alternates, shards, somersloops."""
import threading
import time
import traceback
import uuid
from collections import OrderedDict
from dataclasses import replace

import solver
import supply
from planner import clean, files, history, plans, store, trade
from planner.api import BadRequest, NotFound, answers
from planner.clean import key_of, number
from planner.game import ALL_ITEMS, ALL_RECIPES, MACHINE_META

# ── A solve ──────────────────────────────────────────────────────────────────

def _optimal(d: dict) -> bool:
    return d.get("status", "").startswith("Optimal")


def solved(s: solver.Scenario, kept_as: tuple, owed: dict, data: dict) -> dict:
    """Solve a factory holding what it owes, keep the plan (kept_as: plans.keep's key,
    signatures and styles) and give it as the page shows it. data: the factory's."""
    def attempt(sc):
        r = solver.solve(sc, ALL_RECIPES, MACHINE_META)
        return r, solver.result_to_dict(r, sc, MACHINE_META)
    t0 = time.perf_counter()
    run, dropped = trade.with_owed(s, owed), False
    r, d = attempt(run)
    if owed and not _optimal(d):
        r2, d2 = attempt(s)
        if _optimal(d2):       # without what's owed it works: that plan, with what it falls short of…
            run, r, d, dropped = s, r2, d2, True
        # …else the first answer says why — it has every goal in it
    d = plans.as_shown(d, owed, data)
    d["solve_s"] = round(time.perf_counter() - t0, 3)
    _remember(run, d, getattr(r, "usable", None))
    if _optimal(d):
        plans.keep(*kept_as, d, owed, dropped)
    return d


_jobs: dict = {}                     # {job: {"status": "pending" | "done" | "error", "result": the plan, or {"error"}}}
_changed = threading.Condition()     # held to read or change _jobs, told when one is done
_JOBS_KEPT = 50                      # a page that moved on never asks for its last solve


def _set_job(job: str, status: str, result=None) -> None:
    with _changed:
        _jobs[job] = {"status": status, "result": result}
        for old in list(_jobs)[:-_JOBS_KEPT]:
            del _jobs[old]
        _changed.notify_all()


def _work(job: str, *args) -> None:
    try:
        _set_job(job, "done", solved(*args))
    except Exception as e:
        traceback.print_exc()
        _set_job(job, "error", {"error": str(e)})


@answers("WRITE", "/api/solve")
def solve(req):
    """Starts a solve and answers at once with its job (202): GET /api/solve/<job>
    has the plan when it's done. Unchanged since the last: that plan, no solve."""
    b = req.obj()
    if not b:
        raise BadRequest("No data")
    b = clean.scenario(b)
    given = clean.scenario(b["base_scenario"]) if b.get("base_scenario") is not None else b   # before its styles
    try:
        s = plans.build_scenario(b)
        base = s if given is b else plans.build_scenario(given)
        styles = list(b.get("solve_styles") or [])
    except Exception as e:
        raise BadRequest(str(e))
    key = key_of(s.name)
    kept_as = (key, plans.signature(s, styles), plans.signature(base, styles), styles)
    # What other factories take from this one, and what it stores (as sent now)
    owed = trade.owed_by(key, trade.all_claims(store.factories()), base, storage=given.get("to_storage") or [])
    job = uuid.uuid4().hex
    plan = plans.reuse(*kept_as, owed, base, given)
    if plan is None:
        _set_job(job, "pending")
        threading.Thread(target=_work, args=(job, s, kept_as, owed, given), daemon=True).start()
    else:
        _remember(s, plan)
        _set_job(job, "done", plan)
    req.json(202, {"job_id": job})


@answers("GET", "/api/solve/")
def solve_status(req):
    """?wait: answers when it's done (or 20 s have passed), not on the next poll."""
    with _changed:
        if "wait" in req.query:
            _changed.wait_for(lambda: _jobs.get(req.rest, {}).get("status") != "pending", timeout=20)
        job = _jobs.get(req.rest)
        if job is None:
            raise NotFound("Unknown job")
        if job["status"] == "pending":
            return {"status": "pending"}
        del _jobs[req.rest]          # told once
    return job


# ── What the last solve says ─────────────────────────────────────────────────

_last: dict = {}                     # its scenario, usable, flows, goal, and what was worked out from them since
_last_lock = threading.Lock()


def _remember(s: solver.Scenario, plan: dict, usable=None) -> None:
    with _last_lock:
        _last.clear()
        _last.update(scenario=s, usable=usable, flows=plan.get("flows", []), goal=plan.get("objective_value"))


def reopened(key: str, data: dict, result: dict) -> dict:
    """A factory opened with its plan: that's the last solve now, and here as the page shows it."""
    s = plans.build_scenario(data)
    _remember(s, result)
    return plans.as_shown(result, trade.owed_by(key, trade.all_claims(store.factories()), s), data)


def _of_last(name: str, work):
    """work(the last solve), once for each solve — None when nothing has been solved."""
    with _last_lock:
        last = dict(_last)
    if not last:
        return None
    if name not in last:
        last[name] = work(last)
        with _last_lock:
            if _last.get("flows") is last["flows"]:      # still the last one
                _last[name] = last[name]
    return last[name]


@answers("GET", "/api/duals")
def duals():
    """What it was short of: each limit, and what more of it would add."""
    return _of_last("analysis", lambda last: solver.analyse(
        last["scenario"], ALL_RECIPES, last["flows"], last["usable"], last["goal"])) or {
            "shadow_prices": {}, "saturation_points": {}, "note": "No solve result cached yet."}


_suggested: "OrderedDict[str, dict]" = OrderedDict()   # signature → solver.suggest_alts


@answers("GET", "/api/suggest-alts")
def suggest_alts():
    """Alternates worth unlocking for it."""
    def work(last):
        # the same factory solved again (an auto solve back to it): the same suggestions
        sig = plans.signature(last["scenario"])
        if sig not in _suggested:
            _suggested[sig] = solver.suggest_alts(last["scenario"], ALL_RECIPES)
            while len(_suggested) > 16:
                _suggested.popitem(last=False)
        return _suggested[sig]
    return _of_last("suggest", work) or {"all": None, "steps": [], "on": []}


# ── What if ──────────────────────────────────────────────────────────────────

_dragging = [0.0, {}]   # [when, claims]: one read of the factories per few seconds of dragging


@answers("WRITE", "/api/whatif")
def whatif(req):
    """A slider: this factory with one supply or goal changed — the goal's
    ceiling (fractional machines), fast enough to follow a drag."""
    b = req.obj()
    sc = clean.scenario(b.get("scenario") or {})
    ch = b.get("set") if isinstance(b.get("set"), dict) else {}
    try:
        s = plans.build_scenario(sc)
    except Exception as e:
        raise BadRequest(str(e))
    if time.time() - _dragging[0] > 5:
        _dragging[:] = [time.time(), trade.all_claims(store.factories())]
    s = trade.with_owed(s, trade.owed_by(key_of(s.name), _dragging[1], s, storage=sc.get("to_storage") or []))
    rates = lambda d: {k: number(v, 0.0, lo=0.0) for k, v in d.items() if k in ALL_ITEMS} if isinstance(d, dict) else {}
    s = replace(s, available_resources={**s.available_resources, **rates(ch.get("resources"))},
                must_produce={**s.must_produce, **rates(ch.get("must"))},
                min_produce={**s.min_produce, **rates(ch.get("min"))})
    caps = ch.get("caps") if isinstance(ch.get("caps"), dict) else {}
    if "machines" in caps:
        s = replace(s, max_machines=int(number(caps["machines"], 0, 0)))
    if "power" in caps:      # the typed cap: geysers add to it, as when it's solved
        s = replace(s, max_power_mw=number(caps["power"], 0, 0) + supply.geothermal_mw(sc))
    return solver.whatif(s, ALL_RECIPES)


@answers("WRITE", "/api/needs")
def needs(req):
    """The goal tree: what so much of a part takes that the factory can't give it."""
    b = req.obj()
    item, rate = b.get("item"), number(b.get("rate"), 1.0, 0.0)
    if item not in ALL_ITEMS:
        raise BadRequest("item: an item key")
    return solver.needs(plans.build_scenario(clean.scenario(b.get("scenario") or {})), ALL_RECIPES, item, rate)


# ── Across every factory ─────────────────────────────────────────────────────

def _every_scenario(saved) -> dict:
    """{key: what the solver would solve for it now, holding what it owes}; one it can't read is left out."""
    claims, out = trade.all_claims(saved), {}
    for key, data in saved:
        try:
            s = plans.build_scenario(data)
        except Exception:
            continue
        out[key] = trade.with_owed(s, trade.owed_by(key, claims, s))
    return out


_everywhere = [None, None]   # [stamp of the files it was worked out from, the answer]


@answers("GET", "/api/alts-everywhere")
def alts_everywhere():
    """Every alternate you haven't unlocked, by what it adds to your saved factories —
    worked out again only when a factory, the unlocks or progress change."""
    stamp = [(p.name, p.stat().st_mtime_ns) for p in sorted(files.SCENARIOS.glob("*.yaml"))] + [
        p.stat().st_mtime_ns if p.exists() else 0 for p in (files.UNLOCKED, files.PROGRESS)]
    if _everywhere[0] != stamp:
        saved = store.factories()
        _everywhere[:] = [stamp, {"alts": solver.alts_everywhere(_every_scenario(saved), ALL_RECIPES),
                                  "names": {k: d.get("name", k) for k, d in saved}}]
    return _everywhere[1]


def _shards_and_sloops(data: dict) -> tuple:
    return int(data.get("power_shards_available") or 0), int(data.get("somersloops_available") or 0)


@answers("WRITE", "/api/spread")
def spread(req):
    """Shards and somersloops for the machines of every factory, shared
    out where they add the most — or ({apply}) written into them."""
    b = req.obj()
    if isinstance(b.get("apply"), dict):
        changed = []
        with store.lock:
            for key, data in store.factories():
                want = b["apply"].get(key)
                if not isinstance(want, dict):
                    continue
                new = int(number(want.get("shards"), 0, 0)), int(number(want.get("sloops"), 0, 0))
                if _shards_and_sloops(data) != new:
                    data["power_shards_available"], data["somersloops_available"] = new
                    history.save(key, data)
                    changed.append(key)
        return {"changed": changed}
    saved = store.factories()
    scs = {k: s for k, s in _every_scenario(saved).items() if s.objective}     # only maximised goals grow with more
    rows = [{"key": key, "name": data.get("name", key), **dict(zip(("shards_now", "sloops_now"), _shards_and_sloops(data)))}
            for key, data in saved if key in scs]
    shards = int(number(b.get("shards"), sum(r["shards_now"] for r in rows), 0))
    sloops = int(number(b.get("sloops"), sum(r["sloops_now"] for r in rows), 0))
    got = solver.spread_budget(scs, ALL_RECIPES, shards, sloops) if scs else {}
    return {"shards": shards, "sloops": sloops, "factories": [{**r, **got.get(r["key"], {})} for r in rows]}
