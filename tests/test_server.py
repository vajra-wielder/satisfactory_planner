"""The server side, against a temporary scenarios folder — never your own:
factories together (claims, owed outputs, re-solve order, a network plan,
history, reading a save), the Blackboard's data, the HTTP API with odd and
bad input, and the supply (nodes, shards, wells, geysers, imports)."""
import contextlib
import io
import json
import math
import os
import re
import shutil
import struct
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import zlib
from http.server import ThreadingHTTPServer
from pathlib import Path

import yaml

import network
import server
import solver
import supply
from planner import api, backup, board, chain, clean, factories, files, game, history, maps, plans, savefile, store, trade
from planner.api import BadRequest
from planner.game import ALL_ITEMS, ALL_RECIPES, MACHINE_META


# ── Factories together: claims, owed outputs, re-solve order, a network plan, history, a save ──
class _Temp(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        (self.dir / ".data").mkdir()
        files.use(self.dir, self.dir / ".data", self.dir / ".backups")
        self._url, maps.GAME_MAP_URL = maps.GAME_MAP_URL, None   # never fetched in tests
        plans.forget()
        supply.save_progress({"machines": ["Smelter", "Constructor", "Assembler", "Foundry", "Refinery"]})

    def tearDown(self):
        files.yours()
        maps.GAME_MAP_URL = self._url
        plans.forget()
        shutil.rmtree(self.dir)

    def save(self, key, **data):
        data.setdefault("name", key)
        (self.dir / f"{key}.yaml").write_text(yaml.safe_dump(data), encoding="utf-8")
        return data

    def plan(self, key, result, data):
        """Cache a plan for a saved factory as if it had been solved."""
        s = plans.build_scenario(data)
        sig = plans.signature(s, [])
        plans.keep(clean.key_of(data["name"]), sig, sig, [], {"status": "Optimal", **result})


class Claims(_Temp):
    def test_imports_and_storage_share_what_is_made(self):
        src = self.save("src", resource_nodes=[], objective={"Plastic": 1}, to_storage=[{"item": "Plastic", "rate": 10}])
        self.plan("src", {"sink_nodes": {"Plastic": 40.0}}, src)
        self.save("a", resource_nodes=[], from_factories=[{"item": "Plastic", "factory": "src", "rate": 25}])
        b = {"name": "b", "resource_nodes": [],
             "from_factories": [{"item": "Plastic", "factory": "src", "rate": 20},
                                {"item": "Plastic", "factory": "b", "rate": 5}]}   # from itself: dropped
        cut = factories.hold_claims("b", b)
        self.assertEqual(b["from_factories"], [{"item": "Plastic", "factory": "src", "rate": 5.0}])
        self.assertEqual(cut[0]["kind"], "import")
        self.assertEqual(b["available_resources"], {"Plastic": 5.0})
        # storage can't take what others import
        s2 = {**src, "to_storage": [{"item": "Plastic", "rate": 30}]}
        cut = factories.hold_claims("src", s2)
        self.assertEqual(s2["to_storage"][0]["rate"], 15.0)

    def test_nodes_mined_once(self):
        a, b = [k for k, v in supply.map_nodes().items() if v["r"] == "Coal"][:2]
        self.save("x", resource_nodes=[{"resource": "Coal", "extractor": "Miner", "nodes": [a]}])
        y = {"name": "y", "resource_nodes": [{"resource": "Coal", "extractor": "Miner", "nodes": [a, b]}]}
        cut = factories.hold_claims("y", y)
        self.assertEqual(y["resource_nodes"][0]["nodes"], [b])
        self.assertEqual([c["kind"] for c in cut], ["node"])

    def test_owed_and_reuse(self):
        src = self.save("src", resource_nodes=[], max_produce={"Rubber": 15}, must_produce={"Fuel": 5},
                        to_storage=[{"item": "Plastic", "rate": 10}])
        self.save("a", from_factories=[{"item": "Plastic", "factory": "src", "rate": 25},
                                       {"item": "Rubber", "factory": "src", "rate": 30},
                                       {"item": "Fuel", "factory": "src", "rate": 2}])
        claims = trade.all_claims(store.factories())
        owed = trade.owed_by("src", claims, plans.build_scenario(src))
        # an exact amount stays exact; an at-most caps what's owed
        self.assertEqual(owed, {"Plastic": 35.0, "Rubber": 15.0})
        ok = {"result": {"sink_nodes": {"Plastic": 40, "Rubber": 15}}, "owed": {"Plastic": 35.0}}
        self.assertTrue(trade.still_serves(ok, owed, {}))                 # solved owing less, makes enough
        self.assertFalse(trade.still_serves({**ok, "owed": {"Plastic": 50.0}}, owed, {}))   # solved owing more
        self.assertFalse(trade.still_serves({"result": {"sink_nodes": {"Plastic": 20}}}, owed, {}))

    def test_owed_from_supply_comes_off_it(self):
        # sending on raw ore: less ore for itself, not ore it must "make"
        s = plans.build_scenario({"name": "m", "available_resources": {"Iron_Ore": 300, "Water": 100},
                                    "unlimited_resources": ["Water"], "objective": {"Iron_Plate": 1}})
        run = trade.with_owed(s, {"Iron_Ore": 120.0, "Water": 50.0, "Iron_Rod": 5.0})
        self.assertEqual(run.available_resources["Iron_Ore"], 180.0)
        self.assertEqual(run.available_resources["Water"], 100)          # unlimited stays so
        self.assertEqual(run.min_produce, {"Iron_Rod": 5.0})
        plan = {"flows": [{"inputs": {"Iron_Ore": 200}, "outputs": {"Iron_Ingot": 200}}]}
        self.assertEqual(trade.falls_short(plan, {"Iron_Ore": 120.0}, {"Iron_Ore": 300}), {"Iron_Ore": 20.0})


class Spare(_Temp):
    def test_unused_node_supply_can_be_taken_nearby(self):
        ids = [k for k, v in supply.map_nodes().items() if v["r"] == "Iron_Ore" and not v.get("w")][:2]
        src = self.save("src", resource_nodes=[{"resource": "Iron_Ore", "extractor": "fixed", "rate": 300},
                                               {"resource": "Water", "extractor": "fixed", "rate": 500}],
                        unlimited_resources=["Water"], objective={"Iron_Ingot": 1}, max_produce={"Iron_Ingot": 100})
        plan = {"flows": [{"machine": "Smelter", "inputs": {"Iron_Ore": 100.0}, "outputs": {"Iron_Ingot": 100.0}}],
                "sink_nodes": {"Iron_Ingot": 100.0}, "status": "Optimal"}
        self.plan("src", plan, src)
        out = factories.outputs()
        f = next(x for x in out["factories"] if x["key"] == "src")
        self.assertEqual(f["spare"], {"Iron_Ore": 200.0})            # water is unlimited: not spare
        self.assertEqual(f["made"]["Iron_Ore"], 200.0)
        # a factory nearby takes it — no more than is spare
        b = {"name": "b", "resource_nodes": [], "from_factories": [{"item": "Iron_Ore", "factory": "src", "rate": 250}]}
        cut = factories.hold_claims("b", b)
        self.assertEqual(b["from_factories"][0]["rate"], 200.0)
        self.assertEqual(cut[0]["kind"], "import")
        self.save("b", **{k: v for k, v in b.items() if k != "name"})
        # the source's plan still stands: it uses 100 of the 300 and sends 200 on
        _, res = plans.of_factory("src")
        self.assertIsNotNone(res)
        self.assertEqual(trade.owed_by("src", trade.all_claims(store.factories()), plans.build_scenario(src)),
                         {"Iron_Ore": 200.0})
        # where a factory is: the middle of its nodes
        w = self.save("w", resource_nodes=[{"resource": "Iron_Ore", "extractor": "Miner", "nodes": ids}])
        known = supply.map_nodes()
        self.assertEqual(factories.where(w), [round((known[ids[0]]["x"] + known[ids[1]]["x"]) / 2),
                                           round((known[ids[0]]["y"] + known[ids[1]]["y"]) / 2)])
        self.assertIsNone(factories.where(src))


class Chain(_Temp):
    def test_sources_first(self):
        self.save("c", from_factories=[{"item": "X", "factory": "b", "rate": 1}])
        self.save("b", from_factories=[{"item": "X", "factory": "a", "rate": 1}])
        self.save("a")
        self.save("other")
        saved = store.factories()
        self.assertEqual(chain.in_order(saved, ["a"]), ["a", "b", "c"])
        self.assertEqual(chain.in_order(saved, ["b"]), ["b", "c"])

    def test_a_run_is_numbered_and_joined(self):
        # each run has its number, so the page knows the one it asked for even when it's
        # over before it looks; what's asked for meanwhile joins it, sources still first
        self.save("a")
        self.save("b", from_factories=[{"item": "X", "factory": "a", "rate": 1}])
        self.save("c", from_factories=[{"item": "X", "factory": "b", "rate": 1}])
        at, go, solved = threading.Event(), threading.Event(), []

        def solve(key, step):
            solved.append(key)
            at.set()
            go.wait(10)
            step["status"] = "Optimal"
        real, chain._solve = chain._solve, solve
        try:
            was = chain.status()["run"]
            self.assertEqual(chain.start(["b"]), {"todo": ["b", "c"], "run": was + 1})
            at.wait(10)
            self.assertEqual(chain.start(["a"]), {"todo": ["a", "b", "c"], "run": was + 1})    # b is being solved: again, after a
            go.set()
            for _ in range(200):
                if not chain.status()["running"]:
                    break
                time.sleep(0.01)
        finally:
            chain._solve = real
        self.assertEqual(solved, ["b", "a", "b", "c"])
        st = chain.status()
        self.assertEqual((st["run"], st["running"], [s["status"] for s in st["steps"]]), (was + 1, False, ["Optimal"] * 4))
        self.assertEqual(chain.start(["none"]), {"todo": [], "run": was + 1})                 # nothing to do: no new run

    def test_apply_network(self):
        self.save("src", resource_nodes=[])
        self.save("dst", resource_nodes=[{"resource": "Plastic", "extractor": "fixed", "rate": 99},
                                         {"resource": "Coal", "extractor": "fixed", "rate": 50}],
                  from_factories=[{"item": "Rubber", "factory": "src", "rate": 9},
                                  {"item": "Wire", "factory": "elsewhere", "rate": 3}])
        before = board.apply_network([{"from": "src", "to": "dst", "item": "Plastic", "rate": 40}],
                                     {"dst": ["Alt_Recycled_Rubber"]})
        self.assertEqual(list(before), ["dst"])                                       # changed: and the version to undo to
        d = yaml.safe_load((self.dir / "dst.yaml").read_text())
        self.assertEqual(d["from_factories"], [{"item": "Wire", "factory": "elsewhere", "rate": 3},
                                               {"item": "Plastic", "factory": "src", "rate": 40}])
        self.assertEqual([n["resource"] for n in d["resource_nodes"]], ["Coal"])     # the typed Plastic went
        self.assertEqual(d["alternate_recipes_enabled"], ["Alt_Recycled_Rubber"])
        self.assertEqual(len(history.versions("dst")), 1)                             # the old one is kept
        kept = yaml.safe_load((files.HISTORY / "dst" / f"{before['dst']}.yaml").read_text())
        self.assertEqual(kept["from_factories"][0]["item"], "Rubber")                # it is the one from before


class Files(_Temp):
    def test_read_again_only_when_it_changes(self):
        self.save("a", objective={"Plastic": 1})
        store.read("a")["objective"]["Rubber"] = 2                   # a copy: what's kept isn't changed
        self.assertEqual(store.read("a")["objective"], {"Plastic": 1})
        store.write("a", {"name": "a", "objective": {"Plastic": 2}})
        self.assertEqual(store.read("a")["objective"], {"Plastic": 2})
        (self.dir / "a.yaml").write_text("name: by hand, in an editor\n")
        self.assertEqual(store.read("a"), {"name": "by hand, in an editor"})

    def test_a_save_waits_for_a_file_that_is_held(self):
        # Windows, while a virus scanner or another request has it open
        real, tries = os.replace, []

        def held(*a):
            tries.append(a)
            if len(tries) < 3:
                raise PermissionError("in use")
            real(*a)
        os.replace = held
        try:
            store.write("a", {"name": "a"})
            self.assertEqual((store.read("a"), len(tries)), ({"name": "a"}, 3))
            os.replace = lambda *a: (_ for _ in ()).throw(PermissionError("in use"))
            with self.assertRaises(PermissionError):                 # held for good: said so, and nothing left behind
                store.write("a", {"name": "b"})
        finally:
            os.replace = real
        self.assertEqual((store.read("a"), sorted(p.name for p in self.dir.glob("*a*"))), ({"name": "a"}, [".data", "a.yaml"]))


class FloorLayout(_Temp):
    def test_the_layout_is_kept_to_what_it_is(self):
        out = clean.scenario({"name": "f", "floor_layout": {
            "floors": [{"w": 0, "d": 500}, "x", {"w": "6"}],
            "blocks": [{"line": "Iron_Plate", "floor": 9, "x": 3.6, "y": -2, "count": 0, "rot": 7, "cols": 3},
                       {"line": 5}, {"line": "Iron_Rod", "x": "a"}]}})
        fl = out["floor_layout"]
        self.assertEqual(fl["floors"], [{"w": 1, "d": 60}, {"w": 6, "d": 12}])
        self.assertEqual(fl["blocks"][0], {"id": 1, "line": "Iron_Plate", "floor": 1, "x": 4, "y": -2, "count": 1, "cols": 3, "rot": 3})
        self.assertEqual([b["line"] for b in fl["blocks"]], ["Iron_Plate", "Iron_Rod"])
        self.assertIsNone(clean.scenario({"name": "f", "floor_layout": "junk"})["floor_layout"])
        # what the layout takes besides the machines: whole items, nothing else kept
        fl = clean.scenario({"name": "f", "floor_layout": {"floors": [{"w": 4, "d": 4}], "blocks": [],
            "parts": {"materials": {"Iron_Plate": 12.2, "Concrete": 0, "x": "y"}, "mw": 3.14159, "junk": 1}}})["floor_layout"]
        self.assertEqual(fl["parts"], {"materials": {"Iron_Plate": 13}, "mw": 3.1})
        # where it's built isn't what it makes: the plan's signature doesn't change
        a = solver.Scenario(name="f", objective={"Iron_Plate": 1})
        self.assertEqual(plans.signature(a), plans.signature(a))
        self.assertNotIn("floor_layout", solver.Scenario.__dataclass_fields__)


class SaveSites(_Temp):
    def test_factories_from_a_save(self):
        # the save's nodes no factory has, grouped by where they are; its machines
        # nearby say what each site makes — the ends of its lines are its goals
        known = supply.map_nodes()
        iron = [n for n in known.values() if n["r"] == "Iron_Ore" and not n.get("w")][:1]
        near = sorted((n for n in known.values() if n["r"] in ("Iron_Ore", "Limestone") and not n.get("w") and n["id"] != iron[0]["id"]),
                      key=lambda n: (n["x"] - iron[0]["x"]) ** 2 + (n["y"] - iron[0]["y"]) ** 2)[:1]
        far = max((n for n in known.values() if n["r"] == "Crude_Oil" and not n.get("w")),
                  key=lambda n: (n["x"] - iron[0]["x"]) ** 2 + (n["y"] - iron[0]["y"]) ** 2)
        x, y = iron[0]["x"], iron[0]["y"]
        files.SAVE_NODES.parent.mkdir(parents=True, exist_ok=True)
        files.SAVE_NODES.write_text(json.dumps({"file": "w.sav", "nodes": [iron[0]["id"], near[0]["id"], far["id"]],
            "machines": [["Smelter", "Iron_Ingot", x + 20, y], ["Constructor", "Iron_Plate", x + 30, y], ["Constructor", "Iron_Rod", x + 40, y]]}))
        sites = savefile.sites()
        self.assertEqual(len(sites), 2 if math.hypot(near[0]["x"] - x, near[0]["y"] - y) <= savefile.SITE_GAP else 3)
        first = sites[0] if sites[0]["machines"] else next(s for s in sites if s["machines"])
        self.assertEqual(first["machines"], 3)
        self.assertEqual(first["goals"], {"Iron_Plate": 1, "Iron_Rod": 1})          # ingots are used there: not a goal
        self.assertEqual(first["name"], "Iron Plate site")
        oil = next(s for s in sites if "Crude_Oil" in s["resources"])
        self.assertEqual(oil["scenario"]["resource_nodes"][0]["extractor"], "Oil_Extractor")
        # a node a factory already mines is in no site
        self.save("mine", resource_nodes=[{"resource": "Crude_Oil", "extractor": "Oil_Extractor", "nodes": [far["id"]]}])
        self.assertFalse(any("Crude_Oil" in s["resources"] for s in savefile.sites()))
        # made: saved as a factory with its nodes and goals
        first_key = first["key"]
        data = clean.scenario(first["scenario"])
        self.assertEqual(data["objective"], {"Iron_Plate": 1, "Iron_Rod": 1})
        self.assertTrue(first_key.startswith("iron_plate_site"))


class History(_Temp):
    def test_saved_by_itself_keeps_one_version_per_spell_of_work(self):
        d = self.save("w", objective={"Plastic": 1})
        self.assertEqual(history.keep("w", {**d, "notes": "a"}, auto=True), "")     # moments after the last save
        p = self.dir / "w.yaml"
        os.utime(p, (time.time() - 2 * history.GAP,) * 2)                         # back after a break
        self.assertNotEqual(history.keep("w", {**d, "notes": "b"}, auto=True), "")
        self.assertNotEqual(history.keep("w", {**d, "notes": "c"}), "")           # Ctrl+S: always

    def test_keeps_confirmed_and_latest_changes(self):
        d = self.save("h", objective={"Plastic": 1}, from_factories=[{"item": "Fuel", "factory": "oil", "rate": 10}])
        self.assertEqual(history.keep("h", dict(d)), "")            # unchanged: nothing kept
        first = history.keep("h", {**d, "objective": {"Plastic": 2}})
        self.assertTrue(first)
        history.confirm("h", first, True)
        for i in range(8):
            history.keep("h", {**d, "notes": str(i)})
            self.save("h", **{**d, "notes": str(i)})
        ids = [v["id"] for v in history.versions("h")]
        self.assertEqual(len(ids), 6)                                       # 5 latest + the confirmed one
        self.assertIn(first, ids)
        history.confirm("h", "current", True)
        self.assertEqual(sum(v["confirmed"] for v in history.versions("h")), 2)
        for _ in range(3):
            history.confirm("h", ids[1 + _], True)
        with self.assertRaises(BadRequest):                        # 5 at most
            history.confirm("h", ids[-2], True)
        history.confirm("h", first, False)
        self.assertNotIn(first, [v["id"] for v in history.versions("h") if v["confirmed"]])

    def test_says_what_restoring_changes(self):
        cur = {"name": "a", "objective": {"Plastic": 1}, "alternate_recipes_enabled": ["Alt_Recycled_Rubber"],
               "from_factories": [{"item": "Fuel", "factory": "oil", "rate": 25}],
               "resource_nodes": [{"resource": "Coal", "extractor": "fixed", "rate": 60}], "max_power_mw": 300}
        old = {"name": "a", "objective": {"Plastic": 1, "Rubber": 2}, "alternate_recipes_enabled": [],
               "from_factories": [{"item": "Fuel", "factory": "oil", "rate": 40}],
               "resource_nodes": [{"resource": "Coal", "extractor": "fixed", "rate": 120}]}
        self.assertEqual(history.diff(cur, old), [
            "+ goal Rubber 2", "supply Coal: 60 → 120/min", "Fuel from oil: 25 → 40/min",
            "− Alt Recycled Rubber", "power cap: 300 → —"])
        self.assertEqual(history.diff(cur, cur), [])


class Grid(_Temp):
    def test_short_grid_names_whose_draw_rose(self):
        flows = lambda mw: {"flows": [{"machine": "Smelter", "power_mw": mw, "inputs": {}, "outputs": {}}]}
        a = self.save("a", resource_nodes=[], objective={"Iron_Ingot": 1})
        self.plan("a", flows(100.0), a)
        p = self.save("p", resource_nodes=[], objective={"Power": 1})
        self.plan("p", flows(-150.0), p)
        g = board.grid_status()
        self.assertEqual((g["spare"], g["rose"]), (50.0, []))
        a = self.save("a", resource_nodes=[], objective={"Iron_Ingot": 2})   # changed and re-solved: draws more
        self.plan("a", flows(400.0), a)
        g = board.grid_status()
        self.assertEqual(g["spare"], -250.0)
        self.assertEqual(g["rose"], [{"key": "a", "name": "a", "was": 100.0, "now": 400.0}])


class Backup(_Temp):
    def test_round_trip(self):
        import zipfile
        a = self.save("a", objective={"Plastic": 1})
        history.keep("a", {**a, "notes": "x"})
        store.save_board({"positions": {"a": {"x": 1, "y": 2}}, "routes": [], "geysers": []})
        (files.DATA / "map_image.png").write_bytes(b"png")
        made = backup.make()
        self.assertEqual([b["file"] for b in backup.made()], [made.name])
        # things change, then the backup goes back
        self.save("b")
        (self.dir / "a.yaml").unlink()
        was = supply.load_progress()
        supply.save_progress({"machines": ["Smelter"]})
        out = backup.restore(made.read_bytes())
        self.assertEqual(out["factories"], 1)
        self.assertEqual(sorted(p.stem for p in self.dir.glob("*.yaml")), ["a"])
        self.assertEqual(len(history.versions("a")), 1)
        self.assertEqual(store.load_board()["positions"], {"a": {"x": 1.0, "y": 2.0}})
        self.assertEqual(supply.load_progress(), was)
        self.assertEqual((files.DATA / "map_image.png").read_bytes(), b"png")
        self.assertTrue((files.BACKUPS / out["before"]).exists())          # what was there is kept too
        # anything else in a zip is refused
        for names in (["../evil.yaml"], ["scenarios/../../x.yaml"], ["solver.py"], []):
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w") as z:
                for n in names:
                    z.writestr(n, "x")
            with self.assertRaises(BadRequest):
                backup.restore(buf.getvalue())
        with self.assertRaises(BadRequest):
            backup.restore(b"not a zip")
        self.assertEqual(sorted(p.stem for p in self.dir.glob("*.yaml")), ["a"])


class Save(unittest.TestCase):
    def test_reads_extractor_nodes(self):
        body = (b"\x00" * 50 + b"mExtractableResource\x00ObjectProperty\x00\x10Persistent_Level\x00"
                b"Persistent_Level:PersistentLevel.BP_ResourceNode123\x00" + b"\x00" * 20
                + b"mExtractableResource\x00..Persistent_Level:PersistentLevel.BP_FrackingSatellite7\x00")
        chunk = zlib.compress(body)
        raw = b"HEADER" * 10 + struct.pack("<I", 0x9E2A83C1) + b"\x00" * 44 + chunk
        self.assertEqual(supply.read(raw)["nodes"], ["FrackingSatellite7", "ResourceNode123"])
        with self.assertRaises(ValueError):
            supply.read(b"not a save")

    def test_reads_unlocks(self):
        def fstr(t):
            b = t.encode() + b"\x00"
            return struct.pack("<i", len(b)) + b
        names = ["Recipe_MinerMk1", "Recipe_MinerMk2", "Recipe_ConveyorBeltMk4", "Recipe_ConstructorMk1",
                 "Recipe_SmelterMk1", "Recipe_Alternate_EnrichedCoal"]   # Compacted Coal, to the game
        arr = b"".join(struct.pack("<i", 0) + fstr(f"/Game/FactoryGame/Recipes/X/{n}.{n}_C") for n in names)
        body = (b"mAvailableRecipes\x00\x0e\x00\x00\x00ArrayProperty\x00" + b"\x00" * 12
                + struct.pack("<i", len(names)) + arr + b"\x00" * 16)
        raw = struct.pack("<I", 0x9E2A83C1) + b"\x00" * 44 + zlib.compress(body)
        got = supply.read(raw)
        self.assertEqual(got["recipes"], names)
        u = supply.unlocks(got["recipes"])
        # the game calls the Foundry's recipe Recipe_SmelterMk1
        self.assertEqual(u, {"alts": ["Alt_Compacted_Coal"], "machines": ["Constructor", "Foundry"],
                             "miner": "Mk2", "belt": "Mk4", "pipe": None,
                             # the milestones those come from: the Foundry's Tier 3, the Constructor's HUB upgrade
                             "schematics": ["Schematic_3-4", "Schematic_Tutorial2"]})

    def test_reads_machines_and_storage(self):
        def fstr(t):
            b = t.encode() + b"\x00"
            return struct.pack("<i", len(b)) + b
        F = "/Game/FactoryGame/Buildable/Factory/"
        smelter, box = "Persistent_Level:PersistentLevel.Build_SmelterMk1_C_1", "Persistent_Level:PersistentLevel.Build_StorageContainerMk1_C_2"
        def actor(cls, name, x, y, z=0, q=(0, 0, 0, 1)):
            return (struct.pack("<i", 1) + fstr(cls) + fstr("Persistent_Level") + fstr(name) + struct.pack("<I", 0)
                    + struct.pack("<i", 1) + struct.pack("<10f", *q, x * 100, y * 100, z * 100, 1, 1, 1) + struct.pack("<i", 0))
        # a smelter 12 m up, turned a quarter (a quaternion about z)
        heads = [actor(F + "SmelterMk1/Build_SmelterMk1.Build_SmelterMk1_C", smelter, 120, -40, 12, (0, 0, math.sin(math.pi / 4), math.cos(math.pi / 4))),
                 actor(F + "StorageContainerMk1/Build_StorageContainerMk1.Build_StorageContainerMk1_C", box, 0, 0),
                 struct.pack("<i", 0) + fstr("/Script/FactoryGame.FGInventoryComponent") + fstr("Persistent_Level")
                 + fstr(box + ".StorageInventory") + struct.pack("<I", 0) + fstr(box),
                 actor(F + "CA_Splitter/Build_ConveyorAttachmentSplitter.Build_ConveyorAttachmentSplitter_C",
                       "Persistent_Level:PersistentLevel.Build_ConveyorAttachmentSplitter_C_3", 125, -40)]
        stack = (b"/Game/FactoryGame/Resource/Parts/IronPlate/Desc_IronPlate.Desc_IronPlate_C\x00" + b"\x00" * 4
                 + b"\x09\x00\x00\x00NumItems\x00\x0c\x00\x00\x00IntProperty\x00" + b"\x04\x00\x00\x00" + b"\x00" * 5
                 + struct.pack("<i", 250))
        bodies = [b"\x00" * 8 + b"mCurrentRecipe\x00" + b"\x00" * 12 + b"/Game/FactoryGame/Recipes/Smelter/Recipe_IngotIron.Recipe_IngotIron_C\x00",
                  b"\x00" * 16, b"mInventoryStacks\x00" + stack + stack, b"\x00" * 16]
        toc = struct.pack("<i", 4) + b"".join(heads)
        data = struct.pack("<i", 4) + b"".join(struct.pack("<iii", 46, 0, len(x)) + x for x in bodies)
        level = (struct.pack("<ii", len(toc), 0) + toc + struct.pack("<ii", len(data), 0) + data)
        raw = struct.pack("<I", 0x9E2A83C1) + b"\x00" * 44 + zlib.compress(b"\x00" * 30 + level + b"\x00" * 30)
        got = supply.read(raw)
        self.assertEqual(got["machines"], [{"c": "Build_SmelterMk1", "r": "Recipe_IngotIron", "x": 120.0, "y": -40.0, "z": 12.0, "yaw": 90.0}])
        self.assertEqual(got["stock"], {"Desc_IronPlate": 500})
        self.assertEqual(got["logistics"], [{"c": "Conveyor_Splitter", "x": 125.0, "y": -40.0}])   # a part the floor plan counts
        self.assertEqual(supply.recipe_keys()["Recipe_IngotIron"], "Iron_Ingot")
        self.assertEqual(supply.item_key("Desc_IronPlateReinforced", ALL_ITEMS), "Reinforced_Iron_Plate")
        self.assertEqual(supply.item_key("Desc_IronPlate", ALL_ITEMS), "Iron_Plate")
        self.assertEqual(supply.item_key("Desc_HighSpeedConnector", ALL_ITEMS), "High_Speed_Connector")


class BuildProgress(_Temp):
    def test_machines_count_toward_the_nearest_factory(self):
        iron = [k for k, v in supply.map_nodes().items() if v["r"] == "Iron_Ore" and not v.get("w")]
        a, b = supply.map_nodes()[iron[0]], None
        far = next(k for k in iron if abs(supply.map_nodes()[k]["x"] - a["x"]) > 1500)
        b = supply.map_nodes()[far]
        for key, node in (("west", iron[0]), ("east", far)):
            _solved(self, key, resource_nodes=[{"resource": "Iron_Ore", "extractor": "Miner", "nodes": [node]}],
                    objective={"Iron_Ingot": 1})
        need = plans.of_factory("west")[1]["flows"][0]["machines_final"]
        # all the smelters stand by the west factory's node, and its miner is placed; one more by the east
        machines = [["Smelter", "Iron_Ingot", a["x"] + 20, a["y"]] for _ in range(need + 1)]
        machines.append({"m": "Smelter", "r": "Iron_Ingot", "x": b["x"], "y": b["y"] + 10})   # a row as saved before
        files.SAVE_NODES.write_text(json.dumps({"file": "x.sav", "nodes": [iron[0]], "machines": machines,
                                                      "stock": {"Iron_Rod": 5}}))
        p = savefile.build_progress()
        west, east = p["factories"]["west"], p["factories"]["east"]
        self.assertEqual(west["lines"]["Iron_Ingot"], [need, need])
        self.assertEqual(west["machines_left"], {})
        self.assertEqual(west["extractors_left"], {})
        # the spare one by the west goes to the east, past its own: 2 of them
        self.assertEqual(east["lines"]["Iron_Ingot"][1], 2)
        self.assertEqual(east["machines_left"]["Smelter"], plans.of_factory("east")[1]["flows"][0]["machines_final"] - 2)
        self.assertEqual(sum(east["extractors_left"].values()), 1)       # its node isn't mined
        self.assertGreater(east["materials_left"]["Iron_Rod"], 0)
        self.assertEqual(p["stock"], {"Iron_Rod": 5})
        self.assertEqual(p["spare"], 0)
        files.SAVE_NODES.write_text(json.dumps({"nodes": []}))      # a save from before: nothing to say
        self.assertFalse(savefile.build_progress()["read"])

    def test_where_a_factorys_machines_stand(self):
        # for its floor plan: each of its machines in the save, where it stands, how high, which way it faces
        iron = [k for k, v in supply.map_nodes().items() if v["r"] == "Iron_Ore" and not v.get("w")]
        a = supply.map_nodes()[iron[0]]
        _solved(self, "west", resource_nodes=[{"resource": "Iron_Ore", "extractor": "Miner", "nodes": [iron[0]]}],
                objective={"Iron_Ingot": 1})
        files.SAVE_NODES.write_text(json.dumps({"file": "x.sav", "nodes": [iron[0]],
            "machines": [["Smelter", "Iron_Ingot", a["x"] + 20, a["y"], 4.0, 90.0], ["Smelter", "Iron_Ingot", a["x"] + 26, a["y"], 4.0, 90.0],
                         ["Smelter", "Iron_Ingot", a["x"] + 20, a["y"], 20.0, 0.0]]}))
        ms = savefile.build_progress("west")["factories"]["west"]["machines_at"]
        self.assertEqual(sorted((m["z"], m["yaw"]) for m in ms), [(4.0, 90.0), (4.0, 90.0), (20.0, 0.0)])
        self.assertTrue(all(m["line"] == "Iron_Ingot" and m["m"] == "Smelter" for m in ms))
        self.assertNotIn("machines_at", savefile.build_progress()["factories"]["west"])     # only when asked
        # a read from before heights were kept: said so, so it's read again
        files.SAVE_NODES.write_text(json.dumps({"file": "x.sav", "nodes": [], "machines": [["Smelter", "Iron_Ingot", a["x"] + 20, a["y"]]]}))
        self.assertIsNone(savefile.build_progress("west")["factories"]["west"]["machines_at"][0]["z"])

    def test_the_floor_plans_parts_count_too(self):
        # splitters by its machines count for it, one far off doesn't; belts count as you tick them
        iron = [k for k, v in supply.map_nodes().items() if v["r"] == "Iron_Ore" and not v.get("w")]
        a = supply.map_nodes()[iron[0]]
        _solved(self, "west", resource_nodes=[{"resource": "Iron_Ore", "extractor": "Miner", "nodes": [iron[0]]}],
                objective={"Iron_Ingot": 1})
        d = yaml.safe_load((self.dir / "west.yaml").read_text())
        d["floor_layout"] = {"floors": [{"w": 4, "d": 4}], "blocks": [], "done": {"belt:Mk1": True},
                             "parts": {"materials": {}, "rows": {"Conveyor_Splitter": {"n": 5, "cost": {"Iron_Plate": 2, "Cable": 2}},
                                                                 "belt:Mk1": {"n": 100, "cost": {"Iron_Plate": 0.5}}}}}
        (self.dir / "west.yaml").write_text(yaml.safe_dump(d))
        files.SAVE_NODES.write_text(json.dumps({"file": "x.sav", "nodes": [iron[0]],
            "machines": [["Smelter", "Iron_Ingot", a["x"] + 20, a["y"]]],
            "logistics": [["Conveyor_Splitter", a["x"] + 25, a["y"]], ["Conveyor_Splitter", a["x"] + 30, a["y"] + 5],
                          ["Conveyor_Splitter", a["x"] + 2000, a["y"]]]}))
        west = savefile.build_progress()["factories"]["west"]
        self.assertEqual(west["parts"], {"Conveyor_Splitter": [5, 2], "belt:Mk1": [100, 100]})
        self.assertEqual(west["parts_got"], {"Conveyor_Splitter": 2})
        smelter = (MACHINE_META["Smelter"]["build_cost"]).get("Cable", 0) * (west["machines_left"].get("Smelter", 0))
        self.assertEqual(west["materials_left"].get("Cable", 0), smelter + 6)          # 3 splitters still to build

    def test_costs_from_the_games_own_file(self):
        # the game's Docs (UTF-16): building recipes, belt speeds, a pump's head lift
        docs = [{"NativeClass": "/Script/CoreUObject.Class'/Script/FactoryGame.FGRecipe'", "Classes": [
                    {"ClassName": "Recipe_ConveyorBeltMk1_C", "mIngredients": "((ItemClass=\"/Script/Engine.BlueprintGeneratedClass'/Game/FactoryGame/Resource/Parts/IronPlate/Desc_IronPlate.Desc_IronPlate_C'\",Amount=3))"},
                    {"ClassName": "Recipe_ConveyorAttachmentSplitter_C", "mIngredients": "((ItemClass=\"/x/Desc_IronPlate.Desc_IronPlate_C'\",Amount=4),(ItemClass=\"/x/Desc_Cable.Desc_Cable_C'\",Amount=1))"},
                    {"ClassName": "Recipe_IngotIron_C", "mIngredients": "((ItemClass=\"/x/Desc_OreIron.Desc_OreIron_C'\",Amount=1))"}]},
                {"NativeClass": "x", "Classes": [{"ClassName": "Build_ConveyorBeltMk1_C", "mSpeed": "120.000000"},
                                                 {"ClassName": "Build_PipelinePumpMk2_C", "mDesignHeadLift": "5000.000000"}]}]
        raw = json.dumps(docs).encode("utf-16")
        got = supply.logistics_from(raw, ALL_ITEMS)
        self.assertEqual(got["belt_per_m"], {"Mk1": {"Iron_Plate": 1.5}})
        self.assertEqual(got["parts"]["Conveyor_Splitter"], {"cost": {"Iron_Plate": 4, "Cable": 1}})
        self.assertEqual(got["parts"]["Pipeline_Pump_Mk2"], {"head_m": 50.0})
        self.assertEqual(got["belt_speed_mps"], {"Mk1": 1.2})
        with self.assertRaises(ValueError):
            supply.logistics_from(b"not json", ALL_ITEMS)
        # kept as yours, over the game data's
        files.LOGISTICS.parent.mkdir(parents=True, exist_ok=True)
        files.LOGISTICS.write_text(json.dumps({**got, "_file": "en-US.json"}))
        mine = game.logistics()
        self.assertEqual(mine["belt_per_m"]["Mk1"], {"Iron_Plate": 1.5})
        self.assertEqual(mine["belt_per_m"]["Mk3"], network.LOGISTICS["belt_per_m"]["Mk3"])
        self.assertEqual(mine["parts"]["Pipeline_Pump_Mk2"]["head_m"], 50.0)
        self.assertEqual(mine["parts"]["Pipeline_Pump_Mk2"]["cost"], network.LOGISTICS["parts"]["Pipeline_Pump_Mk2"]["cost"])
        self.assertEqual(mine["from_game"], "en-US.json")


# ── The Blackboard's data: cards, flows, power, the build list, planning a network ──
def _solved(t, key, **data):
    """Save a factory and cache a real plan for it, as solving it would."""
    d = t.save(key, **data)
    s = plans.build_scenario(d)
    r = solver.solve(s, ALL_RECIPES, MACHINE_META)
    res = solver.result_to_dict(r, s, MACHINE_META)
    sig = plans.signature(s, [])
    plans.keep(clean.key_of(d["name"]), sig, sig, [], res)
    return d, res


MACHINES = ["Smelter", "Constructor", "Assembler", "Coal_Generator"]


class Cards(_Temp):
    def setUp(self):
        super().setUp()
        supply.save_progress({"machines": MACHINES})
        # iron makes plates and rods; frames (no iron ore) builds reinforced plates
        # from iron's plates and rods; the depot stores rods
        _solved(self, "iron", resource_nodes=[{"resource": "Iron_Ore", "extractor": "fixed", "rate": 240}],
                objective={"Iron_Plate": 1}, must_produce={"Iron_Rod": 15},
                to_storage=[{"item": "Iron_Rod", "rate": 10}])
        _solved(self, "wires", resource_nodes=[{"resource": "Copper_Ore", "extractor": "fixed", "rate": 120}],
                from_factories=[{"item": "Iron_Plate", "factory": "iron", "rate": 30},
                                {"item": "Iron_Rod", "factory": "iron", "rate": 5}],
                objective={"Reinforced_Iron_Plate": 1})

    def test_cards(self):
        cards = {c["key"]: c for c in board.cards()}
        self.assertEqual(set(cards), {"iron", "wires"})
        iron, wires = cards["iron"], cards["wires"]
        self.assertTrue(iron["solved"] and wires["solved"])
        self.assertGreater(iron["exports"]["Iron_Plate"], 30)
        # who takes what from iron, storage included
        self.assertEqual(iron["taken_by"]["Iron_Plate"], {"wires": 30.0})
        self.assertEqual(iron["taken_by"]["Iron_Rod"], {"wires": 5.0, trade.STORAGE: 10.0})
        self.assertEqual(iron["storage"], {"Iron_Rod": 10.0})
        # what wires imports, and from where (the flows the bands draw)
        self.assertEqual(sorted((s["item"], s["factory"], s["rate"]) for s in wires["sources"]),
                         [("Iron_Plate", "iron", 30), ("Iron_Rod", "iron", 5)])
        # the card shows what its plan draws: all 5 rods (they cap its screws), so
        # only the plates those screws can go with — at most the 30 it takes
        self.assertAlmostEqual(wires["imports"]["Iron_Rod"], 5.0, places=3)
        self.assertLessEqual(wires["imports"]["Iron_Plate"], 30.0 + 1e-6)
        # power: machines draw, nothing generates
        p = iron["power"]
        self.assertGreater(p["machines"], 0)
        self.assertEqual(p["generators"], 0)

    def test_import_past_free_comes_out_of_storage(self):
        # iron makes 15 rods: 5 to wires, 10 stored — none free. Importing 8 more
        # takes them out of iron's storage, and iron is saved so
        data = {"name": "frames", "from_factories": [{"item": "Iron_Rod", "factory": "iron", "rate": 8}]}
        moved = factories.draw_storage("frames", data)
        self.assertEqual([(m["item"], m["factory"], m["rate"]) for m in moved], [("Iron_Rod", "iron", 8)])
        iron = yaml.safe_load((self.dir / "iron.yaml").read_text())
        self.assertEqual(iron["to_storage"], [{"item": "Iron_Rod", "rate": 2}])
        self.assertEqual(factories.hold_claims("frames", data), [])        # it fits now: nothing cut
        self.assertEqual(data["from_factories"][0]["rate"], 8)
        # no more than is stored: the rest is cut as before
        data = {"name": "more", "from_factories": [{"item": "Iron_Rod", "factory": "iron", "rate": 5}]}
        self.save("frames", **{"from_factories": [{"item": "Iron_Rod", "factory": "iron", "rate": 8}]})
        self.assertEqual(factories.draw_storage("more", data)[0]["rate"], 2)
        self.assertEqual(factories.hold_claims("more", data)[0]["rate"], 2)

    def test_owed_rod_is_made(self):
        # iron must keep making the rods others take and it stores (15 exact covers 15 owed)
        _, res = plans.of_factory("iron")
        self.assertGreaterEqual(res["sink_nodes"]["Iron_Rod"], 15 - 1e-6)

    def test_build_list(self):
        rows = {r["key"]: r for r in board.build_list()["factories"]}
        self.assertGreater(rows["iron"]["machines"].get("Smelter", 0), 0)
        self.assertGreater(rows["iron"]["materials"].get("Iron_Rod", 0), 0)   # constructors cost rods
        # its floor plan's belts, splitters, poles… count too, and it isn't solved again for them
        d = yaml.safe_load((self.dir / "iron.yaml").read_text())
        before = rows["iron"]["materials"]
        d["floor_layout"] = {"floors": [{"w": 4, "d": 4}], "blocks": [], "parts": {"materials": {"Iron_Plate": 40, "Concrete": 80}, "mw": 2}}
        (self.dir / "iron.yaml").write_text(yaml.safe_dump(d))
        after = {r["key"]: r for r in board.build_list()["factories"]}["iron"]
        self.assertTrue(after["solved"])
        self.assertEqual(after["materials"].get("Concrete", 0), before.get("Concrete", 0) + 80)
        self.assertEqual(after["materials"].get("Iron_Plate", 0), before.get("Iron_Plate", 0) + 40)

    def test_outputs_offer_what_is_left(self):
        o = factories.outputs()
        iron = next(f for f in o["factories"] if f["key"] == "iron")
        self.assertIn("Iron_Plate", iron["made"])
        self.assertNotIn("Power", iron["made"])
        self.assertEqual(o["alerts"], {})

    def test_network_counts_what_is_sent_once(self):
        # iron's plan makes 150 plates, 30 of them for frames: the network holds
        # 120 at iron and routes the 30 — not 150 and 30 more
        held = {s["key"]: s["held"] for s in board.network_sites(["iron", "wires"])}
        made = plans.of_factory("iron")[1]["sink_nodes"]["Iron_Plate"]
        self.assertAlmostEqual(held["iron"]["Iron_Plate"], made - 30, places=3)

    def test_routes_are_vehicles(self):
        # belts and pipes stay inside factories: an old belt route is a train now
        b = clean.board({"routes": [{"a": "iron", "b": "wires", "mode": "belt"},
                                            {"a": "iron", "b": "wires", "mode": "tractor", "trip_min": 6}]})
        self.assertEqual([r["mode"] for r in b["routes"]], ["train", "tractor"])
        # what 1/min keeps busy: a round trip's worth of loads
        plate = network.STACK.get("Iron_Plate", 100)
        for mode, stacks in (("train", 32), ("truck", 48), ("tractor", 25), ("drone", 9)):
            self.assertAlmostEqual(network._unit_cost("Iron_Plate", {"mode": mode, "trip_min": 6}), 6 / (stacks * plate))
        self.assertAlmostEqual(network._unit_cost("Water", {"mode": "train", "trip_min": 4}), 4 / 1600)
        self.assertIsNone(network._unit_cost("Water", {"mode": "tractor", "trip_min": 4}))

    def test_paths(self):
        # a line runs out and back; a loop goes round; any stop loads for any other
        line, loop = {"stops": ["a", "b", "c"]}, {"stops": ["a", "b", "c", "d"], "loop": True}
        self.assertEqual(network.legs(line), [("a", "b"), ("b", "c"), ("c", "b"), ("b", "a")])
        self.assertEqual(network.legs(loop), [("a", "b"), ("b", "c"), ("c", "d"), ("d", "a")])
        self.assertEqual(network._hops(line, "a", "c"), [0, 1])
        self.assertEqual(network._hops(line, "c", "a"), [2, 3])
        self.assertEqual(network._hops(line, "b", "a"), [3])
        self.assertEqual(network._hops(loop, "c", "b"), [2, 3, 0])     # C loads for B: round by D and A
        self.assertEqual(network._hops(loop, "d", "a"), [3])
        # cleaned: a plain {a, b} is a path of two; repeats and unknown stops go; a loop needs three
        self.assertEqual(clean.routes([{"a": "x", "b": "y"}, {"stops": ["x", "y", "x", "zz"], "loop": True, "mode": "drone"},
                                        {"stops": ["x"]}, "junk"], have={"x", "y"}),
                         [{"stops": ["x", "y"], "loop": False, "mode": "train", "trip_min": 4.0},
                          {"stops": ["x", "y"], "loop": False, "mode": "drone", "trip_min": 4.0}])

    def test_network_on_a_loop(self):
        # a loop of three: what one stop sends another rides every leg between
        # them, and the vehicles busy are the heaviest leg's
        _solved(self, "mine", resource_nodes=[{"resource": "Iron_Ore", "extractor": "fixed", "rate": 600}],
                must_produce={"Iron_Plate": 100})
        sites = board.network_sites(["iron", "wires", "mine"])
        rt = {"stops": ["iron", "wires", "mine"], "loop": True, "mode": "train", "trip_min": 3}
        out = network.plan_network(sites, [rt], ALL_RECIPES)
        self.assertTrue(out["ok"], out)
        p = out["routes"][0]
        self.assertEqual(len(p["legs"]), 3)
        per = [0.0, 0.0, 0.0]
        for i in p["items"]:
            for h in network._hops(rt, i["from"], i["to"]):
                per[h] += i["load"]
        for l, v in zip(p["legs"], per):
            self.assertAlmostEqual(l["load"], v, places=3)
        self.assertAlmostEqual(p["load"], max(per), places=3)
        # with a direct path too, nothing is split off round the loop to fill its spare room
        direct = {"stops": ["iron", "wires"], "mode": "truck", "trip_min": 3}
        out = network.plan_network(sites, [rt, direct], ALL_RECIPES)
        on = [{(i["from"], i["to"], i["item"]) for i in r["items"]} for r in out["routes"]]
        self.assertFalse(on[0] & on[1], on)
        for i in out["routes"][0]["items"]:                 # the loop carries only what has no shorter way
            self.assertFalse({i["from"], i["to"]} == {"iron", "wires"}, i)

    def test_network(self):
        sites = board.network_sites(["iron", "wires"])
        out = network.plan_network(sites, [{"a": "iron", "b": "wires", "mode": "train", "trip_min": 1}],
                                   ALL_RECIPES)
        self.assertTrue(out["ok"], out)
        rt = out["routes"][0]
        self.assertIn("Iron_Plate", {i["item"] for i in rt["items"] if i["from"] == "iron"})
        # vehicles busy: the heavier way (what comes back rides along)
        self.assertAlmostEqual(rt["load"], max(l["load"] for l in rt["legs"]), places=3)
        self.assertEqual([(l["from"], l["to"]) for l in rt["legs"]], [("iron", "wires"), ("wires", "iron")])
        self.assertAlmostEqual(rt["cars"]["solid"] + rt["cars"]["fluid"], rt["load"], places=3)
        # a factory's own goals are never shipped to it
        goals = {"iron": {"Iron_Plate", "Iron_Rod"}, "wires": {"Reinforced_Iron_Plate"}}
        for i in rt["items"]:
            self.assertNotIn(i["item"], goals[i["to"]])
            self.assertGreater(i["rate"], 0)
        self.assertAlmostEqual(rt["throughput"], sum(i["rate"] for i in rt["items"]), places=2)
        self.assertIn("iron", out["headroom"])

    def test_network_grows_every_goal_together(self):
        sites = board.network_sites(["iron", "wires"])
        rt = [{"a": "iron", "b": "wires", "mode": "train", "trip_min": 1}]
        out = network.plan_network(sites, rt, ALL_RECIPES, grow=True)
        self.assertTrue(out["ok"], out)
        t = out["grow"]
        self.assertGreaterEqual(t, 1 - 1e-6)            # never less than now
        for f in out["factories"]:
            for it, g in (f["goal"] or {}).items():     # each at least t × now: none traded for another
                self.assertGreaterEqual(g["then"], g["now"] * t * (1 - 1e-4) - 1e-3, (f["key"], it, g))
        self.assertIsNone(network.plan_network(sites, rt, ALL_RECIPES)["grow"])

    def test_compare_trades(self):
        # a mine with iron to spare beside a rod factory short of it: shipping it the
        # ore (or ingots) raises its rods, and no goal anywhere goes down for it
        _solved(self, "mine", resource_nodes=[{"resource": "Iron_Ore", "extractor": "fixed", "rate": 600}],
                must_produce={"Iron_Plate": 100})
        _solved(self, "rods", resource_nodes=[{"resource": "Iron_Ore", "extractor": "fixed", "rate": 60}],
                objective={"Iron_Rod": 1})
        sites = board.network_sites(["mine", "rods"])
        rt = [{"a": "mine", "b": "rods", "mode": "train", "trip_min": 4}]
        out = network.compare_trades(sites, rt, ALL_RECIPES, [])
        top = out["trades"][0]
        self.assertEqual((top["from"], top["to"]), ("mine", "rods"))
        self.assertIn(top["item"], {"Iron_Ore", "Iron_Ingot"})
        self.assertGreater(top["gain"]["rods"]["Iron_Rod"], 100)                # more than double
        for t in out["trades"]:                       # nothing bought by cutting a goal
            for k, gs in t["goals"].items():
                for it, g in gs.items():
                    self.assertGreaterEqual(g["then"], out["now"]["goals"][k][it]["then"] - 1e-3)
        self.assertGreaterEqual(out["all"]["score"], top["score"] - 1e-6)      # all together: at least the best one
        self.assertTrue(top["flows"] and top["routes"][0]["cars"]["solid"] > 0)
        # a factory's own goal is made in it, never shipped to it
        self.assertFalse(any(t["to"] == "rods" and t["item"] == "Iron_Rod" for t in out["trades"]))

    def test_a_goal_is_made_to_be_shipped(self):
        # modular: plates maximises plates to send them on; frames makes reinforced
        # plates from them. Shipping plates over raises frames' goal — and plates'
        # goal still counts every plate it makes, kept or sent
        _solved(self, "plates", resource_nodes=[{"resource": "Iron_Ore", "extractor": "fixed", "rate": 480}],
                objective={"Iron_Plate": 1})
        _solved(self, "frames", resource_nodes=[{"resource": "Iron_Ore", "extractor": "fixed", "rate": 60}],
                objective={"Reinforced_Iron_Plate": 1})
        sites = board.network_sites(["plates", "frames"])
        rt = [{"a": "plates", "b": "frames", "mode": "train", "trip_min": 4}]
        out = network.compare_trades(sites, rt, ALL_RECIPES, [])
        plate = next(t for t in out["trades"] if (t["from"], t["to"], t["item"]) == ("plates", "frames", "Iron_Plate"))
        self.assertGreater(plate["gain"]["frames"]["Reinforced_Iron_Plate"], 50)
        made = plate["goals"]["plates"]["Iron_Plate"]
        self.assertGreaterEqual(made["then"], out["now"]["goals"]["plates"]["Iron_Plate"]["then"] - 1e-3)
        sent = sum(f["rate"] for f in plate["flows"] if f["item"] == "Iron_Plate")
        self.assertGreater(sent, 10)                                   # and they really go over
        # growing every goal: plates' shipped plates count toward its own
        g = network.plan_network(sites, rt, ALL_RECIPES, grow=True)
        self.assertGreaterEqual(g["grow"], 1 - 1e-6)

    def test_grid_geothermal(self):
        m = supply.map_nodes()
        pure = [k for k, v in m.items() if v["r"] == "Geyser" and v["p"] == "pure"][:2]
        ore = next(k for k, v in m.items() if v["r"] == "Iron_Ore")
        # only geysers are kept, once each
        store.save_board({"geysers": pure + [pure[0], ore, "nope", 5]})
        self.assertEqual(store.load_board()["geysers"], sorted(pure))
        g = board.geothermal()
        self.assertEqual((g["count"], g["mw"], g["low"], g["high"]), (2, 800.0, 400.0, 1200.0))
        self.assertEqual(g["cost"]["Wire"], 500)
        grid = next(r for r in board.build_list()["factories"] if r["key"] == "@grid")
        self.assertEqual(grid["extractors"], {supply.GEOTHERMAL: 2})


# ── The HTTP API: every answer JSON with a sensible status, 400 for input it can't use ──
class Addresses(unittest.TestCase):
    def test_the_page_and_the_table_agree(self):
        asked = {a for f in (files.ROOT / "frontend").glob("*.js") for a in re.findall(r"/api/[a-z-]+/?", f.read_text(encoding="utf-8"))}
        self.assertEqual(asked, {address for _, address in api.ROUTES})

    def test_every_colour_the_page_uses_is_set(self):
        # an SVG label in a colour nobody set is drawn black, on a dark page
        text = "\n".join(f.read_text(encoding="utf-8") for f in [files.ROOT / "index.html", *(files.ROOT / "frontend").glob("*.js")])
        used, told = set(re.findall(r"var\((--[\w-]+)\)", text)), set(re.findall(r"(--[\w-]+)['\"]?\s*[:,]", text))
        self.assertEqual(used - told, set())


class Picks(unittest.TestCase):
    """Recipes picked on the goal tree are offered to the solver (allowed, not forced)."""
    def test_picked_alternate_is_allowed(self):
        sc = plans.build_scenario(clean.scenario({"name": "p", "alternate_recipes_enabled": [],
            "recipe_picks": {"Iron_Ingot": "Alt_Iron_Alloy_Ingot", "Screw": "nope"}}))
        self.assertIn("Alt_Iron_Alloy_Ingot", sc.alternate_recipes_enabled)
        self.assertEqual(clean.scenario({"recipe_picks": {"Screw": "nope", "Wire": 3}})["recipe_picks"], {})


class API(_Temp):
    def setUp(self):
        super().setUp()
        class Quiet(server.Handler):
            def log_message(self, *a):
                pass
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        super().tearDown()

    def call(self, method, path, body=None, raw=None, ctype="application/json"):
        data = raw if raw is not None else (None if body is None else json.dumps(body).encode())
        req = urllib.request.Request(self.base + path, data=data, method=method, headers={"Content-Type": ctype})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"null")

    def test_unchanged_files_answer_304(self):
        import gzip
        for path in ("/frontend/main.js", "/api/boot"):
            req = urllib.request.Request(self.base + path, headers={"Accept-Encoding": "gzip"})
            with urllib.request.urlopen(req) as r:
                tag, body = r.headers["ETag"], gzip.decompress(r.read())
            self.assertTrue(tag and body)
            req = urllib.request.Request(self.base + path, headers={"If-None-Match": tag})
            with self.assertRaises(urllib.error.HTTPError) as e:   # urllib raises on a 304
                urllib.request.urlopen(req)
            self.assertEqual(e.exception.code, 304)

    def test_solve_answers_when_done(self):
        sc = {"name": "w", "available_resources": {"Iron_Ore": 60}, "objective": {"Iron_Ingot": 1}}
        code, d = self.call("POST", "/api/solve", {**sc, "solve_styles": [], "base_scenario": sc})
        code, r = self.call("GET", f"/api/solve/{d['job_id']}?wait=1")      # no polling: the plan itself
        self.assertEqual((code, r["status"]), (200, "done"))
        self.assertAlmostEqual(r["result"]["objective_value"], 60, places=3)

    def test_a_solve_that_fails_says_why(self):
        # the page reads the job's status and its error (state.js, solveScenario)
        def broken(*a):
            raise RuntimeError("no solver here")
        real, solver.solve = solver.solve, broken
        try:
            with contextlib.redirect_stderr(io.StringIO()):          # (its traceback, in the log)
                d = self.call("POST", "/api/solve", {"name": "w", "available_resources": {"Iron_Ore": 61}, "objective": {"Iron_Ingot": 1}})[1]
                code, r = self.call("GET", f"/api/solve/{d['job_id']}?wait=1")
        finally:
            solver.solve = real
        self.assertEqual((code, r), (200, {"status": "error", "result": {"error": "no solver here"}}))
        self.assertEqual(self.call("GET", f"/api/solve/{d['job_id']}")[0], 404)      # told once

    def test_a_better_miner_leaves_built_factories_as_they_are(self):
        # unlocked by hand, or by reading a save that has it
        node = next(k for k, v in supply.map_nodes().items() if v["r"] == "Iron_Ore" and not v.get("w"))
        rows = [{"resource": "Iron_Ore", "extractor": "Miner", "nodes": [node]}]
        supply.save_progress({"miner": "Mk1"})
        self.save("byhand", resource_nodes=rows)
        self.call("POST", "/api/progress", {"miner": "Mk2"})
        self.save("bysave", resource_nodes=rows)
        files.SAVE_NODES.write_text(json.dumps({"nodes": [], "unlocks": {"alts": [], "machines": ["Smelter"], "miner": "Mk3"}}))
        self.assertEqual(self.call("POST", "/api/save-unlocks")[1]["progress"]["miner"], "Mk3")
        self.assertEqual({f["key"]: f["miner"] for f in self.call("GET", "/api/scenarios")[1]}, {"byhand": "Mk1", "bysave": "Mk2"})

    def test_an_out_of_date_plan_still_comes_along(self):
        # a plan made before a change opens with the factory, to be solved afresh
        d, res = _solved(self, "old", resource_nodes=[{"resource": "Iron_Ore", "extractor": "fixed", "rate": 60}],
                         objective={"Iron_Ingot": 1})
        got = self.call("GET", "/api/scenarios/old")[1]
        self.assertIn("_last_solve", got)
        self.assertNotIn("_stale_solve", got)
        key = clean.key_of("old")
        entry = plans.cached(key)
        plans.write(key, {**entry, "base_sig": "made-by-an-older-planner", "sig": "x"})
        plans.forget()
        got = self.call("GET", "/api/scenarios/old")[1]
        self.assertNotIn("_last_solve", got)
        self.assertAlmostEqual(got["_stale_solve"]["result"]["objective_value"], res["objective_value"])

    def test_storage_set_from_elsewhere(self):
        self.save("depot", to_storage=[{"item": "Iron_Plate", "rate": 5}, {"item": "Wire", "rate": 3}])
        code, d = self.call("POST", "/api/storage", {"key": "depot", "item": "Iron_Plate", "rate": 9})
        self.assertEqual((code, d["rate"]), (200, 9))
        got = self.call("GET", "/api/scenarios/depot")[1]["to_storage"]
        self.assertEqual(sorted((t["item"], t["rate"]) for t in got), [("Iron_Plate", 9), ("Wire", 3)])
        self.call("POST", "/api/storage", {"key": "depot", "item": "Wire", "rate": 0})
        self.assertEqual([t["item"] for t in self.call("GET", "/api/scenarios/depot")[1]["to_storage"]], ["Iron_Plate"])
        for bad in ({"key": "../x", "item": "Wire"}, {"key": "nope", "item": "Wire"}, {"key": "depot", "item": "Nope"}):
            self.assertEqual(self.call("POST", "/api/storage", bad)[0], 400)

    def test_keys_stay_in_their_folder(self):
        for method, path in (("GET", "/api/scenarios/../../x"), ("POST", "/api/scenarios/..%2Fevil"),
                             ("DELETE", "/api/scenarios/../x"), ("GET", "/api/history/../x"),
                             ("POST", "/api/history/../../x/restore")):
            code, _ = self.call(method, path, {"name": "x"} if method == "POST" else None)
            self.assertEqual(code, 400, path)
        code, _ = self.call("GET", "/frontend/../server.py")
        self.assertEqual(code, 404)
        self.assertEqual(sorted(p.name for p in self.dir.glob("*.yaml")), [])

    def test_forgetting_save_nodes(self):
        # unmark nodes the save mines (no factory has them); its machines and storage stay
        files.SAVE_NODES.parent.mkdir(parents=True, exist_ok=True)
        files.SAVE_NODES.write_text(json.dumps({"file": "x.sav", "nodes": ["n1", "n2", "n3"],
                                                      "machines": [["Smelter", None, 0, 0]], "stock": {"Iron_Plate": 5}}))
        code, out = self.call("DELETE", "/api/save-nodes", {"ids": ["n1", "n3"]})
        self.assertEqual((code, out["nodes"], out["forgot"]), (200, ["n2"], 2))
        sv = json.loads(files.SAVE_NODES.read_text())
        self.assertEqual((sv["nodes"], sv["stock"], len(sv["machines"])), (["n2"], {"Iron_Plate": 5}, 1))
        self.assertEqual(self.call("DELETE", "/api/save-nodes", {})[1]["nodes"], [])      # no ids: every one

    def test_bad_bodies_are_400(self):
        for path in ("/api/scenarios/a", "/api/solve", "/api/progress", "/api/blackboard", "/api/network"):
            self.assertEqual(self.call("POST", path, raw=b"{not json")[0], 400, path)
        self.assertEqual(self.call("POST", "/api/scenarios/a", raw=b"[1, 2]")[0], 400)
        self.assertEqual(self.call("POST", "/api/unlocked-alts", {"unlocked": "x"})[0], 400)
        self.assertEqual(self.call("POST", "/api/resolve-chain", {"keys": "x"})[0], 400)
        self.assertEqual(self.call("POST", "/api/save-file", raw=b"nope", ctype="application/octet-stream")[0], 400)
        self.assertEqual(self.call("POST", "/api/map-image", raw=b"xx", ctype="text/plain")[0], 400)

    def test_scenarios_are_cleaned(self):
        code, out = self.call("POST", "/api/scenarios/t", {
            "name": "  T  ", "power_shards_available": "-3", "max_power_mw": "abc",
            "resource_nodes": [{"resource": "Iron_Ore", "extractor": "Miner", "count": "x", "shards": 9},
                               {"extractor": "fixed", "rate": 5}],
            "from_factories": [{"item": "Plastic", "factory": "oil", "rate": "lots"}, {"item": None}],
            "to_storage": [{"item": "Wire", "rate": -5}, {"rate": 3}]})
        self.assertEqual(code, 200)
        _, d = self.call("GET", "/api/scenarios/t")
        self.assertEqual(d["name"], "T")
        self.assertEqual(d["power_shards_available"], 0)
        self.assertIsNone(d.get("max_power_mw"))
        self.assertEqual(d["resource_nodes"], [{"resource": "Iron_Ore", "extractor": "Miner", "count": 1, "shards": 3}])
        self.assertEqual(d["from_factories"], [{"item": "Plastic", "factory": "oil", "rate": 0.0}])
        self.assertEqual(d["to_storage"], [{"item": "Wire", "rate": 0.0}])

    def test_unknown_factories_are_skipped(self):
        code, out = self.call("POST", "/api/network", {"routes": [{"a": "nope", "b": "gone"}, "x"]})
        self.assertEqual(code, 200)
        self.assertEqual(out["routes"], [])
        code, out = self.call("POST", "/api/apply-network", {"flows": [{"from": "a"}, 5], "alts": "x"})
        self.assertEqual((code, out["changed"]), (200, []))
        self.assertEqual(self.call("POST", "/api/blackboard", {"routes": "bad", "positions": 3, "geysers": ["nope", 4]})[0], 200)
        _, b = self.call("GET", "/api/blackboard")
        self.assertEqual(b["layout"], {"positions": {}, "routes": [], "geysers": []})

    def test_backups_and_history_refuse_bad_input(self):
        self.assertEqual(self.call("POST", "/api/restore", raw=b"not a zip", ctype="application/zip")[0], 400)
        self.assertEqual(self.call("POST", "/api/restore", {"file": "../server.py"})[0], 400)
        self.assertEqual(self.call("GET", "/api/backup/..%2Fserver.py")[0], 404)
        self.assertEqual(self.call("POST", "/api/history/x/../confirm", {"on": True})[0], 400)
        self.assertEqual(self.call("POST", "/api/history/nope/v1/confirm", {"on": True})[0], 400)
        code, b = self.call("POST", "/api/backup", {})
        self.assertEqual((code, len(b["backups"])), (200, 1))
        self.assertEqual(self.call("GET", "/api/grid-status")[0], 200)

    def test_map_picture_game_then_yours_then_game(self):
        self.assertEqual(self.call("GET", "/api/map-settings")[1]["source"], None)       # no game map in tests
        (files.DATA / "map_game.avif").write_bytes(b"avif")
        st = self.call("GET", "/api/map-settings")[1]
        self.assertEqual((st["source"], st["ext"], st["dx"], st["scale"]), ("game", "avif", 0.0, 1.0))
        self.call("POST", "/api/map-settings", {"dx": 30, "opacity": 0.4})              # nudges are yours only
        st = self.call("GET", "/api/map-settings")[1]
        self.assertEqual((st["dx"], st["opacity"]), (0.0, 0.4))
        code, st = self.call("POST", "/api/map-image", raw=b"png", ctype="image/png")
        self.assertEqual((code, st["source"], st["ext"], st["dx"]), (200, "own", "png", 30.0))
        code, st = self.call("DELETE", "/api/map-image")
        self.assertEqual((code, st["source"]), (200, "game"))
        with urllib.request.urlopen(self.base + "/api/map-image") as r:
            self.assertEqual((r.headers["Content-Type"], r.read()), ("image/avif", b"avif"))

    def test_map_tiles(self):
        # the picture as tiles, cut in the browser: kept, counted level by level, and
        # stale once the picture is newer
        pic = files.DATA / "map_game.avif"
        pic.write_bytes(b"avif")
        self.assertEqual(self.call("GET", "/api/map-settings")[1]["tiles"], 0)
        post = lambda z, x, y, ctype="image/webp": self.call("POST", f"/api/map-tile?z={z}&x={x}&y={y}", raw=b"w%d%d%d" % (z, x, y), ctype=ctype)
        self.assertEqual(post(0, 0, 0)[0], 200)
        self.assertEqual(self.call("GET", "/api/map-settings")[1]["tiles"], 1)
        for x in range(2):
            for y in range(2):
                post(1, x, y)
        self.assertEqual(self.call("GET", "/api/map-settings")[1]["tiles"], 2)
        with urllib.request.urlopen(self.base + "/api/map-tile?z=1&x=1&y=0") as r:
            self.assertEqual((r.headers["Content-Type"], r.read()), ("image/webp", b"w110"))
            tag = r.headers["ETag"]
        with self.assertRaises(urllib.error.HTTPError) as e:     # unchanged: a 304, nothing sent
            urllib.request.urlopen(urllib.request.Request(self.base + "/api/map-tile?z=1&x=1&y=0", headers={"If-None-Match": tag}))
        self.assertEqual(e.exception.code, 304)
        # out of range, or not a picture: refused
        self.assertEqual(post(3, 0, 0)[0], 400)
        self.assertEqual(post(1, 2, 0)[0], 400)
        self.assertEqual(post(0, 0, 0, "text/plain")[0], 400)
        self.assertEqual(self.call("GET", "/api/map-tile?z=2&x=0&y=0")[0], 404)
        # a newer picture: its old tiles don't count
        t = pic.stat().st_mtime_ns + 10 ** 9
        os.utime(pic, ns=(t, t))
        self.assertEqual(self.call("GET", "/api/map-settings")[1]["tiles"], 0)
        # your own picture: its tiles go with it
        self.call("POST", "/api/map-image", raw=b"png", ctype="image/png")
        post(0, 0, 0)
        self.assertTrue((files.DATA / "map_tiles" / "map_image").exists())
        self.call("DELETE", "/api/map-image")
        self.assertFalse((files.DATA / "map_tiles" / "map_image").exists())

    def test_map_settings_stay_numbers(self):
        _, st = self.call("POST", "/api/map-settings", {"dx": "abc", "scale": -1, "opacity": 7})
        self.assertEqual((st["dx"], st["scale"], st["opacity"]), (0.0, 0.05, 1.0))
        self.assertEqual(self.call("GET", "/api/map-image")[0], 404)   # still answers


# ── Supply: nodes, shards, wells, geysers and imports (supply.py) ──
def _ids(resource, purity, n=1, well=False):
    out = [k for k, v in supply.map_nodes().items()
           if v["r"] == resource and v["p"] == purity and bool(v.get("w")) == well]
    return out[:n]


class Rates(unittest.TestCase):
    def test_typed_miner(self):
        # Mk.3 on a pure node at 250% is a full Mk.6 belt; the cap holds above it
        n = {"resource": "Iron_Ore", "extractor": "Miner", "purity": "pure", "count": 2, "shards": 3}
        self.assertAlmostEqual(supply.node_rate(n, "Mk3"), 2400)
        self.assertAlmostEqual(supply.node_rate({**n, "shards": 0}, "Mk1"), 240)
        self.assertEqual(supply.node_rate({**n, "count": 0}, "Mk3"), 0)

    def test_old_rows(self):
        # rows saved with a tier and a clock still read
        n = {"resource": "Coal", "extractor": "Miner_Mk2", "purity": "normal", "count": 1, "clock": 150}
        self.assertAlmostEqual(supply.node_rate(n, "Mk3"), 360)

    def test_map_nodes_each_with_shards(self):
        a, b = _ids("Iron_Ore", "pure", 2)
        n = {"resource": "Iron_Ore", "extractor": "Miner", "nodes": [a, b], "node_shards": {a: 3}}
        self.assertAlmostEqual(supply.node_rate(n, "Mk3"), 1200 + 480)

    def test_well_shares_one_pressurizer(self):
        sats = _ids("Nitrogen_Gas", "pure", 3, well=True)
        n = {"resource": "Nitrogen_Gas", "extractor": "Resource_Well", "nodes": sats, "shards": 2}
        self.assertAlmostEqual(supply.node_rate(n), 3 * 120 * 2.0)

    def test_oil_capped_by_pipe(self):
        n = {"resource": "Crude_Oil", "extractor": "Oil_Extractor", "purity": "pure", "count": 1, "shards": 3}
        self.assertAlmostEqual(supply.node_rate(n), 600)

    def test_available_adds_imports_not_geysers(self):
        g = _ids("Geyser", "pure")
        d = {"resource_nodes": [{"resource": "Water", "extractor": "Water_Extractor", "count": 2, "shards": 0},
                                {"resource": "Geyser", "extractor": supply.GEOTHERMAL, "nodes": g},
                                {"resource": "Quartz_Crystal", "extractor": "fixed", "rate": 50}],
             "from_factories": [{"item": "Plastic", "factory": "x", "rate": 40}, {"item": "Water", "factory": "y", "rate": 10}]}
        self.assertEqual(supply.available(d, "Mk3"), {"Water": 250.0, "Quartz_Crystal": 50.0, "Plastic": 40.0})
        self.assertEqual(supply.geothermal_mw(d), 400)

    def test_legacy_scenarios_unchanged(self):
        self.assertEqual(supply.available({"available_resources": {"Coal": 300}}), {"Coal": 300.0})


class Extractors(unittest.TestCase):
    def test_power_and_build(self):
        sats = _ids("Water", "normal", 2, well=True)
        d = {"resource_nodes": [
            {"resource": "Iron_Ore", "extractor": "Miner", "purity": "pure", "count": 2, "shards": 2},
            {"resource": "Water", "extractor": "Resource_Well", "nodes": sats, "shards": 0}],
            "power_shards_available": 3}
        # miners draw 45 MW at 100%, clock^1.321929 above it; a pressurizer 150
        self.assertAlmostEqual(supply.extractor_power(d, "Mk3"), 2 * 45 * 2 ** 1.321929 + 150, places=2)
        b = supply.extractor_build(d, "Mk3")
        self.assertEqual(b["Miner_Mk3"]["count"], 2)
        self.assertEqual(b["Miner_Mk3"]["cost"]["Portable_Miner"], 6)
        self.assertEqual(b["Resource_Well_Extractor"]["count"], 2)
        self.assertEqual(supply.shards_used(d), 3 + 4)

    def test_progress_is_cleaned(self):
        p = supply._clean_progress({"miner": "Mk9", "belt": "Mk6", "machines": ["B", "A", "A"]})
        self.assertEqual(p, {"miner": "Mk3", "machines": ["A", "B"], "belt": "Mk6", "pipe": "Mk2", "schematics": None})


class Miners(unittest.TestCase):
    """A factory keeps the miners it's built with: its own tier, not the one unlocked."""
    def test_its_own_tier(self):
        ids = _ids("Iron_Ore", "pure", 2)
        d = {"resource_nodes": [{"resource": "Iron_Ore", "extractor": "Miner", "nodes": ids}]}
        mk2, mk3 = supply.available({**d, "miner": "Mk2"}), supply.available({**d, "miner": "Mk3"})
        self.assertAlmostEqual(mk3["Iron_Ore"], 2 * mk2["Iron_Ore"])
        self.assertLess(supply.extractor_power({**d, "miner": "Mk2"}), supply.extractor_power({**d, "miner": "Mk3"}))
        self.assertIn("Miner_Mk2", supply.extractor_build({**d, "miner": "Mk2"}))
        self.assertEqual(supply.miner_count(d), 2)
        self.assertEqual(supply.miner_of({**d, "miner": "nope"}), supply.load_progress()["miner"])   # none of its own: the one unlocked


class Milestones(unittest.TestCase):
    """Tier + sub-tier and MAM research: what each recipe waits on (the unlocks in data/game.json)."""
    def test_not_set_locks_nothing(self):
        self.assertEqual(supply.locked_recipes({"schematics": None}), [])

    def test_only_what_is_not_done(self):
        u = supply.UNLOCKS
        self.assertEqual(u["recipes"]["Computer"], "Schematic_5-2")          # Industrial Manufacturing
        self.assertEqual(u["schematics"]["Schematic_5-2"]["tier"], 6)          # 1.0's numbering
        self.assertIn("Computer", supply.locked_recipes({"schematics": ["Schematic_5-1"]}))
        self.assertNotIn("Plastic", supply.locked_recipes({"schematics": ["Schematic_5-1"]}))
        self.assertNotIn("Iron_Plate", supply.locked_recipes({"schematics": []}))   # from the start
        self.assertEqual(supply.UNLOCKS["recipes"]["Quickwire"].split("_")[1], "Caterium")   # MAM

    def test_unknown_ids_are_dropped(self):
        self.assertEqual(supply._clean_progress({"schematics": ["Schematic_5-2", "nope", 3]})["schematics"], ["Schematic_5-2"])

    def test_a_save_says_what_is_done(self):
        g = supply.GAME["classes"]
        done = supply.schematics_done({g["recipes"]["Computer"], g["machines"]["Refinery"]})
        self.assertEqual(done, ["Schematic_5-1", "Schematic_5-2"])


if __name__ == "__main__":
    unittest.main()
