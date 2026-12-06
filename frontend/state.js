/**
 * state.js — shared application state, every call to the server, and the
 * world map's nodes.
 * All modules import from here; nothing stores its own copies.
 */

export const DEF_SC = () => ({
  name: 'New Factory',
  description: '',
  alternate_recipes_enabled: [],
  enabled_machines: [],
  available_resources: {},   // derived from resource_nodes + from_factories
  resource_nodes: [],        // see supply.py: map rows {nodes, node_shards}, typed rows {purity, count, shards}, fixed {rate}
  floor_layout: null,        // the floor planner's: {floors: [{w, d}], blocks: [{id, line, floor, x, y, count, cols, rot}]} (floors.js)
  from_factories: [],        // [{item, factory, rate}] — taken from other saved factories
  to_storage: [],            // [{item, rate}] — sent to storage, out of what it makes
  must_produce: {},
  min_produce: {},
  max_produce: {},
  objective: {},
  power_shards_available: null,
  somersloops_available: null,
  max_power_mw: null,
  max_machines: null,
  notes: '',
  minimize_new_alts: false,
  machines_first: false,     // fewest machines first, then least resources
  sloop_search: 'dive',      // 'dive' (fast, certified ≥95%) or 'exact'
  unlimited_resources: [],   // resources with no cap that don't count in the resource score
});

// The key a factory is saved under: its name with spaces as _, lower case,
// letters, digits, _ and - only (a filename on any system) — server.key_of
export const keyOf = name => (name || '').trim().split(/\s+/).join('_').toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'factory';

// Active scenario (mutable)
export let SC = DEF_SC();
export function setScenario(s) { Object.assign(SC, s); }
export function resetSC() {
  Object.assign(SC, DEF_SC());
  SC.miner = null;              // a new factory: the best miners unlocked
  SC.recipe_picks = {};
}

// Solver result
export let RESULT = null;
// What the last save read has built (/api/build-progress), and which saved factory is open
export const BUILT = { p: null, key: null };
export function setResult(r) { RESULT = r; }

// Solve request counter — incremented on each solve dispatch.
// The .then() handler checks its captured ID against the current one
// and discards the result if a newer solve has been fired in the meantime.
export let solveSeq = 0;
export function nextSolveSeq() { return ++solveSeq; }

// All items list — populated from /api/boot
export let ALL_ITEMS = [];
export function setAllItems(arr) { ALL_ITEMS = arr; }

// All recipes — populated from /api/boot
// Shape: { key: { display, machine, alternate, inputs, outputs } }
export let RECIPES = {};
export function setRecipes(obj) { RECIPES = obj; }

// Extractors (rate per node at 100%, normal purity) and what's unlocked — from /api/boot
export let EXTRACTORS = {}, PURITY = {}, MINER_TIERS = {}, MAX_SHARDS = 3;
// Shared unlocks, for every factory: miner tier, machines, belt/pipe tier
export const PROGRESS = { miner: 'Mk3', machines: null, belt: 'Mk5', pipe: 'Mk2', schematics: null };
// What unlocks each recipe and machine (data/game.json): milestones (tier + sub-tier), MAM research
export let UNLOCKS = { schematics: {}, recipes: {}, machines: {} };
// Belt and pipe tiers: /min each
export let TRANSPORT = { belts: {}, pipes: {} };
// Fluids (pipes, not belts)
export let FLUIDS = new Set();
// Each machine's footprint and height, metres: [width, length, height]
export let MACHINE_SIZE = {};
// Items per stack (100 when not listed)
export let STACKS = {};
export let LOGISTICS = {};
export let HEAD_LIFT = {};             // how far a machine's fluid output climbs with no pump
export const setLogistics = v => { LOGISTICS = v || {}; };
export function setExtractors(b) {
  EXTRACTORS = b.extractors || {}; PURITY = b.purity || {};
  MINER_TIERS = b.miner_tiers || {}; MAX_SHARDS = b.max_shards ?? 3;
  Object.assign(PROGRESS, b.progress || {});
  if (b.unlocks) UNLOCKS = b.unlocks;
  if (b.transport) TRANSPORT = b.transport;
  if (b.fluids) FLUIDS = new Set(b.fluids);
  if (b.machine_size) MACHINE_SIZE = b.machine_size;
  if (b.stacks) STACKS = b.stacks;
  if (b.logistics) LOGISTICS = b.logistics;
  if (b.head_lift) HEAD_LIFT = b.head_lift;
}
/** The milestone or research that unlocks a recipe, if it's one you haven't done (null: you can use it). */
export function lockedBy(key) {
  const s = UNLOCKS.recipes[key];
  return s && PROGRESS.schematics && !PROGRESS.schematics.includes(s) ? s : null;
}
/** "Tier 6 · Industrial Manufacturing", "MAM · Quartz · Quartz Crystals" */
export function unlockName(id) {
  const s = UNLOCKS.schematics[id];
  return !s ? id : s.kind === 'mam' ? `MAM · ${s.tree} · ${s.name}` : `Tier ${s.tier} · ${s.name}`;
}

// Machine colour map — populated after recipes are loaded
export const MCOL = {
  Miner: '#1d9e75', Water_Extractor: '#1d9e75', Oil_Extractor: '#1d9e75',
  Smelter: '#e85d24', Foundry: '#c4439c', Constructor: '#378add',
  Assembler: '#7f6fdd', Manufacturer: '#c07d10', Refinery: '#5a9e22',
  Blender: '#2b8bd4', Particle_Accelerator: '#e040fb',
  Quantum_Encoder: '#f472b6', Converter: '#34d399', Packager: '#94a3b8',
  Nuclear_Power_Plant: '#84cc16', Coal_Generator: '#a16207', Fuel_Generator: '#dc2626',
};
export const mCol = (m) => MCOL[m] || '#6b7280';

export const MABBR = {
  Smelter: 'SME', Foundry: 'FDY', Constructor: 'CON', Assembler: 'ASM',
  Manufacturer: 'MFR', Refinery: 'REF', Blender: 'BLD', Miner: 'MNR',
  Water_Extractor: 'H₂O', Oil_Extractor: 'OIL', Particle_Accelerator: 'PA',
  Quantum_Encoder: 'QE', Converter: 'CNV', Packager: 'PKG',
  Nuclear_Power_Plant: 'NUC', Coal_Generator: 'CGN', Fuel_Generator: 'FGN',
};

// Item display name helper — populated from /api/boot
export let ITEM_DISPLAY = {};

export function buildItemDisplay(serverMap) {
  // serverMap comes from /api/boot
  ITEM_DISPLAY = { ...serverMap };

  // ── Correct known game-data naming errors ────────────────
  // "Gold Ingot" is the internal engine name; the in-game display name is "Caterium Ingot"
  if (!ITEM_DISPLAY['Caterium_Ingot'] || ITEM_DISPLAY['Caterium_Ingot'] === 'Gold Ingot') {
    ITEM_DISPLAY['Caterium_Ingot'] = 'Caterium Ingot';
  }
}

// A rate as it reads: items per minute, power (from generators) in MW
export const perMin = (item, v, digits = 2, short = false) => (item === 'Power'
  ? `${Math.round(Number(v) || 0).toLocaleString()} MW`
  : `${Number(v || 0).toFixed(digits)}${short ? '/m' : '/min'}`);

export function itemName(key) {
  return ITEM_DISPLAY[key] || key.replace(/_/g, ' ');
}

// ── Unlocked alternate recipes ────────────────────────────
// Permanent hard-drive unlocks — persisted server-side in unlocked_alts.yaml.
// Populated from /api/unlocked-alts on boot and after any save.
export let UNLOCKED_ALTS = new Set();
export function setUnlockedAlts(keys) {
  UNLOCKED_ALTS = new Set(keys || []);
}
export function isUnlocked(key)  { return UNLOCKED_ALTS.has(key); }
export function toggleUnlocked(key) {
  if (UNLOCKED_ALTS.has(key)) UNLOCKED_ALTS.delete(key);
  else UNLOCKED_ALTS.add(key);
}

// Machine tier definitions (for machines panel)
export const MTIERS = [
  { label: 'Tier 0-2 · Basic',    ms: ['Smelter', 'Constructor', 'Assembler'] },
  { label: 'Tier 3-4 · Mid',      ms: ['Foundry', 'Manufacturer', 'Refinery'] },
  { label: 'Tier 5-7 · Advanced', ms: ['Blender', 'Packager'] },
  { label: 'Phase 4-5 · Endgame', ms: ['Particle_Accelerator', 'Quantum_Encoder', 'Converter'] },
  { label: 'Power',               ms: ['Coal_Generator', 'Fuel_Generator', 'Nuclear_Power_Plant'] },
];
export const ALL_MACHINES = MTIERS.flatMap(t => t.ms);


// ══════════════════════════════════════════════════════════
// THE SERVER
// ══════════════════════════════════════════════════════════
/**
 * Calls to the backend server.
 */
// ── Core fetch helper ─────────────────────────────────────
async function apiFetch(url, method = 'GET', body = null) {
  const opts = { method, headers: {} };
  if (body !== null) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const r = await fetch(url, opts);
  if (!r.ok) throw new Error(`${method} ${url} → ${r.status}`);
  return r.json();
}

// ── Game data — single combined boot fetch ────────────────
// Items, recipes, names, unlocks and tiers in one round-trip
export const fetchBoot = () => apiFetch('/api/boot');

// ── Scenarios ─────────────────────────────────────────────
export const fetchScenarios   = ()        => apiFetch('/api/scenarios');
export const fetchScenario    = (key)     => apiFetch(`/api/scenarios/${key}`);
export const saveScenario     = (key, sc) => apiFetch(`/api/scenarios/${key}`, 'POST', sc);
export const deleteScenario   = (key)     => apiFetch(`/api/scenarios/${key}`, 'DELETE');

// What every saved factory makes, and who already takes it (From factories)
export const fetchFactoryOutputs = () => apiFetch('/api/factory-outputs');

export const saveProgress = (p) => apiFetch('/api/progress', 'POST', p);
// The goal tree: what so much of a part takes that the factory can't give it
export const fetchNeeds = (scenario, item, rate) => apiFetch('/api/needs', 'POST', { scenario, item, rate });
export const fetchMapNodes = () => apiFetch('/api/map-nodes');

// ── Solver (async job polling) ────────────────────────────
// Server returns a job_id immediately; we poll until done or aborted.
export async function solveScenario(payload, signal) {
  const { job_id } = await fetch('/api/solve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  }).then(r => {
    if (!r.ok) return r.json().then(e => { throw new Error(e.error || r.status); });
    return r.json();
  });

  // each ask waits on the server until the plan is ready (or 20 s pass)
  for (;;) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const poll = await fetch(`/api/solve/${job_id}?wait=1`, { signal }).then(r => r.json());

    if (poll.status === 'pending') continue;
    if (poll.status === 'done')    return poll.result;
    if (poll.status === 'error')   throw new Error(poll.result?.error || 'Solve error');
    throw new Error('Unexpected poll status: ' + poll.status);
  }
}

// ── Shadow prices (duals) ─────────────────────────────────
export const fetchDuals = () => apiFetch('/api/duals');

// ── Unlocked alternate recipes ────────────────────────────
export const fetchUnlockedAlts = ()      => apiFetch('/api/unlocked-alts');
export const saveUnlockedAlts  = (keys) => apiFetch('/api/unlocked-alts', 'POST', { unlocked: keys });

/** A saved factory's To storage of an item, set (rate 0: none) — kept to what it has free. */
export function setStored(key, item, rate) {
  return fetch('/api/storage', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, item, rate }) }).then(r => r.json());
}

// ── The world map's nodes (data/game.json), what your save mines, the
// map picture's settings — blackboard.js draws them, and loads when first needed
export const MAPD = { all: null, by: {}, bounds: null, save: new Set(), saveInfo: null, img: null };
let _mapP = null;
export const mapNode = id => MAPD.by[id];
export function loadMap() {
  return _mapP || (_mapP = Promise.all([fetchMapNodes(), fetch('/api/save-nodes').then(r => r.json()).catch(() => ({ nodes: [] })),
                                        fetch('/api/map-settings').then(r => r.json()).catch(() => ({}))]).then(([d, sv, ms]) => {
    Object.assign(MAPD, { all: d.nodes, bounds: d.bounds, by: Object.fromEntries(d.nodes.map(n => [n.id, n])),
                          save: new Set(sv.nodes || []), saveInfo: sv.file ? sv : null, img: ms });
    return MAPD.all;
  }).catch(e => { _mapP = null; throw e; }));
}
document.addEventListener('save-read', e => { MAPD.save = new Set(e.detail.nodes || []); MAPD.saveInfo = e.detail; });
