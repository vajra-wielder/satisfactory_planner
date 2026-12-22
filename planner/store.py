"""What's saved: the factories, scenarios/<key>.yaml each, and the Blackboard's layout."""
import threading
from pathlib import Path

import supply
from planner import clean, files

lock = threading.Lock()   # claim check + write as one step, so two saves can't both take the same


def path(key: str) -> Path:
    return files.SCENARIOS / f"{key}.yaml"


def read(key: str) -> dict:
    """A saved factory's data, yours to change."""
    return files.read(path(key))


def write(key: str, data: dict) -> None:
    files.write(path(key), data)


def factories() -> list:
    """[(key, its data)] for every saved factory; one that can't be read is left out."""
    out = []
    for p in sorted(files.SCENARIOS.glob("*.yaml")):
        try:
            out.append((p.stem, files.read(p)))
        except Exception:
            continue
    return out


def stamp_miner(tier: str) -> None:
    """Every saved factory with miners and no tier of its own: it was built at
    `tier` — written down before a better one is unlocked, so it stays as built."""
    for key, d in factories():
        if d.get("miner") not in supply.MINER_TIERS and supply.miner_count({**d, "miner": tier}):
            write(key, {**d, "miner": tier})


def load_board() -> dict:
    """The Blackboard's layout (clean.board), {} when none is saved."""
    try:
        return clean.board(files.read(files.BOARD))
    except Exception:
        return {}


def save_board(layout: dict) -> None:
    files.write(files.BOARD, clean.board(layout))
