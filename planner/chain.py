"""Re-solving the chain: the factories that are out of date, and everything that takes
from them, sources first — each held to what its sources make now, then solved."""
import threading
import traceback

from planner import factories, plans, solving, store, trade
from planner.api import BadRequest, answers
from planner.clean import key_of, valid_key

_state: dict = {"run": 0, "running": False, "todo": [], "steps": []}   # run: counts them, so the page knows its own
_lock = threading.Lock()


def in_order(saved, keys=None) -> list:
    """Keys to solve, sources before what takes from them: `keys` (or every
    factory without a current plan) and everything downstream."""
    deps = {k: {f.get("factory") for f in d.get("from_factories") or [] if f.get("factory")} for k, d in saved}
    takers: dict = {}
    for k, ds in deps.items():
        for d in ds:
            takers.setdefault(d, set()).add(k)
    if keys is None:
        claims = trade.all_claims(saved)
        keys = [k for k, d in saved if plans.of_factory(k, False, claims, d)[1] is None]
    todo, stack = set(), list(keys)
    while stack:
        k = stack.pop()
        if k in todo or k not in deps:
            continue
        todo.add(k)
        stack.extend(takers.get(k, ()))
    order = []
    while todo:   # fewest sources still to solve first (a cycle breaks at its smallest)
        first = min(todo, key=lambda k: (len(deps[k] & todo), k))
        order.append(first)
        todo.discard(first)
    return order


def _stale_after(key: str) -> list:
    """The factories downstream of key (what takes from it, and on) without a
    current plan — what a change to key leaves out of date."""
    saved = store.factories()
    claims, data = trade.all_claims(saved), dict(saved)
    return [k for k in in_order(saved, [key]) if k != key and plans.of_factory(k, False, claims, data[k])[1] is None]


def _solve(key: str, step: dict) -> None:
    data = store.read(key)
    step["name"] = data.get("name", key)
    before = (plans.cached(key_of(step["name"])) or {}).get("result") or {}
    with store.lock:
        step["cut"] = factories.hold_claims(key, data)
        if step["cut"]:
            store.write(key, data)
    s = plans.build_scenario(data)
    sig = plans.signature(s)
    kept_as = (key_of(s.name), sig, sig, [])
    owed = trade.owed_by(key, trade.all_claims(store.factories()), s)
    plan = plans.reuse(*kept_as, owed, s, data) or solving.solved(s, kept_as, owed, data)
    step.update(status=plan.get("status", "error"), before=before.get("objective_value"), after=plan.get("objective_value"),
                owed_unmet=plan.get("owed_unmet") or {}, error=plan.get("error"))


def _run() -> None:
    while True:
        with _lock:
            at = len(_state["steps"])
            if at == len(_state["todo"]):
                _state["running"] = False
                return
            step = {"key": _state["todo"][at], "status": "solving"}
            _state["steps"].append(step)
        try:
            _solve(step["key"], step)
        except Exception as e:
            traceback.print_exc()
            step.update(status="error", error=str(e))


def start(keys=None) -> dict:
    """Re-solve these and what's downstream (or every factory without a current plan).
    Asked for while a run is on, they join it. {todo: what's to solve, in order; run:
    the run's number}; how far it is: GET /api/resolve-chain."""
    with _lock:
        saved, at = store.factories(), len(_state["steps"])
        if _state["running"]:
            if keys is not None:
                keys = [*_state["todo"][at:], *keys]
            _state["todo"][at:] = in_order(saved, keys)
            return {"todo": _state["todo"][at:], "run": _state["run"]}
        todo = in_order(saved, keys)
        _state.update(run=_state["run"] + bool(todo), running=bool(todo), todo=todo, steps=[])
        if todo:
            threading.Thread(target=_run, daemon=True).start()
        return {"todo": list(todo), "run": _state["run"]}


@answers("GET", "/api/resolve-chain")
def status():
    with _lock:
        return {**_state, "todo": list(_state["todo"]), "steps": [dict(s) for s in _state["steps"]]}


@answers("WRITE", "/api/resolve-chain")
def resolve(req):
    """{keys}: those and what's downstream (none: every one out of date) — or {after}:
    a factory just saved, and only what that leaves out of date."""
    b = req.obj()
    keys, after = b.get("keys"), b.get("after")
    if keys is not None and not isinstance(keys, list):
        raise BadRequest("keys is a list of factory keys")
    if isinstance(after, str) and valid_key(after):
        keys = _stale_after(after)
        return start(keys) if keys else {"todo": []}
    return start(None if keys is None else [k for k in keys if isinstance(k, str) and valid_key(k)])
