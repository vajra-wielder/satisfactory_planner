"""The game's own: its recipes, machines and items, what they're called, and what
belts, lifts, pipes, splitters and pumps take to build."""
import copy
import json

import network
import solver
import supply
from planner import files
from planner.api import BadRequest, answers

ALL_RECIPES, MACHINE_META = solver.load_recipes_and_meta()
ALL_ITEMS = solver.get_all_items(ALL_RECIPES)

# Every item as the game writes it: its key with spaces, unless it's said here
ITEM_DISPLAY = dict(sorted({
    **{key: key.replace("_", " ") for key in ALL_ITEMS},
    "Circuit_Board_HS":           "AI Limiter",
    "Lightweight_Frame":          "Radio Control Unit",
    "Screw":                      "Screws",
    "Uranium_Ore":                "Uranium",
    "Nuclear_Waste":              "Uranium Waste",
    "Non_Fissible_Uranium":       "Non-Fissile Uranium",
    "SAM_Ingot":                  "Reanimated SAM",
    "High_Speed_Connector":       "High-Speed Connector",
    "Iodine_Infused_Filter":      "Iodine-Infused Filter",
    "Neural_Quantum_Processor":   "Neural-Quantum Processor",
    "Cartridge_Standard":         "Rifle Ammo",
    "Cartridge_Chaos":            "Turbo Rifle Ammo",
    "Cartridge_Smart_Projectile": "Homing Rifle Ammo",
    "Nobelisk_Shockwave":         "Pulse Nobelisk",
    "Spiked_Rebar":               "Iron Rebar",
    "Rebar_Explosive":            "Explosive Rebar",
    "Rebar_Spreadshot":           "Shatter Rebar",
    "Rebar_Stunshot":             "Stun Rebar",
    "Hog_Parts":                  "Hog Remains",
    "Hatcher_Parts":              "Hatcher Remains",
    "Spitter_Parts":              "Spitter Remains",
    "Stinger_Parts":              "Stinger Remains",
}.items()))
solver.ITEM_NAMES.update(ITEM_DISPLAY)   # the diagnosis speaks the game's names


def logistics() -> dict:
    """What belts, lifts, pipes, splitters, pumps and foundations take to build:
    the game data's, with what was read from your game's files over it."""
    out = copy.deepcopy(network.LOGISTICS)
    try:
        mine = json.loads(files.LOGISTICS.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return out
    for k, v in mine.items():
        if k == "parts":
            for name, p in v.items():
                out.setdefault("parts", {}).setdefault(name, {}).update(p)
        elif isinstance(v, dict):
            out.setdefault(k, {}).update(v)
    out["from_game"] = mine.get("_file", "your game's files")
    return out


@answers("WRITE", "/api/game-docs")
def read_docs(req):
    """The game's own recipes (CommunityResources/Docs/en-US.json): what belts, lifts… cost."""
    if req.length > 64 * 1024 * 1024:
        raise BadRequest("Too big for the game's Docs file.")
    try:
        got = supply.logistics_from(req.body(), ALL_ITEMS + ["AI_Limiter", "Computer", "Modular_Frame", "Motor"])
    except Exception as e:
        raise BadRequest(str(e))
    got["_file"] = req.headers.get("X-File-Name", "") or "your game's files"
    files.put(files.LOGISTICS, json.dumps(got).encode())
    return {"logistics": logistics(),
            "read": sum(len(got.get(k, {})) for k in ("belt_per_m", "lift_per_m", "pipe_per_m", "parts"))}
