# Satisfactory Factory Planner

A lightweight, standalone production planner for **Satisfactory** built with **Python, OR-Tools, and vanilla JavaScript**.

Unlike most web-based planners, this project uses a real optimization solver to generate factory layouts and production chains subject to resource, power, machine, and recipe constraints.

---

## Features

### Factory Optimization
- Exact mixed-integer solver (OR-Tools + SCIP), proven optimal
- Every plan against its fractional ceiling — the goal with machines, shards and
  somersloops in fractions, which no buildable plan can pass — shown in the
  results bar
- When the goals can't all be met, it says why and what would work: what's
  short (e.g. "Not enough Caterium Ore: about 86/min more"), how much of each
  goal fits with the rest met, and alternates you haven't unlocked that would
  close the gap — each a one-click Apply that re-solves
- New alternates (the right panel's Alternates tab, after every solve): the best plan
  with every alternate you haven't unlocked, and the ones it uses in the
  order to unlock them — each with what solving with it changes on top of
  those above: output, and the resources and machine space of the plan a
  solve then makes (more output can take more space: shown as a cost). Tick the ones to use
  in this factory (untick the ones you don't want), then Solve with these —
  or Unlock ticked once you've found their hard drives: every factory has
  them, and it re-solves. Every alternate you've unlocked is in every solve
- Across all factories (under them): every alternate you haven't unlocked,
  ranked by what it adds to all your saved factories as they are, each on its
  own — more output (% of now), or fewer resources for the same. The first is
  the hard drive worth most across the lot
- Solver pruning (under the suggestions): how far the recipes are narrowed
  before solving — every recipe, allowed by your unlocks, makeable from your
  resources, on a path to your goals, into the solver (pointless loops
  dropped), in the plan — and how long the solve took
- Folded sidebar sections say what's in them (9 resources · 33 extractors;
  2 max · 4 exact · 5 at least · 5 stored)
- Weighted multi-item objectives
- Resources as nodes: pick the nodes a factory mines on the 1.0 world map (every
  node and resource-well satellite, with its purity), or type one in (search →
  "Type in a resource"). Nodes one
  factory mines are crossed out for the others. Power shards on the extractors
  (0–3 each, +50% clock per shard) decide how much comes out; Shards N → Place puts that
  many where they add the most. Water extractors are pins you drop where there's water. A fixed
  rate covers anything else
- Unused node supply: what a factory's own nodes give that its plan doesn't
  use is offered to the others. On the maps those nodes have a green ring;
  Leftover (beside the resources) shows every one of them, and zoomed in each
  says how much is left ("+230 unused"). Picking nodes, click the tag (or set
  an amount in "Unused nearby", nearest first) to bring some of it over as an
  import — the rest stays theirs. Its plan holds: what's sent on comes off
  its own supply
- Your save: read a .sav (Unlocks, or the map) to mark the nodes your
  game already mines (a yellow ring), on the map and on the Blackboard's Map
  tab, so you can plan which to take next. In your save (beside the
  resources) shows the ones no factory has yet — to rebuild factories planned
  before you used the map: picking nodes, "+ Add the N on screen" adds the
  ones in view (zoom to one site), or drag a box. Its unlocks (alternates,
  machines, miner and belt tiers, milestones) become the planner's at once —
  ↶ Undo puts yours back
- Factories from your save: the nodes it mines that no factory has, grouped
  into sites by where they are; each machine built goes to the nearest site,
  and a site's goals are what its machines make at the end of their lines
  (byproducts aside). Reading a save offers them (also the search box, or 🏭
  on the map): tick, rename, Make them — each a factory with its nodes
  picked, solved straight after
- First run: where the tree grows, three steps (pick nodes, a goal, it
  solves) — or Start from your save
- Picking nodes for a regional factory: drag a box round the region and every
  node shown inside it is picked (only the resources you've filtered to, when
  you have; none another factory mines); Shift+drag a box takes them out; a
  click picks one. Pan with the right button, Space+drag or the arrows
- The map is drawn on the game's own map picture (fetched once into data/ the
  first time you open a map — the in-game map from the open-source
  satisfactorymap project, lined up with the map's edges), or on your own
  picture (nudge it to line up). The picture is shown as tiles, like an online
  map — the whole map in one, then 2 × 2 and 4 × 4 — only those in view, at
  the sharpness the zoom needs, so it's there in a fraction of a second (the
  full 8192 × 8192 picture takes seconds to decode). The browser cuts them in
  the background the first time, level by level as each is ready, and they're
  kept in data/map_tiles/. From afar the nodes are dots; zoom in, or
  pick one or two resources, and each shows its purity (P / N / I); zoom in
  further for its name and who mines it. A factory that has nodes opens
  the map on them. Zoom with the wheel, + / −,
  double-click or the buttons; 0 shows the whole map; arrows pan
- Shared unlocks, for every factory: the machines, the miner tier, the best
  belt (for splits inside a factory), the tier and milestones reached
- Miners: a new factory uses the best unlocked; a saved one keeps the tier it's
  built with, so its supply and power stay true. When a better one's unlocked
  it says so — "26 miners are Mk.2 — Mk.3 gives +2,880 Iron Ore" in its
  resources, ⛏ Mk.2 in Your factories — and Upgrade rebuilds them
- From factories: take items another saved factory makes — an import adds to
  what the factory makes of it, it doesn't cap it. Pick the item (from
  everything your other factories' last plans make) and the factory; the rate
  starts at what that factory has left — what it makes less what other
  factories take and store — and can't go above it. Saving checks it again, so
  the same output can't be claimed twice. "All leftovers" imports everything
  the other factories have left over
- To storage: send part of what a factory makes to storage (a Dimensional
  Depot, a stockpile); no other factory can take that share
- Sent out: what other factories and storage take from a factory. Solving it
  makes at least that much (a cached plan that already does is reused); if it
  can't, the plan says how much it falls short
- Alerts: a factory whose imports or storage are now more than their source
  makes is flagged in the saved list, with a one-click fix on the import
- Re-solve the chain: everything out of date, or a factory and what takes from
  it, solved sources first — each importer held to what its sources make now
- Renaming a factory keeps its links: imports from it, its Blackboard place and
  routes, and its plan follow the new name
- History: each save that changes a factory keeps the version it replaces —
  the 5 latest changes, plus up to 5 you confirm (kept until you unconfirm
  them). Each version says what restoring it would change (goals, supply,
  imports, storage, alternates, power cap…); restore any from Your factories
- Grid alerts: Your factories says when the grid is short — on average or with
  every geyser at its low — and which factories draw more than in their plan
  before
- Backups: one zip of everything that's yours (factories, their history and
  plans, the Blackboard, unlocks, your save's nodes, your map picture), kept in
  backups/; restore one from there or from a zip (what's there is backed up
  first)
- Production minimums, maximums, and exact requirements
- Least raw resources first, then least machine space (machines weighed by the
  room they take — w × l × h from `size_m` in the recipe data, in Smelter units:
  a Smelter is 1, a Manufacturer 9), then fewest recipes
- Mark abundant resources (e.g. Water) unlimited: uncapped and free
- Power cap: the plan is built to fit under it, as close as it can get (typically
  99%+ of the cap when power is what limits output)
- Machine cap: the most it makes with at most so many machines (extractors
  aside) — the most on a budget; shards stretch it. Too few for an exact
  amount: it says so. Both caps get a What if slider
- Auto (by ▶ Solve, on unless you turn it off): a change that matters to the
  plan solves by itself a moment after you stop — not its name or notes; a
  change while one solves waits for it, then solves once more. It stays on
  the view you're in
- Power Shard placement optimised across the whole factory
- Somersloop placement optimised across the whole factory
- Power plants: Coal (coal, compacted coal, petroleum coke) and Fuel generators
  (fuel, turbofuel, rocket, ionized and liquid biofuel) and Nuclear plants make
  Power, in MW — a goal like any item, so a factory can be a power plant. A
  factory's own generators add to its power cap. Burning fuel rods
  yields Uranium/Plutonium waste, so full Plutonium and Ficsonium chains can be
  planned
- Last solve of each scenario cached and restored when the scenario is reopened

### Goal tree — what your resources can become
- Pick resources (on the map or typed in) and the Tree view in the middle
  (🌳 Goal tree in Goals, or T; ✕ Plan or Esc goes back) grows from them: each resource a root
  on the left, each step of processing a column to the right — branches meet
  where a recipe takes two of them and split where one part feeds many.
  Packing fluids is for moving them, so unpacking never shows and a packaged
  item only where a recipe takes it (Packaged Water for Diluted Packaged
  Fuel), a step after its fluid. A
  factory with no plan yet opens on it; solving switches to the plan
- ⟳ on a tile cycles its alternates (1/4 … 4/4, then none): the pick is
  offered to the solver — it uses it if it's better — and saved with the
  factory. Its popover lists every recipe that makes it (pick one there too)
  at the plan's rate, else its goal's, else one machine each — machines and
  parts, a part clicked goes to it — what it's used in, and your other
  factories with some free (or stored): Import
- After a solve the tree shows the plan: the rate each part's made at, the
  recipe the solver chose (✓ plan), the plan's links lit; parts it doesn't
  make fade. Alternates worth unlocking show as ✨ on the parts they'd change —
  click one to pick it
- Click a tile to set its goals — several at once: maximize it (with a
  weight) and keep at least some (a floor, so the weights can't trade it away
  to nothing) or at most some; or exactly so much, on its own — and how much
  of it to store; the goals and storage
  on the left fill in, and the tile wears a badge (max ×2, ≥10, 5–20, 📦2)
- The tree's bar counts what you can make and how many more alternates would
  bring in reach (click it: they show, faded)
- What's next adds, faded, what you can't make yet — from resources you
  don't have, or a milestone not done. Hover one to see it; it stays out of
  the fit. Click it: the alternates that get it from what you have ("Use
  them"), and what to bring in for the amount in its goal (one machine's
  until you set one) — the solver's answer: the
  parts you can't make and resources you're short of, never what's only found
  — with where to get each (a saved factory with some left, nodes on the map,
  or a fixed supply), and the milestone or machine it waits on ("I've done it"). Accept one and it's in your
  resources; the tree grows, and once the part is in reach its goal editor
  opens. Hovering a tile lights up what it's made from and what it makes

### Progress — tier, sub-tiers and MAM research
- In Unlocks: the tier you've reached (0–9), its sub-tiers (milestones) to
  tick (each named for the machine it gives you, or what it makes: Refinery,
  Manufacturer, Motor · Stator +2), and MAM research by tree, each chip saying what it lets you make
  (Quickwire, Silica, Hog Protein, Blue Shard…) — or All, everything. Picking a tier counts
  every sub-tier below it done; the machines follow. Read a save and it says
  which it has done; one click makes them match
- Solves use only the recipes they unlock (alternates still come from hard
  drives); the goal tree grows to match. Which milestone or research unlocks
  each recipe and machine is in data/game.json, built by
  python supply.py unlocks from SatisfactoryTools' open 1.0 game data

### Layout — by how often you go there
- Left: what goes in — resources, goals (one list: each row's kind is max,
  =, ≥, ≤ or store — switch it on the row), Limits (shards, sloops, power and
  machine caps, solve modes; folded, its line says what's set), notes. It
  solves by itself after each change (a Solve button only with that off).
  `[` folds it away
- Plan ⇄ Tree, one switch over the middle (or T): the plan it solved, or what
  your resources can become
- It saves by itself, a moment after each change (Ctrl+S saves now), and
  before another factory opens; the line at the bottom says Solving…, Saved. A new name
  renames it — its links follow (⧉ in Your factories copies one); another
  factory's name isn't saved over, it says so. History keeps one version per
  spell of work. It opens where you left off (/?new: a blank one)
- Middle: the production graph, with the results bar: power use (what the
  machines and extractors draw — what it takes to start it), the goals (a
  power plant's as power made), machines, space, shards, sloops, the ceiling
- Right panel, for reviewing and improving the plan: Analysis (what limits
  the plan), Alternates (new ones worth unlocking, and the solver's pruning)
  and Issues. Its rail shows a
  count on each; a click or 1 / 2 / 3 opens one, again closes it; the
  wheel over the rail steps through them; `]` opens or closes the panel.
  Issues opens by itself when a solve falls short
- Your factories (Ctrl+O): each card shows what it makes for its goals, its
  power, and whether its plan is current, out of date or short. 💎 Shards &
  sloops shares out the ones you have across every factory: sloops where they
  raise a goal the most (as a share of it), shards where they save the most
  machine space — measured with machines in fractions, where that split is
  the best — then writes them in and re-solves them
- Far off, for what you rarely change: Your factories (the name in the top
  bar, or Ctrl+O — open, new, history, backups) and Unlocks (Ctrl+U —
  machines, miner, the alternates you've unlocked in the game, read a save),
  which are the same for every factory
- The Blackboard for planning factories together

### From plan to building
- What if (Analysis): a slider for each resource and each fixed goal — drag
  one and the goal follows as you drag (a fast solve with machines in
  fractions); Use it puts the number in the factory and solves
- Floor planner (in the top bar, or the search box): the plan's lines
  in a list, and every floor in one drawing, side by side (floor 1 on the
  left), each a grid of 8 m foundations at true scale; a lift is a link drawn
  from the floor it leaves to the floor it lands on, so you see the whole
  factory at once. Drag a line onto any floor: a block of its machines at
  their real footprint, in rows, each marked with its own rate (30/m). Each
  input has its own lane in front of a row, fed by a feeder up the block's
  left side; each output its own lane behind, into a collector down the
  right; a stub from every port to its lane. Drag a block about in 1 m steps
  (arrows; Shift: a foundation) or onto another floor, turn it (R), pin it
  (P: Tidy lays the rest round it), set how many machines it holds and how
  many to a row, or remove it (Delete). A line with machines at different
  clocks runs them at one even clock when it can (no power shards or
  somersloops: the same output for less power, and exact splits) — else
  each machine at its own clock, the fastest first on its lane or pipe,
  where a manifold fills first. Click
  a floor (or its tab) to set its size. Auto-lay the rest places what isn't
  placed. From your save lays out the base you've built: each height in the
  save a floor, each line's machines standing together a block — as many to
  a row as stand in a row, turned the way they face — pinned where they are
  (it reads the .sav right there if it hasn't been read); the timing, splits
  and parts then work on what's built, and Tidy puts what's still to build
  round it. Tidy lays everything out again — blocks too deep for a floor split
  across floors, packed in shelves with room for belts, in a few orders,
  lengthwise and turned sideways, and in chains (each block just after what
  feeds it), each flipped end for end where its ways come out shorter — and
  keeps the layout with the least belt, crossings, lifts and floors (undo
  puts it back). With a fill limit, how soon it comes up counts first: while
  it's late, the way that comes up last is laid out first — its blocks side
  by side from where it starts to where it ends, each just after what feeds
  it — then the next slowest. Every layout is judged first by estimate (each
  way straight from port to port, and the start-up on those lengths: a
  moment each), and only the best few are routed — Rex Roar, 1,100 machines,
  in about 8 s (it was 85 s), up in 1.9 min (it was 2.9) on 26 km of belt.
  Power isn't laid out: it goes by wire, not belt. Its button says how
  far it's got, and the page stays live. On more than three floors it names the
  smallest square floor that holds it on three or fewer, one click to use it.
  Tidy also lays the heaviest flows end to end (each block just after the one
  it takes the most belts or pipes from: the fuel's refineries, packagers and
  generators side by side), and, with a fill limit, walks the slowest way and
  pulls its longest belt or pipe's two blocks together while it helps (Rex
  Roar at a 120 s limit: up in 2.0 min; Tidy about 6 s).
  Click a block, or a belt, pipe or lift, to pick it out: its item's belts,
  pipes and floor-to-floor links, and the blocks at their ends; the rest dims
  (click empty floor or Esc to clear). With nothing picked, the links from
  floor to floor stay faint.
  While you drag a block, its belts wait until you drop it
- Manifolds that fill in your time: every machine takes a full stack of an
  input before it passes any on, so a manifold fills from the front and the
  last machine waits. With no Fill within, a manifold fed only just what it
  uses would never fill to its end (a loop that only just carries enough, as
  on Rex Roar): those blocks and what holds them up go on finer splits, step
  by step, while each step cuts the start-up by a fifth (Rex Roar: up in about
  2.5 min, not never). Set Fill within (seconds) and the whole factory is
  solved exactly from empty, event to event (rates are constant between a slot
  filling or emptying and items reaching a belt's end, so each stretch is a
  line, not a step), stage by stage — each block fills only as fast as the
  blocks feeding it come up, and only once their items have come down the
  belt or pipe (its routed length, 1 m at least — nothing is instant — over
  how fast it moves: a belt's speed; a pipe, its flow full over the 1.327 m³ a
  metre holds, about 3.8 m/s at 300 m³/min and 7.5 m/s at 600). A machine
  starts once it holds what one craft takes of every input (its rate × the
  game's recipe time: 3 m³ of crude for a Refinery's Heavy Oil Residue, 36
  Quartz Crystal for a Crystal Oscillator), and what it makes comes out a
  craft's time later (6 s; 120 s), at its own clock (power shards: at 250% a
  craft takes 2/5 the time) and with its own output (somersloops: × 1 +
  sloops / slots — a looped machine at the front of a manifold sends more
  from the start) — down a chain every stage adds its own
  belt, wait and craft, and the whole factory, every chain at once, is solved
  together. A slow line still late on its finest splits — one that would
  wait a long craft's time to stock up, like a Crystal Oscillator's 120 s — is
  loaded by hand before you start: a craft's worth in each machine (or two,
  four… to a stack, as many as it takes), named in the summary and the build
  guide; solids only, since a fluid can't be. Each load is kept only if it
  brings the start-up on 5 s or more, and Tidy works the loads out again for
  every layout it tries (Rex Roar at a 120 s limit: up in 2.6 min with three
  lines loaded — 360 Quartz Crystal, 280 Cable and 50 Reinforced Iron Plate
  for the oscillators — not 3.6). Loads and finer splits are worked out in
  turn: a load makes another way the slowest, and that one goes finer; what a block can't pass on
  backs up into its machines' output slots, a stack each, and a machine whose
  slot is full stops — and every block splits itself so that all of it is at
  100% (to 0.1%) within your time: the cheapest split that does (fewest splitters and
  mergers, and no faster belt for a balancer's loop), fed by an exact early
  split — a balancer of 1→2 and 1→3 splitters, and for 5, 7, 10… groups the
  spare outputs looped back through a merger so each group gets exactly its
  share. A block that's late is split finer, and so is what holds it up — the
  block feeding it whose items come last, and so on up the line. Every belt
  and pipe is your highest tier — a lower one only where its limit does the
  splitting (a branch taking exactly what a Mk.1 carries, on a Mk.1: it takes
  its 60, the rest splits evenly). Between blocks: taking alike, a load
  balancer; in whole shares of up to 48, a ratio balancer (250 and 150: 1→8,
  five outputs merged to one, three to the other); on a pipe, valves. Where
  no balancer gives the shares exactly, Auto-lay and Tidy lay the maker out
  as dedicated blocks — one for each block it feeds, each at the clock that
  makes exactly what that block takes, all of it to that block (worked out
  from the last lines back, so a dedicated taker is fed the same way) — a
  machine or two more where rounding each to whole machines needs them, all
  slower so the same is made (the summary says how many; power at each
  block's clock). Nothing waits on another block's stacks: Rex Roar came up
  in 15 min on Smart Splitter overflow chains, 3 min this way
  The split is laid out as a tree along the lane: the first splitter (and a
  loop's merger) at the lane's start, each further one at the start of the
  groups it serves, short belts overhead between them — far less belt than a
  belt from one balancer to every group. Click a block for its split, when it
  reaches 100%, its power, and its outputs (the collector's belt,
  how mergers share it, a byproduct nothing here takes). Up top: from empty,
  how long until every machine anywhere runs at 100%
- Sushi or dedicated: when a block's solid inputs fit one belt together, it
  says so — tick Sushi belt in and they come on one belt, sorted at the block
  by Smart Splitters (an item an output: a Programmable Splitter only where
  one output must take several), each lane ending in a Smart Splitter's
  overflow to a sink so a stray item never jams it
- Splitting and merging as built: every splitter parts what reaches it evenly
  2 or 3 ways among the outputs that can take (an early split is its tree of
  them); a merger takes from its inputs in turn while both give. A block's
  output goes evenly to the blocks it feeds; what leaves the factory takes
  only the overflow (a Smart Splitter). A dedicated line merged with a shared
  one (an overflow, an import) goes through a priority merger, the dedicated
  line first, so it's used up and never held back
- The routing is drawn for you: each block's inputs come from the blocks that
  make them (shared by how many machines each holds), else from IN at the
  ground floor's edge; leftovers go to OUT. Belts carrying the same item share
  a run where they go the same way, with a merger (pink) where they join and
  a splitter where they part. Each way that crosses another is laid again
  round the rest, kept if it crosses less; a crossing left is an overpass —
  the smaller belt up 4 m and down again, its lifts in the parts list. To
  another floor a belt rises in a lift at a spot free on every floor it
  passes; lifts of one item from one spot are one riser tapped at each floor.
  Drag a lift to where you want it, or drag a belt to make it go through a
  point (double-click the point to let it go): the rest routes round them
- Docks: each item that comes in, and each that goes out, has its own dock on
  the edge of a floor that opens to the outside (floor 1, or tick Outside
  edges on the floors that do) — on the floor nearest what takes or makes it,
  at the edge nearest them. Click a dock for a truck station or a train
  station (freight platforms by how much it moves — two belts or pipes a
  platform), drawn just outside the edge and counted in the parts; by
  default how the Blackboard's route brings it, with the trucks or freight
  cars that route needs
- Build guide (in the floor planner, or the search box): all the work — what
  all of it takes up top (against your storage, once a save is read), then
  every saved factory, each after the factories that feed it, with what it
  mines, what it brings in from the others and what it takes (one with no
  floors laid out yet is laid out for the guide), and the grid's geothermal. Then floor by floor
  from the ground up, each floor's drawing and its steps in order — foundations, machines, the splits and manifolds,
  belts and pipes (with junctions and overpasses), lifts and pumps up from
  it, docks — each with a box to tick, and what the floor takes besides the
  machines. Opens in its own window, a factory a page, to print or keep beside the game
- Pipes and power: pipes are planned to 90% of what they carry (270 of 300,
  540 of 600 m³/min). In the start-up, a fluid fills each machine's slots
  (50 m³ in, 50 m³ out). A pipe manifold is a belt's: it fills from the
  front, the fastest machines first, split early the same way (a pipeline
  junction for each splitter and merger) — only how fast it carries, how
  much, and the 50 m³ tanks differ. What a block
  makes and takes itself (a Blender's sulfuric acid) goes out of each row's
  end straight back into its own input pipe there — a short tee, not round
  the block. A loop nothing comes into from outside (canisters round
  packagers and unpackagers) would never start from empty: it starts primed —
  a stack in each of its machines, its belts carrying — and the guide says how
  many that takes. Where two belts bring the same item into a block, it
  takes from them in turn. A pipe going up climbs the head
  lift of what puts it out for free (a refinery, blender or packager, or an
  extractor on the factory's own nodes: 10 m), then gets a pump for each head lift it climbs
  (Mk.1 20 m, Mk.2 50 m), one riser's worth. Each block has its megawatts; up top,
  the whole layout's, pumps included
- What it takes to build: with nothing picked, the list of everything
  besides the machines — belt and lift metres by tier, pipe, splitters,
  mergers, smart and programmable splitters, pumps, foundations — and what
  all of it costs (Satisfactory 1.0 build costs from the game's recipes,
  under logistics: in data/recipes_complete.yaml; "read them from your
  game…" takes the game's own CommunityResources/Docs/en-US.json and uses
  its costs, belt speeds and pump head lift instead). Tick each part as it's
  built; splitters, mergers, smart and programmable splitters, pumps and
  fluid buffers your save has near the factory's machines count by
  themselves. Saved with the factory: the build guide counts it in what
  all the work takes. Hover a belt or a lift (or its link): what, how
  much, from where to where, how many belts at your tier, how high, its
  pumps. Up top: floors, foundations, height, metres of belt, lifts,
  crossings, pumps, MW. Saved with the factory, undoable; it never makes it
  solve again
- Built, from your save: reading a .sav also reads every machine in it (what
  it runs, where it stands) and what your storage containers and dimensional
  depot hold. Each machine counts toward the nearest saved factory (by its
  nodes) that runs its recipe, no line past what it needs; extractors are
  built where the save mines the nodes. The build guide says how many of
  each factory's machines your save has, and sets what all the work takes
  against what your storage holds
- Limits point at fixes: in Analysis, a resource that limits the plan lists
  the nearest free nodes of it (no other factory mines them) — how far from
  this factory's nodes, what each gives at your miner, and about how much
  more of your goal that is (its shadow price, up to where it stops helping).
  Add & solve takes one and solves again
- If this plan leaves a factory that takes from it short, it says so — who,
  of what, how much — and once saved, every factory it leaves out of date
  downstream is re-solved by itself, in order; and if it puts the grid short
  (your saved factories' power with this plan in its place)
- Undo: Ctrl+Z steps back through this factory's edits (goals, resources,
  imports, storage, picks on the tree or the map, settings), Ctrl+Shift+Z or
  Ctrl+Y forward; opening another factory starts afresh. Solving isn't undone

### Getting around
- One search box (the top bar, Ctrl+K, Ctrl+Q or /): a part (it opens on the
  goal tree), a sum (240*2/3 = 160), belts (4 x 120 into 480: the splitters
  and mergers), a system, a saved factory, an action (solve, back up, plan the
  network, type in a resource…), or an item across your factories
- The systems in a ring — the planner, then each Blackboard tab: Alt+← / Alt+→
  (or Ctrl+PgUp / PgDn, or the wheel over the top bar or the Blackboard's
  tabs) steps through them, Alt+1 … Alt+5 jumps to one; a strip shows where
  you are
- Alt+↑ / Alt+↓ opens the previous / next saved factory
- 1 / 2 / 3 / 4 the right panel's tabs, Ctrl+O your factories, Ctrl+U unlocks,
  Ctrl+M pick on the map, Ctrl+I analysis, Esc closes what's on top;
  ? shows every shortcut
- Typing in the lists (resources, imports, goals, storage): Enter goes item →
  its amount → the next row, and after the last a new one; Backspace in an
  empty row takes it away. In the single boxes Enter goes to the next

### Blackboard (logistics)
- Between factories: every saved scenario is a black box showing only what it
  imports and exports (from its last plan), where its imports come from and
  how much of each output others take. "From factories" imports are drawn as
  paths on their own — a band per stretch, a stripe per item riding it, each
  as wide as its rate. Factories not yet placed sit in a grid laid out like the
  map. Join factories with paths (Plan joins any factory on no path to its
  nearest by train, round trips guessed from the map distance) — train, truck,
  tractor or drone, each with its round trip time (belts and pipes stay
  inside factories). A path is the stops one vehicle runs: drag a factory's ⇄
  onto another for a path of two, onto a path's box for one more stop; with
  three or more it runs out and back along the line (A→B→C→B→A), or ⟲ round a
  loop (A→B→C→D→A); click a stop to take it off. Any stop loads for any other
  — on a loop, C loads the train for A by way of D. ▶ Plan, one button: what
  to change, ranked (below), and under it the network plan:
  which recipe runs where, what crosses each path (items, stacks, and the
  freight cars, trucks, tractors or drones it keeps busy: a freight car holds
  32 stacks or 1,600 m³ in a fluid car, a truck 48, a tractor 25, a drone 9;
  fluids by road or air go packaged — what a load rides counts on every leg
  it rides, and a path keeps busy what its heaviest leg needs; the rest ride
  along): a train of so many freight and fluid cars with a platform per car
  at each stop, so many trucks or tractors with a station at each stop, or
  drones — a port pair each, and
  about how many batteries a minute (24,000 MJ a trip plus 12 MJ a metre
  between the factories, an estimate; the port's own readout is exact),
  what each factory draws, what the whole network mines against the
  factories' own plans, and how much more each goal the leftovers could make
  (every other factory still making its goals, shipped on or kept).
  Least resources first, then least transport, then least change from each
  factory's own plan, then least space. Click a factory to open it.
- What to change (in Plan): "bring Quickwire in for the computers, or send the Plastic
  over?" — every item one factory on a path could send another on it that its
  plan makes or uses today, and every factory's own goals (made to be shipped
  on: a goal counts all a factory makes of it, kept or sent), each tried on its own on top of what they already
  send: how much more of each goal it gives (every goal kept at least where it
  is anyway — none is bought by cutting another), what it frees with the goals
  held where they are, and the trains, trucks or drones it takes. First, your
  trades now at the right rates: what the imports you already set would give
  at the rates the network would run them. Ranked best
  first; All of them together is the network plan; Apply writes one into the
  factories' imports at once and re-solves them — ↶ Undo puts them back. "+ free nodes within N km" counts the
  free nodes that close to each factory as more it could mine — and says which
  it would, per factory
- Heavy paths: past one train (8 cars), 6 trucks or tractors, or 4 drones,
  a path's load turns amber — the vehicles counted for the imports you set
  too, before any network plan — saying what most of it is and, when the
  factory it goes to turns it into something lighter, to do that step at the
  sending end instead (about how much less to carry)
- Two tabs: Between factories and Map.
- Map: the power grid at the top of its panel — made, used, spare or short
  (and with every geyser at its low), each factory's net (hover: machines,
  extractors, generators, cap). The network on the game map — each factory where its nodes are, each
  path as thick as what it carries, the way its vehicle would go: a truck or
  tractor keeps to gentle ground round hills and water, a train runs straight,
  turning only for a cliff or the map's edge, a drone flies an arc (read from
  the map picture: lighter is higher, blue is water). Hover a stretch, or a
  path's sign, for what rides it — who loads what for whom — and the vehicles
  it needs; click a factory to open it. One list of resources down the side
  is the filter (click one, Shift or Ctrl to add, All), each with its free
  nodes by purity (P · N · I); whose nodes are whose; what your save mines
  that no factory has — ✕ Forget these unmarks them (Load save brings them
  back; its machines and storage stay). ⚡ Geothermal: click geysers to put a geothermal generator on
  them for the power grid (100 / 200 / 400 MW by purity), or add the ones your
  save has. Geysers belong to the grid, not to a factory.
- Items (an item "across factories" in the search box): with nothing typed, everything stored or moved between factories;
  type an item — every factory that makes it, what it sends out, who takes
  it, what's stored, what's still free to import, and what's made and used up
  inside a factory. Change a stored amount there and that factory is saved
  with it (the open one follows).
- Imports and storage share one pool: importing more than a factory has free
  takes the rest out of its storage — saving moves it, and that factory is
  saved with less stored. What it makes doesn't change; it goes to you instead.
- Apply a network plan: what it sends between factories becomes their imports,
  the alternates it uses are switched on, then they're re-solved in order. A
  factory's own goals are always made in it.

### Recipe Management
- Recipe data checked against the 1.0 game files (rates, machines, build costs,
  per-recipe power for variable-power machines)
- Enable/disable alternate recipes
- Enable/disable machine tiers
- Find a part (the search box): it opens on the goal tree
  with its popover — every recipe that makes it, what it's used in.
  Sums work: 240*2/3 is worked out
- Belts in the same box: `4 x 120 into 5 x 80 + 40 + 20 + 20` draws the
  splitters and mergers that give every output exactly its rate — each belt
  feeds a few outputs (the ways of sharing them out are searched, and merging
  them all first), the fewest structures win; spare streams loop back
  (dashed), what's left over leaves on its own belt, and a belt over your tier
  shows red. `into`, `to`, `->` or `>`; `n x rate` for n belts; sums work;
  Enter shows it large
- Scenario-based planning

### Interactive Graph
- Automatic DAG layout generation
- Pan and zoom
- Node dragging
- Expandable recipe details
- Flow-rate visualization
- Source, sink, surplus, and error tracking
- Every item has one colour, the same everywhere (graph links, tree tiles and
  links, the floor planner, split drawings, the Blackboard's bands)
- A link near what one belt at your tier carries glows amber, one over it
  red, as do the links out of a resource the plan uses all of. Nothing
  animates: the graph only draws when something changes
- Colour by (◐ or C): the machines by machine, power draw, clock (under,
  100%, over), space, or alternate vs standard — with a key
- 📌 Pin (or P) on the results bar keeps the plan; every solve after shows
  under each number how it moved (green better, amber worse), and Compare
  lays the two side by side — goals, power, machines, space, each resource,
  machines by kind, the recipes only one runs — with Back to the pinned
  (undoable)

### Scenario System
- Saved by themselves; copy one (⧉)
- Load scenarios
- Delete scenarios
- Notes and documentation support

---

## Tech Stack

### Backend
- Python 3.11+
- OR-Tools
- PyYAML
- Standard Library HTTP Server

### Frontend
- Vanilla JavaScript (ES Modules)
- HTML5 Canvas
- CSS

### Desktop Wrapper
- PyWebView

---

## Why This Project?

Most factory planners focus on calculators.

This project focuses on **optimization**.

Given:

- Available resources
- Desired outputs
- Machine restrictions
- Power restrictions
- Alternate recipe selections

the solver determines the optimal production plan automatically.

---

## Project Structure

```text
satisfactory-planner/
├── server.py             the program to start: the window (or your browser), sending the
│                         page, and handing each /api/ address to planner/
├── planner/              the server's work: a file a subject, with its /api/ addresses
│   ├── api.py            the table of addresses — @answers("GET", "/api/…") over the
│   │                     function that answers
│   ├── factories.py      the saved factories: listed, opened, saved (held to what's
│   │                     free), renamed, deleted; what each makes and who takes it
│   ├── solving.py        a solve as a job; what it was short of, alternates worth
│   │                     unlocking, the sliders, the goal tree; alternates, shards and
│   │                     sloops across every factory
│   ├── plans.py          each factory's plan: kept, and used again while nothing changed
│   ├── trade.py          what a factory owes the others and storage
│   ├── chain.py          re-solving what's out of date, sources first
│   ├── board.py          the Blackboard: cards, the power grid, what's to build, factories
│   │                     planned as one network
│   ├── savefile.py       your game's save: its nodes, unlocks, factories from it, how far
│   │                     each plan is built
│   ├── maps.py           the map's picture and its tiles
│   ├── unlocks.py        your alternates and progress; what the page starts with
│   ├── history.py        earlier versions of a factory
│   ├── backup.py         backups, made and put back
│   ├── clean.py          what the browser sends, made safe
│   ├── game.py           recipes, machines, items, their names, what belts and lifts cost
│   ├── store.py          the saved factories and the Blackboard's layout
│   └── files.py          where each file is kept, read once a change, written whole
├── solver.py             the optimiser (OR-Tools: SCIP + GLOP)
├── supply.py             nodes, extractors, shards, imports → supply; shared unlocks;
│                         a game save (nodes mined, unlocks, machines built, storage);
│                         python supply.py unlocks <data1.0.json> rebuilds the unlocks
├── network.py            several factories together: each from outside (what it takes
│                         in and sends out), and planning them as one network
├── index.html            the page (and its styles)
├── frontend/
│   ├── main.js           wiring, solve (and solving by itself), save/open, undo
│   ├── state.js          shared state, every call to the server, the map's nodes
│   ├── sidebar.js        the left panel: goals, constraints, the supply
│   ├── ui.js             results bar, Analysis (limits, what-if sliders),
│   │                     saved factories, comparing two plans, the re-solve chain
│   ├── unlocks.js        Unlocks, the Alternates tab, reading a save
│   ├── goal-tree.js      the Tree view: what your resources can become, goals on it
│   ├── floors.js         the floor planner's window, and the build guide
│   ├── floor-plan.js     what it shows: blocks, splits, belts and lifts routed, coming up
│   │                     from empty, what it takes to build
│   ├── floor-lay.js      laying it out: Auto-lay, Tidy, from your save
│   ├── graph.js          the production graph
│   ├── geometry.js       belt splits, manifolds and balancers, a factory coming up from
│   │                     empty, and the bands between factories
│   ├── blackboard.js     logistics between factories — loaded when first opened
│   └── map.js            the world map: picking nodes, the Blackboard's Map tab — likewise
├── data/
│   ├── recipes_complete.yaml   recipes and machines (1.0)
│   ├── game.json               the map (every node, well satellite and geyser), the
│   │                           game's class names for reading saves, and what
│   │                           milestone or MAM research unlocks each recipe and machine
│   └── unlocked_alts.yaml      your unlocked alternates
│   (yours, not in git: progress.yaml, blackboard.yaml, save_nodes.json, map_image.*,
│    map_game.avif, the game's map, fetched once, and map_tiles/, cut from it)
├── scenarios/            your factories (.results: cached plans; .history: earlier versions)
├── backups/              your backups (git-ignored)
└── tests/                test_*.py (python), geometry.test.mjs (node), e2e.mjs (browser)
```

---

## Installation

### Clone

```bash
git clone https://github.com/vajra-wielder/satisfactory-planner.git
cd satisfactory-planner
```

### Run

```bash
./planner.sh           # macOS / Linux: sets itself up the first time, then opens it
```

On Windows: `python -m venv .venv`, `.venv\Scripts\pip install -r requirements.txt` once, then
Planner.bat. By hand anywhere:

```bash
pip install -r requirements.txt     # ortools, PyYAML (and pywebview for the window, on Windows and macOS)
python server.py [port]   # a desktop window — or, without one, your browser opens (port 5000)
```

---

## Tests

```bash
python -m unittest discover -s tests -t .   # server, supply, solver (seconds)
node --test tests/*.test.mjs                # belt splits, the Blackboard's bands
node tests/e2e.mjs                          # every browser section, a few at once (needs Playwright)
node tests/e2e.mjs tree build               # just those sections: sidebar, blackboard, nav, spare,
                                            # typing, infeasible, newalts, tree, build, improve
python -m tests.test_solver stress          # every scenario over a sloop/shard grid, a case per core
python -m tests.test_solver stress -j 1     # one at a time, for per-case times
```

The browser tests run the planner on a throwaway folder (each section its own);
your scenarios, plans and unlocks are never touched.

---

## Solver Inputs

A scenario may contain:

- Resource Nodes (picked on the map, typed in, or fixed rates), extractor shards
- Imports From Other Factories
- Items Sent to Storage (under the goals: taken out of what it makes, so it makes at least that)
- Objective Outputs (weighted; Power in MW for a power plant)
- Exact, Minimum and Maximum Production Targets
- Power Shards and Somersloops for its machines (Dive or Exact placement)
- A Power Cap (its own generators add to it)
- Alternate Recipes (and Min New Alts: the fewest you haven't unlocked)
- Least machine space first instead of least resources (Min Machines)

Unlocked machines, the miner tier and the best belt are shared by
every factory (Unlocks, Ctrl+U — or read them from a save).

---

## Graph Controls

| Action | Control |
|----------|----------|
| Pan | Drag empty canvas |
| Zoom | Mouse wheel |
| Move node | Drag node |
| Expand node | Click node |
| Fit graph | Fit button |
| Search the graph | Ctrl+F |

---

## Roadmap

- Region names on the map
- Station and platform counts per route (needs your trip times)
- Biomass burners

---

## Design Goals

- Lightweight
- No Electron
- No Node.js to run (the browser tests use it)
- No Build Step
- Fully Local
- Fast Solve Times
- Large Factory Support
- Easy Modding

---

## Contributing

Issues, feature requests, and pull requests are welcome.

Please open an issue before making major architectural changes.

---

## License

MIT License

---

## Disclaimer

Satisfactory is developed by Coffee Stain Studios.

This project is an independent fan-made tool and is not affiliated with or endorsed by Coffee Stain Studios.