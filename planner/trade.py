"""What a factory owes: other factories' "From factories" imports from it and its
own "To storage" are claims on its outputs, and its plan must serve them."""
from dataclasses import replace

import network
from solver import Scenario

STORAGE = "@storage"   # the taker for what a factory sends to storage


def all_claims(saved) -> dict:
    """{source factory: {item: {taker: rate}}}: every From factories row, and
    every factory's To storage (taker STORAGE)."""
    out: dict = {}

    def add(src, it, who, r):
        r = max(0.0, float(r or 0))
        if r > 1e-9:
            by = out.setdefault(src, {}).setdefault(it, {})
            by[who] = by.get(who, 0.0) + r
    for key, data in saved:
        for f in data.get("from_factories") or []:
            if f.get("factory") and f.get("item"):
                add(f["factory"], f["item"], key, f.get("rate"))
        for t in data.get("to_storage") or []:
            if t.get("item"):
                add(key, t["item"], STORAGE, t.get("rate"))
    return out


def owed_by(key: str, claims: dict, s: Scenario, storage=None) -> dict:
    """What factory `key` must make for others, as its solve can hold it:
    an exact (must_produce) amount stays as it is, an at-most caps it.
    storage: what it stores, when that isn't what's saved."""
    owed: dict = {}
    for it, by in (claims.get(key) or {}).items():
        for who, r in by.items():
            if who != key and not (who == STORAGE and storage is not None):
                owed[it] = owed.get(it, 0.0) + r
    for t in storage or []:
        if t.get("item"):
            owed[t["item"]] = owed.get(t["item"], 0.0) + max(0.0, float(t.get("rate") or 0))
    out = {}
    for it, r in owed.items():
        if it in s.must_produce or r <= 1e-6:
            continue
        out[it] = round(min(r, s.max_produce[it]) if it in s.max_produce else r, 6)
    return out


def with_owed(s: Scenario, owed: dict) -> Scenario:
    """What's owed out of a factory's own supply (ore, oil, water sent on) comes
    off that supply; anything else it must make, at least that much."""
    if not owed:
        return s
    mins, avail = dict(s.min_produce), dict(s.available_resources)
    for it, r in owed.items():
        if it in avail:
            if it not in s.unlimited_resources:
                avail[it] = max(0.0, avail[it] - r)
        else:
            mins[it] = max(mins.get(it, 0.0), r)
    return replace(s, min_produce=mins, available_resources=avail)


def falls_short(result: dict, owed: dict, avail: dict) -> dict:
    """How far a plan falls short of what's owed: made items it makes too few
    of; supplied items (avail) it uses too much of to leave what's owed."""
    made, used = network.made(result), network.drawn(result)
    out = {}
    for k, v in owed.items():
        short = (used.get(k, 0.0) + v - avail[k]) if k in avail else (v - made.get(k, 0.0))
        if short > v * 1e-6 + 1e-3:
            out[k] = round(short, 3)
    return out


def still_serves(entry: dict, owed: dict, avail: dict) -> bool:
    """A kept plan (plans.cached) still answers for what's owed now."""
    was = entry.get("owed") or {}
    if entry.get("owed_dropped"):          # it couldn't make what was owed then: same owed, same answer
        return was == owed
    if any(v > owed.get(k, 0.0) + 1e-6 for k, v in was.items()):
        return False                       # solved owing more than now: there may be a better plan
    return not falls_short(entry.get("result") or {}, owed, avail)
